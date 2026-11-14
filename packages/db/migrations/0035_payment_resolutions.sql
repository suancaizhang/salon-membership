-- T20: channel facts, operator decisions and refund follow-up are distinct records.
CREATE TABLE payment_resolution_commands (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,attempt_id uuid,order_id uuid,request_hash text NOT NULL,
 action text NOT NULL CHECK(action IN ('abandon','switch')),method text CHECK(method IN ('wechat','alipay','cash','external')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 8 AND 500),created_by uuid NOT NULL REFERENCES users(id),
 state text NOT NULL DEFAULT 'checking' CHECK(state IN ('checking','blocked','applied')),message text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),CHECK((action='switch')=(method IS NOT NULL)),CHECK(num_nonnulls(attempt_id,order_id)=1),FOREIGN KEY(store_id,attempt_id) REFERENCES payment_attempts(store_id,id),FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id)
);
CREATE TABLE payment_resolution_links (
 attempt_id uuid PRIMARY KEY,store_id uuid NOT NULL,command_id uuid NOT NULL UNIQUE,
 replacement_attempt_id uuid REFERENCES payment_attempts(id),replacement_mixed_id uuid REFERENCES mixed_settlements(id),
 replacement_purchase_id uuid UNIQUE,root_purchase_id uuid,
 FOREIGN KEY(store_id,attempt_id) REFERENCES payment_attempts(store_id,id),FOREIGN KEY(store_id,command_id) REFERENCES payment_resolution_commands(store_id,id),
 FOREIGN KEY(store_id,replacement_purchase_id) REFERENCES purchase_orders(store_id,id),FOREIGN KEY(store_id,root_purchase_id) REFERENCES purchase_orders(store_id,id),
 CHECK(num_nonnulls(replacement_attempt_id,replacement_mixed_id,replacement_purchase_id)<=1),
 CHECK((replacement_purchase_id IS NULL)=(root_purchase_id IS NULL))
);
CREATE TABLE payment_fund_records (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid NOT NULL,attempt_id uuid NOT NULL,
 root_id uuid NOT NULL,mode text NOT NULL CHECK(mode IN ('simulation','wechat','alipay')),channel text NOT NULL,
 account_key text NOT NULL,provider_transaction_id text NOT NULL,amount_fen bigint NOT NULL CHECK(amount_fen>0),
 paid_at timestamptz NOT NULL,booked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(account_key,provider_transaction_id),UNIQUE(store_id,id),FOREIGN KEY(store_id,attempt_id) REFERENCES payment_attempts(store_id,id)
);
CREATE INDEX fund_root ON payment_fund_records(store_id,root_id);
CREATE TABLE payment_fund_case_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid NOT NULL,fund_id uuid NOT NULL,version int NOT NULL CHECK(version>0),
 request_id uuid NOT NULL,request_hash text NOT NULL,status text NOT NULL CHECK(status IN ('reviewing','refund_pending','manual_attention')),
 evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 500),recorded_by uuid NOT NULL REFERENCES users(id),recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,request_id),UNIQUE(fund_id,version),FOREIGN KEY(store_id,fund_id) REFERENCES payment_fund_records(store_id,id)
);
ALTER TABLE payment_resolution_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_resolution_commands FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_resolution_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_resolution_links FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_fund_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_fund_records FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_fund_case_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_fund_case_events FORCE ROW LEVEL SECURITY;
CREATE POLICY resolution_read ON payment_resolution_commands FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY resolution_link_read ON payment_resolution_links FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY fund_read ON payment_fund_records FOR SELECT USING(salon_store_access(store_id) OR current_setting('app.platform_admin',true)='true');
CREATE POLICY fund_case_read ON payment_fund_case_events FOR SELECT USING(salon_store_access(store_id));
GRANT SELECT ON payment_resolution_commands,payment_resolution_links,payment_fund_records,payment_fund_case_events TO salon_runtime;

CREATE FUNCTION salon_purchase_resolution_root(s uuid,pid uuid) RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE((SELECT root_purchase_id FROM payment_resolution_links WHERE store_id=s AND replacement_purchase_id=pid),pid)
$$;
CREATE FUNCTION salon_payment_resolution_root(aid uuid) RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE(order_id,salon_purchase_resolution_root(store_id,purchase_id)) FROM payment_attempts WHERE id=aid
$$;
CREATE FUNCTION salon_fund_account(aid uuid) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT channel||':'||mode||':'||CASE WHEN mode='wechat' THEN wechat_binding->>'subMerchantId' WHEN mode='alipay' THEN alipay_binding->>'sellerId' ELSE store_id::text||':'||merchant_reference END FROM payment_attempts WHERE id=aid
$$;
CREATE FUNCTION salon_fund_applied(fid uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM payment_fund_records f JOIN payment_receipts r ON r.id=f.attempt_id AND r.provider_transaction_id=f.provider_transaction_id AND r.amount_fen=f.amount_fen WHERE f.id=fid AND
 (EXISTS(SELECT 1 FROM orders WHERE payment_receipt_id=r.id) OR EXISTS(SELECT 1 FROM mixed_receipts WHERE provider_receipt_id=r.id) OR EXISTS(SELECT 1 FROM prepay_closures WHERE payment_receipt_id=r.id AND kind='issued')))
$$;
REVOKE ALL ON FUNCTION salon_purchase_resolution_root(uuid,uuid),salon_payment_resolution_root(uuid),salon_fund_account(uuid),salon_fund_applied(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_purchase_resolution_root(uuid,uuid),salon_payment_resolution_root(uuid),salon_fund_account(uuid),salon_fund_applied(uuid) TO salon_runtime;
CREATE FUNCTION salon_root_unapplied(s uuid,rid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM payment_fund_records WHERE store_id=s AND root_id=rid AND NOT salon_fund_applied(id))
$$;
REVOKE ALL ON FUNCTION salon_root_unapplied(uuid,uuid) FROM PUBLIC;
INSERT INTO payment_fund_records(id,store_id,attempt_id,root_id,mode,channel,account_key,provider_transaction_id,amount_fen,paid_at,booked_at)
 SELECT r.id,r.store_id,r.id,salon_payment_resolution_root(r.id),r.mode,r.channel,salon_fund_account(r.id),r.provider_transaction_id,r.amount_fen,COALESCE(r.paid_at,r.booked_at),r.booked_at FROM payment_receipts r ON CONFLICT DO NOTHING;

-- A second verified transaction for one intent must survive the legacy one-receipt-per-intent constraint.
ALTER FUNCTION salon_observe_payment(uuid,text,jsonb,boolean) RENAME TO salon_observe_payment_before_resolutions;
REVOKE ALL ON FUNCTION salon_observe_payment_before_resolutions(uuid,text,jsonb,boolean) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_observe_payment(aid uuid,secret text,event jsonb,prepay_authorized boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;ok boolean;paid timestamptz;inserted uuid;
BEGIN
 PERFORM salon_observe_payment_before_resolutions(aid,secret,event,prepay_authorized);
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 ok:=event->>'attemptId'=aid::text AND event->>'state'='succeeded' AND event->>'channel'=a.channel AND event->>'merchantReference'=a.merchant_reference AND event->>'currency'='CNY'
  AND COALESCE(event->>'providerTransactionId','')<>'' AND (event->>'amountFen')::bigint>0;
 IF a.mode='wechat' THEN
  ok:=ok AND event->>'mode'='wechat' AND event->'wechat'->>'spAppId'=a.wechat_binding->>'spAppId' AND event->'wechat'->>'spMerchantId'=a.wechat_binding->>'spMerchantId' AND event->'wechat'->>'subMerchantId'=a.wechat_binding->>'subMerchantId'
   AND event->'wechat'->>'outTradeNo'=replace(aid::text,'-','') AND event->'wechat'->>'tradeType'='JSAPI' AND a.payer_openid IS NOT NULL AND event->'wechat'->>'payerHash'=encode(sha256(convert_to(a.payer_openid,'UTF8')),'hex');
 ELSIF a.mode='alipay' THEN
  ok:=ok AND event->>'mode'='alipay' AND event->'alipay'->>'appId'=a.alipay_binding->>'appId' AND event->'alipay'->>'sellerId'=a.alipay_binding->>'sellerId' AND event->'alipay'->>'authorizationHash'=a.alipay_binding->>'authorizationHash' AND event->'alipay'->>'outTradeNo'=replace(aid::text,'-','');
 ELSE ok:=ok AND (event->>'mode' IS NULL OR event->>'mode'='simulation') AND event->>'amountFen'=a.amount_fen::text;
 END IF;
 paid:=CASE WHEN a.mode='simulation' THEN clock_timestamp() ELSE (event->>'paidAt')::timestamptz END;
 IF ok IS TRUE AND paid IS NOT NULL AND paid<=clock_timestamp()+interval '5 minutes' THEN
  INSERT INTO payment_fund_records(store_id,attempt_id,root_id,mode,channel,account_key,provider_transaction_id,amount_fen,paid_at,booked_at)
   VALUES(a.store_id,aid,salon_payment_resolution_root(aid),a.mode,a.channel,salon_fund_account(aid),event->>'providerTransactionId',(event->>'amountFen')::bigint,paid,COALESCE((SELECT booked_at FROM payment_receipts WHERE id=aid AND provider_transaction_id=event->>'providerTransactionId' AND amount_fen=(event->>'amountFen')::bigint),clock_timestamp()))
   ON CONFLICT DO NOTHING RETURNING id INTO inserted;
  IF inserted IS NOT NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.funds_recorded',inserted);END IF;
 END IF;
END $$;
REVOKE ALL ON FUNCTION salon_observe_payment(uuid,text,jsonb,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_observe_payment(uuid,text,jsonb,boolean) TO salon_runtime;
-- The existing three-argument entry point delegates here and still requires the observer secret.

ALTER TABLE orders ADD COLUMN abandoned_command_id uuid REFERENCES payment_resolution_commands(id);
DO $$ DECLARE n text;BEGIN
 SELECT conname INTO n FROM pg_constraint WHERE conrelid='orders'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%status%ARRAY%';
 IF n IS NULL THEN SELECT conname INTO n FROM pg_constraint WHERE conrelid='orders'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%status%completed%' AND conname<>'orders_completion_fields';END IF;
 IF n IS NOT NULL THEN EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I',n);END IF;
END $$;
ALTER TABLE orders ADD CHECK(status IN ('draft','completed','cancelled'));
ALTER TABLE orders DROP CONSTRAINT orders_completion_fields;
ALTER TABLE orders ADD CONSTRAINT orders_completion_fields CHECK(
 (status IN ('draft','cancelled') AND completed_at IS NULL AND service_occurred_at IS NULL AND num_nonnulls(cash_receipt_id,waiver_receipt_id,stored_value_receipt_id,payment_receipt_id,mixed_receipt_id)=0 AND ((status='cancelled')=(abandoned_command_id IS NOT NULL)))
 OR(status='completed' AND abandoned_command_id IS NULL AND completed_at IS NOT NULL AND service_occurred_at IS NOT NULL AND num_nonnulls(cash_receipt_id,waiver_receipt_id,stored_value_receipt_id,payment_receipt_id,mixed_receipt_id)=1
 AND ((waiver_receipt_id IS NOT NULL AND total_fen=0) OR(waiver_receipt_id IS NULL AND total_fen>0)) AND(stored_value_receipt_id IS NULL OR(member_id IS NOT NULL AND customer_type='member')) AND(mixed_receipt_id IS NULL OR(member_id IS NOT NULL AND customer_type='member'))));

CREATE FUNCTION salon_resolution_command(s uuid,aid uuid,phase text,b jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE cmd payment_resolution_commands;a payment_attempts;o orders;m mixed_settlements;p purchase_orders;nexta payment_attempts;nextm mixed_settlements;nextp purchase_orders;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;rootid uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'RESOLUTION_NOT_FOUND';END IF;
 SELECT * INTO a FROM payment_attempts WHERE store_id=s AND id=aid;IF NOT FOUND THEN RAISE EXCEPTION 'RESOLUTION_NOT_FOUND';END IF;
 SELECT * INTO cmd FROM payment_resolution_commands WHERE id=(b->>'requestId')::uuid;
 IF FOUND AND (cmd.store_id<>s OR cmd.attempt_id IS DISTINCT FROM aid OR cmd.request_hash IS DISTINCT FROM b->>'requestHash' OR cmd.created_by<>uid) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;
 IF phase='begin' THEN
  IF cmd.id IS NOT NULL THEN RETURN;END IF;
  IF b->>'action' NOT IN ('switch','abandon') OR ((b->>'action'='switch') IS DISTINCT FROM (b->>'method' IS NOT NULL)) OR b->>'verifiedNoManualFunds' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
  INSERT INTO payment_resolution_commands(id,store_id,attempt_id,request_hash,action,method,reason,created_by) VALUES((b->>'requestId')::uuid,s,aid,b->>'requestHash',b->>'action',b->>'method',b->>'reason',uid);RETURN;
 END IF;
 IF cmd.id IS NULL THEN RAISE EXCEPTION 'RESOLUTION_NOT_FOUND';END IF;
 IF cmd.state='applied' AND phase<>'finish' THEN RETURN;END IF;
 IF phase='blocked' THEN UPDATE payment_resolution_commands SET state='blocked',message=b->>'message',updated_at=clock_timestamp() WHERE id=cmd.id;RETURN;END IF;
 rootid:=salon_payment_resolution_root(aid);
 IF phase='authorize' THEN
  IF a.state NOT IN ('closed','failed') OR EXISTS(SELECT 1 FROM payment_fund_records WHERE store_id=s AND root_id=rootid) OR EXISTS(SELECT 1 FROM payment_receipts WHERE id=aid)
   OR EXISTS(SELECT 1 FROM payment_resolution_links WHERE attempt_id=aid) THEN RAISE EXCEPTION 'RESOLUTION_UNPAID_REQUIRED';END IF;
  IF a.order_id IS NOT NULL THEN
   SELECT * INTO o FROM orders WHERE store_id=s AND id=a.order_id;
   IF o.status<>'draft' OR o.pricing_version<>a.pricing_version THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
   IF a.mixed_id IS NOT NULL THEN
    SELECT * INTO m FROM mixed_settlements WHERE id=a.mixed_id;
    IF m.id IS DISTINCT FROM o.mixed_plan_id OR m.state IN ('completed','cancelled') THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
   ELSIF o.payment_attempt_id IS DISTINCT FROM aid OR o.total_fen<>a.amount_fen OR EXISTS(SELECT 1 FROM mixed_settlements WHERE id=o.mixed_plan_id AND state NOT IN ('completed','cancelled')) THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
  ELSE
   IF NOT EXISTS(SELECT 1 FROM prepay_reservations WHERE store_id=s AND id=a.reservation_id AND payment_attempt_id=aid) OR EXISTS(SELECT 1 FROM prepay_closures WHERE reservation_id=a.reservation_id) THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
  END IF;
  UPDATE payment_resolution_commands SET state='applied',message=NULL,updated_at=clock_timestamp() WHERE id=cmd.id;RETURN;
 END IF;
 IF phase<>'finish' OR cmd.state<>'applied' THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
 IF cmd.action='abandon' THEN
  IF a.order_id IS NOT NULL THEN
   IF a.mixed_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM mixed_settlements WHERE id=a.mixed_id AND state='cancelled') THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
   UPDATE orders SET status='cancelled',abandoned_command_id=cmd.id WHERE store_id=s AND id=a.order_id AND status='draft';
  ELSIF NOT EXISTS(SELECT 1 FROM prepay_closures WHERE reservation_id=a.reservation_id AND kind='cancelled') THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
 ELSE
  IF a.mixed_id IS NOT NULL THEN
   SELECT * INTO nextm FROM mixed_settlements WHERE store_id=s AND id=(b->>'mixedId')::uuid;
   IF nextm.id IS NULL OR nextm.id=a.mixed_id OR nextm.request_id<>cmd.id OR nextm.order_id<>a.order_id OR nextm.method<>cmd.method OR nextm.state<>'awaiting_confirmation' OR nextm.confirmed_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM mixed_settlements WHERE id=a.mixed_id AND state='cancelled') THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
  ELSIF a.purchase_id IS NOT NULL THEN
   SELECT * INTO nextp FROM purchase_orders WHERE store_id=s AND id=(b->>'purchaseId')::uuid;SELECT * INTO p FROM purchase_orders WHERE store_id=s AND id=a.purchase_id;
   IF nextp.id IS NULL OR nextp.id=p.id OR nextp.request_id<>cmd.id OR nextp.member_id<>p.member_id OR nextp.snapshot<>p.snapshot OR EXISTS(SELECT 1 FROM purchase_confirmations WHERE purchase_id=nextp.id) OR NOT EXISTS(SELECT 1 FROM prepay_closures WHERE reservation_id=a.reservation_id AND kind='cancelled') THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
  ELSE
   SELECT * INTO nexta FROM payment_attempts WHERE store_id=s AND id=(b->>'attemptId')::uuid;
   IF nexta.id IS NULL OR nexta.id=aid OR nexta.request_id<>cmd.id OR nexta.order_id<>a.order_id OR nexta.channel<>cmd.method OR nexta.amount_fen<>a.amount_fen OR nexta.pricing_version<>a.pricing_version OR (nexta.mode='simulation') IS DISTINCT FROM (a.mode='simulation') THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
  END IF;
 END IF;
 INSERT INTO payment_resolution_links(attempt_id,store_id,command_id,replacement_attempt_id,replacement_mixed_id,replacement_purchase_id,root_purchase_id) VALUES(aid,s,cmd.id,nexta.id,nextm.id,nextp.id,CASE WHEN nextp.id IS NOT NULL THEN rootid END);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'payment.'||cmd.action,cmd.id);
END $$;
REVOKE ALL ON FUNCTION salon_resolution_command(uuid,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_resolution_command(uuid,uuid,text,jsonb) TO salon_runtime;

CREATE FUNCTION check_resolution_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c payment_resolution_commands;l payment_resolution_links;a payment_attempts;cid uuid;
BEGIN
 IF TG_TABLE_NAME='payment_resolution_commands' THEN cid:=NEW.id;ELSE cid:=NEW.command_id;END IF;
 SELECT * INTO c FROM payment_resolution_commands WHERE id=cid;
 IF c.order_id IS NOT NULL THEN
  IF c.state='applied' AND NOT EXISTS(SELECT 1 FROM orders WHERE store_id=c.store_id AND id=c.order_id AND status='cancelled' AND abandoned_command_id=c.id) THEN RAISE EXCEPTION 'draft abandonment must commit with its order' USING ERRCODE='23514';END IF;
  RETURN NULL;
 END IF;
 SELECT * INTO l FROM payment_resolution_links WHERE command_id=c.id;SELECT * INTO a FROM payment_attempts WHERE id=c.attempt_id;
 IF c.state='applied' AND (l.command_id IS NULL OR l.attempt_id<>c.attempt_id OR(c.action='switch' AND num_nonnulls(l.replacement_attempt_id,l.replacement_mixed_id,l.replacement_purchase_id)<>1)
 OR(c.action='abandon' AND (num_nonnulls(l.replacement_attempt_id,l.replacement_mixed_id,l.replacement_purchase_id)<>0 OR(a.order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM orders WHERE id=a.order_id AND status='cancelled' AND abandoned_command_id=c.id))))) THEN RAISE EXCEPTION 'resolution and replacement must commit together' USING ERRCODE='23514';END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER resolution_bundle AFTER INSERT OR UPDATE ON payment_resolution_commands DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_resolution_bundle();
CREATE CONSTRAINT TRIGGER resolution_link_bundle AFTER INSERT ON payment_resolution_links DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_resolution_bundle();
CREATE FUNCTION guard_abandoned_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.status='cancelled' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'abandoned order is immutable';END IF;
 IF NEW.status='cancelled' AND (NOT EXISTS(SELECT 1 FROM payment_resolution_commands c LEFT JOIN payment_attempts a ON a.id=c.attempt_id WHERE c.id=NEW.abandoned_command_id AND c.store_id=NEW.store_id AND c.state='applied' AND c.action='abandon' AND (a.order_id=NEW.id OR c.order_id=NEW.id))
 OR EXISTS(SELECT 1 FROM payment_fund_records WHERE store_id=NEW.store_id AND root_id=NEW.id)) THEN RAISE EXCEPTION 'RESOLUTION_UNPAID_REQUIRED';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER abandoned_order_guard BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_abandoned_order();

CREATE FUNCTION salon_abandon_draft_order(s uuid,oid uuid,b jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old payment_resolution_commands;o orders;m mixed_settlements;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'RESOLUTION_NOT_FOUND';END IF;
 SELECT * INTO old FROM payment_resolution_commands WHERE id=(b->>'requestId')::uuid;
 IF FOUND THEN IF old.store_id<>s OR old.order_id IS DISTINCT FROM oid OR old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.created_by<>uid THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 SELECT * INTO o FROM orders WHERE store_id=s AND id=oid;
 IF NOT FOUND THEN RAISE EXCEPTION 'RESOLUTION_NOT_FOUND';END IF;
 IF o.status<>'draft' OR o.pricing_version IS DISTINCT FROM (b->>'expectedPricingVersion')::int OR b->>'verifiedNoManualFunds' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
 IF EXISTS(SELECT 1 FROM payment_attempts WHERE store_id=s AND order_id=oid AND state NOT IN ('closed','failed')) OR EXISTS(SELECT 1 FROM payment_fund_records WHERE store_id=s AND root_id=oid)
  OR EXISTS(SELECT 1 FROM mixed_manual_payments WHERE store_id=s AND order_id=oid) OR EXISTS(SELECT 1 FROM payment_receipts WHERE store_id=s AND order_id=oid) THEN RAISE EXCEPTION 'RESOLUTION_UNPAID_REQUIRED';END IF;
 SELECT * INTO m FROM mixed_settlements WHERE store_id=s AND id=o.mixed_plan_id;
 IF m.id IS NOT NULL AND m.state NOT IN ('completed','cancelled') THEN PERFORM salon_mixed_command(s,m.id,'cancel',jsonb_build_object('requestId',b->>'requestId','requestHash',b->>'requestHash','noSupplementReceived',true,'reason',b->>'reason'));END IF;
 INSERT INTO payment_resolution_commands(id,store_id,order_id,request_hash,action,reason,created_by,state) VALUES((b->>'requestId')::uuid,s,oid,b->>'requestHash','abandon',b->>'reason',uid,'applied');
 UPDATE orders SET status='cancelled',abandoned_command_id=(b->>'requestId')::uuid WHERE store_id=s AND id=oid;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'order.draft_abandoned',oid);
END $$;
REVOKE ALL ON FUNCTION salon_abandon_draft_order(uuid,uuid,jsonb) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_abandon_draft_order(uuid,uuid,jsonb) TO salon_runtime;

CREATE FUNCTION salon_record_fund_case(s uuid,fid uuid,b jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old payment_fund_case_events;v int;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'FUND_CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 SELECT * INTO old FROM payment_fund_case_events WHERE store_id=s AND request_id=(b->>'requestId')::uuid;
 IF FOUND THEN IF old.fund_id<>fid OR old.request_hash IS DISTINCT FROM b->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 IF NOT EXISTS(SELECT 1 FROM payment_fund_records WHERE store_id=s AND id=fid) THEN RAISE EXCEPTION 'RESOLUTION_NOT_FOUND';END IF;
 SELECT COALESCE(max(version),0) INTO v FROM payment_fund_case_events WHERE fund_id=fid;
 IF v IS DISTINCT FROM (b->>'expectedVersion')::int OR (salon_fund_applied(fid) AND b->>'status'<>'manual_attention') THEN RAISE EXCEPTION 'FUND_CASE_CHANGED';END IF;
 INSERT INTO payment_fund_case_events(store_id,fund_id,version,request_id,request_hash,status,evidence,recorded_by) VALUES(s,fid,v+1,(b->>'requestId')::uuid,b->>'requestHash',b->>'status',b->>'evidence',uid);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'payment.fund_case_recorded',fid);
END $$;
REVOKE ALL ON FUNCTION salon_record_fund_case(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_record_fund_case(uuid,uuid,jsonb) TO salon_runtime;

-- New intents cannot collect again when a trusted, unassigned payment has arrived.
ALTER FUNCTION salon_create_payment_intent(jsonb,text) RENAME TO salon_create_payment_intent_before_resolutions;
REVOKE ALL ON FUNCTION salon_create_payment_intent_before_resolutions(jsonb,text) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_create_payment_intent(b jsonb,secret text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF salon_root_unapplied((b->>'storeId')::uuid,(b->>'orderId')::uuid) THEN RAISE EXCEPTION 'UNAPPLIED_FUNDS';END IF;
 IF EXISTS(SELECT 1 FROM payment_attempts a WHERE a.store_id=(b->>'storeId')::uuid AND a.order_id=(b->>'orderId')::uuid AND (a.mode='simulation') IS DISTINCT FROM
  ((SELECT status FROM payment_capabilities WHERE store_id=a.store_id AND channel=b->>'channel' AND purpose='service' AND version=(b->>'capabilityVersion')::int)='simulation')) THEN RAISE EXCEPTION 'PAYMENT_MODE_MISMATCH';END IF;
 PERFORM salon_create_payment_intent_before_resolutions(b,secret);
END $$;
REVOKE ALL ON FUNCTION salon_create_payment_intent(jsonb,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_create_payment_intent(jsonb,text) TO salon_runtime;
ALTER FUNCTION salon_create_purchase_payment_intent(jsonb,text) RENAME TO salon_create_purchase_intent_before_resolutions;
REVOKE ALL ON FUNCTION salon_create_purchase_intent_before_resolutions(jsonb,text) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_create_purchase_payment_intent(b jsonb,secret text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF salon_root_unapplied((b->>'storeId')::uuid,salon_purchase_resolution_root((b->>'storeId')::uuid,(b->>'purchaseId')::uuid)) THEN RAISE EXCEPTION 'UNAPPLIED_FUNDS';END IF;PERFORM salon_create_purchase_intent_before_resolutions(b,secret);END $$;
REVOKE ALL ON FUNCTION salon_create_purchase_payment_intent(jsonb,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_create_purchase_payment_intent(jsonb,text) TO salon_runtime;
ALTER FUNCTION salon_create_mixed_payment(uuid,uuid,jsonb,text) RENAME TO salon_create_mixed_payment_before_resolutions;
REVOKE ALL ON FUNCTION salon_create_mixed_payment_before_resolutions(uuid,uuid,jsonb,text) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_create_mixed_payment(s uuid,mid uuid,b jsonb,secret text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF salon_root_unapplied(s,(SELECT order_id FROM mixed_settlements WHERE store_id=s AND id=mid)) THEN RAISE EXCEPTION 'UNAPPLIED_FUNDS';END IF;PERFORM salon_create_mixed_payment_before_resolutions(s,mid,b,secret);END $$;
REVOKE ALL ON FUNCTION salon_create_mixed_payment(uuid,uuid,jsonb,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_create_mixed_payment(uuid,uuid,jsonb,text) TO salon_runtime;
ALTER FUNCTION salon_mixed_command(uuid,uuid,text,jsonb) RENAME TO salon_mixed_command_before_resolutions;
REVOKE ALL ON FUNCTION salon_mixed_command_before_resolutions(uuid,uuid,text,jsonb) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_mixed_command(s uuid,mid uuid,op text,b jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF op='create' AND salon_root_unapplied(s,(b->'snapshot'->'order'->>'id')::uuid) THEN RAISE EXCEPTION 'UNAPPLIED_FUNDS';END IF;
 IF op='create' AND EXISTS(SELECT 1 FROM payment_attempts WHERE store_id=s AND order_id=(b->'snapshot'->'order'->>'id')::uuid AND mode='simulation') THEN RAISE EXCEPTION 'PAYMENT_MODE_MISMATCH';END IF;
 PERFORM salon_mixed_command_before_resolutions(s,mid,op,b);
END $$;
REVOKE ALL ON FUNCTION salon_mixed_command(uuid,uuid,text,jsonb) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_mixed_command(uuid,uuid,text,jsonb) TO salon_runtime;

CREATE FUNCTION salon_resolution_context(aid uuid,v jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;d payment_resolution_commands;unapplied bigint;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;SELECT c.* INTO d FROM payment_resolution_links l JOIN payment_resolution_commands c ON c.id=l.command_id WHERE l.attempt_id=aid;
 SELECT COALESCE(sum(amount_fen),0) INTO unapplied FROM payment_fund_records WHERE attempt_id=aid AND NOT salon_fund_applied(id);
 RETURN v||jsonb_build_object('canPrepare',COALESCE((v->>'canPrepare')::boolean,true) AND d.id IS NULL AND NOT salon_root_unapplied(a.store_id,salon_payment_resolution_root(aid)),
 'handling',CASE WHEN d.id IS NOT NULL OR unapplied>0 OR salon_root_unapplied(a.store_id,salon_payment_resolution_root(aid)) THEN jsonb_build_object('retired',d.id IS NOT NULL,'action',d.action,'method',d.method,'unappliedFen',unapplied::text,'rootBlocked',salon_root_unapplied(a.store_id,salon_payment_resolution_root(aid))) ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION salon_resolution_context(uuid,jsonb) FROM PUBLIC;
ALTER FUNCTION salon_wechat_context(uuid,text) RENAME TO salon_wechat_context_before_resolutions;
REVOKE ALL ON FUNCTION salon_wechat_context_before_resolutions(uuid,text) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_wechat_context(aid uuid,secret text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_resolution_context(aid,salon_wechat_context_before_resolutions(aid,secret)) $$;
REVOKE ALL ON FUNCTION salon_wechat_context(uuid,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_wechat_context(uuid,text) TO salon_runtime;
ALTER FUNCTION salon_alipay_context(uuid,text) RENAME TO salon_alipay_context_before_resolutions;
REVOKE ALL ON FUNCTION salon_alipay_context_before_resolutions(uuid,text) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_alipay_context(aid uuid,secret text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_resolution_context(aid,salon_alipay_context_before_resolutions(aid,secret)) $$;
REVOKE ALL ON FUNCTION salon_alipay_context(uuid,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_alipay_context(uuid,text) TO salon_runtime;
ALTER FUNCTION salon_bind_wechat_payer(uuid,text) RENAME TO salon_bind_payer_before_resolutions;
REVOKE ALL ON FUNCTION salon_bind_payer_before_resolutions(uuid,text) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_bind_wechat_payer(aid uuid,secret text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payer access denied' USING ERRCODE='42501';END IF;
 IF EXISTS(SELECT 1 FROM payment_resolution_links WHERE attempt_id=aid) OR(a.state<>'succeeded' AND salon_root_unapplied(a.store_id,salon_payment_resolution_root(aid))) THEN RETURN 'changed';END IF;
 RETURN salon_bind_payer_before_resolutions(aid,secret);
END $$;
REVOKE ALL ON FUNCTION salon_bind_wechat_payer(uuid,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_bind_wechat_payer(uuid,text) TO salon_runtime;

ALTER FUNCTION salon_stored_plan_state(uuid,uuid) RENAME TO salon_stored_state_before_resolutions;
REVOKE ALL ON FUNCTION salon_stored_state_before_resolutions(uuid,uuid) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_stored_plan_state(s uuid,pid uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v text;BEGIN
 v:=salon_stored_state_before_resolutions(s,pid);
 IF v IS NOT NULL AND EXISTS(SELECT 1 FROM stored_value_plans p JOIN orders o ON o.store_id=p.store_id AND o.id=p.order_id WHERE p.store_id=s AND p.id=pid AND o.status='cancelled') THEN RETURN 'stale';END IF;
 RETURN v;
END $$;
REVOKE ALL ON FUNCTION salon_stored_plan_state(uuid,uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_stored_plan_state(uuid,uuid) TO salon_runtime;
-- All payer writes must pass the new retired-intent/unapplied-funds check.
REVOKE ALL ON FUNCTION salon_bind_service_wechat_payer(uuid,text),salon_bind_wechat_payer_before_mixed(uuid,text) FROM PUBLIC,salon_runtime;
