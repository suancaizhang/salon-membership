import { test, expect, type Page } from '@playwright/test';

const ownerUrl = 'http://127.0.0.1:5184';
async function fixture(page: Page) {
  const identity = 'ui-' + crypto.randomUUID().slice(0, 8);
  const platform = { Origin: 'http://127.0.0.1:5183' };
  await page.request.post('/api/auth/platform/login', { headers: platform, data: { email: 'e2e@test.local', password: 'e2e-password-for-tests-only' } });
  const store = await (await page.request.post('/api/platform/stores', { headers: platform, data: { requestId: crypto.randomUUID(), name: '体验修复验收店', address: '西安市体验路18号', contactName: '店主', contactPhone: '13800000001' } })).json();
  const invite = await (await page.request.post(`/api/platform/stores/${store.id}/owner-invitation`, { headers: platform, data: {} })).json();
  const owner = await (await page.request.post('/api/auth/merchant/development', { data: { identity } })).json();
  const auth = { Authorization: `Bearer ${owner.token}` };
  await page.request.post('/api/merchant/owner-invitation', { headers: auth, data: { code: invite.code } });
  const member = await (await page.request.post(`/api/merchant/stores/${store.id}/member-directory`, { headers: auth, data: { requestId: crypto.randomUUID(), displayName: '体验会员陈女士', phone: '13800000007' } })).json();
  return { store, member, identity, auth };
}
async function login(page: Page, identity: string, name: string) {
  await page.goto(ownerUrl);
  await page.getByLabel('开发身份').fill(identity);
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await page.getByRole('button', { name, exact: true }).click();
}

test('平板与窄屏会员记录不挤压，主要操作可触达，编号仍可查看', async ({ page }) => {
  const s = await fixture(page); await login(page, s.identity, s.store.name);
  await page.getByRole('tab', { name: '会员管理' }).click();
  for (const viewport of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await expect(page.getByText('体验会员陈女士', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    const box = await page.getByRole('button', { name: '保存会员档案', exact: true }).boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByText('完整会员编号', { exact: true }).click();
  await expect(page.getByText(s.member.memberNo, { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/ui-members-ipad.png', fullPage: true });
});

test('录入离开可取消或放弃，错误字段就地定位，刷新恢复已授权门店和页签', async ({ page }) => {
  const s = await fixture(page); await login(page, s.identity, s.store.name);
  await page.getByRole('tab', { name: '会员管理' }).click();
  await page.getByLabel('会员称呼（可选）').fill('尚未提交的称呼');
  await page.getByRole('tab', { name: '基础日结' }).click();
  await page.getByRole('button', { name: '继续填写', exact: true }).click();
  await expect(page.getByLabel('会员称呼（可选）')).toHaveValue('尚未提交的称呼');
  await page.getByRole('tab', { name: '基础日结' }).click();
  await page.getByRole('button', { name: '放弃并离开', exact: true }).click();
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
  // Ant Design adds a temporary "Tab N of M" prefix after restoring focus.
  await expect(page.getByRole('tab', { name: /基础日结$/ })).toHaveAttribute('aria-selected','true');
  await page.getByRole('tab', { name: '会员管理' }).click();
  await expect(page.getByLabel('会员称呼（可选）')).toHaveValue('');
  await page.getByLabel('会员手机号（可不填）').fill('123');
  await page.getByRole('button', { name: '保存会员档案', exact: true }).click();
  await expect(page.getByLabel('会员手机号（可不填）')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('会员手机号（可不填）')).toBeFocused();
  await expect(page.getByRole('alert')).toContainText('11位手机号');
  await page.getByLabel('会员手机号（可不填）').fill('');
  await page.reload();
  await expect(page.getByRole('heading', { name: s.store.name, exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '会员管理' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await page.getByLabel('开发身份').fill(s.identity + '-other');
  await page.getByRole('button', { name: '登录管理工作台' }).click();
  await expect(page.getByRole('heading', { name: s.store.name, exact: true })).toHaveCount(0);
  await expect(page.getByText('体验会员陈女士', { exact: true })).toHaveCount(0);
});

test('长列表打开认领详情自动聚焦，确认摘要对应当前门店、会员和目标申请', async ({ page }) => {
  test.setTimeout(60000);
  const s = await fixture(page);
  const codes = new Map<string, string>();
  for (let index = 0; index < 14; index++) {
    const customer = await (await page.request.post('/api/auth/customer/development', { data: { identity: s.identity + '-c' + index } })).json();
    const headers = { Authorization: `Bearer ${customer.token}` };
    await page.request.post('/api/customer/stores/enter', { headers, data: { requestId: crypto.randomUUID(), storeId: s.store.id } });
    const claim = await (await page.request.post(`/api/customer/stores/${s.store.id}/member-claims`, { headers, data: { requestId: crypto.randomUUID(), memberNo: s.member.memberNo } })).json();
    codes.set(claim.id, claim.verificationCode);
  }
  await login(page, s.identity, s.store.name);
  const claims = await (await page.request.get(ownerUrl + `/api/merchant/owner/stores/${s.store.id}/member-claims`)).json();
  const selected = claims.items[0];
  await page.getByRole('tab', { name: '会员管理' }).click();
  await page.getByRole('button', { name: '核验此申请' }).first().click();
  const detail = page.getByRole('region', { name: '认领核验详情' });
  await expect(detail).toBeFocused();
  expect(await detail.evaluate(e => e.getBoundingClientRect().top)).toBeLessThan(200);
  await page.getByLabel('选定会员档案').click();
  await page.getByRole('option', { name: new RegExp(s.member.memberNo) }).click();
  await page.getByLabel('顾客出示的核验码', { exact: true }).fill(codes.get(selected.id)!);
  await page.getByLabel('核验依据或拒绝原因').fill('核对原会员卡、本人申请与本次核验码');
  await page.getByLabel('已核对本人身份与原会员资料').check();
  await page.getByRole('button', { name: '核验绑定', exact: true }).click();
  const dialog = page.getByRole('dialog');
  for (const value of [s.store.name, s.member.displayName, s.member.memberNo, selected.id, selected.customerId]) await expect(dialog).toContainText(value);
  await page.getByRole('button', { name: '暂不绑定', exact: true }).click();
  await page.getByRole('button', { name: '返回认领列表', exact: true }).click();
  await page.getByRole('button', { name: '放弃并离开', exact: true }).click();
  await expect(detail).toHaveCount(0);
});

test('恢复详情与历史在平板及窄屏内滚动，最终摘要可核对对象且取消不改变归属', async ({ page }) => {
  const s = await fixture(page);
  async function customer(identity: string) {
    const value = await (await page.request.post('/api/auth/customer/development', { data: { identity } })).json();
    const headers = { Authorization: `Bearer ${value.token}` };
    await page.request.post('/api/customer/stores/enter', { headers, data: { requestId: crypto.randomUUID(), storeId: s.store.id } });
    return headers;
  }
  const original = await customer(s.identity + '-original');
  const claim = await (await page.request.post(`/api/customer/stores/${s.store.id}/member-claims`, { headers: original, data: { requestId: crypto.randomUUID(), memberNo: s.member.memberNo } })).json();
  await login(page, s.identity, s.store.name);
  const owner = { Origin: ownerUrl, 'X-Merchant-Session': 'cookie' };
  const bound = await page.request.post(ownerUrl + `/api/merchant/owner/stores/${s.store.id}/member-claims/${claim.id}/decision`, { headers: owner, data: { requestId: crypto.randomUUID(), outcome: 'approved', memberId: s.member.id, verificationCode: claim.verificationCode, identityVerified: true, reason: '现场核对原会员卡与本人本次申请' } });
  expect(bound.ok()).toBeTruthy();
  const target = await customer(s.identity + '-target');
  const recovery = await (await page.request.post(`/api/customer/stores/${s.store.id}/member-recoveries`, { headers: target, data: { requestId: crypto.randomUUID(), memberNo: s.member.memberNo, newPhone: '13900000009', reason: '原账号无法使用，申请恢复原会员' } })).json();
  await page.getByRole('tab', { name: '账户恢复' }).click();
  await page.getByRole('button', { name: '查看恢复案件', exact: true }).click();
  await expect(page.getByRole('region', { name: '账户恢复详情' })).toBeFocused();
  for (const viewport of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  }
  await page.getByLabel('目标顾客出示的恢复核验码').fill(recovery.verificationCode);
  await page.getByLabel('核验依据', { exact: true }).fill('核对原会员卡与原始消费凭据，确认本次目标账号申请');
  await page.getByLabel('处理原因', { exact: true }).fill('已核实原会员归属，恢复至本次目标账号');
  await page.getByLabel('已核实身份与原会员归属').check();
  await page.getByRole('button', { name: '核验并恢复原会员', exact: true }).click();
  const dialog = page.getByRole('dialog');
  for (const value of [s.store.name, s.member.displayName, s.member.memberNo, '138****0007', '139****0009', recovery.id]) await expect(dialog).toContainText(value);
  await expect(dialog.getByRole('button', { name: '确认恢复与换绑' })).toBeInViewport();
  await page.getByRole('button', { name: '暂不处理', exact: true }).click();
  const unchanged = await (await page.request.get(`/api/customer/stores/${s.store.id}/membership`, { headers: original })).json();
  expect(unchanged.member.id).toBe(s.member.id);
});
