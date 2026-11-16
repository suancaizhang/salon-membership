-- T26: immutable termination claims and actual platform repayments, never shop funds.
CREATE TABLE subscription_refund_cases(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),as_of_day date NOT NULL,effective_day date NOT NULL,through_sequence int NOT NULL,
 amount_fen bigint NOT NULL CHECK(amount_fen>=0),calculation_version text NOT NULL CHECK(calculation_version='natural-days-v1'),snapshot_hash text NOT NULL,snapshot jsonb NOT NULL,
 reason text NOT NULL CHECK(length(reason) BETWEEN 8 AND 500),consent_evidence text NOT NULL CHECK(length(consent_evidence) BETWEEN 8 AND 1000),requested_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),CHECK(effective_day=as_of_day+1)
);
CREATE TABLE subscription_refund_parts(
 store_id uuid NOT NULL,case_id uuid NOT NULL,period_id uuid NOT NULL UNIQUE,original_start_day date NOT NULL,original_end_day date NOT NULL,effective_end_day date NOT NULL,
 total_days int NOT NULL CHECK(total_days>0),unused_days int NOT NULL CHECK(unused_days BETWEEN 1 AND total_days),original_fen bigint NOT NULL CHECK(original_fen>=0),refund_fen bigint NOT NULL CHECK(refund_fen>=0),
 PRIMARY KEY(case_id,period_id),FOREIGN KEY(store_id,case_id) REFERENCES subscription_refund_cases(store_id,id),FOREIGN KEY(store_id,period_id) REFERENCES subscription_periods(store_id,id),
 CHECK(total_days=original_end_day-original_start_day AND effective_end_day>=original_start_day AND effective_end_day<original_end_day AND unused_days=original_end_day-effective_end_day AND refund_fen=original_fen*unused_days/total_days)
);
CREATE TABLE subscription_refund_payments(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL UNIQUE,amount_fen bigint NOT NULL CHECK(amount_fen>0),account_id uuid NOT NULL,account_version int NOT NULL,account_snapshot jsonb NOT NULL,
 reference_hash text NOT NULL,returned_at timestamptz NOT NULL,details_encrypted text NOT NULL CHECK(length(details_encrypted)>40),recorded_by uuid NOT NULL REFERENCES users(id),recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),UNIQUE(account_id,reference_hash),FOREIGN KEY(store_id,case_id) REFERENCES subscription_refund_cases(store_id,id),FOREIGN KEY(account_id,account_version) REFERENCES subscription_account_versions(account_id,version)
);
CREATE TABLE subscription_refund_events(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,version int NOT NULL CHECK(version>=2),status text NOT NULL CHECK(status IN ('processing','unknown','failed','completed')),
 message text NOT NULL CHECK(length(message) BETWEEN 8 AND 1000),payment_id uuid UNIQUE,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(case_id,version),FOREIGN KEY(store_id,case_id) REFERENCES subscription_refund_cases(store_id,id),FOREIGN KEY(store_id,payment_id) REFERENCES subscription_refund_payments(store_id,id),CHECK((status='completed')=(payment_id IS NOT NULL))
);
CREATE TABLE subscription_refund_commands(store_id uuid NOT NULL,request_id uuid NOT NULL,request_hash text NOT NULL,action text NOT NULL,result_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES users(id),PRIMARY KEY(store_id,request_id),FOREIGN KEY(store_id,result_id) REFERENCES subscription_refund_cases(store_id,id));
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['subscription_refund_cases','subscription_refund_parts','subscription_refund_payments','subscription_refund_events','subscription_refund_commands'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY software_refund_read ON %I FOR SELECT USING(salon_subscription_access(store_id))',t);EXECUTE format('GRANT SELECT ON %I TO salon_runtime',t);
END LOOP;END $$;

CREATE VIEW subscription_effective_periods WITH(security_invoker=true) AS
 SELECT p.id,p.store_id,p.sequence,p.kind,p.order_id,p.ordinal,p.start_day,COALESCE(r.effective_end_day,p.end_day) AS end_day,p.amount_fen,p.evidence,p.approval_reference,p.created_by,p.created_at
 FROM subscription_periods p LEFT JOIN subscription_refund_parts r ON r.period_id=p.id WHERE p.start_day<COALESCE(r.effective_end_day,p.end_day);
GRANT SELECT ON subscription_effective_periods TO salon_runtime;

CREATE FUNCTION salon_software_prorate(amount bigint,start_day date,end_day date,cut date) RETURNS bigint LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF amount<0 OR end_day<=start_day THEN RAISE EXCEPTION 'invalid software proration interval' USING ERRCODE='23514';END IF;
 RETURN floor(amount::numeric*greatest(0,end_day-greatest(start_day,cut))/(end_day-start_day))::bigint;
END $$;
REVOKE ALL ON FUNCTION salon_software_prorate(bigint,date,date,date) FROM PUBLIC;

CREATE FUNCTION salon_software_refund_quote(s uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE today date:=(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date;cut date:=today+1;parts jsonb;amount bigint;b jsonb;BEGIN
 IF (salon_subscription_admin() OR salon_store_access(s,true)) IS NOT TRUE THEN RAISE EXCEPTION 'REFUND_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF NOT EXISTS(SELECT 1 FROM subscription_orders WHERE store_id=s) THEN RAISE EXCEPTION 'SOFTWARE_REFUND_NOTHING' USING ERRCODE='P0026';END IF;
 SELECT jsonb_agg(jsonb_build_object('periodId',p.id,'sequence',p.sequence,'kind',p.kind,'orderId',p.order_id,'ordinal',p.ordinal,'startDay',p.start_day,'endDay',p.end_day,'effectiveEndDay',greatest(p.start_day,cut),'totalDays',p.end_day-p.start_day,'unusedDays',p.end_day-greatest(p.start_day,cut),'amountFen',p.amount_fen::text,'refundFen',(salon_software_prorate(p.amount_fen,p.start_day,p.end_day,cut))::text) ORDER BY p.sequence),sum(salon_software_prorate(p.amount_fen,p.start_day,p.end_day,cut)) INTO parts,amount
 FROM subscription_effective_periods p WHERE p.store_id=s AND p.end_day>cut AND NOT EXISTS(SELECT 1 FROM subscription_refund_parts r WHERE r.period_id=p.id);
 IF parts IS NULL THEN RAISE EXCEPTION 'SOFTWARE_REFUND_NOTHING' USING ERRCODE='P0026';END IF;
 b:=jsonb_build_object('storeId',s,'asOfDay',today,'effectiveDay',cut,'throughSequence',(SELECT max(sequence) FROM subscription_periods WHERE store_id=s),'calculationVersion','natural-days-v1','amountFen',amount::text,'parts',parts);
 RETURN b||jsonb_build_object('hash',encode(sha256(convert_to(b::text,'UTF8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION salon_software_refund_quote(uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_software_refund_quote(uuid) TO salon_runtime;

CREATE FUNCTION salon_software_refund_command(s uuid,cid uuid,op text,b jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;h text;prior subscription_refund_commands;q jsonb;part jsonb;c subscription_refund_cases;v int;pid uuid;account jsonb;at timestamptz;BEGIN
 IF op IS NULL OR op NOT IN ('create','note','payment') THEN RAISE EXCEPTION 'REFUND_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF (op='create' AND salon_store_access(s,true) IS NOT TRUE) OR(op<>'create' AND salon_subscription_admin() IS NOT TRUE) THEN RAISE EXCEPTION 'REFUND_FORBIDDEN' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 h:=encode(sha256(convert_to(jsonb_build_object('actor',uid,'op',op,'case',CASE WHEN op='create' THEN NULL ELSE cid END,'body',b-'detailsEncrypted')::text,'UTF8')),'hex');
 SELECT * INTO prior FROM subscription_refund_commands WHERE store_id=s AND request_id=(b->>'requestId')::uuid;
 IF prior.request_id IS NOT NULL THEN IF prior.request_hash<>h THEN RAISE EXCEPTION 'SOFTWARE_REFUND_REQUEST_CONFLICT' USING ERRCODE='P0026';END IF;RETURN prior.result_id;END IF;
 IF op='create' THEN
  q:=salon_software_refund_quote(s);
  IF q->>'hash' IS DISTINCT FROM b->>'previewHash' THEN RAISE EXCEPTION 'SOFTWARE_REFUND_PREVIEW_CHANGED' USING ERRCODE='P0026';END IF;
  IF b->>'merchantConfirmed' IS DISTINCT FROM 'true' OR COALESCE(length(b->>'consentEvidence'),0)<8 OR COALESCE(length(b->>'reason'),0)<8 THEN RAISE EXCEPTION 'SOFTWARE_REFUND_CONFIRMATION_REQUIRED' USING ERRCODE='P0026';END IF;
  INSERT INTO subscription_refund_cases VALUES(cid,s,(q->>'asOfDay')::date,(q->>'effectiveDay')::date,(q->>'throughSequence')::int,(q->>'amountFen')::bigint,q->>'calculationVersion',q->>'hash',q,b->>'reason',b->>'consentEvidence',uid,clock_timestamp());
  FOR part IN SELECT * FROM jsonb_array_elements(q->'parts') LOOP
   INSERT INTO subscription_refund_parts VALUES(s,cid,(part->>'periodId')::uuid,(part->>'startDay')::date,(part->>'endDay')::date,(part->>'effectiveEndDay')::date,(part->>'totalDays')::int,(part->>'unusedDays')::int,(part->>'amountFen')::bigint,(part->>'refundFen')::bigint);
  END LOOP;
 ELSE
  SELECT * INTO c FROM subscription_refund_cases WHERE store_id=s AND id=cid;
  IF c.id IS NULL THEN RAISE EXCEPTION 'SOFTWARE_REFUND_NOT_FOUND' USING ERRCODE='P0026';END IF;
  SELECT COALESCE(max(version),1) INTO v FROM subscription_refund_events WHERE case_id=cid;
  IF EXISTS(SELECT 1 FROM subscription_refund_payments WHERE case_id=cid) OR c.amount_fen=0 THEN RAISE EXCEPTION 'SOFTWARE_REFUND_FINISHED' USING ERRCODE='P0026';END IF;
  IF v IS DISTINCT FROM (b->>'expectedVersion')::int THEN RAISE EXCEPTION 'SOFTWARE_REFUND_VERSION_CHANGED' USING ERRCODE='P0026';END IF;
  IF op='note' THEN
   IF b->>'status' NOT IN ('processing','unknown','failed') OR COALESCE(length(b->>'message'),0)<8 THEN RAISE EXCEPTION 'SOFTWARE_REFUND_INVALID_NOTE' USING ERRCODE='P0026';END IF;
   INSERT INTO subscription_refund_events VALUES(gen_random_uuid(),s,cid,v+1,b->>'status',b->>'message',NULL,uid,clock_timestamp());
  ELSIF op='payment' THEN
   at:=(b->>'returnedAt')::timestamptz;
   IF b->>'fundsReturned' IS DISTINCT FROM 'true' OR b->>'recipientVerified' IS DISTINCT FROM 'true' OR (b->>'amountFen')::bigint IS DISTINCT FROM c.amount_fen OR at IS NULL OR at<c.created_at OR at>clock_timestamp() OR COALESCE(length(b->>'transferReference'),0)<4 OR COALESCE(length(b->>'proofReference'),0)<8 OR COALESCE(length(b->>'recipientName'),0)<2 OR COALESCE(length(b->>'recipientAccount'),0)<4 OR COALESCE(length(b->>'evidence'),0)<8 OR COALESCE(length(b->>'invoiceEvidence'),0)<8 OR COALESCE(length(b->>'detailsEncrypted'),0)<40 THEN RAISE EXCEPTION 'SOFTWARE_REFUND_PAYMENT_INVALID' USING ERRCODE='P0026';END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(b->>'accountId',24));
   SELECT jsonb_build_object('id',a.id,'version',v.version,'payeeName',a.payee_name,'method',a.method,'reference',a.reference,'active',v.active) INTO account FROM subscription_accounts a JOIN subscription_account_versions v ON v.account_id=a.id WHERE a.id=(b->>'accountId')::uuid AND v.version=(b->>'accountVersion')::int;
   IF account IS NULL THEN RAISE EXCEPTION 'SOFTWARE_REFUND_ACCOUNT_INVALID' USING ERRCODE='P0026';END IF;
   IF EXISTS(SELECT 1 FROM subscription_refund_payments WHERE account_id=(b->>'accountId')::uuid AND reference_hash=encode(sha256(convert_to(btrim(b->>'transferReference'),'UTF8')),'hex')) THEN RAISE EXCEPTION 'SOFTWARE_REFUND_REFERENCE_USED' USING ERRCODE='P0026';END IF;
   pid:=gen_random_uuid();INSERT INTO subscription_refund_payments VALUES(pid,s,cid,c.amount_fen,(b->>'accountId')::uuid,(b->>'accountVersion')::int,account,encode(sha256(convert_to(btrim(b->>'transferReference'),'UTF8')),'hex'),at,b->>'detailsEncrypted',uid,clock_timestamp());
   INSERT INTO subscription_refund_events VALUES(gen_random_uuid(),s,cid,v+1,'completed','平台核验原付款权利人、实际退妥及发票处理凭证后登记',pid,uid,clock_timestamp());
  ELSE RAISE EXCEPTION 'SOFTWARE_REFUND_INVALID_ACTION' USING ERRCODE='P0026';END IF;
 END IF;
 INSERT INTO subscription_refund_commands VALUES(s,(b->>'requestId')::uuid,h,op,cid,uid);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'subscription_refund.'||op,cid);
 RETURN cid;
END $$;
REVOKE ALL ON FUNCTION salon_software_refund_command(uuid,uuid,text,jsonb) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_software_refund_command(uuid,uuid,text,jsonb) TO salon_runtime;

-- Same original paid cycles; overlap checks use their effective, retained coverage.
CREATE OR REPLACE FUNCTION check_subscription_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s uuid:=NEW.store_id;BEGIN
 IF EXISTS(SELECT 1 FROM subscription_effective_periods a JOIN subscription_effective_periods b ON a.store_id=b.store_id AND a.id<b.id AND daterange(a.start_day,a.end_day,'[)')&&daterange(b.start_day,b.end_day,'[)') WHERE a.store_id=s)
 OR EXISTS(SELECT 1 FROM subscription_orders o WHERE o.store_id=s AND ((SELECT count(*) FROM subscription_periods p WHERE p.order_id=o.id AND p.kind='paid')<>o.years
 OR EXISTS(SELECT 1 FROM subscription_periods p WHERE p.order_id=o.id AND p.kind='paid' AND(p.ordinal>o.years OR p.start_day<>(o.start_day+make_interval(years=>p.ordinal-1))::date OR p.end_day<>(o.start_day+make_interval(years=>p.ordinal))::date))
 OR o.end_day<>(o.start_day+make_interval(years=>o.years))::date))
 OR EXISTS(SELECT 1 FROM subscription_periods p WHERE p.store_id=s AND p.kind='trial' AND EXISTS(SELECT 1 FROM subscription_periods q WHERE q.store_id=s AND q.kind='paid' AND q.sequence<p.sequence))
 OR EXISTS(SELECT 1 FROM subscription_periods p WHERE p.store_id=s AND p.kind='extension' AND(NOT EXISTS(SELECT 1 FROM subscription_periods q WHERE q.store_id=s AND q.kind='trial') OR EXISTS(SELECT 1 FROM subscription_periods q WHERE q.store_id=s AND q.kind='paid' AND q.sequence<p.sequence)))
 OR EXISTS(SELECT 1 FROM subscription_periods p WHERE p.store_id=s AND p.kind IN ('extension','gift') GROUP BY kind,order_id HAVING sum(end_day-start_day)>90)
 THEN RAISE EXCEPTION 'SUBSCRIPTION_BUNDLE_INVALID' USING ERRCODE='23514';END IF;RETURN NULL;
END $$;
CREATE FUNCTION guard_subscription_refunded_gift() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NEW.kind='gift' AND EXISTS(SELECT 1 FROM subscription_refund_parts r JOIN subscription_periods p ON p.id=r.period_id WHERE p.store_id=NEW.store_id AND p.order_id=NEW.order_id) THEN RAISE EXCEPTION 'SOFTWARE_REFUND_SOURCE_TERMINATED' USING ERRCODE='P0026';END IF;RETURN NEW;
END $$;
CREATE TRIGGER subscription_refunded_gift BEFORE INSERT ON subscription_periods FOR EACH ROW EXECUTE FUNCTION guard_subscription_refunded_gift();
REVOKE ALL ON FUNCTION guard_subscription_refunded_gift() FROM PUBLIC;

CREATE OR REPLACE FUNCTION salon_subscription_phase(s uuid,day date) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE current_period subscription_periods;tail subscription_periods;has_paid boolean;cut date;BEGIN
 SELECT * INTO current_period FROM subscription_effective_periods WHERE store_id=s AND start_day<=day AND day<end_day ORDER BY sequence DESC LIMIT 1;
 IF current_period.id IS NOT NULL THEN RETURN jsonb_build_object('phase',current_period.kind,'endDay',current_period.end_day,'graceEndDay',NULL);END IF;
 SELECT effective_day INTO cut FROM subscription_refund_cases t WHERE store_id=s AND effective_day<=day AND NOT EXISTS(SELECT 1 FROM subscription_effective_periods p WHERE p.store_id=s AND p.sequence>t.through_sequence AND p.start_day<=day) ORDER BY effective_day DESC LIMIT 1;
 IF cut IS NOT NULL THEN RETURN jsonb_build_object('phase','expired','endDay',cut,'graceEndDay',NULL);END IF;
 SELECT * INTO tail FROM subscription_effective_periods WHERE store_id=s AND end_day<=day ORDER BY end_day DESC,sequence DESC LIMIT 1;
 IF tail.id IS NULL THEN RETURN jsonb_build_object('phase','configuration','endDay',NULL,'graceEndDay',NULL);END IF;
 WITH RECURSIVE span AS(SELECT sequence,start_day,end_day,kind FROM subscription_effective_periods WHERE id=tail.id UNION ALL SELECT prev.sequence,prev.start_day,prev.end_day,prev.kind FROM subscription_effective_periods prev JOIN span n ON prev.sequence=n.sequence-1 AND prev.end_day=n.start_day WHERE prev.store_id=s)
 SELECT bool_or(kind='paid') INTO has_paid FROM span;
 RETURN jsonb_build_object('phase',CASE WHEN has_paid AND day<tail.end_day+30 THEN 'grace' ELSE 'expired' END,'endDay',tail.end_day,'graceEndDay',CASE WHEN has_paid THEN tail.end_day+30 ELSE NULL END);
END $$;
