import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding, StoreAccess } from '@salon/business';
import { connectDatabase, withPrincipal } from '@salon/db';
import { sql } from 'drizzle-orm';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { Pool } from 'pg';

let connection: ReturnType<typeof connectDatabase>;
let onboarding: Onboarding;
let access: StoreAccess;
let admin: string;
const key = randomBytes(32).toString('hex');
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding = new Onboarding({ db: connection.db, encryptionKey: key,
    customerWechat: { exchange: async code => ({ provider: 'development', appId: 'access-customer', subjectId: code }) },
    wechat: { exchange: async code => ({ provider: 'development', appId: 'access-merchant', subjectId: code }) } });
  access = new StoreAccess({ db: connection.db, onboarding });
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'access@test.local', 'access-test-password-only');
  admin = (await onboarding.loginAdmin('access@test.local', 'access-test-password-only')).token;
});

it('顾客身份不能领取员工授权或访问员工资料，同名微信身份按应用分开', async () => {
  const identity = randomUUID(); const { owner, store } = await ownedStore(identity);
  const customer = (await onboarding.loginCustomer(identity)).token;
  const invite = await access.inviteCashier(owner, store.id);
  await expect(access.acceptCashier(customer, invite.code)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await expect(access.selectStore(customer, store.id)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(await onboarding.listStores(customer, 'customer')).toEqual([]);
  await expect(onboarding.getStore(customer, 'customer', store.id)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  expect((await onboarding.authenticate(customer, 'customer')).userId).not.toEqual((await onboarding.authenticate(owner, 'merchant')).userId);
});
afterAll(async () => { await connection?.pool.end(); });

async function ownedStore(ownerIdentity = randomUUID()) {
  const store = await onboarding.createStore(admin, { requestId: randomUUID(), name: '权限测试门店', address: '西安市测试街12号', contactName: '店主', contactPhone: '13800000002' });
  const owner = (await onboarding.loginMerchant(ownerIdentity)).token;
  await onboarding.acceptOwnerInvitation(owner, (await onboarding.createOwnerInvitation(admin, store.id)).code);
  return { store, owner };
}

it('店主邀请收银后，收银可选择两家授权门店，未授权门店不能进入', async () => {
  const a = await ownedStore(); const b = await ownedStore(); const other = await ownedStore();
  const cashier = (await onboarding.loginMerchant(randomUUID())).token;
  for (const { owner, store } of [a, b]) {
    const invite = await access.inviteCashier(owner, store.id);
    await access.acceptCashier(cashier, invite.code);
    expect(await access.selectStore(cashier, store.id)).toMatchObject({ id: store.id, role: 'cashier' });
  }
  expect((await onboarding.listStores(cashier, 'merchant')).map(s => s.id).sort()).toEqual([a.store.id, b.store.id].sort());
  await expect(access.selectStore(cashier, other.store.id)).rejects.toMatchObject({ code: 'STORE_FORBIDDEN' });
  expect(await access.listStaff(a.owner, a.store.id)).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'cashier', status: 'active' })]));
});

it('离职撤权立即拒绝旧会话与旧邀请码，保留历史人员且不影响另一门店', async () => {
  const a = await ownedStore(); const b = await ownedStore();
  const cashier = (await onboarding.loginMerchant(randomUUID())).token;
  const invite = await access.inviteCashier(a.owner, a.store.id);
  await access.acceptCashier(cashier, invite.code);
  await access.acceptCashier(cashier, (await access.inviteCashier(b.owner, b.store.id)).code);
  const staff = (await access.listStaff(a.owner, a.store.id)).find(s => s.role === 'cashier')!;
  await expect(access.inviteCashier(cashier, a.store.id)).rejects.toMatchObject({ code: 'STORE_FORBIDDEN' });
  await expect(access.disableStaff(b.owner, b.store.id, staff.id)).rejects.toMatchObject({ code: 'STAFF_NOT_FOUND' });
  await access.disableStaff(a.owner, a.store.id, staff.id);
  await access.disableStaff(a.owner, a.store.id, staff.id);
  expect((await onboarding.listStores(cashier, 'merchant')).map(s => s.id)).toEqual([b.store.id]);
  await expect(onboarding.getStore(cashier, 'merchant', a.store.id)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
  await expect(access.selectStore(cashier, a.store.id)).rejects.toMatchObject({ code: 'STORE_FORBIDDEN' });
  await expect(access.acceptCashier(cashier, invite.code)).rejects.toMatchObject({ code: 'INVITATION_UNAVAILABLE' });
  expect(await access.listStaff(a.owner, a.store.id)).toContainEqual(expect.objectContaining({ id: staff.id, status: 'disabled' }));
  expect((await access.listAudit(a.owner, a.store.id)).filter(e => e.action === 'staff.disabled')).toHaveLength(1);
  await access.acceptCashier(cashier, (await access.inviteCashier(a.owner, a.store.id)).code);
  expect(await access.selectStore(cashier, a.store.id)).toMatchObject({ role: 'cashier' });
});

it('客服仅能按案件读取店主授权的会员，过期后原会话即时失效并保留访问审计', async () => {
  const { owner, store } = await ownedStore();
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'support@test.local', 'support-test-password-only', 'support');
  const support = (await onboarding.loginAdmin('support@test.local', 'support-test-password-only')).token;
  const supportId = (await onboarding.authenticate(support, 'platform')).userId;
  const memberId = randomUUID(); const hiddenId = randomUUID();
  // Fixture creation only: member onboarding remains T07. Assertions use business Interface.
  const fixtures = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
  try { await fixtures.query('INSERT INTO members(id,store_id,display_name) VALUES($1,$2,$3),($4,$2,$5)', [memberId, store.id, '案件内测试会员', hiddenId, '未授权测试会员']); }
  finally { await fixtures.end(); }
  expect(await onboarding.listStores(support, 'platform')).toEqual([]);
  await expect(onboarding.createOwnerInvitation(support, store.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  const input = { requestId: randomUUID(), storeId: store.id, supportUserId: supportId, reason: '核查会员资料显示问题' };
  const issue = await access.createCase(admin, input);
  expect(await access.createCase(admin, input)).toEqual(issue);
  await expect(access.readCaseMembers(support, issue.id)).rejects.toMatchObject({ code: 'SUPPORT_ACCESS_DENIED' });
  const grantInput = { requestId: randomUUID(), memberIds: [memberId], expiresAt: new Date(Date.now() + 3600_000).toISOString() };
  await access.grantCase(owner, store.id, issue.id, grantInput);
  expect(await access.readCaseMembers(support, issue.id)).toEqual([{ id: memberId, displayName: '案件内测试会员' }]);
  await expect(access.readCaseMember(support, issue.id, hiddenId)).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' });
  const later = new StoreAccess({ db: connection.db, onboarding, now: () => new Date(Date.now() + 3600_001) });
  await expect(later.readCaseMembers(support, issue.id)).rejects.toMatchObject({ code: 'SUPPORT_ACCESS_DENIED' });
  const audit = await access.listAudit(owner, store.id);
  expect(audit).toContainEqual(expect.objectContaining({ action: 'support.members_read', caseId: issue.id, grantId: grantInput.requestId }));
});

it('案件不能跨店挂接会员，其他客服及收银不能授权，撤销与重复请求不能恢复访问', async () => {
  const a = await ownedStore(); const b = await ownedStore();
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'scoped-support@test.local', 'support-test-password-only', 'support');
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'other-support@test.local', 'support-test-password-only', 'support');
  const support = (await onboarding.loginAdmin('scoped-support@test.local', 'support-test-password-only')).token;
  const other = (await onboarding.loginAdmin('other-support@test.local', 'support-test-password-only')).token;
  const input = { requestId: randomUUID(), storeId: a.store.id, supportUserId: (await onboarding.authenticate(support, 'platform')).userId, reason: '授权范围验收案件' };
  await expect(access.createCase(support, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  const issue = await access.createCase(admin, input);
  const memberId = randomUUID(); const foreignId = randomUUID();
  const fixtures = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
  try { await fixtures.query('INSERT INTO members(id,store_id,display_name) VALUES($1,$2,$3),($4,$5,$6)', [memberId,a.store.id,'本店会员',foreignId,b.store.id,'其他门店会员']); }
  finally { await fixtures.end(); }
  const grant = { requestId: randomUUID(), memberIds: [memberId], expiresAt: new Date(Date.now() + 3600_000).toISOString() };
  await expect(access.grantCase(a.owner, a.store.id, issue.id, { ...grant, memberIds: [foreignId] })).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' });
  await expect(access.grantCase(b.owner, b.store.id, issue.id, grant)).rejects.toMatchObject({ code: 'CASE_NOT_FOUND' });
  await expect(access.grantCase(support, a.store.id, issue.id, grant)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await access.grantCase(a.owner, a.store.id, issue.id, grant);
  await expect(access.readCaseMembers(other, issue.id)).rejects.toMatchObject({ code: 'SUPPORT_ACCESS_DENIED' });
  await expect(access.readCaseMembers(admin, issue.id)).rejects.toMatchObject({ code: 'SUPPORT_ACCESS_DENIED' });
  expect(await access.listCases(other, 'platform')).toEqual([]);
  await access.revokeCase(a.owner, a.store.id, issue.id);
  await access.revokeCase(a.owner, a.store.id, issue.id);
  await access.grantCase(a.owner, a.store.id, issue.id, grant);
  await expect(access.readCaseMembers(support, issue.id)).rejects.toMatchObject({ code: 'SUPPORT_ACCESS_DENIED' });
  expect((await access.listAudit(a.owner, a.store.id)).filter(e => e.action === 'support.revoked')).toHaveLength(1);
});

it('数据库 RLS 无门店上下文不读会员，平台管理员不默认读会员，复合外键拒绝跨店授权资源', async () => {
  const a = await ownedStore(); const b = await ownedStore();
  const memberId = randomUUID(); const foreignId = randomUUID();
  const fixtures = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
  try { await fixtures.query('INSERT INTO members(id,store_id,display_name) VALUES($1,$2,$3),($4,$5,$6)', [memberId,a.store.id,'RLS本店',foreignId,b.store.id,'RLS外店']); }
  finally { await fixtures.end(); }
  expect(await access.listMembers(a.owner, a.store.id)).toEqual([{ id: memberId, displayName: 'RLS本店' }]);
  await expect(access.listMembers(a.owner, b.store.id)).rejects.toMatchObject({ code: 'STORE_FORBIDDEN' });
  for (const actor of [await onboarding.authenticate(admin, 'platform'), await onboarding.authenticate(a.owner, 'merchant')]) {
    await withPrincipal(connection.db, actor, async tx => { expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([]); });
  }
  const actor = await onboarding.authenticate(a.owner, 'merchant');
  await withPrincipal(connection.db, actor, async tx => {
    await tx.execute(sql`SELECT set_config('app.store_id',${a.store.id},true),set_config('app.store_role','owner',true)`);
    expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([{ id: memberId }]);
  });
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'rls-support@test.local', 'support-test-password-only', 'support');
  const support = (await onboarding.loginAdmin('rls-support@test.local','support-test-password-only')).token;
  const supportActor = await onboarding.authenticate(support,'platform');
  const issue = await access.createCase(admin, { requestId: randomUUID(), storeId: a.store.id, supportUserId: supportActor.userId, reason: 'RLS直接隔离验收' });
  const grant = { requestId: randomUUID(), memberIds:[memberId], expiresAt: new Date(Date.now()+3600_000).toISOString() };
  await access.grantCase(a.owner,a.store.id,issue.id,grant);
  await expect(withPrincipal(connection.db,actor,async tx => {
    await tx.execute(sql`SELECT set_config('app.store_id',${a.store.id},true),set_config('app.store_role','owner',true)`);
    await tx.execute(sql`INSERT INTO support_grant_members(store_id,grant_id,member_id) VALUES(${a.store.id},${grant.requestId},${foreignId})`);
  })).rejects.toMatchObject({ cause: { code: '23503' } });
  await withPrincipal(connection.db,supportActor,async tx => {
    expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([]);
    await tx.execute(sql`SELECT set_config('app.case_id',${issue.id},true)`);
    expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([{id:memberId}]);
    await tx.execute(sql`SELECT set_config('app.access_time',${grant.expiresAt},true)`);
    expect((await tx.execute(sql`SELECT id FROM members`)).rows).toEqual([]);
  });
  expect((await connection.pool.query('SELECT id FROM members')).rows).toEqual([]);
});

it('收银邀请码过期、重发和并发领取不会产生额外授权', async () => {
  const { owner,store } = await ownedStore();
  const first = (await onboarding.loginMerchant(randomUUID())).token;
  const second = (await onboarding.loginMerchant(randomUUID())).token;
  const old = await access.inviteCashier(owner,store.id);
  const current = await access.inviteCashier(owner,store.id);
  await expect(access.acceptCashier(first,old.code)).rejects.toMatchObject({code:'INVITATION_UNAVAILABLE'});
  const expired = new StoreAccess({db:connection.db,onboarding,now:()=>new Date(current.expiresAt)});
  await expect(expired.acceptCashier(first,current.code)).rejects.toMatchObject({code:'INVITATION_UNAVAILABLE'});
  const results = await Promise.allSettled([access.acceptCashier(first,current.code),access.acceptCashier(second,current.code)]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  const winner = results[0].status==='fulfilled' ? first : second;
  await access.acceptCashier(winner,current.code);
  const staff = (await access.listStaff(owner,store.id)).filter(s=>s.role==='cashier');
  expect(staff).toHaveLength(1);
  await Promise.allSettled([access.acceptCashier(winner,current.code),access.disableStaff(owner,store.id,staff[0].id)]);
  await expect(access.selectStore(winner,store.id)).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
});
