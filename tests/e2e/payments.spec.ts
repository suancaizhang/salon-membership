import {test,expect,type Page} from '@playwright/test';
const platformOrigin='http://127.0.0.1:5183',ownerOrigin='http://127.0.0.1:5184',platform={Origin:platformOrigin};
async function setup(page:Page,scenario='pending',configure=true){
 const identity='t15-'+crypto.randomUUID().slice(0,8),name='渠道验收店'+identity;
 await page.request.post('/api/auth/platform/login',{headers:platform,data:{email:'e2e@test.local',password:'e2e-password-for-tests-only'}});
 const store=await(await page.request.post('/api/platform/stores',{headers:platform,data:{requestId:crypto.randomUUID(),name,address:'西安市渠道路15号',contactName:'店主',contactPhone:'13800000001'}})).json();
 const invitation=await(await page.request.post(`/api/platform/stores/${store.id}/owner-invitation`,{headers:platform,data:{}})).json(),owner=await(await page.request.post('/api/auth/merchant/development',{data:{identity}})).json(),auth={Authorization:'Bearer '+owner.token};
 await page.request.post('/api/merchant/owner-invitation',{headers:auth,data:{code:invitation.code}});
 const base=`/api/merchant/stores/${store.id}`,service=await(await page.request.post(base+'/services',{headers:auth,data:{requestId:crypto.randomUUID(),serviceId:crypto.randomUUID(),expectedVersion:0,name:'渠道验收精剪',priceFen:'5800',active:true}})).json(),staff=await(await page.request.post(base+'/service-staff',{headers:auth,data:{requestId:crypto.randomUUID(),staffId:crypto.randomUUID(),expectedVersion:0,name:'渠道验收师傅',active:true}})).json();
 const order=await(await page.request.post(base+'/orders',{headers:auth,data:{requestId:crypto.randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]}})).json();
 if(configure)expect((await page.request.post(`/api/platform/stores/${store.id}/payment-capabilities`,{headers:platform,data:{requestId:crypto.randomUUID(),channel:'wechat',purpose:'service',expectedVersion:0,status:'simulation',merchantReference:'SIM-BROWSER',reason:'浏览器服务消费模拟验收',scenario,delayMs:5000}})).ok()).toBeTruthy();
 return {identity,store,order,base,auth};
}
async function openOrder(page:Page,s:Awaited<ReturnType<typeof setup>>){
 await page.setViewportSize({width:420,height:1000});await page.goto('/merchant-preview');await page.getByPlaceholder('开发身份标识').fill(s.identity);await page.getByRole('button',{name:'使用开发身份登录',exact:true}).click();await page.getByRole('button',{name:'进入门店',exact:true}).click();await page.getByRole('button',{name:'查看订单 '+s.order.id.slice(0,8),exact:true}).click();
}
test('平台独立配置业务能力，收银发起、平台通知和店主查单贯通，模拟日结分列',async({page})=>{
 test.setTimeout(60000);const s=await setup(page,'pending',false);await page.goto('/');await page.locator('tr').filter({hasText:s.store.name}).getByRole('button',{name:'渠道能力',exact:true}).click();
 const drawer=page.getByRole('dialog');await drawer.getByRole('button',{name:'配置微信服务消费',exact:true}).click();await drawer.getByRole('button',{name:'保存渠道能力',exact:true}).click();await expect(drawer.getByText('仅模拟已开通', {exact:true})).toHaveCount(1);await page.screenshot({path:'test-results/evidence/t15-platform.png'});
 const merchant=await page.context().newPage();await openOrder(merchant,s);await merchant.getByRole('button',{name:'发起微信模拟支付',exact:true}).click();await expect(merchant.getByText(/等待渠道结果 · 微信/)).toBeVisible();
 await drawer.getByRole('button',{name:'刷新渠道与支付记录'}).click();await drawer.getByRole('button',{name:'模拟成功',exact:true}).click();await expect(drawer.getByText('模拟支付完成',{exact:true})).toBeVisible();await drawer.getByRole('button',{name:'模拟成功',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:'test-results/evidence/t15-platform-events.png'});
 await merchant.getByRole('button',{name:'查询渠道结果',exact:true}).click();await expect(merchant.getByText(/模拟支付完成 · 微信/)).toBeVisible();expect((await merchant.getByRole('button',{name:'查询渠道结果',exact:true}).boundingBox())!.height).toBeGreaterThanOrEqual(44);await merchant.screenshot({path:'test-results/evidence/t15-merchant.png',fullPage:true});
 await page.goto(ownerOrigin);await page.getByLabel('开发身份').fill(s.identity);await page.getByRole('button',{name:'登录管理工作台'}).click();await page.getByRole('button',{name:s.store.name,exact:true}).click();await expect(page.getByText('模拟支付验收',{exact:true})).toBeVisible();
 await expect(page.getByTestId('simulated-amount')).toHaveText('58.00');await expect(page.getByTestId('cash-amount')).toHaveText('0.00');await expect(page.getByTestId('service-amount')).toHaveText('0.00');
 await page.getByRole('tab',{name:'渠道支付',exact:true}).click();await expect(page.getByText('模拟支付完成',{exact:true})).toBeVisible();await page.setViewportSize({width:768,height:1024});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await page.screenshot({path:'test-results/evidence/t15-owner.png',fullPage:true});await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await merchant.close();
});
test('未知结果关闭仍未知，阻止现金和改价；可信模拟恢复后查原笔完成',async({page})=>{
 test.setTimeout(60000);const s=await setup(page,'unreachable');await openOrder(page,s);await page.getByRole('button',{name:'发起微信模拟支付',exact:true}).click();await expect(page.getByText(/结果未知，待核实 · 微信/)).toBeVisible();
 await page.getByRole('button',{name:'请求渠道关闭',exact:true}).click();await expect(page.getByText(/结果未知，待核实 · 微信/)).toBeVisible();
 const attempt=(await(await page.request.get(s.base+'/payments',{headers:s.auth})).json())[0];
 const cash=await page.request.post(s.base+'/orders/'+s.order.id+'/cash-settlement',{headers:s.auth,data:{requestId:crypto.randomUUID(),amountFen:'5800',expectedPricingVersion:1,cashReceived:true,serviceOccurredAt:new Date().toISOString()}});expect(cash.status()).toBe(409);
 expect((await page.request.post(`/api/platform/stores/${s.store.id}/payments/${attempt.id}/simulation-events`,{headers:platform,data:{requestId:crypto.randomUUID(),action:'success'}})).ok()).toBeTruthy();await page.getByRole('button',{name:'查询渠道结果',exact:true}).click();await expect(page.getByText(/模拟支付完成 · 微信/)).toBeVisible();
});
test('丢失创建响应后重试原笔，重复和乱序通知不产生第二份收款',async({page})=>{
 test.setTimeout(60000);const s=await setup(page);await openOrder(page,s);let first=true;
 await page.route('**/orders/*/payments',async route=>{if(first){first=false;const r=await route.fetch();expect(r.ok()).toBeTruthy();await route.abort('failed');}else await route.continue();});
 await page.getByRole('button',{name:'发起微信模拟支付',exact:true}).click();await expect(page.getByText(/请核实原支付，勿重复收款/)).toBeVisible();await page.getByRole('button',{name:'核实原笔',exact:true}).click();await expect(page.getByText(/等待渠道结果 · 微信/)).toBeVisible();
 const payments=await(await page.request.get(s.base+'/payments',{headers:s.auth})).json();expect(payments).toHaveLength(1);const id=payments[0].id;
 for(const action of ['success','duplicate','pending','failure'])expect((await page.request.post(`/api/platform/stores/${s.store.id}/payments/${id}/simulation-events`,{headers:platform,data:{requestId:crypto.randomUUID(),action}})).ok()).toBeTruthy();
 await page.getByRole('button',{name:'查询渠道结果',exact:true}).click();await expect(page.getByText(/模拟支付完成 · 微信/)).toBeVisible();
 expect(await(await page.request.get(s.base+'/payments',{headers:s.auth})).json()).toMatchObject([{id,state:'succeeded',applied:true}]);
});
