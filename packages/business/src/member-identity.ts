import { createHmac, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { withPrincipal, type Database, type Transaction, type Principal } from '@salon/db';
import { createMemberInput, searchMembersInput, enterCustomerStoreInput, requestMemberClaimInput, type CreateMemberInput, type MemberProfile, type MemberDirectory, type SearchMembersInput, type EnterCustomerStoreInput, type CustomerContext, type CustomerStorefront, type RequestMemberClaimInput, type CustomerMemberClaim, type CustomerMembership } from '@salon/contracts';
import { BusinessError, type Onboarding } from './index';
import { inMerchantStore } from './merchant-store';
import { encryptContact } from './crypto';
import { assertMemberIdentityAvailable } from './member-identity-state';
import { decideMemberClaimInput, type DecideMemberClaimInput, type MemberClaimDecision, type OwnerMemberClaims } from '@salon/contracts';

interface MemberRow extends Record<string, unknown> { id: string; store_id: string; member_no: string; display_name: string; phone_masked: string | null; source: MemberProfile['source']; created_by: string | null; created_at: string; duplicate_count: number; request_hash: string }
const memberSummary = (r: MemberRow): MemberProfile => ({ id: r.id, storeId: r.store_id, memberNo: r.member_no, displayName: r.display_name, phoneMasked: r.phone_masked,
  source: r.source, createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(), duplicatePhoneCount: r.duplicate_count });
const memberFields = sql`m.*,(SELECT count(*)::int FROM member_current_profiles other WHERE other.store_id=m.store_id AND other.phone_lookup=m.phone_lookup) AS duplicate_count`;
interface ClaimRow extends Record<string, unknown> { id: string; store_id: string; customer_id: string; request_hash: string; phone_lookup: string | null; phone_masked: string | null; requested_member_no: string | null; submitted_at: string }
interface DecisionRow extends Record<string, unknown> { id: string; outcome: 'approved' | 'rejected'; reason: string; decided_at: string; request_hash: string }
const decisionSummary = (r: DecisionRow): MemberClaimDecision => ({ id: r.id, outcome: r.outcome, reason: r.reason, decidedAt: new Date(r.decided_at).toISOString() });
async function readDecision(tx: Transaction, storeId: string, claimId: string): Promise<MemberClaimDecision | null> {
  const result = await tx.execute<DecisionRow>(sql`SELECT * FROM member_claim_decisions WHERE store_id=${storeId} AND claim_id=${claimId}`);
  return result.rows[0] ? decisionSummary(result.rows[0]) : null;
}
async function readMember(tx: Transaction, storeId: string, id: string): Promise<MemberProfile> {
  const result = await tx.execute<MemberRow>(sql`SELECT ${memberFields} FROM member_current_profiles m WHERE m.store_id=${storeId} AND m.id=${id}`);
  if (!result.rows[0]) throw new BusinessError('MEMBER_NOT_FOUND', '会员不存在或不属于本店', 404);
  return memberSummary(result.rows[0]);
}
export class MemberIdentity {
  constructor(private readonly options: { db: Database; onboarding: Onboarding; encryptionKey: string; now?: () => Date }) {}
  private hash(value: unknown): string { return createHmac('sha256', Buffer.from(this.options.encryptionKey, 'hex')).update(JSON.stringify(value)).digest('hex'); }
  private phoneLookup(storeId: string, phone: string): string { return this.hash({ purpose: 'member-phone', storeId, phone }); }
  private now(): string { return (this.options.now?.() || new Date()).toISOString(); }
  async decideClaim(token: string, storeId: string, claimId: string, raw: DecideMemberClaimInput): Promise<MemberClaimDecision> {
    const input = decideMemberClaimInput.parse(raw); const hash = this.hash({ claimId, ...input });
    return inMerchantStore({ ...this.options, concealStore: true }, token, storeId, true, async (tx, actor) => {
      const found = await tx.execute<ClaimRow>(sql`SELECT * FROM member_claims WHERE store_id=${storeId} AND id=${claimId}`);
      const claim = found.rows[0]; if (!claim) throw new BusinessError('CLAIM_NOT_FOUND', '认领申请不存在或不属于本店', 404);
      const previous = await tx.execute<DecisionRow>(sql`SELECT * FROM member_claim_decisions WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '请求编号已用于不同的认领核验', 409);
        return decisionSummary(previous.rows[0]);
      }
      if (await readDecision(tx, storeId, claimId)) throw new BusinessError('CLAIM_ALREADY_DECIDED', '该申请已处理，请查询原决定', 409);
      if (input.outcome === 'approved') {
        if (input.verificationCode !== this.code(claim)) throw new BusinessError('CLAIM_CODE_MISMATCH', '核验码与顾客本次申请不一致，请当面核对', 409);
        const candidate = await tx.execute<{ phone_lookup: string | null; member_no: string }>(sql`SELECT phone_lookup,member_no FROM member_current_profiles WHERE store_id=${storeId} AND id=${input.memberId}`);
        if (!candidate.rows[0]) throw new BusinessError('MEMBER_NOT_FOUND', '会员不存在或不属于本店', 404);
        await assertMemberIdentityAvailable(tx,storeId,input.memberId);
        if (claim.phone_lookup ? candidate.rows[0].phone_lookup !== claim.phone_lookup : candidate.rows[0].member_no !== claim.requested_member_no)
          throw new BusinessError('CLAIM_MEMBER_MISMATCH', '选定档案与本次申请不匹配，请重新核对编号或手机号', 409);
        const occupied = await tx.execute(sql`SELECT id FROM member_bindings WHERE store_id=${storeId} AND revoked_at IS NULL AND (member_id=${input.memberId} OR customer_id=${claim.customer_id})`);
        if (occupied.rows.length) throw new BusinessError('MEMBER_ALREADY_BOUND', '会员或本店顾客身份已绑定，不能覆盖；请走账户恢复', 409);
      }
      const id = randomUUID(); const memberId = input.outcome === 'approved' ? input.memberId : null;
      await tx.execute(sql`INSERT INTO member_claim_decisions(id,store_id,claim_id,customer_id,request_id,request_hash,outcome,member_id,identity_verified,reason,decided_by,decided_at)
        VALUES(${id},${storeId},${claimId},${claim.customer_id},${input.requestId},${hash},${input.outcome},${memberId},${input.outcome === 'approved'},${input.reason},${actor.userId},${this.now()})`);
      if (memberId) await tx.execute(sql`INSERT INTO member_bindings(id,store_id,member_id,customer_id,claim_id,decision_id) VALUES(${randomUUID()},${storeId},${memberId},${claim.customer_id},${claimId},${id})`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},${input.outcome === 'approved' ? 'member.claim_approved' : 'member.claim_rejected'},${claimId})`);
      return (await readDecision(tx, storeId, claimId))!;
    });
  }
  async listClaims(token: string, storeId: string): Promise<OwnerMemberClaims> {
    return inMerchantStore({ ...this.options, concealStore: true }, token, storeId, true, async tx => {
      const result = await tx.execute<ClaimRow>(sql`SELECT c.* FROM member_claims c LEFT JOIN member_claim_decisions d ON d.store_id=c.store_id AND d.claim_id=c.id
        WHERE c.store_id=${storeId} ORDER BY (d.id IS NULL) DESC,c.submitted_at DESC,c.id LIMIT 101`);
      const items: OwnerMemberClaims['items'] = [];
      for (const row of result.rows.slice(0,100)) {
        const candidates = await tx.execute<MemberRow>(sql`SELECT ${memberFields} FROM member_current_profiles m WHERE m.store_id=${storeId}
          AND ${row.phone_lookup ? sql`m.phone_lookup=${row.phone_lookup}` : sql`m.member_no=${row.requested_member_no}`}
          ORDER BY m.created_at DESC,m.id LIMIT 101`);
        items.push({ id: row.id, storeId, customerId: row.customer_id, phoneMasked: row.phone_masked, requestedMemberNo: row.requested_member_no,
          submittedAt: new Date(row.submitted_at).toISOString(), candidates: candidates.rows.slice(0,100).map(memberSummary), hasMoreCandidates: candidates.rows.length > 100, decision: await readDecision(tx, storeId, row.id) });
      }
      return { items, limit: 100, hasMore: result.rows.length > 100 };
    });
  }
  private async customer<T>(token: string, fn: (tx: Transaction, actor: Principal) => Promise<T>, storeId?: string): Promise<T> {
    const actor = await this.options.onboarding.authenticate(token, 'customer');
    return withPrincipal(this.options.db, actor, async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${actor.userId},3))`);
      if (storeId) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${storeId},2))`);
      return fn(tx, actor);
    });
  }
  private async storefront(tx: Transaction, storeId: string): Promise<CustomerStorefront> {
    const result = await tx.execute<CustomerStorefront & Record<string, unknown>>(sql`SELECT * FROM salon_customer_store(${storeId}::uuid)`);
    if (!result.rows[0]) throw new BusinessError('STORE_NOT_FOUND', '门店不存在或无权访问', 404);
    return result.rows[0];
  }
  private async context(tx: Transaction, userId: string): Promise<CustomerContext> {
    const profile = await tx.execute<{ first_store_id: string; current_store_id: string }>(sql`SELECT first_store_id,current_store_id FROM customer_profiles WHERE user_id=${userId}`);
    const entries = await tx.execute<{ store_id: string }>(sql`SELECT store_id FROM customer_store_entries WHERE user_id=${userId} GROUP BY store_id ORDER BY max(entered_at) DESC,store_id LIMIT 101`);
    const stores: CustomerStorefront[] = [];
    for (const row of entries.rows.slice(0,100)) stores.push(await this.storefront(tx, row.store_id));
    return { firstStoreId: profile.rows[0]?.first_store_id || null, currentStoreId: profile.rows[0]?.current_store_id || null, stores, hasMore: entries.rows.length > 100 };
  }
  private code(row: ClaimRow): string { return this.hash({ purpose: 'claim-code', id: row.id, customerId: row.customer_id }).slice(0,8).toUpperCase(); }
  private async claim(tx: Transaction, row: ClaimRow): Promise<CustomerMemberClaim> {
    const decision = await readDecision(tx, row.store_id, row.id);
    return { id: row.id, storeId: row.store_id, phoneMasked: row.phone_masked, requestedMemberNo: row.requested_member_no,
      submittedAt: new Date(row.submitted_at).toISOString(), verificationCode: decision ? null : this.code(row), decision };
  }
  async enterStore(token: string, raw: EnterCustomerStoreInput): Promise<CustomerContext> {
    const input = enterCustomerStoreInput.parse(raw); const hash = this.hash(input);
    return this.customer(token, async (tx, actor) => {
      const previous = await tx.execute<{ request_hash: string }>(sql`SELECT request_hash FROM customer_store_entries WHERE user_id=${actor.userId} AND request_id=${input.requestId}`);
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '请求编号已用于不同的门店进入记录', 409);
        return this.context(tx, actor.userId);
      }
      await this.storefront(tx, input.storeId);
      await tx.execute(sql`INSERT INTO customer_profiles(user_id,first_store_id,current_store_id) VALUES(${actor.userId},${input.storeId},${input.storeId}) ON CONFLICT(user_id) DO UPDATE SET current_store_id=excluded.current_store_id`);
      await tx.execute(sql`INSERT INTO customer_store_entries(id,user_id,store_id,request_id,request_hash,entered_at) VALUES(${randomUUID()},${actor.userId},${input.storeId},${input.requestId},${hash},${this.now()})`);
      return this.context(tx, actor.userId);
    });
  }
  async getContext(token: string): Promise<CustomerContext> { return this.customer(token, (tx, actor) => this.context(tx, actor.userId)); }
  async requestClaim(token: string, storeId: string, raw: RequestMemberClaimInput): Promise<CustomerMemberClaim> {
    const input = requestMemberClaimInput.parse(raw); const hash = this.hash({ storeId, ...input });
    return this.customer(token, async (tx, actor) => {
      const previous = await tx.execute<ClaimRow>(sql`SELECT * FROM member_claims WHERE customer_id=${actor.userId} AND request_id=${input.requestId}`);
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '请求编号已用于不同的认领申请', 409);
        return this.claim(tx, previous.rows[0]);
      }
      const entered = await tx.execute(sql`SELECT user_id FROM customer_profiles WHERE user_id=${actor.userId} AND current_store_id=${storeId}`);
      if (!entered.rows.length) throw new BusinessError('STORE_NOT_ENTERED', '请先进入当前门店再申请认领', 409);
      const bound = await tx.execute(sql`SELECT id FROM member_bindings WHERE store_id=${storeId} AND customer_id=${actor.userId} AND revoked_at IS NULL`);
      if (bound.rows.length) throw new BusinessError('MEMBER_ALREADY_BOUND', '你已绑定本店会员，请查看本人资料', 409);
      const pending = await tx.execute<ClaimRow>(sql`SELECT c.* FROM member_claims c WHERE c.store_id=${storeId} AND c.customer_id=${actor.userId}
        AND NOT EXISTS(SELECT 1 FROM member_claim_decisions d WHERE d.store_id=c.store_id AND d.claim_id=c.id) ORDER BY c.submitted_at DESC,c.id LIMIT 1`);
      if (pending.rows[0]) throw new BusinessError('CLAIM_PENDING_EXISTS', '已有认领申请，请查看本人申请进展', 409);
      const id = randomUUID(); const phone = input.phone;
      await tx.execute(sql`INSERT INTO member_claims(id,store_id,customer_id,request_id,request_hash,phone_encrypted,phone_lookup,phone_masked,requested_member_no,submitted_at)
        VALUES(${id},${storeId},${actor.userId},${input.requestId},${hash},${phone ? encryptContact(phone, this.options.encryptionKey) : null},${phone ? this.phoneLookup(storeId,phone) : null},${phone ? phone.slice(0,3)+'****'+phone.slice(-4) : null},${input.memberNo || null},${this.now()})`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'member.claim_requested',${id})`);
      const saved = await tx.execute<ClaimRow>(sql`SELECT * FROM member_claims WHERE id=${id}`);
      return this.claim(tx, saved.rows[0]);
    }, storeId);
  }
  async getMembership(token: string, storeId: string): Promise<CustomerMembership> {
    return this.customer(token, async (tx, actor) => {
      const store = await this.storefront(tx, storeId);
      const result = await tx.execute<ClaimRow>(sql`SELECT * FROM member_claims WHERE store_id=${storeId} AND customer_id=${actor.userId} ORDER BY submitted_at DESC,id LIMIT 101`);
      const bound = await tx.execute<MemberRow>(sql`SELECT m.* FROM member_current_profiles m JOIN member_bindings b ON b.store_id=m.store_id AND b.member_id=m.id WHERE b.store_id=${storeId} AND b.customer_id=${actor.userId} AND b.revoked_at IS NULL`);
      const row = bound.rows[0];
      const holds = await tx.execute(sql`SELECT h.id FROM member_identity_holds h JOIN member_bindings b ON b.store_id=h.store_id AND b.member_id=h.member_id WHERE b.store_id=${storeId} AND b.customer_id=${actor.userId} AND b.revoked_at IS NULL AND h.released_at IS NULL`);
      const revoked = await tx.execute<{id:string;revoked_at:string;revocation_reason:string}>(sql`SELECT id,revoked_at,revocation_reason FROM member_bindings WHERE store_id=${storeId} AND customer_id=${actor.userId} AND revoked_at IS NOT NULL ORDER BY revoked_at DESC,id LIMIT 100`);
      return { store, member: row ? { id: row.id, storeId, memberNo: row.member_no, displayName: row.display_name, phoneMasked: row.phone_masked } : null,
        claims: await Promise.all(result.rows.slice(0,100).map(row => this.claim(tx, row))), hasMore: result.rows.length > 100,
        identityProtection:holds.rows.length?{message:'会员身份争议保护中，请到店补充核验资料；原记录保留'}:null,
        revokedBindings:revoked.rows.map(b=>({id:b.id,revokedAt:new Date(b.revoked_at).toISOString(),reason:b.revocation_reason})) };
    }, storeId);
  }
  async create(token: string, storeId: string, raw: CreateMemberInput, ownerOnly = false): Promise<MemberProfile> {
    const input = createMemberInput.parse(raw); const hash = this.hash({ storeId, ...input });
    return inMerchantStore({ ...this.options, concealStore: ownerOnly }, token, storeId, ownerOnly, async (tx, actor) => {
      const previous = await tx.execute<{ id: string; request_hash: string }>(sql`SELECT id,request_hash FROM members WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '请求编号已用于不同的会员资料', 409);
        return readMember(tx, storeId, previous.rows[0].id);
      }
      const id = randomUUID(); const phone = input.phone;
      await tx.execute(sql`INSERT INTO members(id,store_id,member_no,display_name,phone_encrypted,phone_lookup,phone_masked,source,created_by,request_id,request_hash,created_at)
        VALUES(${id},${storeId},${'HY-'+id.toUpperCase()},${input.displayName},${phone ? encryptContact(phone, this.options.encryptionKey) : null},${phone ? this.phoneLookup(storeId, phone) : null},${phone ? phone.slice(0,3)+'****'+phone.slice(-4) : null},${ownerOnly ? 'owner_web' : 'merchant_mini'},${actor.userId},${input.requestId},${hash},${this.now()})`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'member.created',${id})`);
      return readMember(tx, storeId, id);
    });
  }
  async list(token: string, storeId: string, raw: SearchMembersInput = {}, ownerOnly = false): Promise<MemberDirectory> {
    const input = searchMembersInput.parse(raw);
    return inMerchantStore({ ...this.options, concealStore: ownerOnly }, token, storeId, ownerOnly, async tx => {
      const result = await tx.execute<MemberRow>(sql`SELECT ${memberFields} FROM member_current_profiles m WHERE m.store_id=${storeId}
        ${input.phone ? sql`AND m.phone_lookup=${this.phoneLookup(storeId, input.phone)}` : sql``}
        ${input.memberNo ? sql`AND m.member_no=${input.memberNo}` : sql``} ORDER BY m.created_at DESC,m.id LIMIT 101`);
      return { items: result.rows.slice(0,100).map(memberSummary), limit: 100, hasMore: result.rows.length > 100 };
    });
  }
}
