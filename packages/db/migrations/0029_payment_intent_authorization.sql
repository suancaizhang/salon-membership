-- Merchant principals may read the observer hash, but must never choose it.
-- Anchor intent creation to a server secret provisioned only by platform config.
ALTER TABLE payment_capabilities ADD COLUMN intent_key_hash text NOT NULL DEFAULT '';
REVOKE INSERT ON payment_attempts FROM salon_runtime;
DROP POLICY payment_create ON payment_attempts;
CREATE FUNCTION salon_create_payment_intent(body jsonb,secret text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
 OR o.pricing_version IS DISTINCT FROM (body->>'pricingVersion')::integer OR c.status<>'simulation'
 OR c.version IS DISTINCT FROM (body->>'capabilityVersion')::integer OR c.merchant_reference IS DISTINCT FROM body->>'merchantReference'
 OR salon_stored_plan_state(sid,o.stored_value_plan_id)='pending'
 OR EXISTS(SELECT 1 FROM payment_attempts WHERE id=o.payment_attempt_id AND state NOT IN ('failed','closed'))
 THEN RAISE EXCEPTION 'payment intent binding changed' USING ERRCODE='23514'; END IF;
 INSERT INTO payment_attempts(id,store_id,order_id,channel,purpose,amount_fen,currency,pricing_version,merchant_reference,capability_version,token_hash,scenario,delay_ms,request_id,request_hash,created_by,created_at,service_occurred_at)
 VALUES((body->>'id')::uuid,sid,o.id,c.channel,'service',o.total_fen,'CNY',o.pricing_version,c.merchant_reference,c.version,body->>'tokenHash',c.scenario,c.delay_ms,(body->>'requestId')::uuid,body->>'requestHash',actor,(body->>'createdAt')::timestamptz,(body->>'serviceOccurredAt')::timestamptz);
END $$;
REVOKE ALL ON FUNCTION salon_create_payment_intent(jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_create_payment_intent(jsonb,text) TO salon_runtime;
