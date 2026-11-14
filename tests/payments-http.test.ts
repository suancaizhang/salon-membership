import {afterAll,beforeAll,expect,it} from 'vitest';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {connectDatabase} from '@salon/db';
import {Onboarding,ServiceOrders} from '@salon/business';
import {provisionAdmin} from '../packages/business/src/provision-admin';
import {createApplication} from '../apps/api/src/app';
import {DevelopmentWechatLogin} from '../apps/api/src/wechat';
let c:ReturnType<typeof connectDatabase>,app:Awaited<ReturnType<typeof createApplication>>,base:string,storeId:string,owner:string,orderId:string,cookie:string;
const key=randomBytes(32).toString('hex'),origin='http://127.0.0.1:5173',ownerOrigin='http://127.0.0.1:5174';
beforeAll(async()=>{
 c=connectDatabase(process.env.TEST_DATABASE_URL!);const o=new Onboarding({db:c.db,encryptionKey:key,wechat:new DevelopmentWechatLogin()});
 await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'payment-http@test.local','payment-http-only');const admin=(await o.loginAdmin('payment-http@test.local','payment-http-only')).token;
 storeId=(await o.createStore(admin,{requestId:randomUUID(),name:'渠道HTTP店',address:'西安渠道路15号',contactName:'店主',contactPhone:'13800000001'})).id;
 owner=(await o.loginMerchant('payment-http-owner')).token;await o.acceptOwnerInvitation(owner,(await o.createOwnerInvitation(admin,storeId)).code);
 const orders=new ServiceOrders({db:c.db,onboarding:o}),service=await orders.publishService(owner,storeId,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'渠道HTTP服务',priceFen:'5800',active:true}),staff=await orders.saveServiceStaff(owner,storeId,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'师傅',active:true});
 orderId=(await orders.createWalkIn(owner,storeId,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]})).id;
 app=await createApplication({db:c.db,encryptionKey:key,mode:'development',adminOrigin:origin,ownerOrigin,simulationEnabled:true});await app.listen(0,'127.0.0.1');base=await app.getUrl();
 const login=await fetch(base+'/api/auth/platform/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email:'payment-http@test.local',password:'payment-http-only'})});cookie=login.headers.get('set-cookie')!.split(';')[0];
});
afterAll(async()=>{await app?.close();await c?.pool.end();});
const req=(path:string,body?:unknown,headers:Record<string,string>={})=>fetch(base+'/api'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
it('HTTP平台Cookie与Origin配置能力，商家不能上传成功状态或调用模拟控制',async()=>{
 const path=`/platform/stores/${storeId}/payment-capabilities`,config={requestId:randomUUID(),channel:'wechat',purpose:'service',expectedVersion:0,status:'simulation',merchantReference:'SIM-HTTP',reason:'HTTP渠道能力本地验收',scenario:'pending',delayMs:50};
 expect((await req(path,config,{Cookie:cookie,Origin:'https://other.test'})).status).toBe(403);
 expect((await req(path,config,{Cookie:cookie,Origin:origin})).status).toBe(200);
 const auth={Authorization:'Bearer '+owner},input={requestId:randomUUID(),channel:'wechat',purpose:'service',expectedPricingVersion:1,amountFen:'5800',serviceOccurredAt:new Date(Date.now()-1000).toISOString()},create=`/merchant/stores/${storeId}/orders/${orderId}/payments`;
 expect((await req(create,{...input,paid:true},auth)).status).toBe(400);
 const result=await req(create,input,auth);expect(result.status).toBe(200);const a=await result.json();expect(a.state).toBe('pending');
 const lab=`/platform/stores/${storeId}/payments/${a.id}/simulation-events`,event={requestId:randomUUID(),action:'success'};
 expect((await req(lab,event,{...auth,Origin:origin})).status).toBe(401);
 expect((await req(lab,event,{Cookie:cookie,Origin:origin})).status).toBe(200);
 expect(await(await req(`/merchant/stores/${storeId}/payments/${a.id}/query`,{requestId:randomUUID()},auth)).json()).toMatchObject({state:'succeeded',applied:true});
 expect((await req('/payments/simulation/callback',{attemptId:a.id},{'x-simulation-signature':'0'.repeat(64)})).status).toBe(401);
 const raw=JSON.stringify({eventId:'raw-http-bytes',attemptId:a.id,channel:a.channel,merchantReference:a.merchantReference,amountFen:a.amountFen,currency:'CNY',state:'pending',providerTransactionId:null},null,2),signature=createHmac('sha256',key).update('simulated-callback:').update(raw).digest('hex');
 expect((await fetch(base+'/api/payments/simulation/callback',{method:'POST',headers:{'Content-Type':'application/json','x-simulation-signature':signature},body:raw})).status).toBe(200);
 expect((await fetch(base+'/api/payments/simulation/callback',{method:'POST',headers:{'Content-Type':'application/json','x-simulation-signature':signature},body:raw+' '})).status).toBe(401);
});
it('店主支付查询严格独立Cookie，跨站写入与混用凭据拒绝',async()=>{
 const login=await req('/auth/merchant/development',{identity:'payment-http-owner'},{Origin:ownerOrigin,'X-Merchant-Session':'cookie'}),ownerCookie=login.headers.get('set-cookie')!.split(';')[0];
 const path=`/merchant/owner/stores/${storeId}/payments`;
 expect((await req(path,undefined,{Cookie:ownerCookie,Origin:ownerOrigin})).status).toBe(200);
 expect((await req(path,undefined,{Cookie:ownerCookie,Origin:ownerOrigin,Authorization:'Bearer '+owner})).status).toBe(400);
 const a=(await(await req(path,undefined,{Cookie:ownerCookie,Origin:ownerOrigin})).json())[0];
 expect((await req(path+'/'+a.id+'/query',{requestId:randomUUID()},{Cookie:ownerCookie,Origin:'https://other.test'})).status).toBe(403);
 expect((await req(path+'/'+a.id+'/query',{requestId:randomUUID()},{Cookie:ownerCookie,Origin:ownerOrigin})).status).toBe(200);
});
it('应用工厂在生产环境拒绝模拟支付，不依赖入口脚本',async()=>{
 const prev=process.env.NODE_ENV;process.env.NODE_ENV='production';try{await expect(createApplication({db:c.db,encryptionKey:key,mode:'development',adminOrigin:origin,simulationEnabled:true})).rejects.toMatchObject({code:'SIMULATION_DISABLED'});}finally{process.env.NODE_ENV=prev;}
});
