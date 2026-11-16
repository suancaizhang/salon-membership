-- T27: shared operational cases. Financial corrections reference real counter-entries;
-- no operation here rewrites an original transaction or a customer's balance.
CREATE TABLE operation_calendar_versions(
 version int PRIMARY KEY CHECK(version>0),name text NOT NULL,weekdays int[] NOT NULL,overrides jsonb NOT NULL,evidence text NOT NULL,
 request_id uuid UNIQUE,request_hash text,created_by uuid REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays<@ARRAY[1,2,3,4,5,6,7]),CHECK(jsonb_typeof(overrides)='object')
);
INSERT INTO operation_calendar_versions(version,name,weekdays,overrides,evidence) VALUES(1,'试点周一至周五工作日历',ARRAY[1,2,3,4,5],'{}','默认周一至周五；平台须根据试点约定配置节假日和调休，不作为法定日历声明');
CREATE TABLE operation_cases(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),kind text NOT NULL CHECK(kind IN ('complaint','refund_exception','ledger_correction')),
 title text NOT NULL CHECK(length(title) BETWEEN 4 AND 100),description text NOT NULL CHECK(length(description) BETWEEN 8 AND 2000),
 source_kind text NOT NULL CHECK(source_kind IN ('none','order','lot','channel_refund','card_return','benefit_refund','cash_refund','opening_refund','software_refund')),source_id uuid,source_snapshot jsonb NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id),origin text NOT NULL CHECK(origin IN ('owner','customer','platform')),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 calendar_version int NOT NULL REFERENCES operation_calendar_versions(version),first_response_due_at timestamptz NOT NULL,first_responded_at timestamptz,
 owner_id uuid REFERENCES users(id),platform_user_id uuid REFERENCES platform_accounts(user_id),status text NOT NULL DEFAULT 'open',version int NOT NULL DEFAULT 1 CHECK(version>0),blocker text,
 UNIQUE(store_id,id),CHECK((source_kind='none')=(source_id IS NULL)),CHECK(status IN ('open','needs_materials','processing','unknown','insufficient_funds','rejected','resolved','cancelled')),
 CHECK(kind<>'ledger_correction' OR source_kind IN ('order','lot'))
);
CREATE TABLE operation_case_events(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid NOT NULL,case_id uuid NOT NULL,version int NOT NULL,kind text NOT NULL,message text NOT NULL,evidence text NOT NULL DEFAULT '',
 actor_id uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(case_id,version),FOREIGN KEY(store_id,case_id) REFERENCES operation_cases(store_id,id)
);
CREATE UNIQUE INDEX operation_case_first_escalation ON operation_case_events(case_id) WHERE kind='escalated';
CREATE TABLE operation_case_commands(store_id uuid NOT NULL,request_id uuid NOT NULL,request_hash text NOT NULL,case_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES users(id),PRIMARY KEY(store_id,request_id),FOREIGN KEY(store_id,case_id) REFERENCES operation_cases(store_id,id));
CREATE TABLE operation_case_files(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,filename text NOT NULL,mime text NOT NULL CHECK(mime IN ('image/png','image/jpeg','application/pdf')),size int NOT NULL CHECK(size BETWEEN 1 AND 524288),hash text NOT NULL,content_encrypted text NOT NULL,
 CHECK((mime='application/pdf' AND filename ~* '[.]pdf$') OR(mime='image/png' AND filename ~* '[.]png$') OR(mime='image/jpeg' AND filename ~* '[.]jpe?g$')),
 created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(case_id,hash),FOREIGN KEY(store_id,case_id) REFERENCES operation_cases(store_id,id)
);
CREATE TABLE compensation_records(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,payer text NOT NULL CHECK(payer IN ('store','platform')),kind text NOT NULL CHECK(kind IN ('cash','external','service')),
 amount_fen bigint NOT NULL CHECK(amount_fen>=0),reference_hash text NOT NULL,details_encrypted text NOT NULL,occurred_at timestamptz NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((kind='service')=(amount_fen=0)),FOREIGN KEY(store_id,case_id) REFERENCES operation_cases(store_id,id)
);
CREATE UNIQUE INDEX compensation_store_reference ON compensation_records(store_id,reference_hash) WHERE payer='store';
CREATE UNIQUE INDEX compensation_platform_reference ON compensation_records(reference_hash) WHERE payer='platform';
CREATE TABLE operation_case_corrections(
 case_id uuid PRIMARY KEY,store_id uuid NOT NULL,reversal_kind text NOT NULL,reversal_id uuid NOT NULL,replacement_id uuid NOT NULL,original_snapshot jsonb NOT NULL,reversal_snapshot jsonb NOT NULL,replacement_snapshot jsonb NOT NULL,
 message text NOT NULL,evidence text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,reversal_kind,reversal_id),UNIQUE(store_id,replacement_id),FOREIGN KEY(store_id,case_id) REFERENCES operation_cases(store_id,id)
);
CREATE TABLE operation_case_links(case_id uuid PRIMARY KEY,store_id uuid NOT NULL,source_kind text NOT NULL,source_id uuid NOT NULL,snapshot jsonb NOT NULL,evidence text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY(store_id,case_id) REFERENCES operation_cases(store_id,id));
CREATE INDEX operation_case_queue ON operation_cases(store_id,status,first_response_due_at,id);
CREATE FUNCTION salon_case_access(s uuid,cid uuid,manage boolean DEFAULT false) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM operation_cases c WHERE c.store_id=s AND c.id=cid AND (
 salon_store_access(s,true) IS TRUE OR salon_subscription_admin() IS TRUE
 OR(current_setting('app.client',true)='platform' AND c.platform_user_id=nullif(current_setting('app.user_id',true),'')::uuid AND EXISTS(SELECT 1 FROM platform_accounts p JOIN users u ON u.id=p.user_id WHERE p.user_id=c.platform_user_id AND p.role='support' AND u.status='active'))
 OR(NOT manage AND current_setting('app.client',true)='customer' AND c.origin='customer' AND c.created_by=nullif(current_setting('app.user_id',true),'')::uuid)))
$$;
REVOKE ALL ON FUNCTION salon_case_access(uuid,uuid,boolean) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_case_access(uuid,uuid,boolean) TO salon_runtime;
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['operation_cases','operation_case_events','operation_case_commands','operation_case_files','compensation_records','operation_case_corrections','operation_case_links'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY operation_case_read ON %I FOR SELECT USING(salon_case_access(store_id,%s))',t,CASE WHEN t='operation_cases' THEN 'id' ELSE 'case_id' END);
 EXECUTE format('GRANT SELECT ON %I TO salon_runtime',t);
END LOOP;END $$;
ALTER TABLE operation_calendar_versions ENABLE ROW LEVEL SECURITY;ALTER TABLE operation_calendar_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY operation_calendar_read ON operation_calendar_versions FOR SELECT USING(true);GRANT SELECT ON operation_calendar_versions TO salon_runtime;

CREATE FUNCTION salon_case_due(at timestamptz,ver int) RETURNS timestamptz LANGUAGE plpgsql STABLE STRICT SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE cal operation_calendar_versions;d date:=(at AT TIME ZONE 'Asia/Shanghai')::date;n int:=0;i int:=0;working boolean;BEGIN
 SELECT * INTO STRICT cal FROM operation_calendar_versions WHERE version=ver;
 WHILE n<2 LOOP d:=d+1;i:=i+1;IF i>750 THEN RAISE EXCEPTION 'invalid working calendar';END IF;
 working:=COALESCE((cal.overrides->>d::text)::boolean,extract(isodow FROM d)::int=ANY(cal.weekdays));IF working THEN n:=n+1;END IF;END LOOP;
 RETURN (d+1)::timestamp AT TIME ZONE 'Asia/Shanghai';
END $$;
REVOKE ALL ON FUNCTION salon_case_due(timestamptz,int) FROM PUBLIC;
CREATE FUNCTION salon_case_calendar_command(b jsonb) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE h text;old operation_calendar_versions;v int;days int[];ov jsonb;BEGIN
 IF salon_subscription_admin() IS NOT TRUE THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(92727001);h:=encode(sha256(convert_to(b::text,'UTF8')),'hex');
 SELECT * INTO old FROM operation_calendar_versions WHERE request_id=(b->>'requestId')::uuid;
 IF old.version IS NOT NULL THEN IF old.request_hash<>h OR old.created_by IS DISTINCT FROM nullif(current_setting('app.user_id',true),'')::uuid THEN RAISE EXCEPTION 'CASE_REQUEST_CONFLICT' USING ERRCODE='P0027';END IF;RETURN old.version;END IF;
 SELECT max(version) INTO v FROM operation_calendar_versions;
 IF v IS DISTINCT FROM (b->>'expectedVersion')::int THEN RAISE EXCEPTION 'CASE_VERSION_CHANGED' USING ERRCODE='P0027';END IF;
 SELECT array_agg(value::int) INTO days FROM jsonb_array_elements_text(b->'weekdays');
 SELECT COALESCE(jsonb_object_agg(x->>'day',(x->>'working')::boolean),'{}') INTO ov FROM jsonb_array_elements(b->'overrides') x;
 IF COALESCE(length(b->>'name'),0)<4 OR COALESCE(length(b->>'evidence'),0)<8 OR days IS NULL OR jsonb_array_length(b->'overrides')>370 THEN RAISE EXCEPTION 'CASE_INVALID_INPUT' USING ERRCODE='P0027';END IF;
 INSERT INTO operation_calendar_versions VALUES(v+1,b->>'name',days,ov,b->>'evidence',(b->>'requestId')::uuid,h,nullif(current_setting('app.user_id',true),'')::uuid,clock_timestamp());
 RETURN v+1; -- The immutable version itself retains actor, request, evidence and time.
END $$;
REVOKE ALL ON FUNCTION salon_case_calendar_command(jsonb) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_case_calendar_command(jsonb) TO salon_runtime;

-- Private, deliberately bounded source projection; no member contacts or raw proofs.
CREATE FUNCTION salon_case_source_raw(s uuid,k text,i uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m uuid;a bigint;g bigint;r bigint;n int;st text;blocked boolean:=false;oid uuid;lid uuid;BEGIN
 IF k='none' THEN RETURN jsonb_build_object('kind',k,'id',NULL,'state','not_applicable','blocked',false);END IF;
 IF NOT (CASE k WHEN 'order' THEN EXISTS(SELECT 1 FROM orders WHERE store_id=s AND id=i) WHEN 'lot' THEN EXISTS(SELECT 1 FROM benefit_lots WHERE store_id=s AND id=i) WHEN 'channel_refund' THEN EXISTS(SELECT 1 FROM channel_refund_cases WHERE store_id=s AND id=i) WHEN 'card_return' THEN EXISTS(SELECT 1 FROM card_return_cases WHERE store_id=s AND id=i) WHEN 'benefit_refund' THEN EXISTS(SELECT 1 FROM benefit_refund_requests WHERE store_id=s AND id=i) WHEN 'cash_refund' THEN EXISTS(SELECT 1 FROM cash_refund_requests WHERE store_id=s AND id=i) WHEN 'opening_refund' THEN EXISTS(SELECT 1 FROM opening_refund_reviews WHERE store_id=s AND id=i) WHEN 'software_refund' THEN EXISTS(SELECT 1 FROM subscription_refund_cases WHERE store_id=s AND id=i) ELSE false END) THEN RAISE EXCEPTION 'CASE_SOURCE_NOT_FOUND' USING ERRCODE='P0027';END IF;
 IF k='order' THEN
 SELECT member_id,total_fen,status INTO m,a,st FROM orders WHERE store_id=s AND id=i;oid:=i;
 blocked:=salon_root_unapplied(s,i) OR EXISTS(SELECT 1 FROM payment_attempts a WHERE a.store_id=s AND a.order_id=i AND (a.state IN ('pending','unknown','created') OR(a.state='review' AND NOT EXISTS(SELECT 1 FROM payment_fund_records f WHERE f.attempt_id=a.id AND salon_fund_outstanding(f.id)=0)))) OR EXISTS(SELECT 1 FROM channel_refund_cases f JOIN channel_refund_items x ON x.case_id=f.id WHERE f.store_id=s AND f.root_id=i AND (x.state<>'succeeded' OR x.application_state<>'applied')) OR EXISTS(SELECT 1 FROM cash_refund_requests f WHERE f.store_id=s AND f.order_id=i AND NOT EXISTS(SELECT 1 FROM cash_refunds x WHERE x.application_id=f.id)) OR EXISTS(SELECT 1 FROM benefit_refund_requests f JOIN stored_value_receipts x ON x.id=f.receipt_id WHERE f.store_id=s AND x.order_id=i AND NOT EXISTS(SELECT 1 FROM benefit_refund_results z WHERE z.id=f.id));
 ELSIF k='lot' THEN SELECT member_id,principal_fen,bonus_fen,remaining_principal_fen,remaining_uses,CASE WHEN return_closed_id IS NOT NULL THEN 'returned' ELSE 'active' END,return_lock_id IS NOT NULL INTO m,a,g,r,n,st,blocked FROM benefit_lots WHERE store_id=s AND id=i;lid:=i;blocked:=blocked OR EXISTS(SELECT 1 FROM card_return_cases f WHERE f.store_id=s AND f.lot_id=i AND salon_card_return_state(s,f.id) NOT IN ('completed','rejected','cancelled'));
 ELSIF k='channel_refund' THEN SELECT member_id,amount_fen,root_id INTO m,a,oid FROM channel_refund_cases WHERE store_id=s AND id=i;
 SELECT CASE WHEN count(*)>0 AND bool_and(state='succeeded' AND application_state='applied') THEN 'completed' WHEN bool_or(state='unknown') THEN 'unknown' ELSE 'pending' END INTO st FROM channel_refund_items WHERE store_id=s AND case_id=i;blocked:=st<>'completed';
 ELSIF k='card_return' THEN SELECT member_id,lot_id INTO m,lid FROM card_return_cases WHERE store_id=s AND id=i;
 SELECT kind INTO st FROM card_return_events WHERE store_id=s AND case_id=i ORDER BY created_at DESC,id DESC LIMIT 1;st:=COALESCE(st,'pending');SELECT amount_fen INTO a FROM card_return_receipts WHERE store_id=s AND case_id=i;IF a IS NOT NULL THEN st:='completed';END IF;blocked:=st NOT IN ('completed','rejected','cancelled');
 ELSIF k='benefit_refund' THEN SELECT f.member_id,x.principal_fen+x.bonus_fen,x.uses,x.outcome,r.order_id INTO m,a,n,st,oid FROM benefit_refund_requests f JOIN stored_value_receipts r ON r.id=f.receipt_id LEFT JOIN benefit_refund_results x ON x.id=f.id WHERE f.store_id=s AND f.id=i;st:=COALESCE(st,'pending');blocked:=st NOT IN ('completed','cancelled');
 ELSIF k='cash_refund' THEN SELECT o.member_id,x.amount_fen,CASE WHEN x.id IS NULL THEN 'pending' ELSE 'completed' END,f.order_id INTO m,a,st,oid FROM cash_refund_requests f JOIN orders o ON o.id=f.order_id LEFT JOIN cash_refunds x ON x.application_id=f.id WHERE f.store_id=s AND f.id=i;blocked:=st<>'completed';
 ELSIF k='opening_refund' THEN SELECT member_id,lot_id,'pending' INTO m,lid,st FROM opening_refund_reviews WHERE store_id=s AND id=i;blocked:=NOT EXISTS(SELECT 1 FROM card_return_receipts WHERE store_id=s AND lot_id=lid);IF NOT blocked THEN st:='completed';END IF;
 ELSIF k='software_refund' THEN SELECT amount_fen,CASE WHEN amount_fen=0 OR EXISTS(SELECT 1 FROM subscription_refund_payments p WHERE p.case_id=c.id) THEN 'completed' ELSE 'pending' END INTO a,st FROM subscription_refund_cases c WHERE store_id=s AND id=i;blocked:=st<>'completed';
 ELSE RAISE EXCEPTION 'CASE_SOURCE_NOT_FOUND' USING ERRCODE='P0027';END IF;
 IF (k='channel_refund' AND NOT EXISTS(SELECT 1 FROM channel_refund_cases WHERE store_id=s AND id=i)) OR st IS NULL THEN RAISE EXCEPTION 'CASE_SOURCE_NOT_FOUND' USING ERRCODE='P0027';END IF;
 RETURN jsonb_strip_nulls(jsonb_build_object('kind',k,'id',i,'memberId',m,'state',st,'blocked',COALESCE(blocked,true),'amountFen',a::text,'bonusFen',g::text,'remainingFen',r::text,'uses',n,'orderId',oid,'lotId',lid));
END $$;
REVOKE ALL ON FUNCTION salon_case_source_raw(uuid,text,uuid) FROM PUBLIC;
CREATE FUNCTION salon_case_source(s uuid,cid uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c operation_cases;q jsonb;l operation_case_links;BEGIN
 IF salon_case_access(s,cid) IS NOT TRUE THEN RAISE EXCEPTION 'CASE_NOT_FOUND' USING ERRCODE='P0027';END IF;
 SELECT * INTO c FROM operation_cases WHERE store_id=s AND id=cid;SELECT * INTO l FROM operation_case_links WHERE case_id=cid;
 IF c.source_kind='none' THEN q:=salon_case_source_raw(s,COALESCE(l.source_kind,c.source_kind),COALESCE(l.source_id,c.source_id));
 ELSE q:=salon_case_source_raw(s,c.source_kind,c.source_id);IF l.case_id IS NOT NULL THEN q:=q||jsonb_build_object('resolutionProof',salon_case_source_raw(s,l.source_kind,l.source_id));END IF;END IF;
 IF current_setting('app.client',true)='customer' AND q->>'memberId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM member_bindings WHERE store_id=s AND member_id=(q->>'memberId')::uuid AND customer_id=c.created_by AND revoked_at IS NULL) THEN RETURN jsonb_build_object('kind',q->>'kind','id',q->>'id','state','identity_review','blocked',true);END IF;RETURN q;
END $$;
REVOKE ALL ON FUNCTION salon_case_source(uuid,uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_case_source(uuid,uuid) TO salon_runtime;

CREATE FUNCTION salon_case_escalate(s uuid DEFAULT NULL) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c operation_cases;n int:=0;BEGIN
 FOR c IN SELECT * FROM operation_cases x WHERE (s IS NULL OR x.store_id=s) AND x.first_responded_at IS NULL AND x.first_response_due_at<=statement_timestamp() AND x.status NOT IN ('resolved','rejected','cancelled') AND salon_case_access(x.store_id,x.id,true) IS TRUE AND NOT EXISTS(SELECT 1 FROM operation_case_events e WHERE e.case_id=x.id AND e.kind='escalated') ORDER BY x.store_id,x.id LOOP
 PERFORM pg_advisory_xact_lock(hashtextextended(c.store_id::text,2));
 SELECT * INTO c FROM operation_cases WHERE id=c.id;
 IF c.status IN ('resolved','rejected','cancelled') OR c.first_responded_at IS NOT NULL OR EXISTS(SELECT 1 FROM operation_case_events WHERE case_id=c.id AND kind='escalated') THEN CONTINUE;END IF;
 UPDATE operation_cases SET version=version+1 WHERE id=c.id RETURNING * INTO c;
 INSERT INTO operation_case_events(store_id,case_id,version,kind,message,actor_id) VALUES(c.store_id,c.id,c.version,'escalated','超过原工作日历两工作日首响目标，升级平台联系店主；不代表退款完成',nullif(current_setting('app.user_id',true),'')::uuid);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),c.store_id,nullif(current_setting('app.user_id',true),'')::uuid,'operation_case.escalated',c.id);n:=n+1;
 END LOOP;RETURN n;
END $$;
REVOKE ALL ON FUNCTION salon_case_escalate(uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_case_escalate(uuid) TO salon_runtime;

CREATE FUNCTION salon_case_command(s uuid,cid uuid,op text,b jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;owner boolean:=salon_store_access(s,true) IS TRUE;admin boolean:=salon_subscription_admin() IS TRUE;customer boolean:=current_setting('app.client',true)='customer';
 c operation_cases;prior operation_case_commands;h text;q jsonb;rev jsonb;rep jsonb;v int;who uuid;st text;msg text;ev text;newblock text;oldat timestamptz;at timestamptz:=clock_timestamp();
BEGIN
 IF uid IS NULL OR op IS NULL OR op NOT IN ('create','event','assign','file','compensation','correction','link') THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF op='create' THEN
 IF NOT owner AND NOT admin AND NOT(customer AND EXISTS(SELECT 1 FROM customer_store_entries WHERE store_id=s AND user_id=uid)) THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 ELSE IF salon_case_access(s,cid) IS NOT TRUE THEN RAISE EXCEPTION 'CASE_NOT_FOUND' USING ERRCODE='P0027';END IF;END IF;
 h:=encode(sha256(convert_to(jsonb_build_object('actor',uid,'op',op,'case',CASE WHEN op='create' THEN NULL ELSE cid END,'body',b-'encrypted')::text,'UTF8')),'hex');
 SELECT * INTO prior FROM operation_case_commands WHERE store_id=s AND request_id=(b->>'requestId')::uuid;
 IF prior.request_id IS NOT NULL THEN IF prior.request_hash<>h THEN RAISE EXCEPTION 'CASE_REQUEST_CONFLICT' USING ERRCODE='P0027';END IF;IF salon_case_access(s,prior.case_id) IS NOT TRUE THEN RAISE EXCEPTION 'CASE_NOT_FOUND' USING ERRCODE='P0027';END IF;RETURN prior.case_id;END IF;
 IF op='create' THEN
 q:=salon_case_source_raw(s,b->>'sourceKind',(b->>'sourceId')::uuid);
 IF customer AND b->>'sourceKind'<>'none' AND(q->>'memberId' IS NULL OR NOT EXISTS(SELECT 1 FROM member_bindings WHERE store_id=s AND member_id=(q->>'memberId')::uuid AND customer_id=uid AND revoked_at IS NULL) OR EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=(q->>'memberId')::uuid AND released_at IS NULL)) THEN RAISE EXCEPTION 'CASE_SOURCE_NOT_FOUND' USING ERRCODE='P0027';END IF;
 IF COALESCE(length(b->>'description'),0)<8 OR COALESCE(length(b->>'title'),0)<4 THEN RAISE EXCEPTION 'CASE_INVALID_INPUT' USING ERRCODE='P0027';END IF;
 SELECT max(version) INTO v FROM operation_calendar_versions;SELECT user_id INTO who FROM store_staff WHERE store_id=s AND role='owner' AND status='active' ORDER BY user_id LIMIT 1;
 INSERT INTO operation_cases(id,store_id,kind,title,description,source_kind,source_id,source_snapshot,created_by,origin,calendar_version,first_response_due_at,owner_id) VALUES(cid,s,b->>'kind',b->>'title',b->>'description',b->>'sourceKind',(b->>'sourceId')::uuid,q,uid,CASE WHEN owner THEN 'owner' WHEN admin THEN 'platform' ELSE 'customer' END,v,salon_case_due(at,v),who);
 INSERT INTO operation_case_events(store_id,case_id,version,kind,message,actor_id) VALUES(s,cid,1,'created',b->>'description',uid);
 ELSE
 SELECT * INTO c FROM operation_cases WHERE store_id=s AND id=cid;
 IF c.version IS DISTINCT FROM (b->>'expectedVersion')::int THEN RAISE EXCEPTION 'CASE_VERSION_CHANGED' USING ERRCODE='P0027';END IF;
 IF op IN ('assign','compensation','correction','link') AND NOT owner AND NOT admin THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF c.status IN ('resolved','rejected','cancelled') AND NOT(op='event' AND b->>'action'='reopen' AND(owner OR admin OR customer)) THEN RAISE EXCEPTION 'CASE_CLOSED' USING ERRCODE='P0027';END IF;
 st:=c.status;msg:=COALESCE(b->>'message',b->>'description','');ev:=COALESCE(b->>'evidence','');newblock:=c.blocker;
 IF op='event' THEN
 IF customer AND b->>'action' NOT IN ('supplement','withdraw','reopen') THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF NOT owner AND NOT admin AND NOT customer AND b->>'action' NOT IN ('reply','supplement','needs_materials','processing','unknown','insufficient_funds') THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF COALESCE(length(msg),0)<8 OR b->>'action' IS NULL OR b->>'action' NOT IN ('reply','supplement','needs_materials','processing','unknown','insufficient_funds','reject','resolve','withdraw','reopen') THEN RAISE EXCEPTION 'CASE_INVALID_INPUT' USING ERRCODE='P0027';END IF;
 IF b->>'action' IN ('unknown','insufficient_funds') THEN newblock:=b->>'action';st:=newblock;
 ELSIF b->>'action' IN ('needs_materials','processing') THEN st:=b->>'action';
 ELSIF b->>'action'='reopen' THEN st:='open';
 ELSIF b->>'action' IN ('reject','resolve','withdraw') THEN
 q:=salon_case_source(s,cid);rev:=COALESCE(q->'resolutionProof',q);
 IF (q->>'blocked')::boolean OR(c.blocker IS NOT NULL AND(rev->>'kind' NOT IN ('channel_refund','card_return','benefit_refund','cash_refund','software_refund','opening_refund') OR rev->>'state' IS DISTINCT FROM 'completed')) THEN RAISE EXCEPTION 'CASE_UNRESOLVED_FUNDS' USING ERRCODE='P0027';END IF;
 IF b->>'action'='withdraw' THEN IF NOT customer OR q->>'kind'<>'none' THEN RAISE EXCEPTION 'CASE_UNRESOLVED_FUNDS' USING ERRCODE='P0027';END IF;st:='cancelled';
 ELSE
 IF NOT owner AND NOT admin THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 IF c.first_responded_at IS NULL OR length(ev)<8 THEN RAISE EXCEPTION 'CASE_RESPONSE_REQUIRED' USING ERRCODE='P0027';END IF;
 IF c.kind='ledger_correction' AND b->>'action'='resolve' AND NOT EXISTS(SELECT 1 FROM operation_case_corrections WHERE case_id=cid) THEN RAISE EXCEPTION 'CASE_CORRECTION_REQUIRED' USING ERRCODE='P0027';END IF;
 st:=CASE WHEN b->>'action'='reject' THEN 'rejected' ELSE 'resolved' END;END IF;newblock:=NULL;
 END IF;
 IF b->>'action'='reply' AND owner THEN UPDATE operation_cases SET first_responded_at=COALESCE(first_responded_at,at) WHERE id=cid;END IF;
 ELSIF op='link' THEN
 IF b->>'sourceKind'='none' OR EXISTS(SELECT 1 FROM operation_case_links WHERE case_id=cid) OR b->>'rightsVerified' IS DISTINCT FROM 'true' OR length(msg)<8 OR length(ev)<8 THEN RAISE EXCEPTION 'CASE_INVALID_INPUT' USING ERRCODE='P0027';END IF;
 q:=salon_case_source_raw(s,b->>'sourceKind',(b->>'sourceId')::uuid);
 IF c.source_kind<>'none' THEN
 rev:=salon_case_source_raw(s,c.source_kind,c.source_id);
 IF q->>'kind' NOT IN ('channel_refund','card_return','benefit_refund','cash_refund','software_refund') OR q->>'state' IS DISTINCT FROM 'completed' OR c.source_kind NOT IN ('order','lot','opening_refund') OR(c.source_kind='order' AND q->>'orderId' IS DISTINCT FROM c.source_id::text) OR(c.source_kind IN ('lot','opening_refund') AND q->>'lotId' IS DISTINCT FROM COALESCE(rev->>'lotId',c.source_id::text)) THEN RAISE EXCEPTION 'CASE_INVALID_INPUT' USING ERRCODE='P0027';END IF;
 END IF;
 IF c.origin='customer' AND q->>'memberId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM member_bindings WHERE store_id=s AND member_id=(q->>'memberId')::uuid AND customer_id=c.created_by AND revoked_at IS NULL) THEN RAISE EXCEPTION 'CASE_SOURCE_NOT_FOUND' USING ERRCODE='P0027';END IF;
 INSERT INTO operation_case_links VALUES(cid,s,b->>'sourceKind',(b->>'sourceId')::uuid,q,ev,uid,at);
 ELSIF op='assign' THEN
 IF NOT admin THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 who:=(b->>'platformUserId')::uuid;IF NOT EXISTS(SELECT 1 FROM platform_accounts p JOIN users u ON u.id=p.user_id WHERE p.user_id=who AND u.status='active') OR length(msg)<8 THEN RAISE EXCEPTION 'CASE_INVALID_INPUT' USING ERRCODE='P0027';END IF;
 UPDATE operation_cases SET platform_user_id=who WHERE id=cid;
 ELSIF op='file' THEN
 IF COALESCE(length(b->>'encrypted'),0)<40 OR (b->>'size')::int NOT BETWEEN 1 AND 524288 OR COALESCE(length(b->>'hash'),0)<>64 OR EXISTS(SELECT 1 FROM operation_case_files WHERE case_id=cid AND hash=b->>'hash') OR (SELECT count(*) FROM operation_case_files WHERE case_id=cid)>=8 THEN RAISE EXCEPTION 'CASE_FILE_INVALID' USING ERRCODE='P0027';END IF;
 INSERT INTO operation_case_files VALUES(gen_random_uuid(),s,cid,b->>'filename',b->>'mime',(b->>'size')::int,b->>'hash',b->>'encrypted',uid,at);msg:='补充案件文件：'||(b->>'filename');
 ELSIF op='compensation' THEN
 IF (b->>'payer'='store' AND NOT owner) OR(b->>'payer'='platform' AND NOT admin) OR b->>'actualDelivered' IS DISTINCT FROM 'true' OR COALESCE(length(b->>'encrypted'),0)<40 OR COALESCE(length(b->>'evidence'),0)<8 OR (b->>'occurredAt')::timestamptz>at OR(b->>'occurredAt')::timestamptz<c.created_at THEN RAISE EXCEPTION 'CASE_COMPENSATION_INVALID' USING ERRCODE='P0027';END IF;
 IF b->>'kind'='service' AND salon_store_policy(s)->>'mode' NOT IN ('normal','fulfillment') THEN RAISE EXCEPTION 'OPERATION_SERVICE_BLOCKED' USING ERRCODE='P0025';END IF;
 BEGIN INSERT INTO compensation_records VALUES(gen_random_uuid(),s,cid,b->>'payer',b->>'kind',(b->>'amountFen')::bigint,encode(sha256(convert_to(btrim(b->>'reference'),'UTF8')),'hex'),b->>'encrypted',(b->>'occurredAt')::timestamptz,uid,at);
 EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'CASE_REFERENCE_USED' USING ERRCODE='P0027';END;
 msg:='已核验实际补偿，单独留证；不代替原退款，不改变原本金、赠额或次数';
 ELSIF op='correction' THEN
 IF NOT owner OR c.kind<>'ledger_correction' OR b->>'rightsVerified' IS DISTINCT FROM 'true' OR length(msg)<8 OR length(ev)<8 THEN RAISE EXCEPTION 'CASE_FORBIDDEN' USING ERRCODE='42501';END IF;
 q:=salon_case_source_raw(s,c.source_kind,c.source_id);rev:=salon_case_source_raw(s,b->>'reversalKind',(b->>'reversalId')::uuid);rep:=salon_case_source_raw(s,c.source_kind,(b->>'replacementId')::uuid);
 IF (rev->>'blocked')::boolean OR rev->>'state'<>'completed' OR(rep->>'blocked')::boolean OR (q->>'memberId') IS DISTINCT FROM(rep->>'memberId') OR c.source_id=(b->>'replacementId')::uuid OR EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=(q->>'memberId')::uuid AND released_at IS NULL) THEN RAISE EXCEPTION 'CASE_CORRECTION_INVALID' USING ERRCODE='P0027';END IF;
 IF c.source_kind='order' THEN
 IF rev->>'orderId' IS DISTINCT FROM c.source_id::text OR rep->>'state'<>'completed' OR salon_store_policy(s)->>'mode' NOT IN ('normal','fulfillment') THEN RAISE EXCEPTION 'CASE_CORRECTION_INVALID' USING ERRCODE='P0027';END IF;
 IF b->>'reversalKind'='benefit_refund' THEN
 IF NOT EXISTS(SELECT 1 FROM benefit_refund_requests f JOIN benefit_refund_results x ON x.id=f.id JOIN stored_value_receipts r ON r.id=f.receipt_id JOIN stored_value_plans p ON p.id=r.id WHERE f.store_id=s AND f.id=(b->>'reversalId')::uuid AND r.order_id=c.source_id AND ((r.benefit_kind='stored_value' AND x.principal_fen+x.bonus_fen=r.principal_fen+r.bonus_fen) OR(r.benefit_kind='punch_card' AND x.uses=(p.snapshot->'card'->>'uses')::int))) THEN RAISE EXCEPTION 'CASE_CORRECTION_INVALID' USING ERRCODE='P0027';END IF;
 ELSIF b->>'reversalKind' NOT IN ('cash_refund','channel_refund') OR (rev->>'amountFen')::bigint IS DISTINCT FROM (q->>'amountFen')::bigint THEN RAISE EXCEPTION 'CASE_CORRECTION_INVALID' USING ERRCODE='P0027';END IF;
 SELECT completed_at INTO oldat FROM orders WHERE store_id=s AND id=(b->>'replacementId')::uuid;
 IF EXISTS(SELECT 1 FROM cash_refund_requests WHERE store_id=s AND order_id=(b->>'replacementId')::uuid) OR EXISTS(SELECT 1 FROM benefit_refund_requests f JOIN stored_value_receipts r ON r.id=f.receipt_id WHERE f.store_id=s AND r.order_id=(b->>'replacementId')::uuid) OR EXISTS(SELECT 1 FROM channel_refund_cases WHERE store_id=s AND root_id=(b->>'replacementId')::uuid) THEN RAISE EXCEPTION 'CASE_CORRECTION_INVALID' USING ERRCODE='P0027';END IF;
 ELSE
 IF b->>'reversalKind'<>'card_return' OR rev->>'lotId' IS DISTINCT FROM c.source_id::text OR q->>'state'<>'returned' OR rep->>'state'<>'active' OR salon_store_policy(s)->>'mode'<>'normal' THEN RAISE EXCEPTION 'CASE_CORRECTION_INVALID' USING ERRCODE='P0027';END IF;
 SELECT issued_at INTO oldat FROM benefit_lots WHERE store_id=s AND id=(b->>'replacementId')::uuid;
 END IF;
 IF oldat IS NULL OR oldat<c.created_at THEN RAISE EXCEPTION 'CASE_CORRECTION_INVALID' USING ERRCODE='P0027';END IF;
 BEGIN INSERT INTO operation_case_corrections VALUES(cid,s,b->>'reversalKind',(b->>'reversalId')::uuid,(b->>'replacementId')::uuid,c.source_snapshot,rev,rep,msg,ev,uid,at);
 EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'CASE_CORRECTION_USED' USING ERRCODE='P0027';END;
 END IF;
 UPDATE operation_cases SET version=version+1,status=st,blocker=newblock WHERE id=cid RETURNING * INTO c;
 INSERT INTO operation_case_events(store_id,case_id,version,kind,message,evidence,actor_id) VALUES(s,cid,c.version,CASE WHEN op='event' THEN b->>'action' ELSE op END,msg,ev,uid);
 END IF;
 INSERT INTO operation_case_commands VALUES(s,(b->>'requestId')::uuid,h,cid,uid);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'operation_case.'||op,cid);RETURN cid;
END $$;
REVOKE ALL ON FUNCTION salon_case_command(uuid,uuid,text,jsonb) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_case_command(uuid,uuid,text,jsonb) TO salon_runtime;
