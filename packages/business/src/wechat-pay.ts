import {createDecipheriv,createHash,createPrivateKey,createPublicKey,randomBytes,sign,verify,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import type {PaymentAttempt,WechatBinding,WechatObservation,WechatPaymentParameters} from '@salon/contracts';
import {BusinessError} from './index';
import type {RefundProviderRequest,RefundObservation} from './refund-provider';
import type {BillAccount} from '@salon/contracts';
import {readBillResponse,assertBillDay,type DownloadedBill} from './bill-io';

export interface WechatPayProfile {reference:string;storeId:string;subMerchantId:string;prepayPurposes?:('stored_value'|'punch_card')[]}
export interface WechatPayOptions {appId:string;merchantId:string;certificateSerial:string;privateKey:string;apiV3Key:string;verificationKeys:Record<string,string>;notifyUrl:string;profiles:WechatPayProfile[];request?:typeof fetch;now?:()=>Date}
export interface WechatPaymentContext {attempt:PaymentAttempt;binding:WechatBinding;payerOpenid:string|null;prepayId:string|null;expiresAt:string;description:string}
const bindingSchema=z.object({sp_appid:z.string().min(1),sp_mchid:z.string().min(1),sub_mchid:z.string().min(1),out_trade_no:z.string().regex(/^[a-f0-9]{32}$/),trade_type:z.string().min(1),trade_state:z.enum(['SUCCESS','REFUND','NOTPAY','CLOSED','REVOKED','USERPAYING','PAYERROR']),transaction_id:z.string().min(1).max(64).optional(),success_time:z.iso.datetime({offset:true}).optional(),amount:z.object({total:z.number().int().nonnegative().max(9999999999999).optional(),currency:z.string().min(1).max(16).optional()}).optional(),payer:z.object({sp_openid:z.string().min(1)}).optional()});
const outTradeNo=(id:string)=>id.replaceAll('-','');
const attemptId=(id:string)=>`${id.slice(0,8)}-${id.slice(8,12)}-${id.slice(12,16)}-${id.slice(16,20)}-${id.slice(20)}`;
export class WechatPay {
 private readonly privateKey:KeyObject;
 private readonly publicKeys=new Map<string,KeyObject>();
 constructor(private readonly options:WechatPayOptions) {
  if(!/^wx[A-Za-z0-9]{16}$/.test(options.appId)||!/^\d{8,20}$/.test(options.merchantId)||!/^[A-Za-z0-9_]{1,100}$/.test(options.certificateSerial)||Buffer.byteLength(options.apiV3Key)!==32)throw new Error('微信支付服务商配置不完整');
  const callback=new URL(options.notifyUrl);if(callback.protocol!=='https:'||callback.username||callback.password||callback.search||callback.hash)throw new Error('微信支付回调须为无凭据和参数的HTTPS地址');
  try{this.privateKey=createPrivateKey(options.privateKey);for(const [id,key] of Object.entries(options.verificationKeys))this.publicKeys.set(id,createPublicKey(key));}catch{throw new Error('微信支付签名材料无法加载');}
  if(this.privateKey.asymmetricKeyType!=='rsa'||(this.privateKey.asymmetricKeyDetails?.modulusLength||0)<2048||!this.publicKeys.size||[...this.publicKeys.values()].some(k=>k.asymmetricKeyType!=='rsa'||(k.asymmetricKeyDetails?.modulusLength||0)<2048))throw new Error('微信支付须配置RSA2048签名及固定验签公钥');
  const refs=new Set<string>(),shops=new Set<string>();for(const p of options.profiles){if(!/^WX-[A-Za-z0-9_-]{1,60}$/.test(p.reference)||!z.uuid().safeParse(p.storeId).success||!/^\d{8,20}$/.test(p.subMerchantId)||refs.has(p.reference)||shops.has(p.subMerchantId))throw new Error('微信门店商户绑定重复或无效');refs.add(p.reference);shops.add(p.subMerchantId);}
 }
 binding(reference:string,storeId:string,purpose:'service'|'stored_value'|'punch_card'='service'):WechatBinding {
  const p=this.options.profiles.find(p=>p.reference===reference&&p.storeId===storeId);if(!p)throw new BusinessError('WECHAT_MERCHANT_UNAVAILABLE','尚未配置此门店的微信服务消费商户绑定',409);
  if(purpose!=='service'&&!p.prepayPurposes?.includes(purpose))throw new BusinessError('CHANNEL_PREPAY_NOT_APPROVED','本店该渠道尚无此类预付业务准入配置',409);return {spAppId:this.options.appId,spMerchantId:this.options.merchantId,subMerchantId:p.subMerchantId};
 }
 private now(){return this.options.now?.()||new Date();}
 private nonce(){return randomBytes(16).toString('hex');}
 private authorization(method:string,path:string,raw=''){const timestamp=String(Math.floor(this.now().getTime()/1000)),nonce=this.nonce();return `WECHATPAY2-SHA256-RSA2048 mchid="${this.options.merchantId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${this.options.certificateSerial}",signature="${this.signature(`${method}\n${path}\n${timestamp}\n${nonce}\n${raw}\n`)}"`;}
 async downloadBill(storeId:string,account:BillAccount,day:string):Promise<DownloadedBill>{
  assertBillDay(day,this.now());const b=this.binding(account.merchantReference,storeId);
  if(account.channel!=='wechat'||b.spMerchantId!==account.parentMerchantId||b.subMerchantId!==account.merchantId)throw new BusinessError('BILL_ACCOUNT_CHANGED','账单原商户绑定不可用，不能改用其他收款账户',409);
  const query=new URLSearchParams({bill_date:day,sub_mchid:b.subMerchantId,bill_type:'ALL'}),r=await this.call('GET','/v3/bill/tradebill?'+query);
  if(r.status!==200)throw new BusinessError('BILL_UNAVAILABLE','该日微信账单尚未取得，不能按零交易核对',409);
  const parsed=z.object({hash_type:z.literal('SHA1'),hash_value:z.string().regex(/^[a-f0-9]{40}$/i),download_url:z.string().max(2048)}).safeParse(r.body);
  if(!parsed.success)throw new BusinessError('BILL_RESPONSE_INVALID','微信账单地址或摘要无法核验',502);
  let url:URL;try{url=new URL(parsed.data.download_url);}catch{throw new BusinessError('BILL_DOWNLOAD_UNSAFE','微信账单地址不符合下载约束',502);}
  if(url.origin!=='https://api.mch.weixin.qq.com'||url.pathname!=='/v3/billdownload/file'||url.username||url.password||url.hash)throw new BusinessError('BILL_DOWNLOAD_UNSAFE','微信账单地址不符合下载约束',502);
  const response=await(this.options.request||fetch)(url.href,{headers:{Authorization:this.authorization('GET',url.pathname+url.search),Accept:'application/octet-stream'},redirect:'error',signal:AbortSignal.timeout(10000)}),bytes=await readBillResponse(response);
  if(createHash('sha1').update(bytes).digest('hex')!==parsed.data.hash_value.toLowerCase())throw new BusinessError('BILL_HASH_INVALID','微信原账单摘要不符，不能用于核对',502);
  return {bytes,fileName:`wechat-${b.subMerchantId}-${day}.csv`,account,source:'channel_verified',downloadOrigin:url.origin,providerHash:parsed.data.hash_value.toLowerCase()};
 }
 private signature(value:string){return sign('RSA-SHA256',Buffer.from(value),this.privateKey).toString('base64');}
 verify(raw:Buffer,headers:Headers) {
  const serial=headers.get('wechatpay-serial')||'',timestamp=headers.get('wechatpay-timestamp')||'',nonce=headers.get('wechatpay-nonce')||'',signature=headers.get('wechatpay-signature')||'',key=this.publicKeys.get(serial);
  if(!key||!/^\d{10}$/.test(timestamp)||Math.abs(this.now().getTime()/1000-Number(timestamp))>300||!nonce||nonce.length>256||!signature||signature.length>1024||!verify('RSA-SHA256',Buffer.concat([Buffer.from(`${timestamp}\n${nonce}\n`),raw,Buffer.from('\n')]),key,Buffer.from(signature,'base64')))throw new BusinessError('WECHAT_SIGNATURE_INVALID','微信支付签名或通知时间无效',401);
 }
 private async call(method:'GET'|'POST',path:string,body?:unknown):Promise<{status:number;body:unknown}> {
  const raw=body===undefined?'':JSON.stringify(body),timestamp=String(Math.floor(this.now().getTime()/1000)),nonce=this.nonce();
  const authorization=`WECHATPAY2-SHA256-RSA2048 mchid="${this.options.merchantId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${this.options.certificateSerial}",signature="${this.signature(`${method}\n${path}\n${timestamp}\n${nonce}\n${raw}\n`)}"`;
  let response:Response,bytes:Buffer;
  try {response=await(this.options.request||fetch)('https://api.mch.weixin.qq.com'+path,{method,headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json'},body:body===undefined?undefined:raw,redirect:'error',signal:AbortSignal.timeout(8000)});bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>1048576)throw new Error();}catch{throw new BusinessError('WECHAT_PAYMENT_UNKNOWN','微信支付响应未确认，请查询原支付',503);}
  // Even error bodies cannot establish financial facts before verification.
  this.verify(bytes,response.headers);
  let payload:unknown=null;try{if(bytes.length)payload=JSON.parse(bytes.toString('utf8'));}catch{throw new BusinessError('WECHAT_RESPONSE_INVALID','微信支付应答格式无效，请查询原支付',502);}
  return {status:response.status,body:payload};
 }
 pending(ctx:WechatPaymentContext,eventId:string,state:WechatObservation['state']='pending'):WechatObservation {
  return {eventId,attemptId:ctx.attempt.id,channel:'wechat',merchantReference:ctx.attempt.merchantReference,mode:'wechat',amountFen:ctx.attempt.amountFen,currency:'CNY',state,providerTransactionId:null,wechat:{...ctx.binding,outTradeNo:outTradeNo(ctx.attempt.id),payerHash:ctx.payerOpenid?createHash('sha256').update(ctx.payerOpenid).digest('hex'):null,tradeType:'JSAPI'}};
 }
 async create(ctx:WechatPaymentContext):Promise<WechatObservation> {
  if(!ctx.payerOpenid) return this.pending(ctx,'wechat:awaiting-payer');
  const {status,body}=await this.call('POST','/v3/pay/partner/transactions/jsapi',{sp_appid:ctx.binding.spAppId,sp_mchid:ctx.binding.spMerchantId,sub_mchid:ctx.binding.subMerchantId,description:ctx.description.slice(0,120),out_trade_no:outTradeNo(ctx.attempt.id),time_expire:ctx.expiresAt.replace(/\.\d{3}Z$/,'Z'),notify_url:this.options.notifyUrl,amount:{total:Number(ctx.attempt.amountFen),currency:'CNY'},payer:{sp_openid:ctx.payerOpenid}});
  if(status!==200){if((body as {code?:string})?.code==='ORDERPAID')return this.query(ctx);throw new BusinessError('WECHAT_PREPAY_UNKNOWN','微信预支付尚未确认，请查原单后重试',503);}
  const parsed=z.object({prepay_id:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)}).safeParse(body);if(!parsed.success)throw new BusinessError('WECHAT_RESPONSE_INVALID','微信预支付应答无效',502);
  return {...this.pending(ctx,'wechat:prepay:'+parsed.data.prepay_id),prepayId:parsed.data.prepay_id};
 }
 private observation(body:unknown,eventId:string,ctx?:WechatPaymentContext):WechatObservation {
  const r=bindingSchema.safeParse(body);if(!r.success)throw new BusinessError('WECHAT_RESPONSE_INVALID','微信交易资料不完整，保留原单核实',502);const p=r.data;
  if(p.trade_state==='SUCCESS'&&(!p.transaction_id||!p.success_time||!p.payer||p.amount?.total===undefined))throw new BusinessError('WECHAT_RESPONSE_INVALID','微信成功交易缺少凭证资料',502);
  const state=p.trade_state==='SUCCESS'?'succeeded':p.trade_state==='CLOSED'?'closed':p.trade_state==='NOTPAY'||p.trade_state==='USERPAYING'?'pending':'unknown';
  return {canClose:p.trade_state==='NOTPAY',eventId,attemptId:ctx?.attempt.id||attemptId(p.out_trade_no),channel:'wechat',mode:'wechat',merchantReference:ctx?.attempt.merchantReference||'',amountFen:String(p.amount?.total??ctx?.attempt.amountFen),currency:p.amount?.currency||'CNY',state,providerTransactionId:p.transaction_id||null,...(p.success_time?{paidAt:new Date(p.success_time).toISOString()}:{}),wechat:{spAppId:p.sp_appid,spMerchantId:p.sp_mchid,subMerchantId:p.sub_mchid,outTradeNo:p.out_trade_no,payerHash:p.payer?createHash('sha256').update(p.payer.sp_openid).digest('hex'):null,tradeType:p.trade_type}};
 }
 async query(ctx:WechatPaymentContext):Promise<WechatObservation> {
  if(!ctx.payerOpenid)return this.pending(ctx,'wechat:unstarted');
  const path=`/v3/pay/partner/transactions/out-trade-no/${outTradeNo(ctx.attempt.id)}?sp_mchid=${encodeURIComponent(ctx.binding.spMerchantId)}&sub_mchid=${encodeURIComponent(ctx.binding.subMerchantId)}`,{status,body}=await this.call('GET',path);
  if(status!==200) return {...this.pending(ctx,'wechat:query-unknown','unknown'),...((body as {code?:string})?.code==='ORDER_NOT_EXIST'?{notCreated:true}:{})};
  return this.observation(body,'wechat:query:'+createHash('sha256').update(JSON.stringify(body)).digest('hex'),ctx);
 }
 async close(ctx:WechatPaymentContext):Promise<WechatObservation> {
  if(!ctx.payerOpenid)return {...this.pending(ctx,'wechat:close-unstarted','closed'),unstarted:true};
  const before=await this.query(ctx);if(before.state!=='pending'||!before.canClose||ctx.attempt.receiptId||before.amountFen!==ctx.attempt.amountFen||before.currency!=='CNY'||before.wechat.spAppId!==ctx.binding.spAppId||before.wechat.spMerchantId!==ctx.binding.spMerchantId||before.wechat.subMerchantId!==ctx.binding.subMerchantId||before.wechat.outTradeNo!==outTradeNo(ctx.attempt.id)||before.wechat.tradeType!=='JSAPI')return before;
  try{await this.call('POST',`/v3/pay/partner/transactions/out-trade-no/${outTradeNo(ctx.attempt.id)}/close`,{sp_mchid:ctx.binding.spMerchantId,sub_mchid:ctx.binding.subMerchantId});}catch{/* A close acknowledgement alone never releases the order. */}
  return this.query(ctx);
 }
 verifyCallback(raw:Buffer,headers:Headers):WechatObservation {
  this.verify(raw,headers);
  try{
   const n=z.object({id:z.string().min(1).max(100),event_type:z.literal('TRANSACTION.SUCCESS'),resource_type:z.literal('encrypt-resource'),resource:z.object({algorithm:z.literal('AEAD_AES_256_GCM'),original_type:z.literal('transaction'),ciphertext:z.string().min(24).max(1048576),associated_data:z.string().max(16).default(''),nonce:z.string().min(1).max(16)})}).parse(JSON.parse(raw.toString('utf8'))),encrypted=Buffer.from(n.resource.ciphertext,'base64'),decipher=createDecipheriv('aes-256-gcm',Buffer.from(this.options.apiV3Key),Buffer.from(n.resource.nonce));
   decipher.setAuthTag(encrypted.subarray(-16));decipher.setAAD(Buffer.from(n.resource.associated_data));
   const body=JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(0,-16)),decipher.final()]).toString('utf8'));
   if(body.trade_state!=='SUCCESS')throw new Error();return this.observation(body,'wechat:callback:'+n.id);
  }catch{throw new BusinessError('WECHAT_NOTIFICATION_INVALID','微信支付通知无法核验或解密',400);}
 }
 parameters(prepayId:string):WechatPaymentParameters {
  const timeStamp=String(Math.floor(this.now().getTime()/1000)),nonceStr=this.nonce(),value='prepay_id='+prepayId;
  return {appId:this.options.appId,timeStamp,nonceStr,package:value,signType:'RSA',paySign:this.signature(`${this.options.appId}\n${timeStamp}\n${nonceStr}\n${value}\n`)};
 }
 private refundBinding(ctx:WechatPaymentContext){const b=this.binding(ctx.attempt.merchantReference,ctx.attempt.storeId);if(b.spAppId!==ctx.binding.spAppId||b.spMerchantId!==ctx.binding.spMerchantId||b.subMerchantId!==ctx.binding.subMerchantId)throw new BusinessError('REFUND_BINDING_CHANGED','原微信收款商户材料不可用，请核实原路退款',409);}
 private refundObservation(body:unknown,r:RefundProviderRequest,ctx?:WechatPaymentContext):RefundObservation {
  const p=z.object({out_refund_no:z.string(),out_trade_no:z.string(),transaction_id:z.string(),refund_id:z.string().min(1),status:z.enum(['SUCCESS','CLOSED','PROCESSING','ABNORMAL']),success_time:z.iso.datetime({offset:true}).optional(),sub_mchid:z.string().optional(),mchid:z.string().optional(),amount:z.object({refund:z.number().int().positive(),total:z.number().int().positive(),currency:z.literal('CNY')})}).parse(body);
  if(p.out_refund_no!==outTradeNo(r.id)||p.transaction_id!==r.transactionId||String(p.amount.refund)!==r.amountFen||String(p.amount.total)!==r.totalFen||ctx&&(p.out_trade_no!==outTradeNo(ctx.attempt.id)||p.sub_mchid!==undefined&&p.sub_mchid!==ctx.binding.subMerchantId||p.mchid!==undefined&&p.mchid!==ctx.binding.spMerchantId)||p.status==='SUCCESS'&&!p.success_time)throw new BusinessError('REFUND_RESPONSE_MISMATCH','微信退款与原交易、金额或商户不符，保留未决',502);
  return {itemId:r.id,channel:'wechat',state:p.status==='SUCCESS'?'succeeded':p.status==='PROCESSING'?'pending':p.status==='CLOSED'?'failed':'manual_attention',outRefundNo:p.out_refund_no,outTradeNo:p.out_trade_no,transactionId:p.transaction_id,amountFen:String(p.amount.refund),totalFen:String(p.amount.total),providerRefundId:p.refund_id,rawState:p.status,message:({SUCCESS:'微信确认本笔原路退款已退妥',PROCESSING:'微信退款仍在处理中，请等待可信结果',CLOSED:'微信确认原退款已关闭，请保留原号核实后续处理',ABNORMAL:'微信原路退款异常，请保留原退款号并核实人工处理凭据'})[p.status],...(p.success_time?{refundAt:new Date(p.success_time).toISOString()}:{}),merchantId:ctx?.binding.spMerchantId||p.mchid,subMerchantId:ctx?.binding.subMerchantId||p.sub_mchid};
 }
 async refund(ctx:WechatPaymentContext,r:RefundProviderRequest):Promise<RefundObservation>{
  this.refundBinding(ctx);const {status,body}=await this.call('POST','/v3/refund/domestic/refunds',{sub_mchid:ctx.binding.subMerchantId,transaction_id:r.transactionId,out_refund_no:outTradeNo(r.id),reason:[...r.reason].slice(0,24).join(''),notify_url:this.options.notifyUrl.replace(/\/callback$/,'/refund-callback'),amount:{refund:Number(r.amountFen),total:Number(r.totalFen),currency:'CNY'}});
  if(status!==200)throw new BusinessError('REFUND_REQUEST_UNKNOWN','微信退款申请未确认，请查询原退款号',503);const e=this.refundObservation(body,r,ctx);return {...e,state:e.state==='succeeded'?'pending':e.state,message:'退款申请已受理，等待查询或可信通知确认最终结果'};
 }
 async queryRefund(ctx:WechatPaymentContext,r:RefundProviderRequest):Promise<RefundObservation>{
  this.refundBinding(ctx);const {status,body}=await this.call('GET',`/v3/refund/domestic/refunds/${outTradeNo(r.id)}?sub_mchid=${encodeURIComponent(ctx.binding.subMerchantId)}`);
  if(status!==200){if(status===404&&(body as {code?:string})?.code==='RESOURCE_NOT_EXISTS')return {itemId:r.id,channel:'wechat',state:'unknown',outRefundNo:outTradeNo(r.id),outTradeNo:outTradeNo(ctx.attempt.id),transactionId:r.transactionId,amountFen:r.amountFen,totalFen:r.totalFen,providerRefundId:null,rawState:'NOT_FOUND',message:'原退款号尚未查询到，可按原号重试',notFound:true};throw new BusinessError('REFUND_QUERY_UNKNOWN','微信退款查询未确认，请保留原退款号',503);}return this.refundObservation(body,r,ctx);
 }
 verifyRefundCallback(raw:Buffer,headers:Headers){
  this.verify(raw,headers);try{const n=z.object({id:z.string(),event_type:z.enum(['REFUND.SUCCESS','REFUND.ABNORMAL','REFUND.CLOSED']),resource_type:z.literal('encrypt-resource'),resource:z.object({algorithm:z.literal('AEAD_AES_256_GCM'),ciphertext:z.string(),nonce:z.string(),associated_data:z.string().default('')})}).parse(JSON.parse(raw.toString('utf8'))),encrypted=Buffer.from(n.resource.ciphertext,'base64'),d=createDecipheriv('aes-256-gcm',Buffer.from(this.options.apiV3Key),Buffer.from(n.resource.nonce));d.setAuthTag(encrypted.subarray(-16));d.setAAD(Buffer.from(n.resource.associated_data));const body=JSON.parse(Buffer.concat([d.update(encrypted.subarray(0,-16)),d.final()]).toString('utf8'));if(body.refund_status!==n.event_type.slice(7)||!/^[a-f0-9]{32}$/.test(body.out_refund_no))throw new Error();return {itemId:attemptId(body.out_refund_no),body:{...body,status:body.refund_status},eventId:n.id};}catch{throw new BusinessError('REFUND_NOTIFICATION_INVALID','微信退款通知无法解密或绑定',400);}
 }
 refundCallbackObservation(body:unknown,r:RefundProviderRequest,ctx:WechatPaymentContext){const b=body as {mchid?:string;sub_mchid?:string};if(b.mchid!==ctx.binding.spMerchantId||b.sub_mchid!==ctx.binding.subMerchantId)throw new BusinessError('REFUND_RESPONSE_MISMATCH','微信退款通知商户不符',400);return this.refundObservation(body,r,ctx);}
}
