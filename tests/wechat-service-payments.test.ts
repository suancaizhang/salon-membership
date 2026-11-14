import {afterAll,beforeAll,expect,it} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {connectDatabase,withPrincipal} from '@salon/db';
import {sql} from 'drizzle-orm';
import {Onboarding,Payments,ServiceOrders,CashSettlement,StoreAccess} from '@salon/business';
import {provisionAdmin} from '../packages/business/src/provision-admin';
import {WechatProtocolFixture,wechatTestAppId} from './wechat-pay-fixture';
let c:ReturnType<typeof connectDatabase>,onboarding:Onboarding,orders:ServiceOrders,admin:string;
const key=randomBytes(32).toString('hex');
beforeAll(async()=>{c=connectDatabase(process.env.TEST_DATABASE_URL!);onboarding=new Onboarding({db:c.db,encryptionKey:key,wechat:{exchange:async code=>({provider:'development',appId:'t16-merchant',subjectId:code})},customerWechat:{exchange:async code=>({provider:'wechat',appId:wechatTestAppId,subjectId:code})}});orders=new ServiceOrders({db:c.db,onboarding});await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!,'t16@test.local','t16-password-only');admin=(await onboarding.loginAdmin('t16@test.local','t16-password-only')).token;});
afterAll(async()=>{await c?.pool.end();});
async function setup(){
 const store=await onboarding.createStore(admin,{requestId:randomUUID(),name:'微信协议测试店',address:'西安市微信测试路16号',contactName:'店主',contactPhone:'13800000001'}),owner=(await onboarding.loginMerchant(randomUUID())).token;
 await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
 const customer=(await onboarding.loginCustomer('openid-'+randomUUID())).token,service=await orders.publishService(owner,store.id,{requestId:randomUUID(),serviceId:randomUUID(),expectedVersion:0,name:'微信洗剪吹',priceFen:'5800',active:true}),staff=await orders.saveServiceStaff(owner,store.id,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'小林',active:true});
 const order=await orders.createWalkIn(owner,store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:service.id,serviceVersion:1,quantity:1}]}),fixture=new WechatProtocolFixture(),gateway=fixture.gateway(store.id),payments=new Payments({db:c.db,onboarding,encryptionKey:key,simulationEnabled:true,wechat:gateway});
 const config={requestId:randomUUID(),channel:'wechat' as const,purpose:'service' as const,expectedVersion:0,status:'wechat' as const,merchantReference:'WX-pilot',reason:'协议测试专用，核验模拟商户应用绑定',scenario:'pending' as const,delayMs:0,wechatVerified:true as const};await payments.configure(admin,store.id,config);
 const input={requestId:randomUUID(),channel:'wechat' as const,purpose:'service' as const,expectedPricingVersion:1,amountFen:'5800',serviceOccurredAt:new Date(Date.now()-1000).toISOString()},attempt=await payments.create(owner,store.id,order.id,input);
 const command={requestId:randomUUID(),paymentCode:attempt.paymentCode!,accepted:true as const};
 return {store,owner,customer,order,fixture,gateway,payments,config,input,attempt,command,start:()=>payments.customerStart(customer,command)};
}
const no=(id:string)=>id.replaceAll('-','');
async function notice(s:Awaited<ReturnType<typeof setup>>,override:Record<string,unknown>={},eventId?:string){const n=s.fixture.notification(no(s.attempt.id),override,eventId);await s.payments.wechatCallback(n.raw,n.headers);}
it('服务商JSAPI与签名调起、验签解密回调完成散客单，付款人不自动变会员',async()=>{
 const s=await setup();expect(s.attempt).toMatchObject({mode:'wechat',state:'pending'});expect(s.fixture.requests).toHaveLength(0);
 expect(await s.payments.customerLookup(s.customer,s.command.paymentCode)).toMatchObject({storeName:s.store.name,amountFen:'5800',canPay:true});
 const started=await s.start();expect(started.parameters).not.toBeNull();expect(s.fixture.verifyParameters(started.parameters!)).toBe(true);
 expect(s.fixture.requests[0].body).toMatchObject({sp_appid:wechatTestAppId,sp_mchid:'1900000100',sub_mchid:'1900000200',amount:{total:5800,currency:'CNY'}});
 expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).status).toBe('draft');s.fixture.succeed(no(s.attempt.id));await notice(s);await notice(s);const optionalAad=s.fixture.notification(no(s.attempt.id),{},'optional-associated-data',null);await s.payments.wechatCallback(optionalAad.raw,optionalAad.headers);await notice(s,{amount:{total:5800}},'default-fixed-currency');
 expect((await s.payments.get(s.owner,s.store.id,s.attempt.id))).toMatchObject({state:'succeeded',applied:true});expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).memberId).toBeNull();
 const report=await new CashSettlement({db:c.db,onboarding}).getDailySummary(s.owner,s.store.id,new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'}));expect(report.wechatPayments).toMatchObject({amountFen:'5800',count:1});expect(report.service.amountFen).toBe('5800');expect(report.cash.amountFen).toBe('0');expect(report.simulatedPayments?.amountFen).toBe('0');
 expect((await s.start()).parameters).toBeNull();
});
it('回调早于下单响应不回退成功，响应丢失后查原单恢复',async()=>{
 const s=await setup();s.fixture.createBehavior='callback_first';s.fixture.onSuccess=n=>s.payments.wechatCallback(n.raw,n.headers);expect(await s.start()).toMatchObject({payment:{state:'succeeded'},parameters:null});
 const t=await setup();t.fixture.createBehavior='paid_timeout';expect(await t.start()).toMatchObject({payment:{state:'unknown'},parameters:null});expect(await t.payments.customerQuery(t.customer,t.command.paymentCode)).toMatchObject({state:'succeeded'});
});
it('预支付响应丢失后重试同号，NOTPAY仍不能收现金',async()=>{
 const s=await setup();s.fixture.createBehavior='pending_timeout';expect((await s.start()).parameters).toBeNull();s.fixture.createBehavior='pending';expect((await s.start()).parameters).not.toBeNull();expect(s.fixture.orders.size).toBe(1);
 await expect(new CashSettlement({db:c.db,onboarding}).settleCash(s.owner,s.store.id,s.order.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5800',cashReceived:true,serviceOccurredAt:s.input.serviceOccurredAt})).rejects.toMatchObject({code:'PAYMENT_UNRESOLVED'});
});
it('签名、原始字节、固定序列号与五分钟时效均核验，客户端不能声明支付成功',async()=>{
 const s=await setup();await s.start();s.fixture.succeed(no(s.attempt.id));const n=s.fixture.notification(no(s.attempt.id));
 await expect(s.payments.wechatCallback(Buffer.concat([n.raw,Buffer.from(' ')]),n.headers)).rejects.toMatchObject({code:'WECHAT_SIGNATURE_INVALID'});
 await expect(s.payments.wechatCallback(n.raw,s.fixture.signed(n.raw,String(Math.floor(Date.now()/1000)-301)))).rejects.toMatchObject({code:'WECHAT_SIGNATURE_INVALID'});
 await expect(s.payments.wechatCallback(n.raw,s.fixture.signed(n.raw,undefined,'UNKNOWN_KEY'))).rejects.toMatchObject({code:'WECHAT_SIGNATURE_INVALID'});
 await expect(s.payments.customerStart(s.customer,{...s.command,paid:true} as never)).rejects.toThrow();
 const tampered=JSON.parse(n.raw.toString());tampered.resource.ciphertext='A'.repeat(50);const raw=Buffer.from(JSON.stringify(tampered));await expect(s.payments.wechatCallback(raw,s.fixture.signed(raw))).rejects.toMatchObject({code:'WECHAT_NOTIFICATION_INVALID'});
 expect((await s.payments.get(s.owner,s.store.id,s.attempt.id)).receiptId).toBeNull();
});
it.each(['sp_appid','sp_mchid','sub_mchid','payer','amount'] as const)('验签后的错误绑定%s不能完成原单',async field=>{
 const s=await setup();await s.start();s.fixture.succeed(no(s.attempt.id));const value=field==='payer'?{sp_openid:'other-payer'}:field==='amount'?{total:5800,currency:'USD'}:'other-binding';await notice(s,{[field]:value});
 expect(await s.payments.get(s.owner,s.store.id,s.attempt.id)).toMatchObject({state:'review',receiptId:null,applied:false});
});
it('已收实际金额不符仍保存资金事实待核实，不记服务完成或伪造原金额',async()=>{
 const s=await setup();await s.start();s.fixture.succeed(no(s.attempt.id));await notice(s,{amount:{total:5700,currency:'CNY'}});
 expect(await s.payments.get(s.owner,s.store.id,s.attempt.id)).toMatchObject({state:'review',receiptId:s.attempt.id,receivedAmountFen:'5700',applied:false});expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).status).toBe('draft');
 const report=await new CashSettlement({db:c.db,onboarding}).getDailySummary(s.owner,s.store.id,new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'}));expect(report.wechatPayments).toMatchObject({amountFen:'5700',unappliedAmountFen:'5700'});expect(report.service.amountFen).toBe('0');
});
it('先查后关，确认CLOSED才释放，查询或关闭不可达仍阻止收现金',async()=>{
 const s=await setup();await s.start();s.fixture.closeUnknown=true;s.fixture.queryOverride={amount:undefined};expect((await s.payments.command(s.owner,s.store.id,s.attempt.id,'close',randomUUID())).state).toBe('pending');s.fixture.unreachable=true;expect((await s.payments.command(s.owner,s.store.id,s.attempt.id,'close',randomUUID())).state).toBe('unknown');s.fixture.unreachable=false;s.fixture.closeUnknown=false;expect((await s.payments.command(s.owner,s.store.id,s.attempt.id,'close',randomUUID())).state).toBe('closed');
 const paid=await new CashSettlement({db:c.db,onboarding}).settleCash(s.owner,s.store.id,s.order.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'5800',cashReceived:true,serviceOccurredAt:s.input.serviceOccurredAt});s.fixture.succeed(no(s.attempt.id));await notice(s);expect(await s.payments.get(s.owner,s.store.id,s.attempt.id)).toMatchObject({state:'review',applied:false,receiptId:s.attempt.id});expect((await orders.getOrder(s.owner,s.store.id,s.order.id)).cashReceiptId).toBe(paid.id);
});
it('另一付款人、开发身份、过期入口及模拟控制不能伪造真实微信交易',async()=>{
 const s=await setup();await s.start();const other=(await onboarding.loginCustomer(randomUUID())).token;await expect(s.payments.customerLookup(other,s.command.paymentCode)).rejects.toMatchObject({code:'PAYMENT_PAYER_CHANGED'});
 await expect(s.payments.customerLookup(s.customer,s.command.paymentCode.slice(0,-1)+'!')).rejects.toThrow();await expect(s.payments.simulate(admin,s.store.id,s.attempt.id,{requestId:randomUUID(),action:'success'})).rejects.toMatchObject({code:'SIMULATOR_UNAVAILABLE'});
 const t=await setup(),dev=new Onboarding({db:c.db,encryptionKey:key,wechat:{exchange:async code=>({provider:'development',appId:'merchant',subjectId:code})},customerWechat:{exchange:async code=>({provider:'development',appId:wechatTestAppId,subjectId:code})}}),d=(await dev.loginCustomer(randomUUID())).token;await expect(t.payments.customerStart(d,t.command)).rejects.toMatchObject({code:'WECHAT_IDENTITY_REQUIRED'});
 const db=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{await db.query("UPDATE payment_attempts SET created_at=created_at-interval '16 minutes',service_occurred_at=service_occurred_at-interval '16 minutes' WHERE id=$1",[t.attempt.id]);}finally{await db.end();}await expect(t.start()).rejects.toMatchObject({code:'PAYMENT_ENTRY_EXPIRED'});
});
it('并发付款只绑定一个顾客，能力停用保留款，重新核验后可查原笔应用',async()=>{
 const s=await setup(),other=(await onboarding.loginCustomer(randomUUID())).token,results=await Promise.allSettled([s.start(),s.payments.customerStart(other,s.command)]);expect(results.filter(v=>v.status==='fulfilled')).toHaveLength(1);
 await s.payments.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:1,status:'disabled'});s.fixture.succeed(no(s.attempt.id));await notice(s);expect(await s.payments.get(s.owner,s.store.id,s.attempt.id)).toMatchObject({state:'review',receiptId:s.attempt.id,applied:false});
 await s.payments.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),expectedVersion:2});expect(await s.payments.command(s.owner,s.store.id,s.attempt.id,'query',randomUUID())).toMatchObject({state:'succeeded',applied:true});
});
it('审计故障回滚应用与资金记录，原签名通知重试恢复；私有金融原语不能绕过权限',async()=>{
 const s=await setup();await s.start();s.fixture.succeed(no(s.attempt.id));const db=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});
 try{await db.query(`CREATE FUNCTION t16_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.store_id='${s.store.id}'::uuid AND NEW.action='payment.observed' THEN RAISE EXCEPTION 'audit unavailable'; END IF; RETURN NEW; END $$; CREATE TRIGGER t16_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION t16_fail_audit()`);await expect(notice(s)).rejects.toThrow();expect((await s.payments.get(s.owner,s.store.id,s.attempt.id)).receiptId).toBeNull();}finally{await db.query('DROP TRIGGER IF EXISTS t16_fail_audit ON audit_logs; DROP FUNCTION IF EXISTS t16_fail_audit()');await db.end();}
 await notice(s);expect((await s.payments.get(s.owner,s.store.id,s.attempt.id)).state).toBe('succeeded');const actor=await onboarding.authenticate(s.customer,'customer');await expect(withPrincipal(c.db,actor,tx=>tx.execute(sql`SELECT salon_bind_wechat_payer(${s.attempt.id},'forged')`))).rejects.toThrow();
});
it('撤销发起人授权后禁止新的顾客支付',async()=>{
 const s=await setup(),cashier=(await onboarding.loginMerchant(randomUUID())).token,access=new StoreAccess({db:c.db,onboarding});await access.acceptCashier(cashier,(await access.inviteCashier(s.owner,s.store.id)).code);
 // A separate store owner revocation is represented through the same staff row guard.
 const db=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{await db.query("UPDATE store_staff SET status='disabled' WHERE store_id=$1 AND user_id=(SELECT user_id FROM sessions WHERE token_hash=$2)",[s.store.id,(await import('../packages/business/src/crypto')).digest(s.owner)]);}finally{await db.end();}
 await expect(s.start()).rejects.toMatchObject({code:'PAYMENT_BINDING_CHANGED'});
 const t=await setup(),actor=await onboarding.authenticate(t.owner,'merchant'),accounts=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{await accounts.query("UPDATE users SET status='disabled' WHERE id=$1",[actor.userId]);}finally{await accounts.end();}await expect(t.start()).rejects.toMatchObject({code:'PAYMENT_BINDING_CHANGED'});
});
it('未发起的关闭与顾客付款竞争，不会先放行现金再发渠道新单',async()=>{
 const s=await setup();await Promise.allSettled([s.payments.command(s.owner,s.store.id,s.attempt.id,'close',randomUUID()),s.start()]);const a=await s.payments.get(s.owner,s.store.id,s.attempt.id);if(a.state==='closed')expect(s.fixture.orders.size).toBe(0);else expect(['pending','unknown']).toContain(a.state);
});
it('查单签名失败保留未知，已完成后的旧NOTPAY不能回退成功',async()=>{
 const s=await setup();await s.start();s.fixture.badSignature=true;expect((await s.payments.customerQuery(s.customer,s.command.paymentCode)).state).toBe('unknown');s.fixture.badSignature=false;s.fixture.succeed(no(s.attempt.id));await notice(s);s.fixture.queryOverride={trade_state:'NOTPAY'};expect((await s.payments.customerQuery(s.customer,s.command.paymentCode)).state).toBe('succeeded');
 const payload=JSON.stringify(await s.payments.get(s.owner,s.store.id,s.attempt.id));expect(payload).not.toContain(s.fixture.apiV3Key);expect(payload).not.toContain('PRIVATE KEY');expect(payload).not.toContain('openid-');
});
it('已授权发送后发起人撤权不会抹去可信成功，原请求审计与收款保留',async()=>{
 const s=await setup();await s.start();const db=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{const actor=await onboarding.authenticate(s.owner,'merchant');await db.query("UPDATE store_staff SET status='disabled' WHERE store_id=$1 AND user_id=$2",[s.store.id,actor.userId]);s.fixture.succeed(no(s.attempt.id));await notice(s);const found=await db.query('SELECT status,payment_receipt_id FROM orders WHERE id=$1',[s.order.id]);expect(found.rows[0]).toMatchObject({status:'completed',payment_receipt_id:s.attempt.id});}finally{await db.end();}
});
