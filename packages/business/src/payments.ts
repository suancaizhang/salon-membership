import {createPurchasePaymentInput,cancelChannelPurchaseInput,prepayOperatingInput,type PrepayOperatingState} from '@salon/contracts';
import {CashTopups} from './cash-topups';
import {PurchaseAgreements} from './purchase-agreements';
import {AlipayPay,type AlipayContext} from './alipay-pay';
import type {AlipayBinding,AlipayObservation} from '@salon/contracts';
import { WechatPay, type WechatPaymentContext } from './wechat-pay';
import { customerPaymentInput,startCustomerPaymentInput,type CustomerServicePayment,type CustomerPaymentStart,type WechatBinding,type WechatObservation } from '@salon/contracts';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { withPrincipal, type Database, type Principal, type Transaction } from '@salon/db';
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
interface Row extends Record<string,unknown> {mixed_id:string|null;purpose:PaymentAttempt['purpose'];reservation_id:string|null;purchase_id:string|null;mode:'simulation'|'wechat'|'alipay';alipay_binding:AlipayBinding|null;qr_code:string|null;wechat_binding:WechatBinding|null;payer_user_id:string|null;payer_openid:string|null;prepay_id:string|null;id:string;store_id:string;order_id:string|null;channel:'wechat'|'alipay';amount_fen:string;pricing_version:number;merchant_reference:string;capability_version:number;state:PaymentAttempt['state'];review_reason:string|null;receipt_id:string|null;received_amount_fen:string|null;paid_at:string|null;provider_transaction_id:string|null;applied:boolean;created_at:string;service_occurred_at:string|null;request_hash:string;scenario:string}
const summary=(r:Row):PaymentAttempt=>({mixedId:r.mixed_id,id:r.id,storeId:r.store_id,orderId:r.order_id,reservationId:r.reservation_id,purchaseId:r.purchase_id,channel:r.channel,purpose:r.purpose,mode:r.mode,amountFen:r.amount_fen,pricingVersion:r.pricing_version,merchantReference:r.merchant_reference,capabilityVersion:r.capability_version,state:r.state,reviewReason:r.review_reason,receiptId:r.receipt_id,providerTransactionId:r.provider_transaction_id,applied:r.applied,createdAt:new Date(r.created_at).toISOString(),serviceOccurredAt:r.service_occurred_at?new Date(r.service_occurred_at).toISOString():null});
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
  const value=(await this.options.db.execute<{value:{row:Row;description?:string;storeName:string;expiresAt:string;canPrepare:boolean}}>(sql`SELECT salon_alipay_context(${id},${this.secret(id)}) AS value`)).rows[0].value;
  return {...value,gateway:{attempt:this.present(value.row),binding:value.row.alipay_binding!,expiresAt:new Date(value.expiresAt).toISOString(),canPrepare:value.canPrepare,qrCode:value.row.qr_code,subject:value.description||value.storeName+'-服务消费'} satisfies AlipayContext};
 }
 private purchaseAuthorized(row:Row){if(row.purpose==='service')return true;try{const live=row.mode==='wechat'?this.live().binding(row.merchant_reference,row.store_id,row.purpose):this.ali().binding(row.merchant_reference,row.store_id,row.purpose),pinned=row.mode==='wechat'?row.wechat_binding:row.alipay_binding;return !!pinned&&Object.entries(live).every(([k,v])=>(pinned as unknown as Record<string,string>)[k]===v);}catch{return false;}}
 private async dispatchAllowed(id:string){return(await this.options.db.execute<{allowed:boolean}>(sql`SELECT salon_payment_dispatch_allowed(${id},${this.secret(id)}) AS allowed`)).rows[0].allowed;}
 private async performAlipay(a:PaymentAttempt,op:'query'|'close',requestId='prepare',queryOnly=false){
  const context=await this.alipayContext(a.id),ctx=context.gateway;ctx.canPrepare=!queryOnly&&ctx.canPrepare&&this.purchaseAuthorized(context.row)&&await this.dispatchAllowed(a.id);let event:AlipayObservation;
  try{event=a.state==='created'&&op==='query'&&ctx.canPrepare?await this.ali().create(ctx):await this.ali()[op](ctx);if(op==='query'&&event.notCreated&&!ctx.qrCode&&ctx.canPrepare)event=await this.ali().create(ctx);}catch{event=this.ali().pending(ctx,'alipay:transport-'+op,'unknown');}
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
  const value=(await this.options.db.execute<{value:{row:Row;description?:string;handling?:CustomerServicePayment['handling'];canPrepare?:boolean;split?:CustomerServicePayment['split'];purchase?:CustomerServicePayment['purchase'];storeName:string;serviceStaffName:string;items:{name:string;quantity:number}[];expiresAt:string}}>(sql`SELECT salon_wechat_context(${id},${this.secret(id)}) AS value`)).rows[0].value;
  const row=value.row,attempt=this.present(row);
  return {...value,gateway:{attempt,binding:row.wechat_binding!,payerOpenid:row.payer_openid,prepayId:row.prepay_id,expiresAt:new Date(value.expiresAt).toISOString(),description:value.description||value.storeName+'-服务消费'} satisfies WechatPaymentContext};
 }
 private async customerAccess(token:string,paymentCode:string) {
  this.live();customerPaymentInput.parse({paymentCode});
  const actor=await this.options.onboarding.authenticate(token,'customer'),id=paymentCode.split(':')[1],expected=Buffer.from(this.code(id));
  if(expected.length!==Buffer.byteLength(paymentCode)||!timingSafeEqual(expected,Buffer.from(paymentCode)))throw new BusinessError('PAYMENT_NOT_FOUND','本次服务支付入口无效',404);
  const ctx=await this.context(id);
  if(ctx.row.payer_user_id&&ctx.row.payer_user_id!==actor.userId)throw new BusinessError('PAYMENT_PAYER_CHANGED','本次服务已由另一顾客发起，请店员核实原单',403);
  const allowed=(await withPrincipal(this.options.db,actor,tx=>tx.execute<{ok:boolean}>(sql`SELECT salon_purchase_payer_allowed(${id},${this.secret(id)}) AS ok`))).rows[0].ok;if(!allowed)throw new BusinessError('PAYMENT_NOT_FOUND','支付不存在或无权访问',404);
  return {actor,ctx,id};
 }
 private customerView(ctx:Awaited<ReturnType<Payments['context']>>):CustomerServicePayment {
  return {handling:ctx.handling,split:ctx.split,purpose:ctx.row.purpose,purchase:ctx.purchase,receivedAmountFen:ctx.row.received_amount_fen??null,id:ctx.row.id,orderId:ctx.row.order_id,storeName:ctx.storeName,amountFen:ctx.row.amount_fen,state:ctx.row.state,reviewReason:ctx.row.review_reason,providerTransactionId:ctx.row.provider_transaction_id,items:ctx.items,serviceStaffName:ctx.serviceStaffName,expiresAt:ctx.gateway.expiresAt,canPay:ctx.canPrepare!==false&&!ctx.row.receipt_id&&['created','pending','unknown'].includes(ctx.row.state)&&new Date(ctx.gateway.expiresAt).getTime()>(this.options.now?.()||new Date()).getTime()};
 }
 async customerLookup(token:string,paymentCode:string) {return this.customerView((await this.customerAccess(token,paymentCode)).ctx);}
 async customerQuery(token:string,paymentCode:string) {
  const {ctx,id}=await this.customerAccess(token,paymentCode);let event:WechatObservation;
  try{event=await this.live().query(ctx.gateway);}catch{event=this.live().pending(ctx.gateway,'wechat:customer-query-unknown','unknown');}
  await this.observe(event);return this.customerView(await this.context(id));
 }
 async customerStart(token:string,raw:{paymentCode:string;requestId:string;accepted:true}):Promise<CustomerPaymentStart> {
  const input=startCustomerPaymentInput.parse(raw),{actor,ctx:before,id}=await this.customerAccess(token,input.paymentCode);if(!this.purchaseAuthorized(before.row))throw new BusinessError('CHANNEL_PREPAY_NOT_APPROVED','原购卡渠道授权已变化，请核实原笔',409);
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
  const binding=input.status==='wechat'?this.live().binding(input.merchantReference,storeId,input.purpose):null,aliBinding=input.status==='alipay'?this.ali().binding(input.merchantReference,storeId,input.purpose):null;if(input.status==='simulation')this.enabled();
  return this.platform(token,async(tx,actor)=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${storeId},2))`);
   if(!(await tx.execute(sql`SELECT id FROM stores WHERE id=${storeId}`)).rows.length) throw new BusinessError('STORE_NOT_FOUND','门店不存在',404);
   const previous=(await tx.execute<{request_hash:string;version:number}>(sql`SELECT request_hash,version FROM payment_capabilities WHERE store_id=${storeId} AND request_id=${input.requestId}`)).rows[0];
   if(previous) {if(previous.request_hash!==hash) throw new BusinessError('IDEMPOTENCY_CONFLICT','配置请求编号已被使用',409);return {...input,version:previous.version};}
   const current=(await tx.execute<{version:number}>(sql`SELECT version FROM payment_capabilities WHERE store_id=${storeId} AND channel=${input.channel} AND purpose=${input.purpose} ORDER BY version DESC LIMIT 1`)).rows[0];
   if((current?.version||0)!==input.expectedVersion) throw new BusinessError('CAPABILITY_CHANGED','渠道能力已更新，请刷新',409);
   const version=input.expectedVersion+1;
   await tx.execute(sql`INSERT INTO payment_capabilities(store_id,channel,purpose,version,status,merchant_reference,reason,scenario,delay_ms,request_id,request_hash,configured_by,intent_key_hash,wechat_binding,alipay_binding,prepay_verified) VALUES(${storeId},${input.channel},${input.purpose},${version},${input.status},${input.merchantReference},${input.reason},${input.scenario},${input.delayMs},${input.requestId},${hash},${actor},${digest(this.intentSecret(storeId))},${binding?JSON.stringify(binding):null}::jsonb,${aliBinding?JSON.stringify(aliBinding):null}::jsonb,${!!input.prepayVerified})`);
   await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor},'payment.capability_configured',${storeId})`);
   return {...input,version};
  });
 }
 async serviceBinding(tx:Transaction,s:string,channel:'wechat'|'alipay'){
  const cap=(await tx.execute<{version:number;status:string;merchant_reference:string;wechat_binding:WechatBinding|null;alipay_binding:AlipayBinding|null}>(sql`SELECT * FROM payment_capabilities WHERE store_id=${s} AND channel=${channel} AND purpose='service' ORDER BY version DESC LIMIT 1`)).rows[0];
  if(!cap||cap.status!==channel)throw new BusinessError('CHANNEL_UNAVAILABLE','本店尚未开通本渠道服务消费支付；模拟能力不能收取补款',409);
  const live=channel==='wechat'?this.live().binding(cap.merchant_reference,s):this.ali().binding(cap.merchant_reference,s),pinned=channel==='wechat'?cap.wechat_binding:cap.alipay_binding;
  if(!pinned||Object.entries(live).some(([k,v])=>(pinned as unknown as Record<string,string>)[k]!==v))throw new BusinessError('PAYMENT_BINDING_CHANGED','门店渠道商户配置已变化，请核验原配置',409);
  return cap;
 }
 async assertSwitchChannel(tx:Transaction,s:string,channel:'wechat'|'alipay',sourceMode:PaymentAttempt['mode'],purpose:PaymentAttempt['purpose']){
  const c=(await tx.execute<{status:string;prepay_verified:boolean;merchant_reference:string;wechat_binding:WechatBinding|null;alipay_binding:AlipayBinding|null}>(sql`SELECT * FROM payment_capabilities WHERE store_id=${s} AND channel=${channel} AND purpose=${purpose} ORDER BY version DESC LIMIT 1`)).rows[0];
  if(sourceMode==='simulation'&&purpose==='service'&&c?.status==='simulation'){this.enabled();return;}
  if(sourceMode==='simulation'||c?.status!==channel||purpose!=='service'&&!c.prepay_verified)throw new BusinessError('CHANNEL_UNAVAILABLE','目标业务能力未开通；模拟与真实支付不能在同一流程切换',409);
  const binding=channel==='wechat'?this.live().binding(c.merchant_reference,s,purpose):this.ali().binding(c.merchant_reference,s,purpose),pinned=channel==='wechat'?c.wechat_binding:c.alipay_binding;
  if(!pinned||Object.entries(binding).some(([k,v])=>(pinned as unknown as Record<string,string>)[k]!==v))throw new BusinessError('PAYMENT_BINDING_CHANGED','目标渠道配置或本业务授权已变化，请重新核验',409);
 }
 async createMixed(token:string,s:string,id:string,raw:unknown,ownerOnly=false){const requestId=(await import('@salon/contracts')).paymentCommandInput.parse(raw).requestId,hash=digest(JSON.stringify({mixedId:id,requestId}));
  const a=await inMerchantStore({...this.options,concealStore:ownerOnly},token,s,ownerOnly,async(tx,actor)=>{
   const m=(await tx.execute<{method:'wechat'|'alipay';payment_attempt_id:string|null;supplement_fen:string}>(sql`SELECT * FROM mixed_settlements WHERE store_id=${s} AND id=${id}`)).rows[0];if(!m)throw new BusinessError('MIXED_NOT_FOUND','混合结算不存在或无权访问',404);
   const old=(await tx.execute<Row>(sql`${selection} WHERE a.store_id=${s} AND a.request_id=${requestId}`)).rows[0];if(old){if(old.request_hash!==hash)throw new BusinessError('IDEMPOTENCY_CONFLICT','支付请求号已被使用',409);return this.present(old);}
   if(m.payment_attempt_id)return this.read(tx,s,m.payment_attempt_id);
   const eligible=(await tx.execute<{allowed:boolean}>(sql`SELECT (salon_mixed_view(${s},${id})->>'canCollect')::boolean AS allowed`)).rows[0].allowed;
   if(!eligible)throw new BusinessError('MIXED_CHANGED','请先由原会员确认，并核实原单、冻结及当前授权；不能提前收取补款',409);
   if(!['wechat','alipay'].includes(m.method))throw new BusinessError('MIXED_PAYMENT_INVALID','原单补款方式不是线上渠道',409);const cap=await this.serviceBinding(tx,s,m.method);if(m.method==='alipay'&&BigInt(m.supplement_fen)>10000000000n)throw new BusinessError('ALIPAY_AMOUNT_UNSUPPORTED','补款金额超出接口范围',409);
   const aid=randomUUID(),body={id:aid,requestId,requestHash:hash,capabilityVersion:cap.version,wechatBinding:cap.wechat_binding,alipayBinding:cap.alipay_binding,tokenHash:digest(this.secret(aid))};await tx.execute(sql`SELECT salon_create_mixed_payment(${s},${id},${JSON.stringify(body)}::jsonb,${this.intentSecret(s)})`);void actor;return this.read(tx,s,aid);
  });
  if(a.mode==='alipay'&&(a.state==='created'||a.state==='unknown'&&!a.qrCode))await this.performAlipay(a,'query');else if(a.mode==='wechat'&&a.state==='created')await this.observe(this.live().pending((await this.context(a.id)).gateway,'wechat:awaiting-payer'));
  return this.get(token,s,a.id,ownerOnly);
 }
 async createPurchase(token:string,storeId:string,purchaseId:string,raw:unknown,ownerOnly=false){
  const input=createPurchasePaymentInput.parse(raw),hash=digest(JSON.stringify({purchaseId,...input}));
  const attempt=await inMerchantStore({...this.options,concealStore:ownerOnly},token,storeId,ownerOnly,async(tx,actor)=>{
   const old=(await tx.execute<Row>(sql`${selection} WHERE a.store_id=${storeId} AND a.request_id=${input.requestId}`)).rows[0];
   if(old){if(old.request_hash!==hash)throw new BusinessError('IDEMPOTENCY_CONFLICT','支付请求编号已用于不同内容',409);return this.present(old);}
   const p=await new PurchaseAgreements(this.options).readInTransaction(tx,storeId,purchaseId),purpose=p.snapshot.offer.kind;
   if(p.snapshotHash!==input.snapshotHash)throw new BusinessError('AGREEMENT_CHANGED','请重新核对原购买约定',409);
   if((await tx.execute(sql`SELECT id FROM payment_fund_records WHERE store_id=${storeId} AND root_id=salon_purchase_resolution_root(${storeId},${purchaseId}) AND NOT salon_fund_applied(id) AND salon_fund_outstanding(id)>0 LIMIT 1`)).rows.length)throw new BusinessError('UNAPPLIED_FUNDS','原购卡流程存在已收未应用款，请先处理该笔资金',409);
   const cap=(await tx.execute<{version:number;status:string;merchant_reference:string;prepay_verified:boolean;wechat_binding:WechatBinding|null;alipay_binding:AlipayBinding|null}>(sql`SELECT * FROM payment_capabilities WHERE store_id=${storeId} AND channel=${input.channel} AND purpose=${purpose} ORDER BY version DESC LIMIT 1`)).rows[0];
   if(!cap||cap.status!==input.channel||!cap.prepay_verified)throw new BusinessError('CHANNEL_PREPAY_UNAVAILABLE','本店尚未独立开通此渠道的本类预付业务',409);
   const binding=input.channel==='wechat'?this.live().binding(cap.merchant_reference,storeId,purpose):this.ali().binding(cap.merchant_reference,storeId,purpose),pinned=input.channel==='wechat'?cap.wechat_binding:cap.alipay_binding;
   if(!pinned||digest(JSON.stringify(binding))!==digest(JSON.stringify(pinned))){
    // PostgreSQL JSONB key order is not the JavaScript insertion order.
    if(!pinned||Object.entries(binding).some(([k,v])=>pinned[k as keyof typeof pinned]!==v))throw new BusinessError('PAYMENT_BINDING_CHANGED','渠道配置已变化，请重新核验对应预付能力',409);
   }
   if(input.channel==='wechat'&&!(await tx.execute(sql`SELECT id FROM purchase_orders WHERE store_id=${storeId} AND id=${purchaseId} AND binding_id IS NOT NULL`)).rows.length)throw new BusinessError('PREPAY_WECHAT_MEMBER_REQUIRED','微信购卡须先核验绑定原会员，再重新创建购买约定',409);
   if((await tx.execute(sql`SELECT id FROM prepay_reservations WHERE store_id=${storeId} AND purchase_id=${purchaseId}`)).rows.length)throw new BusinessError('PREPAY_ALREADY_EXISTS','本约定已办理预占，请核实原充值；不能同时收现金和渠道款',409);
   const r=await new CashTopups(this.options).reserveInTransaction(tx,actor,storeId,purchaseId,{requestId:input.requestId,snapshotHash:input.snapshotHash});
   const id=randomUUID(),body={id,storeId,purchaseId,reservationId:r.id,purpose,channel:input.channel,capabilityVersion:cap.version,merchantReference:cap.merchant_reference,wechatBinding:input.channel==='wechat'?binding:null,alipayBinding:input.channel==='alipay'?binding:null,tokenHash:digest(this.secret(id)),requestId:input.requestId,requestHash:hash,createdAt:(this.options.now?.()||new Date()).toISOString()};
   await tx.execute(sql`SELECT salon_create_purchase_payment_intent(${JSON.stringify(body)}::jsonb,${this.intentSecret(storeId)})`);
   await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'payment.created',${id})`);
   return this.read(tx,storeId,id);
  });
  if(attempt.mode==='alipay'&&(attempt.state==='created'||attempt.state==='unknown'&&!attempt.qrCode))await this.performAlipay(attempt,'query');
  else if(attempt.mode==='wechat'&&attempt.state==='created')await this.observe(this.live().pending((await this.context(attempt.id)).gateway,'wechat:awaiting-payer'));
  return this.get(token,storeId,attempt.id,ownerOnly);
 }
 async cancelPurchase(token:string,s:string,id:string,raw:unknown,ownerOnly=false){const input=cancelChannelPurchaseInput.parse(raw);await inMerchantStore({...this.options,concealStore:ownerOnly},token,s,ownerOnly,(tx,actor)=>this.cancelPurchaseInTransaction(tx,actor,s,id,input));return new CashTopups(this.options).get(token,s,id,ownerOnly);}
 async cancelPurchaseInTransaction(tx:Transaction,actor:Principal,s:string,id:string,input:ReturnType<typeof cancelChannelPurchaseInput.parse>){
  const r=(await tx.execute<{funding_mode:string;payment_attempt_id:string}>(sql`SELECT * FROM prepay_reservations WHERE store_id=${s} AND id=${id}`)).rows[0];if(!r)throw new BusinessError('PREPAY_NOT_FOUND','充值预占不存在或无权访问',404);
  const cl=(await tx.execute(sql`SELECT id FROM prepay_closures WHERE store_id=${s} AND reservation_id=${id} AND request_id=${input.requestId}`)).rows[0];
  if(!cl){const a=await this.read(tx,s,r.payment_attempt_id);if(r.funding_mode!=='channel'||!['closed','failed'].includes(a.state)||a.receiptId)throw new BusinessError('PAYMENT_UNRESOLVED','须先核实渠道未收款并确认关闭，不能直接释放预占',409);}
  await tx.execute(sql`SELECT salon_cancel_channel_purchase(${s},${id},${input.requestId},${digest(JSON.stringify({actor:actor.userId,id,...input}))},${input.reason})`);
 }
 async operatingState(token:string,s:string,ownerOnly=false):Promise<PrepayOperatingState>{return inMerchantStore({...this.options,concealStore:ownerOnly},token,s,ownerOnly,async tx=>(await tx.execute<PrepayOperatingState&Record<string,unknown>>(sql`SELECT version,status,reason FROM store_prepay_states WHERE store_id=${s} ORDER BY version DESC LIMIT 1`)).rows[0]||{version:0,status:'normal',reason:'开发环境默认；真实准入仍由分业务渠道能力控制'});}
 async configureOperating(token:string,s:string,raw:unknown){const input=prepayOperatingInput.parse(raw);return inMerchantStore({...this.options,concealStore:true},token,s,true,async(tx,actor)=>{const hash=digest(JSON.stringify({actor:actor.userId,...input})),old=(await tx.execute<{request_hash:string;version:number;status:PrepayOperatingState['status'];reason:string}>(sql`SELECT * FROM store_prepay_states WHERE store_id=${s} AND request_id=${input.requestId}`)).rows[0];if(old){if(old.request_hash!==hash)throw new BusinessError('IDEMPOTENCY_CONFLICT','经营状态请求号已用于其他内容',409);return {version:old.version,status:old.status,reason:old.reason};}if(input.status==='closed')throw new BusinessError('OPERATION_REPORT_REQUIRED','停业请从经营与履约报告，核实有效联系电话及对顾客的退款说明；恢复营业须平台核验',409);const latest=(await tx.execute<{version:number}>(sql`SELECT version FROM store_prepay_states WHERE store_id=${s} ORDER BY version DESC LIMIT 1`)).rows[0]?.version||0;if(input.expectedVersion!==latest)throw new BusinessError('OPERATING_STATE_CHANGED','经营状态已变化，请刷新后核对',409);await tx.execute(sql`INSERT INTO store_prepay_states(store_id,version,status,reason,request_id,request_hash,configured_by) VALUES(${s},${latest+1},${input.status},${input.reason},${input.requestId},${hash},${actor.userId})`);await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${s},${actor.userId},'prepay.operating_changed',${s})`);return {version:latest+1,status:input.status,reason:input.reason};});}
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
 async readInTransaction(tx:Transaction,s:string,id:string){return this.read(tx,s,id);}
 async create(token:string,storeId:string,orderId:string,raw:CreatePaymentInput,ownerOnly=false){const input=createPaymentInput.parse(raw);const a=await inMerchantStore({...this.options,concealStore:ownerOnly},token,storeId,ownerOnly,(tx,actor)=>this.createInTransaction(tx,actor,storeId,orderId,input));return this.dispatch(token,storeId,a,ownerOnly);}
 async createInTransaction(tx:Transaction,actor:Principal,storeId:string,orderId:string,input:CreatePaymentInput){const hash=digest(JSON.stringify({orderId,...input}));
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
   if((await tx.execute(sql`SELECT id FROM payment_attempts WHERE store_id=${storeId} AND order_id=${orderId} AND (mode='simulation') IS DISTINCT FROM (${c.status}='simulation') LIMIT 1`)).rows.length)throw new BusinessError('PAYMENT_MODE_MISMATCH','模拟与真实付款不能在同一原服务单切换，请重新开立真实服务单',409);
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
 }
 async dispatch(token:string,storeId:string,attempt:PaymentAttempt,ownerOnly=false){
  if((attempt.state==='created'||attempt.state==='unknown')&&!await this.dispatchAllowed(attempt.id))throw new BusinessError('OPERATION_BLOCKED','当前门店模式已变化，停止新发起付款，请查单、关闭或退款核实原笔',409);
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
 // Recovery must never prepare a missing trade or submit a second charge.
 async recover(token:string,storeId:string,id:string,requestId:string){return this.command(token,storeId,id,'query',requestId,true,true);}
 async command(token:string,storeId:string,id:string,op:'query'|'close',requestId:string,ownerOnly=false,queryOnly=false) {
  const a=await this.get(token,storeId,id,ownerOnly);
  if(a.mode==='alipay'){await this.performAlipay(a,op,requestId,queryOnly);return this.get(token,storeId,id,ownerOnly);}
  if(a.mode==='wechat'){const ctx=(await this.context(id)).gateway;let event:WechatObservation;try{event=await this.live()[op](ctx);}catch{event=this.live().pending(ctx,'wechat:transport-'+op,'unknown');}await this.observe({...event,eventId:op+':'+requestId+':'+digest(JSON.stringify(event))});return this.get(token,storeId,id,ownerOnly);}
  const adapter=this.enabled();
  let event:PaymentObservation;
  try {event=!queryOnly&&a.state==='created'&&await this.dispatchAllowed(a.id)?await adapter.create(a):await adapter[op](a);} catch {event={eventId:'transport:'+op,attemptId:a.id,channel:a.channel,merchantReference:a.merchantReference,amountFen:a.amountFen,currency:'CNY',state:'unknown',providerTransactionId:null};}
  await this.observe({...event,eventId:op+':'+requestId+':'+event.state});
  return this.get(token,storeId,id,ownerOnly);
 }
 private async observe(event:PaymentObservation|WechatObservation|AlipayObservation) {
  if('mode' in event&&event.mode==='wechat')this.live();else if('mode' in event&&event.mode==='alipay')this.ali();else this.enabled();
  const authorized='mode' in event&&event.mode==='wechat'?this.purchaseAuthorized((await this.context(event.attemptId)).row):'mode' in event&&event.mode==='alipay'?this.purchaseAuthorized((await this.alipayContext(event.attemptId)).row):false;
  return this.options.db.transaction(async tx=>{await tx.execute(sql`SET LOCAL lock_timeout='1500ms'`);await tx.execute(sql`SET LOCAL statement_timeout='3500ms'`);await tx.execute(sql`SELECT salon_observe_payment(${event.attemptId},${this.secret(event.attemptId)},${JSON.stringify(event)}::jsonb,${authorized})`);return (await tx.execute<{ok:boolean}>(sql`SELECT salon_payment_observation_ok(${event.attemptId},${this.secret(event.attemptId)},${event.eventId}) AS ok`)).rows[0].ok;});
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
 if((await tx.execute(sql`SELECT id FROM payment_fund_records WHERE store_id=${storeId} AND root_id=${orderId} AND NOT salon_fund_applied(id) AND salon_fund_outstanding(id)>0 LIMIT 1`)).rows.length)throw new BusinessError('UNAPPLIED_FUNDS','原服务流程有已收未应用款，请先处理该笔资金，不能另行收款或扣权益',409);
 if((await tx.execute(sql`SELECT m.id FROM mixed_settlements m JOIN orders o ON o.store_id=m.store_id AND o.mixed_plan_id=m.id WHERE o.store_id=${storeId} AND o.id=${orderId} AND m.state NOT IN ('cancelled','completed')`)).rows.length)throw new BusinessError('MIXED_ACTIVE','原混合结算及储值冻结未结束，不能另行收款或改价',409);
 if((await tx.execute(sql`SELECT a.id FROM orders o JOIN payment_attempts a ON a.store_id=o.store_id AND a.id=o.payment_attempt_id WHERE o.store_id=${storeId} AND o.id=${orderId} AND a.state NOT IN ('failed','closed')`)).rows.length) throw new BusinessError('PAYMENT_UNRESOLVED','渠道支付尚未确认未收款，请先查单或确认关闭',409);
}
