import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database, Transaction } from '@salon/db';
import { requestCashRefundInput, completeCashRefundInput, dailySummaryDay, type RequestCashRefundInput, type CashRefundRequest, type CompleteCashRefundInput, type CashRefund, type OwnerCashRefundList } from '@salon/contracts';
import { BusinessError, type Onboarding } from './index';
import { inMerchantStore } from './merchant-store';
import { digest } from './crypto';
import { readReceipt } from './settlement-receipts';

interface RequestRow extends Record<string, unknown> { id: string; store_id: string; order_id: string; receipt_id: string; kind: 'refund' | 'correction'; reason: string; requested_by: string; requested_at: string; request_hash: string }
interface RefundRow extends Record<string, unknown> { id: string; receipt_number: string; amount_fen: string; kind: 'refund' | 'correction'; evidence: string; confirmed_by: string; occurred_at: string; occurred_day: string; booked_at: string; booked_day: string; request_hash: string }
const refundSummary = (r: RefundRow): CashRefund => ({ id: r.id, number: r.receipt_number, amountFen: r.amount_fen, kind: r.kind, evidence: r.evidence, confirmedBy: r.confirmed_by,
  occurredAt: new Date(r.occurred_at).toISOString(), occurredDay: r.occurred_day, bookedAt: new Date(r.booked_at).toISOString(), bookedDay: r.booked_day, source: 'manual_confirmation', reconciliationStatus: 'unreconciled' });
async function readRequest(tx: Transaction, storeId: string, orderId: string): Promise<CashRefundRequest | null> {
  const result = await tx.execute<RequestRow>(sql`SELECT * FROM cash_refund_requests WHERE store_id=${storeId} AND order_id=${orderId}`);
  const r = result.rows[0];
  const completed = r ? await tx.execute<RefundRow>(sql`SELECT * FROM cash_refunds WHERE store_id=${storeId} AND application_id=${r.id}`) : null;
  return r ? { id: r.id, storeId: r.store_id, orderId: r.order_id, receiptId: r.receipt_id, kind: r.kind, reason: r.reason,
    requestedBy: r.requested_by, requestedAt: new Date(r.requested_at).toISOString(), completion: completed?.rows[0] ? refundSummary(completed.rows[0]) : null } : null;
}

export class CashRefunds {
  constructor(private readonly options: { db: Database; onboarding: Onboarding; now?: () => Date }) {}
  async listForOwner(token: string, storeId: string, rawDay?: string, orderId?: string): Promise<OwnerCashRefundList> {
    const day = rawDay === undefined ? undefined : dailySummaryDay.parse(rawDay);
    return inMerchantStore({ ...this.options, concealStore: true }, token, storeId, true, async tx => {
      const limit = 100;
      const result = await tx.execute<{ id: string; order_id: string }>(sql`SELECT c.id,c.order_id FROM cash_entries c
        LEFT JOIN cash_refund_requests a ON a.store_id=c.store_id AND a.receipt_id=c.id
        LEFT JOIN cash_refunds f ON f.store_id=c.store_id AND f.receipt_id=c.id
        WHERE c.store_id=${storeId} AND c.method='cash'
          ${day ? sql`AND (f.occurred_day=${day}::date OR f.booked_day=${day}::date)` : sql``}
          ${orderId ? sql`AND c.order_id=${orderId}` : sql``}
        ORDER BY (a.id IS NOT NULL AND f.id IS NULL) DESC,COALESCE(f.booked_at,a.requested_at,c.booked_at) DESC,c.id LIMIT ${limit + 1}`);
      const items: OwnerCashRefundList['items'] = [];
      for (const row of result.rows.slice(0, limit)) items.push({ receipt: await readReceipt(tx, storeId, row.id), request: await readRequest(tx, storeId, row.order_id) });
      return { storeId, items, limit, hasMore: result.rows.length > limit };
    });
  }
  async complete(token: string, storeId: string, applicationId: string, raw: CompleteCashRefundInput): Promise<CashRefundRequest> {
    const input = completeCashRefundInput.parse(raw); const occurredAt = new Date(input.occurredAt).toISOString();
    const hash = digest(JSON.stringify({ applicationId, ...input, occurredAt }));
    return inMerchantStore({ ...this.options, concealStore: true }, token, storeId, true, async (tx, actor) => {
      const found = await tx.execute<RequestRow>(sql`SELECT * FROM cash_refund_requests WHERE store_id=${storeId} AND id=${applicationId}`);
      const application = found.rows[0];
      if (!application) throw new BusinessError('REFUND_NOT_FOUND', '退款申请不存在或不属于本店', 404);
      const previous = await tx.execute<RefundRow>(sql`SELECT * FROM cash_refunds WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '请求编号已用于不同的退款处理', 409);
        return (await readRequest(tx, storeId, application.order_id))!;
      }
      if ((await readRequest(tx, storeId, application.order_id))?.completion) throw new BusinessError('REFUND_ALREADY_COMPLETED', '本单已处理完成，请查看原处理凭证，勿再次交付现金', 409);
      if (application.kind !== input.kind) throw new BusinessError('REFUND_KIND_MISMATCH', '处理类型与原申请不一致', 409);
      const receipt = await tx.execute<{ amount_fen: string; booked_at: string }>(sql`SELECT amount_fen,booked_at FROM cash_entries WHERE store_id=${storeId} AND id=${application.receipt_id}`);
      const bookedAt = (this.options.now?.() || new Date()).toISOString();
      if (occurredAt > bookedAt || occurredAt < new Date(receipt.rows[0].booked_at).toISOString()) throw new BusinessError('INVALID_REFUND_TIME', '处理发生时间必须介于原收款和当前记账时间之间', 400);
      const id = randomUUID();
      await tx.execute(sql`INSERT INTO cash_refunds(id,store_id,order_id,receipt_id,application_id,kind,request_id,request_hash,receipt_number,amount_fen,evidence,cash_returned,no_cash_collected,confirmed_by,occurred_at,booked_at)
        VALUES(${id},${storeId},${application.order_id},${application.receipt_id},${applicationId},${input.kind},${input.requestId},${hash},${'TK-'+id.toUpperCase()},${receipt.rows[0].amount_fen},${input.evidence},${input.kind === 'refund'},${input.kind === 'correction'},${actor.userId},${occurredAt},${bookedAt})`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},${input.kind === 'refund' ? 'cash_refund.completed' : 'cash_refund.corrected'},${id})`);
      return (await readRequest(tx, storeId, application.order_id))!;
    });
  }
  async request(token: string, storeId: string, orderId: string, raw: RequestCashRefundInput, ownerOnly = false): Promise<CashRefundRequest> {
    const input = requestCashRefundInput.parse(raw); const hash = digest(JSON.stringify({ orderId, ...input }));
    return inMerchantStore({ ...this.options, concealStore: ownerOnly }, token, storeId, ownerOnly, async (tx, actor) => {
      const previous = await tx.execute<RequestRow>(sql`SELECT * FROM cash_refund_requests WHERE store_id=${storeId} AND request_id=${input.requestId}`);
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash) throw new BusinessError('IDEMPOTENCY_CONFLICT', '请求编号已用于不同的退款申请', 409);
        return (await readRequest(tx, storeId, previous.rows[0].order_id))!;
      }
      const existing = await readRequest(tx, storeId, orderId);
      if (existing) {
        if (existing.kind !== input.kind || existing.reason !== input.reason) throw new BusinessError('REFUND_ALREADY_REQUESTED', '本单已有申请，请核对原申请和处理进展', 409);
        return existing;
      }
      const receipt = await tx.execute<{ id: string }>(sql`SELECT c.id FROM orders o JOIN cash_entries c ON c.store_id=o.store_id AND c.id=o.cash_receipt_id
        WHERE o.store_id=${storeId} AND o.id=${orderId} AND o.status='completed' AND c.method='cash'`);
      if (!receipt.rows[0]) throw new BusinessError('CASH_ORDER_NOT_FOUND', '没有可处理的本店现金已结算单', 404);
      const id = randomUUID(); const at = (this.options.now?.() || new Date()).toISOString();
      await tx.execute(sql`INSERT INTO cash_refund_requests(id,store_id,order_id,receipt_id,request_id,request_hash,kind,reason,requested_by,requested_at)
        VALUES(${id},${storeId},${orderId},${receipt.rows[0].id},${input.requestId},${hash},${input.kind},${input.reason},${actor.userId},${at})`);
      await tx.execute(sql`INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(${randomUUID()},${storeId},${actor.userId},'cash_refund.requested',${id})`);
      return (await readRequest(tx, storeId, orderId))!;
    });
  }
  async getForOrder(token: string, storeId: string, orderId: string): Promise<CashRefundRequest | null> {
    return inMerchantStore(this.options, token, storeId, false, async tx => {
      const order = await tx.execute(sql`SELECT id FROM orders WHERE store_id=${storeId} AND id=${orderId}`);
      if (!order.rows.length) throw new BusinessError('ORDER_NOT_FOUND', '订单不存在或不属于本店', 404);
      return readRequest(tx, storeId, orderId);
    });
  }
}
