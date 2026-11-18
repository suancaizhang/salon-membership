import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { createStoreInput, type CreateStoreInput, type StoreSummary, type SessionResult, type OwnerInvitation } from '@salon/contracts';
import { withPrincipal, type Database, type Principal, type Transaction } from '@salon/db';
import { digest, encryptContact, newToken, verifyPassword } from './crypto';

export class BusinessError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) { super(message); }
}
interface StoreRow extends Record<string, unknown> {
  id: string; name: string; address: string; status: 'configuration'; created_at: string; owner_assigned: boolean;
}
const storeFields = sql`stores.id, stores.name, stores.address, stores.status, stores.created_at,
  EXISTS (SELECT 1 FROM store_staff WHERE store_staff.store_id = stores.id AND role='owner' AND status='active') AS owner_assigned`;
const summary = (row: StoreRow): StoreSummary => ({ id: row.id, name: row.name, address: row.address, status: row.status,
  ownerAssigned: row.owner_assigned, createdAt: new Date(row.created_at).toISOString() });

export interface WechatLogin {
  exchange(code: string): Promise<{ provider: 'wechat' | 'development'; appId: string; subjectId: string }>;
}
export interface OnboardingOptions { db: Database; encryptionKey: string; now?: () => Date; wechat: WechatLogin; customerWechat?: WechatLogin }

export class Onboarding {
  private readonly db: Database;
  private readonly now: () => Date;
  constructor(private readonly options: OnboardingOptions) {
    if (!/^[a-f0-9]{64}$/i.test(options.encryptionKey)) throw new Error('DATA_ENCRYPTION_KEY 必须是32字节十六进制密钥');
    this.db = options.db;
    this.now = options.now || (() => new Date());
  }

  async loginAdmin(email: string, password: string): Promise<SessionResult> {
    const result = await this.db.execute<{ user_id: string; password_hash: string }>(sql`
      SELECT p.user_id, p.password_hash FROM platform_accounts p JOIN users u ON u.id=p.user_id
      WHERE p.email=${email.trim().toLowerCase()} AND u.status='active'`);
    const account = result.rows[0];
    if (!await verifyPassword(password, account?.password_hash)) throw new BusinessError('INVALID_CREDENTIALS', '账号或密码不正确', 401);
    return this.issueSession(this.db, account.user_id, 'platform');
  }

  private async issueSession(db: Database | Transaction, userId: string, client: Principal['client']): Promise<SessionResult> {
    const token = newToken();
    const expiresAt = new Date(this.now().getTime() + 8 * 60 * 60 * 1000);
    await db.execute(sql`INSERT INTO sessions(token_hash, user_id, client, expires_at) VALUES(${digest(token)}, ${userId}, ${client}, ${expiresAt.toISOString()})`);
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async authenticate(token: string, client: Principal['client']): Promise<Principal> {
    const result = await this.db.execute<{ user_id: string; role: 'admin' | 'support' | null }>(sql`
      SELECT s.user_id, p.role FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN platform_accounts p ON p.user_id=s.user_id
      WHERE s.token_hash=${digest(token)} AND s.client=${client} AND s.revoked_at IS NULL
      AND s.expires_at > ${this.now().toISOString()} AND u.status='active'
      AND (${client} <> 'platform' OR EXISTS(SELECT 1 FROM platform_accounts p WHERE p.user_id=s.user_id))`);
    if (!result.rows[0]) throw new BusinessError('UNAUTHENTICATED', '登录已失效，请重新登录', 401);
    return { userId: result.rows[0].user_id, client, ...(client === 'platform' ? { platformRole: result.rows[0].role! } : {}) };
  }

  async createStore(adminToken: string, raw: CreateStoreInput): Promise<StoreSummary> {
    const actor = await this.authenticate(adminToken, 'platform');
    if (actor.platformRole !== 'admin') throw new BusinessError('FORBIDDEN', '仅平台管理员可开通门店', 403);
    const input = createStoreInput.parse(raw);
    return withPrincipal(this.db, actor, async tx => {
      const requestHash = digest(JSON.stringify(input));
      const id = randomUUID();
      const created = await tx.execute(sql`INSERT INTO stores(id, request_id, request_hash, name, address, contact_name, contact_phone_encrypted)
        VALUES(${id}, ${input.requestId}, ${requestHash}, ${input.name}, ${input.address}, ${input.contactName}, ${encryptContact(input.contactPhone, this.options.encryptionKey)})
        ON CONFLICT(request_id) DO NOTHING RETURNING id`);
      const saved = await tx.execute<StoreRow & { request_hash: string }>(sql`SELECT ${storeFields}, request_hash FROM stores WHERE request_id=${input.requestId}`);
      if (saved.rows[0].request_hash !== requestHash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '此请求编号已用于不同的门店资料', 409);
      if (created.rows.length) await this.audit(tx, actor, id, 'store.created', id);
      return summary(saved.rows[0]);
    });
  }

  async listStores(token: string, client: Principal['client']): Promise<StoreSummary[]> {
    const actor = await this.authenticate(token, client);
    return withPrincipal(this.db, actor, async tx => {
      const rows = await tx.execute<StoreRow>(sql`SELECT ${storeFields} FROM stores ORDER BY stores.created_at DESC, stores.id`);
      return rows.rows.map(summary);
    });
  }

  async getStore(token: string, client: Principal['client'], storeId: string): Promise<StoreSummary> {
    const actor = await this.authenticate(token, client);
    return withPrincipal(this.db, actor, async tx => {
      const result = await tx.execute<StoreRow>(sql`SELECT ${storeFields} FROM stores WHERE stores.id=${storeId}`);
      if (!result.rows[0]) throw new BusinessError('STORE_NOT_FOUND', '门店不存在或无权访问', 404);
      return summary(result.rows[0]);
    });
  }

  async logout(token: string, client: Principal['client']): Promise<void> {
    await this.db.execute(sql`UPDATE sessions SET revoked_at=${this.now().toISOString()}
      WHERE token_hash=${digest(token)} AND client=${client} AND revoked_at IS NULL`);
  }

  async loginMerchant(code: string): Promise<SessionResult> {
    return this.loginWechat(code, 'merchant', this.options.wechat);
  }

  async loginCustomer(code: string): Promise<SessionResult> {
    if (!this.options.customerWechat) throw new BusinessError('WECHAT_NOT_CONFIGURED', '尚未配置顾客微信登录', 503);
    return this.loginWechat(code, 'customer', this.options.customerWechat);
  }

  private async loginWechat(code: string, client: 'merchant' | 'customer', adapter: WechatLogin): Promise<SessionResult> {
    const identity = await adapter.exchange(code);
    return this.db.transaction(async tx => {
      const identityKey = `${identity.provider}:${identity.appId}:${identity.subjectId}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${identityKey}, 0))`);
      const existing = await tx.execute<{ user_id: string; status: string }>(sql`
        SELECT i.user_id, u.status FROM auth_identities i JOIN users u ON u.id=i.user_id
        WHERE i.provider=${identity.provider} AND i.app_id=${identity.appId} AND i.subject_id=${identity.subjectId}`);
      let userId = existing.rows[0]?.user_id;
      if (userId && existing.rows[0].status !== 'active') throw new BusinessError('ACCOUNT_DISABLED', '账号已停用，请联系平台', 403);
      if (!userId) {
        userId = randomUUID();
        await tx.execute(sql`INSERT INTO users(id) VALUES(${userId})`);
        await tx.execute(sql`INSERT INTO auth_identities(id, user_id, provider, app_id, subject_id)
          VALUES(${randomUUID()}, ${userId}, ${identity.provider}, ${identity.appId}, ${identity.subjectId})`);
      }
      return this.issueSession(tx, userId, client);
    });
  }

  async createOwnerInvitation(adminToken: string, storeId: string): Promise<OwnerInvitation> {
    const actor = await this.authenticate(adminToken, 'platform');
    if (actor.platformRole !== 'admin') throw new BusinessError('FORBIDDEN', '仅平台管理员可授权店主', 403);
    return withPrincipal(this.db, actor, async tx => {
      const stores = await tx.execute<{ name: string }>(sql`SELECT name FROM stores WHERE id=${storeId} FOR UPDATE`);
      if (!stores.rows[0]) throw new BusinessError('STORE_NOT_FOUND', '门店不存在或无权访问', 404);
      const owner = await tx.execute(sql`SELECT id FROM store_staff WHERE store_id=${storeId} AND role='owner' AND status='active'`);
      if (owner.rows.length) throw new BusinessError('OWNER_ALREADY_ASSIGNED', '门店已绑定店主，不能重新领取', 409);
      await tx.execute(sql`UPDATE owner_invitations SET revoked_at=${this.now().toISOString()} WHERE store_id=${storeId} AND consumed_at IS NULL AND revoked_at IS NULL`);
      const code = newToken();
      const id = randomUUID();
      const expiresAt = new Date(this.now().getTime() + 24 * 60 * 60 * 1000).toISOString();
      await tx.execute(sql`INSERT INTO owner_invitations(id, store_id, token_hash, expires_at, created_by)
        VALUES(${id}, ${storeId}, ${digest(code)}, ${expiresAt}, ${actor.userId})`);
      await this.audit(tx, actor, storeId, 'owner.invitation_issued', id);
      return { code, expiresAt, storeName: stores.rows[0].name };
    });
  }

  async acceptOwnerInvitation(merchantToken: string, code: string): Promise<StoreSummary> {
    const actor = await this.authenticate(merchantToken, 'merchant');
    return withPrincipal(this.db, actor, async tx => {
      const invalid = () => new BusinessError('INVITATION_UNAVAILABLE', '授权码无效、已过期或已被领取，请联系平台', 409);
      const found = await tx.execute<{ store_id: string }>(sql`SELECT store_id FROM owner_invitations WHERE token_hash=${digest(code)}`);
      if (!found.rows[0]) throw invalid();
      const storeId = found.rows[0].store_id;
      // Narrow escalation stays inside this verified capability transaction.
      // Lock order is always store -> invitation, including regeneration.
      await tx.execute(sql`SELECT set_config('app.platform_admin', 'true', true)`);
      await tx.execute(sql`SELECT id FROM stores WHERE id=${storeId} FOR UPDATE`);
      const result = await tx.execute<{ id: string; consumed_by: string | null; revoked_at: string | null; expires_at: string }>(sql`
        SELECT id, consumed_by, revoked_at, expires_at FROM owner_invitations WHERE token_hash=${digest(code)} FOR UPDATE`);
      const invitation = result.rows[0];
      if (invitation.consumed_by) {
        if (invitation.consumed_by !== actor.userId) throw invalid();
      } else {
        if (invitation.revoked_at || new Date(invitation.expires_at) <= this.now()) throw invalid();
        const owner = await tx.execute(sql`SELECT id FROM store_staff WHERE store_id=${storeId} AND role='owner' AND status='active'`);
        if (owner.rows.length) throw invalid();
        await tx.execute(sql`INSERT INTO store_staff(id, store_id, user_id, role) VALUES(${randomUUID()}, ${storeId}, ${actor.userId}, 'owner')`);
        await tx.execute(sql`UPDATE owner_invitations SET consumed_by=${actor.userId}, consumed_at=${this.now().toISOString()} WHERE id=${invitation.id}`);
        await this.audit(tx, actor, storeId, 'owner.invitation_accepted', invitation.id);
      }
      await tx.execute(sql`SELECT set_config('app.platform_admin', 'false', true)`);
      const stores = await tx.execute<StoreRow>(sql`SELECT ${storeFields} FROM stores WHERE stores.id=${storeId}`);
      if (!stores.rows[0]) throw invalid();
      return summary(stores.rows[0]);
    });
  }

  private async audit(tx: Transaction, actor: Principal, storeId: string, action: string, subjectId: string) {
    await tx.execute(sql`INSERT INTO audit_logs(id, store_id, actor_id, action, subject_id)
      VALUES(${randomUUID()}, ${storeId}, ${actor.userId}, ${action}, ${subjectId})`);
  }
}

export { StoreAccess } from './store-access';
export { ServiceOrders } from './service-orders';
export { CashSettlement } from './cash-settlement';
export { OrderAdjustments } from './order-adjustments';
export { OwnerManagement } from './owner-management';
export { CashRefunds } from './cash-refunds';
export { MemberIdentity } from './member-identity';
export { MemberRecovery } from './member-recovery';
export { PurchaseAgreements } from './purchase-agreements';
export { CashTopups } from './cash-topups';
export { StoredValueConsumption } from './stored-value';
export { PunchCards } from './punch-cards';


export {BenefitRefunds} from './benefit-refunds';

export {CardReturns} from './card-returns';

export { Payments, SimulatedPaymentAdapter, assertSimulationEnabled, type PaymentAdapter } from './payments';
export {WechatPay,type WechatPayOptions,type WechatPayProfile,type WechatPaymentContext} from './wechat-pay';

export {AlipayPay,type AlipayOptions,type AlipayProfile,type AlipayContext} from './alipay-pay';

export {MixedSettlements} from './mixed-settlements';

export {PaymentResolutions} from './payment-resolutions';
export {ChannelRefunds} from './channel-refunds';

export {MemberImports} from './member-imports';
export {Reconciliation} from './reconciliation';
export {Subscriptions} from './subscriptions';
export {SubscriptionRefunds,softwareRefundError} from './subscription-refunds';
export {StoreOperations,operationError} from './operations';
export {OperationCases,operationCaseError} from './operation-cases';
export {BenefitTransfers,transferError} from './transfers';
export {ExitHandovers,exitError} from './exits';
export {PilotPrograms,pilotError} from './pilots';
