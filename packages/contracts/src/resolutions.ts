import {z} from 'zod';
import type {PaymentAttempt} from './payments';
import type {MixedSettlement} from './mixed';
import type {PurchaseVoucher} from './purchases';
export const resolutionInput=z.object({requestId:z.uuid(),action:z.enum(['abandon','switch']),method:z.enum(['wechat','alipay','cash','external']).optional(),verifiedNoManualFunds:z.literal(true),reason:z.string().trim().min(8).max(500)}).strict().superRefine((v,c)=>{
 if((v.action==='switch')!==!!v.method)c.addIssue({code:'custom',message:'切换须选择一种方式；放弃不能附带新方式',path:['method']});
});
export const fundCaseInput=z.object({requestId:z.uuid(),expectedVersion:z.int().min(0),status:z.enum(['reviewing','refund_pending','manual_attention']),evidence:z.string().trim().min(8).max(500)}).strict();
export const abandonDraftInput=z.object({requestId:z.uuid(),expectedPricingVersion:z.int().positive(),verifiedNoManualFunds:z.literal(true),reason:z.string().trim().min(8).max(500)}).strict();
export type ResolutionInput=z.infer<typeof resolutionInput>;
export type FundCaseInput=z.infer<typeof fundCaseInput>;
export interface FundCaseEvent {version:number;status:FundCaseInput['status'];evidence:string;recordedAt:string;recordedBy:string}
export interface PaymentFund {refundedFen?:string;outstandingFen?:string;id:string;attemptId:string;channel:'wechat'|'alipay';mode:PaymentAttempt['mode'];providerTransactionId:string;amountFen:string;paidAt:string;bookedAt:string;applied:boolean;classification:'applied'|'duplicate'|'late'|'unapplied';caseVersion:number;caseStatus:FundCaseInput['status']|null;events:FundCaseEvent[]}
export interface ResolutionRecord {id:string;attemptId:string|null;action:'switch'|'abandon';method:string|null;reason:string;state:'checking'|'blocked'|'applied';message:string|null;createdAt:string;updatedAt:string;replacementAttemptId:string|null;replacementMixedId:string|null;replacementPurchaseId:string|null}
export interface PaymentWorkItem {rootId:string;kind:'service'|'purchase';title:string;targetId:string;orderStatus:'draft'|'completed'|'cancelled'|null;pricingVersion:number|null;canAbandonDraft:boolean;totalFen:string;currentAttemptId:string|null;attempts:PaymentAttempt[];funds:PaymentFund[];decisions:ResolutionRecord[];mixed:MixedSettlement|null;purchase:PurchaseVoucher|null;receivedFen:string;unappliedFen:string;duplicateCount:number;open:boolean;canResolve:boolean}
export interface PaymentWorklist {items:PaymentWorkItem[];hasMore:boolean;limit:number}
