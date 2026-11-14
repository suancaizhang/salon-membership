import {AlipayPay,type AlipayContext} from './alipay-pay';
import type {AlipayBinding,AlipayObservation} from '@salon/contracts';
import { WechatPay, type WechatPaymentContext } from './wechat-pay';
import { customerPaymentInput,startCustomerPaymentInput,type CustomerServicePayment,type CustomerPaymentStart,type WechatBinding,type WechatObservation } from '@salon/contracts';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { withPrincipal, type Database, type Transaction } from '@salon/db';
import { configurePaymentInput, createPaymentInput, simulationEventInput, type ConfigurePaymentInput, type CreatePaymentInput, type PaymentAttempt, type PaymentCapability, type PaymentObservation, type SimulationEventInput } from '@salon/contracts';
import { BusinessError, type Onboarding } from './index';
import { digest } from './crypto';
import { inMerchantStore } from './merchant-store';

export function assertSimulationEnabled(enabled:boolean) {
 if(!enabled || process.env.NODE_ENV==='production') throw new BusinessError('SIMULATION_DISABLED','模拟支付仅可在明确启用的非生产环境使用',503);
}
export interface PaymentAdapter {
 readonly mode:'simulation';
 create(attempt:PaymentAttempt):Promise<PaymentObservation>;
 query(attempt:PaymentAttempt):Promise<PaymentObservation>;
 close(attempt:PaymentAttempt):Promise<PaymentObservation>;
 verifyCallback(raw:Buffer,signature:string):PaymentObservation;
}
interface Options {db:Database;onboarding:Onboarding;encryptionKey:string;simulationEnabled?:boolean;now?:()=>Date;adapter?:PaymentAdapter;wechat?:WechatPay;alipay?:AlipayPay}
interface Row extends Record<string,unknown> {mode:'simulation'|'wechat'|'alipay';alipay_binding:AlipayBinding|null;qr_code:string|null;wechat_binding:WechatBinding|null;payer_user_id:string|null;payer_openid:string|null;prepay_id:string|null;id:string;store_id:string;order_id:string;channel:'wechat'|'alipay';amount_fen:string;pricing_version:number;merchant_reference:string;capability_version:number;state:PaymentAttempt['state'];review_reason:string|null;receipt_id:string|null;received_amount_fen:string|null;paid_at:string|null;provider_transaction_id:string|null;applied:boolean;created_at:string;service_occurred_at:string;request_hash:string;scenario:string}
const summary=(r:Row):PaymentAttempt=>({id:r.id,storeId:r.store_id,orderId:r.order_id,channel:r.channel,purpose:'service',mode:r.mode,amountFen:r.amount_fen,pricingVersion:r.pricing_version,merchantReference:r.merchant_reference,capabilityVersion:r.capability_version,state:r.state,reviewReason:r.review_reason,receiptId:r.receipt_id,providerTransactionId:r.provider_transaction_id,applied:r.applied,createdAt:new Date(r.created_at).toISOString(),serviceOccurredAt:new Date(r.service_occurred_at).toISOString()});
const selection=sql`SELECT a.*,r.id AS receipt_id,r.provider_transaction_id,r.amount_fen AS received_amount_fen,r.paid_at,(a.state='succeeded') AS applied FROM payment_attempts a LEFT JOIN payment_receipts r ON r.id=a.id`;

export class SimulatedPaymentAdapter implements PaymentAdapter {
 readonly mode='simulation' as const;
 constructor(private readonly options:Options,private readonly early:(event:PaymentObservation)=>Promise<void>) {assertSimulationEnabled(!!options.simulationEnabled);}
 private secret(id:string) {return createHmac('sha256',this.options.encryptionKey).update('payment-observer:'+id).digest('hex');}
 async provider(attempt:PaymentAttempt,op:string):Promise<PaymentObservation> {
  assertSimulationEnabled(!!this.options.simulationEnabled);
  const result=await this.options.db.execute<{event:PaymentObservation}>(sql`SELECT salon_sim_provider(${attempt.id},${this.secret(attempt.id)},${op}) AS event`);
  return result.rows[0].event;
 }
 async create(a:PaymentAttempt) {
  const event=await this.provider(a,'create');
  // Scenario is read through the secret-protected provider result; no browser can
  // select a successful state in the merchant create command.
  const scenario=(event as PaymentObservation & {scenario?:string}).scenario;
  if(scenario==='timeout_after_success') throw new Error('SIMULATED_TRANSPORT_TIMEOUT');
  if(scenario==='callback_before_response') {await this.early(event);return {...event,eventId:'create:stale-pending',state:'pending' as const,providerTransactionId:null};}
  return event;
 }
 query(a:PaymentAttempt) {return this.provider(a,'query');}
 close(a:PaymentAttempt) {return this.provider(a,'close');}
 sign(event:PaymentObservation) {const raw=Buffer.from(JSON.stringify(event));return {raw,signature:createHmac('sha256',this.options.encryptionKey).update('simulated-callback:').update(raw).digest('hex')};}
 verifyCallback(raw:Buffer,signature:string):PaymentObservation {
  assertSimulationEnabled(!!this.options.simulationEnabled);
  const expected=createHmac('sha256',this.options.encryptionKey).update('simulated-callback:').update(raw).digest();
  if(!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(expected,Buffer.from(signature,'hex'))) throw new BusinessError('INVALID_PAYMENT_SIGNATURE','渠道通知验签失败',401);
  let event:PaymentObservation;
  try {event=JSON.parse(raw.toString('utf8'));} catch {throw new BusinessError('INVALID_PAYMENT_EVENT','渠道通知格式错误',400);}
  if(!event || !/^[0-9a-f-]{36}$/.test(event.attemptId)||typeof event.eventId!=='string'||event.eventId.length>150) throw new BusinessError('INVALID_PAYMENT_EVENT','渠道通知格式错误',400);
  return event;
 }
}

export class Payments {
 private adapter?:PaymentAdapter;
 constructor(private readonly options:Options) {
  if(options.simulationEnabled || options.adapter) {assertSimulationEnabled(!!options.simulationEnabled);this.adapter=options.adapter||new SimulatedPaymentAdapter(options,async e=>{await this.observe(e);});}
 }
 private enabled() {assertSimulationEnabled(!!this.options.simulationEnabled);if(!this.adapter) throw new BusinessError('SIMULATION_DISABLED','模拟支付未启用',503);return this.adapter;}
 private live() {if(!this.options.wechat)throw new BusinessError('WECHAT_PAYMENT_NOT_CONFIGURED','微信服务消费支付尚未配置，不能发起真实收款',503);return this.options.wechat;}
 private ali(){if(!this.options.alipay)throw new BusinessError('ALIPAY_PAYMENT_NOT_CONFIGURED','支付宝服务消费支付尚未配置',503);return this.options.alipay;}
 private async alipayContext(id:string){
  const value=(await this.options.db.execute<{value:{row:Row;storeName:string;expiresAt:string;canPrepare:boolean}}>(sql`SELECT salon_alipay_context(${id},${this.secret(id)}) AS value`)).rows[0].value;
  return {...value,gateway:{attempt:this.present(value.row),binding:value.row.alipay_binding!,expiresAt:new Date(value.expiresAt).toISOString(),canPrepare:value.canPrepare,qrCode:value.row.qr_code,subject:value.storeName+'-服务消费'} satisfies AlipayContext};
 }
 private async performAlipay(a:PaymentAttempt,op:'query'|'close',requestId='prepare'){
  const ctx=(await this.alipayContext(a.id)).gateway;let event:AlipayObservation;
  try{event=a.state==='created'&&op==='query'?await this.ali().create(ctx):await this.ali()[op](ctx);if(op==='query'&&event.notCreated&&!ctx.qrCode&&ctx.canPrepare)event=await this.ali().create(ctx);}catch{event=this.ali().pending(ctx,'alipay:transport-'+op,'unknown');}
  await this.observe({...event,eventId:'alipay:'+op+':'+requestId+':'+digest(JSON.stringify(event))});
 }
 async alipayCallback(raw:Buffer){
  const event=this.ali().verifyCallback(raw),ctx=await this.alipayContext(event.attemptId);
  const ok=await this.observe({...event,merchantReference:ctx.row.merchant_reference,alipay:{...event.alipay,authorizationHash:ctx.row.alipay_binding!.authorizationHash}});
  if(!ok)throw new BusinessError('ALIPAY_NOTIFICATION_REJECTED','支付宝通知与原支付绑定不符，已保留待核实',400);
 }
 private code(id:string){return 'salon-pay:'+id+':'+createHmac('sha256',this.options.encryptionKey).update('wechat-customer-entry:'+id).digest('base64url');}
 private present(row:Row):PaymentAttempt {return {...summary(row),...(row.mode!=='simulation'?{...(row.mode==='wechat'?{paymentCode:this.code(row.id)}:{qrCode:row.state==='pending'&&Date.now()<new Date(row.created_at).getTime()+900000?row.qr_code:null,qrExpiresAt:new Date(new Date(row.created_at).getTime()+900000).toISOString()}),receivedAmountFen:row.received_amount_fen??null,paidAt:row.paid_at?new Date(row.paid_at).toISOString():null}:{})};}
 private async context(id:string) {
  const value=(await this.options.db.execute<{value:{row:Row;storeName:string;serviceStaffName:string;items:{name:string;quantity:number}[];expiresAt:string}}>(sql`SELECT salon_wechat_context(${id},${this.secret(id)}) AS value`)).rows[0].value;
  const row=value.row,attempt=this.present(row);
  return {...value,gateway:{attempt,binding:row.wechat_binding!,payerOpenid:row.payer_openid,prepayId:row.prepay_id,expiresAt:new Date(value.expiresAt).toISOString(),description:value.storeName+'-服务消费'} satisfies WechatPaymentContext};
 }
 private async customerAccess(token:string,paymentCode:string) {
  this.live();customerPaymentInput.parse({paymentCode});
  const actor=await this.options.onboarding.authenticate(token,'customer'),id=paymentCode.split(':')[1],expected=Buffer.from(this.code(id));
  if(expected.length!==Buffer.byteLength(paymentCode)||!timingSafeEqual(expected,Buffer.from(paymentCode)))throw new BusinessError('PAYMENT_NOT_FOUND','本次服务支付入口无效',404);
  const ctx=await this.context(id);
  if(ctx.row.payer_user_id&&ctx.row.payer_user_id!==actor.userId)throw new BusinessError('PAYMENT_PAYER_CHANGED','本次服务已由另一顾客发起，请店员核实原单',403);
  return {actor,ctx,id};
 }
 private customerView(ctx:Awaited<ReturnType<Payments['context']>>):CustomerServicePayment {
  return {receivedAmountFen:ctx.row.received_amount_fen??null,id:ctx.row.id,orderId:ctx.row.order_id,storeName:ctx.storeName,amountFen:ctx.row.amount_fen,state:ctx.row.state,reviewReason:ctx.row.review_reason,providerTransactionId:ctx.row.provider_transaction_id,items:ctx.items,serviceStaffName:ctx.serviceStaffName,expiresAt:ctx.gateway.expiresAt,canPay:!ctx.row.receipt_id&&['created','pending','unknown'].includes(ctx.row.state)&&new Date(ctx.gateway.expiresAt).getTime()>(this.options.now?.()||new Date()).getTime()};
 }
 async customerLookup(token:string,paymentCode:string) {return this.customerView((await this.customerAccess(token,paymentCode)).ctx);}
 async customerQuery(token:string,paymentCode:string) {
  const {ctx,id}=await this.customerAccess(token,paymentCode);let event:WechatObservation;
  try{event=await this.live().query(ctx.gateway);}catch{event=this.live().pending(ctx.gateway,'wechat:customer-query-unknown','unknown');}
  await this.observe(event);return this.customerView(await this.context(id));
 }
 async customerStart(token:string,raw:{paymentCode:string;requestId:string;accepted:true}):Promise<CustomerPaymentStart> {
  const input=startCustomerPaymentInput.parse(raw),{actor,ctx:before,id}=await this.customerAccess(token,input.paymentCode);
  const result=(await withPrincipal(this.options.db,actor,tx=>tx.execute<{result:string}>(sql`SELECT salon_bind_wechat_payer(${id},${this.secret(id)}) AS result`))).rows[0].result;
  const errors:Record<string,[string,string]>={identity:['WECHAT_IDENTITY_REQUIRED','请使用与支付应用一致的真实顾客微信身份登录'],payer:['PAYMENT_PAYER_CHANGED','本次服务已由另一顾客发起'],expired:['PAYMENT_ENTRY_EXPIRED','本次支付入口已过期，请店员查单或关闭原笔'],state:['PAYMENT_NOT_PAYABLE','原支付已关闭或存在异常，请店员核实'],changed:['PAYMENT_BINDING_CHANGED','门店能力、人员授权或原单已变化，请店员核实']};
  if(result!=='ok'){const e=errors[result]||errors.state;throw new BusinessError(e[0],e[1],409);}
  let ctx=await this.context(id);
  if(ctx.row.receipt_id||['succeeded','closed','failed','review'].includes(ctx.row.state))return {payment:this.customerView(ctx),parameters:null};
  try {
   if(before.row.payer_user_id){
    const queried=await this.live().query(ctx.gateway);await this.observe(queried);ctx=await this.context(id);
    if(ctx.row.receipt_id||['succeeded','closed','failed','review'].includes(ctx.row.state)||(queried.state!=='pending'&&!queried.notCreated))return {payment:this.customerView(ctx),parameters:null};
   }
   if(!ctx.row.prepay_id){await this.observe(await this.live().create(ctx.gateway));ctx=await this.context(id);}
  }catch{await this.observe(this.live().pending(ctx.gateway,'wechat:prepay-unknown','unknown'));ctx=await this.context(id);}
  return {payment:this.customerView(ctx),parameters:ctx.row.prepay_id&&ctx.row.state==='pending'?this.live().parameters(ctx.row.prepay_id):null};
 }
 async wechatCallback(raw:Buffer,headers:Headers) {
  const event=this.live().verifyCallback(raw,headers),ctx=await this.context(event.attemptId);
  await this.observe({...event,merchantReference:ctx.row.merchant_reference});
 }
 private intentSecret(storeId:string) {return createHmac('sha256',this.options.encryptionKey).update('payment-intent:'+storeId).digest('hex');}
 private secret(id:string) {return createHmac('sha256',this.options.encryptionKey).update('payment-observer:'+id).digest('hex');}
 private async platform<T>(token:string,fn:(tx:Transaction,actorId:string)=>Promise<T>) {
  const actor=await this.options.onboarding.authenticate(token,'platform');
  if(actor.platformRole!=='admin') throw new BusinessError('PLATFORM_ADMIN_REQUIRED','仅平台管理员可以配置或模拟渠道',403);
  return withPrincipal(this.options.db,actor,tx=>fn(tx,actor.userId));
 }
 async capabilities(token:string,storeId:string,platform=false,ownerOnly=false):Promise<PaymentCapability[]> {
  const read=async(tx:Transaction)=>{
   const rows=await tx.execute<{channel:PaymentCapability['channel'];purpose:PaymentCapability['purpose'];version:number;status:PaymentCapability['status'];merchant_reference:string;reason:string;scenario:PaymentCapability['scenario'];delay_ms:number}>(sql`SELECT DISTINCT ON(channel,purpose) * FROM payment_capabilities WHERE store_id=${storeId} ORDER BY channel,purpose,version DESC`);
   return rows.rows.map(r=>({channel:r.channel,purpose:r.purpose,version:r.version,status:r.status,merchantReference:r.merchant_reference,reason:r.reason,scenario:r.scenario,delayMs:r.delay_ms}));
  };
  return platform?this.platform(token,read):inMerchantStore({...this.options,concealStore:ownerOnly},token,storeId,ownerOnly,read);
 }
 async configure(token:string,storeId:string,raw:ConfigurePaymentInput) {
  const input=configurePaymentInput.parse(raw),hash=digest(JSON.stringify(input));
  const binding=input.status==='wechat'?this.live().binding(input.merchantReference,storeId):null,aliBinding=input.status==='alipay'?this.ali().binding(input.merchantReference,storeId):null;if(input.status==='simulation')this.enabled();
  return this.platform(token,async(tx,actor)=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${storeId},2))`);
   if(!(await tx.execute(sql`SELECT id FROM stores WHERE id=${storeId}`)).rows.length) throw new BusinessError('STORE_NOT_FOUND','门店不存在',404);
   const previous=(await tx.execute<{request_hash:string;version:number}>(sql`SELECT request_hash,version FROM payment_capabilities WHERE store_id=${storeId} AND request_id=${input.requestId}`)).rows[0];
   if(previous) {if(previous.request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','配置请求编号已被使用',409);return {...input,version:previous.version};}
   const current=(await tx.execute<{version:number}>(sql`SELECT version FROM payment_capabilities WHERE store_id=${storeId} AND channel=${input.channel} AND purpose=${input.purpose} ORDER BY version DESC LIMIT 1`)).rows[0];
   if((current?.version||0)!==input.expectedVersion) throw new BusinessError('CAPABILITY_CHANGED','渠道能力已更新，请刷新',409);
   const version=input.expectedVersion+1;
   await tx.execute(sql`INSERT INTO payment_capabilities(store_id,channel,purpose,version,status,merchant_reference,reason,scenario,delay_ms,request_id,request_hash,configured_by,intent_key_hash,wechat_binding,alipay_binding) VALUES(${storeId},${input.channel},${input.purpose},${version},${input.status},${input.merchantReference},${input.reason},${input.scenario},${input.delayMs},${input.requestId},${hash},${actor},${digest(this.intentSecret(storeId))},${binding?JSON.stringify(binding):null}::jsonb,${aliBinding?JSON.stringify(aliBinding):null}::jsonb)`);
   await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor},'payment.capability_configured',${storeId})`);
   return {...input,version};
  });
 }
 async list(token:string,storeId:string,platform=false,ownerOnly=false):Promise<PaymentAttempt[]> {
  const read=async(tx:Transaction)=>(await tx.execute<Row>(sql`${selection} WHERE a.store_id=${storeId} ORDER BY (a.state IN ('created','pending','unknown','review')) DESC,a.created_at DESC,a.id DESC LIMIT 100`)).rows.map(r=>this.present(r));
  return platform?this.platform(token,read):inMerchantStore({...this.options,concealStore:ownerOnly},token,storeId,ownerOnly,read);
 }
 async get(token:string,storeId:string,id:string,ownerOnly=false):Promise<PaymentAttempt> {
  return inMerchantStore({...this.options,concealStore:ownerOnly},token,storeId,ownerOnly,tx=>this.read(tx,storeId,id));
 }
 private async read(tx:Transaction,storeId:string,id:string) {
  const r=(await tx.execute<Row>(sql`${selection} WHERE a.store_id=${storeId} AND a.id=${id}`)).rows[0];
  if(!r) throw new BusinessError('PAYMENT_NOT_FOUND','支付不存在或不属于本店',404);return this.present(r);
 }
 async create(token:string,storeId:string,orderId:string,raw:CreatePaymentInput,ownerOnly=false) {
  const input=createPaymentInput.parse(raw),hash=digest(JSON.stringify({orderId,...input}));
  const attempt=await inMerchantStore({...this.options,concealStore:ownerOnly},token,storeId,ownerOnly,async(tx,actor)=>{
   const previous=(await tx.execute<Row>(sql`${selection} WHERE a.store_id=${storeId} AND a.request_id=${input.requestId}`)).rows[0];
   if(previous) {if(previous.request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','支付请求编号已被使用',409);return this.present(previous);}
   const o=(await tx.execute<{status:string;total_fen:string;pricing_version:number;customer_type:string}>(sql`SELECT * FROM orders WHERE store_id=${storeId} AND id=${orderId}`)).rows[0];
   if(!o) throw new BusinessError('ORDER_NOT_FOUND','订单不存在或不属于本店',404);
   if(o.status!=='draft') throw new BusinessError('ORDER_ALREADY_SETTLED','订单已经结算',409);
   if(o.customer_type!=='walk_in') throw new BusinessError('PAYMENT_PURPOSE_UNAVAILABLE','当前渠道支付仅支持散客服务消费',409);
   await assertNoActivePayment(tx,storeId,orderId);
   if((await tx.execute<{state:string}>(sql`SELECT salon_stored_plan_state(store_id,stored_value_plan_id) AS state FROM orders WHERE store_id=${storeId} AND id=${orderId}`)).rows[0]?.state==='pending') throw new BusinessError('STORED_PLAN_ACTIVE','请先取消待确认权益消费',409);
   if(o.pricing_version!==input.expectedPricingVersion||o.total_fen!==input.amountFen) throw new BusinessError('ORDER_PRICE_CHANGED','请刷新并确认订单应付',409);
   const c=(await tx.execute<{version:number;status:string;merchant_reference:string;scenario:string;delay_ms:number;wechat_binding:WechatBinding|null;alipay_binding:AlipayBinding|null}>(sql`SELECT * FROM payment_capabilities WHERE store_id=${storeId} AND channel=${input.channel} AND purpose='service' ORDER BY version DESC LIMIT 1`)).rows[0];
   if(c?.status!=='simulation'&&c?.status!=='wechat'&&c?.status!=='alipay') throw new BusinessError('CHANNEL_UNAVAILABLE','本店尚未开通此渠道的服务消费能力',409);
   const binding=c.status==='wechat'?this.live().binding(c.merchant_reference,storeId):null;if(c.status==='simulation')this.enabled();
   if(binding&&(!c.wechat_binding||binding.spAppId!==c.wechat_binding.spAppId||binding.spMerchantId!==c.wechat_binding.spMerchantId||binding.subMerchantId!==c.wechat_binding.subMerchantId))throw new BusinessError('WECHAT_BINDING_CHANGED','应用或门店商户配置已变化，请平台重新核验能力',409);
   const aliBinding=c.status==='alipay'?this.ali().binding(c.merchant_reference,storeId):null;
   if(aliBinding&&(!c.alipay_binding||aliBinding.appId!==c.alipay_binding.appId||aliBinding.sellerId!==c.alipay_binding.sellerId||aliBinding.authorizationHash!==c.alipay_binding.authorizationHash))throw new BusinessError('ALIPAY_BINDING_CHANGED','支付宝商户或授权已变化，请重新核验能力',409);
   if(aliBinding&&BigInt(o.total_fen)>10000000000n)throw new BusinessError('ALIPAY_AMOUNT_UNSUPPORTED','订单金额超出支付宝扫码支付接口范围',409);
   const id=randomUUID(),now=(this.options.now?.()||new Date()).toISOString();
   if(new Date(input.serviceOccurredAt).toISOString()>now) throw new BusinessError('INVALID_SERVICE_TIME','服务完成时间不能晚于当前时间',400);
   const intent={alipayBinding:aliBinding,wechatBinding:binding,id,storeId,orderId,channel:input.channel,amountFen:o.total_fen,pricingVersion:o.pricing_version,merchantReference:c.merchant_reference,capabilityVersion:c.version,tokenHash:digest(this.secret(id)),requestId:input.requestId,requestHash:hash,createdAt:now,serviceOccurredAt:input.serviceOccurredAt};
   await tx.execute(sql`SELECT salon_create_payment_intent(${JSON.stringify(intent)}::jsonb,${this.intentSecret(storeId)})`);
   await tx.execute(sql`UPDATE orders SET payment_attempt_id=${id} WHERE store_id=${storeId} AND id=${orderId}`);
   await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'payment.created',${id})`);
   return this.read(tx,storeId,id);
  });
  if(attempt.mode==='alipay'&&(attempt.state==='created'||attempt.state==='unknown'&&!attempt.qrCode)){await this.performAlipay(attempt,'query');return this.get(token,storeId,attempt.id,ownerOnly);}
  if(attempt.state!=='created') return attempt;
  if(attempt.mode==='wechat'){await this.observe(this.live().pending((await this.context(attempt.id)).gateway,'wechat:awaiting-payer'));return this.get(token,storeId,attempt.id,ownerOnly);}
  const adapter=this.enabled();
  // Intent commits before provider I/O. Transport failure never means unpaid.
  try {await this.observe(await adapter.create(attempt));} catch(error) {
   if(error instanceof BusinessError) throw error;
   await this.observe({eventId:'transport:create:unknown',attemptId:attempt.id,channel:attempt.channel,merchantReference:attempt.merchantReference,amountFen:attempt.amountFen,currency:'CNY',state:'unknown',providerTransactionId:null});
  }
  return this.get(token,storeId,attempt.id,ownerOnly);
 }
 async command(token:string,storeId:string,id:string,op:'query'|'close',requestId:string,ownerOnly=false) {
  const a=await this.get(token,storeId,id,ownerOnly);
  if(a.mode==='alipay'){await this.performAlipay(a,op,requestId);return this.get(token,storeId,id,ownerOnly);}
  if(a.mode==='wechat'){const ctx=(await this.context(id)).gateway;let event:WechatObservation;try{event=await this.live()[op](ctx);}catch{event=this.live().pending(ctx,'wechat:transport-'+op,'unknown');}await this.observe({...event,eventId:op+':'+requestId+':'+digest(JSON.stringify(event))});return this.get(token,storeId,id,ownerOnly);}
  const adapter=this.enabled();
  let event:PaymentObservation;
  try {event=a.state==='created'?await adapter.create(a):await adapter[op](a);} catch {event={eventId:'transport:'+op,attemptId:a.id,channel:a.channel,merchantReference:a.merchantReference,amountFen:a.amountFen,currency:'CNY',state:'unknown',providerTransactionId:null};}
  await this.observe({...event,eventId:op+':'+requestId+':'+event.state});
  return this.get(token,storeId,id,ownerOnly);
 }
 private async observe(event:PaymentObservation|WechatObservation|AlipayObservation) {
  if('mode' in event&&event.mode==='wechat')this.live();else if('mode' in event&&event.mode==='alipay')this.ali();else this.enabled();
  return this.options.db.transaction(async tx=>{await tx.execute(sql`SET LOCAL lock_timeout='1500ms'`);await tx.execute(sql`SET LOCAL statement_timeout='3500ms'`);await tx.execute(sql`SELECT salon_observe_payment(${event.attemptId},${this.secret(event.attemptId)},${JSON.stringify(event)}::jsonb)`);return (await tx.execute<{ok:boolean}>(sql`SELECT salon_payment_observation_ok(${event.attemptId},${this.secret(event.attemptId)},${event.eventId}) AS ok`)).rows[0].ok;});
 }
 async callback(raw:Buffer,signature:string) {await this.observe(this.enabled().verifyCallback(raw,signature));return {accepted:true};}
 async simulate(token:string,storeId:string,id:string,raw:SimulationEventInput) {
  this.enabled();const input=simulationEventInput.parse(raw);
  const a=await this.platform(token,tx=>this.read(tx,storeId,id));
  if(a.mode!=='simulation'||!(this.adapter instanceof SimulatedPaymentAdapter)) throw new BusinessError('SIMULATOR_UNAVAILABLE','当前适配器不支持模拟事件',409);
  let e=await this.adapter.provider(a,input.action==='success'?'success':input.action==='failure'?'failure':'query');
  e={...e,eventId:'lab:'+input.requestId};
  if(input.action==='pending') e={...e,state:'pending',providerTransactionId:null};
  if(input.action==='wrong_amount') e={...e,state:'succeeded',providerTransactionId:'SIM-WRONG-'+id,amountFen:(BigInt(a.amountFen)+1n).toString()};
  if(input.action==='wrong_merchant') e={...e,merchantReference:'SIM-OTHER'};
  if(input.action==='wrong_currency') e={...e,currency:'USD'};
  const signed=this.adapter.sign(e);await this.callback(signed.raw,signed.signature);
  if(input.action==='duplicate') await this.callback(signed.raw,signed.signature);
  return this.platform(token,tx=>this.read(tx,storeId,id));
 }
}
export async function assertNoActivePayment(tx:Transaction,storeId:string,orderId:string) {
 if((await tx.execute(sql`SELECT a.id FROM orders o JOIN payment_attempts a ON a.store_id=o.store_id AND a.id=o.payment_attempt_id WHERE o.store_id=${storeId} AND o.id=${orderId} AND a.state NOT IN ('failed','closed')`)).rows.length) throw new BusinessError('PAYMENT_UNRESOLVED','渠道支付尚未确认未收款，请先查单或确认关闭',409);
}
