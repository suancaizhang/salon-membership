import { sql } from 'drizzle-orm';
import type { Transaction } from '@salon/db';
import type { PriceApproval, ServiceOrderItem } from '@salon/contracts';

export interface ApprovalRow extends Record<string, unknown> {version:number;original_total_fen:string;previous_total_fen:string;approved_total_fen:string;reason:string;kind:'price_change'|'waiver';approved_by:string;created_at:string}
export const approvalSummary = (r: ApprovalRow): PriceApproval => ({version:r.version,originalTotalFen:r.original_total_fen,previousTotalFen:r.previous_total_fen,approvedTotalFen:r.approved_total_fen,reason:r.reason,kind:r.kind,approvedBy:r.approved_by,approvedAt:new Date(r.created_at).toISOString()});

export async function readApprovals(tx:Transaction,storeId:string,orderId:string):Promise<PriceApproval[]> {
  const rows=await tx.execute<ApprovalRow>(sql`SELECT * FROM order_approvals WHERE store_id=${storeId} AND order_id=${orderId} ORDER BY version`);
  return rows.rows.map(approvalSummary);
}
export async function readPricedItems(tx:Transaction,storeId:string,orderId:string,version:number):Promise<ServiceOrderItem[]> {
  const rows=await tx.execute<{line_number:number;service_id:string;service_version:number;service_name:string;unit_price_fen:string;quantity:number;line_total_fen:string;payable_fen:string}>(sql`SELECT i.*,COALESCE(p.payable_fen,i.line_total_fen)::text AS payable_fen FROM order_items i LEFT JOIN order_price_items p ON p.store_id=i.store_id AND p.order_id=i.order_id AND p.line_number=i.line_number AND p.version=${version} WHERE i.store_id=${storeId} AND i.order_id=${orderId} ORDER BY i.line_number`);
  return rows.rows.map(r=>({lineNumber:r.line_number,serviceId:r.service_id,serviceVersion:r.service_version,name:r.service_name,unitPriceFen:r.unit_price_fen,quantity:r.quantity,lineTotalFen:r.line_total_fen,payableFen:r.payable_fen}));
}
