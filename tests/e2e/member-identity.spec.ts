import { test, expect, type Page } from '@playwright/test';
const ownerUrl = 'http://127.0.0.1:5184';
async function setup(page: Page, name = '会员核验验收店') {
  const identity = 'member-' + crypto.randomUUID().slice(0,8); const platform = { Origin: 'http://127.0.0.1:5183' };
  await page.request.post('/api/auth/platform/login', { headers: platform, data: { email: 'e2e@test.local', password: 'e2e-password-for-tests-only' } });
  const store = await (await page.request.post('/api/platform/stores', { headers: platform, data: { requestId: crypto.randomUUID(), name, address: '西安市会员路18号', contactName: '店主', contactPhone: '13800000001' } })).json();
  const invite = await (await page.request.post(`/api/platform/stores/${store.id}/owner-invitation`, { headers: platform, data: {} })).json();
  const owner = await (await page.request.post('/api/auth/merchant/development', { data: { identity } })).json(); const auth = { Authorization: `Bearer ${owner.token}` };
  await page.request.post('/api/merchant/owner-invitation', { headers: auth, data: { code: invite.code } });
  const cashierInvite = await (await page.request.post(`/api/merchant/stores/${store.id}/cashier-invitation`, { headers: auth, data: {} })).json();
  return { store, identity, cashierInvite };
}
test('现场收银建档，顾客申请不见档案，Web核验码与凭据绑定，丢响应原命令重试且刷新查本人', async ({ page }) => {
  test.setTimeout(60000); const s = await setup(page);
  await page.goto('/merchant-preview'); await page.getByPlaceholder('开发身份标识').fill(s.identity+'-cashier');
  await page.getByRole('button', { name: '使用开发身份登录', exact: true }).click();
  await page.getByPlaceholder('粘贴完整的店主或收银授权码').fill('salon-cashier:'+s.cashierInvite.code);
  await page.getByRole('button', { name: '确认领取', exact: true }).click(); await page.getByRole('button', { name: '进入门店', exact: true }).click();
  await expect(page.getByPlaceholder('会员称呼（可选）')).toBeVisible({ timeout: 10000 });
  await page.getByPlaceholder('会员称呼（可选）').fill('陈女士'); await page.getByPlaceholder('会员手机号（可不填）').fill('13800000009');
  await page.getByRole('button', { name: '保存现场会员', exact: true }).click();
  const memberNo = (await page.locator('.created-member-number').innerText()).trim();
  await expect(page.getByRole('button', { name: '核验绑定', exact: true })).toHaveCount(0);
  const customer = await page.context().newPage(); await customer.setViewportSize({width:400,height:1000}); await customer.goto('/customer-preview');
  await customer.getByPlaceholder('顾客开发身份').fill(s.identity+'-customer'); await customer.getByRole('button', { name: '顾客开发登录', exact: true }).click();
  await customer.getByPlaceholder('门店编号或 salon-store 信息码').fill(s.store.id); await customer.getByRole('button', { name: '进入这家门店', exact: true }).click();
  await customer.getByPlaceholder('认领手机号').fill('13800000009'); await customer.getByRole('button', { name: '提交认领申请', exact: true }).click();
  await expect(customer.getByText('等待店主核验', { exact: true })).toBeVisible(); await expect(customer.getByText('陈女士', { exact: true })).toHaveCount(0);
  const code = (await customer.locator('.claim-code').innerText()).trim();
  const web = await page.context().newPage(); await web.goto(ownerUrl); await web.getByLabel('开发身份').fill(s.identity); await web.getByRole('button', { name: '登录管理工作台' }).click();
  await web.getByRole('button', { name: s.store.name, exact: true }).click(); await web.getByRole('tab', { name: '会员管理' }).click();
  await web.getByRole('button', { name: '核验此申请', exact: true }).click();
  await web.getByLabel('选定会员档案').click(); await web.getByRole('option', { name: new RegExp(memberNo) }).click();
  await web.getByLabel('顾客出示的核验码').fill(code); await web.getByLabel('核验依据或拒绝原因').fill('已当面核对手机申请和原纸质消费凭据'); await web.getByLabel('已核对本人身份与原会员资料').check();
  await web.getByRole('button', { name: '核验绑定', exact: true }).click(); await web.getByRole('button', { name: '暂不绑定', exact: true }).click();
  await expect(customer.getByText('等待店主核验', { exact: true })).toBeVisible();
  let drop = true; await web.route('**/member-claims/*/decision', async route => { if (drop) { drop=false; const response=await route.fetch(); expect(response.ok()).toBeTruthy(); await route.abort(); } else await route.continue(); });
  await web.getByRole('button', { name: '核验绑定', exact: true }).click(); await web.getByRole('button', { name: '确认核验并绑定', exact: true }).click();
  await expect(web.getByRole('button', { name: '核实原核验结果', exact: true })).toBeVisible(); await web.getByRole('button', { name: '核实原核验结果', exact: true }).click();
  await expect(web.getByRole('region', { name: '认领核验详情' }).getByText('已核验绑定', { exact: true })).toBeVisible();
  await customer.getByRole('button', { name: '刷新本店会员与申请', exact: true }).click(); await expect(customer.getByText(memberNo, { exact: true })).toBeVisible();
  await expect(customer.getByText('陈女士', { exact: true })).toBeVisible();
  await web.screenshot({ path: 'test-results/t07-owner-claim.png', fullPage: true }); await customer.screenshot({ path: 'test-results/t07-customer-member.png', fullPage: true });
  await customer.reload(); await expect(customer.getByText(memberNo, { exact: true })).toBeVisible();
  await customer.getByRole('button', { name: '顾客退出登录', exact: true }).click(); await expect(customer.getByText(memberNo, { exact: true })).toHaveCount(0);
});

test('Web无手机号与重号建档，顾客启动参数进入、申请丢响应恢复、错误核验码拒绝及拒绝后再认领', async ({ page }) => {
  test.setTimeout(60000); const s=await setup(page);await page.goto(ownerUrl);await page.getByLabel('开发身份').fill(s.identity);await page.getByRole('button',{name:'登录管理工作台'}).click();await page.getByRole('button',{name:s.store.name,exact:true}).click();await page.getByRole('tab',{name:'会员管理'}).click();
  await page.getByLabel('会员称呼（可选）').fill('无手机号会员');await page.getByRole('button',{name:'保存会员档案',exact:true}).click();
  await expect(page.locator('.member-created')).toContainText('未登记手机号');
  const memberNo=(await page.locator('.member-created').innerText()).match(/HY-[A-F0-9-]{36}/)![0];
  for(const name of ['重号甲','重号乙']){await page.getByLabel('会员称呼（可选）').fill(name);await page.getByLabel('会员手机号（可不填）').fill('13900000008');await page.getByRole('button',{name:'保存会员档案',exact:true}).click();await expect(page.locator('.member-created')).toContainText(name);}
  await expect(page.locator('.member-created')).toContainText('本店同号 2 份档案');
  const customer=await page.context().newPage();await customer.goto('/customer-preview?storeId='+s.store.id);await customer.getByPlaceholder('顾客开发身份').fill(s.identity+'-customer');await customer.getByRole('button',{name:'顾客开发登录',exact:true}).click();
  await customer.getByRole('button',{name:'按会员编号申请',exact:true}).click();await customer.getByPlaceholder('完整会员编号').fill(memberNo);
  let drop=true;await customer.route('**/customer/stores/*/member-claims',async route=>{if(drop){drop=false;const response=await route.fetch();expect(response.ok()).toBeTruthy();await route.abort();}else await route.continue();});
  await customer.getByRole('button',{name:'提交认领申请',exact:true}).click();await expect(customer.getByRole('button',{name:'核实原认领申请',exact:true})).toBeVisible();await customer.getByRole('button',{name:'核实原认领申请',exact:true}).click();
  const code=(await customer.locator('.claim-code').innerText()).trim();
  await page.getByRole('button',{name:'刷新会员与认领',exact:true}).click();await page.getByRole('button',{name:'核验此申请',exact:true}).click();await page.getByLabel('选定会员档案').click();await page.getByRole('option',{name:new RegExp(memberNo)}).click();
  await page.getByLabel('顾客出示的核验码').fill((code[0]==='A'?'B':'A')+code.slice(1));await page.getByLabel('核验依据或拒绝原因').fill('资料不足，请补原纸质会员卡');await page.getByLabel('已核对本人身份与原会员资料').check();
  await page.getByRole('button',{name:'核验绑定',exact:true}).click();await page.getByRole('button',{name:'确认核验并绑定',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'核验码与顾客本次申请不一致'})).toBeVisible();
  await page.getByRole('button',{name:'拒绝本次申请',exact:true}).click();await page.getByRole('button',{name:'确认拒绝认领',exact:true}).click();await customer.getByRole('button',{name:'刷新本店会员与申请',exact:true}).click();await expect(customer.getByText('资料不足，请补原纸质会员卡',{exact:true})).toBeVisible();
  await customer.getByPlaceholder('完整会员编号').fill(memberNo);await customer.getByRole('button',{name:'提交认领申请',exact:true}).click();const nextCode=(await customer.locator('.claim-code').innerText()).trim();
  await page.getByRole('button',{name:'刷新会员与认领',exact:true}).click();await page.getByRole('row').filter({hasText:'待核验'}).getByRole('button',{name:'核验此申请'}).click();await page.getByLabel('选定会员档案').click();await page.getByRole('option',{name:new RegExp(memberNo)}).click();await page.getByLabel('顾客出示的核验码').fill(nextCode);await page.getByLabel('核验依据或拒绝原因').fill('补齐纸质会员卡并核对本次申请');await page.getByLabel('已核对本人身份与原会员资料').check();await page.getByRole('button',{name:'核验绑定',exact:true}).click();await page.getByRole('button',{name:'确认核验并绑定',exact:true}).click();
  await customer.getByRole('button',{name:'刷新本店会员与申请',exact:true}).click();await expect(customer.locator('.verified-member')).toContainText(memberNo);
  const b=await setup(page,'会员切换验收店');await customer.getByPlaceholder('门店编号或 salon-store 信息码').fill(b.store.id);await customer.getByRole('button',{name:'进入这家门店',exact:true}).click();
  await expect(customer.locator('.membership .card-title')).toHaveText(b.store.name);await expect(customer.locator('.first-source')).toContainText(s.store.name);await expect(customer.locator('.verified-member')).toHaveCount(0);await expect(customer.getByText(memberNo,{exact:true})).toHaveCount(0);
});

test('退出后晚到的顾客会员响应不能恢复旧申请或进入另一个顾客页面', async ({ page }) => {
  const s=await setup(page);await page.goto('/customer-preview');await page.getByPlaceholder('顾客开发身份').fill(s.identity+'-first');await page.getByRole('button',{name:'顾客开发登录',exact:true}).click();await page.getByPlaceholder('门店编号或 salon-store 信息码').fill(s.store.id);await page.getByRole('button',{name:'进入这家门店',exact:true}).click();await page.getByPlaceholder('认领手机号').fill('13800000007');await page.getByRole('button',{name:'提交认领申请',exact:true}).click();const oldCode=(await page.locator('.claim-code').innerText()).trim();
  let release!:()=>void;let captured!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});const waiting=new Promise<void>(resolve=>{captured=resolve;});let once=true;
  await page.route('**/customer/stores/*/membership',async route=>{if(once){once=false;const response=await route.fetch();captured();await gate;await route.fulfill({response});}else await route.continue();});
  await page.getByRole('button',{name:'刷新本店会员与申请',exact:true}).click();await waiting;await page.getByRole('button',{name:'顾客退出登录',exact:true}).click();
  await page.getByPlaceholder('顾客开发身份').fill(s.identity+'-second');await page.getByRole('button',{name:'顾客开发登录',exact:true}).click();await page.getByRole('button',{name:'进入这家门店',exact:true}).click();await expect(page.getByPlaceholder('认领手机号')).toBeVisible();release();
  await expect(page.locator('.claim-code')).toHaveCount(0);await expect(page.getByText(oldCode,{exact:true})).toHaveCount(0);
});
