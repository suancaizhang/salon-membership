-- Independent prepayment permission, immutable funding source and shared provider receipts.
ALTER TABLE payment_capabilities ADD COLUMN prepay_verified boolean NOT NULL DEFAULT false;
DO $$DECLARE n text;BEGIN FOR n IN SELECT conname FROM pg_constraint WHERE conrelid='payment_capabilities'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%status%purpose%' LOOP EXECUTE format('ALTER TABLE payment_capabilities DROP CONSTRAINT %I',n);END LOOP;END $$;
ALTER TABLE payment_capabilities ADD CHECK(status<>'wechat' OR (channel='wechat' AND merchant_reference LIKE 'WX-%' AND wechat_binding IS NOT NULL AND (purpose='service' OR prepay_verified)));
ALTER TABLE payment_capabilities ADD CHECK(status<>'alipay' OR (channel='alipay' AND merchant_reference LIKE 'ALI-%' AND alipay_binding IS NOT NULL AND (purpose='service' OR prepay_verified)));
CREATE TABLE store_prepay_states (
 store_id uuid NOT NULL REFERENCES stores(id),version int NOT NULL CHECK(version>0),status text NOT NULL CHECK(status IN ('normal','fulfillment','closed')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 8 AND 500),request_id uuid NOT NULL,request_hash text NOT NULL,configured_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(store_id,version),UNIQUE(store_id,request_id)
);
ALTER TABLE store_prepay_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_prepay_states FORCE ROW LEVEL SECURITY;
CREATE POLICY prepay_state_read ON store_prepay_states FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY prepay_state_create ON store_prepay_states FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND configured_by=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT ON store_prepay_states TO salon_runtime;
CREATE FUNCTION salon_prepay_open(s uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT COALESCE((SELECT status='normal' FROM store_prepay_states WHERE store_id=s ORDER BY version DESC LIMIT 1),true) $$;
REVOKE ALL ON FUNCTION salon_prepay_open(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_prepay_open(uuid) TO salon_runtime;

ALTER TABLE payment_attempts ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE payment_attempts ALTER COLUMN service_occurred_at DROP NOT NULL;
ALTER TABLE payment_attempts DROP CONSTRAINT payment_attempts_purpose_check;
ALTER TABLE payment_attempts ADD COLUMN reservation_id uuid;
ALTER TABLE payment_attempts ADD COLUMN purchase_id uuid;
ALTER TABLE payment_attempts ADD COLUMN operating_version int;
ALTER TABLE purchase_orders ADD UNIQUE(store_id,id);
ALTER TABLE payment_attempts ADD UNIQUE(store_id,id,reservation_id);
ALTER TABLE payment_attempts ADD FOREIGN KEY(store_id,reservation_id) REFERENCES prepay_reservations(store_id,id);
ALTER TABLE payment_attempts ADD FOREIGN KEY(store_id,purchase_id) REFERENCES purchase_orders(store_id,id);
ALTER TABLE payment_attempts ADD CHECK((purpose='service' AND order_id IS NOT NULL AND reservation_id IS NULL AND purchase_id IS NULL AND operating_version IS NULL AND service_occurred_at IS NOT NULL)
 OR(purpose IN ('stored_value','punch_card') AND mode IN ('wechat','alipay') AND order_id IS NULL AND reservation_id IS NOT NULL AND purchase_id IS NOT NULL AND operating_version IS NOT NULL AND service_occurred_at IS NULL AND pricing_version=0));
CREATE UNIQUE INDEX one_purchase_payment ON payment_attempts(reservation_id) WHERE reservation_id IS NOT NULL;
ALTER TABLE payment_receipts ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE payment_receipts ADD COLUMN reservation_id uuid;
ALTER TABLE payment_receipts ADD UNIQUE(store_id,id,reservation_id);
ALTER TABLE payment_receipts ADD FOREIGN KEY(store_id,id,reservation_id) REFERENCES payment_attempts(store_id,id,reservation_id);
ALTER TABLE payment_receipts ADD CHECK(num_nonnulls(order_id,reservation_id)=1);
ALTER TABLE prepay_reservations ADD COLUMN funding_mode text NOT NULL DEFAULT 'cash' CHECK(funding_mode IN ('cash','channel'));
ALTER TABLE prepay_reservations ADD COLUMN payment_attempt_id uuid;
ALTER TABLE prepay_reservations ADD FOREIGN KEY(store_id,payment_attempt_id,id) REFERENCES payment_attempts(store_id,id,reservation_id);
ALTER TABLE prepay_reservations ADD CHECK((funding_mode='cash')=(payment_attempt_id IS NULL));
ALTER TABLE prepay_closures ADD COLUMN funding_mode text NOT NULL DEFAULT 'cash' CHECK(funding_mode IN ('cash','channel'));
ALTER TABLE prepay_closures ADD COLUMN payment_receipt_id uuid;
ALTER TABLE prepay_closures ADD FOREIGN KEY(store_id,payment_receipt_id,reservation_id) REFERENCES payment_receipts(store_id,id,reservation_id);
ALTER TABLE prepay_closures ADD CHECK((funding_mode='cash' AND payment_receipt_id IS NULL) OR(funding_mode='channel' AND ((kind='issued' AND payment_receipt_id=id) OR(kind='cancelled' AND payment_receipt_id IS NULL))));

CREATE FUNCTION guard_prepay_funding() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r prepay_reservations;
BEGIN
 SELECT * INTO r FROM prepay_reservations WHERE store_id=NEW.store_id AND id=NEW.reservation_id;
 IF NEW.kind='issued' AND NOT salon_prepay_open(NEW.store_id) THEN RAISE EXCEPTION 'new prepayment blocked by operating state' USING ERRCODE='23514';END IF;
 IF NEW.funding_mode IS DISTINCT FROM r.funding_mode OR (r.funding_mode='channel' AND current_user='salon_runtime') THEN RAISE EXCEPTION 'channel funding cannot be recorded as cash' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER prepay_funding BEFORE INSERT ON prepay_closures FOR EACH ROW EXECUTE FUNCTION guard_prepay_funding();
CREATE FUNCTION guard_channel_cash_return() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF EXISTS(SELECT 1 FROM prepay_closures WHERE store_id=NEW.store_id AND id=NEW.lot_id AND funding_mode='channel') THEN RAISE EXCEPTION 'CHANNEL_REFUND_REQUIRED';END IF;RETURN NEW;END $$;
CREATE TRIGGER channel_cash_return_guard BEFORE INSERT ON card_return_cases FOR EACH ROW EXECUTE FUNCTION guard_channel_cash_return();

CREATE FUNCTION salon_purchase_payment_ready(aid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM payment_attempts a JOIN prepay_reservations r ON r.store_id=a.store_id AND r.id=a.reservation_id
 JOIN purchase_orders p ON p.store_id=r.store_id AND p.id=r.purchase_id JOIN benefit_accounts ba ON ba.store_id=r.store_id AND ba.member_id=r.member_id
 JOIN payment_capabilities c ON c.store_id=a.store_id AND c.channel=a.channel AND c.purpose=a.purpose AND c.version=(SELECT max(version) FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose=a.purpose)
 WHERE a.id=aid AND r.funding_mode='channel' AND r.payment_attempt_id=a.id AND r.purchase_id=a.purchase_id AND a.amount_fen=r.amount_fen
 AND a.purpose=p.snapshot->'offer'->>'kind' AND r.snapshot_hash=p.snapshot_hash AND ba.principal_known
 AND EXISTS(SELECT 1 FROM purchase_confirmations pc WHERE pc.store_id=p.store_id AND pc.purchase_id=p.id)
 AND p.binding_id IS NOT DISTINCT FROM (SELECT b.id FROM member_bindings b WHERE b.store_id=p.store_id AND b.member_id=p.member_id AND b.revoked_at IS NULL)
 AND p.subject_version=(SELECT max(version) FROM store_subject_versions WHERE store_id=p.store_id)
 AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=p.store_id AND h.member_id=p.member_id AND h.released_at IS NULL)
 AND salon_prepay_open(a.store_id) AND a.operating_version=COALESCE((SELECT max(version) FROM store_prepay_states WHERE store_id=a.store_id),0)
 AND c.status=a.mode AND c.prepay_verified AND c.merchant_reference=a.merchant_reference AND c.wechat_binding IS NOT DISTINCT FROM a.wechat_binding AND c.alipay_binding IS NOT DISTINCT FROM a.alipay_binding
 AND NOT EXISTS(SELECT 1 FROM prepay_closures cl WHERE cl.store_id=r.store_id AND cl.reservation_id=r.id)
 AND EXISTS(SELECT 1 FROM store_staff staff JOIN users u ON u.id=staff.user_id WHERE staff.store_id=a.store_id AND staff.user_id=a.created_by AND staff.status='active' AND u.status='active'))
$$;
REVOKE ALL ON FUNCTION salon_purchase_payment_ready(uuid) FROM PUBLIC;

CREATE FUNCTION salon_create_purchase_payment_intent(body jsonb,secret text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE sid uuid:=(body->>'storeId')::uuid;c payment_capabilities;r prepay_reservations;p purchase_orders;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(sid::text,2));
 SELECT * INTO c FROM payment_capabilities WHERE store_id=sid AND channel=body->>'channel' AND purpose=body->>'purpose' ORDER BY version DESC LIMIT 1;
 IF c.store_id IS NULL OR c.intent_key_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') OR salon_store_access(sid) IS NOT TRUE THEN RAISE EXCEPTION 'purchase payment intent denied' USING ERRCODE='42501';END IF;
 SELECT * INTO r FROM prepay_reservations WHERE store_id=sid AND id=(body->>'reservationId')::uuid;
 SELECT * INTO p FROM purchase_orders WHERE store_id=sid AND id=r.purchase_id;
 IF r.id IS NULL OR r.funding_mode<>'cash' OR r.payment_attempt_id IS NOT NULL OR r.purchase_id IS DISTINCT FROM (body->>'purchaseId')::uuid OR c.purpose IS DISTINCT FROM p.snapshot->'offer'->>'kind'
 OR (c.status='wechat' AND p.binding_id IS NULL) OR c.status NOT IN ('wechat','alipay') OR NOT c.prepay_verified OR c.version IS DISTINCT FROM (body->>'capabilityVersion')::int OR c.merchant_reference IS DISTINCT FROM body->>'merchantReference'
 OR (c.status='wechat' AND c.wechat_binding IS DISTINCT FROM body->'wechatBinding') OR (c.status='alipay' AND c.alipay_binding IS DISTINCT FROM body->'alipayBinding')
 OR NOT salon_prepay_open(sid) OR NOT salon_prepay_ready(sid,p.id) OR NOT EXISTS(SELECT 1 FROM benefit_accounts WHERE store_id=sid AND member_id=r.member_id AND principal_known)
 OR EXISTS(SELECT 1 FROM prepay_closures WHERE store_id=sid AND reservation_id=r.id) THEN RAISE EXCEPTION 'purchase payment binding changed' USING ERRCODE='23514';END IF;
 INSERT INTO payment_attempts(id,store_id,order_id,reservation_id,purchase_id,purpose,mode,channel,amount_fen,currency,pricing_version,operating_version,merchant_reference,capability_version,token_hash,scenario,delay_ms,request_id,request_hash,created_by,created_at,service_occurred_at,wechat_binding,alipay_binding)
 VALUES((body->>'id')::uuid,sid,NULL,r.id,p.id,c.purpose,c.status,c.channel,r.amount_fen,'CNY',0,COALESCE((SELECT max(version) FROM store_prepay_states WHERE store_id=sid),0),c.merchant_reference,c.version,body->>'tokenHash',c.scenario,c.delay_ms,(body->>'requestId')::uuid,body->>'requestHash',uid,(body->>'createdAt')::timestamptz,NULL,c.wechat_binding,c.alipay_binding);
 UPDATE prepay_reservations SET funding_mode='channel',payment_attempt_id=(body->>'id')::uuid WHERE id=r.id;
END $$;
REVOKE ALL ON FUNCTION salon_create_purchase_payment_intent(jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_create_purchase_payment_intent(jsonb,text) TO salon_runtime;

CREATE FUNCTION salon_apply_purchase_payment(aid uuid,authorized boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;r payment_receipts;held prepay_reservations;p purchase_orders;ba benefit_accounts;cl prepay_closures;at timestamptz:=clock_timestamp();bonus bigint;uses int;held_amount bigint;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 SELECT * INTO r FROM payment_receipts WHERE id=aid;
 SELECT * INTO held FROM prepay_reservations WHERE store_id=a.store_id AND id=a.reservation_id;
 SELECT * INTO cl FROM prepay_closures WHERE store_id=a.store_id AND reservation_id=held.id;
 IF cl.payment_receipt_id=aid THEN UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;RETURN;END IF;
 SELECT * INTO ba FROM benefit_accounts WHERE store_id=a.store_id AND member_id=held.member_id FOR UPDATE;
 SELECT COALESCE(sum(h.amount_fen),0) INTO held_amount FROM prepay_reservations h WHERE h.store_id=a.store_id AND h.member_id=held.member_id AND NOT EXISTS(SELECT 1 FROM prepay_closures x WHERE x.store_id=h.store_id AND x.reservation_id=h.id);
 IF authorized IS NOT TRUE OR r.id IS NULL OR r.amount_fen IS DISTINCT FROM a.amount_fen OR r.paid_at>at OR salon_purchase_payment_ready(aid) IS NOT TRUE OR ba.principal_fen+held_amount>300000 THEN
 UPDATE payment_attempts SET state='review',review_reason='渠道已收款：经营状态、准入、归属、约定或本金限额变化，保留预占且未发放，请核实原笔' WHERE id=aid;RETURN;END IF;
 SELECT * INTO p FROM purchase_orders WHERE store_id=a.store_id AND id=held.purchase_id;
 bonus:=(p.snapshot->'offer'->>'bonusFen')::bigint;uses:=CASE WHEN a.purpose='punch_card' THEN (p.snapshot->'offer'->>'totalUses')::int ELSE NULL END;
 INSERT INTO prepay_closures(id,store_id,member_id,reservation_id,kind,amount_fen,principal_fen,bonus_fen,lot_id,received_at,booked_at,reason,request_id,request_hash,confirmed_by,funding_mode,payment_receipt_id)
 VALUES(aid,a.store_id,held.member_id,held.id,'issued',r.amount_fen,r.amount_fen,bonus,aid,r.paid_at,at,'渠道验签确认收款并发放；尚未对账',aid,'channel:'||aid::text,a.created_by,'channel',aid);
 INSERT INTO benefit_lots(id,store_id,member_id,kind,principal_fen,bonus_fen,remaining_principal_fen,remaining_bonus_fen,issued_at,total_uses,remaining_uses,service_id)
 VALUES(aid,a.store_id,held.member_id,a.purpose,r.amount_fen,bonus,r.amount_fen,bonus,at,uses,uses,CASE WHEN uses IS NOT NULL THEN (p.snapshot->'offer'->'services'->0->>'serviceId')::uuid ELSE NULL END);
 IF uses IS NOT NULL THEN INSERT INTO punch_card_units(store_id,card_id,member_id,ordinal,principal_fen) SELECT a.store_id,aid,held.member_id,k,floor(k::numeric*r.amount_fen/uses)::bigint-floor((k-1)::numeric*r.amount_fen/uses)::bigint FROM generate_series(1,uses) k;END IF;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,principal_fen,bonus_fen,account_version,created_at,uses_delta) VALUES(aid,a.store_id,held.member_id,aid,r.amount_fen,bonus,ba.version+1,at,COALESCE(uses,0));
 UPDATE benefit_accounts SET principal_fen=principal_fen+r.amount_fen,bonus_fen=bonus_fen+bonus,version=version+1 WHERE store_id=a.store_id AND member_id=held.member_id;
 UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'prepay.channel_issued',aid);
END $$;
REVOKE ALL ON FUNCTION salon_apply_purchase_payment(uuid,boolean) FROM PUBLIC;

CREATE FUNCTION salon_cancel_channel_purchase(s uuid,rid uuid,request uuid,rh text,why text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE held prepay_reservations;a payment_attempts;old prepay_closures;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF salon_store_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'channel cancellation denied' USING ERRCODE='42501';END IF;
 SELECT * INTO held FROM prepay_reservations WHERE store_id=s AND id=rid;
 SELECT * INTO old FROM prepay_closures WHERE store_id=s AND request_id=request;
 IF FOUND THEN IF old.reservation_id IS DISTINCT FROM rid OR old.request_hash IS DISTINCT FROM rh THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 SELECT * INTO a FROM payment_attempts WHERE id=held.payment_attempt_id;
 IF held.funding_mode IS DISTINCT FROM 'channel' OR a.state NOT IN ('closed','failed') OR EXISTS(SELECT 1 FROM payment_receipts WHERE reservation_id=rid)
 OR EXISTS(SELECT 1 FROM prepay_closures WHERE store_id=s AND reservation_id=rid) OR length(why) NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'channel cancellation requires verified unpaid closure' USING ERRCODE='23514';END IF;
 INSERT INTO prepay_closures(id,store_id,member_id,reservation_id,kind,amount_fen,principal_fen,bonus_fen,booked_at,reason,request_id,request_hash,confirmed_by,funding_mode) VALUES(gen_random_uuid(),s,held.member_id,rid,'cancelled',held.amount_fen,0,0,clock_timestamp(),why,request,rh,uid,'channel');
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'prepay.channel_cancelled',rid);
END $$;
REVOKE ALL ON FUNCTION salon_cancel_channel_purchase(uuid,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_cancel_channel_purchase(uuid,uuid,uuid,text,text) TO salon_runtime;

CREATE FUNCTION salon_purchase_payment_context(aid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;result jsonb;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.reservation_id IS NULL OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'purchase payment context denied' USING ERRCODE='42501';END IF;
 SELECT jsonb_build_object('row',to_jsonb(a)||jsonb_build_object('amount_fen',a.amount_fen::text,'received_amount_fen',pr.amount_fen::text,'paid_at',pr.paid_at,'receipt_id',pr.id,'provider_transaction_id',pr.provider_transaction_id,'applied',a.state='succeeded'),
 'storeName',s.name,'serviceStaffName','','items',jsonb_build_array(jsonb_build_object('name',p.snapshot->'offer'->>'name','quantity',1)),
 'purchase',jsonb_build_object('number',p.number,'memberName',p.member_name,'memberNo',p.member_no,'offerName',p.snapshot->'offer'->>'name','bonusFen',p.snapshot->'offer'->>'bonusFen','totalUses',p.snapshot->'offer'->'totalUses'),
 'description',s.name||CASE WHEN a.purpose='stored_value' THEN '-储值充值' ELSE '-次卡购买' END,'expiresAt',a.created_at+interval '15 minutes',
 'canPrepare',a.state IN ('created','pending','unknown') AND pr.id IS NULL AND salon_purchase_payment_ready(aid)) INTO result FROM stores s JOIN purchase_orders p ON p.store_id=s.id AND p.id=a.purchase_id LEFT JOIN payment_receipts pr ON pr.id=aid WHERE s.id=a.store_id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION salon_purchase_payment_context(uuid,text) FROM PUBLIC;

ALTER FUNCTION salon_alipay_context(uuid,text) RENAME TO salon_service_alipay_context;
CREATE FUNCTION salon_alipay_context(aid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF EXISTS(SELECT 1 FROM payment_attempts WHERE id=aid AND purpose<>'service' AND mode='alipay') THEN RETURN salon_purchase_payment_context(aid,secret);END IF;RETURN salon_service_alipay_context(aid,secret);END $$;
REVOKE ALL ON FUNCTION salon_alipay_context(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_alipay_context(uuid,text) TO salon_runtime;
ALTER FUNCTION salon_wechat_context(uuid,text) RENAME TO salon_service_wechat_context;
CREATE FUNCTION salon_wechat_context(aid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF EXISTS(SELECT 1 FROM payment_attempts WHERE id=aid AND purpose<>'service' AND mode='wechat') THEN RETURN salon_purchase_payment_context(aid,secret);END IF;RETURN salon_service_wechat_context(aid,secret);END $$;
REVOKE ALL ON FUNCTION salon_wechat_context(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_wechat_context(uuid,text) TO salon_runtime;

CREATE FUNCTION salon_purchase_payer_allowed(aid uuid,secret text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'purchase payer access denied' USING ERRCODE='42501';END IF;
 IF current_setting('app.client',true) IS DISTINCT FROM 'customer' OR uid IS NULL THEN RETURN false;END IF;
 IF a.purpose='service' THEN RETURN true;END IF;
 RETURN EXISTS(SELECT 1 FROM purchase_orders p JOIN member_bindings b ON b.id=p.binding_id AND b.store_id=p.store_id AND b.member_id=p.member_id WHERE p.store_id=a.store_id AND p.id=a.purchase_id AND b.customer_id=uid AND b.revoked_at IS NULL AND NOT EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=p.store_id AND member_id=p.member_id AND released_at IS NULL));
END $$;
REVOKE ALL ON FUNCTION salon_purchase_payer_allowed(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_purchase_payer_allowed(uuid,text) TO salon_runtime;
ALTER FUNCTION salon_bind_wechat_payer(uuid,text) RENAME TO salon_bind_service_wechat_payer;
CREATE FUNCTION salon_bind_wechat_payer(aid uuid,secret text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;openid text;n int;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.mode<>'wechat' OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payer access denied' USING ERRCODE='42501';END IF;
 IF a.purpose='service' THEN RETURN salon_bind_service_wechat_payer(aid,secret);END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a.store_id::text,2));SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF salon_purchase_payer_allowed(aid,secret) IS NOT TRUE OR NOT EXISTS(SELECT 1 FROM users WHERE id=uid AND status='active') THEN RETURN 'payer';END IF;
 IF a.payer_user_id IS NOT NULL AND a.payer_user_id<>uid THEN RETURN 'payer';END IF;
 IF a.state='succeeded' THEN RETURN 'ok';END IF;
 IF a.created_at+interval '15 minutes'<=clock_timestamp() THEN RETURN 'expired';END IF;
 IF a.state IN ('failed','closed','review') THEN RETURN 'state';END IF;
 IF salon_purchase_payment_ready(aid) IS NOT TRUE THEN RETURN 'changed';END IF;
 SELECT count(*),min(subject_id) INTO n,openid FROM auth_identities WHERE user_id=uid AND provider='wechat' AND app_id=a.wechat_binding->>'spAppId';
 IF n<>1 OR (a.payer_openid IS NOT NULL AND a.payer_openid<>openid) THEN RETURN 'identity';END IF;
 UPDATE payment_attempts SET payer_user_id=uid,payer_openid=openid WHERE id=aid;
 IF a.payer_user_id IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,uid,'wechat.payer_bound',aid);END IF;
 RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION salon_bind_wechat_payer(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_bind_wechat_payer(uuid,text) TO salon_runtime;


CREATE FUNCTION salon_observe_payment(aid uuid,secret text,event jsonb,prepay_authorized boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;o orders;c payment_capabilities;r payment_receipts;prior jsonb;rejected text;binding_ok boolean;paid_time timestamptz;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payment observer denied' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a.store_id::text,2));
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 -- Closing an intent not yet dispatched races safely with customer authorization.
 IF event->>'unstarted'='true' AND a.payer_user_id IS NOT NULL THEN RETURN; END IF;
 SELECT payload INTO prior FROM payment_observations WHERE attempt_id=aid AND event_id=event->>'eventId';
 IF prior IS NOT NULL AND prior IS DISTINCT FROM event THEN RAISE EXCEPTION 'conflicting payment event' USING ERRCODE='23514'; END IF;
 binding_ok:=event->>'attemptId'=aid::text AND event->>'channel'=a.channel AND event->>'merchantReference'=a.merchant_reference AND event->>'currency'='CNY';
 IF a.mode='wechat' THEN
  binding_ok:=binding_ok AND event->>'mode'='wechat' AND event->'wechat'->>'spAppId'=a.wechat_binding->>'spAppId'
  AND event->'wechat'->>'spMerchantId'=a.wechat_binding->>'spMerchantId' AND event->'wechat'->>'subMerchantId'=a.wechat_binding->>'subMerchantId'
  AND event->'wechat'->>'outTradeNo'=replace(aid::text,'-','') AND event->'wechat'->>'tradeType'='JSAPI';
  IF event->>'state'='succeeded' THEN
   binding_ok:=binding_ok AND a.payer_openid IS NOT NULL AND event->'wechat'->>'payerHash'=encode(sha256(convert_to(a.payer_openid,'UTF8')),'hex') AND event->>'paidAt' IS NOT NULL;
   paid_time:=(event->>'paidAt')::timestamptz;
   binding_ok:=binding_ok AND paid_time<=clock_timestamp()+interval '5 minutes';
  END IF;
 ELSIF a.mode='alipay' THEN
  binding_ok:=binding_ok AND event->>'mode'='alipay' AND event->'alipay'->>'appId'=a.alipay_binding->>'appId'
  AND event->'alipay'->>'sellerId'=a.alipay_binding->>'sellerId' AND event->'alipay'->>'authorizationHash'=a.alipay_binding->>'authorizationHash'
  AND event->'alipay'->>'outTradeNo'=replace(aid::text,'-','');
  IF event->>'state'='succeeded' THEN paid_time:=(event->>'paidAt')::timestamptz;binding_ok:=binding_ok AND paid_time IS NOT NULL AND paid_time<=clock_timestamp()+interval '5 minutes';END IF;
 ELSIF event->>'mode' IS NOT NULL AND event->>'mode'<>'simulation' THEN binding_ok:=false;
 END IF;
 IF binding_ok IS NOT TRUE OR event->>'amountFen' IS DISTINCT FROM a.amount_fen::text OR (event->>'state') IS NULL OR event->>'state' NOT IN ('pending','unknown','failed','closed','succeeded') OR (event->>'state'='succeeded' AND COALESCE(event->>'providerTransactionId','')='') THEN rejected:='渠道通知与原支付绑定不一致'; END IF;
 IF event->>'state'='succeeded' AND COALESCE(event->>'providerTransactionId','')<>'' AND binding_ok IS TRUE
 AND (rejected IS NULL OR (a.mode IN ('wechat','alipay') AND (event->>'amountFen')::bigint>0)) THEN
  -- A verified real amount discrepancy is still a funds fact, never an order application.
  INSERT INTO payment_receipts(id,store_id,order_id,channel,merchant_reference,provider_transaction_id,amount_fen,mode,booked_at,wechat_binding,paid_at,alipay_binding,reservation_id)
  VALUES(aid,a.store_id,a.order_id,a.channel,a.merchant_reference,event->>'providerTransactionId',(event->>'amountFen')::bigint,a.mode,clock_timestamp(),a.wechat_binding,paid_time,a.alipay_binding,a.reservation_id) ON CONFLICT DO NOTHING;
  SELECT * INTO r FROM payment_receipts WHERE id=aid;
  IF r.id IS NULL OR r.provider_transaction_id IS DISTINCT FROM event->>'providerTransactionId' OR r.amount_fen IS DISTINCT FROM (event->>'amountFen')::bigint THEN rejected:='渠道流水已绑定其他支付或与原收款不同'; END IF;
 END IF;
 INSERT INTO payment_observations(attempt_id,event_id,payload,rejection) VALUES(aid,event->>'eventId',event,rejected) ON CONFLICT DO NOTHING;
 IF rejected IS NOT NULL THEN
  UPDATE payment_attempts SET state=CASE WHEN state='succeeded' THEN state ELSE 'review' END,review_reason=rejected WHERE id=aid;
  IF prior IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.observation_rejected',aid); END IF; RETURN;
 END IF;
 IF a.mode='alipay' AND event->>'qrCode' IS NOT NULL AND a.state NOT IN ('closed','failed','succeeded') THEN UPDATE payment_attempts SET qr_code=COALESCE(qr_code,event->>'qrCode') WHERE id=aid;END IF;
 IF a.mode='wechat' AND event->>'prepayId' IS NOT NULL AND a.payer_user_id IS NOT NULL AND a.state NOT IN ('closed','failed','succeeded') THEN
  UPDATE payment_attempts SET prepay_id=COALESCE(prepay_id,event->>'prepayId') WHERE id=aid;
 END IF;
 IF event->>'state'='succeeded' AND a.purpose<>'service' THEN
  PERFORM salon_apply_purchase_payment(aid,prepay_authorized);
 ELSIF event->>'state'='succeeded' THEN
  SELECT * INTO r FROM payment_receipts WHERE id=aid;
  SELECT * INTO o FROM orders WHERE store_id=a.store_id AND id=a.order_id;
  SELECT * INTO c FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose='service' ORDER BY version DESC LIMIT 1;
  IF o.payment_receipt_id=aid THEN UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSIF o.status='draft' AND o.payment_attempt_id=aid AND o.pricing_version=a.pricing_version AND o.total_fen=a.amount_fen AND r.amount_fen=a.amount_fen
   AND c.status=(a.mode) AND c.merchant_reference=a.merchant_reference AND c.wechat_binding IS NOT DISTINCT FROM a.wechat_binding AND c.alipay_binding IS NOT DISTINCT FROM a.alipay_binding
   AND salon_stored_plan_state(o.store_id,o.stored_value_plan_id) IS DISTINCT FROM 'pending' THEN
   UPDATE orders SET status='completed',payment_receipt_id=aid,completed_at=r.booked_at,service_occurred_at=a.service_occurred_at WHERE store_id=a.store_id AND id=a.order_id;
   UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSE UPDATE payment_attempts SET state='review',review_reason='渠道已收款：原订单或渠道能力已变化，请核实原单' WHERE id=aid; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM payment_receipts WHERE id=aid) AND a.state NOT IN ('failed','closed','succeeded') THEN
  UPDATE payment_attempts SET state=event->>'state',review_reason=NULL WHERE id=aid;
 END IF;
 IF prior IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.observed',aid); END IF;
END $$;

CREATE OR REPLACE FUNCTION check_prepay_limit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a benefit_accounts; held bigint;
BEGIN
 IF NOT salon_prepay_open(NEW.store_id) THEN RAISE EXCEPTION 'new prepayment blocked by operating state' USING ERRCODE='23514';END IF;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=NEW.store_id AND member_id=NEW.member_id FOR UPDATE;
 IF NOT FOUND OR NOT a.principal_known THEN RAISE EXCEPTION 'unknown principal blocks prepay' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(sum(r.amount_fen),0) INTO held FROM prepay_reservations r WHERE r.store_id=NEW.store_id AND r.member_id=NEW.member_id
 AND NOT EXISTS(SELECT 1 FROM prepay_closures c WHERE c.store_id=r.store_id AND c.reservation_id=r.id);
 IF a.principal_fen+held+NEW.amount_fen>300000 THEN RAISE EXCEPTION 'prepay principal limit exceeded' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION salon_observe_payment(uuid,text,jsonb,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_observe_payment(uuid,text,jsonb,boolean) TO salon_runtime;
CREATE OR REPLACE FUNCTION salon_observe_payment(aid uuid,secret text,event jsonb) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_observe_payment(aid,secret,event,false) $$;
