ALTER TABLE payment_capabilities DROP CONSTRAINT payment_capabilities_status_check;
ALTER TABLE payment_capabilities DROP CONSTRAINT payment_capabilities_merchant_reference_check;
ALTER TABLE payment_capabilities ADD CHECK(status IN ('disabled','simulation','wechat'));
ALTER TABLE payment_capabilities ADD CHECK(merchant_reference ~ '^(SIM|WX)-[A-Za-z0-9_-]{1,60}$');
ALTER TABLE payment_capabilities ADD COLUMN wechat_binding jsonb;
ALTER TABLE payment_capabilities ADD CHECK(status<>'wechat' OR (channel='wechat' AND purpose='service' AND merchant_reference LIKE 'WX-%' AND wechat_binding IS NOT NULL));
ALTER TABLE payment_attempts DROP CONSTRAINT payment_attempts_mode_check;
ALTER TABLE payment_attempts ADD CHECK(mode IN ('simulation','wechat'));
ALTER TABLE payment_attempts ADD COLUMN wechat_binding jsonb;
ALTER TABLE payment_attempts ADD COLUMN payer_user_id uuid REFERENCES users(id);
ALTER TABLE payment_attempts ADD COLUMN payer_openid text;
ALTER TABLE payment_attempts ADD COLUMN prepay_id text;
ALTER TABLE payment_attempts ADD CHECK((mode='wechat' AND channel='wechat' AND wechat_binding IS NOT NULL) OR (mode='simulation' AND wechat_binding IS NULL AND payer_user_id IS NULL AND payer_openid IS NULL AND prepay_id IS NULL));
ALTER TABLE payment_attempts ADD CHECK((payer_user_id IS NULL)=(payer_openid IS NULL));
ALTER TABLE payment_receipts DROP CONSTRAINT payment_receipts_mode_check;
ALTER TABLE payment_receipts ADD CHECK(mode IN ('simulation','wechat'));
ALTER TABLE payment_receipts ADD COLUMN wechat_binding jsonb;
ALTER TABLE payment_receipts ADD COLUMN paid_at timestamptz;
ALTER TABLE payment_receipts ADD CHECK(mode<>'wechat' OR (channel='wechat' AND wechat_binding IS NOT NULL AND paid_at IS NOT NULL));
CREATE UNIQUE INDEX wechat_transaction_identity ON payment_receipts((wechat_binding->>'spMerchantId'),(wechat_binding->>'subMerchantId'),provider_transaction_id) WHERE mode='wechat';

CREATE FUNCTION salon_wechat_context(aid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;r payment_receipts;result jsonb;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.mode<>'wechat' OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'wechat payment access denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM payment_receipts WHERE id=aid;
 SELECT jsonb_build_object('row',to_jsonb(a)||jsonb_build_object('amount_fen',a.amount_fen::text,'received_amount_fen',r.amount_fen::text,'paid_at',r.paid_at,'receipt_id',r.id,'provider_transaction_id',r.provider_transaction_id,'applied',COALESCE(o.payment_receipt_id=aid,false)),
 'storeName',s.name,'serviceStaffName',o.service_staff_name,'items',(SELECT jsonb_agg(jsonb_build_object('name',i.service_name,'quantity',i.quantity) ORDER BY i.line_number) FROM order_items i WHERE i.store_id=a.store_id AND i.order_id=a.order_id),
 'expiresAt',a.created_at+interval '15 minutes') INTO result FROM stores s JOIN orders o ON o.store_id=s.id WHERE s.id=a.store_id AND o.id=a.order_id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION salon_wechat_context(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_wechat_context(uuid,text) TO salon_runtime;

CREATE FUNCTION salon_bind_wechat_payer(aid uuid,secret text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;o orders;c payment_capabilities;uid uuid;openid text;n integer;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.mode<>'wechat' OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'wechat payer access denied' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a.store_id::text,2));
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 uid:=nullif(current_setting('app.user_id',true),'')::uuid;
 IF current_setting('app.client',true) IS DISTINCT FROM 'customer' OR uid IS NULL OR NOT EXISTS(SELECT 1 FROM users WHERE id=uid AND status='active') THEN RETURN 'identity'; END IF;
 IF a.payer_user_id IS NOT NULL AND a.payer_user_id<>uid THEN RETURN 'payer'; END IF;
 IF a.state='succeeded' THEN RETURN 'ok'; END IF;
 IF a.created_at+interval '15 minutes'<=clock_timestamp() THEN RETURN 'expired'; END IF;
 IF a.state IN ('failed','closed','review') THEN RETURN 'state'; END IF;
 SELECT * INTO c FROM payment_capabilities WHERE store_id=a.store_id AND channel='wechat' AND purpose='service' ORDER BY version DESC LIMIT 1;
 SELECT * INTO o FROM orders WHERE store_id=a.store_id AND id=a.order_id;
 IF c.status IS DISTINCT FROM 'wechat' OR c.merchant_reference IS DISTINCT FROM a.merchant_reference OR c.wechat_binding IS DISTINCT FROM a.wechat_binding
 OR o.status IS DISTINCT FROM 'draft' OR o.payment_attempt_id IS DISTINCT FROM aid OR o.pricing_version IS DISTINCT FROM a.pricing_version
 OR NOT EXISTS(SELECT 1 FROM store_staff staff JOIN users u ON u.id=staff.user_id WHERE staff.store_id=a.store_id AND staff.user_id=a.created_by AND staff.status='active' AND u.status='active') THEN RETURN 'changed'; END IF;
 SELECT count(*),min(subject_id) INTO n,openid FROM auth_identities WHERE user_id=uid AND provider='wechat' AND app_id=a.wechat_binding->>'spAppId';
 IF n<>1 THEN RETURN 'identity'; END IF;
 IF a.payer_openid IS NOT NULL AND a.payer_openid<>openid THEN RETURN 'identity'; END IF;
 UPDATE payment_attempts SET payer_user_id=uid,payer_openid=openid WHERE id=aid;
 IF a.payer_user_id IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,uid,'wechat.payer_bound',aid); END IF;
 RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION salon_bind_wechat_payer(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_bind_wechat_payer(uuid,text) TO salon_runtime;

CREATE OR REPLACE FUNCTION salon_observe_payment(aid uuid,secret text,event jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
 ELSIF event->>'mode' IS NOT NULL AND event->>'mode'<>'simulation' THEN binding_ok:=false;
 END IF;
 IF binding_ok IS NOT TRUE OR event->>'amountFen' IS DISTINCT FROM a.amount_fen::text OR (event->>'state') IS NULL OR event->>'state' NOT IN ('pending','unknown','failed','closed','succeeded') OR (event->>'state'='succeeded' AND COALESCE(event->>'providerTransactionId','')='') THEN rejected:='渠道通知与原支付绑定不一致'; END IF;
 IF event->>'state'='succeeded' AND COALESCE(event->>'providerTransactionId','')<>'' AND binding_ok IS TRUE
 AND (rejected IS NULL OR (a.mode='wechat' AND (event->>'amountFen')::bigint>0)) THEN
  -- A verified real amount discrepancy is still a funds fact, never an order application.
  INSERT INTO payment_receipts(id,store_id,order_id,channel,merchant_reference,provider_transaction_id,amount_fen,mode,booked_at,wechat_binding,paid_at)
  VALUES(aid,a.store_id,a.order_id,a.channel,a.merchant_reference,event->>'providerTransactionId',(event->>'amountFen')::bigint,a.mode,clock_timestamp(),a.wechat_binding,paid_time) ON CONFLICT DO NOTHING;
  SELECT * INTO r FROM payment_receipts WHERE id=aid;
  IF r.id IS NULL OR r.provider_transaction_id IS DISTINCT FROM event->>'providerTransactionId' OR r.amount_fen IS DISTINCT FROM (event->>'amountFen')::bigint THEN rejected:='渠道流水已绑定其他支付或与原收款不同'; END IF;
 END IF;
 INSERT INTO payment_observations(attempt_id,event_id,payload,rejection) VALUES(aid,event->>'eventId',event,rejected) ON CONFLICT DO NOTHING;
 IF rejected IS NOT NULL THEN
  UPDATE payment_attempts SET state=CASE WHEN state='succeeded' THEN state ELSE 'review' END,review_reason=rejected WHERE id=aid;
  IF prior IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.observation_rejected',aid); END IF; RETURN;
 END IF;
 IF a.mode='wechat' AND event->>'prepayId' IS NOT NULL AND a.payer_user_id IS NOT NULL AND a.state NOT IN ('closed','failed','succeeded') THEN
  UPDATE payment_attempts SET prepay_id=COALESCE(prepay_id,event->>'prepayId') WHERE id=aid;
 END IF;
 IF event->>'state'='succeeded' THEN
  SELECT * INTO r FROM payment_receipts WHERE id=aid;
  SELECT * INTO o FROM orders WHERE store_id=a.store_id AND id=a.order_id;
  SELECT * INTO c FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose='service' ORDER BY version DESC LIMIT 1;
  IF o.payment_receipt_id=aid THEN UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSIF o.status='draft' AND o.payment_attempt_id=aid AND o.pricing_version=a.pricing_version AND o.total_fen=a.amount_fen AND r.amount_fen=a.amount_fen
   AND c.status=(CASE WHEN a.mode='wechat' THEN 'wechat' ELSE 'simulation' END) AND c.merchant_reference=a.merchant_reference AND c.wechat_binding IS NOT DISTINCT FROM a.wechat_binding
   AND salon_stored_plan_state(o.store_id,o.stored_value_plan_id) IS DISTINCT FROM 'pending' THEN
   UPDATE orders SET status='completed',payment_receipt_id=aid,completed_at=r.booked_at,service_occurred_at=a.service_occurred_at WHERE store_id=a.store_id AND id=a.order_id;
   UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSE UPDATE payment_attempts SET state='review',review_reason='渠道已收款：原订单或渠道能力已变化，请核实原单' WHERE id=aid; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM payment_receipts WHERE id=aid) AND a.state NOT IN ('failed','closed','succeeded') THEN
  UPDATE payment_attempts SET state=event->>'state',review_reason=NULL WHERE id=aid;
 END IF;
 IF prior IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.observed',aid); END IF;
END $$;

CREATE OR REPLACE FUNCTION salon_create_payment_intent(body jsonb,secret text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE sid uuid;c payment_capabilities;o orders;actor uuid;
BEGIN
 sid:=(body->>'storeId')::uuid;
 PERFORM pg_advisory_xact_lock(hashtextextended(sid::text,2));
 SELECT * INTO c FROM payment_capabilities WHERE store_id=sid AND channel=body->>'channel' AND purpose='service' ORDER BY version DESC LIMIT 1;
 IF c.store_id IS NULL OR c.intent_key_hash='' OR c.intent_key_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex')
 OR salon_store_access(sid) IS NOT TRUE THEN RAISE EXCEPTION 'payment intent creation denied' USING ERRCODE='42501'; END IF;
 actor:=nullif(current_setting('app.user_id',true),'')::uuid;
 SELECT * INTO o FROM orders WHERE store_id=sid AND id=(body->>'orderId')::uuid;
 IF o.id IS NULL OR o.status<>'draft' OR o.customer_type<>'walk_in' OR o.total_fen IS DISTINCT FROM (body->>'amountFen')::bigint
 OR o.pricing_version IS DISTINCT FROM (body->>'pricingVersion')::integer OR c.status NOT IN ('simulation','wechat') OR (c.status='wechat' AND c.wechat_binding IS DISTINCT FROM body->'wechatBinding')
 OR c.version IS DISTINCT FROM (body->>'capabilityVersion')::integer OR c.merchant_reference IS DISTINCT FROM body->>'merchantReference'
 OR salon_stored_plan_state(sid,o.stored_value_plan_id)='pending'
 OR EXISTS(SELECT 1 FROM payment_attempts WHERE id=o.payment_attempt_id AND state NOT IN ('failed','closed'))
 THEN RAISE EXCEPTION 'payment intent binding changed' USING ERRCODE='23514'; END IF;
 INSERT INTO payment_attempts(id,store_id,order_id,channel,purpose,amount_fen,currency,pricing_version,merchant_reference,capability_version,token_hash,scenario,delay_ms,request_id,request_hash,created_by,created_at,service_occurred_at,mode,wechat_binding)
 VALUES((body->>'id')::uuid,sid,o.id,c.channel,'service',o.total_fen,'CNY',o.pricing_version,c.merchant_reference,c.version,body->>'tokenHash',c.scenario,c.delay_ms,(body->>'requestId')::uuid,body->>'requestHash',actor,(body->>'createdAt')::timestamptz,(body->>'serviceOccurredAt')::timestamptz,CASE WHEN c.status='wechat' THEN 'wechat' ELSE 'simulation' END,c.wechat_binding);
END $$;

CREATE OR REPLACE FUNCTION guard_order_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF (NEW.total_fen IS DISTINCT FROM OLD.total_fen OR NEW.pricing_version IS DISTINCT FROM OLD.pricing_version OR NEW.stored_value_plan_id IS DISTINCT FROM OLD.stored_value_plan_id
 OR (NEW.status='completed' AND NEW.payment_receipt_id IS NULL) OR NEW.payment_attempt_id IS DISTINCT FROM OLD.payment_attempt_id)
 AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.store_id=OLD.store_id AND a.id=OLD.payment_attempt_id AND a.state NOT IN ('failed','closed'))
 THEN RAISE EXCEPTION 'unresolved channel payment blocks changes' USING ERRCODE='23514'; END IF;
 IF NEW.payment_attempt_id IS DISTINCT FROM OLD.payment_attempt_id AND NOT EXISTS(SELECT 1 FROM payment_attempts a JOIN payment_capabilities c ON c.store_id=a.store_id AND c.channel=a.channel AND c.purpose=a.purpose AND c.version=a.capability_version
 WHERE a.id=NEW.payment_attempt_id AND a.store_id=NEW.store_id AND a.order_id=NEW.id AND a.amount_fen=NEW.total_fen AND a.pricing_version=NEW.pricing_version AND c.status=(CASE WHEN a.mode='wechat' THEN 'wechat' ELSE 'simulation' END) AND c.wechat_binding IS NOT DISTINCT FROM a.wechat_binding AND c.merchant_reference=a.merchant_reference
 AND a.capability_version=(SELECT max(version) FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose=a.purpose)
 AND NEW.status='draft' AND salon_stored_plan_state(NEW.store_id,NEW.stored_value_plan_id) IS DISTINCT FROM 'pending')
 THEN RAISE EXCEPTION 'invalid channel payment intent' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION salon_sim_provider(aid uuid,secret text,op text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;p simulated_provider_transactions;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payment observer denied' USING ERRCODE='42501'; END IF;
 IF a.mode<>'simulation' THEN RAISE EXCEPTION 'not a simulated payment' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(aid::text,15));
 IF op='create' THEN
 INSERT INTO simulated_provider_transactions(attempt_id,state,transaction_id,ready_at,unreachable)
 VALUES(aid,CASE WHEN a.scenario IN ('success','timeout_after_success','callback_before_response') THEN 'succeeded' WHEN a.scenario='failure' THEN 'failed' ELSE 'pending' END,
 'SIM-TXN-'||aid::text,CASE WHEN a.scenario='delayed_success' THEN clock_timestamp()+a.delay_ms*interval '1 millisecond' END,a.scenario='unreachable') ON CONFLICT DO NOTHING;
 END IF;
 SELECT * INTO p FROM simulated_provider_transactions WHERE attempt_id=aid;
 IF op='success' THEN UPDATE simulated_provider_transactions SET state='succeeded',unreachable=false,ready_at=NULL WHERE attempt_id=aid;
 ELSIF op='failure' AND p.state<>'succeeded' THEN UPDATE simulated_provider_transactions SET state='failed',unreachable=false,ready_at=NULL WHERE attempt_id=aid;
 ELSIF op='close' AND NOT p.unreachable AND p.state='pending' AND (p.ready_at IS NULL OR p.ready_at>clock_timestamp()) THEN UPDATE simulated_provider_transactions SET state='closed',ready_at=NULL WHERE attempt_id=aid;
 END IF;
 UPDATE simulated_provider_transactions SET state='succeeded',ready_at=NULL WHERE attempt_id=aid AND ready_at<=clock_timestamp() AND state='pending';
 SELECT * INTO p FROM simulated_provider_transactions WHERE attempt_id=aid;
 RETURN jsonb_build_object('scenario',a.scenario,'eventId',op||':'||COALESCE(p.state,'unknown'),'attemptId',aid,'channel',a.channel,'merchantReference',a.merchant_reference,'amountFen',a.amount_fen::text,'currency',a.currency,
 'state',CASE WHEN p.unreachable THEN 'unknown' ELSE COALESCE(p.state,'unknown') END,'providerTransactionId',CASE WHEN p.state='succeeded' THEN p.transaction_id ELSE NULL END);
END $$;
