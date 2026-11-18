import {z} from 'zod';
import {publishSubjectInput,type StoreSubject} from './purchases';

const evidence=z.string().trim().min(8).max(1000);
export const transferQuoteInput=z.object({lotId:z.uuid(),toMemberId:z.uuid()}).strict();
export const completeTransferInput=transferQuoteInput.extend({requestId:z.uuid(),quoteHash:z.string().regex(/^[a-f0-9]{64}$/),identityEvidence:evidence,consentEvidence:evidence,noticeEvidence:evidence,bothVerified:z.literal(true),bothAccepted:z.literal(true),bothNotified:z.literal(true)}).strict();
export const subjectChangeInput=publishSubjectInput.extend({receivingEntity:z.string().trim().min(2).max(100),debtBearer:z.string().trim().min(2).max(100),verificationEvidence:evidence,noticePlan:evidence,refundArrangement:evidence,entitiesVerified:z.literal(true)}).strict();
export const acceptSubjectLotInput=z.object({requestId:z.uuid(),changeId:z.uuid(),lotId:z.uuid(),expectedMemberId:z.uuid(),expectedAccountVersion:z.int().nonnegative(),consentEvidence:evidence,noticeEvidence:evidence,debtEvidence:evidence,holderVerified:z.literal(true),holderAccepted:z.literal(true)}).strict();
export interface TransferQuote {
 lotId:string;kind:'stored_value'|'punch_card';fromMemberId:string;fromName:string;fromNumber:string;toMemberId:string;toName:string;toNumber:string;
 principalFen:string;bonusFen:string;unknownFen:string;uses:number;fromVersion:number;toVersion:number;fromBindingId:string|null;toBindingId:string|null;
 sourceNumber:string;offerName:string;originalTerms:string;originalSubjectVersion:number;subjectVersion:number;previousTransferId:string|null;hash:string;
}
export interface BenefitTransfer {id:string;lotId:string;direction:'in'|'out'|'store';createdAt:string;quote:TransferQuote|null;principalFen:string;bonusFen:string;unknownFen:string;uses:number;identityEvidence?:string;consentEvidence?:string;noticeEvidence?:string}
export interface SubjectChange {id:string;fromVersion:number;toVersion:number;original:StoreSubject;current:StoreSubject;receivingEntity:string;debtBearer:string;createdAt:string;verificationEvidence:string;noticePlan:string;refundArrangement:string}
export interface SubjectLotAcceptance {id:string;changeId:string;lotId:string;memberId:string;subjectVersion:number;createdAt:string;consentEvidence?:string;noticeEvidence?:string;debtEvidence?:string}
export interface TransferList {items:BenefitTransfer[];hasMore:boolean;offset:number}
export interface SubjectHandover {current:StoreSubject|null;changes:SubjectChange[];acceptances:SubjectLotAcceptance[];hasMore:boolean;offset:number}
