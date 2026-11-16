import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import type {Database} from '@salon/db';
import {Onboarding,Subscriptions,SubscriptionRefunds} from '@salon/business';
import {DevelopmentWechatLogin} from '../apps/api/src/wechat';
import {chinaDay,addDays} from '../packages/business/src/subscription-core';
export async function softwareRefundFixture(db:Database,key:string,admin:string,settings:{years?:number;paidDay?:string;trial?:boolean;unpaid?:boolean;name?:string;identity?:string}={}){
 const onboarding=new Onboarding({db,encryptionKey:key,wechat:new DevelopmentWechatLogin(),customerWechat:new DevelopmentWechatLogin('customer')}),sub=new Subscriptions({db,onboarding,encryptionKey:key}),refunds=new SubscriptionRefunds({db,onboarding,encryptionKey:key}),today=chinaDay(new Date()),paidDay=settings.paidDay||addDays(today,-60),years=settings.years||1;
 const store=await onboarding.createStore(admin,{requestId:randomUUID(),name:settings.name||'T26软件年费退款验收店',address:'西安市软件服务路26号',contactName:'店主',contactPhone:'13800000001'}),pool=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});try{await pool.query("UPDATE stores SET created_at=$2::date AT TIME ZONE 'Asia/Shanghai' WHERE id=$1",[store.id,paidDay<today?paidDay:today]);}finally{await pool.end();}
 const identity=settings.identity||'t26-'+randomUUID().replaceAll('-',''),owner=(await onboarding.loginMerchant(identity)).token;await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
 if(settings.trial)await sub.startTrial(admin,store.id,{requestId:randomUUID(),expectedVersion:0,activationDay:today,readinessVerified:true,evidence:'本地样本完成配置培训，明确今日开始试用'});
 const accountId=randomUUID(),account=(await sub.publishAccount(admin,{requestId:randomUUID(),accountId,expectedVersion:0,payeeName:'T26平台软件服务主体',method:'bank',reference:'T26-BANK-'+accountId,active:true,evidence:'原软件收款主体和银行账户核验，合成测试样本'})).find(a=>a.id===accountId)!;
 async function pay(extra:Record<string,unknown>={}){const b={accountId,accountVersion:account.version,years,amountFen:String(years*69900),receivedAt:paidDay+'T00:00:01+08:00',paymentReference:'T26-IN-'+randomUUID(),payerName:'原软件费实际付款人',source:'third_party_payment',proofReference:'原银行回单按软件订单编号独立核验留存',notes:'本地合成年费样本',...extra},p=await sub.previewPayment(admin,store.id,b);return sub.receive(admin,store.id,{...b,requestId:randomUUID(),previewHash:p.hash,fundsReceived:true,anniversaryAccepted:true});}
 const paid=settings.unpaid?await sub.get(owner,store.id,true):await pay();
 return {store,owner,identity,onboarding,sub,refunds,account,paid,today,pay,request:async()=>{const q=await refunds.quote(owner,store.id,true),input={requestId:randomUUID(),previewHash:q.hash,reason:'商家自愿提前终止软件服务，按原实付周期退费',consentEvidence:'已核对逐期计算和次日零时停止软件服务，原会员权益继续保留',merchantConfirmed:true};return (await refunds.request(owner,store.id,input)).items[0];}};
}
