-- Keep T20 funds and T21 refund observer wrappers; gate only service application.
CREATE OR REPLACE FUNCTION salon_observe_payment_before_resolutions(aid uuid,secret text,event jsonb,prepay_authorized boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
 IF event->>'state'='succeeded' AND a.mixed_id IS NOT NULL THEN
  PERFORM salon_apply_mixed(a.mixed_id);
  IF EXISTS(SELECT 1 FROM mixed_receipts WHERE id=a.mixed_id) THEN UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;ELSE UPDATE payment_attempts SET state='review',review_reason='补款已收到，整单未完成；保留储值冻结待核实' WHERE id=aid;END IF;
 ELSIF event->>'state'='succeeded' AND a.purpose<>'service' THEN
  PERFORM salon_apply_purchase_payment(aid,prepay_authorized);
 ELSIF event->>'state'='succeeded' THEN
  SELECT * INTO r FROM payment_receipts WHERE id=aid;
  SELECT * INTO o FROM orders WHERE store_id=a.store_id AND id=a.order_id;
  SELECT * INTO c FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose='service' ORDER BY version DESC LIMIT 1;
  IF o.payment_receipt_id=aid THEN UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSIF o.status='draft' AND o.payment_attempt_id=aid AND o.pricing_version=a.pricing_version AND o.total_fen=a.amount_fen AND r.amount_fen=a.amount_fen
   AND c.status=(a.mode) AND c.merchant_reference=a.merchant_reference AND c.wechat_binding IS NOT DISTINCT FROM a.wechat_binding AND c.alipay_binding IS NOT DISTINCT FROM a.alipay_binding
   AND salon_service_allowed(a.store_id,a.order_id,false)
   AND salon_stored_plan_state(o.store_id,o.stored_value_plan_id) IS DISTINCT FROM 'pending' THEN
   UPDATE orders SET status='completed',payment_receipt_id=aid,completed_at=r.booked_at,service_occurred_at=a.service_occurred_at WHERE store_id=a.store_id AND id=a.order_id;
   UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSE UPDATE payment_attempts SET state='review',review_reason='渠道已收款：原订单或渠道能力已变化，请核实原单' WHERE id=aid; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM payment_receipts WHERE id=aid) AND a.state NOT IN ('failed','closed','succeeded') THEN
  UPDATE payment_attempts SET state=event->>'state',review_reason=NULL WHERE id=aid;
 END IF;
 IF prior IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.observed',aid); END IF;
END $$;
REVOKE ALL ON FUNCTION salon_observe_payment_before_resolutions(uuid,text,jsonb,boolean) FROM PUBLIC,salon_runtime;
