import {z} from 'zod';
const proof={requestId:z.uuid(),reason:z.string().trim().min(4).max(300),evidence:z.string().trim().min(8).max(500),ownershipVerified:z.literal(true)};
export const createBenefitRefundInput=z.discriminatedUnion('kind',[
 z.object({...proof,kind:z.literal('stored_value'),amountFen:z.string().regex(/^[1-9]\d{0,9}$/)}).strict(),
 z.object({...proof,kind:z.literal('punch_card'),uses:z.int().min(1).max(20)}).strict(),
]);
export const completeBenefitRefundInput=z.object({requestId:z.uuid(),snapshotHash:z.string().regex(/^[a-f0-9]{64}$/),noCashRefund:z.literal(true)}).strict();
export const cancelBenefitRefundInput=z.object({requestId:z.uuid(),reason:z.string().trim().min(4).max(300)}).strict();
export type CreateBenefitRefundInput=z.infer<typeof createBenefitRefundInput>;
export type CompleteBenefitRefundInput=z.infer<typeof completeBenefitRefundInput>;
export type CancelBenefitRefundInput=z.infer<typeof cancelBenefitRefundInput>;
export interface BenefitRefundPart {sourceNumber?:string;lotId:string;allocationId?:string;claimId?:string;lineNumber?:number;startFen?:string;endFen?:string;ordinal?:number;unknownFen?:string;principalFen:string;bonusFen:string}
export interface BenefitRefundSnapshot {basisKnown?:boolean;kind:'stored_value'|'punch_card';receiptId:string;memberId:string;memberName:string;memberNo:string;storeName:string;bindingId:string|null;subjectVersion:number;unknownFen?:string;principalFen:string;bonusFen:string;uses:number;parts:BenefitRefundPart[];reason:string;evidence:string}
export interface BenefitRefund {id:string;number:string;storeId:string;snapshotHash:string;snapshot:BenefitRefundSnapshot;createdAt:string;status:'pending'|'completed'|'cancelled';result:{completedAt:string;reason:string}|null}
export interface BenefitRefundList {items:BenefitRefund[];limit:number;hasMore:boolean}
