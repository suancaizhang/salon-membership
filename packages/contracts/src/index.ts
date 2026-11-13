import { z } from 'zod';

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
export interface MemberProfile { id: string; storeId: string; memberNo: string; displayName: string; phoneMasked: string | null; source: 'legacy_t02' | 'owner_web' | 'merchant_mini'; createdBy: string | null; createdAt: string; duplicatePhoneCount: number }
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
export interface CustomerMembership { store: CustomerStorefront; member: CustomerMember | null; claims: CustomerMemberClaim[]; hasMore: boolean }
export const decideMemberClaimInput = z.discriminatedUnion('outcome', [
  z.object({ requestId: z.uuid(), outcome: z.literal('approved'), memberId: z.uuid(), verificationCode: z.string().trim().regex(/^[A-F0-9]{8}$/), identityVerified: z.literal(true), reason: z.string().trim().min(4).max(300) }).strict(),
  z.object({ requestId: z.uuid(), outcome: z.literal('rejected'), reason: z.string().trim().min(4).max(300) }).strict(),
]);
export type DecideMemberClaimInput = z.infer<typeof decideMemberClaimInput>;
export interface OwnerMemberClaim { id: string; storeId: string; customerId: string; phoneMasked: string | null; requestedMemberNo: string | null; submittedAt: string; candidates: MemberProfile[]; hasMoreCandidates: boolean; decision: MemberClaimDecision | null }
export interface OwnerMemberClaims { items: OwnerMemberClaim[]; limit: number; hasMore: boolean }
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
  items:z.array(z.object({serviceId:z.uuid(),serviceVersion:z.int().min(1),quantity:z.int().min(1).max(20)}).strict()).min(1).max(20),
}).strict();
export type CreateWalkInInput = z.infer<typeof createWalkInInput>;
export interface ServiceOrderItem { lineNumber:number;serviceId:string;serviceVersion:number;name:string;unitPriceFen:string;quantity:number;lineTotalFen:string;payableFen:string }
export interface ServiceOrder { id:string;storeId:string;customerType:'walk_in';status:'draft'|'completed';totalFen:string;originalTotalFen:string;pricingVersion:number;approvals:PriceApproval[];serviceStaff:{id:string;name:string};items:ServiceOrderItem[];createdBy:string;openedAt:string;cashReceiptId:string|null;waiverReceiptId:string|null;serviceOccurredAt:string|null;completedAt:string|null }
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
  storeId:string;businessDay:string;timeZone:'Asia/Shanghai';generatedAt:string;
  cash:{amountFen:string;receiptCount:number;source:'manual_confirmation';reconciliationStatus:'unreconciled'};
  service:{amountFen:string;orderCount:number;quantity:number};
  waived:{orderCount:number;originalAmountFen:string};
  external:{amountFen:string;receiptCount:number};externalBooked:{amountFen:string;receiptCount:number};
  refunds: { amountFen: string; count: number }; refundBooked: { amountFen: string; count: number };
  corrections: { amountFen: string; count: number }; cashNetFen: string;
}

