CREATE OR REPLACE FUNCTION check_topup_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a benefit_accounts; p bigint; g bigint; n integer;
BEGIN
 SELECT * INTO a FROM benefit_accounts WHERE store_id=NEW.store_id AND member_id=NEW.member_id;
 SELECT COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0),count(*) INTO p,g,n FROM benefit_entries WHERE store_id=NEW.store_id AND member_id=NEW.member_id;
 IF a.store_id IS NULL OR a.principal_fen<>p OR a.bonus_fen<>g OR a.version<>n THEN RAISE EXCEPTION 'benefit ledger projection mismatch' USING ERRCODE='23514'; END IF;
 IF a.principal_fen<>(SELECT COALESCE(sum(remaining_principal_fen),0) FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id)
 OR a.bonus_fen<>(SELECT COALESCE(sum(remaining_bonus_fen),0) FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id)
 THEN RAISE EXCEPTION 'benefit lot projection mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM prepay_closures c JOIN prepay_reservations r ON r.store_id=c.store_id AND r.id=c.reservation_id
 JOIN purchase_orders po ON po.store_id=r.store_id AND po.id=r.purchase_id
 LEFT JOIN benefit_lots l ON l.store_id=c.store_id AND l.id=c.id
 LEFT JOIN benefit_entries e ON e.store_id=l.store_id AND e.lot_id=l.id AND e.kind='issuance'
 WHERE c.store_id=NEW.store_id AND c.member_id=NEW.member_id AND
 ((c.kind='cancelled' AND (l.id IS NOT NULL OR e.id IS NOT NULL)) OR (c.kind='issued' AND
 (l.id IS NULL OR e.id IS NULL OR po.snapshot->'offer'->>'kind'<>'stored_value'
 OR c.bonus_fen<>(po.snapshot->'offer'->>'bonusFen')::bigint
 OR l.principal_fen<>c.principal_fen OR l.bonus_fen<>c.bonus_fen OR l.issued_at<>c.booked_at
 OR e.principal_fen<>l.principal_fen OR e.bonus_fen<>l.bonus_fen OR e.created_at<>l.issued_at))))
 THEN RAISE EXCEPTION 'topup receipt, lot and ledger must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION check_cash_order_consistency() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target_store uuid; target_order uuid;
BEGIN
  target_store:=NEW.store_id;
  IF TG_TABLE_NAME='orders' THEN target_order:=NEW.id; ELSE target_order:=NEW.order_id; END IF;
  IF EXISTS(SELECT 1 FROM orders o JOIN stored_value_receipts r ON r.store_id=o.store_id AND r.order_id=o.id AND r.id=o.stored_value_receipt_id
    JOIN stored_value_plans p ON p.store_id=r.store_id AND p.id=r.id WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed'
    AND o.cash_receipt_id IS NULL AND o.waiver_receipt_id IS NULL AND o.member_id=r.member_id AND o.customer_type='member'
    AND o.total_fen=r.principal_fen+r.bonus_fen AND o.completed_at=r.confirmed_at AND o.pricing_version=p.pricing_version
    AND o.service_occurred_at=(p.snapshot->'order'->>'serviceOccurredAt')::timestamptz)
  THEN RETURN NULL; END IF;
  IF EXISTS (
    SELECT 1 FROM orders o JOIN waiver_completions w ON w.store_id=o.store_id AND w.order_id=o.id AND w.id=o.waiver_receipt_id
    JOIN order_approvals a ON a.store_id=o.store_id AND a.order_id=o.id AND a.version=w.pricing_version
    WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed' AND o.total_fen=0 AND o.cash_receipt_id IS NULL
      AND o.pricing_version=w.pricing_version AND a.kind='waiver' AND a.approved_total_fen=0
      AND o.completed_at=w.booked_at AND o.service_occurred_at=w.service_occurred_at
  ) THEN RETURN NULL; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM orders o JOIN cash_entries c ON c.store_id=o.store_id AND c.order_id=o.id AND c.id=o.cash_receipt_id
    WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed' AND o.waiver_receipt_id IS NULL
      AND o.total_fen=c.amount_fen AND o.completed_at=c.booked_at AND o.service_occurred_at=c.service_occurred_at AND o.pricing_version=c.pricing_version
      AND o.total_fen=(SELECT sum(COALESCE(p.payable_fen,i.line_total_fen)) FROM order_items i LEFT JOIN order_price_items p
        ON p.store_id=i.store_id AND p.order_id=i.order_id AND p.line_number=i.line_number AND p.version=o.pricing_version WHERE i.store_id=o.store_id AND i.order_id=o.id)
  ) THEN RAISE EXCEPTION 'receipt and completed order must commit together' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
ALTER FUNCTION check_order_pricing() SECURITY DEFINER;
ALTER FUNCTION check_order_pricing() SET search_path=pg_catalog,public,pg_temp;
CREATE FUNCTION check_stored_value_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE pid uuid; r stored_value_receipts; p stored_value_plans;
BEGIN
 IF TG_TABLE_NAME='stored_value_receipts' THEN pid:=NEW.id; ELSE pid:=NEW.settlement_id; END IF;
 SELECT * INTO r FROM stored_value_receipts WHERE store_id=NEW.store_id AND id=pid;
 SELECT * INTO p FROM stored_value_plans WHERE store_id=NEW.store_id AND id=pid;
 IF r.id IS NULL OR p.id IS NULL OR r.member_id<>p.member_id OR r.confirmed_at<p.created_at
 OR (p.snapshot->'order'->>'serviceOccurredAt')::timestamptz>p.created_at
 OR r.principal_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid)
 OR r.bonus_fen<>(SELECT COALESCE(sum(bonus_fen),0) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid)
 OR NOT EXISTS(SELECT 1 FROM orders o WHERE o.store_id=r.store_id AND o.id=r.order_id AND o.stored_value_receipt_id=pid AND o.status='completed' AND o.total_fen=r.principal_fen+r.bonus_fen)
 THEN RAISE EXCEPTION 'stored receipt, allocations and completed order must commit together' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM order_items i LEFT JOIN order_price_items v ON v.store_id=i.store_id AND v.order_id=i.order_id AND v.line_number=i.line_number AND v.version=p.pricing_version
 WHERE i.store_id=r.store_id AND i.order_id=r.order_id AND COALESCE(v.payable_fen,i.line_total_fen)<>(SELECT COALESCE(sum(end_fen-start_fen),0) FROM benefit_allocations a WHERE a.store_id=r.store_id AND a.settlement_id=pid AND a.line_number=i.line_number))
 OR EXISTS(SELECT 1 FROM benefit_allocations a JOIN benefit_lots l ON l.store_id=a.store_id AND l.id=a.lot_id
 JOIN prepay_closures c ON c.store_id=l.store_id AND c.id=l.id JOIN prepay_reservations pr ON pr.store_id=c.store_id AND pr.id=c.reservation_id
 JOIN purchase_orders po ON po.store_id=pr.store_id AND po.id=pr.purchase_id
 WHERE a.store_id=r.store_id AND a.settlement_id=pid AND (a.member_id<>r.member_id OR po.subject_version<>p.subject_version
 OR a.principal_fen<>floor(a.end_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor(a.start_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))
 OR NOT EXISTS(SELECT 1 FROM order_items i CROSS JOIN jsonb_array_elements(po.snapshot->'offer'->'services') svc WHERE i.store_id=r.store_id AND i.order_id=r.order_id AND i.line_number=a.line_number AND svc->>'serviceId'=i.service_id::text)))
 THEN RAISE EXCEPTION 'stored service allocation mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM benefit_allocations a WHERE a.store_id=r.store_id AND a.settlement_id=pid GROUP BY a.lot_id HAVING
 NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=r.store_id AND e.settlement_id=pid AND e.lot_id=a.lot_id AND e.kind='consumption' AND e.principal_fen=-sum(a.principal_fen) AND e.bonus_fen=-sum(a.bonus_fen)))
 OR (SELECT count(*) FROM benefit_entries WHERE store_id=r.store_id AND settlement_id=pid)<>(SELECT count(DISTINCT lot_id) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid)
 THEN RAISE EXCEPTION 'stored debit ledger mismatch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stored_receipt_bundle AFTER INSERT ON stored_value_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_stored_value_bundle();
CREATE CONSTRAINT TRIGGER stored_allocation_bundle AFTER INSERT ON benefit_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_stored_value_bundle();
CREATE CONSTRAINT TRIGGER stored_debit_bundle AFTER INSERT ON benefit_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.kind='consumption') EXECUTE FUNCTION check_stored_value_bundle();
