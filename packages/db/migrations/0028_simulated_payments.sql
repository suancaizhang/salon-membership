-- T15: no real provider credentials or real payment capability is represented here.
CREATE TABLE payment_capabilities (
 store_id uuid NOT NULL REFERENCES stores(id),channel text NOT NULL CHECK(channel IN ('wechat','alipay')),
 purpose text NOT NULL CHECK(purpose IN ('service','stored_value','punch_card')),version integer NOT NULL CHECK(version>0),
 status text NOT NULL CHECK(status IN ('disabled','simulation')),merchant_reference text NOT NULL CHECK(merchant_reference ~ '^SIM-[A-Za-z0-9_-]{1,60}$'),
 reason text NOT NULL,scenario text NOT NULL CHECK(scenario IN ('pending','success','failure','timeout_after_success','unreachable','delayed_success','callback_before_response')),
 delay_ms integer NOT NULL CHECK(delay_ms BETWEEN 0 AND 60000),request_id uuid NOT NULL,request_hash text NOT NULL,
 configured_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(store_id,channel,purpose,version),UNIQUE(store_id,request_id)
);
CREATE TABLE payment_attempts (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,order_id uuid NOT NULL,channel text NOT NULL CHECK(channel IN ('wechat','alipay')),
 purpose text NOT NULL CHECK(purpose='service'),mode text NOT NULL DEFAULT 'simulation' CHECK(mode='simulation'),
 amount_fen bigint NOT NULL CHECK(amount_fen BETWEEN 1 AND 9999999999999),currency text NOT NULL CHECK(currency='CNY'),pricing_version integer NOT NULL,
 merchant_reference text NOT NULL,capability_version integer NOT NULL,token_hash text NOT NULL,
 scenario text NOT NULL,delay_ms integer NOT NULL,
 state text NOT NULL DEFAULT 'created' CHECK(state IN ('created','pending','unknown','failed','closed','succeeded','review')),
 review_reason text,request_id uuid NOT NULL,request_hash text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL,service_occurred_at timestamptz NOT NULL CHECK(service_occurred_at<=created_at),
 UNIQUE(store_id,id),UNIQUE(store_id,id,order_id),UNIQUE(store_id,request_id),
 FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id),
 FOREIGN KEY(store_id,channel,purpose,capability_version) REFERENCES payment_capabilities(store_id,channel,purpose,version)
);
CREATE TABLE payment_observations (
 attempt_id uuid NOT NULL REFERENCES payment_attempts(id),event_id text NOT NULL,payload jsonb NOT NULL,rejection text,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(attempt_id,event_id)
);
CREATE TABLE payment_receipts (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,order_id uuid NOT NULL,channel text NOT NULL,merchant_reference text NOT NULL,
 provider_transaction_id text NOT NULL,amount_fen bigint NOT NULL CHECK(amount_fen>0),mode text NOT NULL CHECK(mode='simulation'),
 booked_at timestamptz NOT NULL,UNIQUE(store_id,id,order_id),
 UNIQUE(mode,channel,merchant_reference,provider_transaction_id),
 FOREIGN KEY(store_id,id,order_id) REFERENCES payment_attempts(store_id,id,order_id)
);
CREATE TABLE simulated_provider_transactions (
 attempt_id uuid PRIMARY KEY REFERENCES payment_attempts(id),state text NOT NULL,transaction_id text NOT NULL,
 ready_at timestamptz,unreachable boolean NOT NULL DEFAULT false
);
ALTER TABLE orders ADD COLUMN payment_attempt_id uuid;
ALTER TABLE orders ADD COLUMN payment_receipt_id uuid;
ALTER TABLE orders ADD FOREIGN KEY(store_id,payment_attempt_id,id) REFERENCES payment_attempts(store_id,id,order_id);
ALTER TABLE orders ADD FOREIGN KEY(store_id,payment_receipt_id,id) REFERENCES payment_receipts(store_id,id,order_id);
CREATE UNIQUE INDEX payment_receipt_applied ON orders(payment_receipt_id) WHERE payment_receipt_id IS NOT NULL;
ALTER TABLE orders DROP CONSTRAINT orders_completion_fields;
ALTER TABLE orders ADD CONSTRAINT orders_completion_fields CHECK(
 (status='draft' AND completed_at IS NULL AND service_occurred_at IS NULL AND num_nonnulls(cash_receipt_id,waiver_receipt_id,stored_value_receipt_id,payment_receipt_id)=0)
 OR (status='completed' AND completed_at IS NOT NULL AND service_occurred_at IS NOT NULL
 AND num_nonnulls(cash_receipt_id,waiver_receipt_id,stored_value_receipt_id,payment_receipt_id)=1
 AND ((waiver_receipt_id IS NOT NULL AND total_fen=0) OR (waiver_receipt_id IS NULL AND total_fen>0))
 AND (stored_value_receipt_id IS NULL OR (member_id IS NOT NULL AND customer_type='member'))));

ALTER TABLE payment_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_capabilities FORCE ROW LEVEL SECURITY;
CREATE POLICY capability_read ON payment_capabilities FOR SELECT USING(salon_store_access(store_id) OR current_setting('app.platform_admin',true)='true');
CREATE POLICY capability_create ON payment_capabilities FOR INSERT WITH CHECK(current_setting('app.platform_admin',true)='true' AND configured_by=nullif(current_setting('app.user_id',true),'')::uuid);
ALTER TABLE payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_read ON payment_attempts FOR SELECT USING(salon_store_access(store_id) OR current_setting('app.platform_admin',true)='true');
CREATE POLICY payment_create ON payment_attempts FOR INSERT WITH CHECK(salon_store_access(store_id) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid AND state='created' AND review_reason IS NULL);
ALTER TABLE payment_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_receipt_read ON payment_receipts FOR SELECT USING(salon_store_access(store_id) OR current_setting('app.platform_admin',true)='true');
ALTER TABLE payment_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_observations FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_observation_read ON payment_observations FOR SELECT USING(EXISTS(SELECT 1 FROM payment_attempts a WHERE a.id=attempt_id));
ALTER TABLE simulated_provider_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE simulated_provider_transactions FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT ON payment_capabilities,payment_attempts TO salon_runtime;
GRANT SELECT ON payment_receipts,payment_observations TO salon_runtime;
GRANT UPDATE(payment_attempt_id) ON orders TO salon_runtime;

-- Every mutation, including settlement by a callback without a user session, requires
-- a server-only per-attempt secret. SELECT access to its hash does not grant it.
CREATE FUNCTION salon_sim_provider(aid uuid,secret text,op text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;p simulated_provider_transactions;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payment observer denied' USING ERRCODE='42501'; END IF;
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
REVOKE ALL ON FUNCTION salon_sim_provider(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_sim_provider(uuid,text,text) TO salon_runtime;

CREATE FUNCTION salon_observe_payment(aid uuid,secret text,event jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;o orders;c payment_capabilities;r payment_receipts;prior jsonb;rejected text;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payment observer denied' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a.store_id::text,2));
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 SELECT payload INTO prior FROM payment_observations WHERE attempt_id=aid AND event_id=event->>'eventId';
 IF prior IS NOT NULL AND prior IS DISTINCT FROM event THEN RAISE EXCEPTION 'conflicting payment event' USING ERRCODE='23514'; END IF;
 IF event->>'attemptId' IS DISTINCT FROM aid::text OR event->>'channel' IS DISTINCT FROM a.channel
 OR event->>'merchantReference' IS DISTINCT FROM a.merchant_reference OR event->>'amountFen' IS DISTINCT FROM a.amount_fen::text OR event->>'currency' IS DISTINCT FROM 'CNY'
 OR (event->>'state') IS NULL OR event->>'state' NOT IN ('pending','unknown','failed','closed','succeeded')
 OR (event->>'state'='succeeded' AND COALESCE(event->>'providerTransactionId','')='') THEN rejected:='渠道通知与原支付绑定不一致'; END IF;
 IF rejected IS NULL AND event->>'state'='succeeded' AND EXISTS(SELECT 1 FROM payment_receipts WHERE mode='simulation' AND channel=a.channel AND merchant_reference=a.merchant_reference AND provider_transaction_id=event->>'providerTransactionId' AND id<>aid) THEN rejected:='渠道流水已绑定其他支付'; END IF;
 INSERT INTO payment_observations(attempt_id,event_id,payload,rejection) VALUES(aid,event->>'eventId',event,rejected) ON CONFLICT DO NOTHING;
 IF rejected IS NOT NULL THEN
  UPDATE payment_attempts SET state=CASE WHEN state='succeeded' THEN state ELSE 'review' END,review_reason=rejected WHERE id=aid;
  IF prior IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.observation_rejected',aid); END IF;
  RETURN;
 END IF;
 IF event->>'state'='succeeded' THEN
  INSERT INTO payment_receipts(id,store_id,order_id,channel,merchant_reference,provider_transaction_id,amount_fen,mode,booked_at)
  VALUES(aid,a.store_id,a.order_id,a.channel,a.merchant_reference,event->>'providerTransactionId',a.amount_fen,'simulation',clock_timestamp()) ON CONFLICT(id) DO NOTHING;
  SELECT * INTO r FROM payment_receipts WHERE id=aid;
  IF r.provider_transaction_id IS DISTINCT FROM event->>'providerTransactionId' THEN
   UPDATE payment_attempts SET review_reason='同一支付出现不同渠道流水' WHERE id=aid; RETURN;
  END IF;
  SELECT * INTO o FROM orders WHERE store_id=a.store_id AND id=a.order_id;
  SELECT * INTO c FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose='service' ORDER BY version DESC LIMIT 1;
  IF o.payment_receipt_id=aid THEN UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSIF o.status='draft' AND o.payment_attempt_id=aid AND o.pricing_version=a.pricing_version AND o.total_fen=a.amount_fen
   AND c.status='simulation' AND c.merchant_reference=a.merchant_reference AND salon_stored_plan_state(o.store_id,o.stored_value_plan_id) IS DISTINCT FROM 'pending' THEN
   UPDATE orders SET status='completed',payment_receipt_id=aid,completed_at=r.booked_at,service_occurred_at=a.service_occurred_at WHERE store_id=a.store_id AND id=a.order_id;
   UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSE UPDATE payment_attempts SET state='review',review_reason='已收到模拟款：订单或渠道能力已变化，请核实原单' WHERE id=aid;
  END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM payment_receipts WHERE id=aid) AND a.state NOT IN ('failed','closed','succeeded') THEN
  UPDATE payment_attempts SET state=event->>'state',review_reason=NULL WHERE id=aid;
 END IF;
 IF prior IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.observed',aid); END IF;
END $$;
REVOKE ALL ON FUNCTION salon_observe_payment(uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_observe_payment(uuid,text,jsonb) TO salon_runtime;

CREATE FUNCTION guard_order_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF (NEW.total_fen IS DISTINCT FROM OLD.total_fen OR NEW.pricing_version IS DISTINCT FROM OLD.pricing_version OR NEW.stored_value_plan_id IS DISTINCT FROM OLD.stored_value_plan_id
 OR (NEW.status='completed' AND NEW.payment_receipt_id IS NULL) OR NEW.payment_attempt_id IS DISTINCT FROM OLD.payment_attempt_id)
 AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.store_id=OLD.store_id AND a.id=OLD.payment_attempt_id AND a.state NOT IN ('failed','closed'))
 THEN RAISE EXCEPTION 'unresolved channel payment blocks changes' USING ERRCODE='23514'; END IF;
 IF NEW.payment_attempt_id IS DISTINCT FROM OLD.payment_attempt_id AND NOT EXISTS(SELECT 1 FROM payment_attempts a JOIN payment_capabilities c ON c.store_id=a.store_id AND c.channel=a.channel AND c.purpose=a.purpose AND c.version=a.capability_version
 WHERE a.id=NEW.payment_attempt_id AND a.store_id=NEW.store_id AND a.order_id=NEW.id AND a.amount_fen=NEW.total_fen AND a.pricing_version=NEW.pricing_version AND c.status='simulation' AND c.merchant_reference=a.merchant_reference
 AND a.capability_version=(SELECT max(version) FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose=a.purpose)
 AND NEW.status='draft' AND salon_stored_plan_state(NEW.store_id,NEW.stored_value_plan_id) IS DISTINCT FROM 'pending')
 THEN RAISE EXCEPTION 'invalid channel payment intent' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER order_payment_guard BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_order_payment();

CREATE OR REPLACE FUNCTION check_cash_order_consistency() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target_store uuid; target_order uuid;
BEGIN
  target_store:=NEW.store_id;
  IF TG_TABLE_NAME='orders' THEN target_order:=NEW.id; ELSE target_order:=NEW.order_id; END IF;
  IF EXISTS(SELECT 1 FROM orders o JOIN payment_receipts r ON r.store_id=o.store_id AND r.id=o.payment_receipt_id AND r.order_id=o.id
    JOIN payment_attempts a ON a.id=r.id WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed'
    AND o.total_fen=r.amount_fen AND o.pricing_version=a.pricing_version AND o.payment_attempt_id=a.id
    AND o.completed_at=r.booked_at AND o.service_occurred_at=a.service_occurred_at
    AND num_nonnulls(o.cash_receipt_id,o.waiver_receipt_id,o.stored_value_receipt_id)=0) THEN RETURN NULL; END IF;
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
