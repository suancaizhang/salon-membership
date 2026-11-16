import {z} from 'zod';
export const operationInput=z.object({requestId:z.uuid(),expectedVersion:z.int().min(0),status:z.enum(['open','closed','risk']),reason:z.string().trim().min(8).max(500),contact:z.string().regex(/^1\d{10}$/),notice:z.string().trim().min(8).max(500)}).strict();
export interface StorePolicy{
 storeId:string;mode:'configuration'|'normal'|'fulfillment'|'closed'|'risk';reason:string;
 subscription:{phase:'configuration'|'trial'|'paid'|'gift'|'extension'|'grace'|'expired';endDay:string|null;graceEndDay:string|null};
 operationStatus:'open'|'closed'|'risk';version:number;contact:string|null;notice:string|null;manualPrepayStatus:'normal'|'fulfillment'|'closed';
 newPrepay:boolean;ordinaryService:boolean;existingBenefits:boolean;refund:boolean;lookup:boolean;export:boolean;
}
export interface OperationNotice{storeId:string;status:'open'|'closed'|'risk';contact:string|null;notice:string|null;refundAvailable:boolean}
export interface FinancialExport{filename:string;csv:string;rowCount:number}
