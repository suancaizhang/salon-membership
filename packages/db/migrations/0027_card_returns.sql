-- Cash return of one original issued lot. Applications do not freeze balances.
CREATE TABLE card_return_cases (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,lot_id uuid NOT NULL,member_id uuid NOT NULL,binding_id uuid,subject_version integer NOT NULL,
 origin text NOT NULL CHECK(origin IN ('customer','owner')),reason text NOT NULL CHECK(length(reason) BETWEEN 4 AND 300),evidence text NOT NULL,
 requested_by uuid NOT NULL REFERENCES users(id),requested_at timestamptz NOT NULL,
 UNIQUE(store_id,id),UNIQUE(store_id,id,lot_id,member_id),FOREIGN KEY(store_id,lot_id,member_id) REFERENCES benefit_lots(store_id,id,member_id),
 FOREIGN KEY(store_id,binding_id,member_id) REFERENCES member_bindings(store_id,id,member_id)
);
CREATE TABLE card_return_events (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,lot_id uuid NOT NULL,member_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('processing','failed','unknown','released','needs_materials','manual_review','rejected','cancelled','supplement','completed')),
 reason text NOT NULL,details jsonb NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,
 UNIQUE(store_id,id,lot_id,member_id),UNIQUE(store_id,id,case_id,lot_id,member_id),FOREIGN KEY(store_id,case_id,lot_id,member_id) REFERENCES card_return_cases(store_id,id,lot_id,member_id)
);
CREATE TABLE card_return_receipts (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,lot_id uuid NOT NULL,member_id uuid NOT NULL,
 amount_fen bigint NOT NULL CHECK(amount_fen>=0),cancelled_bonus_fen bigint NOT NULL CHECK(cancelled_bonus_fen>=0),cancelled_uses integer NOT NULL CHECK(cancelled_uses>=0),
 recipient text NOT NULL CHECK(length(recipient) BETWEEN 1 AND 80),evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 500),occurred_at timestamptz NOT NULL,booked_at timestamptz NOT NULL,
 UNIQUE(store_id,id,lot_id,member_id),UNIQUE(store_id,case_id),UNIQUE(store_id,lot_id),CHECK(occurred_at<=booked_at),
 FOREIGN KEY(store_id,id,case_id,lot_id,member_id) REFERENCES card_return_events(store_id,id,case_id,lot_id,member_id),
 FOREIGN KEY(store_id,lot_id,member_id) REFERENCES benefit_lots(store_id,id,member_id)
);
CREATE TABLE card_return_commands (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,request_id uuid NOT NULL,request_hash text NOT NULL,action text NOT NULL,actor_id uuid NOT NULL REFERENCES users(id),
 UNIQUE(store_id,request_id),FOREIGN KEY(store_id,case_id) REFERENCES card_return_cases(store_id,id)
);
CREATE TABLE card_return_units (
 store_id uuid NOT NULL,card_id uuid NOT NULL,ordinal integer NOT NULL,principal_fen bigint NOT NULL,member_id uuid NOT NULL,receipt_id uuid NOT NULL,
 PRIMARY KEY(store_id,card_id,ordinal),FOREIGN KEY(store_id,card_id,ordinal,principal_fen) REFERENCES punch_card_units(store_id,card_id,ordinal,principal_fen),
 FOREIGN KEY(store_id,receipt_id,card_id,member_id) REFERENCES card_return_receipts(store_id,id,lot_id,member_id)
);
ALTER TABLE benefit_lots ADD COLUMN return_lock_id uuid;
ALTER TABLE benefit_lots ADD COLUMN return_closed_id uuid;
ALTER TABLE benefit_lots ADD FOREIGN KEY(store_id,return_lock_id,id,member_id) REFERENCES card_return_events(store_id,id,lot_id,member_id);
ALTER TABLE benefit_lots ADD FOREIGN KEY(store_id,return_closed_id,id,member_id) REFERENCES card_return_receipts(store_id,id,lot_id,member_id);
ALTER TABLE benefit_lots ADD CHECK(return_lock_id IS NULL OR return_closed_id IS NULL);
REVOKE UPDATE ON benefit_lots FROM salon_runtime;
ALTER TABLE benefit_entries ADD COLUMN card_return_id uuid;
ALTER TABLE benefit_entries ADD FOREIGN KEY(store_id,card_return_id,lot_id,member_id) REFERENCES card_return_receipts(store_id,id,lot_id,member_id);
ALTER TABLE benefit_entries ADD CHECK((kind='card_return')=(card_return_id IS NOT NULL));
ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_check;
ALTER TABLE benefit_entries ADD CHECK((kind='issuance' AND id=lot_id AND settlement_id IS NULL AND principal_fen>0 AND bonus_fen>=0 AND uses_delta>=0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='consumption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen<=0 AND principal_fen+bonus_fen<0 AND uses_delta=0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='pass_redemption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen=0 AND uses_delta<0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='pass_restoration' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen=0 AND uses_delta>0 AND reversal_id IS NOT NULL AND restoration_id IS NULL)
 OR(kind='consumption_restoration' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen>=0 AND principal_fen+bonus_fen>0 AND uses_delta=0 AND reversal_id IS NULL AND restoration_id IS NOT NULL)
 OR(kind='pass_refund' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen=0 AND uses_delta>0 AND reversal_id IS NULL AND restoration_id IS NOT NULL)
 OR(kind='card_return' AND settlement_id IS NULL AND reversal_id IS NULL AND restoration_id IS NULL AND principal_fen<=0 AND bonus_fen<=0 AND uses_delta<=0 AND (principal_fen+bonus_fen<0 OR uses_delta<0)));

CREATE INDEX return_cases_lot ON card_return_cases(store_id,lot_id,requested_at DESC,id);
CREATE INDEX return_cases_member ON card_return_cases(store_id,member_id,requested_at DESC,id);
CREATE INDEX return_events_case ON card_return_events(store_id,case_id,created_at DESC,id);
CREATE INDEX return_receipts_day ON card_return_receipts(store_id,booked_at,occurred_at);
ALTER TABLE card_return_cases ENABLE ROW LEVEL SECURITY;ALTER TABLE card_return_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE card_return_events ENABLE ROW LEVEL SECURITY;ALTER TABLE card_return_events FORCE ROW LEVEL SECURITY;
ALTER TABLE card_return_receipts ENABLE ROW LEVEL SECURITY;ALTER TABLE card_return_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE card_return_units ENABLE ROW LEVEL SECURITY;ALTER TABLE card_return_units FORCE ROW LEVEL SECURITY;
ALTER TABLE card_return_commands ENABLE ROW LEVEL SECURITY;ALTER TABLE card_return_commands FORCE ROW LEVEL SECURITY;
CREATE POLICY return_cases_read ON card_return_cases FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY return_events_read ON card_return_events FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY return_receipts_read ON card_return_receipts FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY return_units_read ON card_return_units FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY return_commands_read ON card_return_commands FOR SELECT USING(EXISTS(SELECT 1 FROM card_return_cases c WHERE c.store_id=card_return_commands.store_id AND c.id=card_return_commands.case_id));
GRANT SELECT ON card_return_cases,card_return_events,card_return_receipts,card_return_units,card_return_commands TO salon_runtime;
CREATE FUNCTION salon_card_return_state(s uuid,cid uuid) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE((SELECT CASE WHEN e.kind='released' THEN 'requested' ELSE e.kind END FROM card_return_events e WHERE e.store_id=c.store_id AND e.case_id=c.id AND e.kind<>'supplement' ORDER BY e.created_at DESC,e.id DESC LIMIT 1),'requested') FROM card_return_cases c WHERE c.store_id=s AND c.id=cid
$$;
REVOKE ALL ON FUNCTION salon_card_return_state(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_card_return_state(uuid,uuid) TO salon_runtime;

CREATE FUNCTION salon_card_return_command(s uuid,cid uuid,lid uuid,rid uuid,rh text,op text,input jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;c card_return_cases;previous card_return_commands;locked card_return_events;
 case_id uuid:=cid;event_id uuid:=gen_random_uuid();actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;at timestamptz:=clock_timestamp();
 is_owner boolean;st text;binding uuid;subject integer;pay_time timestamptz;data jsonb:=input;why text:=COALESCE(input->>'reason','');a benefit_accounts;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));at:=clock_timestamp();is_owner:=salon_store_access(s,true) IS TRUE;
 IF op='request' THEN
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=lid FOR UPDATE;
 ELSE
 SELECT * INTO c FROM card_return_cases WHERE store_id=s AND id=cid;
 IF NOT FOUND THEN RAISE EXCEPTION 'RETURN_NOT_FOUND'; END IF;
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=c.lot_id FOR UPDATE;
 END IF;
 IF l.id IS NULL OR actor IS NULL OR (NOT is_owner AND NOT (current_setting('app.client',true)='customer' AND salon_benefit_access(s,l.member_id) IS TRUE)) THEN RAISE EXCEPTION 'RETURN_NOT_FOUND'; END IF;
 IF NOT is_owner AND op<>'request' AND (op NOT IN ('cancelled','supplement') OR (op='cancelled' AND c.requested_by<>actor)) THEN RAISE EXCEPTION 'RETURN_NOT_FOUND'; END IF;
 SELECT * INTO previous FROM card_return_commands WHERE store_id=s AND request_id=rid;
 IF FOUND THEN IF previous.request_hash IS DISTINCT FROM rh OR previous.action<>op OR previous.actor_id<>actor OR (op<>'request' AND previous.case_id<>cid) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;RETURN previous.case_id; END IF;
 binding:=salon_purchase_binding_id(s,l.member_id);
 SELECT max(version) INTO subject FROM store_subject_versions WHERE store_id=s;
 IF op='request' THEN
 IF l.return_closed_id IS NOT NULL THEN RAISE EXCEPTION 'RETURN_ALREADY_COMPLETED'; END IF;
 IF length(why) NOT BETWEEN 4 AND 300 THEN RAISE EXCEPTION 'RETURN_INVALID_INPUT'; END IF;
 IF EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=l.member_id AND released_at IS NULL) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_PROTECTED'; END IF;
 IF l.remaining_principal_fen+l.remaining_bonus_fen=0 AND COALESCE(l.remaining_uses,0)=0 THEN RAISE EXCEPTION 'RETURN_NOTHING_LEFT'; END IF;
 IF EXISTS(SELECT 1 FROM card_return_cases q WHERE q.store_id=s AND q.lot_id=l.id AND salon_card_return_state(s,q.id) NOT IN ('completed','cancelled','rejected')) THEN RAISE EXCEPTION 'RETURN_ALREADY_OPEN'; END IF;
 IF is_owner AND ((input->>'ownershipVerified') IS DISTINCT FROM 'true' OR length(COALESCE(input->>'evidence','')) NOT BETWEEN 8 AND 500) THEN RAISE EXCEPTION 'RETURN_INVALID_INPUT'; END IF;
 IF NOT EXISTS(SELECT 1 FROM prepay_closures paid JOIN prepay_reservations reserved ON reserved.store_id=paid.store_id AND reserved.id=paid.reservation_id JOIN purchase_orders p ON p.store_id=reserved.store_id AND p.id=reserved.purchase_id WHERE paid.store_id=s AND paid.id=l.id AND paid.kind='issued' AND p.subject_version=subject) THEN RAISE EXCEPTION 'RETURN_OWNERSHIP_CHANGED'; END IF;
 INSERT INTO card_return_cases VALUES(case_id,s,l.id,l.member_id,binding,subject,CASE WHEN is_owner THEN 'owner' ELSE 'customer' END,why,COALESCE(input->>'evidence',''),actor,at);
 ELSE
 st:=salon_card_return_state(s,case_id);
 IF st IN ('completed','cancelled','rejected') THEN RAISE EXCEPTION 'RETURN_CLOSED'; END IF;
 IF op='processing' THEN
 IF l.return_lock_id IS NOT NULL THEN RAISE EXCEPTION 'RETURN_FROZEN'; END IF;
 IF c.binding_id IS DISTINCT FROM binding OR c.subject_version IS DISTINCT FROM subject OR l.return_closed_id IS NOT NULL THEN RAISE EXCEPTION 'RETURN_OWNERSHIP_CHANGED'; END IF;
 IF EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=l.member_id AND released_at IS NULL) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_PROTECTED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM benefit_accounts WHERE store_id=s AND member_id=l.member_id AND principal_known) THEN RAISE EXCEPTION 'PRINCIPAL_UNKNOWN'; END IF;
 IF l.remaining_principal_fen+l.remaining_bonus_fen=0 AND COALESCE(l.remaining_uses,0)=0 THEN RAISE EXCEPTION 'RETURN_NOTHING_LEFT'; END IF;
 IF (input->>'rightsVerified') IS DISTINCT FROM 'true' OR length(COALESCE(input->>'recipient','')) NOT BETWEEN 1 AND 80 OR length(COALESCE(input->>'evidence','')) NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'RETURN_INVALID_INPUT'; END IF;
 IF EXISTS(SELECT 1 FROM benefit_refund_requests f WHERE f.store_id=s AND NOT EXISTS(SELECT 1 FROM benefit_refund_results r WHERE r.store_id=f.store_id AND r.id=f.id) AND EXISTS(SELECT 1 FROM jsonb_array_elements(f.snapshot->'parts') x WHERE x->>'lotId'=l.id::text)) THEN RAISE EXCEPTION 'RETURN_RESTORATION_PENDING'; END IF;
 data:=input||jsonb_build_object('principalFen',l.remaining_principal_fen::text,'bonusFen',l.remaining_bonus_fen::text,'uses',COALESCE(l.remaining_uses,0),'bindingId',binding,'subjectVersion',subject);
 why:='核验退款权利人及最新原权益，冻结指定目标';
 INSERT INTO card_return_events VALUES(event_id,s,case_id,l.id,l.member_id,op,why,data,actor,at);
 UPDATE benefit_lots SET return_lock_id=event_id WHERE store_id=s AND id=l.id;
 -- Irreversibly invalidate only old plans which actually used this target.
 INSERT INTO stored_value_cancellations(store_id,plan_id,request_id,request_hash,reason,cancelled_by,cancelled_at)
 SELECT s,p.id,gen_random_uuid(),rh,'指定权益进入退卡处理，旧消费确认已失效',actor,at FROM stored_value_plans p WHERE p.store_id=s AND p.member_id=l.member_id AND NOT EXISTS(SELECT 1 FROM stored_value_receipts r WHERE r.store_id=s AND r.id=p.id) AND NOT EXISTS(SELECT 1 FROM stored_value_cancellations z WHERE z.store_id=s AND z.plan_id=p.id)
 AND (p.snapshot->'card'->>'id'=l.id::text OR EXISTS(SELECT 1 FROM jsonb_array_elements(p.snapshot->'allocations') x WHERE x->>'lotId'=l.id::text));
 UPDATE orders o SET stored_value_plan_id=NULL WHERE o.store_id=s AND o.status='draft' AND EXISTS(SELECT 1 FROM stored_value_cancellations z WHERE z.store_id=s AND z.plan_id=o.stored_value_plan_id);
 ELSIF op='completed' THEN
 IF l.return_lock_id IS NULL OR l.return_lock_id IS DISTINCT FROM (input->>'processingId')::uuid OR st NOT IN ('processing','failed','unknown') THEN RAISE EXCEPTION 'RETURN_PROCESSING_CHANGED'; END IF;
 SELECT * INTO locked FROM card_return_events WHERE store_id=s AND id=l.return_lock_id;
 IF (locked.details->>'bindingId')::uuid IS DISTINCT FROM binding OR (locked.details->>'subjectVersion')::integer IS DISTINCT FROM subject THEN RAISE EXCEPTION 'RETURN_OWNERSHIP_CHANGED'; END IF;
 IF EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=l.member_id AND released_at IS NULL) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_PROTECTED'; END IF;
 IF l.remaining_principal_fen IS DISTINCT FROM (input->>'amountFen')::bigint OR l.remaining_principal_fen IS DISTINCT FROM (locked.details->>'principalFen')::bigint OR l.remaining_bonus_fen IS DISTINCT FROM (locked.details->>'bonusFen')::bigint OR COALESCE(l.remaining_uses,0) IS DISTINCT FROM (locked.details->>'uses')::integer THEN RAISE EXCEPTION 'RETURN_PROCESSING_CHANGED'; END IF;
 IF (input->>'recipientVerified') IS DISTINCT FROM 'true' OR (input->>'recipient') IS DISTINCT FROM (locked.details->>'recipient') OR length(COALESCE(input->>'evidence','')) NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'RETURN_INVALID_INPUT'; END IF;
 IF (l.remaining_principal_fen>0 AND ((input->>'kind') IS DISTINCT FROM 'cash_refund' OR (input->>'cashRefunded') IS DISTINCT FROM 'true')) OR (l.remaining_principal_fen=0 AND ((input->>'kind') IS DISTINCT FROM 'zero_refund' OR (input->>'noCashPayable') IS DISTINCT FROM 'true')) THEN RAISE EXCEPTION 'RETURN_INVALID_INPUT'; END IF;
 pay_time:=(input->>'occurredAt')::timestamptz;IF pay_time IS NULL OR pay_time<date_trunc('milliseconds',locked.created_at) OR pay_time>at THEN RAISE EXCEPTION 'RETURN_INVALID_TIME'; END IF;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=l.member_id FOR UPDATE;
 why:='核实实际现金退妥或零本金确认后，注销指定剩余权益';
 INSERT INTO card_return_events VALUES(event_id,s,case_id,l.id,l.member_id,op,why,input,actor,at);
 INSERT INTO card_return_receipts VALUES(event_id,s,case_id,l.id,l.member_id,l.remaining_principal_fen,l.remaining_bonus_fen,COALESCE(l.remaining_uses,0),input->>'recipient',input->>'evidence',pay_time,at);
 IF l.kind='punch_card' THEN INSERT INTO card_return_units SELECT s,u.card_id,u.ordinal,u.principal_fen,l.member_id,event_id FROM punch_card_units u WHERE u.store_id=s AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims q WHERE q.store_id=s AND q.card_id=l.id AND q.ordinal=u.ordinal AND q.reversal_id IS NULL AND q.restoration_id IS NULL); END IF;
 UPDATE benefit_lots SET return_lock_id=NULL,return_closed_id=event_id,consumed_fen=principal_fen+bonus_fen,remaining_principal_fen=0,remaining_bonus_fen=0,remaining_uses=CASE WHEN kind='punch_card' THEN 0 ELSE NULL END WHERE store_id=s AND id=l.id;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,uses_delta,card_return_id) VALUES(gen_random_uuid(),s,l.member_id,l.id,'card_return',-l.remaining_principal_fen,-l.remaining_bonus_fen,a.version+1,at,-COALESCE(l.remaining_uses,0),event_id);
 UPDATE benefit_accounts SET principal_fen=principal_fen-l.remaining_principal_fen,bonus_fen=bonus_fen-l.remaining_bonus_fen,version=version+1 WHERE store_id=s AND member_id=l.member_id;
 ELSE
 IF op NOT IN ('failed','unknown','released','needs_materials','manual_review','rejected','cancelled','supplement') OR length(why) NOT BETWEEN 4 AND 300 THEN RAISE EXCEPTION 'RETURN_INVALID_INPUT'; END IF;
 IF op IN ('failed','unknown','released') THEN
 IF l.return_lock_id IS NULL THEN RAISE EXCEPTION 'RETURN_PROCESSING_CHANGED'; END IF;
 IF length(COALESCE(input->>'evidence','')) NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'RETURN_INVALID_INPUT'; END IF;
 IF op IN ('failed','released') AND (input->>'cashNotRefunded') IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'RETURN_INVALID_INPUT'; END IF;
 IF op='released' AND st='unknown' THEN RAISE EXCEPTION 'RETURN_CASH_UNRESOLVED'; END IF;
 IF op='released' THEN UPDATE benefit_lots SET return_lock_id=NULL WHERE store_id=s AND id=l.id;END IF;
 ELSIF op<>'supplement' AND l.return_lock_id IS NOT NULL THEN RAISE EXCEPTION 'RETURN_FROZEN'; END IF;
 INSERT INTO card_return_events VALUES(event_id,s,case_id,l.id,l.member_id,op,why,input,actor,at);
 END IF;
 END IF;
 INSERT INTO card_return_commands VALUES(gen_random_uuid(),s,case_id,rid,rh,op,actor);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'card_return.'||op,case_id);
 RETURN case_id;
END $$;
REVOKE ALL ON FUNCTION salon_card_return_command(uuid,uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_card_return_command(uuid,uuid,uuid,uuid,text,text,jsonb) TO salon_runtime;

ALTER FUNCTION salon_stored_available(uuid,uuid) RENAME TO salon_stored_unspent;
CREATE FUNCTION salon_stored_available(s uuid,lid uuid) RETURNS int8multirange LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE((SELECT salon_stored_unspent(s,lid) FROM benefit_lots WHERE store_id=s AND id=lid AND return_lock_id IS NULL AND return_closed_id IS NULL),'{}'::int8multirange)
$$;
REVOKE ALL ON FUNCTION salon_stored_available(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_stored_available(uuid,uuid) TO salon_runtime;
CREATE OR REPLACE FUNCTION salon_finish_benefit_refund(s uuid,fid uuid,rid uuid,rh text,sh text,action text,why text) RETURNS uuid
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
 IF l.return_closed_id IS NOT NULL THEN RAISE EXCEPTION 'BENEFIT_SOURCE_RETURNED'; END IF;
 IF l.return_lock_id IS NOT NULL THEN RAISE EXCEPTION 'BENEFIT_SOURCE_FROZEN'; END IF;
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
CREATE OR REPLACE FUNCTION salon_confirm_punch_card(s uuid,pid uuid,token text,sh text,rid uuid,rh text,mode text,evidence text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
 FOR x IN SELECT * FROM jsonb_to_recordset(p.snapshot->'card'->'units') AS t(ordinal integer,"principalFen" bigint) LOOP
  INSERT INTO punch_card_claims(id,store_id,member_id,card_id,ordinal,principal_fen,receipt_id) VALUES(gen_random_uuid(),s,p.member_id,card,x.ordinal,x."principalFen",pid);
 END LOOP;
 UPDATE benefit_lots SET remaining_uses=remaining_uses-q,remaining_principal_fen=remaining_principal_fen-v,consumed_fen=consumed_fen+v WHERE store_id=s AND id=card;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,settlement_id,uses_delta) VALUES(gen_random_uuid(),s,p.member_id,card,'pass_redemption',-v,0,a.version+1,at,pid,-q);
 UPDATE benefit_accounts SET principal_fen=principal_fen-v,version=version+1 WHERE store_id=s AND member_id=p.member_id;
 UPDATE orders SET status='completed',customer_type='member',member_id=p.member_id,stored_value_receipt_id=pid,completed_at=at,service_occurred_at=(p.snapshot->'order'->>'serviceOccurredAt')::timestamptz WHERE store_id=s AND id=p.order_id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'punch_card.redeemed',pid);
 RETURN pid;
END $$;
REVOKE ALL ON FUNCTION salon_confirm_punch_card(uuid,uuid,text,text,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_confirm_punch_card(uuid,uuid,text,text,uuid,text,text,text) TO salon_runtime;

ALTER FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) RENAME TO salon_reverse_punch_card_t13;
REVOKE ALL ON FUNCTION salon_reverse_punch_card_t13(uuid,uuid,uuid,text,text,text) FROM salon_runtime;
CREATE FUNCTION salon_reverse_punch_card(s uuid,pid uuid,rid uuid,rh text,why text,proof text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF NOT salon_store_access(s,true) THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 SELECT l0.* INTO l FROM benefit_lots l0 JOIN stored_value_plans p ON p.store_id=l0.store_id AND (p.snapshot->'card'->>'id')::uuid=l0.id WHERE p.store_id=s AND p.id=pid;
 IF l.return_closed_id IS NOT NULL THEN RAISE EXCEPTION 'BENEFIT_SOURCE_RETURNED'; END IF;
 IF l.return_lock_id IS NOT NULL THEN RAISE EXCEPTION 'BENEFIT_SOURCE_FROZEN'; END IF;
 RETURN salon_reverse_punch_card_t13(s,pid,rid,rh,why,proof);
END $$;
REVOKE ALL ON FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) TO salon_runtime;
CREATE OR REPLACE FUNCTION check_stored_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;v bigint;p bigint;g bigint;free bigint;c card_return_receipts;
BEGIN
 FOR l IN SELECT * FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id AND kind='stored_value' LOOP
 SELECT COALESCE(sum(end_fen-start_fen),0),COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_allocations WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT v-COALESCE(sum(end_fen-start_fen),0),p-COALESCE(sum(principal_fen),0),g-COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_restoration_parts WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT COALESCE(sum(upper(r)-lower(r)),0) INTO free FROM unnest(salon_stored_unspent(l.store_id,l.id)) AS x(r);
 IF free<>l.principal_fen+l.bonus_fen-v THEN RAISE EXCEPTION 'stored original ranges overlap' USING ERRCODE='23514'; END IF;
 IF l.return_closed_id IS NOT NULL THEN
 SELECT * INTO c FROM card_return_receipts WHERE store_id=l.store_id AND id=l.return_closed_id;
 IF NOT FOUND OR c.amount_fen<>l.principal_fen-p OR c.cancelled_bonus_fen<>l.bonus_fen-g OR c.cancelled_uses<>0 THEN RAISE EXCEPTION 'return must close original remaining principal and gift' USING ERRCODE='23514'; END IF;
 v:=v+c.amount_fen+c.cancelled_bonus_fen;p:=p+c.amount_fen;g:=g+c.cancelled_bonus_fen;
 END IF;
 IF l.consumed_fen<>v OR l.remaining_principal_fen<>l.principal_fen-p OR l.remaining_bonus_fen<>l.bonus_fen-g THEN RAISE EXCEPTION 'stored ranges, inventory and ledger mismatch' USING ERRCODE='23514'; END IF;
 END LOOP;RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION check_punch_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM benefit_lots l WHERE l.store_id=NEW.store_id AND l.member_id=NEW.member_id AND l.kind='punch_card' AND
 (l.total_uses<>(SELECT count(*) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id)
 OR l.principal_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id)
 OR EXISTS(SELECT 1 FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND (u.ordinal>l.total_uses OR u.principal_fen<>floor(u.ordinal::numeric*l.principal_fen/l.total_uses)-floor((u.ordinal-1)::numeric*l.principal_fen/l.total_uses)))
 OR l.remaining_uses<>(SELECT count(*) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=u.store_id AND c.card_id=u.card_id AND c.ordinal=u.ordinal AND c.reversal_id IS NULL AND c.restoration_id IS NULL) AND NOT EXISTS(SELECT 1 FROM card_return_units z WHERE z.store_id=u.store_id AND z.card_id=u.card_id AND z.ordinal=u.ordinal))
 OR l.remaining_principal_fen<>(SELECT COALESCE(sum(u.principal_fen),0) FROM punch_card_units u WHERE u.store_id=l.store_id AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=u.store_id AND c.card_id=u.card_id AND c.ordinal=u.ordinal AND c.reversal_id IS NULL AND c.restoration_id IS NULL) AND NOT EXISTS(SELECT 1 FROM card_return_units z WHERE z.store_id=u.store_id AND z.card_id=u.card_id AND z.ordinal=u.ordinal))
 OR l.remaining_uses<>(SELECT COALESCE(sum(uses_delta),0) FROM benefit_entries e WHERE e.store_id=l.store_id AND e.lot_id=l.id)))
 THEN RAISE EXCEPTION 'punch card inventory, unit values and ledger mismatch' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION check_card_return_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE lid uuid;l benefit_lots;c card_return_receipts;
BEGIN
 IF TG_TABLE_NAME='benefit_lots' THEN lid:=NEW.id;ELSIF TG_TABLE_NAME='card_return_units' THEN lid:=NEW.card_id;ELSE lid:=NEW.lot_id; END IF;
 SELECT * INTO l FROM benefit_lots WHERE store_id=NEW.store_id AND id=lid;
 IF (SELECT count(*) FROM card_return_cases q WHERE q.store_id=l.store_id AND q.lot_id=l.id AND salon_card_return_state(q.store_id,q.id) NOT IN ('completed','cancelled','rejected'))>1 THEN RAISE EXCEPTION 'one open return per lot' USING ERRCODE='23514'; END IF;
 IF l.return_lock_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM card_return_events e WHERE e.store_id=l.store_id AND e.id=l.return_lock_id AND e.lot_id=l.id AND e.kind='processing' AND salon_card_return_state(e.store_id,e.case_id) IN ('processing','failed','unknown') AND l.remaining_principal_fen=(e.details->>'principalFen')::bigint AND l.remaining_bonus_fen=(e.details->>'bonusFen')::bigint AND COALESCE(l.remaining_uses,0)=(e.details->>'uses')::integer) THEN RAISE EXCEPTION 'return freeze must match active processing and unchanged rights' USING ERRCODE='23514'; END IF;
 IF l.return_lock_id IS NULL AND EXISTS(SELECT 1 FROM card_return_cases q WHERE q.store_id=l.store_id AND q.lot_id=l.id AND salon_card_return_state(q.store_id,q.id) IN ('processing','failed','unknown')) THEN RAISE EXCEPTION 'processing return must retain freeze' USING ERRCODE='23514'; END IF;
 SELECT * INTO c FROM card_return_receipts WHERE store_id=l.store_id AND lot_id=l.id;
 IF FOUND THEN
 IF l.return_closed_id IS DISTINCT FROM c.id OR l.remaining_principal_fen<>0 OR l.remaining_bonus_fen<>0 OR COALESCE(l.remaining_uses,0)<>0
 OR NOT EXISTS(SELECT 1 FROM card_return_events e WHERE e.store_id=c.store_id AND e.id=c.id AND e.kind='completed')
 OR NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=c.store_id AND e.card_return_id=c.id AND e.lot_id=c.lot_id AND e.kind='card_return' AND e.principal_fen=-c.amount_fen AND e.bonus_fen=-c.cancelled_bonus_fen AND e.uses_delta=-c.cancelled_uses AND e.created_at=c.booked_at)
 OR (l.kind='punch_card' AND (c.cancelled_uses<>(SELECT count(*) FROM card_return_units u WHERE u.store_id=c.store_id AND u.receipt_id=c.id) OR c.amount_fen<>(SELECT COALESCE(sum(principal_fen),0) FROM card_return_units u WHERE u.store_id=c.store_id AND u.receipt_id=c.id)))
 OR EXISTS(SELECT 1 FROM card_return_units u JOIN punch_card_claims q ON q.store_id=u.store_id AND q.card_id=u.card_id AND q.ordinal=u.ordinal WHERE u.store_id=c.store_id AND u.receipt_id=c.id AND q.reversal_id IS NULL AND q.restoration_id IS NULL)
 THEN RAISE EXCEPTION 'cash return, remaining rights, ledger and closed lot must commit together' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER return_cases_bundle AFTER INSERT ON card_return_cases DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_card_return_bundle();
CREATE CONSTRAINT TRIGGER return_events_bundle AFTER INSERT ON card_return_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_card_return_bundle();
CREATE CONSTRAINT TRIGGER return_receipts_bundle AFTER INSERT ON card_return_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_card_return_bundle();
CREATE CONSTRAINT TRIGGER return_units_bundle AFTER INSERT ON card_return_units DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_card_return_bundle();
CREATE CONSTRAINT TRIGGER return_lot_bundle AFTER INSERT OR UPDATE ON benefit_lots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_card_return_bundle();
CREATE CONSTRAINT TRIGGER return_ledger_bundle AFTER INSERT ON benefit_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.card_return_id IS NOT NULL) EXECUTE FUNCTION check_card_return_bundle();
