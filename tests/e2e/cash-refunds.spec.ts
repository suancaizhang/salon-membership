import { test, expect, type Page } from '@playwright/test';

const ownerUrl = 'http://127.0.0.1:5184';
async function setup(page: Page) {
  const identity = 'refund-' + crypto.randomUUID().slice(0, 8);
  const platform = { Origin: 'http://127.0.0.1:5183' };
  await page.request.post('/api/auth/platform/login', { headers: platform, data: { email: 'e2e@test.local', password: 'e2e-password-for-tests-only' } });
  const store = await (await page.request.post('/api/platform/stores', { headers: platform, data: { requestId: crypto.randomUUID(), name: '现金退款验收店', address: '西安市验收路66号', contactName: '店主', contactPhone: '13800000001' } })).json();
  const invitation = await (await page.request.post(`/api/platform/stores/${store.id}/owner-invitation`, { headers: platform, data: {} })).json();
  const owner = await (await page.request.post('/api/auth/merchant/development', { data: { identity } })).json(); const auth = { Authorization: `Bearer ${owner.token}` };
  await page.request.post('/api/merchant/owner-invitation', { headers: auth, data: { code: invitation.code } });
  const service = await (await page.request.post(`/api/merchant/stores/${store.id}/services`, { headers: auth, data: { requestId: crypto.randomUUID(), serviceId: crypto.randomUUID(), expectedVersion: 0, name: '退款洗剪吹', priceFen: '5800', active: true } })).json();
  const staff = await (await page.request.post(`/api/merchant/stores/${store.id}/service-staff`, { headers: auth, data: { requestId: crypto.randomUUID(), staffId: crypto.randomUUID(), expectedVersion: 0, name: '退款师傅', active: true } })).json();
  const order = await (await page.request.post(`/api/merchant/stores/${store.id}/orders`, { headers: auth, data: { requestId: crypto.randomUUID(), serviceStaffId: staff.id, items: [{ serviceId: service.id, serviceVersion: 1, quantity: 1 }] } })).json();
  const receiptResponse = await page.request.post(`/api/merchant/stores/${store.id}/orders/${order.id}/cash-settlement`, { headers: auth, data: { requestId: crypto.randomUUID(), amountFen: '5800', cashReceived: true, serviceOccurredAt: new Date(Date.now() - 86400000).toISOString() } });
  expect(receiptResponse.ok()).toBeTruthy();
  const receipt = await receiptResponse.json();
  const invite = await (await page.request.post(`/api/merchant/stores/${store.id}/cashier-invitation`, { headers: auth, data: {} })).json();
  return { store, order, receipt, identity, invite };
}

test('小程序收银申请，Web店主取消不入账、丢响应核实一次、原单和退款日可追溯', async ({ page }) => {
  test.setTimeout(60000); const s = await setup(page);
  await page.goto('/merchant-preview');
  await page.getByPlaceholder('开发身份标识').fill(s.identity + '-cashier');
  await page.getByRole('button', { name: '使用开发身份登录', exact: true }).click();
  await page.getByPlaceholder('粘贴完整的店主或收银授权码').fill('salon-cashier:' + s.invite.code);
  await page.getByRole('button', { name: '确认领取', exact: true }).click();
  await page.getByRole('button', { name: '进入门店', exact: true }).click();
  await page.getByRole('button', { name: /查看订单/ }).click();
  await page.getByPlaceholder('现金退款或错误撤销原因').fill('顾客申请取消整单服务');
  await page.getByRole('button', { name: '提交现金处理申请', exact: true }).click();
  await expect(page.getByText('已申请 · 等待店主处理', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '确认完成退款登记', exact: true })).toHaveCount(0);

  const web = await page.context().newPage(); await web.goto(ownerUrl);
  await web.getByLabel('开发身份').fill(s.identity); await web.getByRole('button', { name: '登录管理工作台' }).click();
  await web.getByRole('button', { name: s.store.name, exact: true }).click(); await web.getByRole('tab', { name: '现金退款' }).click();
  await web.getByRole('button', { name: '查看与处理', exact: true }).click();
  const detail = web.getByRole('region', { name: '现金处理详情' });
  await expect(detail.getByText(s.receipt.number, { exact: true })).toBeVisible();
  await web.getByLabel('退款凭据或更正依据').fill('顾客签收退款单 TK-E2E-001');
  await web.getByLabel('已实际退妥整单现金').check();
  await web.getByRole('button', { name: '登记处理完成', exact: true }).click();
  await web.getByRole('button', { name: '暂不登记', exact: true }).click();
  await expect(detail.getByText('待处理', { exact: true })).toBeVisible();
  let drop = true;
  await web.route('**/cash-refunds/*/complete', async route => {
    if (drop) { drop = false; const response = await route.fetch(); expect(response.ok()).toBeTruthy(); await route.abort(); }
    else await route.continue();
  });
  await web.getByRole('button', { name: '登记处理完成', exact: true }).click();
  await web.getByRole('button', { name: '确认完成退款登记', exact: true }).click();
  await expect(web.getByRole('button', { name: '核实原处理登记', exact: true })).toBeVisible();
  await web.getByRole('button', { name: '核实原处理登记', exact: true }).click();
  await expect(detail.getByText('现金退款已登记', { exact: true })).toBeVisible();
  await expect(web.getByRole('button', { name: '登记处理完成', exact: true })).toHaveCount(0);
  await web.screenshot({ path: 'test-results/t06-owner-refund.png', fullPage: true });
  await web.reload(); await web.getByRole('button', { name: s.store.name, exact: true }).click();
  await web.getByRole('tab', { name: '基础日结' }).click();
  await expect(web.getByTestId('cash-amount')).toHaveText('58.00');
  await expect(web.getByTestId('refund-amount')).toHaveText('58.00');
  await expect(web.getByTestId('cash-net-amount')).toHaveText('0.00');
  await web.getByRole('button', { name: '查看当日退款与撤销', exact: true }).click();
  await web.getByRole('button', { name: '查看与处理', exact: true }).click();
  await expect(web.getByText(s.order.id, { exact: true })).toBeVisible();
  await page.reload(); await page.getByRole('button', { name: '进入门店', exact: true }).click(); await page.getByRole('button', { name: /查看订单/ }).click();
  await expect(page.getByText('现金退款已登记', { exact: true })).toBeVisible();
  await expect(page.locator('.cash-receipt')).toContainText('58.00');
});

test('Web代录错误登记撤销，丢响应刷新后只显示完成记录，按原单查找且不记现金支出', async ({ page }) => {
  const s = await setup(page); await page.goto(ownerUrl);
  await page.getByLabel('开发身份').fill(s.identity); await page.getByRole('button', { name: '登录管理工作台' }).click();
  await page.getByRole('button', { name: s.store.name, exact: true }).click(); await page.getByRole('tab', { name: '现金退款' }).click();
  await page.getByRole('button', { name: '查看与处理', exact: true }).click();
  await page.getByLabel('处理类型').click(); await page.getByText('原现金登记错误（未真实收款）', { exact: true }).click();
  await page.getByLabel('申请原因').fill('误点现金确认，现场未收钱'); await page.getByRole('button', { name: '创建现金处理申请', exact: true }).click();
  await page.getByLabel('退款凭据或更正依据').fill('收银和店主当面核实签字 CX-001');
  await page.getByLabel('确认原登记错误且未真实收款').check();
  await page.route('**/cash-refunds/*/complete', async route => { const response = await route.fetch(); expect(response.ok()).toBeTruthy(); await route.abort(); });
  await page.getByRole('button', { name: '登记处理完成', exact: true }).click(); await page.getByRole('button', { name: '确认完成撤销登记', exact: true }).click();
  await expect(page.getByRole('button', { name: '核实原处理登记', exact: true })).toBeVisible();
  await page.reload(); await page.getByRole('button', { name: s.store.name, exact: true }).click(); await page.getByRole('tab', { name: '现金退款' }).click();
  await page.getByLabel('按原订单编号查询').fill(s.order.id); await page.getByRole('button', { name: '查询原单', exact: true }).click();
  await page.getByRole('button', { name: '查看与处理', exact: true }).click();
  const detail = page.getByRole('region', { name: '现金处理详情' }); await expect(detail.getByText('错误登记已撤销', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '登记处理完成', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: '基础日结' }).click();
  await expect(page.getByTestId('refund-amount')).toHaveText('0.00'); await expect(page.getByTestId('correction-amount')).toHaveText('58.00'); await expect(page.getByTestId('cash-net-amount')).toHaveText('0.00');
});

test('现金处理查询失败可重试，切店后的旧响应不能覆盖当前门店，失效会话清空管理页', async ({ page }) => {
  await page.goto(ownerUrl); await page.getByLabel('开发身份').fill('owner-report');
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await page.getByRole('button', { name: '青禾 · 城南店', exact: true }).click();
  const stores = await (await page.request.get(ownerUrl + '/api/merchant/owner/stores')).json();
  const south = stores.find((s: { name: string }) => s.name === '青禾 · 城南店');
  const path = `**/stores/${south.id}/cash-refunds`;
  await page.route(path, route => route.abort());
  await page.getByRole('tab', { name: '现金退款' }).click();
  await expect(page.getByRole('button', { name: '重试现金处理查询' })).toBeVisible();
  await page.unroute(path);
  let release!: () => void; let captured!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); const waiting = new Promise<void>(resolve => { captured = resolve; });
  await page.route(path, async route => { const response = await route.fetch(); captured(); await gate; await route.fulfill({ response }); });
  await page.getByRole('button', { name: '重试现金处理查询' }).click(); await waiting;
  await page.getByRole('button', { name: '青禾 · 城北店', exact: true }).click();
  await expect(page.getByRole('cell', { name: '¥99.00', exact: true })).toBeVisible();
  release();
  await expect(page.getByRole('cell', { name: '¥58.00', exact: true })).toHaveCount(0);
  await page.request.post(ownerUrl + '/api/auth/merchant/logout', { headers: { Origin: ownerUrl, 'X-Merchant-Session': 'cookie' }, data: {} });
  await page.getByRole('button', { name: '全部现金单' }).click();
  await expect(page.getByRole('button', { name: '登录管理工作台' })).toBeVisible();
  await expect(page.getByRole('button', { name: '查看与处理' })).toHaveCount(0);
});
