import {z} from 'zod';
import type {StoredValueSnapshot} from './stored-value';
export const supplementMethod=z.enum(['wechat','alipay','cash','external']);
export const prepareMixedInput=z.object({requestId:z.uuid(),memberId:z.uuid(),expectedPricingVersion:z.int().positive(),serviceOccurredAt:z.iso.datetime({offset:true}),method:supplementMethod}).strict();
export const mixedLookupInput=z.object({confirmationCode:z.string().regex(/^salon-mix:[a-f0-9-]{36}:[a-f0-9-]{36}:[a-f0-9]{32}$/)}).strict();
export const confirmMixedInput=mixedLookupInput.extend({requestId:z.uuid(),snapshotHash:z.string().regex(/^[a-f0-9]{64}$/),accepted:z.literal(true)}).strict();
export const cancelMixedInput=z.object({requestId:z.uuid(),noSupplementReceived:z.literal(true),reason:z.string().trim().min(8).max(500)}).strict();
export const receiveMixedInput=z.object({requestId:z.uuid(),amountFen:z.string().regex(/^[1-9]\d{0,12}$/),received:z.literal(true),receivedAt:z.iso.datetime({offset:true}),externalChannel:z.enum(['wechat','alipay','other']).optional(),businessReference:z.string().trim().min(4).max(100).optional(),evidence:z.string().trim().min(8).max(500)}).strict();
export type SupplementMethod=z.infer<typeof supplementMethod>;
export interface MixedSnapshot extends Omit<StoredValueSnapshot,'mode'|'card'> {storedFen:string;supplementFen:string;method:SupplementMethod;uncovered:{lineNumber:number;amountFen:string}[]}
export interface MixedSettlement {id:string;number:string;storeId:string;orderId:string;memberId:string;snapshot:MixedSnapshot;snapshotHash:string;createdAt:string;expiresAt:string;confirmedAt:string|null;state:'awaiting_confirmation'|'awaiting_payment'|'unknown'|'review'|'completed'|'cancelled';reviewReason:string|null;confirmationCode?:string;paymentAttemptId:string|null;receivedSupplementFen:string|null;canCollect:boolean;manualReceipt:{amountFen:string;receivedAt:string;bookedAt:string;externalChannel:string|null;businessReference:string|null;evidence:string}|null;receipt:{number:string;bookedAt:string;paidAt:string;storedFen:string;unknownFen?:string;principalFen:string;bonusFen:string;supplementFen:string}|null}
export interface MixedHistory {items:MixedSettlement[];hasMore:boolean;limit:number}
export {supplementNames,mixedStateNames,formatMixed} from './mixed-voucher.js';
