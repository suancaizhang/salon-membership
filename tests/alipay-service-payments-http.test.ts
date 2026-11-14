import {afterAll,beforeAll,expect,it} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import {connectDatabase} from '@salon/db';
import {Onboarding,Payments,ServiceOrders} from '@salon/business';
import {createApplication} from '../apps/api/src/app';
import {DevelopmentWechatLogin} from '../apps/api/src/wechat';
import {provisionAdmin} from '../packages/business/src/provision-admin';
import {AlipayProtocolFixture} from './alipay-pay-fixture';
let c:ReturnType<typeof connectDatabase>,app:Awaited<ReturnType<typeof createApplication>>,base:string,storeId:string,orderId:string,owner:string,attempt:{id:string};
const origin='http://127.0.0.1:5173',ownerOrigin='http://127.0.0.1:5174',fixture=new AlipayProtocolFixture(),encryptionKey=randomBytes(32).toString('hex');
beforeAll(async()=>{
 c=connectDatabase(process.env.TEST_DATABASE_URL!);const o=new Onboarding({db:c.db,encryptionKey,wechat:new DevelopmentWechatLogin()});await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t17-http@test.local','t17-http-password-only');const admin=(await o.loginAdmin('t17-http@test.local','t17-http-password-only')).token;
 storeId=(await o.createStore(admin,{requestId:randomUUID(),name:'支付宝HTTP协议店',address:'西安市协议路17号',contactName:'店主',contactPhone:'13800000001'})).id;owner=(await o.loginMerchant('t17-http-owner')).token;await o.acceptOwnerInvitation(owner,(await o.createOwnerInvitation(admin,storeId)).code);
 const orders=new ServiceOrders({db:c.db,onboarding:o}),service=await orders.publishService(owner,storeId,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'HTTP精剪',priceFen:'5800',active:true}),staff=await orders.saveServiceStaff(owner,storeId,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'协议师傅',active:true});orderId=(await orders.createWalkIn(owner,storeId,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]})).id;
 await new Payments({db:c.db,onboarding:o,encryptionKey,alipay:fixture.gateway(storeId)}).configure(admin,storeId,{requestId:randomUUID(),expectedVersion:0,channel:'alipay',purpose:'service',status:'alipay',merchantReference:'ALI-pilot',reason:'协议测试：虚构门店应用授权已核验',scenario:'pending',delayMs:0,alipayVerified:true});
 app=await createApplication({db:c.db,encryptionKey,mode:'development',adminOrigin:origin,ownerOrigin,alipay:fixture.gateway(storeId)});await app.listen(0,'127.0.0.1');base=await app.getUrl();
});
afterAll(async()=>{await app?.close();await c?.pool.end();});
const req=(path:string,body?:unknown,headers:Record<string,string>={})=>fetch(base+'/api'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined});
it('店主Cookie会话和同源约束创建支付宝本单二维码，不需要顾客微信身份',async()=>{
 const login=await req('/auth/merchant/development',{identity:'t17-http-owner'},{Origin:ownerOrigin,'X-Merchant-Session':'cookie'});expect(login.status).toBe(200);const cookie=login.headers.get('set-cookie')!.split(';')[0],path=`/merchant/owner/stores/${storeId}/orders/${orderId}/payments`,input={requestId:randomUUID(),channel:'alipay',purpose:'service',expectedPricingVersion:1,amountFen:'5800',serviceOccurredAt:new Date().toISOString()};
 expect((await req(path,input,{Origin:'https://other.example',Cookie:cookie})).status).toBe(403);expect((await req(path,{...input,paid:true},{Origin:ownerOrigin,Cookie:cookie})).status).toBe(400);
 const r=await req(path,input,{Origin:ownerOrigin,Cookie:cookie});expect(r.status).toBe(200);attempt=await r.json();expect(attempt).toMatchObject({mode:'alipay',state:'pending',qrCode:expect.stringContaining('https://qr.alipay.com/')});expect(JSON.stringify(attempt)).not.toContain(fixture.token);
});
it('表单回调无需会话，原始签名验证后纯文本success，篡改和参数重复应答failure',async()=>{
 fixture.succeed(attempt.id.replaceAll('-',''));const raw=fixture.notification(attempt.id.replaceAll('-','')).toString(),notify=(body:string,type='application/x-www-form-urlencoded')=>fetch(base+'/api/payments/alipay/callback',{method:'POST',headers:{'Content-Type':type},body});
 const bad=await notify(raw.replace('58.00','58.02'));expect(bad.status).toBe(400);expect(await bad.text()).toBe('failure');const duplicate=await notify(raw+'&seller_id=other');expect(duplicate.status).toBe(400);expect(await duplicate.text()).toBe('failure');
 for(let i=0;i<2;i++){const r=await notify(raw);expect(r.status).toBe(200);expect(r.headers.get('content-type')).toContain('text/plain');expect(await r.text()).toBe('success');}
 expect(await(await req(`/merchant/stores/${storeId}/orders/${orderId}`,undefined,{Authorization:'Bearer '+owner})).json()).toMatchObject({status:'completed',paymentMode:'alipay',memberId:null});
});
it('无支付宝配置时回调503 failure，JSON或错误绑定拒绝成功应答',async()=>{
 const disabled=await createApplication({db:c.db,encryptionKey,mode:'development',adminOrigin:origin});await disabled.listen(0,'127.0.0.1');try{const r=await fetch(await disabled.getUrl()+'/api/payments/alipay/callback',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'anything=test'});expect(r.status).toBe(503);expect(await r.text()).toBe('failure');}finally{await disabled.close();}
 const raw=fixture.notification(attempt.id.replaceAll('-',''),{seller_id:'2088999999999999'},'wrong-seller');const r=await fetch(base+'/api/payments/alipay/callback',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:raw.toString()});expect(r.status).toBe(400);expect(await r.text()).toBe('failure');
});
