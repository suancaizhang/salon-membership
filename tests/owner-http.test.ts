import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding } from '@salon/business';
import { connectDatabase } from '@salon/db';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { createApplication } from '../apps/api/src/app';
import { DevelopmentWechatLogin } from '../apps/api/src/wechat';

let app: Awaited<ReturnType<typeof createApplication>>;
let connection: ReturnType<typeof connectDatabase>;
let base: string;
let storeId: string;
const encryptionKey = randomBytes(32).toString('hex');
let clock: number;
const ownerOrigin = 'http://127.0.0.1:5174';
const adminOrigin = 'http://127.0.0.1:5173';
function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return fetch(base + '/api' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
function login(identity = 'web-owner') {
  return request('/auth/merchant/development', { identity }, { Origin: ownerOrigin, 'X-Merchant-Session': 'cookie' });
}
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!);
  const onboarding = new Onboarding({ db: connection.db, encryptionKey, wechat: new DevelopmentWechatLogin() });
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'web-http@test.local', 'web-http-password');
  const admin = (await onboarding.loginAdmin('web-http@test.local', 'web-http-password')).token;
  const store = await onboarding.createStore(admin, { requestId: randomUUID(), name: 'Web授权测试店', address: '西安市测试路29号', contactName: '店主', contactPhone: '13800000001' });
  storeId = store.id;
  const owner = (await onboarding.loginMerchant('web-owner')).token;
  await onboarding.acceptOwnerInvitation(owner, (await onboarding.createOwnerInvitation(admin, storeId)).code);
});
beforeEach(async () => {
  clock = Date.now();
  app = await createApplication({ db: connection.db, encryptionKey, mode: 'development', adminOrigin, ownerOrigin, now: () => new Date(clock) });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterEach(async () => { await app?.close(); });
afterAll(async () => { await connection?.pool.end(); });

it('浏览器开发登录只下发商家HttpOnly Cookie，可恢复本人门店，原Bearer登录仍可用', async () => {
  const response = await login();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ expiresAt: expect.any(String) });
  const cookie = response.headers.get('set-cookie')!;
  expect(cookie).toContain('merchant_session=');
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Strict');
  expect(cookie).toContain('Path=/api');
  expect(cookie).not.toContain('platform_session');
  expect(await (await request('/merchant/owner/stores', undefined, { Cookie: cookie })).json()).toMatchObject([{ id: storeId }]);
  expect((await request('/merchant/owner/stores')).status).toBe(401);
  const legacy = await request('/auth/merchant/development', { identity: 'web-owner' });
  expect(legacy.headers.get('set-cookie')).toBeNull();
  const bearer = (await legacy.json()).token;
  expect(await (await request('/merchant/stores', undefined, { Authorization: `Bearer ${bearer}` })).json()).toMatchObject([{ id: storeId }]);
});

it('Cookie入口拒绝缺失、空和伪装Origin、跨站读取及混合凭据，失败不签发Cookie', async () => {
  for (const origin of [undefined, 'null', '', 'https://evil.example', ownerOrigin + '.evil.example', adminOrigin]) {
    const response = await request('/auth/merchant/development', { identity: 'csrf-owner' }, {
      'X-Merchant-Session': 'cookie', ...(origin === undefined ? {} : { Origin: origin }),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('set-cookie')).toBeNull();
  }
  expect((await request('/auth/merchant/development', { identity: 'csrf-owner' }, { Origin: 'https://evil.example' })).status).toBe(403);
  const cookie = (await login()).headers.get('set-cookie')!;
  expect((await request('/merchant/owner/stores', undefined, { Cookie: cookie, Origin: adminOrigin })).status).toBe(403);
  expect((await request('/merchant/owner/stores', undefined, { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
  const mixed = await request('/merchant/owner/stores', undefined, { Cookie: cookie, Authorization: 'Bearer invalid' });
  expect(mixed.status).toBe(400);
  expect(await mixed.json()).toMatchObject({ code: 'AMBIGUOUS_CREDENTIALS' });
  expect((await request('/auth/merchant/development', { identity: 'csrf-owner' }, {
    Origin: ownerOrigin, 'X-Merchant-Session': 'cookie', Authorization: 'Bearer invalid',
  })).status).toBe(400);
});

it('退出撤销当前Cookie，重放失效，独立Bearer及平台会话继续有效且不能混用身份', async () => {
  const cookie = (await login()).headers.get('set-cookie')!;
  const bearer = (await (await request('/auth/merchant/development', { identity: 'web-owner' })).json()).token;
  const platform = (await request('/auth/platform/login', { email: 'web-http@test.local', password: 'web-http-password' }, { Origin: adminOrigin })).headers.get('set-cookie')!;
  const merchantCredentials: Record<string, string>[] = [{ Cookie: cookie }, { Authorization: `Bearer ${bearer}` }, { Cookie: `platform_session=${cookie.split('=')[1].split(';')[0]}` }];
  for (const headers of merchantCredentials) {
    expect((await request('/platform/stores', undefined, headers)).status).toBe(401);
    expect((await request('/platform/stores', { requestId: randomUUID(), name: '不能创建', address: '西安市测试路99号', contactName: '店主', contactPhone: '13800000001' }, { ...headers, Origin: adminOrigin })).status).toBe(401);
  }
  expect((await request('/merchant/owner/stores', undefined, { Cookie: platform })).status).toBe(401);
  expect((await request(`/merchant/stores/${storeId}/cashier-invitation`, {}, { Cookie: cookie })).status).toBe(401);
  expect((await request('/auth/merchant/logout', {}, { Cookie: cookie, 'X-Merchant-Session': 'cookie', Origin: 'https://evil.example' })).status).toBe(403);
  const result = await request('/auth/merchant/logout', {}, { Cookie: cookie, 'X-Merchant-Session': 'cookie', Origin: ownerOrigin });
  expect(result.status).toBe(200);
  expect(result.headers.get('set-cookie')).toContain('merchant_session=;');
  expect((await request('/merchant/owner/stores', undefined, { Cookie: cookie })).status).toBe(401);
  expect((await request('/merchant/stores', undefined, { Authorization: `Bearer ${bearer}` })).status).toBe(200);
  expect((await request('/platform/stores', undefined, { Cookie: platform })).status).toBe(200);
});

it('日结HTTP只读查询校验登录、店主授权和日期，跨店返回404', async () => {
  const cookie = (await login()).headers.get('set-cookie')!;
  const path = `/merchant/owner/stores/${storeId}/daily-summary/2026-11-13`;
  const response = await request(path, undefined, { Cookie: cookie });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ storeId, businessDay: '2026-11-13', cash: { amountFen: '0' }, service: { orderCount: 0 } });
  expect((await request(path)).status).toBe(401);
  const outsider = (await login('outsider')).headers.get('set-cookie')!;
  const denied = await request(path, undefined, { Cookie: outsider });
  expect(denied.status).toBe(404);
  expect(await denied.json()).toMatchObject({ code: 'STORE_NOT_FOUND' });
  expect((await request(`/merchant/owner/stores/${storeId}/daily-summary/2026-02-30`, undefined, { Cookie: cookie })).status).toBe(400);
});

it('批准HTTP只返回店主本店历史，未登录和跨店请求不可见', async () => {
  const cookie = (await login()).headers.get('set-cookie')!;
  const path = `/merchant/owner/stores/${storeId}/price-approvals`;
  const response = await request(path, undefined, { Cookie: cookie });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ storeId, items: [], limit: 100, hasMore: false });
  expect((await request(path)).status).toBe(401);
  const outsider = (await login('outsider')).headers.get('set-cookie')!;
  const denied = await request(path, undefined, { Cookie: outsider });
  expect(denied.status).toBe(404);
  expect(await denied.json()).toMatchObject({ code: 'STORE_NOT_FOUND' });
});

it('服务端会话恰到过期边界时所有店主查询拒绝旧Cookie', async () => {
  const response = await login();
  const cookie = response.headers.get('set-cookie')!;
  clock = Date.parse((await response.json()).expiresAt);
  for (const path of ['/merchant/owner/stores', `/merchant/owner/stores/${storeId}/daily-summary/2026-11-13`, `/merchant/owner/stores/${storeId}/price-approvals`]) {
    const expired = await request(path, undefined, { Cookie: cookie });
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
  }
});

it('Swagger明确区分商家Cookie、平台Cookie和原Bearer认证', async () => {
  const document = await (await fetch(base + '/api/docs-json')).json();
  expect(document.components.securitySchemes.merchant_session).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'merchant_session' });
  expect(document.components.securitySchemes.cookie).toMatchObject({ name: 'platform_session' });
  expect(document.components.securitySchemes.bearer).toMatchObject({ scheme: 'bearer' });
  expect(document.paths['/api/merchant/owner/stores'].get.security).toEqual([{ merchant_session: [] }]);
});

it('Cookie与Bearer开发登录共享原有每分钟20次限流', async () => {
  for (let i = 0; i < 20; i++) {
    const response = i % 2 ? await request('/auth/merchant/development', { identity: 'limit-test' }) : await login('limit-test');
    expect(response.status).toBe(200);
  }
  const limited = await login('limit-test');
  expect(limited.status).toBe(429);
  expect(await limited.json()).toMatchObject({ code: 'RATE_LIMITED' });
  expect(limited.headers.get('set-cookie')).toBeNull();
});

it('Cookie登录拒绝伪造角色和非JSON请求，双Cookie并存时仍按商家身份读取', async () => {
  expect((await request('/auth/merchant/development', { identity: 'web-owner', role: 'owner' }, { Origin: ownerOrigin, 'X-Merchant-Session': 'cookie' })).status).toBe(400);
  expect((await request('/auth/merchant/development', { identity: 'web-owner' }, { Origin: ownerOrigin, 'X-Merchant-Session': 'cookie', 'Content-Type': 'text/plain' })).status).toBe(400);
  const cookie = (await login()).headers.get('set-cookie')!.split(';')[0];
  const platform = (await request('/auth/platform/login', { email: 'web-http@test.local', password: 'web-http-password' }, { Origin: adminOrigin })).headers.get('set-cookie')!.split(';')[0];
  expect(await (await request('/merchant/owner/stores', undefined, { Cookie: `${cookie}; ${platform}` })).json()).toMatchObject([{ id: storeId }]);
  expect((await request('/platform/stores', {}, { Cookie: `${cookie}; ${platform}`, Origin: ownerOrigin })).status).toBe(403);
});

it('HTTPS配置启用Secure Cookie，正式微信模式关闭开发登录且不签发模拟会话', async () => {
  await app.close();
  app = await createApplication({ db: connection.db, encryptionKey, mode: 'development', adminOrigin, ownerOrigin, secureCookie: true });
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  expect((await login()).headers.get('set-cookie')).toContain('Secure');
  await app.close();
  app = await createApplication({ db: connection.db, encryptionKey, mode: 'wechat', adminOrigin, ownerOrigin, wechatAppId: 'test-app', wechatSecret: 'test-secret' });
  await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  const disabled = await login();
  expect(disabled.status).toBe(404);
  expect(disabled.headers.get('set-cookie')).toBeNull();
});
