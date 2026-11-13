import { sql } from 'drizzle-orm';
import type { Transaction } from '@salon/db';
import type { CashReceipt } from '@salon/contracts';
import { BusinessError } from './index';
import { readApprovals, readPricedItems } from './order-pricing';
interface ReceiptRow extends Record<string,unknown> {
  id:string;store_id:string;order_id:string;receipt_number:string;amount_fen:string;store_name:string;confirmed_by:string;method:'cash'|'external'|'waiver';source:'manual_confirmation'|'owner_approved_waiver';reconciliation_status:'unreconciled'|'not_applicable';external_channel:'wechat'|'alipay'|'other'|null;business_reference:string|null;received_at:string|null;received_day:string|null;
  service_occurred_at:string;booked_at:string;service_day:string;booked_day:string;service_staff_id:string;service_staff_name:string;pricing_version:number;original_total_fen:string;
}
export async function readReceipt(tx:Transaction,storeId:string,receiptId:string):Promise<CashReceipt> {
  let result=await tx.execute<ReceiptRow>(sql`SELECT c.*,c.service_day::text AS service_day,c.booked_day::text AS booked_day,c.received_day::text AS received_day,o.service_staff_id,o.service_staff_name,o.original_total_fen FROM cash_entries c JOIN orders o ON o.store_id=c.store_id AND o.id=c.order_id WHERE c.store_id=${storeId} AND c.id=${receiptId}`);
  if(!result.rows[0]) result=await tx.execute<ReceiptRow>(sql`SELECT w.*,'0'::text AS amount_fen,'waiver' AS method,'owner_approved_waiver' AS source,'not_applicable' AS reconciliation_status,NULL::text AS external_channel,NULL::text AS business_reference,NULL::timestamptz AS received_at,NULL::text AS received_day,
    (w.service_occurred_at AT TIME ZONE 'Asia/Shanghai')::date::text AS service_day,(w.booked_at AT TIME ZONE 'Asia/Shanghai')::date::text AS booked_day,
    o.service_staff_id,o.service_staff_name,o.original_total_fen FROM waiver_completions w JOIN orders o ON o.store_id=w.store_id AND o.id=w.order_id WHERE w.store_id=${storeId} AND w.id=${receiptId}`);
  const row=result.rows[0];if(!row) throw new BusinessError('RECEIPT_NOT_FOUND','凭证不存在或不属于本店',404);
  return {id:row.id,number:row.receipt_number,storeId:row.store_id,storeName:row.store_name,orderId:row.order_id,amountFen:row.amount_fen,currency:'CNY',method:row.method,source:row.source,reconciliationStatus:row.reconciliation_status,
    serviceOccurredAt:new Date(row.service_occurred_at).toISOString(),bookedAt:new Date(row.booked_at).toISOString(),serviceDay:row.service_day,bookedDay:row.booked_day,confirmedBy:row.confirmed_by,serviceStaff:{id:row.service_staff_id,name:row.service_staff_name},originalTotalFen:row.original_total_fen,pricingVersion:row.pricing_version,
    externalChannel:row.external_channel,businessReference:row.business_reference,receivedAt:row.received_at?new Date(row.received_at).toISOString():null,receivedDay:row.received_day,
    approvals:await readApprovals(tx,storeId,row.order_id),items:await readPricedItems(tx,storeId,row.order_id,row.pricing_version)};
}
