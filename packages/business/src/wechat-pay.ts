import {createDecipheriv,createHash,createPrivateKey,createPublicKey,randomBytes,sign,verify,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import type {PaymentAttempt,WechatBinding,WechatObservation,WechatPaymentParameters} from '@salon/contracts';
import {BusinessError} from './index';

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
}
