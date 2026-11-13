import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { withPrincipal, type Database, type Principal, type Transaction } from '@salon/db';
import { createCaseInput, grantCaseInput, type CreateCaseInput, type GrantCaseInput, type CaseSummary, type MemberSummary, type AuditSummary, type OwnerInvitation, type StaffSummary, type SelectedStore } from '@salon/contracts';
import { BusinessError, type Onboarding } from './index';
import { digest, newToken } from './crypto';
import { inMerchantStore } from './merchant-store';

interface Options { db: Database; onboarding: Onboarding; now?: () => Date }
export class StoreAccess {
  private readonly now: () => Date;
  constructor(private readonly options: Options) { this.now = options.now || (() => new Date()); }

  // Every action checks current staff state; no authorization is cached in sessions.
  // Store-scoped locks serialize permissions changes with in-flight actions.
  private async inStore<T>(token: string, storeId: string, ownerOnly: boolean, fn: (tx: Transaction, actor: Principal, role: 'owner' | 'cashier') => Promise<T>) {
    return inMerchantStore(this.options, token, storeId, ownerOnly, fn);
  }

  async selectStore(token: string, storeId: string): Promise<SelectedStore> {
    return this.inStore(token, storeId, false, async (tx, actor, role) => {
      const result = await tx.execute<{ id: string; name: string; address: string; created_at: string }>(sql`SELECT id,name,address,created_at FROM stores WHERE id=${storeId}`);
      const row = result.rows[0];
      await this.audit(tx, actor, storeId, 'store.selected', storeId);
      return { id: row.id, name: row.name, address: row.address, createdAt: new Date(row.created_at).toISOString(), ownerAssigned: true, status: 'configuration', role };
    });
  }

  async inviteCashier(token: string, storeId: string): Promise<OwnerInvitation> {
    return this.inStore(token, storeId, true, async (tx, actor) => {
      const store = await tx.execute<{ name: string }>(sql`SELECT name FROM stores WHERE id=${storeId}`);
      await tx.execute(sql`UPDATE staff_invitations SET revoked_at=${this.now().toISOString()} WHERE store_id=${storeId} AND consumed_at IS NULL AND revoked_at IS NULL`);
      const id = randomUUID(); const code = newToken();
      const expiresAt = new Date(this.now().getTime() + 24 * 3600_000).toISOString();
      await tx.execute(sql`INSERT INTO staff_invitations(id,store_id,token_hash,created_by,expires_at) VALUES(${id},${storeId},${digest(code)},${actor.userId},${expiresAt})`);
      await this.audit(tx, actor, storeId, 'cashier.invitation_issued', id);
      return { code, expiresAt, storeName: store.rows[0].name };
    });
  }

  async acceptCashier(token: string, code: string): Promise<{ storeId: string }> {
    const actor = await this.options.onboarding.authenticate(token, 'merchant');
    return withPrincipal(this.options.db, actor, async tx => {
      const invalid = () => new BusinessError('INVITATION_UNAVAILABLE', '收银授权码无效、已过期或已撤销', 409);
      const found = await tx.execute<{ store_id: string }>(sql`SELECT store_id FROM staff_invitations WHERE token_hash=${digest(code)}`);
      if (!found.rows[0]) throw invalid();
      const storeId = found.rows[0].store_id;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${storeId}, 2))`);
      const result = await tx.execute<{ id: string; consumed_by: string | null; revoked_at: string | null; expires_at: string; created_by: string }>(sql`SELECT * FROM staff_invitations WHERE token_hash=${digest(code)} FOR UPDATE`);
      const invitation = result.rows[0];
      await tx.execute(sql`SELECT set_config('app.staff_grant_store', ${storeId}, true)`);
      const creator = await tx.execute(sql`SELECT id FROM store_staff WHERE store_id=${storeId} AND user_id=${invitation.created_by} AND role='owner' AND status='active'`);
      if (!creator.rows.length || invitation.revoked_at) throw invalid();
      const current = await tx.execute<{ status: string; role: string }>(sql`SELECT status,role FROM store_staff WHERE store_id=${storeId} AND user_id=${actor.userId}`);
      if (invitation.consumed_by) {
        if (invitation.consumed_by !== actor.userId || current.rows[0]?.status !== 'active') throw invalid();
        return { storeId };
      }
      if (new Date(invitation.expires_at) <= this.now()) throw invalid();
      if (current.rows[0]?.role === 'owner') throw new BusinessError('ALREADY_OWNER', '店主无需领取收银授权', 409);
      await tx.execute(sql`INSERT INTO store_staff(id,store_id,user_id,role) VALUES(${randomUUID()},${storeId},${actor.userId},'cashier')
        ON CONFLICT(store_id,user_id) DO UPDATE SET status='active',disabled_at=NULL`);
      await tx.execute(sql`UPDATE staff_invitations SET consumed_by=${actor.userId},consumed_at=${this.now().toISOString()} WHERE id=${invitation.id}`);
      await this.audit(tx, actor, storeId, 'cashier.invitation_accepted', invitation.id);
      return { storeId };
    });
  }

  async listStaff(token: string, storeId: string): Promise<StaffSummary[]> {
    return this.inStore(token, storeId, true, async tx => {
      const rows = await tx.execute<{ id: string; user_id: string; role: 'owner' | 'cashier'; status: 'active' | 'disabled'; disabled_at: string | null }>(sql`SELECT id,user_id,role,status,disabled_at FROM store_staff WHERE store_id=${storeId} ORDER BY created_at,id`);
      return rows.rows.map(row => ({ id: row.id, userId: row.user_id, role: row.role, status: row.status, disabledAt: row.disabled_at ? new Date(row.disabled_at).toISOString() : null }));
    });
  }

  async disableStaff(token: string, storeId: string, staffId: string): Promise<void> {
    return this.inStore(token, storeId, true, async (tx, actor) => {
      const found = await tx.execute<{ user_id: string; role: string; status: string }>(sql`SELECT user_id,role,status FROM store_staff WHERE store_id=${storeId} AND id=${staffId}`);
      const staff = found.rows[0];
      if (!staff) throw new BusinessError('STAFF_NOT_FOUND', '员工不存在或不属于当前门店', 404);
      if (staff.role !== 'cashier') throw new BusinessError('OWNER_PROTECTED', '不能停用店主授权', 403);
      if (staff.status === 'disabled') return;
      await tx.execute(sql`UPDATE store_staff SET status='disabled',disabled_at=${this.now().toISOString()} WHERE store_id=${storeId} AND id=${staffId}`);
      // Previously consumed tokens must never resurrect a departed employee.
      await tx.execute(sql`UPDATE staff_invitations SET revoked_at=${this.now().toISOString()} WHERE store_id=${storeId} AND consumed_by=${staff.user_id} AND revoked_at IS NULL`);
      await this.audit(tx, actor, storeId, 'staff.disabled', staffId);
    });
  }

  async listAudit(token: string, storeId: string): Promise<AuditSummary[]> {
    return this.inStore(token, storeId, true, async tx => {
      const result = await tx.execute<{ id: string; action: string; subject_id: string; case_id: string | null; grant_id: string | null; created_at: string }>(sql`SELECT id,action,subject_id,case_id,grant_id,created_at FROM audit_logs WHERE store_id=${storeId} ORDER BY created_at DESC,id LIMIT 100`);
      return result.rows.map(row => ({ id: row.id, action: row.action, subjectId: row.subject_id, caseId: row.case_id, grantId: row.grant_id, createdAt: new Date(row.created_at).toISOString() }));
    });
  }

  async createCase(token: string, raw: CreateCaseInput): Promise<CaseSummary> {
    const actor = await this.options.onboarding.authenticate(token, 'platform');
    if (actor.platformRole !== 'admin') throw new BusinessError('FORBIDDEN', '仅平台管理员可分配案件', 403);
    const input = createCaseInput.parse(raw);
    return withPrincipal(this.options.db, actor, async tx => {
      const support = await tx.execute(sql`SELECT p.user_id FROM platform_accounts p JOIN users u ON u.id=p.user_id WHERE p.user_id=${input.supportUserId} AND p.role='support' AND u.status='active'`);
      if (!support.rows.length) throw new BusinessError('SUPPORT_NOT_FOUND', '请选择有效的客服账号', 404);
      const store = await tx.execute(sql`SELECT id FROM stores WHERE id=${input.storeId}`);
      if (!store.rows.length) throw new BusinessError('STORE_NOT_FOUND', '门店不存在', 404);
      const hash = digest(JSON.stringify(input));
      const created = await tx.execute(sql`INSERT INTO support_cases(id,request_hash,store_id,support_user_id,reason,created_by)
        VALUES(${input.requestId},${hash},${input.storeId},${input.supportUserId},${input.reason},${actor.userId}) ON CONFLICT(id) DO NOTHING RETURNING id`);
      const saved = await tx.execute<{ request_hash: string }>(sql`SELECT request_hash FROM support_cases WHERE id=${input.requestId}`);
      if (saved.rows[0].request_hash !== hash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '案件请求编号已用于不同内容', 409);
      if (created.rows.length) await this.audit(tx, actor, input.storeId, 'support.case_created', input.requestId, input.requestId);
      return (await this.caseRows(tx, input.storeId)).find(c => c.id === input.requestId)!;
    });
  }

  async listSupportAccounts(token: string) {
    const actor = await this.options.onboarding.authenticate(token, 'platform');
    if (actor.platformRole !== 'admin') throw new BusinessError('FORBIDDEN', '仅平台管理员可分配客服', 403);
    const rows = await this.options.db.execute<{ user_id: string; email: string }>(sql`SELECT p.user_id,p.email FROM platform_accounts p JOIN users u ON u.id=p.user_id WHERE p.role='support' AND u.status='active' ORDER BY email`);
    return rows.rows.map(r => ({ id: r.user_id, email: r.email }));
  }

  private async caseRows(tx: Transaction, storeId?: string): Promise<CaseSummary[]> {
    const rows = await tx.execute<{ id: string; store_id: string; support_user_id: string; reason: string; created_at: string; grant_id: string | null; expires_at: string | null; revoked_at: string | null }>(sql`
      SELECT c.*, g.id AS grant_id,g.expires_at,g.revoked_at FROM support_cases c LEFT JOIN LATERAL (
        SELECT id,expires_at,revoked_at FROM support_access_grants WHERE case_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1
      ) g ON true ${storeId ? sql`WHERE c.store_id=${storeId}` : sql``} ORDER BY c.created_at DESC,c.id`);
    return rows.rows.map(r => ({ id: r.id, storeId: r.store_id, supportUserId: r.support_user_id, reason: r.reason, createdAt: new Date(r.created_at).toISOString(),
      grant: r.grant_id ? { id: r.grant_id, expiresAt: new Date(r.expires_at!).toISOString(), revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null } : null }));
  }

  async listCases(token: string, client: 'platform' | 'merchant', storeId?: string): Promise<CaseSummary[]> {
    if (client === 'merchant') {
      if (!storeId) throw new BusinessError('STORE_REQUIRED', '请先选择门店');
      return this.inStore(token, storeId, true, tx => this.caseRows(tx, storeId));
    }
    const actor = await this.options.onboarding.authenticate(token, 'platform');
    return withPrincipal(this.options.db, actor, tx => this.caseRows(tx));
  }

  async listMembers(token: string, storeId: string): Promise<MemberSummary[]> {
    return this.inStore(token, storeId, false, async (tx, actor) => {
      const result = await tx.execute<{ id: string; display_name: string }>(sql`SELECT id,display_name FROM members WHERE store_id=${storeId} ORDER BY id`);
      await this.audit(tx, actor, storeId, 'members.listed', storeId);
      return result.rows.map(r => ({ id: r.id, displayName: r.display_name }));
    });
  }

  async grantCase(token: string, storeId: string, caseId: string, raw: GrantCaseInput): Promise<void> {
    const input = grantCaseInput.parse(raw);
    return this.inStore(token, storeId, true, async (tx, actor) => {
      const issue = await tx.execute(sql`SELECT id FROM support_cases WHERE store_id=${storeId} AND id=${caseId}`);
      if (!issue.rows.length) throw new BusinessError('CASE_NOT_FOUND', '案件不属于当前门店', 404);
      const memberIds = [...new Set(input.memberIds)].sort();
      const hash = digest(JSON.stringify({ storeId, caseId, memberIds, expiresAt: input.expiresAt }));
      const existing = await tx.execute<{ request_hash: string }>(sql`SELECT request_hash FROM support_access_grants WHERE id=${input.requestId}`);
      if (existing.rows[0]) {
        if (existing.rows[0].request_hash !== hash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '授权请求编号已用于不同内容', 409);
        return;
      }
      const remaining = new Date(input.expiresAt).getTime() - this.now().getTime();
      if (remaining <= 0 || remaining > 24 * 3600_000) throw new BusinessError('INVALID_GRANT_EXPIRY', '授权期限必须在未来24小时内');
      for (const memberId of memberIds) {
        const member = await tx.execute(sql`SELECT id FROM members WHERE store_id=${storeId} AND id=${memberId}`);
        if (!member.rows.length) throw new BusinessError('MEMBER_NOT_FOUND', '会员不存在或不属于当前门店', 404);
      }
      await tx.execute(sql`UPDATE support_access_grants SET revoked_at=${this.now().toISOString()} WHERE case_id=${caseId} AND revoked_at IS NULL`);
      await tx.execute(sql`INSERT INTO support_access_grants(id,request_hash,store_id,case_id,granted_by,expires_at)
        VALUES(${input.requestId},${hash},${storeId},${caseId},${actor.userId},${input.expiresAt})`);
      for (const memberId of memberIds) await tx.execute(sql`INSERT INTO support_grant_members(store_id,grant_id,member_id) VALUES(${storeId},${input.requestId},${memberId})`);
      await this.audit(tx, actor, storeId, 'support.granted', input.requestId, caseId, input.requestId);
    });
  }

  async revokeCase(token: string, storeId: string, caseId: string): Promise<void> {
    return this.inStore(token, storeId, true, async (tx, actor) => {
      const issue = await tx.execute(sql`SELECT id FROM support_cases WHERE store_id=${storeId} AND id=${caseId}`);
      if (!issue.rows.length) throw new BusinessError('CASE_NOT_FOUND', '案件不属于当前门店', 404);
      const revoked = await tx.execute<{ id: string }>(sql`UPDATE support_access_grants SET revoked_at=${this.now().toISOString()} WHERE store_id=${storeId} AND case_id=${caseId} AND revoked_at IS NULL RETURNING id`);
      for (const row of revoked.rows) await this.audit(tx, actor, storeId, 'support.revoked', row.id, caseId, row.id);
    });
  }

  async readCaseMembers(token: string, caseId: string): Promise<MemberSummary[]> { return this.readSupport(token, caseId); }
  async readCaseMember(token: string, caseId: string, memberId: string): Promise<MemberSummary> {
    return (await this.readSupport(token, caseId, memberId))[0];
  }

  private async readSupport(token: string, caseId: string, memberId?: string): Promise<MemberSummary[]> {
    const actor = await this.options.onboarding.authenticate(token, 'platform');
    if (actor.platformRole !== 'support') throw new BusinessError('SUPPORT_ACCESS_DENIED', '此入口仅限案件指定客服', 403);
    return withPrincipal(this.options.db, actor, async tx => {
      const denied = () => new BusinessError('SUPPORT_ACCESS_DENIED', '案件未获授权、已过期或已撤销', 403);
      const issue = await tx.execute<{ store_id: string }>(sql`SELECT store_id FROM support_cases WHERE id=${caseId} AND support_user_id=${actor.userId}`);
      if (!issue.rows[0]) throw denied();
      const storeId = issue.rows[0].store_id;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${storeId}, 2))`);
      const now = this.now().toISOString();
      const grants = await tx.execute<{ id: string }>(sql`SELECT id FROM support_access_grants WHERE case_id=${caseId} AND revoked_at IS NULL AND expires_at>${now}`);
      if (!grants.rows[0]) throw denied();
      await tx.execute(sql`SELECT set_config('app.case_id',${caseId},true),set_config('app.access_time',${now},true)`);
      const rows = await tx.execute<{ id: string; display_name: string }>(sql`SELECT id,display_name FROM members WHERE store_id=${storeId} ${memberId ? sql`AND id=${memberId}` : sql``} ORDER BY id`);
      if (memberId && !rows.rows.length) throw new BusinessError('MEMBER_NOT_FOUND', '会员不存在或超出案件授权范围', 404);
      await this.audit(tx, actor, storeId, memberId ? 'support.member_read' : 'support.members_read', memberId || caseId, caseId, grants.rows[0].id);
      return rows.rows.map(r => ({ id: r.id, displayName: r.display_name }));
    });
  }

  private async audit(tx: Transaction, actor: Principal, storeId: string, action: string, subjectId: string, caseId: string | null = null, grantId: string | null = null) {
    await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id,case_id,grant_id) VALUES(${randomUUID()},${storeId},${actor.userId},${action},${subjectId},${caseId},${grantId})`);
  }
}
