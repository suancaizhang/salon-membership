import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { connectDatabase } from '@salon/db';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { createApplication } from '../apps/api/src/app';

let app: Awaited<ReturnType<typeof createApplication>>;
let db: ReturnType<typeof connectDatabase>;
let base: string;
beforeAll(async () => {
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'http@test.local', 'http-test-password-only');
  db = connectDatabase(process.env.TEST_DATABASE_URL!);
  app = await createApplication({ db: db.db, encryptionKey: randomBytes(32).toString('hex'),
    mode: 'development', adminOrigin: 'http://127.0.0.1:5173',
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => { await app?.close(); await db?.pool.end(); });

it('平台用HttpOnly会话创建门店，商家通过独立登录和授权流程获取自己的门店', async () => {
  const request = (path: string, body?: unknown, headers: Record<string, string> = {}) => fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const login = await request('/auth/platform/login', { email: 'http@test.local', password: 'http-test-password-only' });
  expect(login.status).toBe(200);
  const cookie = login.headers.get('set-cookie')!;
  expect(cookie).toContain('HttpOnly');
  expect(await login.json()).not.toHaveProperty('token');
  const created = await request('/platform/stores', { requestId: randomUUID(), name: 'HTTP 测试店', address: '西安市测试路11号', contactName: '店主', contactPhone: '13800000005' }, { Cookie: cookie });
  expect(created.status).toBe(201);
  const store = await created.json();
  const invite = await (await request(`/platform/stores/${store.id}/owner-invitation`, {}, { Cookie: cookie })).json();
  const merchant = await (await request('/auth/merchant/development', { identity: 'http-owner' })).json();
  const authorization = { Authorization: `Bearer ${merchant.token}` };
  expect(await (await request('/merchant/stores', undefined, authorization)).json()).toEqual([]);
  expect((await request('/merchant/owner-invitation', { code: invite.code }, authorization)).status).toBe(200);
  expect(await (await request('/merchant/stores', undefined, authorization)).json()).toMatchObject([{ id: store.id, ownerAssigned: true }]);
});

it('拒绝跨站平台写入、缺少登录和伪造平台角色', async () => {
  const payload = { requestId: randomUUID(), name: '不应创建', address: '西安市测试地址', contactName: '店主', contactPhone: '13800000005' };
  const crossSite = await fetch(base + '/api/platform/stores', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://untrusted.example' }, body: JSON.stringify(payload) });
  expect(crossSite.status).toBe(403);
  const noSession = await fetch(base + '/api/platform/stores', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' }, body: JSON.stringify(payload) });
  expect(noSession.status).toBe(401);
  const forged = await fetch(base + '/api/auth/merchant/development', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'attacker', role: 'platform' }) });
  expect(forged.status).toBe(400);
});

it('错误JSON请求返回明确的400，不显示内部错误', async () => {
  const response = await fetch(base + '/api/auth/merchant/development', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid-json' });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: 'INVALID_JSON' });
});

it('HTTP 员工邀请、门店选择与离职即时撤权，顾客令牌不能混用', async () => {
  const request = (path: string, body?: unknown, headers: Record<string,string> = {}) => fetch(base + '/api' + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = await request('/auth/platform/login', { email: 'http@test.local', password: 'http-test-password-only' });
  const platform = { Cookie: login.headers.get('set-cookie')! };
  const store = await (await request('/platform/stores', { requestId: randomUUID(), name: '员工 HTTP 测试店', address: '西安市测试路12号', contactName: '店主', contactPhone: '13800000005' }, platform)).json();
  const ownerCode = await (await request(`/platform/stores/${store.id}/owner-invitation`, {}, platform)).json();
  const owner = await (await request('/auth/merchant/development', { identity: 'http-staff-owner' })).json();
  const auth = { Authorization: `Bearer ${owner.token}` };
  await request('/merchant/owner-invitation', { code: ownerCode.code }, auth);
  const invited = await request(`/merchant/stores/${store.id}/cashier-invitation`, {}, auth);
  expect(invited.status).toBe(201);
  const invite = await invited.json();
  const cashier = await (await request('/auth/merchant/development', { identity: 'http-cashier' })).json();
  const cashierAuth = { Authorization: `Bearer ${cashier.token}` };
  expect((await request('/merchant/cashier-invitation', { code: invite.code }, cashierAuth)).status).toBe(200);
  expect(await (await request(`/merchant/stores/${store.id}/select`, {}, cashierAuth)).json()).toMatchObject({ role: 'cashier' });
  const customer = await (await request('/auth/customer/development', { identity: 'http-staff-owner' })).json();
  expect((await request(`/merchant/stores/${store.id}/staff`, undefined, { Authorization: `Bearer ${customer.token}` })).status).toBe(401);
  expect((await request(`/merchant/stores/${store.id}/cashier-invitation`, {}, cashierAuth)).status).toBe(403);
  const staff = await (await request(`/merchant/stores/${store.id}/staff`, undefined, auth)).json();
  expect((await request(`/merchant/stores/${store.id}/staff/${staff.find((s: {role:string}) => s.role === 'cashier').id}/disable`, {}, auth)).status).toBe(200);
  expect(await (await request('/merchant/stores', undefined, cashierAuth)).json()).toEqual([]);
  expect((await request(`/merchant/stores/${store.id}/select`, {}, cashierAuth)).status).toBe(403);
});

it('HTTP 案件由管理员分配，客服只看到本人案件且无法绕过店主授权', async () => {
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'http-support@test.local', 'http-support-password-only', 'support');
  const request = (path: string, body?: unknown, cookie = '') => fetch(base + '/api' + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const adminCookie = (await request('/auth/platform/login', { email: 'http@test.local', password: 'http-test-password-only' })).headers.get('set-cookie')!;
  const supportCookie = (await request('/auth/platform/login', { email: 'http-support@test.local', password: 'http-support-password-only' })).headers.get('set-cookie')!;
  const me = await (await request('/auth/platform/me', undefined, supportCookie)).json();
  expect(me.role).toBe('support');
  const store = await (await request('/platform/stores', { requestId: randomUUID(), name: '案件 HTTP 测试店', address: '西安市测试路13号', contactName: '店主', contactPhone: '13800000005' }, adminCookie)).json();
  const payload = { requestId: randomUUID(), storeId: store.id, supportUserId: me.userId, reason: '客服案件范围验收' };
  expect((await request('/platform/cases', payload, supportCookie)).status).toBe(403);
  const created = await request('/platform/cases', payload, adminCookie);
  expect(created.status).toBe(201);
  const issue = await created.json();
  expect(await (await request('/platform/stores', undefined, supportCookie)).json()).toEqual([]);
  expect(await (await request('/platform/cases', undefined, supportCookie)).json()).toContainEqual(expect.objectContaining({ id: issue.id }));
  expect((await request(`/platform/cases/${issue.id}/members`, undefined, supportCookie)).status).toBe(403);
  expect((await request(`/platform/cases/${issue.id}/members/${randomUUID()}`, undefined, supportCookie)).status).toBe(403);
});
