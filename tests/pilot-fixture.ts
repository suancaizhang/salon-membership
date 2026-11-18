import {randomUUID} from 'node:crypto';
import type {Database} from '@salon/db';
import {PilotPrograms,Subscriptions,OrderAdjustments} from '@salon/business';
import {pilotGateCodes,type PilotView} from '@salon/contracts';
import {transferFixture} from './transfer-fixture';
import {chinaDay,addDays} from '../packages/business/src/subscription-core';
export const pilotEvidence='仅合成自动化验收材料，不代表真实门店、真实准入或实际付款';
export async function pilotFixture(db:Database,key:string,admin:string,identity?:string,liveEnabled=false){
 const s=await transferFixture(db,key,admin,'stored_value',identity,'T31首店演练验收店'+(identity||randomUUID().slice(0,6)));
 let clock=new Date();const pilots=new PilotPrograms({db,onboarding:s.onboarding,encryptionKey:key,now:()=>clock,liveEnabled});
 let view=await pilots.create(admin,s.store.id,{requestId:randomUUID(),expectedVersion:0,supportName:'合成支持人员',supportContact:'本地测试支持路径',supportHours:'周一至周日09:00至18:00',evidence:pilotEvidence});
 const command=(v:PilotView=view)=>({requestId:randomUUID(),expectedVersion:v.program!.version,evidence:pilotEvidence});
 async function ready(startDay=chinaDay(new Date())){
  clock=new Date(startDay+'T01:00:00+08:00');
  view=await pilots.action(s.owner,s.store.id,{...command(),action:'confirm'},'owner');
  for(const code of pilotGateCodes){view=await pilots.evidence(s.owner,s.store.id,{...command(),code,validThrough:addDays(chinaDay(clock),60)},'owner');const ev=view.gates.find(g=>g.code===code)!;view=await pilots.review(admin,s.store.id,{...command(),evidenceId:ev.id,outcome:'verified'});}
  view=await pilots.action(admin,s.store.id,{...command(),action:'start'},'platform');return view;
 }
 async function pay(source:'owner_payment'|'third_party_payment'='owner_payment'){
  const sub=new Subscriptions({db,onboarding:s.onboarding,encryptionKey:key}),accountId=randomUUID();
  const account=(await sub.publishAccount(admin,{requestId:randomUUID(),accountId,expectedVersion:0,payeeName:'T31 synthetic software payee',method:'bank',reference:'T31-'+randomUUID(),active:true,evidence:pilotEvidence})).find(a=>a.id===accountId)!;
  const body={years:1,amountFen:'69900',accountId:account.id,accountVersion:account.version,payerName:'Synthetic owner',source,paymentReference:'T31-'+randomUUID(),receivedAt:new Date().toISOString(),proofReference:pilotEvidence,notes:pilotEvidence};
  const preview=await sub.previewPayment(admin,s.store.id,body),paid=await sub.receive(admin,s.store.id,{...body,requestId:randomUUID(),previewHash:preview.hash,fundsReceived:true,anniversaryAccepted:true});
  view=await pilots.commercial(s.owner,s.store.id,{...command(),orderId:paid.orders.at(-1)!.id,quoteFen:'69900',paidByOwner:true});return paid;
 }

 async function consumption(memberId=s.member.id,customer=s.customer,day=chinaDay(new Date())){const o=await s.order();await new OrderAdjustments({db,onboarding:s.onboarding}).approvePrice(s.owner,s.store.id,o.id,{requestId:randomUUID(),expectedPricingVersion:1,amountFen:'100',reason:'仅合成试点消费样本，核验本次实际价格一元'});const p=await s.value.prepare(s.owner,s.store.id,o.id,{requestId:randomUUID(),memberId,expectedPricingVersion:2,serviceOccurredAt:day+'T09:00:00+08:00'});await s.value.confirm(customer,s.store.id,p.id,{requestId:randomUUID(),confirmationCode:p.confirmationCode!,snapshotHash:p.snapshotHash,accepted:true});return o.id;}
 async function addMember(){const m=await s.members.create(s.owner,s.store.id,{requestId:randomUUID(),displayName:'合成试点消费会员',phone:'13800000009'},true),customer=(await s.onboarding.loginCustomer('t31-'+randomUUID())).token;await s.members.enterStore(customer,{requestId:randomUUID(),storeId:s.store.id});const claim=await s.members.requestClaim(customer,s.store.id,{requestId:randomUUID(),memberNo:m.memberNo});await s.members.decideClaim(s.owner,s.store.id,claim.id,{requestId:randomUUID(),outcome:'approved',memberId:m.id,verificationCode:claim.verificationCode!,identityVerified:true,reason:pilotEvidence});const p=await s.purchases.createPurchase(s.owner,s.store.id,{requestId:randomUUID(),memberId:m.id,offerId:s.offer.id,offerVersion:1});await s.purchases.confirmCustomer(customer,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash,accepted:true});const r=await s.topups.reserve(s.owner,s.store.id,p.id,{requestId:randomUUID(),snapshotHash:p.snapshotHash});await s.topups.receive(s.owner,s.store.id,r.id,{requestId:randomUUID(),amountFen:s.offer.priceFen,cashReceived:true,receivedAt:new Date().toISOString()});return {id:m.id,customer};}
 return {...s,pilots,command,ready,pay,consumption,addMember,get view(){return view;},set view(v:PilotView){view=v;},setClock:(v:Date)=>{clock=v;},refresh:async()=>view=await pilots.get(admin,s.store.id,'platform')};
}
