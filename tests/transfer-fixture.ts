import {randomUUID} from 'node:crypto';
import type {Database} from '@salon/db';
import {BenefitTransfers,StoredValueConsumption,PunchCards,type Onboarding} from '@salon/business';
import type {PublishSubjectInput} from '@salon/contracts';
import {purchaseFixture} from './channel-purchases-fixture';
export const transferEvidence={identityEvidence:'已核验转出方与接收方本人原会员卡及身份资料',consentEvidence:'双方阅读原约定及当前履约主体，同意整份剩余权益转让',noticeEvidence:'双方已电话并书面通知转让内容及退款须另行核验路径',bothVerified:true as const,bothAccepted:true as const,bothNotified:true as const};
export const handoverEvidence={receivingEntity:'新主体独立收款账户待渠道重新核验',debtBearer:'新经营主体承接经逐份确认的会员债务',verificationEvidence:'核验原新营业资料、收款主体及独立债务承接协议原件',noticePlan:'逐一通知持有人核验告知、同意或退款，未完成者继续保留原责任与联系',refundArrangement:'未同意转移的权益保留原约定和退款请求，由原责任方逐案处理',entitiesVerified:true as const};
export function verifiedSubjectChangeFixture(db:Database,onboarding:Onboarding,encryptionKey:string,admin:string,storeId:string,b:PublishSubjectInput){return new BenefitTransfers({db,onboarding,encryptionKey}).publishSubject(admin,storeId,{...b,...handoverEvidence});}
export async function transferFixture(db:Database,key:string,admin:string,kind:'stored_value'|'punch_card'='stored_value',identity?:string,storeName?:string){
 const s=await purchaseFixture(db,key,admin,'alipay',kind,{storeName:storeName||'T28权益转让验收店'+(identity||randomUUID().slice(0,6)),identity,configure:false,price:kind==='stored_value'?'10000':'100',bonus:'2000'});
 const reserve=await s.topups.reserve(s.owner,s.store.id,s.p.id,{requestId:randomUUID(),snapshotHash:s.p.snapshotHash});const paid=await s.topups.receive(s.owner,s.store.id,reserve.id,{requestId:randomUUID(),amountFen:s.offer.priceFen,cashReceived:true,receivedAt:new Date().toISOString()});
 const toMember=await s.members.create(s.owner,s.store.id,{requestId:randomUUID(),displayName:'受让会员李四',phone:'13800000008'},true),toIdentity='t28-recipient-'+randomUUID(),toCustomer=(await s.onboarding.loginCustomer(toIdentity)).token;
 await s.members.enterStore(toCustomer,{requestId:randomUUID(),storeId:s.store.id});const claim=await s.members.requestClaim(toCustomer,s.store.id,{requestId:randomUUID(),memberNo:toMember.memberNo});await s.members.decideClaim(s.owner,s.store.id,claim.id,{requestId:randomUUID(),outcome:'approved',memberId:toMember.id,verificationCode:claim.verificationCode!,identityVerified:true,reason:'核验接收方本人、原会员号及申请核验码'});
 const transfers=new BenefitTransfers({db,onboarding:s.onboarding,encryptionKey:key}),value=new StoredValueConsumption({db,onboarding:s.onboarding,encryptionKey:key}),cards=new PunchCards({db,onboarding:s.onboarding,encryptionKey:key});
 const staff=await s.orders.saveServiceStaff(s.owner,s.store.id,{requestId:randomUUID(),staffId:randomUUID(),expectedVersion:0,name:'转让消费服务人员',active:true});
 const order=()=>s.orders.createWalkIn(s.owner,s.store.id,{requestId:randomUUID(),serviceStaffId:staff.id,items:[{serviceId:s.service.id,serviceVersion:s.service.version,quantity:1}]});
 return {...s,transfers,value,cards,toMember,toCustomer,toIdentity,lotId:paid.result!.id,order};
}
