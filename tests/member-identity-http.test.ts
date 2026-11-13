import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding, StoreAccess } from '@salon/business';
import { connectDatabase } from '@salon/db';
import { createApplication } from '../apps/api/src/app';
import { DevelopmentWechatLogin } from '../apps/api/src/wechat';
import { provisionAdmin } from '../packages/business/src/provision-admin';

let app: Awaited<ReturnType<typeof createApplication>>, connection: ReturnType<typeof connectDatabase>, base: string, storeId: string, cookie: string, cashier: string, customer: string;
const origin = 'http://127.0.0.1:5174';
const write = () => ({ Cookie: cookie, Origin: origin, 'X-Merchant-Session': 'cookie' });
function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return fetch(base + '/api' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!); const encryptionKey = randomBytes(32).toString('hex');
  const onboarding = new Onboarding({ db: connection.db, encryptionKey, wechat: new DevelopmentWechatLogin(), customerWechat: new DevelopmentWechatLogin('customer') });
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'member-http@test.local', 'member-http-password');
  const admin = (await onboarding.loginAdmin('member-http@test.local', 'member-http-password')).token;
  const store = await onboarding.createStore(admin, { requestId: randomUUID(), name: '会员HTTP测试店', address: '西安市核验路18号', contactName: '店主', contactPhone: '13800000001' }); storeId = store.id;
  const owner = (await onboarding.loginMerchant('member-http-owner')).token;
  await onboarding.acceptOwnerInvitation(owner, (await onboarding.createOwnerInvitation(admin, storeId)).code);
  cashier = (await onboarding.loginMerchant('member-http-cashier')).token;
  const access = new StoreAccess({ db: connection.db, onboarding }); await access.acceptCashier(cashier, (await access.inviteCashier(owner, storeId)).code);
  app = await createApplication({ db: connection.db, encryptionKey, mode: 'development', ownerOrigin: origin, adminOrigin: 'http://127.0.0.1:5173' });
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  cookie = (await request('/auth/merchant/development', { identity: 'member-http-owner' }, { Origin: origin, 'X-Merchant-Session': 'cookie' })).headers.get('set-cookie')!;
  customer = (await (await request('/auth/customer/development', { identity: 'member-http-customer' })).json()).token;
});
afterAll(async () => { await app?.close(); await connection?.pool.end(); });

it('Web建档与认领核验受Cookie/Origin保护，顾客独立Bearer申请并查本人，收银只有现场操作', async () => {
  const path = `/merchant/owner/stores/${storeId}/member-directory`;
  const input = { requestId: randomUUID(), displayName: 'HTTP会员', phone: '13800000008' };
  expect((await request(path, input, { Cookie: cookie })).status).toBe(403);
  expect((await request(path, input, { ...write(), Origin: 'https://evil.example' })).status).toBe(403);
  const response = await request(path, input, write()); expect(response.status).toBe(200); const member = await response.json();
  expect(member).toMatchObject({ phoneMasked: '138****0008', source: 'owner_web' }); expect(JSON.stringify(member)).not.toContain(input.phone);
  expect(await (await request(path, input, write())).json()).toEqual(member);
  expect((await request(path, { ...input, balanceFen: '50000' }, write())).status).toBe(400);
  expect((await request(path)).status).toBe(401);
  expect((await request(`/merchant/owner/stores/${randomUUID()}/member-directory`, undefined, { Cookie: cookie })).status).toBe(404);
  const customerAuth = { Authorization: `Bearer ${customer}` };
  expect((await request('/customer/context', undefined, { Authorization: `Bearer ${cashier}` })).status).toBe(401);
  expect((await request('/customer/stores/enter', { requestId: randomUUID(), storeId }, customerAuth)).status).toBe(200);
  const pendingResponse = await request(`/customer/stores/${storeId}/member-claims`, { requestId: randomUUID(), phone: input.phone }, customerAuth);
  expect(pendingResponse.status).toBe(200); const pending = await pendingResponse.json();
  expect(JSON.stringify(pending)).not.toContain(member.id); expect(JSON.stringify(pending)).not.toContain(member.displayName);
  const claimPath = `/merchant/owner/stores/${storeId}/member-claims`;
  expect((await request(claimPath, undefined, customerAuth)).status).toBe(400);
  const list = await (await request(claimPath, undefined, { Cookie: cookie })).json(); expect(list.items[0].candidates[0].id).toBe(member.id); expect(JSON.stringify(list)).not.toContain(pending.verificationCode);
  const decision = { requestId: randomUUID(), outcome: 'approved', memberId: member.id, verificationCode: pending.verificationCode, identityVerified: true, reason: '已核验顾客申请与原消费凭据' };
  expect((await request(`${claimPath}/${pending.id}/decision`, decision, { ...write(), 'Content-Type': 'text/plain' })).status).toBe(400);
  const cashierCookie = (await request('/auth/merchant/development', { identity: 'member-http-cashier' }, { Origin: origin, 'X-Merchant-Session': 'cookie' })).headers.get('set-cookie')!;
  expect((await request(`${claimPath}/${pending.id}/decision`, decision, { ...write(), Cookie: cashierCookie })).status).toBe(404);
  expect((await request(`${claimPath}/${pending.id}/decision`, { ...decision, identityVerified: false }, write())).status).toBe(400);
  expect((await request(`${claimPath}/${pending.id}/decision`, decision, write())).status).toBe(200);
  expect(await (await request(`/customer/stores/${storeId}/membership`, undefined, customerAuth)).json()).toMatchObject({ member: { id: member.id } });
  expect((await request(`/merchant/stores/${storeId}/member-directory`, { requestId: randomUUID() }, { Authorization: `Bearer ${cashier}` })).status).toBe(200);
  expect((await request(`/merchant/stores/${storeId}/member-claims/${pending.id}/decision`, decision, { Authorization: `Bearer ${cashier}` })).status).toBe(404);
  await request('/auth/customer/logout', {}, customerAuth);
  expect((await request('/customer/context', undefined, customerAuth)).status).toBe(401);
});
