ALTER TABLE payment_capabilities DROP CONSTRAINT payment_capabilities_status_check;
ALTER TABLE payment_capabilities DROP CONSTRAINT payment_capabilities_merchant_reference_check;
ALTER TABLE payment_capabilities ADD CHECK(status IN ('disabled','simulation','wechat','alipay'));
ALTER TABLE payment_capabilities ADD CHECK(merchant_reference ~ '^(SIM|WX|ALI)-[A-Za-z0-9_-]{1,60}$');
ALTER TABLE payment_capabilities ADD COLUMN alipay_binding jsonb;
ALTER TABLE payment_capabilities ADD CHECK(status<>'alipay' OR (channel='alipay' AND purpose='service' AND merchant_reference LIKE 'ALI-%' AND alipay_binding IS NOT NULL));
ALTER TABLE payment_attempts DROP CONSTRAINT payment_attempts_mode_check;
-- Replace only T16's mode-specific shape check; preserve all other constraints.
DO $$DECLARE n text;BEGIN FOR n IN SELECT conname FROM pg_constraint WHERE conrelid='payment_attempts'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%mode%wechat_binding%' LOOP EXECUTE format('ALTER TABLE payment_attempts DROP CONSTRAINT %I',n);END LOOP;END $$;
ALTER TABLE payment_attempts ADD CHECK(mode IN ('simulation','wechat','alipay'));
ALTER TABLE payment_attempts ADD COLUMN alipay_binding jsonb;
ALTER TABLE payment_attempts ADD COLUMN qr_code text;
ALTER TABLE payment_attempts ADD CHECK((mode='simulation' AND wechat_binding IS NULL AND alipay_binding IS NULL AND payer_user_id IS NULL AND payer_openid IS NULL AND prepay_id IS NULL AND qr_code IS NULL)
 OR(mode='wechat' AND channel='wechat' AND wechat_binding IS NOT NULL AND alipay_binding IS NULL AND qr_code IS NULL)
 OR(mode='alipay' AND channel='alipay' AND alipay_binding IS NOT NULL AND wechat_binding IS NULL AND payer_user_id IS NULL AND payer_openid IS NULL AND prepay_id IS NULL));
ALTER TABLE payment_receipts DROP CONSTRAINT payment_receipts_mode_check;
ALTER TABLE payment_receipts ADD CHECK(mode IN ('simulation','wechat','alipay'));
ALTER TABLE payment_receipts ADD COLUMN alipay_binding jsonb;
ALTER TABLE payment_receipts ADD CHECK(mode<>'alipay' OR (channel='alipay' AND alipay_binding IS NOT NULL AND paid_at IS NOT NULL));
CREATE UNIQUE INDEX alipay_transaction_identity ON payment_receipts((alipay_binding->>'sellerId'),provider_transaction_id) WHERE mode='alipay';

CREATE FUNCTION salon_alipay_context(aid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;r payment_receipts;result jsonb;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.mode<>'alipay' OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'alipay payment access denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM payment_receipts WHERE id=aid;
 SELECT jsonb_build_object('row',to_jsonb(a)||jsonb_build_object('amount_fen',a.amount_fen::text,'received_amount_fen',r.amount_fen::text,'paid_at',r.paid_at,'receipt_id',r.id,'provider_transaction_id',r.provider_transaction_id,'applied',COALESCE(o.payment_receipt_id=aid,false)),
 'storeName',s.name,'expiresAt',a.created_at+interval '15 minutes','canPrepare',r.id IS NULL AND a.state IN ('created','pending','unknown') AND o.status='draft' AND o.payment_attempt_id=aid AND o.pricing_version=a.pricing_version
 AND EXISTS(SELECT 1 FROM payment_capabilities c WHERE c.store_id=a.store_id AND c.channel='alipay' AND c.purpose='service' AND c.version=(SELECT max(version) FROM payment_capabilities WHERE store_id=a.store_id AND channel='alipay' AND purpose='service') AND c.status='alipay' AND c.merchant_reference=a.merchant_reference AND c.alipay_binding=a.alipay_binding)
 AND EXISTS(SELECT 1 FROM store_staff staff JOIN users u ON u.id=staff.user_id WHERE staff.store_id=a.store_id AND staff.user_id=a.created_by AND staff.status='active' AND u.status='active')) INTO result FROM stores s JOIN orders o ON o.store_id=s.id WHERE s.id=a.store_id AND o.id=a.order_id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION salon_alipay_context(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_alipay_context(uuid,text) TO salon_runtime;

CREATE FUNCTION salon_payment_observation_ok(aid uuid,secret text,eid text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM payment_attempts WHERE id=aid AND token_hash=encode(sha256(convert_to(secret,'UTF8')),'hex')) THEN RAISE EXCEPTION 'observation access denied' USING ERRCODE='42501'; END IF;
 RETURN EXISTS(SELECT 1 FROM payment_observations WHERE attempt_id=aid AND event_id=eid AND rejection IS NULL);
END $$;
REVOKE ALL ON FUNCTION salon_payment_observation_ok(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_payment_observation_ok(uuid,text,text) TO salon_runtime;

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
  INSERT INTO payment_receipts(id,store_id,order_id,channel,merchant_reference,provider_transaction_id,amount_fen,mode,booked_at,wechat_binding,paid_at,alipay_binding)
  VALUES(aid,a.store_id,a.order_id,a.channel,a.merchant_reference,event->>'providerTransactionId',(event->>'amountFen')::bigint,a.mode,clock_timestamp(),a.wechat_binding,paid_time,a.alipay_binding) ON CONFLICT DO NOTHING;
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
 IF event->>'state'='succeeded' THEN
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
 OR o.pricing_version IS DISTINCT FROM (body->>'pricingVersion')::integer OR c.status NOT IN ('simulation','wechat','alipay') OR (c.status='wechat' AND c.wechat_binding IS DISTINCT FROM body->'wechatBinding')
 OR (c.status='alipay' AND c.alipay_binding IS DISTINCT FROM body->'alipayBinding')
 OR c.version IS DISTINCT FROM (body->>'capabilityVersion')::integer OR c.merchant_reference IS DISTINCT FROM body->>'merchantReference'
 OR salon_stored_plan_state(sid,o.stored_value_plan_id)='pending'
 OR EXISTS(SELECT 1 FROM payment_attempts WHERE id=o.payment_attempt_id AND state NOT IN ('failed','closed'))
 THEN RAISE EXCEPTION 'payment intent binding changed' USING ERRCODE='23514'; END IF;
 INSERT INTO payment_attempts(id,store_id,order_id,channel,purpose,amount_fen,currency,pricing_version,merchant_reference,capability_version,token_hash,scenario,delay_ms,request_id,request_hash,created_by,created_at,service_occurred_at,mode,wechat_binding,alipay_binding)
 VALUES((body->>'id')::uuid,sid,o.id,c.channel,'service',o.total_fen,'CNY',o.pricing_version,c.merchant_reference,c.version,body->>'tokenHash',c.scenario,c.delay_ms,(body->>'requestId')::uuid,body->>'requestHash',actor,(body->>'createdAt')::timestamptz,(body->>'serviceOccurredAt')::timestamptz,c.status,c.wechat_binding,c.alipay_binding);
END $$;


CREATE OR REPLACE FUNCTION guard_order_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF (NEW.total_fen IS DISTINCT FROM OLD.total_fen OR NEW.pricing_version IS DISTINCT FROM OLD.pricing_version OR NEW.stored_value_plan_id IS DISTINCT FROM OLD.stored_value_plan_id
 OR (NEW.status='completed' AND NEW.payment_receipt_id IS NULL) OR NEW.payment_attempt_id IS DISTINCT FROM OLD.payment_attempt_id)
 AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.store_id=OLD.store_id AND a.id=OLD.payment_attempt_id AND a.state NOT IN ('failed','closed'))
 THEN RAISE EXCEPTION 'unresolved channel payment blocks changes' USING ERRCODE='23514'; END IF;
 IF NEW.payment_attempt_id IS DISTINCT FROM OLD.payment_attempt_id AND NOT EXISTS(SELECT 1 FROM payment_attempts a JOIN payment_capabilities c ON c.store_id=a.store_id AND c.channel=a.channel AND c.purpose=a.purpose AND c.version=a.capability_version
 WHERE a.id=NEW.payment_attempt_id AND a.store_id=NEW.store_id AND a.order_id=NEW.id AND a.amount_fen=NEW.total_fen AND a.pricing_version=NEW.pricing_version AND c.status=a.mode AND c.wechat_binding IS NOT DISTINCT FROM a.wechat_binding AND c.alipay_binding IS NOT DISTINCT FROM a.alipay_binding AND c.merchant_reference=a.merchant_reference
 AND a.capability_version=(SELECT max(version) FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose=a.purpose)
 AND NEW.status='draft' AND salon_stored_plan_state(NEW.store_id,NEW.stored_value_plan_id) IS DISTINCT FROM 'pending')
 THEN RAISE EXCEPTION 'invalid channel payment intent' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
