-- T22: a separate unknown bucket; database projections never reinterpret it as refundable principal.


ALTER TABLE benefit_accounts ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE benefit_lots ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE benefit_entries ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0;

ALTER TABLE benefit_allocations ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE stored_value_receipts ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE mixed_settlements ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE mixed_holds ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE mixed_receipts ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE benefit_restoration_parts ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE benefit_refund_results ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE channel_refund_parts ADD COLUMN unknown_fen bigint NOT NULL DEFAULT 0 CHECK(unknown_fen>=0);

ALTER TABLE benefit_lots ADD COLUMN remaining_unknown_fen bigint NOT NULL DEFAULT 0 CHECK(remaining_unknown_fen BETWEEN 0 AND unknown_fen);

ALTER TABLE stored_value_receipts ADD COLUMN balance_unknown_fen bigint NOT NULL DEFAULT 0 CHECK(balance_unknown_fen>=0);

ALTER TABLE benefit_lots DROP CONSTRAINT benefit_lots_principal_fen_check;
ALTER TABLE benefit_lots ADD CONSTRAINT benefit_lots_principal_fen_check CHECK(principal_fen>=0 AND (principal_fen>0 OR (opening_row_id IS NOT NULL AND (unknown_fen>0 OR (kind='punch_card' AND NOT basis_known)))));

ALTER TABLE benefit_restoration_parts DROP CONSTRAINT benefit_restoration_parts_check;
ALTER TABLE benefit_restoration_parts ADD CONSTRAINT benefit_restoration_parts_check CHECK ((((allocation_id IS NOT NULL) AND (claim_id IS NULL) AND (start_fen IS NOT NULL) AND (end_fen IS NOT NULL) AND (start_fen >= 0) AND (end_fen > start_fen) AND (ordinal IS NULL) AND ((principal_fen + bonus_fen + unknown_fen) = (end_fen - start_fen))) OR ((allocation_id IS NULL) AND (claim_id IS NOT NULL) AND (start_fen IS NULL) AND (end_fen IS NULL) AND (ordinal IS NOT NULL) AND (ordinal > 0) AND (bonus_fen = 0))));

ALTER TABLE benefit_allocations DROP CONSTRAINT benefit_allocations_check1;
ALTER TABLE benefit_allocations ADD CONSTRAINT benefit_allocations_check1 CHECK (((principal_fen + bonus_fen + unknown_fen) = (end_fen - start_fen)));

ALTER TABLE stored_value_receipts DROP CONSTRAINT stored_value_receipts_check;
ALTER TABLE stored_value_receipts ADD CONSTRAINT stored_value_receipts_check CHECK ((((benefit_kind = 'stored_value'::text) AND ((principal_fen + bonus_fen + unknown_fen) > 0) AND (confirmation_mode = 'online'::text)) OR ((benefit_kind = 'punch_card'::text) AND (bonus_fen = 0) AND (punch_remaining_uses IS NOT NULL))));

ALTER TABLE benefit_refund_results DROP CONSTRAINT benefit_refund_results_check;
ALTER TABLE benefit_refund_results ADD CONSTRAINT benefit_refund_results_check CHECK ((((outcome = 'completed'::text) AND (((principal_fen + bonus_fen + unknown_fen) > 0) OR (uses > 0))) OR ((outcome = 'cancelled'::text) AND (principal_fen = 0) AND (bonus_fen = 0) AND (uses = 0))));

ALTER TABLE benefit_lots DROP CONSTRAINT benefit_lots_check1;
ALTER TABLE benefit_lots ADD CONSTRAINT benefit_lots_check1 CHECK ((((consumed_fen >= 0) AND (consumed_fen <= (principal_fen + bonus_fen + unknown_fen))) AND (consumed_fen = (((principal_fen + bonus_fen + unknown_fen) - remaining_principal_fen) - remaining_bonus_fen - remaining_unknown_fen))));

ALTER TABLE mixed_settlements DROP CONSTRAINT mixed_settlements_check;
ALTER TABLE mixed_settlements ADD CONSTRAINT mixed_settlements_check CHECK (((total_fen = (stored_fen + supplement_fen)) AND (stored_fen = (principal_fen + bonus_fen + unknown_fen)) AND (expires_at > created_at)));

ALTER TABLE mixed_holds DROP CONSTRAINT mixed_holds_check1;
ALTER TABLE mixed_holds ADD CONSTRAINT mixed_holds_check1 CHECK ((((principal_fen + bonus_fen + unknown_fen) = (end_fen - start_fen)) AND (num_nonnulls(released_at, consumed_at) <= 1)));

ALTER TABLE mixed_receipts DROP CONSTRAINT mixed_receipts_check;
ALTER TABLE mixed_receipts ADD CONSTRAINT mixed_receipts_check CHECK (((stored_fen > 0) AND (supplement_fen > 0) AND (stored_fen = (principal_fen + bonus_fen + unknown_fen))));

ALTER TABLE channel_refund_parts DROP CONSTRAINT channel_refund_parts_check;
ALTER TABLE channel_refund_parts ADD CONSTRAINT channel_refund_parts_check CHECK (((start_fen >= 0) AND (end_fen > start_fen) AND (principal_fen >= 0) AND (bonus_fen >= 0) AND ((principal_fen + bonus_fen + unknown_fen) = (end_fen - start_fen))));

ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_check;
ALTER TABLE benefit_entries ADD CONSTRAINT benefit_entries_check CHECK ((((kind = 'issuance'::text) AND (id = lot_id) AND (settlement_id IS NULL) AND (principal_fen > 0) AND (bonus_fen >= 0) AND (uses_delta >= 0) AND (reversal_id IS NULL) AND (restoration_id IS NULL)) OR ((kind = 'consumption'::text) AND (settlement_id IS NOT NULL) AND (principal_fen <= 0) AND (bonus_fen <= 0) AND ((principal_fen + bonus_fen + unknown_fen) < 0) AND (uses_delta = 0) AND (reversal_id IS NULL) AND (restoration_id IS NULL)) OR ((kind = 'pass_redemption'::text) AND (settlement_id IS NOT NULL) AND (principal_fen <= 0) AND (bonus_fen = 0) AND (uses_delta < 0) AND (reversal_id IS NULL) AND (restoration_id IS NULL)) OR ((kind = 'pass_restoration'::text) AND (settlement_id IS NOT NULL) AND (principal_fen >= 0) AND (bonus_fen = 0) AND (uses_delta > 0) AND (reversal_id IS NOT NULL) AND (restoration_id IS NULL)) OR ((kind = 'consumption_restoration'::text) AND (settlement_id IS NOT NULL) AND (principal_fen >= 0) AND (bonus_fen >= 0) AND ((principal_fen + bonus_fen + unknown_fen) > 0) AND (uses_delta = 0) AND (reversal_id IS NULL) AND (restoration_id IS NOT NULL)) OR ((kind = 'pass_refund'::text) AND (settlement_id IS NOT NULL) AND (principal_fen >= 0) AND (bonus_fen = 0) AND (uses_delta > 0) AND (reversal_id IS NULL) AND (restoration_id IS NOT NULL)) OR ((kind = 'card_return'::text) AND (settlement_id IS NULL) AND (reversal_id IS NULL) AND (restoration_id IS NULL) AND (principal_fen <= 0) AND (bonus_fen <= 0) AND (uses_delta <= 0) AND (((principal_fen + bonus_fen + unknown_fen) < 0) OR (uses_delta < 0))) OR ((kind = 'mixed_consumption'::text) AND (mixed_id IS NOT NULL) AND (settlement_id IS NULL) AND (uses_delta = 0) AND (principal_fen <= 0) AND (bonus_fen <= 0) AND ((principal_fen + bonus_fen + unknown_fen) < 0) AND (reversal_id IS NULL) AND (restoration_id IS NULL) AND (card_return_id IS NULL)) OR ((kind = 'mixed_restoration'::text) AND (channel_refund_item_id IS NOT NULL) AND (mixed_id IS NOT NULL) AND (settlement_id IS NULL) AND (principal_fen >= 0) AND (bonus_fen >= 0) AND ((principal_fen + bonus_fen + unknown_fen) > 0) AND (uses_delta = 0) AND (reversal_id IS NULL) AND (restoration_id IS NULL) AND (card_return_id IS NULL))) OR (kind='opening' AND id=lot_id AND principal_fen>=0 AND bonus_fen>=0 AND unknown_fen>=0 AND uses_delta>=0 AND settlement_id IS NULL AND reversal_id IS NULL AND restoration_id IS NULL AND card_return_id IS NULL AND mixed_id IS NULL AND channel_refund_item_id IS NULL));


CREATE FUNCTION salon_opening_projection() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;v bigint:=0;
BEGIN
 IF TG_TABLE_NAME='benefit_lots' THEN
 IF NEW.unknown_fen>0 THEN NEW.remaining_unknown_fen:=NEW.unknown_fen-NEW.consumed_fen;END IF;RETURN NEW;
 ELSIF TG_TABLE_NAME IN ('benefit_allocations','mixed_holds','benefit_restoration_parts','channel_refund_parts') THEN
 SELECT * INTO l FROM benefit_lots WHERE store_id=NEW.store_id AND id=NEW.lot_id;
 IF l.unknown_fen>0 THEN
 IF NEW.principal_fen<>0 OR NEW.bonus_fen<>0 THEN RAISE EXCEPTION 'unknown balance cannot become principal or gift';END IF;
 NEW.unknown_fen:=NEW.end_fen-NEW.start_fen;
 ELSIF NEW.unknown_fen<>0 THEN RAISE EXCEPTION 'unexpected unknown amount';END IF;RETURN NEW;
 ELSIF TG_TABLE_NAME='stored_value_receipts' THEN
 SELECT COALESCE((snapshot->>'unknownFen')::bigint,0) INTO v FROM stored_value_plans WHERE store_id=NEW.store_id AND id=NEW.id;
 NEW.unknown_fen:=v;SELECT unknown_fen-v INTO NEW.balance_unknown_fen FROM benefit_accounts WHERE store_id=NEW.store_id AND member_id=NEW.member_id;RETURN NEW;
 ELSIF TG_TABLE_NAME='mixed_settlements' THEN NEW.unknown_fen:=COALESCE((NEW.snapshot->>'unknownFen')::bigint,0);RETURN NEW;
 ELSIF TG_TABLE_NAME='mixed_receipts' THEN SELECT unknown_fen INTO NEW.unknown_fen FROM mixed_settlements WHERE id=NEW.id;RETURN NEW;
 ELSIF TG_TABLE_NAME='benefit_refund_results' THEN
 IF NEW.outcome='completed' THEN SELECT COALESCE((snapshot->>'unknownFen')::bigint,0) INTO NEW.unknown_fen FROM benefit_refund_requests WHERE id=NEW.id;END IF;RETURN NEW;
 ELSIF TG_TABLE_NAME='benefit_entries' THEN
 SELECT * INTO l FROM benefit_lots WHERE store_id=NEW.store_id AND id=NEW.lot_id;
 IF l.unknown_fen>0 THEN
 CASE NEW.kind
 WHEN 'opening' THEN v:=l.remaining_unknown_fen;
 WHEN 'consumption' THEN SELECT -COALESCE(sum(unknown_fen),0) INTO v FROM benefit_allocations WHERE store_id=NEW.store_id AND settlement_id=NEW.settlement_id AND lot_id=NEW.lot_id;
 WHEN 'consumption_restoration' THEN SELECT COALESCE(sum(unknown_fen),0) INTO v FROM benefit_restoration_parts WHERE result_id=NEW.restoration_id AND lot_id=NEW.lot_id;
 WHEN 'mixed_consumption' THEN SELECT -COALESCE(sum(unknown_fen),0) INTO v FROM mixed_holds WHERE mixed_id=NEW.mixed_id AND lot_id=NEW.lot_id;
 WHEN 'mixed_restoration' THEN SELECT COALESCE(sum(unknown_fen),0) INTO v FROM channel_refund_parts WHERE item_id=NEW.channel_refund_item_id AND lot_id=NEW.lot_id;
 ELSE RAISE EXCEPTION 'unknown opening amount requires historical refund review';END CASE;
 NEW.unknown_fen:=v;
 ELSIF NEW.unknown_fen<>0 THEN RAISE EXCEPTION 'unexpected unknown ledger amount';END IF;
 RETURN NEW;
 END IF;RAISE EXCEPTION 'unexpected opening projection table';
END $$;
CREATE FUNCTION salon_unknown_account() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.unknown_fen<>0 THEN UPDATE benefit_accounts SET unknown_fen=unknown_fen+NEW.unknown_fen WHERE store_id=NEW.store_id AND member_id=NEW.member_id;END IF;
 IF NEW.kind='opening' AND EXISTS(SELECT 1 FROM benefit_lots WHERE store_id=NEW.store_id AND id=NEW.lot_id AND NOT basis_known) THEN UPDATE benefit_accounts SET principal_known=false WHERE store_id=NEW.store_id AND member_id=NEW.member_id;END IF;
 RETURN NULL;
END $$;


CREATE TRIGGER opening_projection BEFORE INSERT OR UPDATE OF consumed_fen ON benefit_lots FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON benefit_entries FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON benefit_allocations FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON stored_value_receipts FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON mixed_settlements FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON mixed_holds FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON mixed_receipts FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON benefit_restoration_parts FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON benefit_refund_results FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER opening_projection BEFORE INSERT ON channel_refund_parts FOR EACH ROW EXECUTE FUNCTION salon_opening_projection();

CREATE TRIGGER unknown_account AFTER INSERT ON benefit_entries FOR EACH ROW EXECUTE FUNCTION salon_unknown_account();

CREATE OR REPLACE FUNCTION public.check_topup_bundle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE a benefit_accounts; p bigint; g bigint; n integer;
BEGIN
 SELECT * INTO a FROM benefit_accounts WHERE store_id=NEW.store_id AND member_id=NEW.member_id;
 SELECT COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0),count(*) INTO p,g,n FROM benefit_entries WHERE store_id=NEW.store_id AND member_id=NEW.member_id;
 IF a.store_id IS NULL OR a.principal_fen<>p OR a.bonus_fen<>g OR a.version<>n OR a.unknown_fen<>(SELECT COALESCE(sum(unknown_fen),0) FROM benefit_entries WHERE store_id=NEW.store_id AND member_id=NEW.member_id) OR a.unknown_fen<>(SELECT COALESCE(sum(remaining_unknown_fen),0) FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id) THEN RAISE EXCEPTION 'benefit ledger projection mismatch' USING ERRCODE='23514'; END IF;
 IF a.principal_fen<>(SELECT COALESCE(sum(remaining_principal_fen),0) FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id)
 OR a.bonus_fen<>(SELECT COALESCE(sum(remaining_bonus_fen),0) FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id)
 THEN RAISE EXCEPTION 'benefit lot projection mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM prepay_closures c JOIN prepay_reservations r ON r.store_id=c.store_id AND r.id=c.reservation_id
 JOIN purchase_orders po ON po.store_id=r.store_id AND po.id=r.purchase_id
 LEFT JOIN benefit_lots l ON l.store_id=c.store_id AND l.id=c.id
 LEFT JOIN benefit_entries e ON e.store_id=l.store_id AND e.lot_id=l.id AND e.kind='issuance'
 WHERE c.store_id=NEW.store_id AND c.member_id=NEW.member_id AND
 ((c.kind='cancelled' AND (l.id IS NOT NULL OR e.id IS NOT NULL)) OR (c.kind='issued' AND
 (l.id IS NULL OR e.id IS NULL OR po.snapshot->'offer'->>'kind'<>l.kind OR e.uses_delta<>COALESCE(l.total_uses,0)
 OR (l.kind='punch_card' AND (l.total_uses IS DISTINCT FROM (po.snapshot->'offer'->>'totalUses')::int OR l.service_id IS DISTINCT FROM (po.snapshot->'offer'->'services'->0->>'serviceId')::uuid))
 OR c.bonus_fen<>(po.snapshot->'offer'->>'bonusFen')::bigint
 OR l.principal_fen<>c.principal_fen OR l.bonus_fen<>c.bonus_fen OR l.issued_at<>c.booked_at
 OR e.principal_fen<>l.principal_fen OR e.bonus_fen<>l.bonus_fen OR e.created_at<>l.issued_at))))
 THEN RAISE EXCEPTION 'topup receipt, lot and ledger must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.check_cash_order_consistency()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE target_store uuid; target_order uuid;
BEGIN
  target_store:=NEW.store_id;
  IF TG_TABLE_NAME='orders' THEN target_order:=NEW.id; ELSE target_order:=NEW.order_id; END IF;
  IF EXISTS(SELECT 1 FROM orders o JOIN mixed_receipts r ON r.store_id=o.store_id AND r.id=o.mixed_receipt_id AND r.order_id=o.id WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed' AND o.total_fen=r.stored_fen+r.supplement_fen AND o.mixed_plan_id=r.id AND o.member_id=r.member_id AND o.completed_at=r.booked_at) THEN RETURN NULL;END IF;
  IF EXISTS(SELECT 1 FROM orders o JOIN payment_receipts r ON r.store_id=o.store_id AND r.id=o.payment_receipt_id AND r.order_id=o.id
    JOIN payment_attempts a ON a.id=r.id WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed'
    AND o.total_fen=r.amount_fen AND o.pricing_version=a.pricing_version AND o.payment_attempt_id=a.id
    AND o.completed_at=r.booked_at AND o.service_occurred_at=a.service_occurred_at
    AND num_nonnulls(o.cash_receipt_id,o.waiver_receipt_id,o.stored_value_receipt_id)=0) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM orders o JOIN stored_value_receipts r ON r.store_id=o.store_id AND r.order_id=o.id AND r.id=o.stored_value_receipt_id
    JOIN stored_value_plans p ON p.store_id=r.store_id AND p.id=r.id WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed'
    AND o.cash_receipt_id IS NULL AND o.waiver_receipt_id IS NULL AND o.member_id=r.member_id AND o.customer_type='member'
    AND (r.benefit_kind='punch_card' OR o.total_fen=r.principal_fen+r.bonus_fen+r.unknown_fen) AND o.completed_at=r.confirmed_at AND o.pricing_version=p.pricing_version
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
END $function$;

CREATE OR REPLACE FUNCTION public.check_stored_value_bundle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE pid uuid; r stored_value_receipts; p stored_value_plans;
BEGIN
 IF TG_TABLE_NAME='stored_value_receipts' THEN pid:=NEW.id; ELSE pid:=NEW.settlement_id; END IF;
 SELECT * INTO r FROM stored_value_receipts WHERE store_id=NEW.store_id AND id=pid;
 SELECT * INTO p FROM stored_value_plans WHERE store_id=NEW.store_id AND id=pid;
 IF p.benefit_kind='punch_card' THEN RETURN NULL; END IF;
 IF r.unknown_fen<>(SELECT COALESCE(sum(unknown_fen),0) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid) OR r.id IS NULL OR p.id IS NULL OR r.member_id<>p.member_id OR r.confirmed_at<p.created_at
 OR (p.snapshot->'order'->>'serviceOccurredAt')::timestamptz>p.created_at
 OR r.principal_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid)
 OR r.bonus_fen<>(SELECT COALESCE(sum(bonus_fen),0) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid)
 OR NOT EXISTS(SELECT 1 FROM orders o WHERE o.store_id=r.store_id AND o.id=r.order_id AND o.stored_value_receipt_id=pid AND o.status='completed' AND o.total_fen=r.principal_fen+r.bonus_fen+r.unknown_fen)
 THEN RAISE EXCEPTION 'stored receipt, allocations and completed order must commit together' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM order_items i LEFT JOIN order_price_items v ON v.store_id=i.store_id AND v.order_id=i.order_id AND v.line_number=i.line_number AND v.version=p.pricing_version
 WHERE i.store_id=r.store_id AND i.order_id=r.order_id AND COALESCE(v.payable_fen,i.line_total_fen)<>(SELECT COALESCE(sum(end_fen-start_fen),0) FROM benefit_allocations a WHERE a.store_id=r.store_id AND a.settlement_id=pid AND a.line_number=i.line_number))
 OR EXISTS(SELECT 1 FROM benefit_allocations a JOIN benefit_lots l ON l.store_id=a.store_id AND l.id=a.lot_id
 JOIN benefit_sources po ON po.store_id=l.store_id AND po.lot_id=l.id
 WHERE a.store_id=r.store_id AND a.settlement_id=pid AND (l.kind<>'stored_value' OR a.member_id<>r.member_id OR po.subject_version<>p.subject_version
 OR a.principal_fen<>floor(a.end_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))-floor(a.start_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))
 OR NOT EXISTS(SELECT 1 FROM order_items i CROSS JOIN jsonb_array_elements(po.snapshot->'offer'->'services') svc WHERE i.store_id=r.store_id AND i.order_id=r.order_id AND i.line_number=a.line_number AND svc->>'serviceId'=i.service_id::text)))
 THEN RAISE EXCEPTION 'stored service allocation mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM benefit_allocations a WHERE a.store_id=r.store_id AND a.settlement_id=pid GROUP BY a.lot_id HAVING
 NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=r.store_id AND e.settlement_id=pid AND e.lot_id=a.lot_id AND e.kind='consumption' AND e.principal_fen=-sum(a.principal_fen) AND e.bonus_fen=-sum(a.bonus_fen)))
 OR (SELECT count(*) FROM benefit_entries WHERE store_id=r.store_id AND settlement_id=pid AND kind='consumption')<>(SELECT count(DISTINCT lot_id) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid)
 THEN RAISE EXCEPTION 'stored debit ledger mismatch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.salon_confirm_stored_value(s uuid, pid uuid, token text, sh text, rid uuid, rh text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE p stored_value_plans; a benefit_accounts; previous stored_value_receipts; x record; l benefit_lots; idx integer:=0;
 actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid; at timestamptz:=statement_timestamp(); st text;
BEGIN
 IF current_setting('app.client',true) IS DISTINCT FROM 'customer' OR actor IS NULL THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;
 IF NOT FOUND OR NOT salon_benefit_access(s,p.member_id) OR NOT EXISTS(SELECT 1 FROM member_bindings WHERE store_id=s AND id=p.binding_id AND customer_id=actor AND revoked_at IS NULL)
 THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 IF p.benefit_kind<>'stored_value' THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 IF p.token_hash<>token OR p.snapshot_hash<>sh THEN RAISE EXCEPTION 'STORED_CONFIRMATION_MISMATCH'; END IF;
 SELECT * INTO previous FROM stored_value_receipts WHERE store_id=s AND request_id=rid;
 IF FOUND THEN
  IF previous.id<>pid OR previous.request_hash<>rh OR previous.confirmed_by<>actor THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
  RETURN pid;
 END IF;
 st:=salon_stored_plan_state(s,pid);
 IF st='completed' THEN RAISE EXCEPTION 'STORED_ALREADY_COMPLETED'; END IF;
 IF st='expired' THEN RAISE EXCEPTION 'STORED_PLAN_EXPIRED'; END IF;
 IF st IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=p.member_id FOR UPDATE;
 IF a.version<>p.account_version THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
 INSERT INTO stored_value_receipts(id,store_id,order_id,member_id,request_id,request_hash,principal_fen,bonus_fen,balance_principal_fen,balance_bonus_fen,confirmed_by,confirmed_at,accepted)
 VALUES(pid,s,p.order_id,p.member_id,rid,rh,(p.snapshot->>'principalFen')::bigint,(p.snapshot->>'bonusFen')::bigint,
 a.principal_fen-(p.snapshot->>'principalFen')::bigint,a.bonus_fen-(p.snapshot->>'bonusFen')::bigint,actor,at,true);
 FOR x IN SELECT * FROM jsonb_to_recordset(p.snapshot->'allocations') AS v("lineNumber" integer,"lotId" uuid,"startFen" bigint,"endFen" bigint,"principalFen" bigint,"bonusFen" bigint) LOOP
  SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=x."lotId" AND member_id=p.member_id FOR UPDATE;
  IF NOT FOUND OR NOT (salon_stored_available(s,l.id) @> int8range(x."startFen",x."endFen",'[)')) OR x."endFen">l.principal_fen+l.bonus_fen+l.unknown_fen
   OR x."principalFen"<>floor(x."endFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))-floor(x."startFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))
  THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
  INSERT INTO benefit_allocations VALUES(gen_random_uuid(),s,p.member_id,pid,l.id,x."lineNumber",x."startFen",x."endFen",x."principalFen",x."bonusFen");
  UPDATE benefit_lots SET consumed_fen=consumed_fen+x."endFen"-x."startFen",remaining_principal_fen=remaining_principal_fen-x."principalFen",remaining_bonus_fen=remaining_bonus_fen-x."bonusFen" WHERE store_id=s AND id=l.id;
 END LOOP;
 FOR x IN SELECT lot_id,sum(principal_fen)::bigint AS p,sum(bonus_fen)::bigint AS g FROM benefit_allocations WHERE store_id=s AND settlement_id=pid GROUP BY lot_id ORDER BY lot_id LOOP
  idx:=idx+1;
  INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,settlement_id)
  VALUES(gen_random_uuid(),s,p.member_id,x.lot_id,'consumption',-x.p,-x.g,a.version+idx,at,pid);
 END LOOP;
 UPDATE benefit_accounts SET principal_fen=principal_fen-(p.snapshot->>'principalFen')::bigint,bonus_fen=bonus_fen-(p.snapshot->>'bonusFen')::bigint,version=version+idx WHERE store_id=s AND member_id=p.member_id;
 UPDATE orders SET status='completed',customer_type='member',member_id=p.member_id,stored_value_receipt_id=pid,completed_at=at,service_occurred_at=(p.snapshot->'order'->>'serviceOccurredAt')::timestamptz WHERE store_id=s AND id=p.order_id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'stored_value.consumed',pid);
 RETURN pid;
END $function$;

CREATE OR REPLACE FUNCTION public.salon_stored_unspent_before_mixed(s uuid, lid uuid)
 RETURNS int8multirange
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 SELECT int8multirange(int8range(l.opening_spent_fen,l.principal_fen+l.bonus_fen+l.unknown_fen,'[)')) - COALESCE((
 SELECT range_agg(part.r) FROM benefit_allocations a CROSS JOIN LATERAL unnest(int8multirange(int8range(a.start_fen,a.end_fen,'[)')) -
 COALESCE((SELECT range_agg(int8range(b.start_fen,b.end_fen,'[)')) FROM benefit_restoration_parts b WHERE b.store_id=a.store_id AND b.allocation_id=a.id),'{}'::int8multirange)) AS part(r)
 WHERE a.store_id=s AND a.lot_id=lid),'{}'::int8multirange)
 FROM benefit_lots l WHERE l.store_id=s AND l.id=lid AND l.kind='stored_value'
$function$;

CREATE OR REPLACE FUNCTION public.check_punch_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
 IF EXISTS(SELECT 1 FROM benefit_lots l WHERE l.store_id=NEW.store_id AND l.member_id=NEW.member_id AND l.kind='punch_card' AND
 (l.total_uses<>(SELECT count(*) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id)
 OR l.principal_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id)
 OR EXISTS(SELECT 1 FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND (u.ordinal>l.total_uses OR u.principal_fen<>floor(u.ordinal::numeric*l.principal_fen/l.total_uses)-floor((u.ordinal-1)::numeric*l.principal_fen/l.total_uses)))
 OR l.remaining_uses<>(SELECT count(*) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM opening_used_units z WHERE z.store_id=u.store_id AND z.card_id=u.card_id AND z.ordinal=u.ordinal) AND NOT EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=u.store_id AND c.card_id=u.card_id AND c.ordinal=u.ordinal AND c.reversal_id IS NULL AND c.restoration_id IS NULL) AND NOT EXISTS(SELECT 1 FROM card_return_units z WHERE z.store_id=u.store_id AND z.card_id=u.card_id AND z.ordinal=u.ordinal))
 OR l.remaining_principal_fen<>(SELECT COALESCE(sum(u.principal_fen),0) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM opening_used_units z WHERE z.store_id=u.store_id AND z.card_id=u.card_id AND z.ordinal=u.ordinal) AND NOT EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=u.store_id AND c.card_id=u.card_id AND c.ordinal=u.ordinal AND c.reversal_id IS NULL AND c.restoration_id IS NULL) AND NOT EXISTS(SELECT 1 FROM card_return_units z WHERE z.store_id=u.store_id AND z.card_id=u.card_id AND z.ordinal=u.ordinal))
 OR l.remaining_uses<>(SELECT COALESCE(sum(uses_delta),0) FROM benefit_entries e WHERE e.store_id=l.store_id AND e.lot_id=l.id)))
 THEN RAISE EXCEPTION 'punch card inventory, unit values and ledger mismatch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.salon_stored_state_before_resolutions(s uuid, pid uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE p stored_value_plans; o orders; a benefit_accounts;
BEGIN
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;
 IF NOT FOUND OR NOT salon_benefit_access(s,p.member_id) THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM punch_card_reversals WHERE store_id=s AND receipt_id=pid) THEN RETURN 'reversed'; END IF;
 IF EXISTS(SELECT 1 FROM benefit_refund_results WHERE store_id=s AND receipt_id=pid AND outcome='completed') THEN
 IF p.benefit_kind='stored_value' AND (SELECT COALESCE(sum(principal_fen+bonus_fen+unknown_fen),0) FROM benefit_refund_results WHERE store_id=s AND receipt_id=pid AND outcome='completed')=(SELECT principal_fen+bonus_fen+unknown_fen FROM stored_value_receipts WHERE store_id=s AND id=pid) THEN RETURN 'restored'; END IF;
 IF p.benefit_kind='punch_card' AND (SELECT COALESCE(sum(uses),0) FROM benefit_refund_results WHERE store_id=s AND receipt_id=pid AND outcome='completed')=(p.snapshot->'card'->>'uses')::integer THEN RETURN 'restored'; END IF;
 RETURN 'partially_restored';
 END IF;
 IF EXISTS(SELECT 1 FROM stored_value_receipts WHERE store_id=s AND id=pid) THEN RETURN 'completed'; END IF;
 SELECT * INTO o FROM orders WHERE store_id=s AND id=p.order_id;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=p.member_id;
 IF EXISTS(SELECT 1 FROM stored_value_cancellations WHERE store_id=s AND plan_id=pid) OR o.status<>'draft' OR o.stored_value_plan_id IS DISTINCT FROM pid OR o.pricing_version<>p.pricing_version OR a.version<>p.account_version
 OR p.binding_id IS DISTINCT FROM salon_purchase_binding_id(s,p.member_id)
 OR EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=p.member_id AND released_at IS NULL)
 OR p.subject_version<>(SELECT max(version) FROM store_subject_versions WHERE store_id=s)
 OR NOT EXISTS(SELECT 1 FROM store_staff WHERE store_id=s AND user_id=p.created_by AND status='active' AND role IN ('owner','cashier'))
 THEN RETURN 'stale'; END IF;
 IF p.expires_at<=statement_timestamp() THEN RETURN 'expired'; END IF;
 RETURN 'pending';
END $function$;

CREATE OR REPLACE FUNCTION public.check_punch_bundle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE pid uuid;p stored_value_plans;r stored_value_receipts;c uuid;q integer;v bigint;
BEGIN
 IF TG_TABLE_NAME='stored_value_receipts' THEN pid:=NEW.id; ELSIF TG_TABLE_NAME='benefit_entries' THEN pid:=NEW.settlement_id; ELSE pid:=NEW.receipt_id; END IF;
 SELECT * INTO p FROM stored_value_plans WHERE store_id=NEW.store_id AND id=pid;
 IF p.benefit_kind IS DISTINCT FROM 'punch_card' THEN RETURN NULL; END IF;
 SELECT * INTO r FROM stored_value_receipts WHERE store_id=NEW.store_id AND id=pid;
 c:=(p.snapshot->'card'->>'id')::uuid;q:=(p.snapshot->'card'->>'uses')::integer;v:=(p.snapshot->>'principalFen')::bigint;
 IF r.id IS NULL OR r.benefit_kind<>'punch_card' OR q<1 OR r.principal_fen<>v OR r.bonus_fen<>0
 OR q<>(SELECT count(*) FROM punch_card_claims WHERE store_id=r.store_id AND receipt_id=pid)
 OR v<>(SELECT COALESCE(sum(principal_fen),0) FROM punch_card_claims WHERE store_id=r.store_id AND receipt_id=pid)
 OR NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=r.store_id AND e.settlement_id=pid AND e.kind='pass_redemption' AND e.lot_id=c AND e.member_id=r.member_id AND e.principal_fen=-v AND e.uses_delta=-q)
 OR NOT EXISTS(SELECT 1 FROM orders o JOIN benefit_lots l ON l.store_id=o.store_id AND l.id=c WHERE o.store_id=r.store_id AND o.id=r.order_id AND o.status='completed' AND o.member_id=r.member_id AND o.stored_value_receipt_id=pid
 AND l.member_id=r.member_id AND l.kind='punch_card' AND EXISTS(SELECT 1 FROM benefit_sources po WHERE po.store_id=l.store_id AND po.lot_id=l.id AND po.subject_version=p.subject_version) AND (SELECT count(*) FROM order_items WHERE store_id=o.store_id AND order_id=o.id)=1
 AND EXISTS(SELECT 1 FROM order_items i WHERE i.store_id=o.store_id AND i.order_id=o.id AND i.service_id=l.service_id AND i.quantity=q))
 OR EXISTS(SELECT 1 FROM punch_card_claims u WHERE u.store_id=r.store_id AND u.receipt_id=pid AND (u.member_id<>r.member_id OR u.card_id<>c))
 OR r.confirmed_at<p.created_at OR (p.snapshot->'order'->>'serviceOccurredAt')::timestamptz>p.created_at
 THEN RAISE EXCEPTION 'punch receipt, original units, order and ledger must commit together' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM punch_card_reversals rev WHERE rev.store_id=r.store_id AND rev.receipt_id=pid AND
 (rev.card_id<>c OR rev.uses<>q OR rev.principal_fen<>v OR q<>(SELECT count(*) FROM punch_card_claims WHERE store_id=rev.store_id AND receipt_id=pid AND reversal_id=rev.id)
 OR NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=rev.store_id AND e.reversal_id=rev.id AND e.kind='pass_restoration' AND e.lot_id=c AND e.principal_fen=v AND e.uses_delta=q)))
 THEN RAISE EXCEPTION 'punch reversal must restore original units and values' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.salon_confirm_punch_card(s uuid, pid uuid, token text, sh text, rid uuid, rh text, mode text, evidence text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE p stored_value_plans;a benefit_accounts;l benefit_lots;old stored_value_receipts;x record;card uuid;q integer;v bigint;actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;at timestamptz:=statement_timestamp();st text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;
 IF NOT FOUND OR p.benefit_kind<>'punch_card' OR NOT salon_benefit_access(s,p.member_id) THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 IF mode='online' THEN
  IF current_setting('app.client',true)<>'customer' OR p.token_hash<>token OR NOT EXISTS(SELECT 1 FROM member_bindings WHERE store_id=s AND id=p.binding_id AND customer_id=actor AND revoked_at IS NULL) THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 ELSIF mode='owner_exception' THEN
  IF NOT salon_store_access(s,true) OR length(evidence) NOT BETWEEN 8 AND 850 THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 ELSE RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 IF p.snapshot_hash<>sh THEN RAISE EXCEPTION 'STORED_CONFIRMATION_MISMATCH'; END IF;
 SELECT * INTO old FROM stored_value_receipts WHERE store_id=s AND request_id=rid;
 IF FOUND THEN IF old.id<>pid OR old.request_hash<>rh OR old.confirmed_by<>actor OR old.confirmation_mode<>mode THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;RETURN pid; END IF;
 st:=salon_stored_plan_state(s,pid);
 IF st IN ('completed','reversed') THEN RAISE EXCEPTION 'STORED_ALREADY_COMPLETED'; END IF;
 IF st='expired' THEN RAISE EXCEPTION 'STORED_PLAN_EXPIRED'; END IF;
 IF st IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=p.member_id FOR UPDATE;
 card:=(p.snapshot->'card'->>'id')::uuid;q:=(p.snapshot->'card'->>'uses')::integer;v:=(p.snapshot->>'principalFen')::bigint;
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=card AND member_id=p.member_id FOR UPDATE;
 IF l.return_lock_id IS NOT NULL OR l.return_closed_id IS NOT NULL THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
 IF NOT FOUND OR l.kind<>'punch_card' OR q<1 OR l.remaining_uses<q OR a.version<>p.account_version THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
 INSERT INTO stored_value_receipts(id,store_id,order_id,member_id,request_id,request_hash,principal_fen,bonus_fen,balance_principal_fen,balance_bonus_fen,confirmed_by,confirmed_at,accepted,benefit_kind,confirmation_mode,confirmation_evidence,punch_remaining_uses)
 VALUES(pid,s,p.order_id,p.member_id,rid,rh,v,0,a.principal_fen-v,a.bonus_fen,actor,at,true,'punch_card',mode,evidence,l.remaining_uses-q);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p.snapshot->'card'->'units') u JOIN opening_used_units z ON z.store_id=s AND z.card_id=card AND z.ordinal=(u->>'ordinal')::int) THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED';END IF;
 FOR x IN SELECT * FROM jsonb_to_recordset(p.snapshot->'card'->'units') AS t(ordinal integer,"principalFen" bigint) LOOP
  INSERT INTO punch_card_claims(id,store_id,member_id,card_id,ordinal,principal_fen,receipt_id) VALUES(gen_random_uuid(),s,p.member_id,card,x.ordinal,x."principalFen",pid);
 END LOOP;
 UPDATE benefit_lots SET remaining_uses=remaining_uses-q,remaining_principal_fen=remaining_principal_fen-v,consumed_fen=consumed_fen+v WHERE store_id=s AND id=card;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,settlement_id,uses_delta) VALUES(gen_random_uuid(),s,p.member_id,card,'pass_redemption',-v,0,a.version+1,at,pid,-q);
 UPDATE benefit_accounts SET principal_fen=principal_fen-v,version=version+1 WHERE store_id=s AND member_id=p.member_id;
 UPDATE orders SET status='completed',customer_type='member',member_id=p.member_id,stored_value_receipt_id=pid,completed_at=at,service_occurred_at=(p.snapshot->'order'->>'serviceOccurredAt')::timestamptz WHERE store_id=s AND id=p.order_id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'punch_card.redeemed',pid);
 RETURN pid;
END $function$;

CREATE OR REPLACE FUNCTION public.salon_mixed_command_before_coverage_guard(s uuid, mid uuid, op text, body jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE m mixed_settlements;o orders;actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;at timestamptz:=clock_timestamp();sh jsonb:=body->'snapshot';old mixed_settlements;manual mixed_manual_payments;a payment_attempts;h record;l benefit_lots;binding uuid;pp bigint;gg bigint;sv int;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF op='create' THEN
 IF salon_store_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 SELECT * INTO old FROM mixed_settlements WHERE store_id=s AND request_id=(body->>'requestId')::uuid;
 IF FOUND THEN IF old.id<>mid OR old.request_hash IS DISTINCT FROM body->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 SELECT * INTO o FROM orders WHERE store_id=s AND id=(sh->'order'->>'id')::uuid;
 binding:=(SELECT id FROM member_bindings WHERE store_id=s AND member_id=(sh->'member'->>'id')::uuid AND revoked_at IS NULL);SELECT max(version) INTO sv FROM store_subject_versions WHERE store_id=s;
 IF o.id IS NULL OR o.status<>'draft' OR o.pricing_version IS DISTINCT FROM (sh->'order'->>'pricingVersion')::int OR o.total_fen IS DISTINCT FROM (sh->'order'->>'totalFen')::bigint
 OR binding IS NULL OR sv IS DISTINCT FROM (sh->'subject'->>'version')::int OR (sh->>'storedFen')::bigint<=0 OR (sh->>'supplementFen')::bigint<=0
 OR (sh->>'storedFen')::bigint+(sh->>'supplementFen')::bigint<>o.total_fen OR (sh->'order'->>'serviceOccurredAt')::timestamptz>at
 OR salon_stored_plan_state(s,o.stored_value_plan_id)='pending' OR EXISTS(SELECT 1 FROM payment_attempts WHERE id=o.payment_attempt_id AND state NOT IN ('closed','failed'))
 OR EXISTS(SELECT 1 FROM mixed_settlements WHERE id=o.mixed_plan_id AND state NOT IN ('cancelled','completed')) OR EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=(sh->'member'->>'id')::uuid AND released_at IS NULL)
 OR COALESCE((SELECT status FROM store_prepay_states WHERE store_id=s ORDER BY version DESC LIMIT 1),'normal')='closed' THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 INSERT INTO mixed_settlements(id,store_id,order_id,member_id,binding_id,subject_version,pricing_version,method,total_fen,stored_fen,supplement_fen,principal_fen,bonus_fen,snapshot,snapshot_hash,token_hash,request_id,request_hash,created_by,created_at,expires_at)
 VALUES(mid,s,o.id,(sh->'member'->>'id')::uuid,binding,sv,o.pricing_version,sh->>'method',o.total_fen,(sh->>'storedFen')::bigint,(sh->>'supplementFen')::bigint,(sh->>'principalFen')::bigint,(sh->>'bonusFen')::bigint,sh,body->>'snapshotHash',body->>'tokenHash',(body->>'requestId')::uuid,body->>'requestHash',actor,at,at+interval '15 minutes');
 SELECT * INTO m FROM mixed_settlements WHERE id=mid;
 FOR h IN SELECT * FROM jsonb_to_recordset(sh->'allocations') AS t("lotId" uuid,"lineNumber" int,"startFen" bigint,"endFen" bigint,"principalFen" bigint,"bonusFen" bigint) LOOP
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=h."lotId" AND member_id=m.member_id FOR UPDATE;
 IF l.id IS NULL OR l.kind<>'stored_value' OR NOT(salon_stored_available(s,l.id) @> int8range(h."startFen",h."endFen",'[)')) OR h."endFen"<=h."startFen"
 OR h."principalFen"<>floor(h."endFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))-floor(h."startFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen)) OR h."principalFen"+h."bonusFen"+(CASE WHEN l.unknown_fen>0 THEN h."endFen"-h."startFen" ELSE 0 END)<>h."endFen"-h."startFen"
 OR NOT EXISTS(SELECT 1 FROM benefit_sources p JOIN order_items i ON i.store_id=s AND i.order_id=o.id AND i.line_number=h."lineNumber" CROSS JOIN jsonb_array_elements(p.snapshot->'offer'->'services') svc WHERE p.store_id=s AND p.lot_id=l.id AND p.subject_version=sv AND svc->>'serviceId'=i.service_id::text) THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 INSERT INTO mixed_holds VALUES(gen_random_uuid(),s,mid,m.member_id,l.id,h."lineNumber",h."startFen",h."endFen",h."principalFen",h."bonusFen",NULL,NULL);
 END LOOP;
 SELECT COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO pp,gg FROM mixed_holds WHERE mixed_id=mid;
 IF pp<>m.principal_fen OR gg<>m.bonus_fen OR EXISTS(SELECT 1 FROM order_items i LEFT JOIN order_price_items v ON v.store_id=i.store_id AND v.order_id=i.order_id AND v.line_number=i.line_number AND v.version=o.pricing_version WHERE i.store_id=s AND i.order_id=o.id AND COALESCE(v.payable_fen,i.line_total_fen)<>(SELECT COALESCE(sum(end_fen-start_fen),0) FROM mixed_holds WHERE mixed_id=mid AND line_number=i.line_number)+COALESCE((SELECT sum((x->>'amountFen')::bigint) FROM jsonb_array_elements(sh->'uncovered') x WHERE (x->>'lineNumber')::int=i.line_number),0)) THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 UPDATE orders SET mixed_plan_id=mid WHERE store_id=s AND id=o.id;
 ELSE
 SELECT * INTO m FROM mixed_settlements WHERE store_id=s AND id=mid;
 IF NOT FOUND THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 IF op='confirm' THEN
 IF salon_mixed_customer(mid) IS NOT TRUE OR m.token_hash IS DISTINCT FROM body->>'tokenHash' OR m.snapshot_hash IS DISTINCT FROM body->>'snapshotHash' THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 IF m.confirm_request_id=(body->>'requestId')::uuid THEN IF m.confirm_request_hash IS DISTINCT FROM body->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 IF m.confirmed_at IS NOT NULL OR m.state<>'awaiting_confirmation' OR m.expires_at<=at OR salon_mixed_ready(mid) IS NOT TRUE THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 UPDATE mixed_settlements SET confirmed_at=at,confirmed_by=actor,confirm_request_id=(body->>'requestId')::uuid,confirm_request_hash=body->>'requestHash',state='awaiting_payment' WHERE id=mid;
 ELSE
 IF salon_store_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 IF op='cancel' THEN
 IF m.cancel_request_id=(body->>'requestId')::uuid THEN IF m.cancel_request_hash IS DISTINCT FROM body->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 SELECT * INTO a FROM payment_attempts WHERE id=m.payment_attempt_id;
 IF m.state IN ('completed','cancelled') OR EXISTS(SELECT 1 FROM mixed_manual_payments WHERE id=mid) OR EXISTS(SELECT 1 FROM payment_receipts WHERE id=m.payment_attempt_id) OR (m.payment_attempt_id IS NOT NULL AND a.state NOT IN ('failed','closed')) OR (body->>'noSupplementReceived') IS DISTINCT FROM 'true' OR length(body->>'reason') NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'MIXED_PAYMENT_UNRESOLVED';END IF;
 UPDATE mixed_settlements SET state='cancelled',cancel_request_id=(body->>'requestId')::uuid,cancel_request_hash=body->>'requestHash',cancelled_by=actor,cancel_reason=body->>'reason' WHERE id=mid;
 UPDATE mixed_holds SET released_at=at WHERE mixed_id=mid AND consumed_at IS NULL;
 ELSIF op='receive' THEN
 SELECT * INTO manual FROM mixed_manual_payments WHERE store_id=s AND request_id=(body->>'requestId')::uuid;
 IF FOUND THEN IF manual.id<>mid OR manual.request_hash IS DISTINCT FROM body->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 IF m.method NOT IN ('cash','external') OR m.confirmed_at IS NULL OR m.state IN ('completed','cancelled') OR m.payment_attempt_id IS NOT NULL OR EXISTS(SELECT 1 FROM mixed_manual_payments WHERE id=mid) OR(m.method='cash' AND (body->>'externalChannel' IS NOT NULL OR body->>'businessReference' IS NOT NULL)) OR(m.method='external' AND (COALESCE(body->>'externalChannel','') NOT IN ('wechat','alipay','other') OR length(COALESCE(body->>'businessReference','')) NOT BETWEEN 4 AND 100)) OR (body->>'amountFen')::bigint IS DISTINCT FROM m.supplement_fen OR (body->>'received') IS DISTINCT FROM 'true' OR (body->>'receivedAt')::timestamptz<m.confirmed_at OR (body->>'receivedAt')::timestamptz>at THEN RAISE EXCEPTION 'MIXED_PAYMENT_INVALID';END IF;
 INSERT INTO mixed_manual_payments VALUES(mid,s,m.order_id,m.supplement_fen,m.method,(body->>'receivedAt')::timestamptz,at,body->>'externalChannel',body->>'businessReference',body->>'evidence',(body->>'requestId')::uuid,body->>'requestHash',actor);
 PERFORM salon_apply_mixed(mid);
 ELSIF op='query' THEN PERFORM salon_apply_mixed(mid);
 ELSE RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 END IF;
 END IF;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'mixed.'||op,mid);
END $function$;

CREATE OR REPLACE FUNCTION public.check_mixed_bundle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE mid uuid;m mixed_settlements;r mixed_receipts;pp bigint;gg bigint;
BEGIN
 IF TG_TABLE_NAME='mixed_holds' THEN mid:=NEW.mixed_id;ELSE mid:=NEW.id;END IF;
 SELECT * INTO m FROM mixed_settlements WHERE id=mid;SELECT * INTO r FROM mixed_receipts WHERE id=mid;
 SELECT COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO pp,gg FROM mixed_holds WHERE mixed_id=mid;
 IF m.unknown_fen<>(SELECT COALESCE(sum(unknown_fen),0) FROM mixed_holds WHERE mixed_id=mid) OR pp<>m.principal_fen OR gg<>m.bonus_fen OR NOT EXISTS(SELECT 1 FROM orders WHERE store_id=m.store_id AND id=m.order_id AND (mixed_plan_id=mid OR m.state='cancelled')) THEN RAISE EXCEPTION 'mixed hold bundle mismatch' USING ERRCODE='23514';END IF;
 IF m.state='completed' THEN
 IF r.id IS NULL OR EXISTS(SELECT 1 FROM mixed_holds WHERE mixed_id=mid AND (consumed_at IS DISTINCT FROM r.booked_at OR released_at IS NOT NULL))
 OR NOT EXISTS(SELECT 1 FROM orders WHERE store_id=m.store_id AND id=m.order_id AND mixed_receipt_id=mid AND status='completed' AND total_fen=m.total_fen)
 OR EXISTS(SELECT 1 FROM mixed_holds h WHERE h.mixed_id=mid GROUP BY h.lot_id HAVING NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.mixed_id=mid AND e.lot_id=h.lot_id AND e.kind='mixed_consumption' AND e.principal_fen=-sum(h.principal_fen) AND e.bonus_fen=-sum(h.bonus_fen)))
 OR r.unknown_fen<>m.unknown_fen OR r.stored_fen<>m.stored_fen OR r.supplement_fen<>m.supplement_fen OR r.principal_fen<>pp OR r.bonus_fen<>gg
 OR NOT (EXISTS(SELECT 1 FROM payment_receipts p WHERE p.id=r.provider_receipt_id AND p.amount_fen=m.supplement_fen AND p.order_id=m.order_id) OR EXISTS(SELECT 1 FROM mixed_manual_payments p WHERE p.id=mid AND p.amount_fen=m.supplement_fen AND p.method=m.method)) THEN RAISE EXCEPTION 'mixed completion bundle mismatch' USING ERRCODE='23514';END IF;
 ELSE
 IF r.id IS NOT NULL OR EXISTS(SELECT 1 FROM mixed_holds WHERE mixed_id=mid AND consumed_at IS NOT NULL) OR EXISTS(SELECT 1 FROM benefit_entries WHERE mixed_id=mid) OR EXISTS(SELECT 1 FROM mixed_holds WHERE mixed_id=mid AND ((m.state='cancelled') IS DISTINCT FROM (released_at IS NOT NULL))) THEN RAISE EXCEPTION 'unpaid mixed settlement cannot debit' USING ERRCODE='23514';END IF;
 END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.salon_mixed_ready(mid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 SELECT EXISTS(SELECT 1 FROM mixed_settlements m JOIN orders o ON o.store_id=m.store_id AND o.id=m.order_id JOIN benefit_accounts ba ON ba.store_id=m.store_id AND ba.member_id=m.member_id
 WHERE m.id=mid AND m.state IN ('awaiting_confirmation','awaiting_payment','review') AND o.status='draft' AND o.mixed_plan_id=m.id AND o.pricing_version=m.pricing_version AND o.total_fen=m.total_fen
 AND m.binding_id=(SELECT id FROM member_bindings WHERE store_id=m.store_id AND member_id=m.member_id AND revoked_at IS NULL) AND m.subject_version=(SELECT max(version) FROM store_subject_versions WHERE store_id=m.store_id)
 AND NOT EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=m.store_id AND member_id=m.member_id AND released_at IS NULL)
 AND COALESCE((SELECT status FROM store_prepay_states WHERE store_id=m.store_id ORDER BY version DESC LIMIT 1),'normal')<>'closed'
 AND ba.unknown_fen>=m.unknown_fen AND ba.principal_fen>=m.principal_fen AND ba.bonus_fen>=m.bonus_fen AND m.stored_fen=(SELECT COALESCE(sum(end_fen-start_fen),0) FROM mixed_holds WHERE mixed_id=mid AND released_at IS NULL AND consumed_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM mixed_holds h JOIN benefit_lots l ON l.store_id=h.store_id AND l.id=h.lot_id WHERE h.mixed_id=mid AND (h.released_at IS NOT NULL OR h.consumed_at IS NOT NULL OR l.return_lock_id IS NOT NULL OR l.return_closed_id IS NOT NULL OR NOT(salon_stored_unspent(h.store_id,h.lot_id) @> int8range(h.start_fen,h.end_fen,'[)'))))
 AND EXISTS(SELECT 1 FROM store_staff st JOIN users u ON u.id=st.user_id WHERE st.store_id=m.store_id AND st.user_id=m.created_by AND st.status='active' AND u.status='active')
 AND (m.method NOT IN ('wechat','alipay') OR EXISTS(SELECT 1 FROM payment_capabilities pc WHERE pc.store_id=m.store_id AND pc.channel=m.method AND pc.purpose='service' AND pc.version=(SELECT max(version) FROM payment_capabilities WHERE store_id=m.store_id AND channel=m.method AND purpose='service') AND pc.status=m.method))
 AND (m.payment_attempt_id IS NULL OR EXISTS(SELECT 1 FROM payment_attempts a JOIN payment_capabilities c ON c.store_id=a.store_id AND c.channel=a.channel AND c.purpose='service' AND c.version=(SELECT max(version) FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose='service') WHERE a.id=m.payment_attempt_id AND a.mixed_id=m.id AND a.amount_fen=m.supplement_fen AND c.status=a.mode AND c.merchant_reference=a.merchant_reference AND c.wechat_binding IS NOT DISTINCT FROM a.wechat_binding AND c.alipay_binding IS NOT DISTINCT FROM a.alipay_binding)))
$function$;

CREATE OR REPLACE FUNCTION public.salon_apply_mixed_before_refunds(mid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE m mixed_settlements;r payment_receipts;manual mixed_manual_payments;ba benefit_accounts;x record;at timestamptz:=clock_timestamp();paid timestamptz;idx int:=0;
BEGIN
 SELECT * INTO m FROM mixed_settlements WHERE id=mid;PERFORM pg_advisory_xact_lock(hashtextextended(m.store_id::text,2));SELECT * INTO m FROM mixed_settlements WHERE id=mid;
 IF EXISTS(SELECT 1 FROM mixed_receipts WHERE id=mid) THEN RETURN;END IF;
 SELECT * INTO r FROM payment_receipts WHERE id=m.payment_attempt_id;
 SELECT * INTO manual FROM mixed_manual_payments WHERE id=mid;
 IF r.id IS NULL AND manual.id IS NULL THEN RETURN;END IF;
 paid:=COALESCE(r.paid_at,manual.received_at);
 IF m.confirmed_at IS NULL OR salon_mixed_ready(mid) IS NOT TRUE OR COALESCE(r.amount_fen,manual.amount_fen)<>m.supplement_fen OR paid>at OR paid<date_trunc('second',m.confirmed_at) THEN
 UPDATE mixed_settlements SET state=CASE WHEN state='cancelled' THEN state ELSE 'review' END,review_reason='补款已记录：原单、归属、授权或经营状态变化；储值未扣，保留冻结待核实' WHERE id=mid;RETURN;END IF;
 SELECT * INTO ba FROM benefit_accounts WHERE store_id=m.store_id AND member_id=m.member_id FOR UPDATE;
 INSERT INTO mixed_receipts VALUES(mid,m.store_id,m.order_id,m.member_id,m.stored_fen,m.supplement_fen,m.principal_fen,m.bonus_fen,m.method,r.id,paid,at);
 UPDATE mixed_holds SET consumed_at=at WHERE mixed_id=mid;
 FOR x IN SELECT lot_id,sum(principal_fen)::bigint AS p,sum(bonus_fen)::bigint AS g,sum(unknown_fen)::bigint AS u FROM mixed_holds WHERE mixed_id=mid GROUP BY lot_id ORDER BY lot_id LOOP
 idx:=idx+1;UPDATE benefit_lots SET consumed_fen=consumed_fen+x.p+x.g+x.u,remaining_principal_fen=remaining_principal_fen-x.p,remaining_bonus_fen=remaining_bonus_fen-x.g WHERE store_id=m.store_id AND id=x.lot_id;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,mixed_id) VALUES(gen_random_uuid(),m.store_id,m.member_id,x.lot_id,'mixed_consumption',-x.p,-x.g,ba.version+idx,at,mid);
 END LOOP;
 UPDATE benefit_accounts SET principal_fen=principal_fen-m.principal_fen,bonus_fen=bonus_fen-m.bonus_fen,version=version+idx WHERE store_id=m.store_id AND member_id=m.member_id;
 UPDATE mixed_settlements SET state='completed',review_reason=NULL WHERE id=mid;
 UPDATE orders SET status='completed',customer_type='member',member_id=m.member_id,mixed_receipt_id=mid,completed_at=at,service_occurred_at=(m.snapshot->'order'->>'serviceOccurredAt')::timestamptz WHERE store_id=m.store_id AND id=m.order_id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),m.store_id,m.created_by,'mixed.completed',mid);
END $function$;

CREATE OR REPLACE FUNCTION public.salon_finish_benefit_refund(s uuid, fid uuid, rid uuid, rh text, sh text, action text, why text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE f benefit_refund_requests;old benefit_refund_results;r stored_value_receipts;a benefit_accounts;l benefit_lots;c punch_card_claims;b benefit_allocations;
 x record;v jsonb;pp bigint:=0;gg bigint:=0;nn integer:=0;idx integer:=0;pv bigint;gv bigint;
 actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;at timestamptz:=statement_timestamp();
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF NOT salon_store_access(s,true) OR actor IS NULL THEN RAISE EXCEPTION 'BENEFIT_REFUND_NOT_FOUND'; END IF;
 SELECT * INTO f FROM benefit_refund_requests WHERE store_id=s AND id=fid;
 IF NOT FOUND THEN RAISE EXCEPTION 'BENEFIT_REFUND_NOT_FOUND'; END IF;
 SELECT * INTO old FROM benefit_refund_results WHERE store_id=s AND request_id=rid;
 IF FOUND THEN IF old.id<>fid OR old.request_hash IS DISTINCT FROM rh OR old.completed_by<>actor OR old.outcome IS DISTINCT FROM action THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;RETURN fid; END IF;
 IF EXISTS(SELECT 1 FROM benefit_refund_results WHERE store_id=s AND id=fid) THEN RAISE EXCEPTION 'BENEFIT_REFUND_CLOSED'; END IF;
 IF action='cancelled' THEN
 IF length(why) NOT BETWEEN 4 AND 300 OR why IS NULL THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 INSERT INTO benefit_refund_results VALUES(fid,s,f.receipt_id,f.member_id,'cancelled',rid,rh,0,0,0,why,actor,at);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'benefit_refund.cancelled',fid);RETURN fid;
 END IF;
 IF action IS DISTINCT FROM 'completed' OR f.snapshot_hash IS DISTINCT FROM sh THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 IF EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=f.member_id AND released_at IS NULL) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_PROTECTED'; END IF;
 SELECT * INTO r FROM stored_value_receipts WHERE store_id=s AND id=f.receipt_id AND member_id=f.member_id;
 IF NOT FOUND OR r.benefit_kind IS DISTINCT FROM f.snapshot->>'kind'
 OR (f.snapshot->>'bindingId')::uuid IS DISTINCT FROM salon_purchase_binding_id(s,f.member_id)
 OR (f.snapshot->>'subjectVersion')::integer IS DISTINCT FROM (SELECT max(version) FROM store_subject_versions WHERE store_id=s)
 OR (f.snapshot->>'subjectVersion')::integer IS DISTINCT FROM (SELECT subject_version FROM stored_value_plans WHERE store_id=s AND id=r.id)
 THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 IF jsonb_array_length(f.snapshot->'parts')<1 THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=f.member_id FOR UPDATE;
 INSERT INTO benefit_refund_results VALUES(fid,s,f.receipt_id,f.member_id,'completed',rid,rh,(f.snapshot->>'principalFen')::bigint,(f.snapshot->>'bonusFen')::bigint,(f.snapshot->>'uses')::integer,'按原消费明细恢复权益，本次未退现金',actor,at);
 FOR v IN SELECT value FROM jsonb_array_elements(f.snapshot->'parts') LOOP
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=(v->>'lotId')::uuid AND member_id=f.member_id FOR UPDATE;
 IF l.return_closed_id IS NOT NULL THEN RAISE EXCEPTION 'BENEFIT_SOURCE_RETURNED'; END IF;
 IF l.return_lock_id IS NOT NULL THEN RAISE EXCEPTION 'BENEFIT_SOURCE_FROZEN'; END IF;
 IF NOT FOUND OR l.kind<>r.benefit_kind THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 IF r.benefit_kind='stored_value' THEN
 SELECT * INTO b FROM benefit_allocations WHERE store_id=s AND id=(v->>'allocationId')::uuid AND settlement_id=r.id AND lot_id=l.id AND member_id=f.member_id;
 IF NOT FOUND OR (v->>'startFen')::bigint<b.start_fen OR (v->>'endFen')::bigint>b.end_fen OR (v->>'endFen')::bigint<=(v->>'startFen')::bigint
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts z WHERE z.store_id=s AND z.allocation_id=b.id AND int8range(z.start_fen,z.end_fen,'[)') && int8range((v->>'startFen')::bigint,(v->>'endFen')::bigint,'[)')) THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 pv:=floor((v->>'endFen')::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))-floor((v->>'startFen')::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen));gv:=CASE WHEN l.unknown_fen>0 THEN 0 ELSE (v->>'endFen')::bigint-(v->>'startFen')::bigint-pv END;
 IF pv IS DISTINCT FROM (v->>'principalFen')::bigint OR gv IS DISTINCT FROM (v->>'bonusFen')::bigint THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 INSERT INTO benefit_restoration_parts VALUES(gen_random_uuid(),s,fid,r.id,f.member_id,l.id,b.id,NULL,(v->>'startFen')::bigint,(v->>'endFen')::bigint,NULL,pv,gv);
 UPDATE benefit_lots SET consumed_fen=consumed_fen-((v->>'endFen')::bigint-(v->>'startFen')::bigint),remaining_principal_fen=remaining_principal_fen+pv,remaining_bonus_fen=remaining_bonus_fen+gv WHERE store_id=s AND id=l.id;
 ELSE
 SELECT * INTO c FROM punch_card_claims WHERE store_id=s AND id=(v->>'claimId')::uuid AND receipt_id=r.id AND card_id=l.id AND member_id=f.member_id AND reversal_id IS NULL AND restoration_id IS NULL FOR UPDATE;
 IF NOT FOUND OR c.ordinal IS DISTINCT FROM (v->>'ordinal')::integer OR c.principal_fen IS DISTINCT FROM (v->>'principalFen')::bigint OR (v->>'bonusFen')::bigint IS DISTINCT FROM 0::bigint THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 pv:=c.principal_fen;gv:=0;nn:=nn+1;
 INSERT INTO benefit_restoration_parts VALUES(gen_random_uuid(),s,fid,r.id,f.member_id,l.id,NULL,c.id,NULL,NULL,c.ordinal,pv,0);
 UPDATE punch_card_claims SET restoration_id=fid WHERE store_id=s AND id=c.id;
 UPDATE benefit_lots SET remaining_uses=remaining_uses+1,remaining_principal_fen=remaining_principal_fen+pv,consumed_fen=consumed_fen-pv WHERE store_id=s AND id=l.id;
 END IF;
 pp:=pp+pv;gg:=gg+gv;
 END LOOP;
 IF pp IS DISTINCT FROM (f.snapshot->>'principalFen')::bigint OR gg IS DISTINCT FROM (f.snapshot->>'bonusFen')::bigint OR nn IS DISTINCT FROM (f.snapshot->>'uses')::integer THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 FOR x IN SELECT lot_id,sum(principal_fen) AS p,sum(bonus_fen) AS g,count(claim_id)::integer AS n FROM benefit_restoration_parts WHERE store_id=s AND result_id=fid GROUP BY lot_id ORDER BY lot_id LOOP
 idx:=idx+1;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,settlement_id,uses_delta,restoration_id)
 VALUES(gen_random_uuid(),s,f.member_id,x.lot_id,CASE WHEN r.benefit_kind='stored_value' THEN 'consumption_restoration' ELSE 'pass_refund' END,x.p,x.g,a.version+idx,at,r.id,x.n,fid);
 END LOOP;
 UPDATE benefit_accounts SET principal_fen=principal_fen+pp,bonus_fen=bonus_fen+gg,version=version+idx WHERE store_id=s AND member_id=f.member_id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'benefit_refund.completed',fid);
 RETURN fid;
END $function$;

CREATE OR REPLACE FUNCTION public.check_benefit_refund_bundle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE fid uuid;f benefit_refund_requests;r benefit_refund_results;
BEGIN
 IF TG_TABLE_NAME IN ('benefit_refund_requests','benefit_refund_results') THEN fid:=NEW.id;
 ELSIF TG_TABLE_NAME='benefit_entries' THEN fid:=NEW.restoration_id; ELSE fid:=NEW.result_id; END IF;
 SELECT * INTO f FROM benefit_refund_requests WHERE store_id=NEW.store_id AND id=fid;
 IF NOT FOUND THEN RAISE EXCEPTION 'restoration request missing' USING ERRCODE='23514'; END IF;
 IF (SELECT count(*) FROM benefit_refund_requests q WHERE q.store_id=f.store_id AND q.receipt_id=f.receipt_id AND NOT EXISTS(SELECT 1 FROM benefit_refund_results z WHERE z.store_id=q.store_id AND z.id=q.id))>1 THEN RAISE EXCEPTION 'one pending restoration per receipt' USING ERRCODE='23514'; END IF;
 SELECT * INTO r FROM benefit_refund_results WHERE store_id=f.store_id AND id=fid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF r.outcome='cancelled' THEN
 IF EXISTS(SELECT 1 FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid) OR EXISTS(SELECT 1 FROM benefit_entries WHERE store_id=r.store_id AND restoration_id=fid) THEN RAISE EXCEPTION 'cancelled restoration cannot move benefits' USING ERRCODE='23514'; END IF;
 RETURN NULL; END IF;
 IF r.unknown_fen<>COALESCE((f.snapshot->>'unknownFen')::bigint,0) OR r.unknown_fen<>(SELECT COALESCE(sum(unknown_fen),0) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid) OR r.principal_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid)
 OR r.bonus_fen<>(SELECT COALESCE(sum(bonus_fen),0) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid)
 OR r.uses<>(SELECT count(claim_id) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid)
 OR r.principal_fen IS DISTINCT FROM (f.snapshot->>'principalFen')::bigint OR r.bonus_fen IS DISTINCT FROM (f.snapshot->>'bonusFen')::bigint OR r.uses IS DISTINCT FROM (f.snapshot->>'uses')::integer
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts b JOIN benefit_allocations a ON a.store_id=b.store_id AND a.id=b.allocation_id JOIN benefit_lots l ON l.store_id=b.store_id AND l.id=b.lot_id
 WHERE b.store_id=r.store_id AND b.result_id=fid AND (b.start_fen<a.start_fen OR b.end_fen>a.end_fen OR b.principal_fen<>floor(b.end_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))-floor(b.start_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts z WHERE z.store_id=b.store_id AND z.allocation_id=b.allocation_id AND z.id<>b.id AND int8range(z.start_fen,z.end_fen,'[)') && int8range(b.start_fen,b.end_fen,'[)'))))
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts b JOIN punch_card_claims c ON c.store_id=b.store_id AND c.id=b.claim_id WHERE b.store_id=r.store_id AND b.result_id=fid AND (c.ordinal<>b.ordinal OR c.principal_fen<>b.principal_fen OR c.restoration_id IS DISTINCT FROM fid OR c.reversal_id IS NOT NULL))
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts b WHERE b.store_id=r.store_id AND b.result_id=fid GROUP BY b.lot_id HAVING NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=r.store_id AND e.restoration_id=fid AND e.lot_id=b.lot_id AND e.principal_fen=sum(b.principal_fen) AND e.bonus_fen=sum(b.bonus_fen) AND e.uses_delta=count(b.claim_id)))
 OR (SELECT count(*) FROM benefit_entries WHERE store_id=r.store_id AND restoration_id=fid)<>(SELECT count(DISTINCT lot_id) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid)
 THEN RAISE EXCEPTION 'restoration, original parts and ledger must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.salon_create_channel_refund(s uuid, b jsonb, secret text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE t jsonb;old channel_refund_cases;cid uuid:=(b->>'id')::uuid;amt bigint:=(b->>'amountFen')::bigint;iid uuid;storedamt bigint:=0;paidamt bigint;prior bigint;allocated bigint;cum bigint;sv bigint;total bigint;leftamt bigint;startat bigint;take bigint;pv bigint;h record;cardid uuid;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO old FROM channel_refund_cases WHERE store_id=s AND request_id=(b->>'requestId')::uuid;
 IF FOUND THEN IF old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.created_by<>uid THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN old.id;END IF;
 t:=salon_refund_target(s,b->>'kind',(b->>'targetId')::uuid);
 IF t->'basis'->>'fundId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM payment_capabilities WHERE store_id=s AND intent_key_hash=encode(sha256(convert_to(secret,'UTF8')),'hex')) THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 IF b->>'snapshotHash' IS DISTINCT FROM t->>'snapshotHash' OR b->>'rightsVerified' IS DISTINCT FROM 'true' OR amt<0 OR amt>(t->>'availableFen')::bigint OR(amt=0 AND t->>'kind'<>'card') THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
 IF EXISTS(SELECT 1 FROM channel_refund_cases c JOIN channel_refund_items i ON i.case_id=c.id WHERE c.store_id=s AND c.kind=b->>'kind' AND c.target_id=(b->>'targetId')::uuid AND (i.state<>'succeeded' OR i.application_state<>'applied')) THEN RAISE EXCEPTION 'REFUND_ALREADY_PENDING';END IF;
 INSERT INTO channel_refund_cases(id,store_id,kind,target_id,root_id,member_id,binding_id,subject_version,amount_fen,basis,title,reason,evidence,request_id,request_hash,created_by)
 VALUES(cid,s,b->>'kind',(b->>'targetId')::uuid,(t->>'rootId')::uuid,(t->>'memberId')::uuid,(t->'basis'->>'bindingId')::uuid,(t->'basis'->>'subjectVersion')::int,amt,t->'basis',t->>'title',b->>'reason',b->>'evidence',(b->>'requestId')::uuid,b->>'requestHash',uid);
 IF t->>'kind'='card' THEN
  IF amt<>(t->>'totalFen')::bigint OR(amt=0 AND (t->>'bonusFen')::bigint=0 AND (t->>'uses')::int=0) THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
  cardid:=salon_card_return_before_channel_refunds(s,cid,(t->>'targetId')::uuid,gen_random_uuid(),b->>'requestHash','request',jsonb_build_object('reason',b->>'reason','evidence',b->>'evidence','ownershipVerified',true));
  PERFORM salon_card_return_before_channel_refunds(s,cardid,NULL,gen_random_uuid(),b->>'requestHash','processing',jsonb_build_object('rightsVerified',true,'recipient','原渠道付款人','evidence',b->>'evidence'));
 END IF;
 sv:=(t->'basis'->>'storedFen')::bigint;total:=(t->>'totalFen')::bigint;
 IF sv>0 THEN
  SELECT COALESCE(sum(amount_fen),0) INTO prior FROM channel_refund_cases WHERE store_id=s AND kind='service' AND target_id=(b->>'targetId')::uuid AND id<>cid;
  SELECT COALESCE(sum(i.amount_fen),0) INTO allocated FROM channel_refund_items i JOIN channel_refund_cases c ON c.id=i.case_id WHERE c.store_id=s AND c.kind='service' AND c.target_id=(b->>'targetId')::uuid AND c.id<>cid AND i.method='stored';
  cum:=prior+amt;storedamt:=floor(cum::numeric*sv/total)::bigint;
  IF mod(cum::numeric*sv,total)>0 AND mod(cum::numeric*sv,total)>=mod(cum::numeric*(total-sv),total) THEN storedamt:=storedamt+1;END IF;
  storedamt:=storedamt-allocated;
  IF storedamt<0 OR storedamt>amt THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
  IF storedamt>0 THEN
   iid:=salon_add_refund_item(s,cid,'stored',NULL,storedamt,b,0);leftamt:=storedamt;
   FOR h IN SELECT h0.*,l.principal_fen AS original_principal,l.bonus_fen AS original_bonus,l.unknown_fen AS original_unknown FROM mixed_holds h0 JOIN benefit_lots l ON l.id=h0.lot_id WHERE h0.mixed_id=(t->'basis'->>'mixedId')::uuid AND h0.consumed_at IS NOT NULL ORDER BY h0.line_number,h0.start_fen,h0.id LOOP
    SELECT h.start_fen+COALESCE(sum(end_fen-start_fen),0) INTO startat FROM channel_refund_parts WHERE hold_id=h.id;
    take:=least(leftamt,h.end_fen-startat);IF take<=0 THEN CONTINUE;END IF;
    pv:=floor((startat+take)::numeric*h.original_principal/(h.original_principal+h.original_bonus+h.original_unknown))-floor(startat::numeric*h.original_principal/(h.original_principal+h.original_bonus+h.original_unknown));
    INSERT INTO channel_refund_parts(store_id,item_id,hold_id,lot_id,member_id,start_fen,end_fen,principal_fen,bonus_fen) VALUES(s,iid,h.id,h.lot_id,h.member_id,startat,startat+take,pv,CASE WHEN h.original_unknown>0 THEN 0 ELSE take-pv END);leftamt:=leftamt-take;EXIT WHEN leftamt=0;
   END LOOP;
   IF leftamt<>0 THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
  END IF;
 END IF;
 paidamt:=amt-storedamt;
 IF paidamt>0 OR(t->>'kind'='card' AND amt=0) THEN iid:=salon_add_refund_item(s,cid,t->'basis'->>'method',(t->'basis'->>'fundId')::uuid,paidamt,b,CASE WHEN storedamt>0 THEN 1 ELSE 0 END);END IF;
 IF EXISTS(SELECT 1 FROM channel_refund_items i JOIN payment_fund_records f ON f.id=i.fund_id WHERE i.case_id=cid AND (SELECT sum(amount_fen) FROM channel_refund_items WHERE fund_id=f.id)>f.amount_fen) THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'channel_refund.created',cid);RETURN cid;
END $function$;

CREATE OR REPLACE FUNCTION public.salon_apply_refund_item(s uuid, iid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE i channel_refund_items;c channel_refund_cases;l benefit_lots;ba benefit_accounts;locked card_return_events;pv bigint;gv bigint;idx int:=0;x record;at timestamptz:=clock_timestamp();uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;aid uuid;m mixed_settlements;pa payment_attempts;held prepay_reservations;ready boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO i FROM channel_refund_items WHERE store_id=s AND id=iid;IF i.id IS NULL THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO c FROM channel_refund_cases WHERE id=i.case_id;
 IF i.application_state='applied' THEN RETURN;END IF;
 IF i.method='stored' OR c.kind='card' THEN
  ready:=c.binding_id IS NOT DISTINCT FROM salon_purchase_binding_id(s,c.member_id) AND c.subject_version IS NOT DISTINCT FROM (SELECT max(version) FROM store_subject_versions WHERE store_id=s) AND NOT EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=c.member_id AND released_at IS NULL);
  IF i.method='stored' THEN ready:=ready AND NOT EXISTS(SELECT 1 FROM channel_refund_parts p JOIN benefit_lots bl ON bl.id=p.lot_id WHERE p.item_id=iid AND (bl.return_lock_id IS NOT NULL OR bl.return_closed_id IS NOT NULL));
  ELSE
   SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=c.target_id FOR UPDATE;SELECT * INTO locked FROM card_return_events WHERE id=l.return_lock_id AND case_id=c.id;
   ready:=ready AND locked.id IS NOT NULL AND l.return_closed_id IS NULL AND l.remaining_principal_fen=i.amount_fen AND l.remaining_bonus_fen=(c.basis->>'bonusFen')::bigint AND COALESCE(l.remaining_uses,0)=(c.basis->>'uses')::int;
  END IF;
  IF ready IS NOT TRUE THEN UPDATE channel_refund_items SET application_state='manual_attention',message=CASE WHEN state='succeeded' THEN '渠道款已实际退妥；原权益或权利人变化，保留原冻结，待人工核实' ELSE '原权益、主体或权利人变化，未恢复权益，待人工核实' END,version=version+1 WHERE id=iid;RETURN;END IF;
 END IF;
 IF i.method='stored' THEN
  SELECT * INTO ba FROM benefit_accounts WHERE store_id=s AND member_id=c.member_id FOR UPDATE;
  UPDATE channel_refund_parts SET applied_at=at WHERE item_id=iid;
  SELECT sum(principal_fen),sum(bonus_fen) INTO pv,gv FROM channel_refund_parts WHERE item_id=iid;
  FOR x IN SELECT lot_id,sum(principal_fen) AS p,sum(bonus_fen) AS g,sum(unknown_fen) AS u FROM channel_refund_parts WHERE item_id=iid GROUP BY lot_id ORDER BY lot_id LOOP
   idx:=idx+1;UPDATE benefit_lots SET consumed_fen=consumed_fen-x.p-x.g-x.u,remaining_principal_fen=remaining_principal_fen+x.p,remaining_bonus_fen=remaining_bonus_fen+x.g WHERE id=x.lot_id;
   INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,mixed_id,channel_refund_item_id) VALUES(gen_random_uuid(),s,c.member_id,x.lot_id,'mixed_restoration',x.p,x.g,ba.version+idx,at,(c.basis->>'mixedId')::uuid,iid);
  END LOOP;
  UPDATE benefit_accounts SET principal_fen=principal_fen+pv,bonus_fen=bonus_fen+gv,version=version+idx WHERE store_id=s AND member_id=c.member_id;
  UPDATE channel_refund_items SET state='succeeded',booked_at=at,refunded_at=at,message='按原消费坐标恢复本金和赠额，本子项不退现金' WHERE id=iid;
 ELSIF c.kind='card' AND (i.state='succeeded' OR i.method='zero') THEN
  SELECT * INTO ba FROM benefit_accounts WHERE store_id=s AND member_id=c.member_id FOR UPDATE;
  INSERT INTO card_return_events(id,store_id,case_id,lot_id,member_id,kind,reason,details,created_by,created_at) VALUES(iid,s,c.id,l.id,l.member_id,'completed','原渠道退款已确认，注销原剩余权益',jsonb_build_object('refundItemId',iid,'channel',i.method),uid,at);
  INSERT INTO card_return_receipts(id,store_id,case_id,lot_id,member_id,amount_fen,cancelled_bonus_fen,cancelled_uses,recipient,evidence,occurred_at,booked_at,funding_mode,refund_item_id) VALUES(iid,s,c.id,l.id,l.member_id,i.amount_fen,l.remaining_bonus_fen,COALESCE(l.remaining_uses,0),'原渠道付款人','可信原渠道退款凭证 '||COALESCE(i.provider_refund_id,'零本金注销'),COALESCE(i.refunded_at,at),at,'channel',iid);
  IF l.kind='punch_card' THEN INSERT INTO card_return_units SELECT s,u.card_id,u.ordinal,u.principal_fen,l.member_id,iid FROM punch_card_units u WHERE u.store_id=s AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims q WHERE q.store_id=s AND q.card_id=l.id AND q.ordinal=u.ordinal AND q.reversal_id IS NULL AND q.restoration_id IS NULL);END IF;
  UPDATE benefit_lots SET return_lock_id=NULL,return_closed_id=iid,consumed_fen=principal_fen+bonus_fen,remaining_principal_fen=0,remaining_bonus_fen=0,remaining_uses=CASE WHEN kind='punch_card' THEN 0 ELSE NULL END WHERE id=l.id;
  INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,uses_delta,card_return_id) VALUES(gen_random_uuid(),s,c.member_id,l.id,'card_return',-l.remaining_principal_fen,-l.remaining_bonus_fen,ba.version+1,at,-COALESCE(l.remaining_uses,0),iid);
  UPDATE benefit_accounts SET principal_fen=principal_fen-l.remaining_principal_fen,bonus_fen=bonus_fen-l.remaining_bonus_fen,version=version+1 WHERE store_id=s AND member_id=c.member_id;
  IF i.method='zero' THEN UPDATE channel_refund_items SET state='succeeded',booked_at=at,refunded_at=at,message='零本金权益已注销，本次没有渠道资金支出' WHERE id=iid;END IF;
 END IF;
 IF c.kind='fund' AND i.state='succeeded' THEN
  SELECT a.* INTO pa FROM payment_attempts a JOIN payment_fund_records f ON f.attempt_id=a.id WHERE f.id=i.fund_id;
  IF NOT EXISTS(SELECT 1 FROM payment_fund_records WHERE attempt_id=pa.id AND (salon_fund_applied(id) OR salon_fund_outstanding(id)>0)) THEN
   UPDATE payment_attempts SET state='closed',review_reason='原未应用款已退妥，原支付不再应用' WHERE id=pa.id;
   SELECT * INTO m FROM mixed_settlements WHERE id=pa.mixed_id;
   IF m.id IS NOT NULL AND m.state NOT IN ('completed','cancelled') THEN UPDATE mixed_holds SET released_at=at WHERE mixed_id=m.id AND consumed_at IS NULL AND released_at IS NULL;UPDATE mixed_settlements SET state='cancelled',cancel_reason='原未应用补款已原路退妥',cancelled_by=uid WHERE id=m.id;END IF;
   SELECT * INTO held FROM prepay_reservations WHERE id=pa.reservation_id;
   IF held.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM prepay_closures WHERE reservation_id=held.id) THEN INSERT INTO prepay_closures(id,store_id,member_id,reservation_id,kind,amount_fen,principal_fen,bonus_fen,booked_at,reason,request_id,request_hash,confirmed_by,funding_mode) VALUES(gen_random_uuid(),s,held.member_id,held.id,'cancelled',held.amount_fen,0,0,at,'未应用渠道款已原路退妥',gen_random_uuid(),'refund:'||iid::text,uid,'channel');END IF;
  END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM channel_refund_items WHERE id=iid AND state='succeeded') THEN UPDATE channel_refund_items SET application_state='applied',applied_at=at,version=version+1 WHERE id=iid;INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'channel_refund.applied',iid);END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.check_channel_refund_bundle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE cid uuid;BEGIN
 IF TG_TABLE_NAME='channel_refund_cases' THEN cid:=NEW.id;ELSIF TG_TABLE_NAME='channel_refund_items' THEN cid:=NEW.case_id;ELSE SELECT case_id INTO cid FROM channel_refund_items WHERE id=NEW.item_id;END IF;
 IF EXISTS(SELECT 1 FROM channel_refund_cases c WHERE c.id=cid AND c.amount_fen<>(SELECT COALESCE(sum(amount_fen),0) FROM channel_refund_items WHERE case_id=cid))
 OR EXISTS(SELECT 1 FROM channel_refund_items i JOIN payment_fund_records f ON f.id=i.fund_id WHERE i.case_id=cid AND ((SELECT sum(amount_fen) FROM channel_refund_items WHERE fund_id=f.id)>f.amount_fen OR(i.application_state='applied' AND i.state<>'succeeded')))
 OR EXISTS(SELECT 1 FROM channel_refund_items i WHERE i.case_id=cid AND i.method='stored' AND (i.amount_fen<>(SELECT COALESCE(sum(end_fen-start_fen),0) FROM channel_refund_parts WHERE item_id=i.id) OR(i.application_state='applied' AND (i.state<>'succeeded' OR EXISTS(SELECT 1 FROM channel_refund_parts WHERE item_id=i.id AND applied_at IS NULL)))))
 OR EXISTS(SELECT 1 FROM channel_refund_parts p JOIN mixed_holds h ON h.id=p.hold_id JOIN benefit_lots l ON l.id=p.lot_id WHERE p.item_id IN (SELECT id FROM channel_refund_items WHERE case_id=cid) AND(p.start_fen<h.start_fen OR p.end_fen>h.end_fen OR h.consumed_at IS NULL OR p.lot_id<>h.lot_id OR p.member_id<>h.member_id OR p.principal_fen<>floor(p.end_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen))-floor(p.start_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen+l.unknown_fen)) OR EXISTS(SELECT 1 FROM channel_refund_parts p2 WHERE p2.hold_id=p.hold_id AND p2.id<>p.id AND int8range(p.start_fen,p.end_fen,'[)') && int8range(p2.start_fen,p2.end_fen,'[)')))) THEN RAISE EXCEPTION 'refund source, limits and original parts must commit together' USING ERRCODE='23514';END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.check_stored_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE l benefit_lots;v bigint;p bigint;g bigint;free bigint;c card_return_receipts;
BEGIN
 FOR l IN SELECT * FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id AND kind='stored_value' LOOP
 SELECT COALESCE(sum(end_fen-start_fen),0),COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_allocations WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT v-COALESCE(sum(end_fen-start_fen),0),p-COALESCE(sum(principal_fen),0),g-COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_restoration_parts WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT v+COALESCE(sum(end_fen-start_fen),0),p+COALESCE(sum(principal_fen),0),g+COALESCE(sum(bonus_fen),0) INTO v,p,g FROM mixed_holds WHERE store_id=l.store_id AND lot_id=l.id AND consumed_at IS NOT NULL;
 SELECT v-COALESCE(sum(end_fen-start_fen),0),p-COALESCE(sum(principal_fen),0),g-COALESCE(sum(bonus_fen),0) INTO v,p,g FROM channel_refund_parts WHERE store_id=l.store_id AND lot_id=l.id AND applied_at IS NOT NULL;
 SELECT COALESCE(sum(upper(r)-lower(r)),0) INTO free FROM unnest(salon_stored_unspent(l.store_id,l.id)) AS x(r);
 v:=v+l.opening_spent_fen;p:=p+l.opening_spent_principal_fen;g:=g+l.opening_spent_bonus_fen;
 IF free<>l.principal_fen+l.bonus_fen+l.unknown_fen-v THEN RAISE EXCEPTION 'stored original ranges overlap' USING ERRCODE='23514'; END IF;
 IF l.return_closed_id IS NOT NULL THEN
 SELECT * INTO c FROM card_return_receipts WHERE store_id=l.store_id AND id=l.return_closed_id;
 IF NOT FOUND OR c.amount_fen<>l.principal_fen-p OR c.cancelled_bonus_fen<>l.bonus_fen-g OR c.cancelled_uses<>0 THEN RAISE EXCEPTION 'return must close original remaining principal and gift' USING ERRCODE='23514'; END IF;
 v:=v+c.amount_fen+c.cancelled_bonus_fen;p:=p+c.amount_fen;g:=g+c.cancelled_bonus_fen;
 END IF;
 IF l.consumed_fen<>v OR l.remaining_principal_fen<>l.principal_fen-p OR l.remaining_bonus_fen<>l.bonus_fen-g OR l.remaining_unknown_fen<>(SELECT COALESCE(sum(unknown_fen),0) FROM benefit_entries e WHERE e.store_id=l.store_id AND e.lot_id=l.id) THEN RAISE EXCEPTION 'stored ranges, inventory and ledger mismatch' USING ERRCODE='23514'; END IF;
 END LOOP;RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.guard_channel_refund_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN IF NEW.kind='mixed_restoration' AND current_user='salon_runtime' THEN RAISE EXCEPTION 'refund ledger requires controlled application' USING ERRCODE='42501';END IF;RETURN NEW;END $function$;

REVOKE ALL ON FUNCTION salon_opening_projection(),salon_unknown_account() FROM PUBLIC;
