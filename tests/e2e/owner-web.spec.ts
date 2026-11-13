import { test, expect } from '@playwright/test';

const ownerUrl = 'http://127.0.0.1:5184';
test('店主Web登录、刷新恢复、选择授权门店和退出，不调用平台端点', async ({ page }) => {
  const platformRequests: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/platform/')) platformRequests.push(request.url()); });
  await page.goto(ownerUrl);
  await page.getByLabel('开发身份').fill('access-e2e-owner');
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await expect(page.getByRole('heading', { name: '门店管理' })).toBeVisible();
  await expect(page.getByRole('button', { name: '权限验收店' })).toBeVisible();
  await expect(page.getByRole('button', { name: '切换验收店' })).toBeVisible();
  const cookies = await page.context().cookies();
  expect(cookies.find(cookie => cookie.name === 'merchant_session')).toMatchObject({ httpOnly: true, sameSite: 'Strict' });
  expect(await page.evaluate(() => document.cookie)).not.toContain('merchant_session');
  await page.reload();
  await expect(page.getByRole('button', { name: '权限验收店' })).toBeVisible();
  await page.getByRole('button', { name: '权限验收店' }).click();
  await expect(page.getByRole('heading', { name: '权限验收店' })).toBeVisible();
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('button', { name: '登录管理工作台' })).toBeVisible();
  await expect(page.getByText('权限验收店', { exact: true })).toHaveCount(0);
  expect(platformRequests).toEqual([]);
});

test('店主按日期查看只读日结，切店清空旧结果，失败显示重试而不假报零', async ({ page }) => {
  await page.goto(ownerUrl);
  await page.getByLabel('开发身份').fill('owner-report');
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await page.getByRole('button', { name: '青禾 · 城南店', exact: true }).click();
  await page.getByLabel('营业日').fill('2026-11-13');
  await expect(page.getByTestId('cash-amount')).toHaveText('58.00');
  await expect(page.getByTestId('external-booked-amount')).toHaveText('48.00');
  await page.getByLabel('营业日').fill('2026-11-12');
  await expect(page.getByTestId('service-amount')).toHaveText('106.00');
  await expect(page.getByTestId('cash-amount')).toHaveText('0.00');
  await expect(page.getByText('人工确认 · 尚未核对', { exact: true })).toBeVisible();
  await page.getByRole('heading', { name: '基础日结', exact: true }).click();
  await page.screenshot({ path: 'test-results/w01-daily.png', fullPage: true, animations: 'disabled' });
  await page.getByLabel('营业日').fill('2026-11-13');
  await page.getByRole('button', { name: '青禾 · 城北店', exact: true }).click();
  await expect(page.getByTestId('cash-amount')).toHaveText('99.00');
  await page.route('**/daily-summary/2026-11-14', route => route.abort());
  await page.getByLabel('营业日').fill('2026-11-14');
  await expect(page.getByRole('button', { name: '重试日结查询' })).toBeVisible();
  await expect(page.getByTestId('cash-amount')).toHaveCount(0);
  await page.unroute('**/daily-summary/2026-11-14');
  await page.getByRole('button', { name: '重试日结查询' }).click();
  await expect(page.getByTestId('cash-amount')).toHaveText('0.00');
});

test('批准历史与门店空态、已撤销会话可退出，收银没有管理门店', async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 1000 });
  await page.goto(ownerUrl);
  await page.getByLabel('开发身份').fill('owner-report');
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await page.getByRole('button', { name: '青禾 · 城南店', exact: true }).click();
  await page.getByRole('tab', { name: '批准记录' }).click();
  await expect(page.getByRole('row').filter({ hasText: '老客优惠' })).toContainText('48.00');
  await expect(page.getByRole('row').filter({ hasText: '服务体验补偿' })).toContainText('0.00');
  await expect(page.getByRole('columnheader', { name: '原价' })).toBeVisible();
  await expect(page.getByRole('button', { name: '批准改价', exact: true })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/w01-approvals.png', fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: '青禾 · 城北店', exact: true }).click();
  await expect(page.getByText('本店暂无批准记录', { exact: true })).toBeVisible();
  await expect(page.getByText('老客优惠', { exact: true })).toHaveCount(0);
  const revoked = await page.request.post(`${ownerUrl}/api/auth/merchant/logout`, {
    headers: { Origin: ownerUrl, 'X-Merchant-Session': 'cookie' }, data: {},
  });
  expect(revoked.status()).toBe(200);
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('button', { name: '登录管理工作台' })).toBeVisible();
  await expect(page.getByRole('button', { name: '青禾 · 城北店', exact: true })).toHaveCount(0);
  await page.getByLabel('开发身份').fill('owner-cashier-only');
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await expect(page.getByText('暂无有效店主授权，请先通过商家小程序领取授权', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '青禾 · 城南店', exact: true })).toHaveCount(0);
});

test('退出后到达的旧授权列表响应不能恢复已退出的管理页面', async ({ page }) => {
  await page.goto(ownerUrl);
  await page.getByLabel('开发身份').fill('owner-report');
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await expect(page.getByRole('heading', { name: '门店管理' })).toBeVisible();
  let release!: () => void;
  let captured!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const waiting = new Promise<void>(resolve => { captured = resolve; });
  await page.route('**/api/merchant/owner/stores', async route => {
    const response = await route.fetch();
    captured();
    await gate;
    await route.fulfill({ response });
  });
  await page.route('**/daily-summary/*', route => route.fulfill({ status: 404, json: { code: 'STORE_NOT_FOUND', message: '门店授权已失效' } }));
  await page.getByRole('button', { name: '青禾 · 城南店', exact: true }).click();
  await waiting;
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('button', { name: '登录管理工作台' })).toBeVisible();
  release();
  await page.unrouteAll({ behavior: 'wait' });
  await expect(page.getByRole('heading', { name: '门店管理' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '登录管理工作台' })).toBeVisible();
});

test('旧日期响应晚到不能覆盖当前日期，服务端撤销会话后清空日结与门店', async ({ page }) => {
  await page.goto(ownerUrl);
  await page.getByLabel('开发身份').fill('owner-report');
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await page.getByRole('button', { name: '青禾 · 城南店', exact: true }).click();
  await page.getByLabel('营业日').fill('2026-11-13');
  await expect(page.getByTestId('cash-amount')).toHaveText('58.00');
  let release!: () => void;
  let captured!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const waiting = new Promise<void>(resolve => { captured = resolve; });
  await page.route('**/daily-summary/2026-11-12', async route => {
    const response = await route.fetch(); captured(); await gate;
    await route.fulfill({ response }).catch(() => { /* The old browser request may already be aborted. */ });
  });
  await page.getByLabel('营业日').fill('2026-11-12');
  await waiting;
  await page.getByLabel('营业日').fill('2026-11-13');
  await expect(page.getByTestId('cash-amount')).toHaveText('58.00');
  release();
  await page.unrouteAll({ behavior: 'wait' });
  await expect(page.getByTestId('cash-amount')).toHaveText('58.00');
  const logout = await page.request.post(ownerUrl + '/api/auth/merchant/logout', { data: {}, headers: { Origin: ownerUrl, 'X-Merchant-Session': 'cookie' } });
  expect(logout.status()).toBe(200);
  await page.getByRole('tab', { name: '批准记录' }).click();
  await expect(page.getByRole('button', { name: '登录管理工作台' })).toBeVisible();
  await expect(page.getByRole('button', { name: '青禾 · 城南店', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('cash-amount')).toHaveCount(0);
});
