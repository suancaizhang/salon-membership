import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding, ServiceOrders, CashSettlement, StoreAccess } from '@salon/business';
import { connectDatabase } from '@salon/db';
import { createApplication } from '../apps/api/src/app';
import { DevelopmentWechatLogin } from '../apps/api/src/wechat';
import { provisionAdmin } from '../packages/business/src/provision-admin';

let app: Awaited<ReturnType<typeof createApplication>>, connection: ReturnType<typeof connectDatabase>;
let base: string, storeId: string, orderId: string, cashier: string, cookie: string;
const origin = 'http://127.0.0.1:5174';
const write = () => ({ Cookie: cookie, Origin: origin, 'X-Merchant-Session': 'cookie' });
function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return fetch(base + '/api' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!); const key = randomBytes(32).toString('hex');
  const onboarding = new Onboarding({ db: connection.db, encryptionKey: key, wechat: new DevelopmentWechatLogin() });
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'refund-http@test.local', 'refund-http-password');
  const admin = (await onboarding.loginAdmin('refund-http@test.local', 'refund-http-password')).token;
  const store = await onboarding.createStore(admin, { requestId: randomUUID(), name: '退款HTTP测试店', address: '西安市测试路88号', contactName: '店主', contactPhone: '13800000001' }); storeId = store.id;
  const owner = (await onboarding.loginMerchant('refund-http-owner')).token;
  await onboarding.acceptOwnerInvitation(owner, (await onboarding.createOwnerInvitation(admin, storeId)).code);
  cashier = (await onboarding.loginMerchant('refund-http-cashier')).token;
  await new StoreAccess({ db: connection.db, onboarding }).acceptCashier(cashier, (await new StoreAccess({ db: connection.db, onboarding }).inviteCashier(owner, storeId)).code);
  const orders = new ServiceOrders({ db: connection.db, onboarding });
  const service = await orders.publishService(owner, storeId, { requestId: randomUUID(), serviceId: randomUUID(), expectedVersion: 0, name: '洗剪吹', priceFen: '5800', active: true });
  const staff = await orders.saveServiceStaff(owner, storeId, { requestId: randomUUID(), staffId: randomUUID(), expectedVersion: 0, name: '师傅', active: true });
  const order = await orders.createWalkIn(cashier, storeId, { requestId: randomUUID(), serviceStaffId: staff.id, items: [{ serviceId: service.id, serviceVersion: 1, quantity: 1 }] }); orderId = order.id;
  await new CashSettlement({ db: connection.db, onboarding }).settleCash(cashier, storeId, orderId, { requestId: randomUUID(), amountFen: '5800', cashReceived: true, serviceOccurredAt: new Date().toISOString() });
  app = await createApplication({ db: connection.db, encryptionKey: key, mode: 'development', ownerOrigin: origin, adminOrigin: 'http://127.0.0.1:5173' });
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  cookie = (await request('/auth/merchant/development', { identity: 'refund-http-owner' }, { Origin: origin, 'X-Merchant-Session': 'cookie' })).headers.get('set-cookie')!;
});
afterAll(async () => { await app?.close(); await connection?.pool.end(); });

it('收银Bearer只申请，店主Cookie经Origin校验完成，重试不重复且原单与退款日回查', async () => {
  const path = `/merchant/owner/stores/${storeId}/cash-refunds`;
  const list = await request(path, undefined, { Cookie: cookie }); expect(list.status).toBe(200);
  expect((await list.json()).items[0]).toMatchObject({ receipt: { orderId }, request: null });
  const bearer = { Authorization: `Bearer ${cashier}` };
  const empty = await request(`/merchant/stores/${storeId}/orders/${orderId}/cash-refund`, undefined, bearer);
  expect(empty.status).toBe(200); expect(await empty.json()).toBeNull();
  const pendingResponse = await request(`/merchant/stores/${storeId}/orders/${orderId}/cash-refund`, { requestId: randomUUID(), kind: 'refund', reason: '顾客取消服务' }, bearer);
  expect(pendingResponse.status).toBe(200); const pending = await pendingResponse.json();
  const completePath = path + `/${pending.id}/complete`;
  const input = { requestId: randomUUID(), kind: 'refund', cashReturned: true, evidence: '顾客已签字退款单 HTTP-001', occurredAt: new Date().toISOString() };
  expect((await request(completePath, input, { Cookie: cookie })).status).toBe(403);
  expect((await request(completePath, input, { ...write(), Origin: 'https://evil.example' })).status).toBe(403);
  expect((await request(completePath, input, { ...write(), 'Content-Type': 'text/plain' })).status).toBe(400);
  expect((await request(completePath, input, { ...write(), Authorization: `Bearer ${cashier}` })).status).toBe(400);
  expect((await request(completePath, input, { Origin: origin, Authorization: `Bearer ${cashier}` })).status).toBe(400);
  const cashierCookie = (await request('/auth/merchant/development', { identity: 'refund-http-cashier' }, { Origin: origin, 'X-Merchant-Session': 'cookie' })).headers.get('set-cookie')!;
  expect((await request(completePath, input, { ...write(), Cookie: cashierCookie })).status).toBe(404);
  const saved = await request(completePath, input, write()); expect(saved.status).toBe(200); const result = await saved.json();
  expect(result.completion).toMatchObject({ amountFen: '5800' });
  expect(await (await request(completePath, input, write())).json()).toEqual(result);
  const duplicate = await request(completePath, { ...input, requestId: randomUUID() }, write()); expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toMatchObject({ code: 'REFUND_ALREADY_COMPLETED' });
  expect(await (await request(`/merchant/stores/${storeId}/orders/${orderId}/cash-refund`, undefined, bearer)).json()).toEqual(result);
  expect((await request(path)).status).toBe(401);
  expect((await request(path + '/day/2026-02-30', undefined, { Cookie: cookie })).status).toBe(400);
  expect((await request(`/merchant/owner/stores/${randomUUID()}/cash-refunds`, undefined, { Cookie: cookie })).status).toBe(404);
});
