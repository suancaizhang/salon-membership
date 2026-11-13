import { sql } from 'drizzle-orm';
import type { Transaction } from '@salon/db';
import type { DailySummary } from '@salon/contracts';

export async function readDailySummary(tx: Transaction, storeId: string, day: string, now: Date): Promise<DailySummary> {
      const cash=await tx.execute<{amount:string;count:number}>(sql`SELECT COALESCE(sum(amount_fen),0)::text AS amount,count(*)::int AS count FROM cash_entries WHERE store_id=${storeId} AND method='cash' AND booked_day=${day}::date`);
      // Shanghai business day is a left-closed, right-open interval. Drafts are excluded.
      const dayFilter=sql`o.store_id=${storeId} AND o.status='completed'
        AND o.service_occurred_at>=(${day}::date::timestamp AT TIME ZONE 'Asia/Shanghai')
        AND o.service_occurred_at<((${day}::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')`;
      const services=await tx.execute<{amount:string;count:number}>(sql`SELECT COALESCE(sum(COALESCE((SELECT r.principal_fen FROM stored_value_receipts r WHERE r.store_id=o.store_id AND r.id=o.stored_value_receipt_id AND r.benefit_kind='punch_card'),o.total_fen)),0)::text AS amount,count(*)::int AS count FROM orders o WHERE ${dayFilter}`);
      const quantities=await tx.execute<{quantity:number}>(sql`SELECT COALESCE(sum(i.quantity),0)::int AS quantity FROM orders o JOIN order_items i ON i.store_id=o.store_id AND i.order_id=o.id WHERE ${dayFilter}`);
      const waived=await tx.execute<{count:number;amount:string}>(sql`SELECT count(*)::int AS count,COALESCE(sum(o.original_total_fen),0)::text AS amount FROM orders o WHERE ${dayFilter} AND o.waiver_receipt_id IS NOT NULL`);
      const external=await tx.execute<{amount:string;count:number}>(sql`SELECT COALESCE(sum(amount_fen),0)::text AS amount,count(*)::int AS count FROM cash_entries WHERE store_id=${storeId} AND method='external' AND received_day=${day}::date`);
      const externalBooked=await tx.execute<{amount:string;count:number}>(sql`SELECT COALESCE(sum(amount_fen),0)::text AS amount,count(*)::int AS count FROM cash_entries WHERE store_id=${storeId} AND method='external' AND booked_day=${day}::date`);
      const refundRows=await tx.execute<{actual:string;actual_count:number;booked:string;booked_count:number;correction:string;correction_count:number}>(sql`
        SELECT COALESCE(sum(amount_fen) FILTER(WHERE kind='refund' AND occurred_day=${day}::date),0)::text AS actual,
          count(*) FILTER(WHERE kind='refund' AND occurred_day=${day}::date)::int AS actual_count,
          COALESCE(sum(amount_fen) FILTER(WHERE kind='refund' AND booked_day=${day}::date),0)::text AS booked,
          count(*) FILTER(WHERE kind='refund' AND booked_day=${day}::date)::int AS booked_count,
          COALESCE(sum(amount_fen) FILTER(WHERE kind='correction' AND booked_day=${day}::date),0)::text AS correction,
          count(*) FILTER(WHERE kind='correction' AND booked_day=${day}::date)::int AS correction_count
        FROM cash_refunds WHERE store_id=${storeId} AND (occurred_day=${day}::date OR booked_day=${day}::date)`);
      const r=refundRows.rows[0];
      const punchIssue=(await tx.execute<{cash:string;principal:string;uses:number}>(sql`SELECT COALESCE(sum(c.amount_fen) FILTER(WHERE c.received_day=${day}::date),0)::text AS cash,COALESCE(sum(l.principal_fen) FILTER(WHERE c.booked_day=${day}::date),0)::text AS principal,COALESCE(sum(l.total_uses) FILTER(WHERE c.booked_day=${day}::date),0)::int AS uses FROM benefit_lots l JOIN prepay_closures c ON c.store_id=l.store_id AND c.id=l.id WHERE l.store_id=${storeId} AND l.kind='punch_card' AND (c.received_day=${day}::date OR c.booked_day=${day}::date)`)).rows[0];
      const punchUse=(await tx.execute<{value:string;uses:number}>(sql`SELECT COALESCE(sum(r.principal_fen),0)::text AS value,COALESCE(sum((p.snapshot->'card'->>'uses')::int),0)::int AS uses FROM stored_value_receipts r JOIN stored_value_plans p ON p.store_id=r.store_id AND p.id=r.id WHERE r.store_id=${storeId} AND r.benefit_kind='punch_card' AND (r.confirmed_at AT TIME ZONE 'Asia/Shanghai')::date=${day}::date`)).rows[0];
      const punchRestore=(await tx.execute<{value:string;uses:number}>(sql`SELECT COALESCE(sum(principal_fen),0)::text AS value,COALESCE(sum(uses),0)::int AS uses FROM punch_card_reversals WHERE store_id=${storeId} AND (reversed_at AT TIME ZONE 'Asia/Shanghai')::date=${day}::date`)).rows[0];
      const stored=(await tx.execute<{amount:string;principal:string;bonus:string;count:number}>(sql`SELECT COALESCE(sum(principal_fen+bonus_fen),0)::text AS amount,COALESCE(sum(principal_fen),0)::text AS principal,COALESCE(sum(bonus_fen),0)::text AS bonus,count(*)::int AS count FROM stored_value_receipts WHERE benefit_kind='stored_value' AND store_id=${storeId} AND confirmed_at>=(${day}::date::timestamp AT TIME ZONE 'Asia/Shanghai') AND confirmed_at<((${day}::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')`)).rows[0];
      const restored=(await tx.execute<{principal:string;bonus:string;uses:number}>(sql`SELECT COALESCE(sum(principal_fen) FILTER(WHERE uses=0),0)::text AS principal,COALESCE(sum(bonus_fen),0)::text AS bonus,COALESCE(sum(uses),0)::int AS uses FROM benefit_refund_results WHERE store_id=${storeId} AND outcome='completed' AND (completed_at AT TIME ZONE 'Asia/Shanghai')::date=${day}::date`)).rows[0];
      const punchRefund=(await tx.execute<{value:string}>(sql`SELECT COALESCE(sum(principal_fen),0)::text AS value FROM benefit_refund_results WHERE store_id=${storeId} AND outcome='completed' AND uses>0 AND (completed_at AT TIME ZONE 'Asia/Shanghai')::date=${day}::date`)).rows[0];
      const topups=(await tx.execute<{actual:string;count:number;booked:string;principal:string;bonus:string}>(sql`SELECT
       COALESCE(sum(amount_fen) FILTER(WHERE received_day=${day}::date),0)::text AS actual,
       count(*) FILTER(WHERE received_day=${day}::date)::int AS count,
       COALESCE(sum(amount_fen) FILTER(WHERE booked_day=${day}::date),0)::text AS booked,
       COALESCE(sum(principal_fen) FILTER(WHERE booked_day=${day}::date),0)::text AS principal,
       COALESCE(sum(bonus_fen) FILTER(WHERE booked_day=${day}::date),0)::text AS bonus
       FROM prepay_closures WHERE store_id=${storeId} AND kind='issued' AND (received_day=${day}::date OR booked_day=${day}::date)`)).rows[0];
      return {punchCards:{cashAmountFen:punchIssue.cash,issuedPrincipalFen:punchIssue.principal,issuedUses:punchIssue.uses,redeemedValueFen:punchUse.value,redeemedUses:punchUse.uses,restoredValueFen:(BigInt(punchRestore.value)+BigInt(punchRefund.value)).toString(),restoredUses:punchRestore.uses+restored.uses},storeId,businessDay:day,timeZone:'Asia/Shanghai',generatedAt:now.toISOString(),cash:{amountFen:cash.rows[0].amount,receiptCount:cash.rows[0].count,source:'manual_confirmation',reconciliationStatus:'unreconciled'},service:{amountFen:services.rows[0].amount,orderCount:services.rows[0].count,quantity:quantities.rows[0].quantity},waived:{orderCount:waived.rows[0].count,originalAmountFen:waived.rows[0].amount},external:{amountFen:external.rows[0].amount,receiptCount:external.rows[0].count},externalBooked:{amountFen:externalBooked.rows[0].amount,receiptCount:externalBooked.rows[0].count},
        storedValue:{amountFen:stored.amount,principalFen:stored.principal,bonusFen:stored.bonus,count:stored.count,restoredValueFen:(BigInt(restored.principal)+BigInt(restored.bonus)).toString(),restoredPrincipalFen:restored.principal,restoredBonusFen:restored.bonus},topups:{amountFen:topups.actual,count:topups.count,bookedAmountFen:topups.booked,principalIssuedFen:topups.principal,bonusIssuedFen:topups.bonus},refunds:{amountFen:r.actual,count:r.actual_count},refundBooked:{amountFen:r.booked,count:r.booked_count},corrections:{amountFen:r.correction,count:r.correction_count},cashNetFen:(BigInt(cash.rows[0].amount)+BigInt(topups.booked)-BigInt(r.booked)-BigInt(r.correction)).toString()};
}
