import {z} from 'zod';

export const IMPORT_HEADERS=['模板版本','旧会员编号','旧权益编号','姓名','手机号','权益类型','原本金(元)','原赠额(元)','剩余本金(元)','剩余赠额(元)','待核实余额(元)','原总次数','剩余次数序号','适用服务编号','历史约定','来源依据','扣款顺序','顺序依据'] as const;
export const importUploadInput=z.object({requestId:z.uuid(),csv:z.string().min(1).max(524288),grantCode:z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional()}).strict();
export const importReviewInput=z.object({openingDay:z.iso.date(),subjectVersion:z.int().positive(),resolutions:z.array(z.object({memberKey:z.string().min(1).max(64),memberId:z.uuid().nullable(),identityVerified:z.literal(true),reason:z.string().trim().min(8).max(500)}).strict()).max(200),evidence:z.string().trim().min(8).max(1000)}).strict();
export const importConfirmInput=z.object({requestId:z.uuid(),reviewHash:z.string().regex(/^[a-f0-9]{64}$/),totalsAccepted:z.literal(true)}).strict();
export type ImportUploadInput=z.infer<typeof importUploadInput>;
export type ImportReviewInput=z.infer<typeof importReviewInput>;
export type ImportConfirmInput=z.infer<typeof importConfirmInput>;
export interface ImportIssue{row:number;field:string;message:string}
export interface ImportRow{row:number;memberKey:string;lotKey:string;name:string;phone:string;kind:'stored_value'|'legacy_unknown'|'punch_card';basisKnown:boolean;principalFen:string;bonusFen:string;remainingPrincipalFen:string;remainingBonusFen:string;unknownFen:string;totalUses:number;remainingOrdinals:number[];services:string[];terms:string;evidence:string;priority:number;priorityEvidence:string}
export interface ImportTotals{members:number;lots:number;principalFen:string;bonusFen:string;unknownFen:string;uses:number;unknownBasisCards:number}
export interface ImportPreview{id:string;status:'draft'|'reviewed'|'posted';sourceHash:string;createdAt:string;postedAt:string|null;totals:ImportTotals;issues:ImportIssue[];rows:(Omit<ImportRow,'phone'>&{duplicateInFile:string[];phoneMasked:string|null;candidates:{id:string;memberNo:string;name:string}[];mappedMemberId:string|null})[];reviewHash:string|null;review:ImportReviewInput|null;postings:{memberId:string;lotId:string;lotKey:string;number:string}[]}
export const emptyImportTotals=():ImportTotals=>({members:0,lots:0,principalFen:'0',bonusFen:'0',unknownFen:'0',uses:0,unknownBasisCards:0});
export function memberImportTemplate(){return '\uFEFF'+IMPORT_HEADERS.join(',')+'\r\n';}
export const openingRefundRequestInput=z.object({requestId:z.uuid(),lotId:z.uuid(),evidence:z.string().trim().min(8).max(2000)}).strict();
export const openingRefundNoteInput=z.object({requestId:z.uuid(),status:z.enum(['under_review','needs_materials','basis_verified']),message:z.string().trim().min(8).max(2000)}).strict();
export interface OpeningRefundReview{id:string;lotId:string;memberId:string;sourceNumber:string;evidence:string;createdAt:string;status:'under_review'|'needs_materials'|'basis_verified';notes:{status:OpeningRefundReview['status'];message:string;createdAt:string}[]}
