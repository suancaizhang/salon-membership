-- T13 preserves original receipts and restores their exact value ranges or unit claims.
CREATE TABLE benefit_refund_requests (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,receipt_id uuid NOT NULL,member_id uuid NOT NULL,
 snapshot jsonb NOT NULL,snapshot_hash text NOT NULL,request_id uuid NOT NULL,request_hash text NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,
 UNIQUE(store_id,id),UNIQUE(store_id,request_id),UNIQUE(store_id,id,receipt_id,member_id),
 FOREIGN KEY(store_id,receipt_id,member_id) REFERENCES stored_value_receipts(store_id,id,member_id)
);
CREATE TABLE benefit_refund_results (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,receipt_id uuid NOT NULL,member_id uuid NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('completed','cancelled')),request_id uuid NOT NULL,request_hash text NOT NULL,
 principal_fen bigint NOT NULL CHECK(principal_fen>=0),bonus_fen bigint NOT NULL CHECK(bonus_fen>=0),uses integer NOT NULL CHECK(uses>=0),
 reason text NOT NULL,completed_by uuid NOT NULL REFERENCES users(id),completed_at timestamptz NOT NULL,
 UNIQUE(store_id,id),UNIQUE(store_id,request_id),UNIQUE(store_id,id,receipt_id,member_id),
 FOREIGN KEY(store_id,id,receipt_id,member_id) REFERENCES benefit_refund_requests(store_id,id,receipt_id,member_id),
 CHECK((outcome='completed' AND (principal_fen+bonus_fen>0 OR uses>0)) OR (outcome='cancelled' AND principal_fen=0 AND bonus_fen=0 AND uses=0))
);
CREATE TABLE benefit_restoration_parts (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,result_id uuid NOT NULL,receipt_id uuid NOT NULL,member_id uuid NOT NULL,lot_id uuid NOT NULL,
 allocation_id uuid,claim_id uuid,start_fen bigint,end_fen bigint,ordinal integer,
 principal_fen bigint NOT NULL CHECK(principal_fen>=0),bonus_fen bigint NOT NULL CHECK(bonus_fen>=0),
 FOREIGN KEY(store_id,result_id,receipt_id,member_id) REFERENCES benefit_refund_results(store_id,id,receipt_id,member_id),
 FOREIGN KEY(store_id,lot_id,member_id) REFERENCES benefit_lots(store_id,id,member_id),
 CHECK((allocation_id IS NOT NULL AND claim_id IS NULL AND start_fen IS NOT NULL AND end_fen IS NOT NULL AND start_fen>=0 AND end_fen>start_fen AND ordinal IS NULL AND principal_fen+bonus_fen=end_fen-start_fen)
 OR(allocation_id IS NULL AND claim_id IS NOT NULL AND start_fen IS NULL AND end_fen IS NULL AND ordinal IS NOT NULL AND ordinal>0 AND bonus_fen=0))
);
ALTER TABLE benefit_allocations ADD UNIQUE(store_id,id,settlement_id,member_id,lot_id);
ALTER TABLE punch_card_claims ADD UNIQUE(store_id,id,receipt_id,member_id,card_id);
ALTER TABLE benefit_restoration_parts ADD FOREIGN KEY(store_id,allocation_id,receipt_id,member_id,lot_id) REFERENCES benefit_allocations(store_id,id,settlement_id,member_id,lot_id);
ALTER TABLE benefit_restoration_parts ADD FOREIGN KEY(store_id,claim_id,receipt_id,member_id,lot_id) REFERENCES punch_card_claims(store_id,id,receipt_id,member_id,card_id);
ALTER TABLE punch_card_claims ADD COLUMN restoration_id uuid;
ALTER TABLE punch_card_claims ADD CHECK(reversal_id IS NULL OR restoration_id IS NULL);
ALTER TABLE punch_card_claims ADD FOREIGN KEY(store_id,restoration_id,receipt_id,member_id) REFERENCES benefit_refund_results(store_id,id,receipt_id,member_id);
DROP INDEX one_active_punch_unit;
CREATE UNIQUE INDEX one_active_punch_unit ON punch_card_claims(store_id,card_id,ordinal) WHERE reversal_id IS NULL AND restoration_id IS NULL;
ALTER TABLE benefit_entries ADD COLUMN restoration_id uuid;
ALTER TABLE benefit_entries ADD FOREIGN KEY(store_id,restoration_id,settlement_id,member_id) REFERENCES benefit_refund_results(store_id,id,receipt_id,member_id);
ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_check;
ALTER TABLE benefit_entries ADD CHECK((kind='issuance' AND id=lot_id AND settlement_id IS NULL AND principal_fen>0 AND bonus_fen>=0 AND uses_delta>=0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='consumption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen<=0 AND principal_fen+bonus_fen<0 AND uses_delta=0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='pass_redemption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen=0 AND uses_delta<0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='pass_restoration' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen=0 AND uses_delta>0 AND reversal_id IS NOT NULL AND restoration_id IS NULL)
 OR(kind='consumption_restoration' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen>=0 AND principal_fen+bonus_fen>0 AND uses_delta=0 AND reversal_id IS NULL AND restoration_id IS NOT NULL)
 OR(kind='pass_refund' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen=0 AND uses_delta>0 AND reversal_id IS NULL AND restoration_id IS NOT NULL));
CREATE UNIQUE INDEX one_restoration_lot ON benefit_entries(store_id,restoration_id,lot_id) WHERE restoration_id IS NOT NULL;
ALTER TABLE benefit_allocations DROP CONSTRAINT benefit_allocations_store_id_lot_id_start_fen_key;
ALTER TABLE benefit_lots DROP CONSTRAINT benefit_lots_check1;
ALTER TABLE benefit_lots ADD CHECK(consumed_fen BETWEEN 0 AND principal_fen+bonus_fen AND consumed_fen=principal_fen+bonus_fen-remaining_principal_fen-remaining_bonus_fen);
CREATE INDEX restoration_by_allocation ON benefit_restoration_parts(store_id,allocation_id);
CREATE INDEX refund_by_receipt ON benefit_refund_requests(store_id,receipt_id,created_at,id);
CREATE INDEX refund_by_member ON benefit_refund_requests(store_id,member_id,created_at DESC,id);
CREATE INDEX refund_result_day ON benefit_refund_results(store_id,completed_at) WHERE outcome='completed';
ALTER TABLE benefit_refund_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE benefit_refund_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE benefit_refund_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE benefit_refund_results FORCE ROW LEVEL SECURITY;
ALTER TABLE benefit_restoration_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE benefit_restoration_parts FORCE ROW LEVEL SECURITY;
CREATE POLICY refund_request_read ON benefit_refund_requests FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY refund_request_create ON benefit_refund_requests FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY refund_result_read ON benefit_refund_results FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY restoration_read ON benefit_restoration_parts FOR SELECT USING(salon_benefit_access(store_id,member_id));
GRANT SELECT,INSERT ON benefit_refund_requests TO salon_runtime;
GRANT SELECT ON benefit_refund_results,benefit_restoration_parts TO salon_runtime;
-- Ranges are original purchase coordinates, not cumulative net spend after refunds.
CREATE FUNCTION salon_stored_available(s uuid,lid uuid) RETURNS int8multirange LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT int8multirange(int8range(0,l.principal_fen+l.bonus_fen,'[)')) - COALESCE((
 SELECT range_agg(part.r) FROM benefit_allocations a CROSS JOIN LATERAL unnest(int8multirange(int8range(a.start_fen,a.end_fen,'[)')) -
 COALESCE((SELECT range_agg(int8range(b.start_fen,b.end_fen,'[)')) FROM benefit_restoration_parts b WHERE b.store_id=a.store_id AND b.allocation_id=a.id),'{}'::int8multirange)) AS part(r)
 WHERE a.store_id=s AND a.lot_id=lid),'{}'::int8multirange)
 FROM benefit_lots l WHERE l.store_id=s AND l.id=lid AND l.kind='stored_value'
$$;
REVOKE ALL ON FUNCTION salon_stored_available(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_stored_available(uuid,uuid) TO salon_runtime;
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
 OR (SELECT count(*) FROM benefit_entries WHERE store_id=r.store_id AND settlement_id=pid AND kind='consumption')<>(SELECT count(DISTINCT lot_id) FROM benefit_allocations WHERE store_id=r.store_id AND settlement_id=pid)
 THEN RAISE EXCEPTION 'stored debit ledger mismatch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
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
  IF NOT FOUND OR NOT (salon_stored_available(s,l.id) @> int8range(x."startFen",x."endFen",'[)')) OR x."endFen">l.principal_fen+l.bonus_fen
   OR x."principalFen"<>floor(x."endFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor(x."startFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))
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
END $$;
CREATE OR REPLACE FUNCTION check_punch_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM benefit_lots l WHERE l.store_id=NEW.store_id AND l.member_id=NEW.member_id AND l.kind='punch_card' AND
 (l.total_uses<>(SELECT count(*) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id)
 OR l.principal_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id)
 OR EXISTS(SELECT 1 FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND (u.ordinal>l.total_uses OR u.principal_fen<>floor(u.ordinal::numeric*l.principal_fen/l.total_uses)-floor((u.ordinal-1)::numeric*l.principal_fen/l.total_uses)))
 OR l.remaining_uses<>(SELECT count(*) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=u.store_id AND c.card_id=u.card_id AND c.ordinal=u.ordinal AND c.reversal_id IS NULL AND c.restoration_id IS NULL))
 OR l.remaining_principal_fen<>(SELECT COALESCE(sum(u.principal_fen),0) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=u.store_id AND c.card_id=u.card_id AND c.ordinal=u.ordinal AND c.reversal_id IS NULL AND c.restoration_id IS NULL))
 OR l.remaining_uses<>(SELECT COALESCE(sum(uses_delta),0) FROM benefit_entries e WHERE e.store_id=l.store_id AND e.lot_id=l.id)))
 THEN RAISE EXCEPTION 'punch card inventory, unit values and ledger mismatch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION salon_stored_plan_state(s uuid,pid uuid) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p stored_value_plans; o orders; a benefit_accounts;
BEGIN
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;
 IF NOT FOUND OR NOT salon_benefit_access(s,p.member_id) THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM punch_card_reversals WHERE store_id=s AND receipt_id=pid) THEN RETURN 'reversed'; END IF;
 IF EXISTS(SELECT 1 FROM benefit_refund_results WHERE store_id=s AND receipt_id=pid AND outcome='completed') THEN
 IF p.benefit_kind='stored_value' AND (SELECT COALESCE(sum(principal_fen+bonus_fen),0) FROM benefit_refund_results WHERE store_id=s AND receipt_id=pid AND outcome='completed')=(SELECT principal_fen+bonus_fen FROM stored_value_receipts WHERE store_id=s AND id=pid) THEN RETURN 'restored'; END IF;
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
END $$;


CREATE FUNCTION salon_finish_benefit_refund(s uuid,fid uuid,rid uuid,rh text,sh text,action text,why text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
 IF NOT FOUND OR l.kind<>r.benefit_kind THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 IF r.benefit_kind='stored_value' THEN
 SELECT * INTO b FROM benefit_allocations WHERE store_id=s AND id=(v->>'allocationId')::uuid AND settlement_id=r.id AND lot_id=l.id AND member_id=f.member_id;
 IF NOT FOUND OR (v->>'startFen')::bigint<b.start_fen OR (v->>'endFen')::bigint>b.end_fen OR (v->>'endFen')::bigint<=(v->>'startFen')::bigint
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts z WHERE z.store_id=s AND z.allocation_id=b.id AND int8range(z.start_fen,z.end_fen,'[)') && int8range((v->>'startFen')::bigint,(v->>'endFen')::bigint,'[)')) THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 pv:=floor((v->>'endFen')::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor((v->>'startFen')::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen));gv:=(v->>'endFen')::bigint-(v->>'startFen')::bigint-pv;
 IF pv IS DISTINCT FROM (v->>'principalFen')::bigint OR gv IS DISTINCT FROM (v->>'bonusFen')::bigint THEN RAISE EXCEPTION 'BENEFIT_REFUND_CHANGED'; END IF;
 INSERT INTO benefit_restoration_parts VALUES(gen_random_uuid(),s,fid,r.id,f.member_id,l.id,b.id,NULL,(v->>'startFen')::bigint,(v->>'endFen')::bigint,NULL,pv,gv);
 UPDATE benefit_lots SET consumed_fen=consumed_fen-pv-gv,remaining_principal_fen=remaining_principal_fen+pv,remaining_bonus_fen=remaining_bonus_fen+gv WHERE store_id=s AND id=l.id;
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
END $$;
REVOKE ALL ON FUNCTION salon_finish_benefit_refund(uuid,uuid,uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_finish_benefit_refund(uuid,uuid,uuid,text,text,text,text) TO salon_runtime;
-- The older whole-error reversal cannot bypass a pending or completed T13 restoration.
ALTER FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) RENAME TO salon_reverse_punch_card_t12;
REVOKE ALL ON FUNCTION salon_reverse_punch_card_t12(uuid,uuid,uuid,text,text,text) FROM salon_runtime;
CREATE FUNCTION salon_reverse_punch_card(s uuid,pid uuid,rid uuid,rh text,why text,proof text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF NOT salon_store_access(s,true) THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 IF EXISTS(SELECT 1 FROM benefit_refund_requests f LEFT JOIN benefit_refund_results x ON x.store_id=f.store_id AND x.id=f.id WHERE f.store_id=s AND f.receipt_id=pid AND (x.id IS NULL OR x.outcome='completed')) THEN RAISE EXCEPTION 'BENEFIT_REFUND_IN_PROGRESS'; END IF;
 RETURN salon_reverse_punch_card_t12(s,pid,rid,rh,why,proof);
END $$;
REVOKE ALL ON FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) TO salon_runtime;

CREATE FUNCTION check_stored_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;v bigint;p bigint;g bigint;free bigint;
BEGIN
 FOR l IN SELECT * FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id AND kind='stored_value' LOOP
 SELECT COALESCE(sum(end_fen-start_fen),0),COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_allocations WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT v-COALESCE(sum(end_fen-start_fen),0),p-COALESCE(sum(principal_fen),0),g-COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_restoration_parts WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT COALESCE(sum(upper(r)-lower(r)),0) INTO free FROM unnest(salon_stored_available(l.store_id,l.id)) AS x(r);
 IF l.consumed_fen<>v OR l.remaining_principal_fen<>l.principal_fen-p OR l.remaining_bonus_fen<>l.bonus_fen-g OR free<>l.principal_fen+l.bonus_fen-v THEN RAISE EXCEPTION 'stored ranges, inventory and ledger mismatch' USING ERRCODE='23514'; END IF;
 END LOOP;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stored_inventory_ledger AFTER INSERT ON benefit_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_stored_inventory();
CREATE CONSTRAINT TRIGGER stored_inventory_allocations AFTER INSERT ON benefit_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_stored_inventory();
CREATE CONSTRAINT TRIGGER stored_inventory_restorations AFTER INSERT ON benefit_restoration_parts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_stored_inventory();
CREATE FUNCTION check_benefit_refund_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
 IF r.principal_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid)
 OR r.bonus_fen<>(SELECT COALESCE(sum(bonus_fen),0) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid)
 OR r.uses<>(SELECT count(claim_id) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid)
 OR r.principal_fen IS DISTINCT FROM (f.snapshot->>'principalFen')::bigint OR r.bonus_fen IS DISTINCT FROM (f.snapshot->>'bonusFen')::bigint OR r.uses IS DISTINCT FROM (f.snapshot->>'uses')::integer
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts b JOIN benefit_allocations a ON a.store_id=b.store_id AND a.id=b.allocation_id JOIN benefit_lots l ON l.store_id=b.store_id AND l.id=b.lot_id
 WHERE b.store_id=r.store_id AND b.result_id=fid AND (b.start_fen<a.start_fen OR b.end_fen>a.end_fen OR b.principal_fen<>floor(b.end_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor(b.start_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts z WHERE z.store_id=b.store_id AND z.allocation_id=b.allocation_id AND z.id<>b.id AND int8range(z.start_fen,z.end_fen,'[)') && int8range(b.start_fen,b.end_fen,'[)'))))
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts b JOIN punch_card_claims c ON c.store_id=b.store_id AND c.id=b.claim_id WHERE b.store_id=r.store_id AND b.result_id=fid AND (c.ordinal<>b.ordinal OR c.principal_fen<>b.principal_fen OR c.restoration_id IS DISTINCT FROM fid OR c.reversal_id IS NOT NULL))
 OR EXISTS(SELECT 1 FROM benefit_restoration_parts b WHERE b.store_id=r.store_id AND b.result_id=fid GROUP BY b.lot_id HAVING NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=r.store_id AND e.restoration_id=fid AND e.lot_id=b.lot_id AND e.principal_fen=sum(b.principal_fen) AND e.bonus_fen=sum(b.bonus_fen) AND e.uses_delta=count(b.claim_id)))
 OR (SELECT count(*) FROM benefit_entries WHERE store_id=r.store_id AND restoration_id=fid)<>(SELECT count(DISTINCT lot_id) FROM benefit_restoration_parts WHERE store_id=r.store_id AND result_id=fid)
 THEN RAISE EXCEPTION 'restoration, original parts and ledger must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER refund_request_bundle AFTER INSERT ON benefit_refund_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_benefit_refund_bundle();
CREATE CONSTRAINT TRIGGER refund_result_bundle AFTER INSERT ON benefit_refund_results DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_benefit_refund_bundle();
CREATE CONSTRAINT TRIGGER refund_parts_bundle AFTER INSERT ON benefit_restoration_parts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_benefit_refund_bundle();
CREATE CONSTRAINT TRIGGER refund_ledger_bundle AFTER INSERT ON benefit_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.restoration_id IS NOT NULL) EXECUTE FUNCTION check_benefit_refund_bundle();

-- Historical ranges can recur after restoration; retain lookup performance without the former uniqueness.
CREATE INDEX allocations_lot_ranges ON benefit_allocations(store_id,lot_id,start_fen,end_fen);
CREATE INDEX allocations_receipt ON benefit_allocations(store_id,settlement_id,line_number,id);
CREATE INDEX restoration_lot ON benefit_restoration_parts(store_id,lot_id);
