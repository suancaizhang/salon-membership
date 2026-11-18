CREATE TABLE pilot_programs(
 store_id uuid PRIMARY KEY REFERENCES stores(id),id uuid NOT NULL UNIQUE,
 environment text NOT NULL CHECK(environment IN ('sandbox','live')),version int NOT NULL CHECK(version>0),
 state text NOT NULL CHECK(state IN ('preparing','observing','paused','rehearsal_passed','accepted','stopped')),
 support_encrypted text NOT NULL,
 owner_confirmed_by uuid REFERENCES users(id),start_day date,end_day date,
 created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,
 CHECK((start_day IS NULL)=(end_day IS NULL)),CHECK(end_day IS NULL OR end_day BETWEEN start_day+13 AND start_day+179),
 CHECK(state<>'accepted' OR environment='live'),CHECK(state<>'rehearsal_passed' OR environment='sandbox')
);
CREATE TABLE pilot_evidence(id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES pilot_programs(store_id),code text NOT NULL CHECK(code IN ('E01','E02','E03','E04','E05','E06','E07','imports','full-flow','recovery','permissions','devices')),version int NOT NULL,valid_through date NOT NULL,content_encrypted text NOT NULL,submitted_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,UNIQUE(store_id,version));
CREATE TABLE pilot_reviews(id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES pilot_programs(store_id),evidence_id uuid UNIQUE NOT NULL REFERENCES pilot_evidence(id),outcome text NOT NULL CHECK(outcome IN ('verified','rejected')),content_encrypted text NOT NULL,reviewed_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL);
CREATE TABLE pilot_order_facts(id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES pilot_programs(store_id),order_id uuid NOT NULL,version int NOT NULL,classification text NOT NULL CHECK(classification IN ('business','training')),content_encrypted text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id),UNIQUE(store_id,version));
CREATE INDEX pilot_order_latest ON pilot_order_facts(store_id,order_id,version DESC);
CREATE TABLE pilot_day_reports(id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES pilot_programs(store_id),day date NOT NULL,version int NOT NULL,actual_total int NOT NULL CHECK(actual_total BETWEEN 0 AND 10000),stats jsonb NOT NULL,owner_independent boolean NOT NULL,cashier_independent boolean NOT NULL,platform_minutes int NOT NULL CHECK(platform_minutes BETWEEN 0 AND 1440),support_minutes int NOT NULL CHECK(support_minutes BETWEEN 0 AND 1440),cost_fen bigint NOT NULL CHECK(cost_fen BETWEEN 0 AND 9999999999),content_encrypted text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,UNIQUE(store_id,version));
CREATE INDEX pilot_day_latest ON pilot_day_reports(store_id,day,version DESC);
CREATE TABLE pilot_issues(id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES pilot_programs(store_id),title text NOT NULL,severity text NOT NULL CHECK(severity IN ('blocking','note')),created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL);
CREATE TABLE pilot_issue_events(id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES pilot_programs(store_id),issue_id uuid NOT NULL REFERENCES pilot_issues(id),version int NOT NULL,status text NOT NULL CHECK(status IN ('open','resolved')),content_encrypted text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,UNIQUE(store_id,version));
CREATE TABLE pilot_commercial(id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES pilot_programs(store_id),order_id uuid NOT NULL,version int NOT NULL,quote_fen bigint NOT NULL CHECK(quote_fen=69900),paid_by_owner boolean NOT NULL CHECK(paid_by_owner),content_encrypted text NOT NULL,confirmed_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,FOREIGN KEY(store_id,order_id) REFERENCES subscription_orders(store_id,id),UNIQUE(store_id,version));
CREATE TABLE pilot_commands(store_id uuid NOT NULL REFERENCES pilot_programs(store_id),request_id uuid NOT NULL,request_hash text NOT NULL,actor_id uuid NOT NULL REFERENCES users(id),op text NOT NULL,result_id uuid NOT NULL,PRIMARY KEY(store_id,request_id));
CREATE TABLE pilot_events(id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES pilot_programs(store_id),version int NOT NULL,kind text NOT NULL,content_encrypted text NOT NULL,snapshot jsonb NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,UNIQUE(store_id,version));

CREATE FUNCTION salon_pilot_access(s uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_store_access(s,true) OR salon_subscription_admin() $$;
DO $$DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['pilot_programs','pilot_evidence','pilot_reviews','pilot_order_facts','pilot_day_reports','pilot_issues','pilot_issue_events','pilot_commercial','pilot_commands','pilot_events'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY pilot_read ON %I FOR SELECT USING(salon_pilot_access(store_id))',t);EXECUTE format('GRANT SELECT ON %I TO salon_runtime',t);
  IF t<>'pilot_programs' THEN EXECUTE format('CREATE TRIGGER pilot_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION salon_transfer_immutable()',t);END IF;
 END LOOP;
END $$;

-- Internal statistics never return contacts. Classification and eligibility are separate.
CREATE FUNCTION salon_pilot_orders_internal(s uuid,d date) RETURNS TABLE(id uuid,member_id uuid,member_no text,amount_fen bigint,day date,eligible boolean,reason text,classification text,fact_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT o.id,o.member_id,m.member_no,o.total_fen,(o.service_occurred_at AT TIME ZONE 'Asia/Shanghai')::date,
  NOT(simulated OR reversed),CASE WHEN simulated THEN '模拟资金，不计业务样本' WHEN reversed THEN '已有消费恢复、撤销或渠道退款，不计样本' ELSE '' END,f.classification,f.id
 FROM orders o JOIN members m ON m.store_id=o.store_id AND m.id=o.member_id
 LEFT JOIN LATERAL(SELECT x.id,x.classification FROM pilot_order_facts x WHERE x.store_id=s AND x.order_id=o.id ORDER BY version DESC LIMIT 1) f ON true
 CROSS JOIN LATERAL(SELECT
  EXISTS(SELECT 1 FROM payment_attempts a WHERE a.store_id=s AND a.mode='simulation' AND (a.id=o.payment_receipt_id OR a.mixed_id=o.mixed_receipt_id)) OR
  EXISTS(SELECT 1 FROM benefit_entries e JOIN prepay_closures pc ON pc.store_id=e.store_id AND pc.lot_id=e.lot_id JOIN payment_receipts pr ON pr.id=pc.payment_receipt_id WHERE e.store_id=s AND pr.mode='simulation' AND (e.settlement_id=o.stored_value_receipt_id OR e.mixed_id=o.mixed_receipt_id)) AS simulated,
  EXISTS(SELECT 1 FROM punch_card_reversals r WHERE r.store_id=s AND r.receipt_id=o.stored_value_receipt_id) OR
  EXISTS(SELECT 1 FROM benefit_refund_results r WHERE r.store_id=s AND r.outcome='completed' AND r.receipt_id IN (o.stored_value_receipt_id,o.mixed_receipt_id)) OR
  EXISTS(SELECT 1 FROM channel_refund_cases c JOIN channel_refund_items i ON i.case_id=c.id WHERE c.store_id=s AND c.kind='service' AND c.target_id=o.id AND i.state='succeeded') AS reversed
 ) flags
 WHERE o.store_id=s AND o.status='completed' AND o.customer_type='member' AND (d IS NULL OR (o.service_occurred_at AT TIME ZONE 'Asia/Shanghai')::date=d)
$$;
CREATE FUNCTION salon_pilot_day_stats(s uuid,d date) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE q jsonb;n int;BEGIN
 SELECT count(*) INTO n FROM salon_pilot_orders_internal(s,d);IF n>10000 THEN RAISE EXCEPTION 'PILOT_LIMIT' USING ERRCODE='P0031';END IF;
 SELECT jsonb_build_object('orders',count(*) FILTER(WHERE eligible AND classification='business'),'members',count(DISTINCT member_id) FILTER(WHERE eligible AND classification='business'),
 'orderIds',COALESCE(jsonb_agg(id ORDER BY id) FILTER(WHERE eligible AND classification='business'),'[]'::jsonb),
 'hash',encode(sha256(convert_to(COALESCE(string_agg(id::text||':'||member_id::text||':'||eligible::text||':'||COALESCE(classification,'')||':'||COALESCE(fact_id::text,''),'|' ORDER BY id),''),'UTF8')),'hex'),
 'simulatedExcluded',count(*) FILTER(WHERE NOT eligible)) INTO q FROM salon_pilot_orders_internal(s,d);
 RETURN q||jsonb_build_object('channelPayments',(SELECT count(*) FROM payment_fund_records WHERE store_id=s AND mode<>'simulation' AND (paid_at AT TIME ZONE 'Asia/Shanghai')::date=d),
 'channelRefunds',(SELECT count(*) FROM channel_refund_items WHERE store_id=s AND state='succeeded' AND method IN ('wechat','alipay') AND (refunded_at AT TIME ZONE 'Asia/Shanghai')::date=d));
END $$;
CREATE FUNCTION salon_pilot_gate_blockers(s uuid,at timestamptz) RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE(array_agg(c ORDER BY c),'{}'::text[]) FROM unnest(ARRAY['E01','E02','E03','E04','E05','E06','E07','imports','full-flow','recovery','permissions','devices']) c
 WHERE NOT EXISTS(SELECT 1 FROM (SELECT * FROM pilot_evidence WHERE store_id=s AND code=c ORDER BY version DESC LIMIT 1) e JOIN pilot_reviews r ON r.evidence_id=e.id WHERE r.outcome='verified' AND e.valid_through>=(at AT TIME ZONE 'Asia/Shanghai')::date)
$$;
CREATE FUNCTION salon_pilot_financial(s uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('financialBlockers',salon_exit_fund_blockers(s,NULL),
 'balanceDifferences',(SELECT count(*) FROM benefit_accounts a WHERE a.store_id=s AND ROW(a.principal_fen::numeric,a.bonus_fen::numeric,a.unknown_fen::numeric) IS DISTINCT FROM
 (SELECT ROW(COALESCE(sum(remaining_principal_fen),0),COALESCE(sum(remaining_bonus_fen),0),COALESCE(sum(remaining_unknown_fen),0)) FROM benefit_lots l WHERE l.store_id=s AND l.member_id=a.member_id)))
$$;
CREATE FUNCTION salon_pilot_commercial_ok(s uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM (SELECT * FROM pilot_commercial WHERE store_id=s ORDER BY version DESC LIMIT 1) c JOIN subscription_orders o ON o.store_id=s AND o.id=c.order_id
 WHERE o.amount_fen=69900 AND o.years=1 AND EXISTS(SELECT 1 FROM store_staff st JOIN users u ON u.id=st.user_id WHERE st.store_id=s AND st.user_id=c.confirmed_by AND st.role='owner' AND st.status='active' AND u.status='active') AND NOT EXISTS(SELECT 1 FROM subscription_refund_parts r WHERE r.store_id=s AND r.period_id IN (SELECT id FROM subscription_periods WHERE store_id=s AND order_id=o.id)))
$$;
CREATE FUNCTION salon_pilot_metrics(s uuid,at timestamptz) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p pilot_programs;d date;r pilot_day_reports;q jsonb;today date:=(at AT TIME ZONE 'Asia/Shanghai')::date;through date;expected int:=0;reported int:=0;stale int:=0;actual bigint:=0;orders int:=0;members int:=0;independent boolean:=true;platform int:=0;support int:=0;cost bigint:=0;financial jsonb;issues int;commercial boolean;blockers text[];BEGIN
 SELECT * INTO p FROM pilot_programs WHERE store_id=s;financial:=salon_pilot_financial(s);blockers:=salon_pilot_gate_blockers(s,at);
 IF p.start_day IS NOT NULL THEN
  through:=least(p.end_day,today-1);expected:=p.end_day-p.start_day+1;
  IF (SELECT count(*) FROM salon_pilot_orders_internal(s,NULL) WHERE day BETWEEN p.start_day AND through)>10000 THEN RAISE EXCEPTION 'PILOT_LIMIT' USING ERRCODE='P0031';END IF;
  FOR d IN SELECT x::date FROM generate_series(p.start_day::timestamp,through::timestamp,'1 day') x LOOP
   SELECT * INTO r FROM pilot_day_reports WHERE store_id=s AND day=d ORDER BY version DESC LIMIT 1;
   IF FOUND THEN
    q:=salon_pilot_day_stats(s,d);reported:=reported+1;actual:=actual+r.actual_total;orders:=orders+(q->>'orders')::int;platform:=platform+r.platform_minutes;support:=support+r.support_minutes;cost:=cost+r.cost_fen;
    IF r.stats<>q OR r.actual_total<(q->>'orders')::int THEN stale:=stale+1;END IF;
    IF d>p.end_day-7 AND (NOT r.owner_independent OR NOT r.cashier_independent OR r.platform_minutes>0) THEN independent:=false;END IF;
   ELSE independent:=false;END IF;
  END LOOP;
  SELECT count(DISTINCT member_id) INTO members FROM salon_pilot_orders_internal(s,NULL) WHERE day BETWEEN p.start_day AND through AND eligible AND classification='business';
 ELSE blockers:=array_append(blockers,'尚未启用观察');END IF;
 SELECT count(*) INTO issues FROM pilot_issues i WHERE i.store_id=s AND i.severity='blocking' AND COALESCE((SELECT status FROM pilot_issue_events e WHERE e.issue_id=i.id ORDER BY version DESC LIMIT 1),'open')='open';commercial:=salon_pilot_commercial_ok(s);
 IF p.start_day IS NOT NULL AND today<=p.end_day THEN blockers:=array_append(blockers,'观察期尚未完整结束');END IF;
 IF reported<expected OR expected<14 THEN blockers:=array_append(blockers,'连续观察日报未齐');END IF;
 IF stale>0 THEN blockers:=array_append(blockers,'日报源数据变化，须重新核对');END IF;
 IF orders<30 OR members<10 THEN blockers:=array_append(blockers,'至少10位会员及30笔消费样本');END IF;
 IF actual=0 OR orders*100<actual*90 THEN blockers:=array_append(blockers,'实际消费覆盖率不足90%');END IF;
 IF NOT independent THEN blockers:=array_append(blockers,'最后连续7日尚未独立操作');END IF;
 IF (financial->>'financialBlockers')::int>0 OR (financial->>'balanceDifferences')::int>0 THEN blockers:=array_append(blockers,'账目或资金事项未结');END IF;
 IF issues>0 THEN blockers:=array_append(blockers,'阻断问题未解决');END IF;
 IF NOT commercial THEN blockers:=array_append(blockers,'未核验店主本人支付699元软件费');END IF;
 IF NOT EXISTS(SELECT 1 FROM store_staff st JOIN users u ON u.id=st.user_id WHERE st.store_id=s AND st.user_id=p.owner_confirmed_by AND st.role='owner' AND st.status='active' AND u.status='active') THEN blockers:=array_append(blockers,'当前店主尚未确认参与');END IF;
 IF salon_store_policy(s)->>'mode'<>'normal' THEN blockers:=array_append(blockers,'经营或软件状态非正常');END IF;
 IF salon_recovery_quarantined() THEN blockers:=array_append(blockers,'恢复核账尚未放行');END IF;
 RETURN financial||jsonb_build_object('sampleOrders',orders,'sampleMembers',members,'realOrders',CASE WHEN p.environment='live' THEN orders ELSE 0 END,'realMembers',CASE WHEN p.environment='live' THEN members ELSE 0 END,'actualTotal',actual,'coverageBps',CASE WHEN actual>0 THEN floor(orders*10000::numeric/actual)::int ELSE NULL END,'reportedDays',reported,'expectedDays',expected,'staleDays',stale,'independent',independent,'platformMinutes',platform,'supportMinutes',support,'costFen',cost::text,'openIssues',issues,'commercialVerified',commercial,'blockers',to_jsonb(blockers));
END $$;

CREATE FUNCTION salon_pilot_command(s uuid,op text,b jsonb,at timestamptz,env_kind text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p pilot_programs;old pilot_commands;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;admin boolean:=salon_subscription_admin();owner boolean:=current_setting('app.client',true)='merchant' AND salon_store_access(s,true);rid uuid:=(b->>'requestId')::uuid;result uuid:=gen_random_uuid();v int;today date:=(at AT TIME ZONE 'Asia/Shanghai')::date;ev pilot_evidence;q jsonb;d date;issue pilot_issues;BEGIN
 IF salon_pilot_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 SELECT * INTO old FROM pilot_commands WHERE store_id=s AND request_id=rid;IF FOUND THEN IF old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.actor_id<>uid OR old.op<>op THEN RAISE EXCEPTION 'PILOT_REQUEST_CONFLICT' USING ERRCODE='P0031';END IF;RETURN old.result_id;END IF;
 SELECT * INTO p FROM pilot_programs WHERE store_id=s FOR UPDATE;
 IF op='create' THEN
  IF NOT admin OR p.id IS NOT NULL OR (b->>'expectedVersion')::int<>0 OR env_kind NOT IN ('sandbox','live') THEN RAISE EXCEPTION 'PILOT_CHANGED' USING ERRCODE='P0031';END IF;
  INSERT INTO pilot_programs VALUES(s,result,env_kind,1,'preparing',b->>'supportEncrypted',NULL,NULL,NULL,uid,at);v:=1;
 ELSE
  IF p.id IS NULL THEN RAISE EXCEPTION 'PILOT_NOT_FOUND' USING ERRCODE='P0031';END IF;
  IF p.environment<>env_kind THEN RAISE EXCEPTION 'PILOT_ENVIRONMENT' USING ERRCODE='P0031';END IF;
  IF p.version IS DISTINCT FROM (b->>'expectedVersion')::int THEN RAISE EXCEPTION 'PILOT_CHANGED' USING ERRCODE='P0031';END IF;v:=p.version+1;
  IF p.state IN ('accepted','rehearsal_passed','stopped') AND op NOT IN ('issue','issue_event','pause','stop') THEN RAISE EXCEPTION 'PILOT_CLOSED' USING ERRCODE='P0031';END IF;
  IF op='evidence' THEN
   IF b->>'code' NOT IN ('E01','E02','E03','E04','E05','E06','E07','imports','full-flow','recovery','permissions','devices') OR (b->>'validThrough')::date NOT BETWEEN today AND today+90 THEN RAISE EXCEPTION 'PILOT_INVALID' USING ERRCODE='P0031';END IF;
   INSERT INTO pilot_evidence VALUES(result,s,b->>'code',v,(b->>'validThrough')::date,b->>'encrypted',uid,at);
  ELSIF op='review' THEN
   SELECT * INTO ev FROM pilot_evidence WHERE store_id=s AND id=(b->>'evidenceId')::uuid;
   IF NOT admin OR ev.id IS NULL OR ev.submitted_by=uid OR ev.id IS DISTINCT FROM (SELECT id FROM pilot_evidence WHERE store_id=s AND code=ev.code ORDER BY version DESC LIMIT 1) OR EXISTS(SELECT 1 FROM pilot_reviews WHERE evidence_id=ev.id) THEN RAISE EXCEPTION 'PILOT_REVIEW' USING ERRCODE='P0031';END IF;
   IF b->>'outcome' NOT IN ('verified','rejected') THEN RAISE EXCEPTION 'PILOT_INVALID' USING ERRCODE='P0031';END IF;
   INSERT INTO pilot_reviews VALUES(result,s,ev.id,b->>'outcome',b->>'encrypted',uid,at);
  ELSIF op='confirm' THEN
   IF NOT owner OR p.state NOT IN ('preparing','paused') THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;
   UPDATE pilot_programs SET owner_confirmed_by=uid WHERE store_id=s;
  ELSIF op IN ('start','resume') THEN
   IF NOT admin OR (op='start' AND p.state<>'preparing') OR(op='resume' AND p.state<>'paused') THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;
   q:=salon_pilot_financial(s);
   IF NOT EXISTS(SELECT 1 FROM store_staff st JOIN users u ON u.id=st.user_id WHERE st.store_id=s AND st.user_id=p.owner_confirmed_by AND st.role='owner' AND st.status='active' AND u.status='active') OR cardinality(salon_pilot_gate_blockers(s,at))>0 OR salon_recovery_quarantined() OR salon_store_policy(s)->>'mode'<>'normal' OR(q->>'financialBlockers')::int>0 OR(q->>'balanceDifferences')::int>0 THEN RAISE EXCEPTION 'PILOT_NOT_READY' USING ERRCODE='P0031';END IF;
   IF p.environment='live' AND (SELECT count(*) FROM (SELECT DISTINCT ON(channel,purpose) * FROM payment_capabilities WHERE store_id=s ORDER BY channel,purpose,version DESC) c WHERE status=channel AND(purpose='service' OR prepay_verified))<>6 THEN RAISE EXCEPTION 'PILOT_CHANNELS' USING ERRCODE='P0031';END IF;
   UPDATE pilot_programs SET state='observing',start_day=COALESCE(start_day,today),end_day=COALESCE(end_day,today+13) WHERE store_id=s;
  ELSIF op='classify' THEN
   IF NOT owner OR p.state<>'observing' OR b->>'classification' NOT IN ('business','training') THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;
   SELECT to_jsonb(x) INTO q FROM salon_pilot_orders_internal(s,NULL) x WHERE id=(b->>'orderId')::uuid AND day BETWEEN p.start_day AND least(p.end_day,today);
   IF q IS NULL OR(b->>'classification'='business' AND (q->>'eligible')::boolean IS NOT TRUE) THEN RAISE EXCEPTION 'PILOT_ORDER' USING ERRCODE='P0031';END IF;
   INSERT INTO pilot_order_facts VALUES(result,s,(b->>'orderId')::uuid,v,b->>'classification',b->>'encrypted',uid,at);
  ELSIF op='daily' THEN
   d:=(b->>'day')::date;
   IF NOT owner OR p.state<>'observing' OR d NOT BETWEEN p.start_day AND least(p.end_day,today-1) THEN RAISE EXCEPTION 'PILOT_DAY' USING ERRCODE='P0031';END IF;
   IF EXISTS(SELECT 1 FROM salon_pilot_orders_internal(s,d) WHERE eligible AND classification IS NULL) THEN RAISE EXCEPTION 'PILOT_UNCLASSIFIED' USING ERRCODE='P0031';END IF;
   q:=salon_pilot_day_stats(s,d);IF (b->>'actualTotal')::int<(q->>'orders')::int THEN RAISE EXCEPTION 'PILOT_DENOMINATOR' USING ERRCODE='P0031';END IF;
   INSERT INTO pilot_day_reports VALUES(result,s,d,v,(b->>'actualTotal')::int,q,(b->>'ownerIndependent')::boolean,(b->>'cashierIndependent')::boolean,(b->>'platformMinutes')::int,(b->>'supportMinutes')::int,(b->>'costFen')::bigint,b->>'encrypted',uid,at);
  ELSIF op='issue' THEN
   IF (SELECT count(*) FROM pilot_issues WHERE store_id=s)>=100 THEN RAISE EXCEPTION 'PILOT_LIMIT' USING ERRCODE='P0031';END IF;
   IF b->>'severity' NOT IN ('blocking','note') OR length(b->>'title') NOT BETWEEN 4 AND 100 THEN RAISE EXCEPTION 'PILOT_INVALID' USING ERRCODE='P0031';END IF;
   INSERT INTO pilot_issues VALUES(result,s,b->>'title',b->>'severity',uid,at);INSERT INTO pilot_issue_events VALUES(gen_random_uuid(),s,result,v,'open',b->>'encrypted',uid,at);
  ELSIF op='issue_event' THEN
   SELECT * INTO issue FROM pilot_issues WHERE store_id=s AND id=(b->>'issueId')::uuid;
   IF issue.id IS NULL OR b->>'status' NOT IN ('open','resolved') OR(b->>'status'='resolved' AND NOT admin) THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;
   INSERT INTO pilot_issue_events VALUES(result,s,issue.id,v,b->>'status',b->>'encrypted',uid,at);
  ELSIF op='commercial' THEN
   IF NOT owner OR b->>'quoteFen'<>'69900' OR b->>'paidByOwner'<>'true' OR NOT EXISTS(SELECT 1 FROM subscription_orders WHERE store_id=s AND id=(b->>'orderId')::uuid AND amount_fen=69900 AND years=1) THEN RAISE EXCEPTION 'PILOT_PAYMENT' USING ERRCODE='P0031';END IF;
   INSERT INTO pilot_commercial VALUES(result,s,(b->>'orderId')::uuid,v,69900,true,b->>'encrypted',uid,at);
  ELSIF op='extend' THEN
   IF NOT admin OR p.state NOT IN ('observing','paused') OR(b->>'extensionDays')::int NOT BETWEEN 1 AND 30 OR p.end_day+(b->>'extensionDays')::int>p.start_day+179 THEN RAISE EXCEPTION 'PILOT_INVALID' USING ERRCODE='P0031';END IF;
   UPDATE pilot_programs SET end_day=end_day+(b->>'extensionDays')::int WHERE store_id=s;
  ELSIF op='assess' THEN
   IF NOT admin OR p.state<>'observing' THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;
   q:=salon_pilot_metrics(s,at);IF jsonb_array_length(q->'blockers')>0 THEN RAISE EXCEPTION 'PILOT_NOT_PASSED' USING ERRCODE='P0031';END IF;
   UPDATE pilot_programs SET state=CASE WHEN p.environment='live' THEN 'accepted' ELSE 'rehearsal_passed' END WHERE store_id=s;
  ELSIF op IN ('pause','stop') THEN
   IF op='pause' AND p.state NOT IN ('observing','accepted','rehearsal_passed') OR op='stop' AND NOT admin THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;
   UPDATE pilot_programs SET state=CASE WHEN op='pause' THEN 'paused' ELSE 'stopped' END WHERE store_id=s;
  ELSE RAISE EXCEPTION 'PILOT_INVALID' USING ERRCODE='P0031';END IF;
  UPDATE pilot_programs SET version=v WHERE store_id=s;
 END IF;
 INSERT INTO pilot_events VALUES(gen_random_uuid(),s,v,op,b->>'encrypted',COALESCE(q,'{}'::jsonb),uid,at);
 INSERT INTO pilot_commands VALUES(s,rid,b->>'requestHash',uid,op,result);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'pilot.'||op,result);
 RETURN result;
END $$;
CREATE FUNCTION salon_pilot_summary(s uuid,at timestamptz) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF salon_pilot_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;RETURN salon_pilot_metrics(s,at)||jsonb_build_object('_dayStats',COALESCE((SELECT jsonb_object_agg(day::text,salon_pilot_day_stats(s,day)) FROM(SELECT DISTINCT day FROM pilot_day_reports WHERE store_id=s) d),'{}'::jsonb));END $$;
CREATE FUNCTION salon_pilot_orders(s uuid,d date,o int) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF salon_pilot_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'PILOT_FORBIDDEN' USING ERRCODE='P0031';END IF;
 IF o<0 OR o>10000 THEN RAISE EXCEPTION 'PILOT_LIMIT' USING ERRCODE='P0031';END IF;
 RETURN (SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM(SELECT id,member_no AS "memberNo",amount_fen::text AS "amountFen",classification,eligible,reason FROM salon_pilot_orders_internal(s,d) ORDER BY id LIMIT 51 OFFSET o) x);
END $$;
REVOKE ALL ON FUNCTION salon_pilot_access(uuid),salon_pilot_orders_internal(uuid,date),salon_pilot_day_stats(uuid,date),salon_pilot_gate_blockers(uuid,timestamptz),salon_pilot_financial(uuid),salon_pilot_commercial_ok(uuid),salon_pilot_metrics(uuid,timestamptz),salon_pilot_command(uuid,text,jsonb,timestamptz,text),salon_pilot_summary(uuid,timestamptz),salon_pilot_orders(uuid,date,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_pilot_access(uuid),salon_pilot_command(uuid,text,jsonb,timestamptz,text),salon_pilot_summary(uuid,timestamptz),salon_pilot_orders(uuid,date,int) TO salon_runtime;
