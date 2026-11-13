CREATE FUNCTION salon_confirm_punch_card(s uuid,pid uuid,token text,sh text,rid uuid,rh text,mode text,evidence text) RETURNS uuid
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
CREATE FUNCTION salon_reverse_punch_card(s uuid,pid uuid,rid uuid,rh text,why text,proof text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r stored_value_receipts;p stored_value_plans;a benefit_accounts;l benefit_lots;old punch_card_reversals;card uuid;q integer;event_id uuid:=gen_random_uuid();actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;at timestamptz:=statement_timestamp();
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF NOT salon_store_access(s,true) THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 SELECT * INTO r FROM stored_value_receipts WHERE store_id=s AND id=pid AND benefit_kind='punch_card';
 IF NOT FOUND THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 SELECT * INTO old FROM punch_card_reversals WHERE store_id=s AND request_id=rid;
 IF FOUND THEN IF old.receipt_id<>pid OR old.request_hash<>rh OR old.reversed_by<>actor THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;RETURN old.id; END IF;
 IF EXISTS(SELECT 1 FROM punch_card_reversals WHERE store_id=s AND receipt_id=pid) THEN RAISE EXCEPTION 'PUNCH_ALREADY_REVERSED'; END IF;
 IF EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=r.member_id AND released_at IS NULL) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_PROTECTED'; END IF;
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;card:=(p.snapshot->'card'->>'id')::uuid;q:=(p.snapshot->'card'->>'uses')::integer;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=r.member_id FOR UPDATE;
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=card AND member_id=r.member_id FOR UPDATE;
 IF NOT FOUND OR l.remaining_uses+q>l.total_uses THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
 INSERT INTO punch_card_reversals(id,store_id,receipt_id,member_id,card_id,uses,principal_fen,request_id,request_hash,reason,evidence,reversed_by,reversed_at)
 VALUES(event_id,s,pid,r.member_id,card,q,r.principal_fen,rid,rh,why,proof,actor,at);
 UPDATE punch_card_claims SET reversal_id=event_id WHERE store_id=s AND receipt_id=pid AND reversal_id IS NULL;
 UPDATE benefit_lots SET remaining_uses=remaining_uses+q,remaining_principal_fen=remaining_principal_fen+r.principal_fen,consumed_fen=consumed_fen-r.principal_fen WHERE store_id=s AND id=card;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,settlement_id,uses_delta,reversal_id) VALUES(gen_random_uuid(),s,r.member_id,card,'pass_restoration',r.principal_fen,0,a.version+1,at,pid,q,event_id);
 UPDATE benefit_accounts SET principal_fen=principal_fen+r.principal_fen,version=version+1 WHERE store_id=s AND member_id=r.member_id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'punch_card.reversed',event_id);
 RETURN event_id;
END $$;
REVOKE ALL ON FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) TO salon_runtime;
