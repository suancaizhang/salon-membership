import {generateKeyPairSync,sign,verify,randomBytes} from 'node:crypto';
import {AlipayPay,type AlipayOptions} from '@salon/business';
// Independent protocol peer: never use the application's canonicalizer to
// approve its own requests or generate notifications it will then verify.
function protocolMessage(params:Record<string,string>,notification=false){const fields:string[]=[];for(const key of Object.keys(params).sort()){if(key==='sign'||notification&&key==='sign_type'||!params[key])continue;fields.push(key+'='+params[key]);}return fields.join('&');}
const merchant=generateKeyPairSync('rsa',{modulusLength:2048}),platform=generateKeyPairSync('rsa',{modulusLength:2048});
export class AlipayProtocolFixture {
 readonly appId='2026000000000017';readonly sellerId:string;readonly token='test-'+randomBytes(20).toString('hex');
 constructor(sellerId='2088000000000017'){this.sellerId=sellerId;}
 readonly requests:{method:string;params:Record<string,string>;biz:Record<string,unknown>}[]=[];
 readonly orders=new Map<string,Record<string,unknown>>();
 readonly refunds=new Map<string,Record<string,unknown>>();
 refundBehavior:'success'|'processing'|'lost_success'|'failure'='success';refundOverride?:Record<string,unknown>;
 createBehavior:'pending'|'paid_timeout'|'pending_timeout'|'callback_first'='pending';
 unreachable=false;badSignature=false;closeUnknown=false;loseQueriesAfterCreate=false;queryOverride?:Record<string,unknown>;onSuccess?:(raw:Buffer)=>Promise<void>;
 options(storeId:string):AlipayOptions{return {appId:this.appId,privateKey:merchant.privateKey.export({type:'pkcs8',format:'pem'}).toString(),alipayPublicKeys:[platform.publicKey.export({type:'spki',format:'pem'}).toString()],notifyUrl:'https://salon.example/api/payments/alipay/callback',profiles:[{reference:'ALI-pilot',storeId,sellerId:this.sellerId,appAuthToken:this.token}],request:this.request};}
 gateway(storeId:string){return new AlipayPay(this.options(storeId));}
 envelope(method:string,node:string){return '{"'+method.replaceAll('.','_')+'_response":'+node+',"sign":'+JSON.stringify(this.badSignature?randomBytes(256).toString('base64'):sign('RSA-SHA256',Buffer.from(node),platform.privateKey).toString('base64'))+'}';}
 private response(method:string,body:Record<string,unknown>){return new Response(this.envelope(method,JSON.stringify(body,null,1)),{status:200,headers:{'content-type':'application/json'}});}
 request:typeof fetch=async(input,init)=>{
  if(this.unreachable)throw new Error('fixture unreachable');if(String(input)!=='https://openapi.alipay.com/gateway.do'||init?.method!=='POST')throw new Error('unexpected gateway');const params=Object.fromEntries(new URLSearchParams(String(init.body))),method=params.method;
  if(params.app_id!==this.appId||params.app_auth_token!==this.token||params.sign_type!=='RSA2'||!verify('RSA-SHA256',Buffer.from(protocolMessage(params)),merchant.publicKey,Buffer.from(params.sign,'base64')))throw new Error('invalid signed request');
  const biz=JSON.parse(params.biz_content);this.requests.push({method,params,biz});const id=biz.out_trade_no;let order=this.orders.get(id);
  if(method==='alipay.trade.refund'||method==='alipay.trade.fastpay.refund.query'){
   const refundId=biz.out_request_no;let refund=this.refunds.get(refundId);order=[...this.orders.values()].find(o=>o.trade_no===biz.trade_no);
   if(!order)throw new Error('refund original transaction missing');
   if(method==='alipay.trade.refund'&&!refund){if(this.refundBehavior==='failure')return this.response(method,{code:'40004',sub_code:'ACQ.SELLER_BALANCE_NOT_ENOUGH'});refund={trade_no:biz.trade_no,out_trade_no:order.out_trade_no,out_request_no:refundId,refund_fee:biz.refund_amount,refund_amount:biz.refund_amount,total_amount:order.total_amount,seller_id:this.sellerId,app_id:this.appId,gmt_refund_pay:new Date(Date.now()+8*3600000).toISOString().slice(0,19).replace('T',' '),refund_status:this.refundBehavior==='processing'?'REFUND_PROCESSING':'REFUND_SUCCESS'};this.refunds.set(refundId,refund);if(this.refundBehavior==='lost_success')throw new Error('refund committed response lost');}
   return this.response(method,refund?{code:'10000',...refund,fund_change:method==='alipay.trade.refund'&&refund.refund_status==='REFUND_SUCCESS'?'Y':'N',...this.refundOverride}:{code:'40004',sub_code:'ACQ.REFUND_NOT_EXIST'});
  }
  if(method==='alipay.trade.precreate'){
   if(biz.seller_id!==this.sellerId||params.notify_url!=='https://salon.example/api/payments/alipay/callback')throw new Error('bad merchant binding');
   if(!order){order={out_trade_no:id,total_amount:biz.total_amount,trade_status:'QR_ONLY'};this.orders.set(id,order);}
   if(this.createBehavior==='paid_timeout'||this.createBehavior==='callback_first'){this.succeed(id);if(this.createBehavior==='callback_first')await this.onSuccess?.(this.notification(id));}
   if(this.createBehavior.endsWith('timeout')){if(this.loseQueriesAfterCreate)this.unreachable=true;throw new Error('lost precreate response');}
   return this.response(method,{code:'10000',out_trade_no:id,qr_code:'https://qr.alipay.com/test'+id});
  }
  if(!order||order.trade_status==='QR_ONLY'){
   if(method==='alipay.trade.close'&&order&&!this.closeUnknown){order.trade_status='TRADE_CLOSED';return this.response(method,{code:'10000',out_trade_no:id,trade_no:'ALITXN'+id});}
   return this.response(method,{code:'40004',sub_code:'ACQ.TRADE_NOT_EXIST'});
  }
  if(method==='alipay.trade.close'){
   if(!this.closeUnknown&&order.trade_status==='WAIT_BUYER_PAY'){order.trade_status='TRADE_CLOSED';return this.response(method,{code:'10000',out_trade_no:id,trade_no:'ALITXN'+id});}
   return this.response(method,{code:'40004',sub_code:'ACQ.TRADE_STATUS_ERROR'});
  }
  return this.response(method,{code:'10000',...order,...this.queryOverride});
 };
 wait(id:string){this.orders.get(id)!.trade_status='WAIT_BUYER_PAY';}
 succeed(id:string){const o=this.orders.get(id);if(!o)throw new Error('missing fixture order');Object.assign(o,{trade_status:'TRADE_SUCCESS',trade_no:'ALITXN'+id,send_pay_date:new Date(Date.now()+8*3600000).toISOString().slice(0,19).replace('T',' ')});}
 signedForm(params:Record<string,string>){return Buffer.from(new URLSearchParams({...params,sign:sign('RSA-SHA256',Buffer.from(protocolMessage(params,true)),platform.privateKey).toString('base64')}).toString());}
 notification(id:string,override:Record<string,string>={},notifyId='notify-'+id){const o=this.orders.get(id)!;return this.signedForm({app_id:this.appId,seller_id:this.sellerId,charset:'utf-8',sign_type:'RSA2',notify_type:'trade_status_sync',notify_id:notifyId,out_trade_no:id,trade_no:String(o.trade_no||''),total_amount:String(o.total_amount),trade_status:String(o.trade_status),gmt_payment:String(o.send_pay_date||''),...override});}
}
