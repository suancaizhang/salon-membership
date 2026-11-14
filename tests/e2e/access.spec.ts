import { test, expect } from '@playwright/test';

test('管理员建案件，客服等待店主授权后只看指定会员，撤销后清除资料', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('运营邮箱').fill('e2e@test.local');
  await page.getByLabel('登录密码').fill('e2e-password-for-tests-only');
  await page.getByRole('button', { name: '登录工作台' }).click();
  await page.getByRole('button', { name: '客服案件', exact: true }).click();
  await page.getByRole('button', { name: '新建案件', exact: true }).click();
  await page.getByLabel('案件门店').click();
  // New protocol stores can move the target beyond the first virtualized page.
  for(let i=0;i<100&&!await page.getByText('权限验收店',{exact:true}).last().isVisible();i++) {
    await page.getByLabel('案件门店').press('ArrowDown');
  }
  await page.getByText('权限验收店', { exact: true }).last().click();
  await page.getByLabel('指定客服').click();
  await page.getByText('support-e2e@test.local', { exact: true }).last().click();
  await page.getByLabel('处理原因').fill('浏览器验收会员显示范围');
  await page.getByRole('button', { name: '分配案件', exact: true }).click();
  await expect(page.getByText('浏览器验收会员显示范围', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await page.getByLabel('运营邮箱').fill('support-e2e@test.local');
  await page.getByLabel('登录密码').fill('support-e2e-password-only');
  await page.getByRole('button', { name: '登录工作台' }).click();
  await expect(page.getByRole('heading', { name: '我的客服案件' })).toBeVisible();
  await page.getByRole('button', { name: '查看授权会员', exact: true }).click();
  await expect(page.getByText('案件未获授权、已过期或已撤销', { exact: true })).toBeVisible();
  await expect(page.getByText('授权范围内会员', { exact: true })).toHaveCount(0);
  const owner = await (await page.request.post('/api/auth/merchant/development', { data: { identity: 'access-e2e-owner' } })).json();
  const headers = { Authorization: `Bearer ${owner.token}` };
  const stores = await (await page.request.get('/api/merchant/stores', { headers })).json();
  const storeId = stores.find((s: {name:string}) => s.name === '权限验收店').id;
  const members = await (await page.request.get(`/api/merchant/stores/${storeId}/members`, { headers })).json();
  const cases = await (await page.request.get(`/api/merchant/stores/${storeId}/cases`, { headers })).json();
  const grant = { requestId: crypto.randomUUID(), memberIds: [members.find((m: {displayName:string}) => m.displayName === '授权范围内会员').id], expiresAt: new Date(Date.now() + 3600_000).toISOString() };
  expect((await page.request.post(`/api/merchant/stores/${storeId}/cases/${cases[0].id}/grant`, { headers, data: grant })).ok()).toBeTruthy();
  await page.getByRole('button', { name: '查看授权会员', exact: true }).click();
  await expect(page.getByText('授权范围内会员', { exact: true })).toBeVisible();
  await expect(page.getByText('范围外会员', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/t02-support.png', fullPage: true });
  await page.request.post(`/api/merchant/stores/${storeId}/cases/${cases[0].id}/revoke`, { headers, data: {} });
  await page.getByRole('button', { name: '重新核验授权', exact: true }).click();
  await expect(page.getByText('授权范围内会员', { exact: true })).toHaveCount(0);
  await expect(page.getByText('案件未获授权、已过期或已撤销', { exact: true })).toBeVisible();
  const expiringGrant = { ...grant, requestId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 5000).toISOString() };
  expect((await page.request.post(`/api/merchant/stores/${storeId}/cases/${cases[0].id}/grant`, { headers, data: expiringGrant })).ok()).toBeTruthy();
  await page.getByRole('button', { name: '查看授权会员', exact: true }).click();
  await expect(page.getByText('授权范围内会员', { exact: true })).toBeVisible();
  await expect(page.getByText('授权已到期，请联系店主重新授权', { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('授权范围内会员', { exact: true })).toHaveCount(0);
});
