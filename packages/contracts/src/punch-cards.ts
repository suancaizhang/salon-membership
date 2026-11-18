import {z} from 'zod';
import {prepareStoredValueInput} from './stored-value';
export const preparePunchCardInput=prepareStoredValueInput.extend({cardId:z.uuid()}).strict();
export type PreparePunchCardInput=z.infer<typeof preparePunchCardInput>;
export const confirmPunchCardOfflineInput=z.object({requestId:z.uuid(),snapshotHash:z.string().regex(/^[a-f0-9]{64}$/),identityVerified:z.literal(true),customerAccepted:z.literal(true),evidence:z.string().trim().min(8).max(500),reason:z.string().trim().min(4).max(300)}).strict();
export const reversePunchCardInput=z.object({requestId:z.uuid(),noCashRefund:z.literal(true),evidence:z.string().trim().min(8).max(500),reason:z.string().trim().min(4).max(300)}).strict();
export type ConfirmPunchCardOfflineInput=z.infer<typeof confirmPunchCardOfflineInput>;
export type ReversePunchCardInput=z.infer<typeof reversePunchCardInput>;
export interface PunchCard {transferred?:boolean;fundingMode?:'cash'|'channel'|'opening';originalTerms?:string;basisKnown?:boolean;availability:import('./card-returns').BenefitAvailability;returnCaseId:string|null;id:string;memberId:string;memberName:string;memberNo:string;purchaseId:string|null;offerName:string;serviceId:string;serviceName:string;totalUses:number;remainingUses:number;principalFen:string;remainingPrincipalFen:string;issuedAt:string;receiptNumber:string}
export interface PunchCardList {items:PunchCard[];limit:number;hasMore:boolean}
