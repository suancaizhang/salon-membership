import {z} from 'zod';
import type {PurchaseVoucher} from './purchases';
export const reservePrepayInput=z.object({requestId:z.uuid(),snapshotHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const receiveTopupInput=z.object({requestId:z.uuid(),amountFen:z.string().regex(/^[1-9]\d{0,5}$/),cashReceived:z.literal(true),receivedAt:z.iso.datetime({offset:true})}).strict();
export const cancelPrepayInput=z.object({requestId:z.uuid(),cashNotReceived:z.literal(true),reason:z.string().trim().min(8).max(500)}).strict();
export type ReservePrepayInput=z.infer<typeof reservePrepayInput>;
export type ReceiveTopupInput=z.infer<typeof receiveTopupInput>;
export type CancelPrepayInput=z.infer<typeof cancelPrepayInput>;
export interface PrepayReservation {id:string;purchase:PurchaseVoucher;amountFen:string;createdAt:string;fundingMode:'cash'|'channel';paymentAttemptId:string|null;status:'awaiting_cash'|'awaiting_channel'|'issued'|'cancelled';result:{id:string;number:string;kind:'issued'|'cancelled';receivedAt:string|null;bookedAt:string;reason:string;principalFen:string;bonusFen:string}|null}
export interface PrepayList {items:PrepayReservation[];hasMore:boolean;limit:number}
export interface BenefitLot {transferred?:boolean;fundingMode?:'cash'|'channel'|'opening';originalTerms?:string;basisKnown?:boolean;unknownFen?:string;remainingUnknownFen?:string;availability:import('./card-returns').BenefitAvailability;returnCaseId:string|null;id:string;purchaseId:string|null;purchaseNumber:string;offerName:string;principalFen:string;bonusFen:string;remainingPrincipalFen:string;remainingBonusFen:string;issuedAt:string;receiptNumber:string}
export interface MemberBenefits {unknownFen?:string;storedValueUnknownFen?:string;mixedFrozenUnknownFen?:string;mixedFrozenPrincipalFen:string;mixedFrozenBonusFen:string;storedValueBonusFen:string;frozenPrincipalFen:string;frozenBonusFen:string;memberId:string;principalFen:string;bonusFen:string;storedValuePrincipalFen:string;reservedPrincipalFen:string;principalKnown:boolean;version:number;lots:BenefitLot[];punchCards:import('./punch-cards').PunchCard[];cardsHasMore:boolean;hasMore:boolean;limit:number}
