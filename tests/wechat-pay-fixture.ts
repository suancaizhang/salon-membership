import {createCipheriv,generateKeyPairSync,randomBytes,sign,verify} from 'node:crypto';
import {WechatPay,type WechatPayOptions} from '@salon/business';
const merchant=generateKeyPairSync('rsa',{modulusLength:2048}),platform=generateKeyPairSync('rsa',{modulusLength:2048});
export const wechatTestAppId='wx1234567890abcdef';
export class WechatProtocolFixture {
 readonly apiV3Key=randomBytes(16).toString('hex');
 readonly platformId='PUB_KEY_ID_T16_TEST';
 readonly requests:{method:string;path:string;body:Record<string,unknown>|null}[]=[];
 readonly orders=new Map<string,Record<string,unknown>>();
 readonly refunds=new Map<string,Record<string,unknown>>();
 refundBehavior:'success'|'processing'|'lost_success'|'abnormal'='success';refundOverride?:Record<string,unknown>;
 createBehavior:'pending'|'paid_timeout'|'pending_timeout'|'callback_first'='pending';
 unreachable=false;badSignature=false;closeUnknown=false;onSuccess?:(notice:{raw:Buffer;headers:Headers})=>Promise<void>;
 loseQueriesAfterCreate=false;
 queryOverride?:Record<string,unknown>;
 options(storeId:string):WechatPayOptions {return {appId:wechatTestAppId,merchantId:'1900000100',certificateSerial:'TEST_CERT_16',privateKey:merchant.privateKey.export({type:'pkcs8',format:'pem'}).toString(),apiV3Key:this.apiV3Key,verificationKeys:{[this.platformId]:platform.publicKey.export({type:'spki',format:'pem'}).toString()},notifyUrl:'https://salon.example/api/payments/wechat/callback',profiles:[{reference:'WX-pilot',storeId,subMerchantId:'1900000200'}],request:this.request};}
 gateway(storeId:string){return new WechatPay(this.options(storeId));}
 signed(raw:Buffer,timestamp=String(Math.floor(Date.now()/1000)),serial=this.platformId) {const nonce=randomBytes(12).toString('hex');return new Headers({'wechatpay-serial':serial,'wechatpay-timestamp':timestamp,'wechatpay-nonce':nonce,'wechatpay-signature':sign('RSA-SHA256',Buffer.concat([Buffer.from(timestamp+'\n'+nonce+'\n'),raw,Buffer.from('\n')]),platform.privateKey).toString('base64')});}
 private response(status:number,body:unknown){const raw=Buffer.from(body===null?'':JSON.stringify(body)),headers=this.signed(raw);headers.set('content-type','application/json');if(this.badSignature)headers.set('wechatpay-signature',randomBytes(256).toString('base64'));return new Response(body===null?null:raw,{status,headers});}
 request:typeof fetch=async(input,init)=>{
  if(this.unreachable)throw new Error('network unavailable');const url=new URL(String(input)),method=init?.method||'GET',headers=new Headers(init?.headers),auth=headers.get('authorization')||'',raw=String(init?.body||'');
  if(url.origin!=='https://api.mch.weixin.qq.com')throw new Error('unexpected origin');
  const fields=Object.fromEntries([...auth.matchAll(/(mchid|nonce_str|timestamp|serial_no|signature)="([^"]+)"/g)].map(m=>[m[1],m[2]]));
  if(!auth.startsWith('WECHATPAY2-SHA256-RSA2048 ')||fields.mchid!=='1900000100'||fields.serial_no!=='TEST_CERT_16'||!verify('RSA-SHA256',Buffer.from(`${method}\n${url.pathname+url.search}\n${fields.timestamp}\n${fields.nonce_str}\n${raw}\n`),merchant.publicKey,Buffer.from(fields.signature||'','base64')))throw new Error('bad request signature');
  const body=raw?JSON.parse(raw):null;this.requests.push({method,path:url.pathname+url.search,body});
  if(url.pathname.startsWith('/v3/refund/domestic/refunds')){
   const id=method==='POST'?body.out_refund_no:url.pathname.split('/').at(-1);let refund=this.refunds.get(id);
   if(method==='POST'&&!refund){const order=[...this.orders.values()].find(o=>o.transaction_id===body.transaction_id);if(!order||body.sub_mchid!==order.sub_mchid||body.amount.total!==(order.amount as {total:number}).total||body.amount.refund>body.amount.total)throw new Error('refund original binding');refund={out_refund_no:id,out_trade_no:order.out_trade_no,transaction_id:body.transaction_id,refund_id:'WXRF'+id,sub_mchid:body.sub_mchid,mchid:'1900000100',amount:body.amount,status:this.refundBehavior==='abnormal'?'ABNORMAL':this.refundBehavior==='processing'?'PROCESSING':'SUCCESS',success_time:new Date().toISOString()};this.refunds.set(id,refund);if(this.refundBehavior==='lost_success')throw new Error('refund response lost after commit');}
   return refund?this.response(200,{...refund,...this.refundOverride}):this.response(404,{code:'RESOURCE_NOT_EXISTS'});
  }
  if(method==='POST'&&url.pathname.endsWith('/jsapi')){
   const id=body.out_trade_no as string;let order=this.orders.get(id);
   if(!order){order={...body,trade_type:'JSAPI',trade_state:'NOTPAY'} as Record<string,unknown>;this.orders.set(id,order);}
   if(this.createBehavior==='paid_timeout'||this.createBehavior==='callback_first'){this.succeed(id);if(this.createBehavior==='callback_first')await this.onSuccess?.(this.notification(id));}
   if(this.createBehavior==='paid_timeout'||this.createBehavior==='pending_timeout'){if(this.loseQueriesAfterCreate)this.unreachable=true;throw new Error('response lost after provider commit');}
   return this.response(200,{prepay_id:'wx_'+id});
  }
  const id=url.pathname.split('/')[6],order=this.orders.get(id);
  if(!order)return this.response(404,{code:'ORDER_NOT_EXIST'});
  if(method==='POST'&&url.pathname.endsWith('/close')){if(!this.closeUnknown&&order.trade_state!=='SUCCESS')order.trade_state='CLOSED';return this.response(204,null);}
  return this.response(200,{...order,...this.queryOverride});
 };
 succeed(id:string){const order=this.orders.get(id);if(!order)throw new Error('missing provider order');Object.assign(order,{trade_state:'SUCCESS',transaction_id:'WXTXN'+id,success_time:new Date().toISOString()});}
 notification(id:string,override:Record<string,unknown>={},eventId='notice-'+id,aad:string|null='transaction'){
  const body={...this.orders.get(id),...override},nonce=randomBytes(6).toString('hex'),associated_data=aad||'',cipher=createCipheriv('aes-256-gcm',Buffer.from(this.apiV3Key),Buffer.from(nonce));cipher.setAAD(Buffer.from(associated_data));
  const ciphertext=Buffer.concat([cipher.update(Buffer.from(JSON.stringify(body))),cipher.final(),cipher.getAuthTag()]).toString('base64'),raw=Buffer.from(JSON.stringify({id:eventId,event_type:'TRANSACTION.SUCCESS',resource_type:'encrypt-resource',resource:{algorithm:'AEAD_AES_256_GCM',original_type:'transaction',ciphertext,nonce,...(aad===null?{}:{associated_data})}}));return {raw,headers:this.signed(raw)};
 }
 verifyParameters(p:{appId:string;timeStamp:string;nonceStr:string;package:string;paySign:string}) {return verify('RSA-SHA256',Buffer.from(`${p.appId}\n${p.timeStamp}\n${p.nonceStr}\n${p.package}\n`),merchant.publicKey,Buffer.from(p.paySign,'base64'));}
 refundNotification(id:string,override:Record<string,unknown>={}){const r=this.refunds.get(id);if(!r)throw new Error('missing refund');const body={...r,refund_status:r.status,...override},nonce=randomBytes(6).toString('hex'),associated_data='refund',cipher=createCipheriv('aes-256-gcm',Buffer.from(this.apiV3Key),Buffer.from(nonce));cipher.setAAD(Buffer.from(associated_data));const ciphertext=Buffer.concat([cipher.update(Buffer.from(JSON.stringify(body))),cipher.final(),cipher.getAuthTag()]).toString('base64'),raw=Buffer.from(JSON.stringify({id:'refund-'+id,event_type:'REFUND.'+body.refund_status,resource_type:'encrypt-resource',resource:{algorithm:'AEAD_AES_256_GCM',original_type:'refund',ciphertext,nonce,associated_data}}));return {raw,headers:this.signed(raw)};}
}
