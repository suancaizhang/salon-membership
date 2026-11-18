import {z} from 'zod';
const evidence=z.string().trim().min(8).max(1500),id=z.uuid(),request=z.object({requestId:id}),version=request.extend({expectedVersion:z.int().positive()});
export const exitStartInput=request.extend({kind:z.enum(['closure','exit']),reason:evidence,contact:z.string().regex(/^1[3-9]\d{9}$/),notice:evidence,plan:evidence,confirmed:z.literal(true)}).strict();
export const exitEventInput=version.extend({action:z.enum(['sync','followup','finish','reopen']),message:evidence,contact:z.string().regex(/^1[3-9]\d{9}$/).optional(),notice:evidence.optional()}).strict();
export const exitNoticeInput=version.extend({memberId:id,channel:z.enum(['phone','sms','in_person','letter']),result:z.enum(['reached','failed','unreachable']),occurredAt:z.iso.datetime({offset:true}),evidence}).strict();
export const exitPlanInput=version.extend({lotId:id,snapshotHash:z.string().regex(/^[a-f0-9]{64}$/),responsibleParty:z.string().trim().min(2).max(100),contact:z.string().regex(/^1[3-9]\d{9}$/),arrangement:evidence,consentEvidence:evidence,reviewDay:z.iso.date(),holderVerified:z.literal(true),holderAccepted:z.literal(true)}).strict();
export const exitExportScopes=z.array(z.enum(['benefits','financial','notices','contacts'])).min(1).max(4).refine(v=>new Set(v).size===v.length,'导出范围不能重复');
export type ExitExportScope=z.infer<typeof exitExportScopes>[number];
export const exitGrantInput=version.extend({granteeId:id,scopes:exitExportScopes,expiresAt:z.iso.datetime({offset:true}),evidence}).strict();
export const exitRevokeInput=version.extend({grantId:id,evidence}).strict();
export const exitExportInput=request.extend({scopes:exitExportScopes,grantId:id.nullable()}).strict();
export const exitRetentionPolicyInput=request.extend({expectedVersion:z.int().nonnegative(),contactCopyDays:z.int().min(1).max(3650),basis:evidence,reviewed:z.literal(true)}).strict();
export const exitRetentionInput=version.extend({memberId:id,policyVersion:z.int().positive(),evidence,verified:z.literal(true)}).strict();
export interface ExitRecipient{memberId:string;memberNo:string;name:string|null;phone:string|null;phoneMasked:string|null;redacted:boolean;result:string;notices:{id:string;channel:string;result:string;occurredAt:string;evidence?:string}[]}
export interface ExitLot{id:string;memberId:string;memberNo:string;name:string|null;kind:string;principalFen:string;bonusFen:string;unknownFen:string;uses:number;subjectVersion:number|null;snapshotHash:string;blocked:boolean;arranged:boolean;plan:{responsibleParty:string;contact:string;arrangement:string;consentEvidence?:string;reviewDay:string}|null}
export interface ExitCase{id:string;storeId:string;kind:'closure'|'exit';version:number;status:string;startedAt:string;startDay:string;deadlineDay:string;contact:string;notice:string;reason:string;plan:string;ownerId:string;platformUserId:string|null;escalated:boolean;summary:{recipients:number;unnotified:number;unarranged:number;unresolvedFunds:number;remainingLots:number};events:{kind:string;message:string;createdAt:string}[]}
export interface ExitExportJob{id:string;scopes:ExitExportScope[];filename:string;hash:string;rowCount:number;createdAt:string;expiresAt:string;expired:boolean;purged:boolean}
export interface ExitGrant{id:string;granteeId:string;scopes:ExitExportScope[];expiresAt:string;revoked:boolean;active:boolean}
export interface ExitDetail{case:ExitCase;recipients:ExitRecipient[];lots:ExitLot[];offset:number;hasMore:boolean;grants:ExitGrant[];exports:ExitExportJob[];handlers:{id:string;role:string}[];retentionPolicy:{version:number;contactCopyDays:number;basis:string}|null}
export interface ExitList{items:ExitCase[];hasMore:boolean;offset:number}
export interface ExitDownload{filename:string;csv:string;hash:string;rowCount:number}
export interface CustomerExitNotice{items:{id:string;kind:string;status:string;startDay:string;deadlineDay:string;contact:string;notice:string;escalated:boolean;ownNoticeResult:string|null}[]}
