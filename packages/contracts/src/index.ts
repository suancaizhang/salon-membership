export * from './mixed';
import { z } from 'zod';
export * from './purchases';
export * from './topups';
export * from './stored-value';
export * from './punch-cards';
export * from './benefit-refunds';
export * from './card-returns';
export {formatPurchaseVoucher} from './voucher.js';

export const createStoreInput = z.object({
  requestId: z.uuid(),
  name: z.string().trim().min(2).max(60),
  address: z.string().trim().min(4).max(200),
  contactName: z.string().trim().min(1).max(40),
  contactPhone: z.string().trim().regex(/^1[3-9]\d{9}$/, '请填写有效的11位联系电话'),
}).strict();
export type CreateStoreInput = z.infer<typeof createStoreInput>;
export interface StoreSummary {
  id: string;
  name: string;
  address: string;
  status: 'configuration';
  ownerAssigned: boolean;
  createdAt: string;
}
export interface SessionResult { token: string; expiresAt: string }
export interface BrowserSessionResult { expiresAt: string }
export interface ApiMeta { loginMode: 'development' | 'wechat'; release: string; businessEnabled: boolean }
export interface OkResult { ok: true }
export const merchantDevelopmentInput = z.object({ identity: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/) }).strict();
export type MerchantDevelopmentInput = z.infer<typeof merchantDevelopmentInput>;
export interface OwnerInvitation { code: string; expiresAt: string; storeName: string }
export interface ApiError { code: string; message: string }
export interface StaffSummary { id: string; userId: string; role: 'owner' | 'cashier'; status: 'active' | 'disabled'; disabledAt: string | null }
export interface SelectedStore extends StoreSummary { role: 'owner' | 'cashier' }
export const createCaseInput = z.object({ requestId: z.uuid(), storeId: z.uuid(), supportUserId: z.uuid(), reason: z.string().trim().min(4).max(300) }).strict();
export type CreateCaseInput = z.infer<typeof createCaseInput>;
export const grantCaseInput = z.object({ requestId: z.uuid(), memberIds: z.array(z.uuid()).min(1).max(20), expiresAt: z.iso.datetime() }).strict();
export type GrantCaseInput = z.infer<typeof grantCaseInput>;
export interface CaseSummary { id: string; storeId: string; supportUserId: string; reason: string; createdAt: string; grant: { id: string; expiresAt: string; revokedAt: string | null } | null }
export interface MemberSummary { id: string; displayName: string }
export const memberPhone = z.string().trim().regex(/^1[3-9]\d{9}$/, '请填写有效的11位手机号');
export const createMemberInput = z.object({ requestId: z.uuid(), displayName: z.string().trim().max(80).default('').transform(v => v || '未填写称呼'), phone: memberPhone.nullable().default(null) }).strict();
export type CreateMemberInput = z.input<typeof createMemberInput>;
export const searchMembersInput = z.object({ phone: memberPhone.optional(), memberNo: z.string().trim().min(1).max(50).optional() }).strict();
export type SearchMembersInput = z.infer<typeof searchMembersInput>;
export interface MemberProfile { id: string; storeId: string; memberNo: string; displayName: string; phoneMasked: string | null; source: 'legacy_t02' | 'legacy_import' | 'owner_web' | 'merchant_mini'; createdBy: string | null; createdAt: string; duplicatePhoneCount: number }
export interface MemberDirectory { items: MemberProfile[]; limit: number; hasMore: boolean }
export const enterCustomerStoreInput = z.object({ requestId: z.uuid(), storeId: z.uuid() }).strict();
export type EnterCustomerStoreInput = z.infer<typeof enterCustomerStoreInput>;
export interface CustomerStorefront { id: string; name: string; address: string }
export interface CustomerContext { firstStoreId: string | null; currentStoreId: string | null; stores: CustomerStorefront[]; hasMore: boolean }
export const requestMemberClaimInput = z.object({ requestId: z.uuid(), phone: memberPhone.optional(), memberNo: z.string().trim().min(1).max(50).optional() }).strict()
  .refine(v => !!v.phone !== !!v.memberNo, '请选择手机号或会员编号其中一项');
export type RequestMemberClaimInput = z.infer<typeof requestMemberClaimInput>;
export interface MemberClaimDecision { id: string; outcome: 'approved' | 'rejected'; reason: string; decidedAt: string }
export interface CustomerMemberClaim { id: string; storeId: string; phoneMasked: string | null; requestedMemberNo: string | null; submittedAt: string; verificationCode: string | null; decision: MemberClaimDecision | null }
export interface CustomerMember { id: string; storeId: string; memberNo: string; displayName: string; phoneMasked: string | null }
export interface CustomerMembership { store: CustomerStorefront; member: CustomerMember | null; claims: CustomerMemberClaim[]; hasMore: boolean; identityProtection: { message: string } | null; revokedBindings: { id: string; revokedAt: string; reason: string }[] }
export const decideMemberClaimInput = z.discriminatedUnion('outcome', [
  z.object({ requestId: z.uuid(), outcome: z.literal('approved'), memberId: z.uuid(), verificationCode: z.string().trim().regex(/^[A-F0-9]{8}$/), identityVerified: z.literal(true), reason: z.string().trim().min(4).max(300) }).strict(),
  z.object({ requestId: z.uuid(), outcome: z.literal('rejected'), reason: z.string().trim().min(4).max(300) }).strict(),
]);
export type DecideMemberClaimInput = z.infer<typeof decideMemberClaimInput>;
export interface OwnerMemberClaim { id: string; storeId: string; customerId: string; phoneMasked: string | null; requestedMemberNo: string | null; submittedAt: string; candidates: MemberProfile[]; hasMoreCandidates: boolean; decision: MemberClaimDecision | null }
export interface OwnerMemberClaims { items: OwnerMemberClaim[]; limit: number; hasMore: boolean }
export const requestMemberRecoveryInput = z.object({ requestId: z.uuid(), memberNo: z.string().trim().min(1).max(50), newPhone: memberPhone.optional(), reason: z.string().trim().min(4).max(300) }).strict();
export type RequestMemberRecoveryInput = z.infer<typeof requestMemberRecoveryInput>;
export interface RecoveryProgressEvent { id: string; outcome: 'protected' | 'restored' | 'rejected'; reason: string; decidedAt: string }
export interface CustomerMemberRecovery { id: string; storeId: string; memberNo: string; newPhoneMasked: string | null; reason: string; submittedAt: string; status: 'pending'|'protected'|'restored'|'rejected'; verificationCode: string | null; events: RecoveryProgressEvent[] }
export interface CustomerMemberRecoveries { items: CustomerMemberRecovery[]; limit: number; hasMore: boolean }
export const decideMemberRecoveryInput = z.discriminatedUnion('outcome', [
  z.object({ requestId: z.uuid(), outcome: z.literal('protected'), expectedBindingId: z.uuid(), reason: z.string().trim().min(4).max(300) }).strict(),
  z.object({ requestId: z.uuid(), outcome: z.literal('restored'), expectedBindingId: z.uuid(), verificationCode: z.string().trim().regex(/^[A-F0-9]{8}$/), identityVerified: z.literal(true), originalOwnershipVerified: z.literal(true), verificationMethod: z.enum(['original_account','in_person_documents']), evidence: z.string().trim().min(8).max(500), reason: z.string().trim().min(4).max(300) }).strict(),
  z.object({ requestId: z.uuid(), outcome: z.literal('rejected'), expectedBindingId: z.uuid().nullable().default(null), originalOwnershipVerified: z.boolean().default(false), evidence: z.string().trim().max(500).default(''), reason: z.string().trim().min(4).max(300) }).strict()
    .refine(v => !v.originalOwnershipVerified || v.evidence.length >= 8, '解除保护需充分核验依据'),
]);
export type DecideMemberRecoveryInput = z.input<typeof decideMemberRecoveryInput>;
export const addRecoveryFieldNoteInput = z.object({ requestId: z.uuid(), verificationCode: z.string().trim().regex(/^[A-F0-9]{8}$/), note: z.string().trim().min(4).max(500) }).strict();
export type AddRecoveryFieldNoteInput = z.infer<typeof addRecoveryFieldNoteInput>;
export interface RecoveryFieldNote { id: string; recoveryId: string; note: string; recordedBy: string; recordedAt: string }
export interface MemberBindingHistory { id: string; customerId: string; boundAt: string; parentBindingId: string | null; revokedAt: string | null; revokedBy: string | null; revocationReason: string | null }
export interface MemberContactHistory { version: number; phoneMasked: string | null; recordedAt: string; recoveryId: string | null }
export interface OwnerMemberRecovery extends Omit<CustomerMemberRecovery,'verificationCode'|'events'> { customerId: string; member: CustomerMember | null; activeBinding: MemberBindingHistory | null; bindings: MemberBindingHistory[]; contacts: MemberContactHistory[]; holdActive: boolean; notes: RecoveryFieldNote[]; events: (RecoveryProgressEvent & { evidence: string; decidedBy: string; verificationMethod: string | null })[] }
export interface OwnerMemberRecoveries { items: OwnerMemberRecovery[]; limit: number; hasMore: boolean }
export interface AuditSummary { id: string; action: string; subjectId: string; caseId: string | null; grantId: string | null; createdAt: string }
export const publishServiceInput = z.object({
  requestId: z.uuid(), serviceId: z.uuid(), expectedVersion: z.int().min(0).max(2147483646),
  name: z.string().trim().min(1).max(80), priceFen: z.string().regex(/^[1-9]\d{0,8}$/, '售价必须是正整数分'), active: z.boolean(),
}).strict();
export type PublishServiceInput = z.infer<typeof publishServiceInput>;
export interface ServiceDefinition { id: string; version: number; name: string; priceFen: string; active: boolean }
export const saveServiceStaffInput = z.object({requestId:z.uuid(),staffId:z.uuid(),expectedVersion:z.int().min(0).max(2147483646),name:z.string().trim().min(1).max(80),active:z.boolean()}).strict();
export type SaveServiceStaffInput = z.infer<typeof saveServiceStaffInput>;
export interface ServiceStaffDefinition { id: string; version: number; name: string; active: boolean }
export const createWalkInInput = z.object({
  requestId:z.uuid(),serviceStaffId:z.uuid(),
  benefitIntent:z.object({memberId:z.uuid(),kind:z.enum(['stored_value','punch_card']),cardId:z.uuid().optional()}).strict().refine(v=>(v.kind==='punch_card')===!!v.cardId,{message:'次卡须选择原卡，储值不指定次卡'}).optional(),
  items:z.array(z.object({serviceId:z.uuid(),serviceVersion:z.int().min(1),quantity:z.int().min(1).max(20)}).strict()).min(1).max(20),
}).strict();
export type CreateWalkInInput = z.infer<typeof createWalkInInput>;
export interface ServiceOrderItem { lineNumber:number;serviceId:string;serviceVersion:number;name:string;unitPriceFen:string;quantity:number;lineTotalFen:string;payableFen:string }
export interface ServiceOrder {benefitIntent?:{memberId:string;kind:'stored_value'|'punch_card';cardId?:string};mixedPlanState?:string|null;mixedPlanId?:string|null;mixedReceiptId?:string|null; paymentMode?:'simulation'|'wechat'|'alipay'|null; paymentAttemptId?:string|null;paymentReceiptId?:string|null; id:string;storeId:string;customerType:'walk_in'|'member';memberId?:string|null;storedValueReceiptId?:string|null;storedValuePlanId?:string|null;benefitKind?:'stored_value'|'punch_card'|null;settledValueFen?:string|null;cardUses?:number|null;status:'draft'|'completed'|'cancelled';abandonment?:{at:string;reason:string};totalFen:string;originalTotalFen:string;pricingVersion:number;approvals:PriceApproval[];serviceStaff:{id:string;name:string};items:ServiceOrderItem[];createdBy:string;openedAt:string;cashReceiptId:string|null;waiverReceiptId:string|null;serviceOccurredAt:string|null;completedAt:string|null }
export const settleCashInput=z.object({requestId:z.uuid(),amountFen:z.string().regex(/^[1-9]\d{0,12}$/),cashReceived:z.literal(true),serviceOccurredAt:z.iso.datetime({offset:true}),expectedPricingVersion:z.int().min(1).default(1)}).strict();
export type SettleCashInput=z.input<typeof settleCashInput>;
export interface CashReceipt {
  id:string;number:string;storeId:string;storeName:string;orderId:string;amountFen:string;currency:'CNY';method:'cash'|'external'|'waiver';source:'manual_confirmation'|'owner_approved_waiver';reconciliationStatus:'unreconciled'|'not_applicable';
  serviceOccurredAt:string;bookedAt:string;serviceDay:string;bookedDay:string;confirmedBy:string;serviceStaff:{id:string;name:string};items:ServiceOrderItem[];originalTotalFen:string;pricingVersion:number;approvals:PriceApproval[];
  externalChannel:'wechat'|'alipay'|'other'|null;businessReference:string|null;receivedAt:string|null;receivedDay:string|null;
}
export const approvePriceInput=z.object({requestId:z.uuid(),expectedPricingVersion:z.int().min(1),amountFen:z.string().regex(/^(0|[1-9]\d{0,12})$/),reason:z.string().trim().min(2).max(300)}).strict();
export type ApprovePriceInput=z.infer<typeof approvePriceInput>;
export interface PriceApproval {version:number;originalTotalFen:string;previousTotalFen:string;approvedTotalFen:string;reason:string;kind:'price_change'|'waiver';approvedBy:string;approvedAt:string}
export interface OwnerApprovalRecord extends PriceApproval { orderId: string }
export interface OwnerApprovalList { storeId: string; items: OwnerApprovalRecord[]; limit: number; hasMore: boolean }
export const completeWaiverInput=z.object({requestId:z.uuid(),expectedPricingVersion:z.int().min(1),serviceOccurredAt:z.iso.datetime({offset:true})}).strict();
export type CompleteWaiverInput=z.infer<typeof completeWaiverInput>;
export const recordExternalInput=z.object({requestId:z.uuid(),expectedPricingVersion:z.int().min(1),amountFen:z.string().regex(/^[1-9]\d{0,12}$/),received:z.literal(true),externalChannel:z.enum(['wechat','alipay','other']),businessReference:z.string().trim().min(4).max(100),receivedAt:z.iso.datetime({offset:true}),serviceOccurredAt:z.iso.datetime({offset:true})}).strict();
export type RecordExternalInput=z.infer<typeof recordExternalInput>;
export const dailySummaryDay=z.iso.date();
export const requestCashRefundInput = z.object({ requestId: z.uuid(), kind: z.enum(['refund', 'correction']), reason: z.string().trim().min(2).max(300) }).strict();
export type RequestCashRefundInput = z.infer<typeof requestCashRefundInput>;
export const completeCashRefundInput = z.discriminatedUnion('kind', [
  z.object({ requestId: z.uuid(), kind: z.literal('refund'), cashReturned: z.literal(true), evidence: z.string().trim().min(4).max(300), occurredAt: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ requestId: z.uuid(), kind: z.literal('correction'), noCashCollected: z.literal(true), evidence: z.string().trim().min(4).max(300), occurredAt: z.iso.datetime({ offset: true }) }).strict(),
]);
export type CompleteCashRefundInput = z.infer<typeof completeCashRefundInput>;
export interface CashRefund {
  id: string; number: string; amountFen: string; kind: 'refund' | 'correction'; evidence: string; confirmedBy: string;
  occurredAt: string; occurredDay: string; bookedAt: string; bookedDay: string;
  source: 'manual_confirmation'; reconciliationStatus: 'unreconciled';
}
export interface CashRefundRequest {
  id: string; storeId: string; orderId: string; receiptId: string; kind: 'refund' | 'correction'; reason: string;
  requestedBy: string; requestedAt: string; completion: CashRefund | null;
}
export interface OwnerCashRefundList { storeId: string; items: { receipt: CashReceipt; request: CashRefundRequest | null }[]; limit: number; hasMore: boolean }
export interface DailySummary {
  channelRefunds?:{bankFen:string;cashFen:string;externalFen:string;storedFen:string;restoredPrincipalFen:string;restoredBonusFen:string;pendingItemCount:number};
  fundHandling?:{unappliedBookedFen:string;currentUnappliedFen:string;currentUnappliedCount:number;refundPendingFen:string;simulationUnappliedFen:string;abandonedOrderCount:number};
  mixed?:{completedAmountFen:string;storedFen:string;supplementFen:string;count:number;unappliedSupplementFen:string;frozenPrincipalFen:string;frozenBonusFen:string;pendingCount:number};
  alipayPayments?:{amountFen:string;count:number;bookedAmountFen:string;unappliedAmountFen:string;pendingCount:number};
  channelPrepayments?:{channel:'wechat'|'alipay';purpose:'stored_value'|'punch_card';amountFen:string;count:number;bookedAmountFen:string;unappliedAmountFen:string;issuedPrincipalFen:string;issuedBonusFen:string;issuedUses:number;pendingCount:number}[];
  wechatPayments?:{amountFen:string;count:number;bookedAmountFen:string;unappliedAmountFen:string;pendingCount:number};
  simulatedPayments?:{amountFen:string;count:number;unappliedAmountFen:string;pendingCount:number};
  cardReturns:{amountFen:string;bookedAmountFen:string;count:number;closedCount:number;zeroCount:number;cancelledBonusFen:string;cancelledUses:number};
  punchCards:{cashAmountFen:string;issuedPrincipalFen:string;issuedUses:number;redeemedValueFen:string;redeemedUses:number;restoredValueFen:string;restoredUses:number};
  openingBenefits?:{postedPrincipalFen:string;postedBonusFen:string;postedUnknownFen:string;postedLots:number;consumedUnknownFen:string;restoredUnknownFen:string;frozenUnknownFen:string;unknownBasisUses:number};
  storedValue:{amountFen:string;principalFen:string;bonusFen:string;count:number;restoredValueFen:string;restoredPrincipalFen:string;restoredBonusFen:string};
  topups: {amountFen:string;count:number;bookedAmountFen:string;principalIssuedFen:string;bonusIssuedFen:string};
  storeId:string;businessDay:string;timeZone:'Asia/Shanghai';generatedAt:string;
  cash:{amountFen:string;receiptCount:number;source:'manual_confirmation';reconciliationStatus:'unreconciled'};
  service:{amountFen:string;orderCount:number;quantity:number};
  waived:{orderCount:number;originalAmountFen:string};
  external:{amountFen:string;receiptCount:number};externalBooked:{amountFen:string;receiptCount:number};
  refunds: { amountFen: string; count: number }; refundBooked: { amountFen: string; count: number };
  corrections: { amountFen: string; count: number }; cashNetFen: string;
}


export * from './payments';

export * from './resolutions';
export * from './channel-refunds';
export * from './member-imports';
export * from './reconciliation';
export * from './subscriptions';
export * from './subscription-refunds';
export * from './operations';
export * from './operation-cases';
export * from './transfers';
export * from './exits';
export * from './pilots';
