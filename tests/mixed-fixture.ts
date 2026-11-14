import {randomUUID} from 'node:crypto';
import type {Database} from '@salon/db';
import {MixedSettlements,OrderAdjustments} from '@salon/business';
import type {SupplementMethod} from '@salon/contracts';
import {purchaseFixture} from './channel-purchases-fixture';
export async function mixedFixture(db:Database,key:string,admin:string,method:SupplementMethod='cash',settings:{storeName?:string;principal?:string;bonus?:string;total?:string;identity?:string;reference?:string;subMerchantId?:string;sellerId?:string}={}){
 const s=await purchaseFixture(db,key,admin,method==='wechat'?'wechat':'alipay','stored_value',{storeName:settings.storeName||'T19'+({cash:'现金',external:'外部',wechat:'微信',alipay:'支付宝'}[method])+'混合结算协议测试店',configure:false,price:settings.principal||'5000',bonus:settings.bonus||'0',offerName:'本店适用储值',identity:settings.identity,reference:settings.reference,subMerchantId:settings.subMerchantId,sellerId:settings.sellerId});
 const reservation=await s.topups.reserve(s.owner,s.store.id,s.p.id,{requestId:randomUUID(),snapshotHash:s.p.snapshotHash});const r=await s.topups.receive(s.owner,s.store.id,reservation.id,{requestId:randomUUID(),amountFen:s.offer.priceFen,cashReceived:true,receivedAt:new Date().toISOString()});
 if(method==='wechat'||method==='alipay')await s.payments.configure(admin,s.store.id,{...s.config,requestId:randomUUID(),purpose:'service',prepayVerified:undefined});
 const staff=await s.orders.saveServiceStaff(s.owner,s.store.id,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'补款服务师傅',active:true});
 async function order(total=settings.total||'8000'){const o=await s.orders.createWalkIn(s.owner,s.store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:s.service.id,serviceVersion:1,quantity:1}]});await new OrderAdjustments({db,onboarding:s.onboarding}).approvePrice(s.owner,s.store.id,o.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:total,reason:'核对本次原服务完整应付金额'});return s.orders.getOrder(s.owner,s.store.id,o.id);}
 const o=await order(),mixed=new MixedSettlements({db,onboarding:s.onboarding,encryptionKey:key,payments:s.payments}),input={requestId:randomUUID(),memberId:s.member.id,expectedPricingVersion:o.pricingVersion,serviceOccurredAt:new Date().toISOString(),method};
 return {...s,mixed,order,o,lotId:r.result!.id,input,prepare:()=>mixed.prepare(s.owner,s.store.id,o.id,input)};
}
