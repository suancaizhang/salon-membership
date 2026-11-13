CREATE FUNCTION check_punch_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM benefit_lots l WHERE l.store_id=NEW.store_id AND l.member_id=NEW.member_id AND l.kind='punch_card' AND
 (l.total_uses<>(SELECT count(*) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id)
 OR l.principal_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id)
 OR EXISTS(SELECT 1 FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND (u.ordinal>l.total_uses OR u.principal_fen<>floor(u.ordinal::numeric*l.principal_fen/l.total_uses)-floor((u.ordinal-1)::numeric*l.principal_fen/l.total_uses)))
 OR l.remaining_uses<>(SELECT count(*) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=u.store_id AND c.card_id=u.card_id AND c.ordinal=u.ordinal AND c.reversal_id IS NULL))
 OR l.remaining_principal_fen<>(SELECT COALESCE(sum(u.principal_fen),0) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=u.store_id AND c.card_id=u.card_id AND c.ordinal=u.ordinal AND c.reversal_id IS NULL))
 OR l.remaining_uses<>(SELECT COALESCE(sum(uses_delta),0) FROM benefit_entries e WHERE e.store_id=l.store_id AND e.lot_id=l.id)))
 THEN RAISE EXCEPTION 'punch card inventory, unit values and ledger mismatch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER punch_inventory_ledger AFTER INSERT ON benefit_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_punch_inventory();

CREATE CONSTRAINT TRIGGER punch_inventory_claims AFTER INSERT OR UPDATE ON punch_card_claims DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_punch_inventory();
CREATE FUNCTION check_punch_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
 AND l.member_id=r.member_id AND l.kind='punch_card' AND EXISTS(SELECT 1 FROM prepay_closures cash JOIN prepay_reservations hold ON hold.store_id=cash.store_id AND hold.id=cash.reservation_id JOIN purchase_orders po ON po.store_id=hold.store_id AND po.id=hold.purchase_id WHERE cash.store_id=l.store_id AND cash.id=l.id AND po.subject_version=p.subject_version) AND (SELECT count(*) FROM order_items WHERE store_id=o.store_id AND order_id=o.id)=1
 AND EXISTS(SELECT 1 FROM order_items i WHERE i.store_id=o.store_id AND i.order_id=o.id AND i.service_id=l.service_id AND i.quantity=q))
 OR EXISTS(SELECT 1 FROM punch_card_claims u WHERE u.store_id=r.store_id AND u.receipt_id=pid AND (u.member_id<>r.member_id OR u.card_id<>c))
 OR r.confirmed_at<p.created_at OR (p.snapshot->'order'->>'serviceOccurredAt')::timestamptz>p.created_at
 THEN RAISE EXCEPTION 'punch receipt, original units, order and ledger must commit together' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM punch_card_reversals rev WHERE rev.store_id=r.store_id AND rev.receipt_id=pid AND
 (rev.card_id<>c OR rev.uses<>q OR rev.principal_fen<>v OR q<>(SELECT count(*) FROM punch_card_claims WHERE store_id=rev.store_id AND receipt_id=pid AND reversal_id=rev.id)
 OR NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=rev.store_id AND e.reversal_id=rev.id AND e.kind='pass_restoration' AND e.lot_id=c AND e.principal_fen=v AND e.uses_delta=q)))
 THEN RAISE EXCEPTION 'punch reversal must restore original units and values' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER punch_receipt_bundle AFTER INSERT ON stored_value_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_punch_bundle();
CREATE CONSTRAINT TRIGGER punch_claim_bundle AFTER INSERT OR UPDATE ON punch_card_claims DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_punch_bundle();
CREATE CONSTRAINT TRIGGER punch_reversal_bundle AFTER INSERT ON punch_card_reversals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_punch_bundle();
CREATE CONSTRAINT TRIGGER punch_debit_bundle AFTER INSERT ON benefit_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.kind IN ('pass_redemption','pass_restoration')) EXECUTE FUNCTION check_punch_bundle();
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
 (l.id IS NULL OR e.id IS NULL OR po.snapshot->'offer'->>'kind'<>l.kind OR e.uses_delta<>COALESCE(l.total_uses,0)
 OR (l.kind='punch_card' AND (l.total_uses IS DISTINCT FROM (po.snapshot->'offer'->>'totalUses')::int OR l.service_id IS DISTINCT FROM (po.snapshot->'offer'->'services'->0->>'serviceId')::uuid))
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
    AND (r.benefit_kind='punch_card' OR o.total_fen=r.principal_fen+r.bonus_fen) AND o.completed_at=r.confirmed_at AND o.pricing_version=p.pricing_version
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
CREATE OR REPLACE FUNCTION check_stored_value_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE pid uuid; r stored_value_receipts; p stored_value_plans;
BEGIN
 IF TG_TABLE_NAME='stored_value_receipts' THEN pid:=NEW.id; ELSE pid:=NEW.settlement_id; END IF;
 SELECT * INTO r FROM stored_value_receipts WHERE store_id=NEW.store_id AND id=pid;
 SELECT * INTO p FROM stored_value_plans WHERE store_id=NEW.store_id AND id=pid;
 IF p.benefit_kind='punch_card' THEN RETURN NULL; END IF;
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
 WHERE a.store_id=r.store_id AND a.settlement_id=pid AND (l.kind<>'stored_value' OR a.member_id<>r.member_id OR po.subject_version<>p.subject_version
 OR a.principal_fen<>floor(a.end_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor(a.start_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))
 OR NOT EXISTS(SELECT 1 FROM order_items i CROSS JOIN jsonb_array_elements(po.snapshot->'offer'->'services') svc WHERE i.store_id=r.store_id AND i.order_id=r.order_id AND i.line_number=a.line_number AND svc->>'serviceId'=i.service_id::text)))
 THEN RAISE EXCEPTION 'stored service allocation mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM benefit_allocations a WHERE a.store_id=r.store_id AND a.settlement_id=pid GROUP BY a.lot_id HAVING
 NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=r.store_id AND e.settlement_id=pid AND e.lot_id=a.lot_id AND e.kind='consumption' AND e.principal_fen=-sum(a.principal_fen) AND e.bonus_fen=-sum(a.bonus_fen)))
 OR (SELECT count(*) FROM benefit_entries WHERE store_id=r.store_id AND settlement_id=pid)<>(SELECT count(DISTINCT lot_id) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid)
 THEN RAISE EXCEPTION 'stored debit ledger mismatch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION salon_stored_plan_state(s uuid,pid uuid) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p stored_value_plans; o orders; a benefit_accounts;
BEGIN
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;
 IF NOT FOUND OR NOT salon_benefit_access(s,p.member_id) THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM punch_card_reversals WHERE store_id=s AND receipt_id=pid) THEN RETURN 'reversed'; END IF;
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
END $$;

CREATE OR REPLACE FUNCTION salon_confirm_stored_value(s uuid,pid uuid,token text,sh text,rid uuid,rh text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
  IF NOT FOUND OR l.consumed_fen<>x."startFen" OR x."endFen">l.principal_fen+l.bonus_fen
   OR x."principalFen"<>floor(x."endFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor(x."startFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))
  THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
  INSERT INTO benefit_allocations VALUES(gen_random_uuid(),s,p.member_id,pid,l.id,x."lineNumber",x."startFen",x."endFen",x."principalFen",x."bonusFen");
  UPDATE benefit_lots SET consumed_fen=x."endFen",remaining_principal_fen=remaining_principal_fen-x."principalFen",remaining_bonus_fen=remaining_bonus_fen-x."bonusFen" WHERE store_id=s AND id=l.id;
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
END $$;
