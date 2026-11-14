-- T19: original-coordinate holds stay separate from both money receipts and the final debit.
CREATE TABLE mixed_settlements (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,order_id uuid NOT NULL,member_id uuid NOT NULL,binding_id uuid NOT NULL,subject_version int NOT NULL,pricing_version int NOT NULL,
 method text NOT NULL CHECK(method IN ('wechat','alipay','cash','external')),total_fen bigint NOT NULL,stored_fen bigint NOT NULL CHECK(stored_fen>0),supplement_fen bigint NOT NULL CHECK(supplement_fen>0),
 principal_fen bigint NOT NULL CHECK(principal_fen>=0),bonus_fen bigint NOT NULL CHECK(bonus_fen>=0),snapshot jsonb NOT NULL,snapshot_hash text NOT NULL,token_hash text NOT NULL,
 state text NOT NULL DEFAULT 'awaiting_confirmation' CHECK(state IN ('awaiting_confirmation','awaiting_payment','review','completed','cancelled')),review_reason text,
 payment_attempt_id uuid,request_id uuid NOT NULL,request_hash text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,
 confirmed_by uuid REFERENCES users(id),confirmed_at timestamptz,confirm_request_id uuid,confirm_request_hash text,
 cancel_request_id uuid,cancel_request_hash text,cancelled_by uuid REFERENCES users(id),cancel_reason text,
 UNIQUE(store_id,id),UNIQUE(store_id,id,order_id),UNIQUE(store_id,id,member_id),UNIQUE(store_id,request_id),UNIQUE(store_id,confirm_request_id),UNIQUE(store_id,cancel_request_id),
 CHECK(total_fen=stored_fen+supplement_fen AND stored_fen=principal_fen+bonus_fen AND expires_at>created_at),
 FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id),FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id),FOREIGN KEY(store_id,binding_id,member_id) REFERENCES member_bindings(store_id,id,member_id)
);
CREATE UNIQUE INDEX one_active_mixed_order ON mixed_settlements(store_id,order_id) WHERE state NOT IN ('completed','cancelled');
CREATE TABLE mixed_holds (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,mixed_id uuid NOT NULL,member_id uuid NOT NULL,lot_id uuid NOT NULL,line_number int NOT NULL,
 start_fen bigint NOT NULL CHECK(start_fen>=0),end_fen bigint NOT NULL CHECK(end_fen>start_fen),principal_fen bigint NOT NULL CHECK(principal_fen>=0),bonus_fen bigint NOT NULL CHECK(bonus_fen>=0),
 released_at timestamptz,consumed_at timestamptz,CHECK(principal_fen+bonus_fen=end_fen-start_fen AND num_nonnulls(released_at,consumed_at)<=1),
 FOREIGN KEY(store_id,mixed_id,member_id) REFERENCES mixed_settlements(store_id,id,member_id),FOREIGN KEY(store_id,lot_id,member_id) REFERENCES benefit_lots(store_id,id,member_id)
);
CREATE INDEX mixed_active_lot ON mixed_holds(store_id,lot_id) WHERE released_at IS NULL AND consumed_at IS NULL;
CREATE TABLE mixed_manual_payments (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,order_id uuid NOT NULL,amount_fen bigint NOT NULL CHECK(amount_fen>0),method text NOT NULL CHECK(method IN ('cash','external')),
 received_at timestamptz NOT NULL,booked_at timestamptz NOT NULL,external_channel text,business_reference text,evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 500),
 request_id uuid NOT NULL,request_hash text NOT NULL,confirmed_by uuid NOT NULL REFERENCES users(id),
 UNIQUE(store_id,request_id),CHECK(received_at<=booked_at),CHECK((method='cash' AND external_channel IS NULL AND business_reference IS NULL) OR(method='external' AND external_channel IN ('wechat','alipay','other') AND length(business_reference) BETWEEN 4 AND 100)),
 FOREIGN KEY(store_id,id,order_id) REFERENCES mixed_settlements(store_id,id,order_id)
);
CREATE TABLE mixed_receipts (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,order_id uuid NOT NULL,member_id uuid NOT NULL,stored_fen bigint NOT NULL,supplement_fen bigint NOT NULL,principal_fen bigint NOT NULL,bonus_fen bigint NOT NULL,
 method text NOT NULL,provider_receipt_id uuid REFERENCES payment_receipts(id),paid_at timestamptz NOT NULL,booked_at timestamptz NOT NULL,
 UNIQUE(store_id,id,order_id),CHECK(stored_fen>0 AND supplement_fen>0 AND stored_fen=principal_fen+bonus_fen),FOREIGN KEY(store_id,id,member_id) REFERENCES mixed_settlements(store_id,id,member_id)
);
ALTER TABLE payment_attempts ADD COLUMN mixed_id uuid;
ALTER TABLE payment_attempts ADD FOREIGN KEY(store_id,mixed_id,order_id) REFERENCES mixed_settlements(store_id,id,order_id);
ALTER TABLE payment_attempts ADD CHECK(mixed_id IS NULL OR(purpose='service' AND mode IN ('wechat','alipay')));
CREATE UNIQUE INDEX one_mixed_payment ON payment_attempts(mixed_id) WHERE mixed_id IS NOT NULL;
ALTER TABLE mixed_settlements ADD FOREIGN KEY(payment_attempt_id) REFERENCES payment_attempts(id);
ALTER TABLE orders ADD COLUMN mixed_plan_id uuid;
ALTER TABLE orders ADD COLUMN mixed_receipt_id uuid;
ALTER TABLE orders ADD FOREIGN KEY(store_id,mixed_plan_id,id) REFERENCES mixed_settlements(store_id,id,order_id);
ALTER TABLE orders ADD FOREIGN KEY(store_id,mixed_receipt_id,id) REFERENCES mixed_receipts(store_id,id,order_id);
ALTER TABLE orders DROP CONSTRAINT orders_completion_fields;
ALTER TABLE orders ADD CONSTRAINT orders_completion_fields CHECK(
 (status='draft' AND completed_at IS NULL AND service_occurred_at IS NULL AND num_nonnulls(cash_receipt_id,waiver_receipt_id,stored_value_receipt_id,payment_receipt_id,mixed_receipt_id)=0)
 OR(status='completed' AND completed_at IS NOT NULL AND service_occurred_at IS NOT NULL AND num_nonnulls(cash_receipt_id,waiver_receipt_id,stored_value_receipt_id,payment_receipt_id,mixed_receipt_id)=1
 AND ((waiver_receipt_id IS NOT NULL AND total_fen=0) OR(waiver_receipt_id IS NULL AND total_fen>0)) AND (stored_value_receipt_id IS NULL OR(member_id IS NOT NULL AND customer_type='member')) AND(mixed_receipt_id IS NULL OR(member_id IS NOT NULL AND customer_type='member'))));
ALTER TABLE benefit_entries ADD COLUMN mixed_id uuid;
ALTER TABLE benefit_entries ADD FOREIGN KEY(store_id,mixed_id,member_id) REFERENCES mixed_settlements(store_id,id,member_id);
ALTER TABLE benefit_entries ADD CHECK((kind='mixed_consumption')=(mixed_id IS NOT NULL));
CREATE UNIQUE INDEX mixed_lot_debit ON benefit_entries(store_id,mixed_id,lot_id) WHERE mixed_id IS NOT NULL;

ALTER TABLE mixed_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE mixed_settlements FORCE ROW LEVEL SECURITY;
ALTER TABLE mixed_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE mixed_holds FORCE ROW LEVEL SECURITY;
ALTER TABLE mixed_manual_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE mixed_manual_payments FORCE ROW LEVEL SECURITY;
ALTER TABLE mixed_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mixed_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY mixed_read ON mixed_settlements FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY mixed_hold_read ON mixed_holds FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY mixed_manual_read ON mixed_manual_payments FOR SELECT USING(EXISTS(SELECT 1 FROM mixed_settlements m WHERE m.store_id=mixed_manual_payments.store_id AND m.id=mixed_manual_payments.id));
CREATE POLICY mixed_receipt_read ON mixed_receipts FOR SELECT USING(salon_benefit_access(store_id,member_id));
GRANT SELECT ON mixed_settlements,mixed_holds,mixed_manual_payments,mixed_receipts TO salon_runtime;

ALTER FUNCTION salon_stored_unspent(uuid,uuid) RENAME TO salon_stored_unspent_before_mixed;
CREATE FUNCTION salon_stored_unspent(s uuid,lid uuid) RETURNS int8multirange LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT salon_stored_unspent_before_mixed(s,lid)-COALESCE((SELECT range_agg(int8range(start_fen,end_fen,'[)')) FROM mixed_holds WHERE store_id=s AND lot_id=lid AND consumed_at IS NOT NULL),'{}'::int8multirange)
$$;
REVOKE ALL ON FUNCTION salon_stored_unspent(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_stored_unspent(uuid,uuid) TO salon_runtime;
CREATE OR REPLACE FUNCTION salon_stored_available(s uuid,lid uuid) RETURNS int8multirange LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN l.return_lock_id IS NOT NULL OR l.return_closed_id IS NOT NULL THEN '{}'::int8multirange ELSE salon_stored_unspent(s,lid)-COALESCE((SELECT range_agg(int8range(start_fen,end_fen,'[)')) FROM mixed_holds WHERE store_id=s AND lot_id=lid AND consumed_at IS NULL AND released_at IS NULL),'{}'::int8multirange) END FROM benefit_lots l WHERE l.store_id=s AND l.id=lid
$$;
CREATE FUNCTION salon_mixed_customer(mid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT current_setting('app.client',true)='customer' AND EXISTS(SELECT 1 FROM mixed_settlements m JOIN member_bindings b ON b.id=m.binding_id AND b.store_id=m.store_id AND b.member_id=m.member_id JOIN users u ON u.id=b.customer_id WHERE m.id=mid AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid AND b.revoked_at IS NULL AND u.status='active' AND NOT EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=m.store_id AND member_id=m.member_id AND released_at IS NULL))
$$;
REVOKE ALL ON FUNCTION salon_mixed_customer(uuid) FROM PUBLIC;
CREATE FUNCTION salon_mixed_ready(mid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM mixed_settlements m JOIN orders o ON o.store_id=m.store_id AND o.id=m.order_id JOIN benefit_accounts ba ON ba.store_id=m.store_id AND ba.member_id=m.member_id
 WHERE m.id=mid AND m.state IN ('awaiting_confirmation','awaiting_payment','review') AND o.status='draft' AND o.mixed_plan_id=m.id AND o.pricing_version=m.pricing_version AND o.total_fen=m.total_fen
 AND m.binding_id=(SELECT id FROM member_bindings WHERE store_id=m.store_id AND member_id=m.member_id AND revoked_at IS NULL) AND m.subject_version=(SELECT max(version) FROM store_subject_versions WHERE store_id=m.store_id)
 AND NOT EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=m.store_id AND member_id=m.member_id AND released_at IS NULL)
 AND COALESCE((SELECT status FROM store_prepay_states WHERE store_id=m.store_id ORDER BY version DESC LIMIT 1),'normal')<>'closed'
 AND ba.principal_fen>=m.principal_fen AND ba.bonus_fen>=m.bonus_fen AND m.stored_fen=(SELECT COALESCE(sum(end_fen-start_fen),0) FROM mixed_holds WHERE mixed_id=mid AND released_at IS NULL AND consumed_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM mixed_holds h JOIN benefit_lots l ON l.store_id=h.store_id AND l.id=h.lot_id WHERE h.mixed_id=mid AND (h.released_at IS NOT NULL OR h.consumed_at IS NOT NULL OR l.return_lock_id IS NOT NULL OR l.return_closed_id IS NOT NULL OR NOT(salon_stored_unspent(h.store_id,h.lot_id) @> int8range(h.start_fen,h.end_fen,'[)'))))
 AND EXISTS(SELECT 1 FROM store_staff st JOIN users u ON u.id=st.user_id WHERE st.store_id=m.store_id AND st.user_id=m.created_by AND st.status='active' AND u.status='active')
 AND (m.method NOT IN ('wechat','alipay') OR EXISTS(SELECT 1 FROM payment_capabilities pc WHERE pc.store_id=m.store_id AND pc.channel=m.method AND pc.purpose='service' AND pc.version=(SELECT max(version) FROM payment_capabilities WHERE store_id=m.store_id AND channel=m.method AND purpose='service') AND pc.status=m.method))
 AND (m.payment_attempt_id IS NULL OR EXISTS(SELECT 1 FROM payment_attempts a JOIN payment_capabilities c ON c.store_id=a.store_id AND c.channel=a.channel AND c.purpose='service' AND c.version=(SELECT max(version) FROM payment_capabilities WHERE store_id=a.store_id AND channel=a.channel AND purpose='service') WHERE a.id=m.payment_attempt_id AND a.mixed_id=m.id AND a.amount_fen=m.supplement_fen AND c.status=a.mode AND c.merchant_reference=a.merchant_reference AND c.wechat_binding IS NOT DISTINCT FROM a.wechat_binding AND c.alipay_binding IS NOT DISTINCT FROM a.alipay_binding)))
$$;
REVOKE ALL ON FUNCTION salon_mixed_ready(uuid) FROM PUBLIC;

CREATE FUNCTION guard_mixed_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM mixed_settlements WHERE id=OLD.mixed_plan_id AND state NOT IN ('cancelled','completed')) AND (NEW.total_fen IS DISTINCT FROM OLD.total_fen OR NEW.pricing_version IS DISTINCT FROM OLD.pricing_version OR NEW.stored_value_plan_id IS DISTINCT FROM OLD.stored_value_plan_id OR NEW.payment_attempt_id IS DISTINCT FROM OLD.payment_attempt_id OR NEW.mixed_plan_id IS DISTINCT FROM OLD.mixed_plan_id OR NEW.status='completed')
 AND NOT EXISTS(SELECT 1 FROM mixed_receipts r WHERE r.id=NEW.mixed_receipt_id AND r.store_id=NEW.store_id AND r.order_id=NEW.id) THEN RAISE EXCEPTION 'MIXED_ACTIVE';END IF;
 IF NEW.mixed_plan_id IS DISTINCT FROM OLD.mixed_plan_id AND NOT EXISTS(SELECT 1 FROM mixed_settlements m WHERE m.id=NEW.mixed_plan_id AND m.store_id=NEW.store_id AND m.order_id=NEW.id AND m.total_fen=NEW.total_fen AND m.pricing_version=NEW.pricing_version AND NEW.status='draft') THEN RAISE EXCEPTION 'invalid mixed intent';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER mixed_order_guard BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_mixed_order();
CREATE FUNCTION guard_mixed_return() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF NEW.return_lock_id IS NOT NULL AND OLD.return_lock_id IS NULL AND EXISTS(SELECT 1 FROM mixed_holds WHERE store_id=NEW.store_id AND lot_id=NEW.id AND released_at IS NULL AND consumed_at IS NULL) THEN RAISE EXCEPTION 'MIXED_FUNDS_FROZEN';END IF;RETURN NEW;END $$;
CREATE TRIGGER mixed_return_guard BEFORE UPDATE ON benefit_lots FOR EACH ROW EXECUTE FUNCTION guard_mixed_return();

CREATE FUNCTION salon_apply_mixed(mid uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m mixed_settlements;r payment_receipts;manual mixed_manual_payments;ba benefit_accounts;x record;at timestamptz:=clock_timestamp();paid timestamptz;idx int:=0;
BEGIN
 SELECT * INTO m FROM mixed_settlements WHERE id=mid;PERFORM pg_advisory_xact_lock(hashtextextended(m.store_id::text,2));SELECT * INTO m FROM mixed_settlements WHERE id=mid;
 IF EXISTS(SELECT 1 FROM mixed_receipts WHERE id=mid) THEN RETURN;END IF;
 SELECT * INTO r FROM payment_receipts WHERE id=m.payment_attempt_id;
 SELECT * INTO manual FROM mixed_manual_payments WHERE id=mid;
 IF r.id IS NULL AND manual.id IS NULL THEN RETURN;END IF;
 paid:=COALESCE(r.paid_at,manual.received_at);
 IF m.confirmed_at IS NULL OR salon_mixed_ready(mid) IS NOT TRUE OR COALESCE(r.amount_fen,manual.amount_fen)<>m.supplement_fen OR paid>at OR paid<date_trunc('second',m.confirmed_at) THEN
 UPDATE mixed_settlements SET state=CASE WHEN state='cancelled' THEN state ELSE 'review' END,review_reason='补款已记录：原单、归属、授权或经营状态变化；储值未扣，保留冻结待核实' WHERE id=mid;RETURN;END IF;
 SELECT * INTO ba FROM benefit_accounts WHERE store_id=m.store_id AND member_id=m.member_id FOR UPDATE;
 INSERT INTO mixed_receipts VALUES(mid,m.store_id,m.order_id,m.member_id,m.stored_fen,m.supplement_fen,m.principal_fen,m.bonus_fen,m.method,r.id,paid,at);
 UPDATE mixed_holds SET consumed_at=at WHERE mixed_id=mid;
 FOR x IN SELECT lot_id,sum(principal_fen)::bigint AS p,sum(bonus_fen)::bigint AS g FROM mixed_holds WHERE mixed_id=mid GROUP BY lot_id ORDER BY lot_id LOOP
 idx:=idx+1;UPDATE benefit_lots SET consumed_fen=consumed_fen+x.p+x.g,remaining_principal_fen=remaining_principal_fen-x.p,remaining_bonus_fen=remaining_bonus_fen-x.g WHERE store_id=m.store_id AND id=x.lot_id;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,mixed_id) VALUES(gen_random_uuid(),m.store_id,m.member_id,x.lot_id,'mixed_consumption',-x.p,-x.g,ba.version+idx,at,mid);
 END LOOP;
 UPDATE benefit_accounts SET principal_fen=principal_fen-m.principal_fen,bonus_fen=bonus_fen-m.bonus_fen,version=version+idx WHERE store_id=m.store_id AND member_id=m.member_id;
 UPDATE mixed_settlements SET state='completed',review_reason=NULL WHERE id=mid;
 UPDATE orders SET status='completed',customer_type='member',member_id=m.member_id,mixed_receipt_id=mid,completed_at=at,service_occurred_at=(m.snapshot->'order'->>'serviceOccurredAt')::timestamptz WHERE store_id=m.store_id AND id=m.order_id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),m.store_id,m.created_by,'mixed.completed',mid);
END $$;
REVOKE ALL ON FUNCTION salon_apply_mixed(uuid) FROM PUBLIC;

CREATE FUNCTION salon_mixed_command(s uuid,mid uuid,op text,body jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m mixed_settlements;o orders;actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;at timestamptz:=clock_timestamp();sh jsonb:=body->'snapshot';old mixed_settlements;manual mixed_manual_payments;a payment_attempts;h record;l benefit_lots;binding uuid;pp bigint;gg bigint;sv int;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF op='create' THEN
 IF salon_store_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 SELECT * INTO old FROM mixed_settlements WHERE store_id=s AND request_id=(body->>'requestId')::uuid;
 IF FOUND THEN IF old.id<>mid OR old.request_hash IS DISTINCT FROM body->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 SELECT * INTO o FROM orders WHERE store_id=s AND id=(sh->'order'->>'id')::uuid;
 binding:=(SELECT id FROM member_bindings WHERE store_id=s AND member_id=(sh->'member'->>'id')::uuid AND revoked_at IS NULL);SELECT max(version) INTO sv FROM store_subject_versions WHERE store_id=s;
 IF o.id IS NULL OR o.status<>'draft' OR o.pricing_version IS DISTINCT FROM (sh->'order'->>'pricingVersion')::int OR o.total_fen IS DISTINCT FROM (sh->'order'->>'totalFen')::bigint
 OR binding IS NULL OR sv IS DISTINCT FROM (sh->'subject'->>'version')::int OR (sh->>'storedFen')::bigint<=0 OR (sh->>'supplementFen')::bigint<=0
 OR (sh->>'storedFen')::bigint+(sh->>'supplementFen')::bigint<>o.total_fen OR (sh->'order'->>'serviceOccurredAt')::timestamptz>at
 OR salon_stored_plan_state(s,o.stored_value_plan_id)='pending' OR EXISTS(SELECT 1 FROM payment_attempts WHERE id=o.payment_attempt_id AND state NOT IN ('closed','failed'))
 OR EXISTS(SELECT 1 FROM mixed_settlements WHERE id=o.mixed_plan_id AND state NOT IN ('cancelled','completed')) OR EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=(sh->'member'->>'id')::uuid AND released_at IS NULL)
 OR COALESCE((SELECT status FROM store_prepay_states WHERE store_id=s ORDER BY version DESC LIMIT 1),'normal')='closed' THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 INSERT INTO mixed_settlements(id,store_id,order_id,member_id,binding_id,subject_version,pricing_version,method,total_fen,stored_fen,supplement_fen,principal_fen,bonus_fen,snapshot,snapshot_hash,token_hash,request_id,request_hash,created_by,created_at,expires_at)
 VALUES(mid,s,o.id,(sh->'member'->>'id')::uuid,binding,sv,o.pricing_version,sh->>'method',o.total_fen,(sh->>'storedFen')::bigint,(sh->>'supplementFen')::bigint,(sh->>'principalFen')::bigint,(sh->>'bonusFen')::bigint,sh,body->>'snapshotHash',body->>'tokenHash',(body->>'requestId')::uuid,body->>'requestHash',actor,at,at+interval '15 minutes');
 SELECT * INTO m FROM mixed_settlements WHERE id=mid;
 FOR h IN SELECT * FROM jsonb_to_recordset(sh->'allocations') AS t("lotId" uuid,"lineNumber" int,"startFen" bigint,"endFen" bigint,"principalFen" bigint,"bonusFen" bigint) LOOP
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=h."lotId" AND member_id=m.member_id FOR UPDATE;
 IF l.id IS NULL OR l.kind<>'stored_value' OR NOT(salon_stored_available(s,l.id) @> int8range(h."startFen",h."endFen",'[)')) OR h."endFen"<=h."startFen"
 OR h."principalFen"<>floor(h."endFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor(h."startFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen)) OR h."principalFen"+h."bonusFen"<>h."endFen"-h."startFen"
 OR NOT EXISTS(SELECT 1 FROM prepay_closures c JOIN prepay_reservations pr ON pr.store_id=c.store_id AND pr.id=c.reservation_id JOIN purchase_orders p ON p.store_id=pr.store_id AND p.id=pr.purchase_id JOIN order_items i ON i.store_id=s AND i.order_id=o.id AND i.line_number=h."lineNumber" CROSS JOIN jsonb_array_elements(p.snapshot->'offer'->'services') svc WHERE c.store_id=s AND c.id=l.id AND p.subject_version=sv AND svc->>'serviceId'=i.service_id::text) THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 INSERT INTO mixed_holds VALUES(gen_random_uuid(),s,mid,m.member_id,l.id,h."lineNumber",h."startFen",h."endFen",h."principalFen",h."bonusFen",NULL,NULL);
 END LOOP;
 SELECT COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO pp,gg FROM mixed_holds WHERE mixed_id=mid;
 IF pp<>m.principal_fen OR gg<>m.bonus_fen OR EXISTS(SELECT 1 FROM order_items i LEFT JOIN order_price_items v ON v.store_id=i.store_id AND v.order_id=i.order_id AND v.line_number=i.line_number AND v.version=o.pricing_version WHERE i.store_id=s AND i.order_id=o.id AND COALESCE(v.payable_fen,i.line_total_fen)<>(SELECT COALESCE(sum(end_fen-start_fen),0) FROM mixed_holds WHERE mixed_id=mid AND line_number=i.line_number)+COALESCE((SELECT sum((x->>'amountFen')::bigint) FROM jsonb_array_elements(sh->'uncovered') x WHERE (x->>'lineNumber')::int=i.line_number),0)) THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 UPDATE orders SET mixed_plan_id=mid WHERE store_id=s AND id=o.id;
 ELSE
 SELECT * INTO m FROM mixed_settlements WHERE store_id=s AND id=mid;
 IF NOT FOUND THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 IF op='confirm' THEN
 IF salon_mixed_customer(mid) IS NOT TRUE OR m.token_hash IS DISTINCT FROM body->>'tokenHash' OR m.snapshot_hash IS DISTINCT FROM body->>'snapshotHash' THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 IF m.confirm_request_id=(body->>'requestId')::uuid THEN IF m.confirm_request_hash IS DISTINCT FROM body->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 IF m.confirmed_at IS NOT NULL OR m.state<>'awaiting_confirmation' OR m.expires_at<=at OR salon_mixed_ready(mid) IS NOT TRUE THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 UPDATE mixed_settlements SET confirmed_at=at,confirmed_by=actor,confirm_request_id=(body->>'requestId')::uuid,confirm_request_hash=body->>'requestHash',state='awaiting_payment' WHERE id=mid;
 ELSE
 IF salon_store_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 IF op='cancel' THEN
 IF m.cancel_request_id=(body->>'requestId')::uuid THEN IF m.cancel_request_hash IS DISTINCT FROM body->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 SELECT * INTO a FROM payment_attempts WHERE id=m.payment_attempt_id;
 IF m.state IN ('completed','cancelled') OR EXISTS(SELECT 1 FROM mixed_manual_payments WHERE id=mid) OR EXISTS(SELECT 1 FROM payment_receipts WHERE id=m.payment_attempt_id) OR (m.payment_attempt_id IS NOT NULL AND a.state NOT IN ('failed','closed')) OR (body->>'noSupplementReceived') IS DISTINCT FROM 'true' OR length(body->>'reason') NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'MIXED_PAYMENT_UNRESOLVED';END IF;
 UPDATE mixed_settlements SET state='cancelled',cancel_request_id=(body->>'requestId')::uuid,cancel_request_hash=body->>'requestHash',cancelled_by=actor,cancel_reason=body->>'reason' WHERE id=mid;
 UPDATE mixed_holds SET released_at=at WHERE mixed_id=mid AND consumed_at IS NULL;
 ELSIF op='receive' THEN
 SELECT * INTO manual FROM mixed_manual_payments WHERE store_id=s AND request_id=(body->>'requestId')::uuid;
 IF FOUND THEN IF manual.id<>mid OR manual.request_hash IS DISTINCT FROM body->>'requestHash' THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 IF m.method NOT IN ('cash','external') OR m.confirmed_at IS NULL OR m.state IN ('completed','cancelled') OR m.payment_attempt_id IS NOT NULL OR EXISTS(SELECT 1 FROM mixed_manual_payments WHERE id=mid) OR(m.method='cash' AND (body->>'externalChannel' IS NOT NULL OR body->>'businessReference' IS NOT NULL)) OR(m.method='external' AND (COALESCE(body->>'externalChannel','') NOT IN ('wechat','alipay','other') OR length(COALESCE(body->>'businessReference','')) NOT BETWEEN 4 AND 100)) OR (body->>'amountFen')::bigint IS DISTINCT FROM m.supplement_fen OR (body->>'received') IS DISTINCT FROM 'true' OR (body->>'receivedAt')::timestamptz<m.confirmed_at OR (body->>'receivedAt')::timestamptz>at THEN RAISE EXCEPTION 'MIXED_PAYMENT_INVALID';END IF;
 INSERT INTO mixed_manual_payments VALUES(mid,s,m.order_id,m.supplement_fen,m.method,(body->>'receivedAt')::timestamptz,at,body->>'externalChannel',body->>'businessReference',body->>'evidence',(body->>'requestId')::uuid,body->>'requestHash',actor);
 PERFORM salon_apply_mixed(mid);
 ELSIF op='query' THEN PERFORM salon_apply_mixed(mid);
 ELSE RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 END IF;
 END IF;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'mixed.'||op,mid);
END $$;
REVOKE ALL ON FUNCTION salon_mixed_command(uuid,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_mixed_command(uuid,uuid,text,jsonb) TO salon_runtime;

CREATE FUNCTION salon_create_mixed_payment(s uuid,mid uuid,body jsonb,secret text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m mixed_settlements;c payment_capabilities;actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));SELECT * INTO m FROM mixed_settlements WHERE store_id=s AND id=mid;
 IF salon_store_access(s) IS NOT TRUE OR m.id IS NULL THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 SELECT * INTO c FROM payment_capabilities WHERE store_id=s AND channel=m.method AND purpose='service' ORDER BY version DESC LIMIT 1;
 IF c.store_id IS NULL OR c.intent_key_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'mixed payment intent denied' USING ERRCODE='42501';END IF;
 IF m.method NOT IN ('wechat','alipay') OR m.confirmed_at IS NULL OR m.payment_attempt_id IS NOT NULL OR salon_mixed_ready(mid) IS NOT TRUE OR c.status IS DISTINCT FROM m.method OR c.version IS DISTINCT FROM (body->>'capabilityVersion')::int
 OR(m.method='wechat' AND c.wechat_binding IS DISTINCT FROM body->'wechatBinding') OR(m.method='alipay' AND c.alipay_binding IS DISTINCT FROM body->'alipayBinding') THEN RAISE EXCEPTION 'MIXED_CHANGED';END IF;
 INSERT INTO payment_attempts(id,store_id,order_id,mixed_id,channel,purpose,mode,amount_fen,currency,pricing_version,merchant_reference,capability_version,token_hash,scenario,delay_ms,request_id,request_hash,created_by,created_at,service_occurred_at,wechat_binding,alipay_binding)
 VALUES((body->>'id')::uuid,s,m.order_id,mid,m.method,'service',m.method,m.supplement_fen,'CNY',m.pricing_version,c.merchant_reference,c.version,body->>'tokenHash',c.scenario,c.delay_ms,(body->>'requestId')::uuid,body->>'requestHash',actor,clock_timestamp(),(m.snapshot->'order'->>'serviceOccurredAt')::timestamptz,c.wechat_binding,c.alipay_binding);
 UPDATE mixed_settlements SET payment_attempt_id=(body->>'id')::uuid WHERE id=mid;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'mixed.payment_created',mid);
END $$;
REVOKE ALL ON FUNCTION salon_create_mixed_payment(uuid,uuid,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_create_mixed_payment(uuid,uuid,jsonb,text) TO salon_runtime;

CREATE FUNCTION salon_mixed_payment_context(aid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;result jsonb;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.mixed_id IS NULL OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'mixed payment access denied' USING ERRCODE='42501';END IF;
 SELECT jsonb_build_object('row',to_jsonb(a)||jsonb_build_object('amount_fen',a.amount_fen::text,'received_amount_fen',r.amount_fen::text,'paid_at',r.paid_at,'receipt_id',r.id,'provider_transaction_id',r.provider_transaction_id,'applied',m.state='completed'),
 'storeName',m.snapshot->'subject'->>'storeName','serviceStaffName',m.snapshot->'order'->>'staffName','items',m.snapshot->'order'->'items',
 'split',jsonb_build_object('mixedId',m.id,'memberName',m.snapshot->'member'->>'name','memberNo',m.snapshot->'member'->>'number','totalFen',m.total_fen::text,'storedFen',m.stored_fen::text,'principalFen',m.principal_fen::text,'bonusFen',m.bonus_fen::text,'supplementFen',m.supplement_fen::text),
 'description',(m.snapshot->'subject'->>'storeName')||'-服务补款','expiresAt',a.created_at+interval '15 minutes','canPrepare',m.confirmed_at IS NOT NULL AND m.state='awaiting_payment' AND a.state IN ('created','pending','unknown') AND r.id IS NULL AND salon_mixed_ready(m.id)) INTO result FROM mixed_settlements m LEFT JOIN payment_receipts r ON r.id=aid WHERE m.id=a.mixed_id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION salon_mixed_payment_context(uuid,text) FROM PUBLIC;
ALTER FUNCTION salon_wechat_context(uuid,text) RENAME TO salon_wechat_context_before_mixed;
CREATE FUNCTION salon_wechat_context(aid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF EXISTS(SELECT 1 FROM payment_attempts WHERE id=aid AND mixed_id IS NOT NULL AND mode='wechat') THEN RETURN salon_mixed_payment_context(aid,secret);END IF;RETURN salon_wechat_context_before_mixed(aid,secret);END $$;
REVOKE ALL ON FUNCTION salon_wechat_context(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_wechat_context(uuid,text) TO salon_runtime;
ALTER FUNCTION salon_alipay_context(uuid,text) RENAME TO salon_alipay_context_before_mixed;
CREATE FUNCTION salon_alipay_context(aid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF EXISTS(SELECT 1 FROM payment_attempts WHERE id=aid AND mixed_id IS NOT NULL AND mode='alipay') THEN RETURN salon_mixed_payment_context(aid,secret);END IF;RETURN salon_alipay_context_before_mixed(aid,secret);END $$;
REVOKE ALL ON FUNCTION salon_alipay_context(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_alipay_context(uuid,text) TO salon_runtime;
ALTER FUNCTION salon_purchase_payer_allowed(uuid,text) RENAME TO salon_purchase_payer_allowed_before_mixed;
CREATE FUNCTION salon_purchase_payer_allowed(aid uuid,secret text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE a payment_attempts;BEGIN SELECT * INTO a FROM payment_attempts WHERE id=aid;IF a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payer access denied' USING ERRCODE='42501';END IF;IF a.mixed_id IS NOT NULL THEN RETURN salon_mixed_customer(a.mixed_id);END IF;RETURN salon_purchase_payer_allowed_before_mixed(aid,secret);END $$;
REVOKE ALL ON FUNCTION salon_purchase_payer_allowed(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_purchase_payer_allowed(uuid,text) TO salon_runtime;
ALTER FUNCTION salon_bind_wechat_payer(uuid,text) RENAME TO salon_bind_wechat_payer_before_mixed;
CREATE FUNCTION salon_bind_wechat_payer(aid uuid,secret text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;m mixed_settlements;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;openid text;n int;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.mode<>'wechat' OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payer access denied' USING ERRCODE='42501';END IF;
 IF a.mixed_id IS NULL THEN RETURN salon_bind_wechat_payer_before_mixed(aid,secret);END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a.store_id::text,2));SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF salon_mixed_customer(a.mixed_id) IS NOT TRUE THEN RETURN 'payer';END IF;
 IF a.payer_user_id IS NOT NULL AND a.payer_user_id<>uid THEN RETURN 'payer';END IF;
 IF a.state='succeeded' THEN RETURN 'ok';END IF;
 IF a.created_at+interval '15 minutes'<=clock_timestamp() THEN RETURN 'expired';END IF;
 SELECT * INTO m FROM mixed_settlements WHERE id=a.mixed_id;
 IF m.confirmed_at IS NULL OR m.state<>'awaiting_payment' OR salon_mixed_ready(m.id) IS NOT TRUE OR a.state IN ('closed','failed','review') THEN RETURN 'changed';END IF;
 SELECT count(*),min(subject_id) INTO n,openid FROM auth_identities WHERE user_id=uid AND provider='wechat' AND app_id=a.wechat_binding->>'spAppId';
 IF n<>1 OR(a.payer_openid IS NOT NULL AND a.payer_openid<>openid) THEN RETURN 'identity';END IF;
 UPDATE payment_attempts SET payer_user_id=uid,payer_openid=openid WHERE id=aid;
 IF a.payer_user_id IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,uid,'wechat.payer_bound',aid);END IF;
 RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION salon_bind_wechat_payer(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_bind_wechat_payer(uuid,text) TO salon_runtime;

CREATE FUNCTION salon_mixed_view(s uuid,mid uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m mixed_settlements;result jsonb;
BEGIN
 SELECT * INTO m FROM mixed_settlements WHERE store_id=s AND id=mid;
 IF m.id IS NULL OR(salon_store_access(s) IS NOT TRUE AND salon_mixed_customer(mid) IS NOT TRUE) THEN RAISE EXCEPTION 'MIXED_NOT_FOUND';END IF;
 SELECT jsonb_build_object('row',to_jsonb(m),'paymentState',a.state,'canCollect',m.confirmed_at IS NOT NULL AND m.state='awaiting_payment' AND p.id IS NULL AND pr.id IS NULL AND salon_mixed_ready(mid),'paymentReviewReason',a.review_reason,'receivedSupplementFen',COALESCE(pr.amount_fen,p.amount_fen)::text,
 'manualReceipt',CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object('amountFen',p.amount_fen::text,'receivedAt',p.received_at,'bookedAt',p.booked_at,'externalChannel',p.external_channel,'businessReference',p.business_reference,'evidence',p.evidence) END,
 'receipt',CASE WHEN r.id IS NULL THEN NULL ELSE jsonb_build_object('number','HH-'||upper(r.id::text),'bookedAt',r.booked_at,'paidAt',r.paid_at,'storedFen',r.stored_fen::text,'principalFen',r.principal_fen::text,'bonusFen',r.bonus_fen::text,'supplementFen',r.supplement_fen::text) END) INTO result FROM mixed_settlements v LEFT JOIN payment_attempts a ON a.id=v.payment_attempt_id LEFT JOIN mixed_manual_payments p ON p.id=v.id LEFT JOIN payment_receipts pr ON pr.id=a.id LEFT JOIN mixed_receipts r ON r.id=v.id WHERE v.id=mid;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION salon_mixed_view(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_mixed_view(uuid,uuid) TO salon_runtime;

CREATE FUNCTION check_mixed_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE mid uuid;m mixed_settlements;r mixed_receipts;pp bigint;gg bigint;
BEGIN
 IF TG_TABLE_NAME='mixed_holds' THEN mid:=NEW.mixed_id;ELSE mid:=NEW.id;END IF;
 SELECT * INTO m FROM mixed_settlements WHERE id=mid;SELECT * INTO r FROM mixed_receipts WHERE id=mid;
 SELECT COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO pp,gg FROM mixed_holds WHERE mixed_id=mid;
 IF pp<>m.principal_fen OR gg<>m.bonus_fen OR NOT EXISTS(SELECT 1 FROM orders WHERE store_id=m.store_id AND id=m.order_id AND (mixed_plan_id=mid OR m.state='cancelled')) THEN RAISE EXCEPTION 'mixed hold bundle mismatch' USING ERRCODE='23514';END IF;
 IF m.state='completed' THEN
 IF r.id IS NULL OR EXISTS(SELECT 1 FROM mixed_holds WHERE mixed_id=mid AND (consumed_at IS DISTINCT FROM r.booked_at OR released_at IS NOT NULL))
 OR NOT EXISTS(SELECT 1 FROM orders WHERE store_id=m.store_id AND id=m.order_id AND mixed_receipt_id=mid AND status='completed' AND total_fen=m.total_fen)
 OR EXISTS(SELECT 1 FROM mixed_holds h WHERE h.mixed_id=mid GROUP BY h.lot_id HAVING NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.mixed_id=mid AND e.lot_id=h.lot_id AND e.kind='mixed_consumption' AND e.principal_fen=-sum(h.principal_fen) AND e.bonus_fen=-sum(h.bonus_fen)))
 OR r.stored_fen<>m.stored_fen OR r.supplement_fen<>m.supplement_fen OR r.principal_fen<>pp OR r.bonus_fen<>gg
 OR NOT (EXISTS(SELECT 1 FROM payment_receipts p WHERE p.id=r.provider_receipt_id AND p.amount_fen=m.supplement_fen AND p.order_id=m.order_id) OR EXISTS(SELECT 1 FROM mixed_manual_payments p WHERE p.id=mid AND p.amount_fen=m.supplement_fen AND p.method=m.method)) THEN RAISE EXCEPTION 'mixed completion bundle mismatch' USING ERRCODE='23514';END IF;
 ELSE
 IF r.id IS NOT NULL OR EXISTS(SELECT 1 FROM mixed_holds WHERE mixed_id=mid AND consumed_at IS NOT NULL) OR EXISTS(SELECT 1 FROM benefit_entries WHERE mixed_id=mid) OR EXISTS(SELECT 1 FROM mixed_holds WHERE mixed_id=mid AND ((m.state='cancelled') IS DISTINCT FROM (released_at IS NOT NULL))) THEN RAISE EXCEPTION 'unpaid mixed settlement cannot debit' USING ERRCODE='23514';END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER mixed_plan_bundle AFTER INSERT OR UPDATE ON mixed_settlements DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_mixed_bundle();
CREATE CONSTRAINT TRIGGER mixed_holds_bundle AFTER INSERT OR UPDATE ON mixed_holds DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_mixed_bundle();
CREATE CONSTRAINT TRIGGER mixed_receipt_bundle AFTER INSERT ON mixed_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_mixed_bundle();

ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_check;
ALTER TABLE benefit_entries ADD CHECK((kind='issuance' AND id=lot_id AND settlement_id IS NULL AND principal_fen>0 AND bonus_fen>=0 AND uses_delta>=0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='consumption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen<=0 AND principal_fen+bonus_fen<0 AND uses_delta=0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='pass_redemption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen=0 AND uses_delta<0 AND reversal_id IS NULL AND restoration_id IS NULL)
 OR(kind='pass_restoration' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen=0 AND uses_delta>0 AND reversal_id IS NOT NULL AND restoration_id IS NULL)
 OR(kind='consumption_restoration' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen>=0 AND principal_fen+bonus_fen>0 AND uses_delta=0 AND reversal_id IS NULL AND restoration_id IS NOT NULL)
 OR(kind='pass_refund' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen=0 AND uses_delta>0 AND reversal_id IS NULL AND restoration_id IS NOT NULL)
 OR(kind='card_return' AND settlement_id IS NULL AND reversal_id IS NULL AND restoration_id IS NULL AND principal_fen<=0 AND bonus_fen<=0 AND uses_delta<=0 AND (principal_fen+bonus_fen<0 OR uses_delta<0))
 OR(kind='mixed_consumption' AND mixed_id IS NOT NULL AND settlement_id IS NULL AND uses_delta=0 AND principal_fen<=0 AND bonus_fen<=0 AND principal_fen+bonus_fen<0 AND reversal_id IS NULL AND restoration_id IS NULL AND card_return_id IS NULL));

CREATE OR REPLACE FUNCTION salon_observe_payment(aid uuid,secret text,event jsonb,prepay_authorized boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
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
   AND salon_stored_plan_state(o.store_id,o.stored_value_plan_id) IS DISTINCT FROM 'pending' THEN
   UPDATE orders SET status='completed',payment_receipt_id=aid,completed_at=r.booked_at,service_occurred_at=a.service_occurred_at WHERE store_id=a.store_id AND id=a.order_id;
   UPDATE payment_attempts SET state='succeeded',review_reason=NULL WHERE id=aid;
  ELSE UPDATE payment_attempts SET state='review',review_reason='渠道已收款：原订单或渠道能力已变化，请核实原单' WHERE id=aid; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM payment_receipts WHERE id=aid) AND a.state NOT IN ('failed','closed','succeeded') THEN
  UPDATE payment_attempts SET state=event->>'state',review_reason=NULL WHERE id=aid;
 END IF;
 IF prior IS NULL THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),a.store_id,a.created_by,'payment.observed',aid); END IF;
END $$;


CREATE OR REPLACE FUNCTION check_cash_order_consistency() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target_store uuid; target_order uuid;
BEGIN
  target_store:=NEW.store_id;
  IF TG_TABLE_NAME='orders' THEN target_order:=NEW.id; ELSE target_order:=NEW.order_id; END IF;
  IF EXISTS(SELECT 1 FROM orders o JOIN mixed_receipts r ON r.store_id=o.store_id AND r.id=o.mixed_receipt_id AND r.order_id=o.id WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed' AND o.total_fen=r.stored_fen+r.supplement_fen AND o.mixed_plan_id=r.id AND o.member_id=r.member_id AND o.completed_at=r.booked_at) THEN RETURN NULL;END IF;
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

CREATE OR REPLACE FUNCTION check_stored_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;v bigint;p bigint;g bigint;free bigint;c card_return_receipts;
BEGIN
 FOR l IN SELECT * FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id AND kind='stored_value' LOOP
 SELECT COALESCE(sum(end_fen-start_fen),0),COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_allocations WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT v-COALESCE(sum(end_fen-start_fen),0),p-COALESCE(sum(principal_fen),0),g-COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_restoration_parts WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT v+COALESCE(sum(end_fen-start_fen),0),p+COALESCE(sum(principal_fen),0),g+COALESCE(sum(bonus_fen),0) INTO v,p,g FROM mixed_holds WHERE store_id=l.store_id AND lot_id=l.id AND consumed_at IS NOT NULL;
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
