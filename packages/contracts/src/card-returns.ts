import {z} from 'zod';
const reason=z.string().trim().min(4).max(300),evidence=z.string().trim().min(8).max(500);
export const requestCardReturnInput=z.object({requestId:z.uuid(),reason}).strict();
export const recordCardReturnInput=requestCardReturnInput.extend({ownershipVerified:z.literal(true),evidence}).strict();
export const startCardReturnInput=z.object({requestId:z.uuid(),rightsVerified:z.literal(true),recipient:z.string().trim().min(1).max(80),evidence}).strict();
export const reviewCardReturnInput=z.object({requestId:z.uuid(),action:z.enum(['needs_materials','manual_review','rejected','cancelled','supplement','unknown','failed','released']),reason,evidence:evidence.optional(),cashNotRefunded:z.literal(true).optional()}).strict().superRefine((v,ctx)=>{if(['unknown','failed','released'].includes(v.action)&&!v.evidence)ctx.addIssue({code:'custom',path:['evidence'],message:'请填写本次核实依据'});if(['failed','released'].includes(v.action)&&v.cashNotRefunded!==true)ctx.addIssue({code:'custom',path:['cashNotRefunded'],message:'须核实尚未退付现金'});});
const completion={requestId:z.uuid(),processingId:z.uuid(),amountFen:z.string().regex(/^(0|[1-9]\d{0,5})$/),recipient:z.string().trim().min(1).max(80),recipientVerified:z.literal(true),evidence,occurredAt:z.iso.datetime({offset:true})};
export const completeCardReturnInput=z.discriminatedUnion('kind',[
 z.object({...completion,kind:z.literal('cash_refund'),cashRefunded:z.literal(true)}).strict(),
 z.object({...completion,kind:z.literal('zero_refund'),noCashPayable:z.literal(true)}).strict(),
]);
export type RequestCardReturnInput=z.infer<typeof requestCardReturnInput>;
export type RecordCardReturnInput=z.infer<typeof recordCardReturnInput>;
export type StartCardReturnInput=z.infer<typeof startCardReturnInput>;
export type ReviewCardReturnInput=z.infer<typeof reviewCardReturnInput>;
export type CompleteCardReturnInput=z.infer<typeof completeCardReturnInput>;
export type CardReturnStatus='requested'|'needs_materials'|'manual_review'|'processing'|'failed'|'unknown'|'rejected'|'cancelled'|'completed';
export interface CardReturnEvent {id:string;kind:string;reason:string;createdAt:string;details:Record<string,unknown>}
export interface CardReturn {id:string;number:string;storeId:string;lotId:string;memberId:string;memberName:string;memberNo:string;offerName:string;kind:'stored_value'|'punch_card';sourceNumber:string;requestedAt:string;reason:string;requestEvidence:string;origin:'customer'|'owner';status:CardReturnStatus;currentPrincipalFen:string;currentBonusFen:string;currentUses:number;processing:{id:string;principalFen:string;bonusFen:string;uses:number;recipient:string;startedAt:string}|null;completion:{number:string;amountFen:string;cancelledBonusFen:string;cancelledUses:number;recipient:string;evidence:string;occurredAt:string;bookedAt:string}|null;events:CardReturnEvent[]}
export interface CardReturnList {items:CardReturn[];hasMore:boolean;limit:number}
export type BenefitAvailability='active'|'return_processing'|'returned';
export interface CardReturnTarget {id:string;memberName:string;memberNo:string;offerName:string;kind:'stored_value'|'punch_card';principalFen:string;bonusFen:string;uses:number;availability:BenefitAvailability}
