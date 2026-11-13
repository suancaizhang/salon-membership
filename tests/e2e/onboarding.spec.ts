import { test, expect } from '@playwright/test';

test('运营创建门店并展示一次性店主授权码，刷新后门店仍在', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('运营邮箱').fill('e2e@test.local');
  await page.getByLabel('登录密码').fill('e2e-password-for-tests-only');
  await page.getByRole('button', { name: '登录工作台' }).click();
  await expect(page.getByRole('heading', { name: '门店管理', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建门店' }).first().click();
  await page.getByLabel('门店名称').fill('青禾理发 · 南门店');
  await page.getByLabel('门店地址').fill('西安市碑林区南门测试路18号');
  await page.getByLabel('联系人').fill('张店主');
  await page.getByLabel('联系电话').fill('13800000008');
  await page.getByRole('button', { name: '创建门店' }).click();
  await expect(page.getByText('青禾理发 · 南门店', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: '授权店主', exact: true }).click();
  await expect(page.getByRole('img', { name: '店主授权二维码' })).toBeVisible();
  const code = await page.getByTestId('invitation-code').textContent();
  expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const response = await page.request.post('/api/auth/merchant/development', { data: { identity: 'browser-owner' } });
  const merchant = await response.json();
  const accepted = await page.request.post('/api/merchant/owner-invitation', { data: { code }, headers: { Authorization: `Bearer ${merchant.token}` } });
  expect(accepted.status()).toBe(200);
  await page.reload();
  await expect(page.getByRole('row').filter({hasText:'青禾理发 · 南门店'}).getByText('店主已绑定', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/t01-admin.png', fullPage: true });
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('button', { name: '登录工作台' })).toBeVisible();
});
