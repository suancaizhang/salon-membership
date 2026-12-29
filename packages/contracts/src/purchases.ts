import { z } from 'zod';

export const publishSubjectInput=z.object({requestId:z.uuid(),expectedVersion:z.int().min(0),legalName:z.string().trim().min(2).max(100),registrationNo:z.string().trim().min(4).max(40),businessAddress:z.string().trim().min(4).max(200)}).strict();
export type PublishSubjectInput=z.infer<typeof publishSubjectInput>;
export interface StoreSubject {version:number;storeName:string;legalName:string;registrationNo:string;businessAddress:string}
const fen=z.string().regex(/^(0|[1-9]\d{0,8})$/);
const offerPriceFen = z.string().regex(/^[1-9]\d{0,5}$/)
  .pipe(z.string().refine(value => BigInt(value) <= 100000n, '单笔实付不得超过1000元'));
export const publishOfferInput=z.object({requestId:z.uuid(),offerId:z.uuid(),expectedVersion:z.int().min(0),subjectVersion:z.int().min(1),name:z.string().trim().min(2).max(80),kind:z.enum(['stored_value','punch_card']),priceFen:offerPriceFen,bonusFen:fen,totalUses:z.int().min(1).max(10000).nullable(),services:z.array(z.object({serviceId:z.uuid(),serviceVersion:z.int().min(1)}).strict()).min(1).max(50),refundRule:z.string().trim().min(8).max(1500),agreementText:z.string().trim().min(4).max(1500),active:z.boolean()}).strict().superRefine((value,ctx)=>{
  if(value.kind==='punch_card'&&(value.services.length!==1||value.totalUses===null||value.bonusFen!=='0'))ctx.addIssue({code:'custom',message:'次卡只对应一个服务和明确整数次数，不另设赠额'});
  if(value.kind==='stored_value'&&value.totalUses!==null)ctx.addIssue({code:'custom',message:'储值套餐不设置核销次数'});
  if(new Set(value.services.map(s=>s.serviceId)).size!==value.services.length)ctx.addIssue({code:'custom',message:'适用服务不可重复'});
});
export type PublishOfferInput=z.infer<typeof publishOfferInput>;
export interface OfferService {serviceId:string;serviceVersion:number;name:string;priceFen:string}
export interface OfferVersion {id:string;version:number;subjectVersion:number;name:string;kind:'stored_value'|'punch_card';priceFen:string;bonusFen:string;totalUses:number|null;services:OfferService[];refundRule:string;agreementText:string;deductionRule:string;refundCalculationRule:string;noAutomaticExpiry:true;active:boolean}
export interface OfferCatalog {subject:StoreSubject|null;offers:OfferVersion[];services:{id:string;version:number;name:string;priceFen:string;active:boolean}[]}
export const createPurchaseInput=z.object({requestId:z.uuid(),memberId:z.uuid(),offerId:z.uuid(),offerVersion:z.int().min(1)}).strict();
export type CreatePurchaseInput=z.infer<typeof createPurchaseInput>;
export const confirmPurchaseInput=z.object({requestId:z.uuid(),snapshotHash:z.string().regex(/^[a-f0-9]{64}$/),accepted:z.literal(true)}).strict();
export type ConfirmPurchaseInput=z.infer<typeof confirmPurchaseInput>;
export const confirmOfflinePurchaseInput=z.object({requestId:z.uuid(),snapshotHash:z.string().regex(/^[a-f0-9]{64}$/),identityVerified:z.literal(true),customerAccepted:z.literal(true),evidence:z.string().trim().min(8).max(500)}).strict();
export type ConfirmOfflinePurchaseInput=z.infer<typeof confirmOfflinePurchaseInput>;
export interface PurchaseVoucher {id:string;number:string;storeId:string;memberId:string;memberNo:string;memberName:string;createdAt:string;status:'awaiting_confirmation'|'agreement_confirmed';snapshotHash:string;snapshot:{subject:StoreSubject;offer:OfferVersion};confirmation:{mode:'online'|'offline';evidence:string;confirmedAt:string}|null}
export interface PurchaseList {items:PurchaseVoucher[];hasMore:boolean;limit:number}
