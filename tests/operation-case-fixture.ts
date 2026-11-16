import {randomUUID} from 'node:crypto';
import type {Database} from '@salon/db';
import {Onboarding,MemberIdentity,StoreAccess,OperationCases,StoredValueConsumption,BenefitRefunds} from '@salon/business';
import {DevelopmentWechatLogin} from '../apps/api/src/wechat';
import {mixedFixture} from './mixed-fixture';
export async function operationCaseFixture(db:Database,key:string,admin:string,settings:{identity?:string;name?:string}={}){
 const onboarding=new Onboarding({db,encryptionKey:key,wechat:new DevelopmentWechatLogin(),customerWechat:new DevelopmentWechatLogin('customer')}),cases=new OperationCases({db,onboarding,encryptionKey:key});
 const store=await onboarding.createStore(admin,{requestId:randomUUID(),name:settings.name||'T27投诉与退款异常验收店',address:'西安市案件路27号',contactName:'店主',contactPhone:'13800000001'}),identity=settings.identity||'t27-'+randomUUID().replaceAll('-',''),owner=(await onboarding.loginMerchant(identity)).token;
 await onboarding.acceptOwnerInvitation(owner,(await onboarding.createOwnerInvitation(admin,store.id)).code);
 const customerIdentity='c27-'+randomUUID().replaceAll('-',''),customer=(await onboarding.loginCustomer(customerIdentity)).token;await new MemberIdentity({db,onboarding,encryptionKey:key}).enterStore(customer,{requestId:randomUUID(),storeId:store.id});
 const access=new StoreAccess({db,onboarding}),cashier=(await onboarding.loginMerchant(randomUUID())).token;await access.acceptCashier(cashier,(await access.inviteCashier(owner,store.id)).code);
 const input={requestId:randomUUID(),kind:'complaint',title:'核实原服务与退款处理',description:'顾客提交原服务争议，请门店核实凭据并正式回应',sourceKind:'none',sourceId:null};
 return {onboarding,cases,store,owner,customer,cashier,identity,customerIdentity,input,create:(client:'customer'|'owner'='customer')=>cases.create(client==='customer'?customer:owner,store.id,{...input,requestId:randomUUID()},client)};
}
export async function operationCorrectionFixture(db:Database,key:string,admin:string){
 const s=await mixedFixture(db,key,admin,'cash',{storeName:'T27错账更正浏览器验收店',identity:'t27-browser-correction',principal:'10000',bonus:'2000',total:'2000'}),stored=new StoredValueConsumption({db,onboarding:s.onboarding,encryptionKey:key}),cases=new OperationCases({db,onboarding:s.onboarding,encryptionKey:key});
 async function consume(o:typeof s.o){const p=await stored.prepare(s.owner,s.store.id,o.id,{requestId:randomUUID(),memberId:s.member.id,expectedPricingVersion:o.pricingVersion,serviceOccurredAt:new Date().toISOString()});await stored.confirm(s.customer,s.store.id,p.id,{requestId:randomUUID(),confirmationCode:p.confirmationCode!,snapshotHash:p.snapshotHash,accepted:true});return p;}
 const first=await consume(s.o),later=await s.order('1200');await consume(later);
 let c=await cases.create(s.owner,s.store.id,{requestId:randomUUID(),kind:'ledger_correction',title:'原服务错账与后续消费核验',description:'保留后续消费，按原消费恢复并由本人确认新交易后核验关联',sourceKind:'order',sourceId:s.o.id},'owner');
 c=await cases.event(s.owner,s.store.id,c.id,{requestId:randomUUID(),expectedVersion:1,action:'reply',message:'店主已正式回应，核对原错账以及后续实际消费记录',evidence:'本人原服务说明、后续消费凭据及处理依据均已核验'},'owner');
 const refunds=new BenefitRefunds({db,onboarding:s.onboarding}),r=await refunds.create(s.owner,s.store.id,first.id,{requestId:randomUUID(),kind:'stored_value',amountFen:'2000',reason:'原消费金额误记，保留后来消费记录核对更正',evidence:'已核验本人、原服务凭据及后续消费，按原分摊恢复',ownershipVerified:true});await refunds.complete(s.owner,s.store.id,r.id,{requestId:randomUUID(),snapshotHash:r.snapshotHash,noCashRefund:true});const replacement=await s.order('1800');await consume(replacement);
 return {storeId:s.store.id,storeName:s.store.name,ownerIdentity:s.ownerIdentity,caseId:c.id,reversalId:r.id,replacementId:replacement.id,laterOrderId:later.id};
}
