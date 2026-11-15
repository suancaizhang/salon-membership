-- T24 is the platform software ledger, independent from shop/customer money.
CREATE FUNCTION salon_subscription_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT current_setting('app.client',true)='platform' AND current_setting('app.platform_admin',true)='true' AND EXISTS(SELECT 1 FROM platform_accounts p JOIN users u ON u.id=p.user_id WHERE p.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND p.role='admin' AND u.status='active')
$$;
CREATE FUNCTION salon_subscription_access(s uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_subscription_admin() OR salon_store_access(s,true) $$;
REVOKE ALL ON FUNCTION salon_subscription_admin(),salon_subscription_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_subscription_admin(),salon_subscription_access(uuid) TO salon_runtime;
CREATE TABLE subscription_accounts(id uuid PRIMARY KEY,payee_name text NOT NULL,method text NOT NULL CHECK(method IN ('bank','wechat','alipay')),reference text NOT NULL,UNIQUE(payee_name,method,reference));
CREATE TABLE subscription_account_versions(
 account_id uuid NOT NULL REFERENCES subscription_accounts(id),version int NOT NULL CHECK(version>0),active boolean NOT NULL,evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 1000),
 request_id uuid NOT NULL UNIQUE,request_hash text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(account_id,version)
);
CREATE TABLE subscription_orders(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),years int NOT NULL CHECK(years BETWEEN 1 AND 5),amount_fen bigint NOT NULL,
 account_id uuid NOT NULL,account_version int NOT NULL,account_snapshot jsonb NOT NULL,reference_hash text NOT NULL,
 received_at timestamptz NOT NULL,payment_day date NOT NULL,start_day date NOT NULL,end_day date NOT NULL,details_encrypted text NOT NULL,
 recorded_by uuid NOT NULL REFERENCES users(id),recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),UNIQUE(account_id,reference_hash),FOREIGN KEY(account_id,account_version) REFERENCES subscription_account_versions(account_id,version),
 CHECK(amount_fen=69900::bigint*years AND start_day>=payment_day AND end_day>start_day AND payment_day=(received_at AT TIME ZONE 'Asia/Shanghai')::date)
);
CREATE TABLE subscription_periods(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),sequence int NOT NULL CHECK(sequence>0),kind text NOT NULL CHECK(kind IN ('trial','paid','gift','extension')),
 order_id uuid,ordinal int,start_day date NOT NULL,end_day date NOT NULL,amount_fen bigint NOT NULL,evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 1000),approval_reference text,
 created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),UNIQUE(store_id,sequence),UNIQUE(order_id,ordinal),FOREIGN KEY(store_id,order_id) REFERENCES subscription_orders(store_id,id),
 CHECK(end_day>start_day),CHECK((kind='paid' AND amount_fen=69900 AND ordinal BETWEEN 1 AND 5 AND order_id IS NOT NULL AND approval_reference IS NULL)
 OR(kind='trial' AND amount_fen=0 AND ordinal IS NULL AND order_id IS NULL AND end_day-start_day=30 AND approval_reference IS NULL)
 OR(kind IN ('gift','extension') AND amount_fen=0 AND ordinal IS NULL AND length(approval_reference) BETWEEN 8 AND 1000 AND end_day-start_day BETWEEN 1 AND 30 AND (kind='gift')=(order_id IS NOT NULL)))
);
CREATE UNIQUE INDEX subscription_one_trial ON subscription_periods(store_id) WHERE kind='trial';
CREATE UNIQUE INDEX subscription_free_source ON subscription_periods(store_id,kind,approval_reference) WHERE kind IN ('gift','extension');
CREATE TABLE subscription_commands(store_id uuid NOT NULL REFERENCES stores(id),request_id uuid NOT NULL,request_hash text NOT NULL,action text NOT NULL,result_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES users(id),PRIMARY KEY(store_id,request_id));
CREATE TABLE subscription_reminders(id uuid PRIMARY KEY,store_id uuid NOT NULL,period_id uuid NOT NULL,lead_days int NOT NULL CHECK(lead_days IN (30,7,1)),due_day date NOT NULL,UNIQUE(period_id,lead_days),UNIQUE(store_id,id),FOREIGN KEY(store_id,period_id) REFERENCES subscription_periods(store_id,id));
CREATE TABLE subscription_reminder_acks(id uuid PRIMARY KEY,store_id uuid NOT NULL,reminder_id uuid NOT NULL UNIQUE,evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 1000),recorded_by uuid NOT NULL REFERENCES users(id),recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY(store_id,reminder_id) REFERENCES subscription_reminders(store_id,id));
CREATE TABLE subscription_invoices(id uuid PRIMARY KEY,store_id uuid NOT NULL,order_id uuid NOT NULL UNIQUE,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(store_id,id),FOREIGN KEY(store_id,order_id) REFERENCES subscription_orders(store_id,id));
CREATE TABLE subscription_invoice_events(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,invoice_id uuid NOT NULL,version int NOT NULL CHECK(version>0),status text NOT NULL CHECK(status IN ('requested','processing','needs_info','issued')),
 buyer_encrypted text NOT NULL,message text NOT NULL,invoice_number text,issued_day date,proof_reference text,recorded_by uuid NOT NULL REFERENCES users(id),recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(invoice_id,version),FOREIGN KEY(store_id,invoice_id) REFERENCES subscription_invoices(store_id,id),
 CHECK((status='issued')=(invoice_number IS NOT NULL AND length(invoice_number)>0 AND issued_day IS NOT NULL AND proof_reference IS NOT NULL AND length(proof_reference)>=8))
);
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['subscription_accounts','subscription_account_versions'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY subscription_account_read ON %I FOR SELECT USING(salon_subscription_admin() OR salon_store_access(nullif(current_setting(''app.store_id'',true),'''')::uuid,true))',t);
 EXECUTE format('CREATE POLICY subscription_account_append ON %I FOR INSERT WITH CHECK(salon_subscription_admin())',t);EXECUTE format('GRANT SELECT,INSERT ON %I TO salon_runtime',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['subscription_orders','subscription_periods','subscription_commands','subscription_reminders','subscription_reminder_acks','subscription_invoices','subscription_invoice_events'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY subscription_read ON %I FOR SELECT USING(salon_subscription_access(store_id))',t);
 EXECUTE format('CREATE POLICY subscription_admin_append ON %I FOR INSERT WITH CHECK(salon_subscription_admin())',t);EXECUTE format('GRANT SELECT,INSERT ON %I TO salon_runtime',t);
 END LOOP;
END $$;
CREATE POLICY subscription_owner_invoice ON subscription_invoices FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY subscription_owner_event ON subscription_invoice_events FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND recorded_by=nullif(current_setting('app.user_id',true),'')::uuid AND status='requested');
CREATE POLICY subscription_owner_command ON subscription_commands FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND actor_id=nullif(current_setting('app.user_id',true),'')::uuid AND action IN ('invoice_request','invoice_revision'));

CREATE FUNCTION check_subscription_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s uuid:=NEW.store_id;BEGIN
 IF EXISTS(SELECT 1 FROM subscription_periods a JOIN subscription_periods b ON a.store_id=b.store_id AND a.id<b.id AND daterange(a.start_day,a.end_day,'[)')&&daterange(b.start_day,b.end_day,'[)') WHERE a.store_id=s)
 OR EXISTS(SELECT 1 FROM subscription_orders o WHERE o.store_id=s AND ((SELECT count(*) FROM subscription_periods p WHERE p.order_id=o.id AND p.kind='paid')<>o.years
 OR EXISTS(SELECT 1 FROM subscription_periods p WHERE p.order_id=o.id AND p.kind='paid' AND(p.ordinal>o.years OR p.start_day<>(o.start_day+make_interval(years=>p.ordinal-1))::date OR p.end_day<>(o.start_day+make_interval(years=>p.ordinal))::date))
 OR o.end_day<>(o.start_day+make_interval(years=>o.years))::date))
 OR EXISTS(SELECT 1 FROM subscription_periods p WHERE p.store_id=s AND p.kind='trial' AND EXISTS(SELECT 1 FROM subscription_periods q WHERE q.store_id=s AND q.kind='paid' AND q.sequence<p.sequence))
 OR EXISTS(SELECT 1 FROM subscription_periods p WHERE p.store_id=s AND p.kind='extension' AND(NOT EXISTS(SELECT 1 FROM subscription_periods q WHERE q.store_id=s AND q.kind='trial') OR EXISTS(SELECT 1 FROM subscription_periods q WHERE q.store_id=s AND q.kind='paid' AND q.sequence<p.sequence)))
 OR EXISTS(SELECT 1 FROM subscription_periods p WHERE p.store_id=s AND p.kind IN ('extension','gift') GROUP BY kind,order_id HAVING sum(end_day-start_day)>90)
 THEN RAISE EXCEPTION 'SUBSCRIPTION_BUNDLE_INVALID' USING ERRCODE='23514';END IF;RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER subscription_order_bundle AFTER INSERT ON subscription_orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_subscription_bundle();
CREATE CONSTRAINT TRIGGER subscription_period_bundle AFTER INSERT ON subscription_periods DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_subscription_bundle();
CREATE FUNCTION guard_subscription_invoice_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prev subscription_invoice_events;BEGIN
 SELECT * INTO prev FROM subscription_invoice_events WHERE invoice_id=NEW.invoice_id ORDER BY version DESC LIMIT 1;
 IF NEW.version<>COALESCE(prev.version,0)+1 OR prev.status='issued' OR (prev.id IS NULL AND NEW.status<>'requested')
 OR (NEW.status='requested' AND prev.id IS NOT NULL AND prev.status<>'needs_info')
 OR (NEW.status<>'requested' AND (salon_subscription_admin() IS NOT TRUE OR prev.status NOT IN ('requested','processing')))
 THEN RAISE EXCEPTION 'INVOICE_TRANSITION_INVALID';END IF;RETURN NEW;
END $$;
CREATE TRIGGER subscription_invoice_transition BEFORE INSERT ON subscription_invoice_events FOR EACH ROW EXECUTE FUNCTION guard_subscription_invoice_event();
REVOKE ALL ON FUNCTION check_subscription_bundle(),guard_subscription_invoice_event() FROM PUBLIC;
CREATE FUNCTION check_subscription_invoice_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM subscription_invoice_events WHERE invoice_id=NEW.id AND version=1 AND status='requested') THEN RAISE EXCEPTION 'INVOICE_REQUEST_INCOMPLETE';END IF;RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER subscription_invoice_bundle AFTER INSERT ON subscription_invoices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_subscription_invoice_bundle();
CREATE FUNCTION guard_subscription_reminder() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NOT EXISTS(WITH RECURSIVE span AS(SELECT start_day,sequence FROM subscription_periods WHERE store_id=NEW.store_id AND id=NEW.period_id UNION ALL SELECT p.start_day,p.sequence FROM subscription_periods p JOIN span s ON p.sequence=s.sequence-1 AND p.end_day=s.start_day WHERE p.store_id=NEW.store_id) SELECT 1 FROM subscription_periods p WHERE p.store_id=NEW.store_id AND p.id=NEW.period_id AND NEW.due_day=p.end_day-NEW.lead_days AND NEW.due_day>(SELECT min(start_day) FROM span)) THEN RAISE EXCEPTION 'SUBSCRIPTION_REMINDER_INVALID';END IF;RETURN NEW;
END $$;
CREATE TRIGGER subscription_reminder_valid BEFORE INSERT ON subscription_reminders FOR EACH ROW EXECUTE FUNCTION guard_subscription_reminder();
REVOKE ALL ON FUNCTION check_subscription_invoice_bundle(),guard_subscription_reminder() FROM PUBLIC;
-- All histories remain append-only; T25/T26 consume these sources without rewriting them.
