import {z} from 'zod';
import type {ServiceOrderItem} from './index';
import type {StoreSubject} from './purchases';
export const prepareStoredValueInput=z.object({requestId:z.uuid(),memberId:z.uuid(),expectedPricingVersion:z.int().min(1),serviceOccurredAt:z.iso.datetime({offset:true})}).strict();
export const lookupStoredValueInput=z.object({confirmationCode:z.string().regex(/^salon-value:[a-f0-9-]{36}:[a-f0-9-]{36}:[a-f0-9]{32}$/)}).strict();
export const confirmStoredValueInput=lookupStoredValueInput.extend({requestId:z.uuid(),snapshotHash:z.string().regex(/^[a-f0-9]{64}$/),accepted:z.literal(true)}).strict();
export type PrepareStoredValueInput=z.infer<typeof prepareStoredValueInput>;
export type ConfirmStoredValueInput=z.infer<typeof confirmStoredValueInput>;
export const cancelStoredValueInput=z.object({requestId:z.uuid(),reason:z.string().trim().min(4).max(500)}).strict();
export interface StoredValueAllocation {sourceNumber?:string;lineNumber:number;lotId:string;offerName:string;startFen:string;endFen:string;unknownFen?:string;principalFen:string;bonusFen:string}
export interface StoredValueSnapshot {mode?:'punch_card';card?:{sourceNumber?:string;basisKnown?:boolean;id:string;offerName:string;serviceId:string;serviceName:string;totalUses:number;uses:number;units:{ordinal:number;principalFen:string}[]};subject:StoreSubject;member:{id:string;name:string;number:string};order:{id:string;pricingVersion:number;totalFen:string;serviceOccurredAt:string;staffName:string;items:ServiceOrderItem[]};accountVersion:number;allocations:StoredValueAllocation[];unknownFen?:string;principalFen:string;bonusFen:string}
export interface StoredValuePlan {restorable?:{amountFen:string;uses:number}|null;refunds?:import('./benefit-refunds').BenefitRefund[];refundsHasMore?:boolean;id:string;storeId:string;snapshotHash:string;snapshot:StoredValueSnapshot;createdAt:string;expiresAt:string;status:'pending'|'stale'|'expired'|'completed'|'reversed'|'partially_restored'|'restored';confirmationCode?:string;receipt:{id:string;number:string;confirmedAt:string;unknownFen?:string;principalFen:string;bonusFen:string;balanceUnknownFen?:string;balancePrincipalFen:string;balanceBonusFen:string;remainingUses?:number|null;confirmationMode?:'online'|'owner_exception';evidence?:string;reversal?:{id:string;uses:number;principalFen:string;reason:string;evidence:string;reversedAt:string}|null}|null}
export interface StoredValueHistory {items:StoredValuePlan[];hasMore:boolean;limit:number}
