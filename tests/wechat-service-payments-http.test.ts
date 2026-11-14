import {afterAll,beforeAll,expect,it} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import {connectDatabase} from '@salon/db';
import {Onboarding,ServiceOrders} from '@salon/business';
import {createApplication} from '../apps/api/src/app';
import {DevelopmentWechatLogin} from '../apps/api/src/wechat';
import {provisionAdmin} from '../packages/business/src/provision-admin';
import {WechatProtocolFixture,wechatTestAppId} from './wechat-pay-fixture';
let c:ReturnType<typeof connectDatabase>,app:Awaited<ReturnType<typeof createApplication>>,base:string,storeId:string,orderId:string,owner:string,customer:string,platformCookie:string,attempt:{id:string;paymentCode:string};
const origin='http://127.0.0.1:5173',ownerOrigin='http://127.0.0.1:5174',fixture=new WechatProtocolFixture();
beforeAll(async()=>{
 c=connectDatabase(process.env.TEST_DATABASE_URL!);const encryptionKey=randomBytes(32).toString('hex'),o=new Onboarding({db:c.db,encryptionKey,wechat:new DevelopmentWechatLogin(),customerWechat:{exchange:async code=>({provider:'wechat',appId:wechatTestAppId,subjectId:code})}});
 await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t16-http@test.local','t16-http-password-only');const admin=(await o.loginAdmin('t16-http@test.local','t16-http-password-only')).token;
 storeId=(await o.createStore(admin,{requestId:randomUUID(),name:'微信HTTP协议店',address:'西安市协议路16号',contactName:'店主',contactPhone:'13800000001'})).id;
 owner=(await o.loginMerchant('t16-http-owner')).token;await o.acceptOwnerInvitation(owner,(await o.createOwnerInvitation(admin,storeId)).code);customer=(await o.loginCustomer('t16-http-openid')).token;
 const orders=new ServiceOrders({db:c.db,onboarding:o}),service=await orders.publishService(owner,storeId,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'HTTP精剪',priceFen:'5800',active:true}),staff=await orders.saveServiceStaff(owner,storeId,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'协议师傅',active:true});orderId=(await orders.createWalkIn(owner,storeId,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]})).id;
 app=await createApplication({db:c.db,encryptionKey,mode:'development',adminOrigin:origin,ownerOrigin,wechatPay:fixture.gateway(storeId),simulationEnabled:true});await app.listen(0,'127.0.0.1');base=await app.getUrl();
 const login=await req('/auth/platform/login',{email:'t16-http@test.local',password:'t16-http-password-only'},{Origin:origin});platformCookie=login.headers.get('set-cookie')!.split(';')[0];
});
afterAll(async()=>{await app?.close();await c?.pool.end();});
const req=(path:string,body?:unknown,headers:Record<string,string>={})=>fetch(base+'/api'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
it('HTTP平台核验真实服务能力、店主独立Cookie选原单、顾客签名预付且不能声明成功',async()=>{
 const config={requestId:randomUUID(),channel:'wechat',purpose:'service',status:'wechat',merchantReference:'WX-pilot',expectedVersion:0,reason:'本地协议测试核验商户与应用绑定',scenario:'pending',delayMs:0,wechatVerified:true},path=`/platform/stores/${storeId}/payment-capabilities`;
 expect((await req(path,{...config,wechatVerified:undefined},{Origin:origin,Cookie:platformCookie})).status).toBe(400);expect((await req(path,config,{Origin:origin,Cookie:platformCookie})).status).toBe(200);
 const login=await req('/auth/merchant/development',{identity:'t16-http-owner'},{Origin:ownerOrigin,'X-Merchant-Session':'cookie'}),cookie=login.headers.get('set-cookie')!.split(';')[0],ownerPath=`/merchant/owner/stores/${storeId}`;
 expect((await req(ownerPath+'/orders',undefined,{Origin:ownerOrigin,Cookie:cookie})).status).toBe(200);expect((await req(ownerPath+'/orders',undefined,{Origin:ownerOrigin,Cookie:cookie,Authorization:'Bearer '+owner})).status).toBe(400);
 const input={requestId:randomUUID(),channel:'wechat',purpose:'service',expectedPricingVersion:1,amountFen:'5800',serviceOccurredAt:new Date(Date.now()-1000).toISOString()};expect((await req(ownerPath+'/orders/'+orderId+'/payments',input,{Origin:'https://other.example',Cookie:cookie})).status).toBe(403);
 const r=await req(ownerPath+'/orders/'+orderId+'/payments',input,{Origin:ownerOrigin,Cookie:cookie});expect(r.status).toBe(200);attempt=await r.json();
 expect((await req('/customer/service-payments/lookup',{paymentCode:attempt.paymentCode})).status).toBe(401);
 const body={requestId:randomUUID(),paymentCode:attempt.paymentCode,accepted:true},auth={Authorization:'Bearer '+customer};expect((await req('/customer/service-payments/start',{...body,paid:true},auth)).status).toBe(400);expect((await req('/customer/service-payments/start',{...body,openid:'forged'},auth)).status).toBe(400);
 const started=await(await req('/customer/service-payments/start',body,auth)).json();expect(fixture.verifyParameters(started.parameters)).toBe(true);expect(started.payment.state).toBe('pending');
});
it('HTTP真实通知原始字节验签、AES解密并204应答，重复不二次结算',async()=>{
 fixture.succeed(attempt.id.replaceAll('-',''));const n=fixture.notification(attempt.id.replaceAll('-','')),headers=new Headers(n.headers);headers.set('content-type','application/json');
 expect((await fetch(base+'/api/payments/wechat/callback',{method:'POST',headers,body:n.raw.toString()+' '})).status).toBe(401);
 const result=await fetch(base+'/api/payments/wechat/callback',{method:'POST',headers,body:n.raw.toString()});expect(result.status).toBe(204);expect(await result.text()).toBe('');
 expect((await fetch(base+'/api/payments/wechat/callback',{method:'POST',headers,body:n.raw.toString()})).status).toBe(204);
 expect(await(await req('/customer/service-payments/query',{paymentCode:attempt.paymentCode},{Authorization:'Bearer '+customer})).json()).toMatchObject({state:'succeeded',receivedAmountFen:'5800'});
});
it('缺少真实配置时拒绝真实准入和支付接口，不回退为模拟交易',async()=>{
 const disabled=await createApplication({db:c.db,encryptionKey:randomBytes(32).toString('hex'),mode:'development',adminOrigin:origin});await disabled.listen(0,'127.0.0.1');try{expect((await fetch(await disabled.getUrl()+'/api/customer/service-payments/lookup',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+customer},body:JSON.stringify({paymentCode:attempt.paymentCode})})).status).toBe(503);}finally{await disabled.close();}
});
