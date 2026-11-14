import {afterAll,beforeAll,expect,it} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {connectDatabase,withPrincipal} from '@salon/db';
import {sql} from 'drizzle-orm';
import {Onboarding,Payments,ServiceOrders,CashSettlement,AlipayPay} from '@salon/business';
import {provisionAdmin} from '../packages/business/src/provision-admin';
import {AlipayProtocolFixture} from './alipay-pay-fixture';
import {alipayAmountFen,signedAlipayNode} from '../packages/business/src/alipay-pay';
let c:ReturnType<typeof connectDatabase>,onboarding:Onboarding,orders:ServiceOrders,admin:string;
const key=randomBytes(32).toString('hex'),no=(id:string)=>id.replaceAll('-','');
beforeAll(async()=>{c=connectDatabase(process.env.TEST_DATABASE_URL!);onboarding=new Onboarding({db:c.db,encryptionKey:key,wechat:{exchange:async code=>({provider:'development',appId:'t17-merchant',subjectId:code})}});orders=new ServiceOrders({db:c.db,onboarding});await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t17@test.local','t17-password-only');admin=(await onboarding.loginAdmin('t17@test.local','t17-password-only')).token;});
afterAll(async()=>{await c?.pool.end();});
async function setup(behavior:AlipayProtocolFixture['createBehavior']='pending'){
 const store=await onboarding.createStore(admin,{requestId:randomUUID(),name:'支付宝协议测试店',address:'西安市协议路17号',contactName:'店主',contactPhone:'13800000001'}),owner=(await onboarding.loginMerchant(randomUUID())).token;
 await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
 const service=await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'支付宝精剪',priceFen:'5801',active:true}),staff=await orders.saveServiceStaff(owner,store.id,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'小林',active:true});
 const order=await orders.createWalkIn(owner,store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]}),fixture=new AlipayProtocolFixture(),gateway=fixture.gateway(store.id),payments=new Payments({db:c.db,onboarding,encryptionKey:key,simulationEnabled:true,alipay:gateway});
 fixture.createBehavior=behavior;fixture.onSuccess=raw=>payments.alipayCallback(raw);
 const config={requestId:randomUUID(),channel:'alipay' as const,purpose:'service' as const,expectedVersion:0,status:'alipay' as const,merchantReference:'ALI-pilot',reason:'协议测试专用：虚构收款账号与服务商应用授权',scenario:'pending' as const,delayMs:0,alipayVerified:true as const};await payments.configure(admin,store.id,config);
 const input={requestId:randomUUID(),channel:'alipay' as const,purpose:'service' as const,expectedPricingVersion:1,amountFen:'5801',serviceOccurredAt:new Date(Date.now()-1000).toISOString()},attempt=await payments.create(owner,store.id,order.id,input);
 return {store,owner,order,fixture,gateway,payments,config,input,attempt,query:(op:'query'|'close'='query')=>payments.command(owner,store.id,attempt.id,op,randomUUID())};
}
type S=Awaited<ReturnType<typeof setup>>;
const notice=(s:S,override:Record<string,string>={},id?:string)=>s.payments.alipayCallback(s.fixture.notification(no(s.attempt.id),override,id));
async function cash(s:S){return new CashSettlement({db:c.db,onboarding}).settleCash(s.owner,s.store.id,s.order.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5801',cashReceived:true,serviceOccurredAt:s.input.serviceOccurredAt});}
async function report(s:S){return new CashSettlement({db:c.db,onboarding}).getDailySummary(s.owner,s.store.id,new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'}));}
it('服务商RSA2预创建本单二维码，异步通知重复或乱序不重复记账，也不绑定会员',async()=>{
 const s=await setup();expect(s.attempt).toMatchObject({mode:'alipay',state:'pending',qrCode:'https://qr.alipay.com/test'+no(s.attempt.id)});expect(s.attempt.paymentCode).toBeUndefined();expect(s.fixture.requests[0].biz).toMatchObject({total_amount:'58.01',seller_id:s.fixture.sellerId,timeout_express:'15m'});
 expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).status).toBe('draft');s.fixture.succeed(no(s.attempt.id));await Promise.all([notice(s),notice(s)]);await notice(s,{trade_status:'WAIT_BUYER_PAY',gmt_payment:''},'older-pending');
 expect(await s.query()).toMatchObject({state:'succeeded',applied:true,receivedAmountFen:'5801'});expect(await orders.getOrder(s.owner,s.store.id,s.order.id)).toMatchObject({memberId:null,paymentMode:'alipay',status:'completed'});
 const r=await report(s);expect(r.alipayPayments).toMatchObject({amountFen:'5801',count:1,unappliedAmountFen:'0'});expect(r.service.amountFen).toBe('5801');expect(r.cash.amountFen).toBe('0');expect(r.wechatPayments?.amountFen).toBe('0');expect(r.simulatedPayments?.amountFen).toBe('0');
});
it('回调早于预创建响应仍保持成功，响应超时查原单恢复',async()=>{
 const early=await setup('callback_first');expect(early.attempt).toMatchObject({state:'succeeded',qrCode:null});
 const s=await setup('paid_timeout');expect(s.attempt.state).toBe('unknown');expect(await s.query()).toMatchObject({state:'succeeded',applied:true});expect(s.fixture.orders.size).toBe(1);
});
it('预创建响应丢失，交易未创建不能释放；同请求重试恢复同一二维码',async()=>{
 const s=await setup('pending_timeout');expect(s.attempt.state).toBe('unknown');await expect(cash(s)).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});
 s.fixture.createBehavior='pending';const next=await s.payments.create(s.owner,s.store.id,s.order.id,s.input);expect(next).toMatchObject({id:s.attempt.id,state:'pending'});expect(next.qrCode).toContain(no(s.attempt.id));expect(s.fixture.orders.size).toBe(1);
 expect((await s.query()).state).toBe('unknown');await expect(cash(s)).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});
});
it('先查后关，仅关闭接口10000确认放行；迟到成功保留款项不覆盖现金单',async()=>{
 const s=await setup();s.fixture.wait(no(s.attempt.id));s.fixture.closeUnknown=true;expect((await s.query('close')).state).toBe('pending');s.fixture.unreachable=true;expect((await s.query('close')).state).toBe('unknown');s.fixture.unreachable=false;s.fixture.closeUnknown=false;expect((await s.query('close')).state).toBe('closed');
 const receipt=await cash(s);s.fixture.succeed(no(s.attempt.id));await notice(s);expect(await s.query()).toMatchObject({state:'review',receiptId:s.attempt.id,applied:false});expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).cashReceiptId).toBe(receipt.id);expect((await report(s)).alipayPayments).toMatchObject({amountFen:'5801',unappliedAmountFen:'5801'});
});
it('TRADE_CLOSED可能是支付后退款，查单或通知均不推断未收款',async()=>{
 const s=await setup();s.fixture.orders.get(no(s.attempt.id))!.trade_status='TRADE_CLOSED';expect((await s.query('close')).state).toBe('unknown');await notice(s);await expect(cash(s)).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});expect(s.fixture.requests.filter(r=>r.method==='alipay.trade.close')).toHaveLength(0);
});
it.each(['app_id','seller_id','out_trade_no','trans_currency'])('验签通过但%s不符仍拒绝且不完成订单',async field=>{
 const s=await setup();s.fixture.succeed(no(s.attempt.id));const override={[field]:field==='out_trade_no'?'a'.repeat(32):field==='trans_currency'?'USD':'9999999999999999'};
 if(field==='out_trade_no'){s.fixture.queryOverride=override;expect((await s.query()).state).toBe('review');}else await expect(notice(s,override)).rejects.toMatchObject({code:'ALIPAY_NOTIFICATION_REJECTED'});
 expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).status).toBe('draft');expect((await s.payments.get(s.owner,s.store.id,s.attempt.id)).receiptId).toBeNull();
});
it('金额以分精确保存，真实差额也保留资金事实并拒绝成功应答',async()=>{
 const s=await setup();s.fixture.succeed(no(s.attempt.id));await expect(notice(s,{total_amount:'57.99'})).rejects.toMatchObject({code:'ALIPAY_NOTIFICATION_REJECTED'});
 expect(await s.payments.get(s.owner,s.store.id,s.attempt.id)).toMatchObject({state:'review',receivedAmountFen:'5799',applied:false});expect((await report(s)).alipayPayments).toMatchObject({amountFen:'5799',unappliedAmountFen:'5799'});
});
it('能力停用后到款待核实，重新核验可应用原单；真实交易不能使用模拟控制',async()=>{
 const s=await setup();await s.payments.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:1,status:'disabled'});s.fixture.succeed(no(s.attempt.id));await notice(s);expect(await s.query()).toMatchObject({state:'review',receiptId:s.attempt.id});await s.payments.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:2});expect(await s.query()).toMatchObject({state:'succeeded'});
 await expect(s.payments.simulate(admin,s.store.id,s.attempt.id,{requestId:randomUUID(),action:'success'})).rejects.toMatchObject({code:'SIMULATOR_UNAVAILABLE'});
});
it('原始应答节点验签保留空白和数值精度；重复JSON键、篡改签名与表单多值拒绝',async()=>{
 const s=await setup();s.fixture.badSignature=true;expect((await s.query()).state).toBe('unknown');s.fixture.badSignature=false;s.fixture.succeed(no(s.attempt.id));const raw=s.fixture.notification(no(s.attempt.id));
 await expect(s.payments.alipayCallback(Buffer.from(raw.toString().replace('58.01','58.02')))).rejects.toMatchObject({code:'ALIPAY_SIGNATURE_INVALID'});await expect(s.payments.alipayCallback(Buffer.concat([raw,Buffer.from('&seller_id=other')]))).rejects.toMatchObject({code:'ALIPAY_NOTIFY_INVALID'});
 const node='{ "code": "10000", "total_amount": 58.01, "text":"a\\u0026b" }',envelope=s.fixture.envelope('alipay.trade.query',node);expect(signedAlipayNode(envelope,'alipay_trade_query_response').node).toBe(node);expect(()=>signedAlipayNode(envelope.replace('58.01','58.01,"code":"bad"'),'alipay_trade_query_response')).toThrow();
 await notice(s);expect((await s.query()).state).toBe('succeeded');
});
it('审计写入失败不应答成功且回滚资金和订单，原通知重试恢复；私有原语受密钥约束',async()=>{
 const s=await setup();s.fixture.succeed(no(s.attempt.id));const db=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{await db.query(`CREATE FUNCTION t17_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.store_id='${s.store.id}'::uuid AND NEW.action='payment.observed' THEN RAISE EXCEPTION 'audit unavailable'; END IF; RETURN NEW; END $$; CREATE TRIGGER t17_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t17_fail_audit()`);await expect(notice(s)).rejects.toThrow();expect((await s.payments.get(s.owner,s.store.id,s.attempt.id)).receiptId).toBeNull();}finally{await db.query('DROP TRIGGER IF EXISTS t17_fail_audit ON audit_logs; DROP FUNCTION IF EXISTS t17_fail_audit()');await db.end();}
 await notice(s);expect((await s.query()).state).toBe('succeeded');const actor=await onboarding.authenticate(s.owner,'merchant');await expect(withPrincipal(c.db,actor,tx=>tx.execute(sql`SELECT salon_alipay_context(${s.attempt.id},'forged')`))).rejects.toThrow();
});
it('授权轮换不重写原绑定，保留旧令牌才可查原笔，门店身份隔离',async()=>{
 const s=await setup(),opts=s.fixture.options(s.store.id);opts.profiles[0].appAuthToken='rotated-token';const gateway=new AlipayPay(opts),payments=new Payments({db:c.db,onboarding,encryptionKey:key,alipay:gateway});expect((await payments.command(s.owner,s.store.id,s.attempt.id,'query',randomUUID())).state).toBe('unknown');
 opts.profiles[0].previousAppAuthTokens=[s.fixture.token];s.fixture.succeed(no(s.attempt.id));const rotated=new Payments({db:c.db,onboarding,encryptionKey:key,alipay:new AlipayPay(opts)});expect((await rotated.command(s.owner,s.store.id,s.attempt.id,'query',randomUUID())).state).toBe('succeeded');
 const other=await setup();await expect(s.payments.get(other.owner,other.store.id,s.attempt.id)).rejects.toMatchObject({code:'PAYMENT_NOT_FOUND'});
});
it('元转分不使用浮点运算，禁止超精度、负数和科学计数金额',()=>{expect(alipayAmountFen('0.01')).toBe('1');expect(alipayAmountFen('100000000.00')).toBe('10000000000');for(const v of ['0.001','-1','1e2','NaN','01.00'])expect(()=>alipayAmountFen(v)).toThrow();});
it('查询验签使用真实原始节点，带空白、转义和小数数值的成功结果仍可核验',async()=>{
 const s=await setup();s.fixture.succeed(no(s.attempt.id));const opts=s.fixture.options(s.store.id);opts.request=async(input,init)=>{const response=await s.fixture.request(input,init),method=new URLSearchParams(String(init?.body)).get('method')!,key=method.replaceAll('.','_')+'_response',value=(await response.json())[key];const node=JSON.stringify({...value,description:'剪发 & 服务'},null,2).replace('"58.01"','58.01').replace('&','\\u0026');return new Response(s.fixture.envelope(method,node));};
 const payments=new Payments({db:c.db,onboarding,encryptionKey:key,alipay:new AlipayPay(opts)});expect(await payments.command(s.owner,s.store.id,s.attempt.id,'query',randomUUID())).toMatchObject({state:'succeeded',receivedAmountFen:'5801'});
});
it('15分钟过期后不再预创建二维码，也不因本地超时释放资金风险',async()=>{
 const s=await setup('pending_timeout'),db=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{await db.query("UPDATE payment_attempts SET created_at=created_at-interval '16 minutes',service_occurred_at=service_occurred_at-interval '16 minutes' WHERE id=$1",[s.attempt.id]);}finally{await db.end();}s.fixture.createBehavior='pending';const calls=s.fixture.requests.filter(r=>r.method==='alipay.trade.precreate').length;expect(await s.query()).toMatchObject({state:'unknown',qrCode:null});expect(s.fixture.requests.filter(r=>r.method==='alipay.trade.precreate')).toHaveLength(calls);await expect(cash(s)).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});
});
it('没有配置、未留核验依据、储值用途和越权配置均不能假开通支付宝',async()=>{
 const s=await setup(),missing=new Payments({db:c.db,onboarding,encryptionKey:key});await expect(missing.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:1})).rejects.toMatchObject({code:'ALIPAY_PAYMENT_NOT_CONFIGURED'});
 await expect(s.payments.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:1,alipayVerified:undefined} as never)).rejects.toThrow();await expect(s.payments.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),purpose:'stored_value'})).rejects.toThrow();await expect(s.payments.configure(s.owner,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:1})).rejects.toThrow();
});
