import { afterAll,beforeAll,expect,it } from 'vitest';
import { randomBytes,randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { connectDatabase,withPrincipal } from '@salon/db';
import { Onboarding,Payments,ServiceOrders,CashSettlement,OrderAdjustments,SimulatedPaymentAdapter } from '@salon/business';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import type { ConfigurePaymentInput,CreatePaymentInput,PaymentObservation } from '@salon/contracts';
import {Pool} from 'pg';
let c:ReturnType<typeof connectDatabase>,o:Onboarding,p:Payments,orders:ServiceOrders,cash:CashSettlement,admin:string,support:string;
const key=randomBytes(32).toString('hex');
beforeAll(async()=>{
 c=connectDatabase(process.env.TEST_DATABASE_URL!);o=new Onboarding({db:c.db,encryptionKey:key,wechat:{exchange:async code=>({provider:'development',appId:'t15',subjectId:code})}});
 p=new Payments({db:c.db,onboarding:o,encryptionKey:key,simulationEnabled:true});orders=new ServiceOrders({db:c.db,onboarding:o});cash=new CashSettlement({db:c.db,onboarding:o});
 await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'payment@test.local','payment-password-only');admin=(await o.loginAdmin('payment@test.local','payment-password-only')).token;
 await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'payment-support@test.local','payment-support-only','support');support=(await o.loginAdmin('payment-support@test.local','payment-support-only')).token;
});
afterAll(async()=>{await c?.pool.end();});
async function setup(scenario:ConfigurePaymentInput['scenario']='pending',enabled=true){
 const store=await o.createStore(admin,{requestId:randomUUID(),name:'渠道测试店',address:'西安测试路15号',contactName:'店主',contactPhone:'13800000001'}),owner=(await o.loginMerchant(randomUUID())).token;
 await o.acceptOwnerInvitation(owner,(await o.createOwnerInvitation(admin,store.id)).code);
 const service=await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'洗剪吹',priceFen:'5800',active:true});
 const staff=await orders.saveServiceStaff(owner,store.id,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'小林',active:true});
 const order=await orders.createWalkIn(owner,store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]});
 const config:ConfigurePaymentInput={requestId:randomUUID(),channel:'wechat',purpose:'service',expectedVersion:0,status:'simulation',merchantReference:'SIM-TEST',reason:'本地服务消费模拟验收',scenario,delayMs:50};
 if(enabled) await p.configure(admin,store.id,config);
 const input:CreatePaymentInput={requestId:randomUUID(),channel:'wechat',purpose:'service',expectedPricingVersion:1,amountFen:'5800',serviceOccurredAt:new Date(Date.now()-1000).toISOString()};
 return {store,owner,order,config,input,create:()=>p.create(owner,store.id,order.id,input)};
}
it('六项能力默认关闭、按业务独立，管理员配置版本和请求幂等',async()=>{
 const s=await setup('pending',false);expect(await p.capabilities(s.owner,s.store.id)).toEqual([]);
 await expect(s.create()).rejects.toMatchObject({code:'CHANNEL_UNAVAILABLE'});
 await expect(p.configure(support,s.store.id,s.config)).rejects.toMatchObject({code:'PLATFORM_ADMIN_REQUIRED'});
 const a=await p.configure(admin,s.store.id,s.config);expect(await p.configure(admin,s.store.id,s.config)).toEqual(a);
 expect((await p.capabilities(s.owner,s.store.id)).map(v=>v.purpose)).toEqual(['service']);
 await expect(p.create(s.owner,s.store.id,s.order.id,{...s.input,channel:'alipay'})).rejects.toMatchObject({code:'CHANNEL_UNAVAILABLE'});
 await expect(p.configure(admin,s.store.id,{...s.config,requestId:randomUUID()})).rejects.toMatchObject({code:'CAPABILITY_CHANGED'});
 await expect(p.create(s.owner,s.store.id,s.order.id,{...s.input,purpose:'stored_value'} as never)).rejects.toThrow();
 await p.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),channel:'alipay'});
 const alipay=await p.create(s.owner,s.store.id,s.order.id,{...s.input,channel:'alipay'});expect(alipay).toMatchObject({channel:'alipay',state:'pending'});
 expect(await p.simulate(admin,s.store.id,alipay.id,{requestId:randomUUID(),action:'success'})).toMatchObject({channel:'alipay',state:'succeeded',applied:true});
});
it('即时支付只完成一次，并从实际日结独立列示',async()=>{
 const s=await setup('success'),a=await s.create();expect(a).toMatchObject({state:'succeeded',applied:true,amountFen:'5800'});
 expect(await s.create()).toEqual(a);expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).paymentReceiptId).toBe(a.id);
 const report=await cash.getDailySummary(s.owner,s.store.id,new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'}));
 expect(report.cash.amountFen).toBe('0');expect(report.service.amountFen).toBe('0');expect(report.simulatedPayments).toMatchObject({amountFen:'5800',count:1});
});
it('同请求并发只发起一笔，其他支付请求、现金与改价被拦截',async()=>{
 const s=await setup(),[a,b]=await Promise.all([s.create(),s.create()]);expect(a.id).toBe(b.id);
 await expect(p.create(s.owner,s.store.id,s.order.id,{...s.input,requestId:randomUUID()})).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});
 await expect(cash.settleCash(s.owner,s.store.id,s.order.id,{requestId:randomUUID(),amountFen:'5800',cashReceived:true,expectedPricingVersion:1,serviceOccurredAt:s.input.serviceOccurredAt})).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});
 await expect(new OrderAdjustments({db:c.db,onboarding:o}).approvePrice(s.owner,s.store.id,s.order.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5000',reason:'支付期间改价测试'})).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});
});
it('支付成功但响应超时记未知，重建服务后查询原笔恢复',async()=>{
 const s=await setup('timeout_after_success'),a=await s.create();expect(a.state).toBe('unknown');
 const restarted=new Payments({db:c.db,onboarding:o,encryptionKey:key,simulationEnabled:true});
 expect(await restarted.command(s.owner,s.store.id,a.id,'query',randomUUID())).toMatchObject({state:'succeeded',applied:true});
});
it('不可达渠道的关闭结果仍未知，不能据关闭请求放行现金',async()=>{
 const s=await setup('unreachable'),a=await s.create();expect(a.state).toBe('unknown');
 expect((await p.command(s.owner,s.store.id,a.id,'close',randomUUID())).state).toBe('unknown');
 await expect(p.create(s.owner,s.store.id,s.order.id,{...s.input,requestId:randomUUID()})).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});
});
it('延迟支付通过查单确认，回调早于响应与乱序通知不回退成功',async()=>{
 const s=await setup('delayed_success'),a=await s.create();expect(a.state).toBe('pending');await new Promise(r=>setTimeout(r,60));
 expect((await p.command(s.owner,s.store.id,a.id,'query',randomUUID())).state).toBe('succeeded');
 const t=await setup('callback_before_response'),b=await t.create();expect(b.state).toBe('succeeded');
 expect((await p.simulate(admin,t.store.id,b.id,{requestId:randomUUID(),action:'pending'})).state).toBe('succeeded');
 expect((await p.simulate(admin,t.store.id,b.id,{requestId:randomUUID(),action:'failure'})).state).toBe('succeeded');
});
it('重复通知只记一份收款与应用，伪造回调验签失败',async()=>{
 const s=await setup(),a=await s.create(),cmd={requestId:randomUUID(),action:'success' as const};
 await p.simulate(admin,s.store.id,a.id,cmd);await p.simulate(admin,s.store.id,a.id,cmd);
 expect(await p.simulate(admin,s.store.id,a.id,{requestId:randomUUID(),action:'duplicate'})).toMatchObject({state:'succeeded',applied:true});
 await expect(p.callback(Buffer.from(JSON.stringify({attemptId:a.id})), '0'.repeat(64))).rejects.toMatchObject({code:'INVALID_PAYMENT_SIGNATURE'});
 const actor=await o.authenticate(s.owner,'merchant');
 const facts=await withPrincipal(c.db,actor,async tx=>{await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true),set_config('app.store_role','owner',true)`);return tx.execute(sql`SELECT * FROM payment_receipts WHERE store_id=${s.store.id}`);});expect(facts.rows).toHaveLength(1);
});
it.each(['wrong_amount','wrong_merchant','wrong_currency'] as const)('签名有效但绑定错误 %s 不结算且保留异常，可通过可信查单恢复',async action=>{
 const s=await setup(),a=await s.create();expect(await p.simulate(admin,s.store.id,a.id,{requestId:randomUUID(),action})).toMatchObject({state:'review',receiptId:null,applied:false});
 expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).status).toBe('draft');
 expect(await p.simulate(admin,s.store.id,a.id,{requestId:randomUUID(),action:'success'})).toMatchObject({state:'succeeded',applied:true});
});
it('在途能力停用后收到款保留凭证待核实，重新开通后原单查单应用',async()=>{
 const s=await setup(),a=await s.create();await p.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:1,status:'disabled'});
 expect(await p.simulate(admin,s.store.id,a.id,{requestId:randomUUID(),action:'success'})).toMatchObject({state:'review',receiptId:a.id,applied:false});
 await p.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:2});
 expect(await p.command(s.owner,s.store.id,a.id,'query',randomUUID())).toMatchObject({state:'succeeded',applied:true});
});
it.each(['pending','failure'] as const)('可信关闭或失败后可收现金，迟到成功保留款项但不能二次完成 %s',async scenario=>{
 const s=await setup(scenario),a=await s.create();if(scenario==='pending') expect((await p.command(s.owner,s.store.id,a.id,'close',randomUUID())).state).toBe('closed');
 const receipt=await cash.settleCash(s.owner,s.store.id,s.order.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5800',cashReceived:true,serviceOccurredAt:s.input.serviceOccurredAt});
 expect(await p.simulate(admin,s.store.id,a.id,{requestId:randomUUID(),action:'success'})).toMatchObject({state:'review',applied:false,receiptId:a.id});
 expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).cashReceiptId).toBe(receipt.id);
});
it('跨店、普通商家模拟与直接SQL伪造凭证被拒绝',async()=>{
 const s=await setup(),t=await setup(),a=await s.create();await expect(p.get(t.owner,s.store.id,a.id)).rejects.toMatchObject({code:'STORE_FORBIDDEN'});
 await expect(p.simulate(s.owner,s.store.id,a.id,{requestId:randomUUID(),action:'success'})).rejects.toMatchObject({status:401});
 const actor=await o.authenticate(s.owner,'merchant');
 await expect(withPrincipal(c.db,actor,tx=>tx.execute(sql`UPDATE payment_attempts SET state='succeeded' WHERE id=${a.id}`))).rejects.toThrow();
 await expect(withPrincipal(c.db,actor,tx=>tx.execute(sql`INSERT INTO payment_attempts(id) VALUES(${randomUUID()})`))).rejects.toMatchObject({cause:{code:'42501'}});
 await expect(withPrincipal(c.db,actor,async tx=>{await tx.execute(sql`SELECT set_config('app.store_id',${s.store.id},true),set_config('app.store_role','owner',true)`);return tx.execute(sql`SELECT salon_create_payment_intent(${JSON.stringify({storeId:s.store.id,channel:'wechat'})}::jsonb,'caller-chosen-secret')`);})).rejects.toMatchObject({cause:{code:'42501'}});
 await expect(withPrincipal(c.db,actor,tx=>tx.execute(sql`SELECT salon_observe_payment(${a.id},(SELECT token_hash FROM payment_attempts WHERE id=${a.id}),'{}'::jsonb)`))).rejects.toThrow();
});
it('生产模式独立拒绝模拟注入、回调和运行中切换',async()=>{
 const previous=process.env.NODE_ENV;process.env.NODE_ENV='production';
 try {expect(()=>new Payments({db:c.db,onboarding:o,encryptionKey:key,simulationEnabled:true})).toThrow();expect(()=>new SimulatedPaymentAdapter({db:c.db,onboarding:o,encryptionKey:key,simulationEnabled:true},async()=>{})).toThrow();await expect(p.callback(Buffer.from('{}'),'')).rejects.toMatchObject({code:'SIMULATION_DISABLED'});} finally {process.env.NODE_ENV=previous;}
 const disabled=new Payments({db:c.db,onboarding:o,encryptionKey:key});await expect(disabled.callback(Buffer.from('{}'),'')).rejects.toMatchObject({code:'SIMULATION_DISABLED'});
});
it('商家不能通过扩展字段声明成功，价格与时间绑定不可替换',async()=>{
 const s=await setup();await expect(p.create(s.owner,s.store.id,s.order.id,{...s.input,paid:true} as never)).rejects.toThrow();
 await expect(p.create(s.owner,s.store.id,s.order.id,{...s.input,amountFen:'1'})).rejects.toMatchObject({code:'ORDER_PRICE_CHANGED'});
 await expect(p.create(s.owner,s.store.id,s.order.id,{...s.input,serviceOccurredAt:new Date(Date.now()+60000).toISOString()})).rejects.toMatchObject({code:'INVALID_SERVICE_TIME'});
});
it('审计写入失败时原支付事实应用整体回滚，查单可恢复一次',async()=>{
 const s=await setup(),a=await s.create(),db=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});
 try{
  await db.query(`CREATE FUNCTION t15_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.store_id='${s.store.id}'::uuid AND NEW.action='payment.observed' THEN RAISE EXCEPTION 'test audit unavailable'; END IF; RETURN NEW; END $$; CREATE TRIGGER t15_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t15_fail_audit()`);
  await expect(p.simulate(admin,s.store.id,a.id,{requestId:randomUUID(),action:'success'})).rejects.toThrow();
  expect(await p.get(s.owner,s.store.id,a.id)).toMatchObject({state:'pending',receiptId:null,applied:false});
 }finally{await db.query('DROP TRIGGER IF EXISTS t15_fail_audit ON audit_logs; DROP FUNCTION IF EXISTS t15_fail_audit()');await db.end();}
 expect(await p.command(s.owner,s.store.id,a.id,'query',randomUUID())).toMatchObject({state:'succeeded',applied:true});
});
it('同渠道流水不能跨支付复用，重复事件编号不能替换已验签内容',async()=>{
 const s=await setup('success'),t=await setup(),a=await s.create(),b=await t.create(),adapter=new SimulatedPaymentAdapter({db:c.db,onboarding:o,encryptionKey:key,simulationEnabled:true},async()=>{});
 const event:PaymentObservation={eventId:'binding-test',attemptId:b.id,channel:b.channel,merchantReference:b.merchantReference,amountFen:b.amountFen,currency:'CNY',state:'succeeded',providerTransactionId:a.providerTransactionId};
 let signed=adapter.sign(event);await p.callback(signed.raw,signed.signature);expect(await p.get(t.owner,t.store.id,b.id)).toMatchObject({state:'review',receiptId:null});
 signed=adapter.sign({...event,amountFen:'1'});await expect(p.callback(signed.raw,signed.signature)).rejects.toThrow();
});
it('现金结算与创建支付竞争时，只允许一条结算路径生效',async()=>{
 const s=await setup('success'),results=await Promise.allSettled([s.create(),cash.settleCash(s.owner,s.store.id,s.order.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5800',cashReceived:true,serviceOccurredAt:s.input.serviceOccurredAt})]);
 expect(results.filter(v=>v.status==='fulfilled')).toHaveLength(1);const order=await orders.getOrder(s.owner,s.store.id,s.order.id);expect(order.status).toBe('completed');expect(!!order.cashReceiptId!==!!order.paymentReceiptId).toBe(true);
});
it('真实业务接口注入适配器：先提交意图再发送，超时查询补漏不重新发起',async()=>{
 const s=await setup();let sent=0;
 const injected=new Payments({db:c.db,onboarding:o,encryptionKey:key,simulationEnabled:true,adapter:{mode:'simulation',
  create:async a=>{sent++;expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).paymentAttemptId).toBe(a.id);throw new Error('lost provider response');},
  query:async a=>({eventId:'injected-query',attemptId:a.id,channel:a.channel,merchantReference:a.merchantReference,amountFen:a.amountFen,currency:'CNY',state:'succeeded',providerTransactionId:'SIM-INJECTED-'+a.id}),
  close:async a=>({eventId:'injected-close',attemptId:a.id,channel:a.channel,merchantReference:a.merchantReference,amountFen:a.amountFen,currency:'CNY',state:'unknown',providerTransactionId:null}),
  verifyCallback:()=>{throw new Error('unused');},
 }});
 const a=await injected.create(s.owner,s.store.id,s.order.id,s.input);expect(a.state).toBe('unknown');expect((await injected.create(s.owner,s.store.id,s.order.id,s.input)).id).toBe(a.id);expect(sent).toBe(1);
 expect(await injected.command(s.owner,s.store.id,a.id,'query',randomUUID())).toMatchObject({state:'succeeded',applied:true});
});
it('持久意图恢复时复用原渠道幂等键，不重建交易或修改原绑定',async()=>{
 const s=await setup(),a=await s.create(),db=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});
 try{await db.query("UPDATE payment_attempts SET state='created' WHERE id=$1",[a.id]);}finally{await db.end();}
 const restarted=new Payments({db:c.db,onboarding:o,encryptionKey:key,simulationEnabled:true}),again=await restarted.create(s.owner,s.store.id,s.order.id,s.input);
 expect(again).toEqual(a);expect(await restarted.list(s.owner,s.store.id)).toHaveLength(1);
});
