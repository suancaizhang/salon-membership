-- T29: an exit is a handover case, not a balance expiry or a deletion deadline.
CREATE TABLE exit_cases(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),kind text NOT NULL CHECK(kind IN ('closure','exit')),
 version int NOT NULL DEFAULT 1,status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','escalated','completed')),
 owner_id uuid NOT NULL REFERENCES users(id),platform_user_id uuid REFERENCES users(id),reason text NOT NULL,contact text NOT NULL,notice text NOT NULL,plan text NOT NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),start_day date NOT NULL,deadline_day date NOT NULL,CHECK(deadline_day=start_day+90),
 request_id uuid NOT NULL,request_hash text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),UNIQUE(store_id,id),UNIQUE(store_id,request_id)
);
CREATE UNIQUE INDEX one_active_exit ON exit_cases(store_id) WHERE status<>'completed';
CREATE TABLE exit_events(id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,kind text NOT NULL,message text NOT NULL,actor_id uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY(store_id,case_id) REFERENCES exit_cases(store_id,id));
CREATE UNIQUE INDEX one_exit_escalation ON exit_events(case_id) WHERE kind='escalated';
CREATE TABLE exit_recipients(store_id uuid NOT NULL,case_id uuid NOT NULL,member_id uuid NOT NULL,member_no text NOT NULL,personal_encrypted text,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),redacted_at timestamptz,PRIMARY KEY(case_id,member_id),FOREIGN KEY(store_id,case_id) REFERENCES exit_cases(store_id,id),FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id));
CREATE TABLE exit_notices(id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,member_id uuid NOT NULL,channel text NOT NULL CHECK(channel IN ('phone','sms','in_person','letter')),result text NOT NULL CHECK(result IN ('reached','failed','unreachable')),occurred_at timestamptz NOT NULL,evidence_encrypted text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY(case_id,member_id) REFERENCES exit_recipients(case_id,member_id));
CREATE TABLE exit_lot_plans(id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,lot_id uuid NOT NULL,member_id uuid NOT NULL,snapshot_hash text NOT NULL,public_plan jsonb NOT NULL,evidence_encrypted text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY(store_id,case_id) REFERENCES exit_cases(store_id,id),FOREIGN KEY(store_id,lot_id) REFERENCES benefit_lots(store_id,id));
CREATE TABLE exit_commands(store_id uuid NOT NULL,request_id uuid NOT NULL,case_id uuid NOT NULL,op text NOT NULL,request_hash text NOT NULL,actor_id uuid NOT NULL REFERENCES users(id),result_id uuid NOT NULL,PRIMARY KEY(store_id,request_id),FOREIGN KEY(store_id,case_id) REFERENCES exit_cases(store_id,id));
CREATE TABLE exit_export_grants(id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,grantee_id uuid NOT NULL REFERENCES users(id),grantor_id uuid NOT NULL REFERENCES users(id),scopes text[] NOT NULL,expires_at timestamptz NOT NULL,evidence_encrypted text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY(store_id,case_id) REFERENCES exit_cases(store_id,id));
CREATE TABLE exit_grant_revocations(grant_id uuid PRIMARY KEY REFERENCES exit_export_grants(id),store_id uuid NOT NULL,revoked_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE exit_export_jobs(id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,created_by uuid NOT NULL REFERENCES users(id),grant_id uuid REFERENCES exit_export_grants(id),scopes text[] NOT NULL,filename text NOT NULL,hash text NOT NULL,row_count int NOT NULL CHECK(row_count BETWEEN 0 AND 10000),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz NOT NULL,FOREIGN KEY(store_id,case_id) REFERENCES exit_cases(store_id,id));
CREATE TABLE exit_export_payloads(job_id uuid PRIMARY KEY REFERENCES exit_export_jobs(id),store_id uuid NOT NULL,content_encrypted text NOT NULL);
CREATE TABLE exit_retention_policies(version int PRIMARY KEY,contact_copy_days int NOT NULL CHECK(contact_copy_days BETWEEN 1 AND 3650),basis text NOT NULL,request_id uuid UNIQUE NOT NULL,request_hash text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE exit_retention_actions(id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,member_id uuid NOT NULL,policy_version int NOT NULL REFERENCES exit_retention_policies(version),evidence_encrypted text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY(case_id,member_id) REFERENCES exit_recipients(case_id,member_id));

CREATE FUNCTION salon_exit_access(s uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_store_access(s,true) OR salon_subscription_admin() $$;
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['exit_cases','exit_events','exit_recipients','exit_notices','exit_lot_plans','exit_commands','exit_export_grants','exit_grant_revocations','exit_export_jobs','exit_export_payloads','exit_retention_actions'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY exit_read ON %I FOR SELECT USING(salon_exit_access(store_id))',t);
  EXECUTE format('GRANT SELECT ON %I TO salon_runtime',t);
 END LOOP;
END $$;
ALTER TABLE exit_retention_policies ENABLE ROW LEVEL SECURITY;ALTER TABLE exit_retention_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY retention_read ON exit_retention_policies FOR SELECT USING(current_setting('app.client',true) IN ('platform','merchant'));
GRANT SELECT ON exit_retention_policies TO salon_runtime;
-- Append-only facts, with isolated temporary contact/file payloads as the only removable copies.
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['exit_events','exit_notices','exit_lot_plans','exit_commands','exit_export_grants','exit_grant_revocations','exit_export_jobs','exit_retention_policies','exit_retention_actions'] LOOP
  EXECUTE format('CREATE TRIGGER exit_fact_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION salon_transfer_immutable()',t);
 END LOOP;
END $$;

CREATE FUNCTION salon_exit_lot(s uuid,lid uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;q jsonb;BEGIN
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=lid;IF NOT FOUND THEN RETURN NULL;END IF;
 q:=jsonb_build_object('id',l.id,'memberId',l.member_id,'kind',l.kind,'principalFen',l.remaining_principal_fen::text,'bonusFen',l.remaining_bonus_fen::text,'unknownFen',l.remaining_unknown_fen::text,'uses',COALESCE(l.remaining_uses,0),'subjectVersion',l.fulfillment_subject_version,'lastTransferId',l.last_transfer_id);
 RETURN q||jsonb_build_object('snapshotHash',encode(sha256(convert_to(q::text,'UTF8')),'hex'));
END $$;
CREATE FUNCTION salon_exit_fund_blockers(s uuid,m uuid DEFAULT NULL) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT (
 (SELECT count(*) FROM channel_refund_cases c WHERE c.store_id=s AND (m IS NULL OR c.member_id=m) AND EXISTS(SELECT 1 FROM channel_refund_items i WHERE i.case_id=c.id AND (i.state<>'succeeded' OR i.application_state<>'applied')))
 +(SELECT count(*) FROM benefit_refund_requests f WHERE f.store_id=s AND (m IS NULL OR f.member_id=m) AND NOT EXISTS(SELECT 1 FROM benefit_refund_results r WHERE r.id=f.id))
 +(SELECT count(*) FROM card_return_cases c WHERE c.store_id=s AND (m IS NULL OR c.member_id=m) AND salon_card_return_state(s,c.id) NOT IN ('completed','cancelled','rejected'))
 +(SELECT count(*) FROM cash_refund_requests f JOIN orders o ON o.id=f.order_id WHERE f.store_id=s AND (m IS NULL OR o.member_id=m) AND NOT EXISTS(SELECT 1 FROM cash_refunds r WHERE r.application_id=f.id))
 +(SELECT count(*) FROM opening_refund_reviews r WHERE r.store_id=s AND (m IS NULL OR r.member_id=m))
 +(SELECT count(*) FROM operation_cases c WHERE c.store_id=s AND c.status NOT IN ('resolved','rejected','cancelled') AND (m IS NULL OR c.source_snapshot->>'memberId'=m::text OR c.source_snapshot->>'memberId' IS NULL))
 +(SELECT count(*) FROM member_identity_holds h WHERE h.store_id=s AND (m IS NULL OR h.member_id=m) AND h.released_at IS NULL)
 +(SELECT count(*) FROM prepay_reservations r WHERE r.store_id=s AND (m IS NULL OR r.member_id=m) AND NOT EXISTS(SELECT 1 FROM prepay_closures c WHERE c.store_id=s AND c.reservation_id=r.id))
 +(SELECT count(*) FROM mixed_settlements x WHERE x.store_id=s AND (m IS NULL OR x.member_id=m) AND EXISTS(SELECT 1 FROM mixed_holds h WHERE h.mixed_id=x.id AND h.released_at IS NULL AND h.consumed_at IS NULL))
 +(SELECT count(*) FROM payment_attempts p WHERE p.store_id=s AND (m IS NULL OR EXISTS(SELECT 1 FROM purchase_orders po WHERE po.id=p.purchase_id AND po.member_id=m) OR EXISTS(SELECT 1 FROM orders o WHERE o.id=p.order_id AND o.member_id=m)) AND p.state IN ('created','pending','unknown','review'))
 +(SELECT count(*) FROM payment_fund_records f WHERE f.store_id=s AND NOT salon_fund_applied(f.id) AND salon_fund_outstanding(f.id)>0)
 +(SELECT count(*) FROM subscription_refund_cases r WHERE r.store_id=s AND r.amount_fen>0 AND NOT EXISTS(SELECT 1 FROM subscription_refund_payments p WHERE p.case_id=r.id))
 )::int
$$;
CREATE FUNCTION salon_exit_summary(s uuid,cid uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('recipients',(SELECT count(*) FROM exit_recipients WHERE case_id=cid),'unnotified',(SELECT count(*) FROM exit_recipients r WHERE r.case_id=cid AND NOT EXISTS(SELECT 1 FROM exit_notices n WHERE n.case_id=cid AND n.member_id=r.member_id AND n.result='reached')),
 'remainingLots',(SELECT count(*) FROM benefit_lots l WHERE l.store_id=s AND l.remaining_principal_fen+l.remaining_bonus_fen+l.remaining_unknown_fen+COALESCE(l.remaining_uses,0)>0),
 'unarranged',(SELECT count(*) FROM benefit_lots l WHERE l.store_id=s AND l.remaining_principal_fen+l.remaining_bonus_fen+l.remaining_unknown_fen+COALESCE(l.remaining_uses,0)>0 AND NOT EXISTS(SELECT 1 FROM exit_lot_plans p WHERE p.case_id=cid AND p.lot_id=l.id AND p.member_id=l.member_id AND p.snapshot_hash=salon_exit_lot(s,l.id)->>'snapshotHash' AND (p.public_plan->>'reviewDay')::date>=(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date)),
 'unresolvedFunds',salon_exit_fund_blockers(s,NULL))
$$;

CREATE FUNCTION salon_exit_grant_active(gid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM exit_export_grants g JOIN users u ON u.id=g.grantee_id AND u.status='active' JOIN users gu ON gu.id=g.grantor_id AND gu.status='active' WHERE g.id=gid AND g.expires_at>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM exit_grant_revocations r WHERE r.grant_id=g.id) AND EXISTS(SELECT 1 FROM store_staff st WHERE st.store_id=g.store_id AND st.user_id=g.grantor_id AND st.role='owner' AND st.status='active'))
$$;
CREATE FUNCTION salon_exit_export_authorized(s uuid,cid uuid,scopes text[],gid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT cardinality(scopes) BETWEEN 1 AND 4 AND scopes<@ARRAY['benefits','financial','notices','contacts'] AND EXISTS(SELECT 1 FROM exit_cases WHERE id=cid AND store_id=s) AND
 (salon_store_access(s,true) OR (salon_subscription_admin() AND EXISTS(SELECT 1 FROM exit_export_grants g WHERE g.id=gid AND g.store_id=s AND g.case_id=cid AND g.grantee_id=nullif(current_setting('app.user_id',true),'')::uuid AND $3<@g.scopes AND salon_exit_grant_active(g.id))))
$$;

CREATE FUNCTION salon_exit_tick(s uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c exit_cases;q jsonb;n int;actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;BEGIN
 IF salon_exit_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_NOT_FOUND' USING ERRCODE='P0029';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 DELETE FROM exit_export_payloads p USING exit_export_jobs j WHERE p.job_id=j.id AND p.store_id=s AND j.expires_at<=clock_timestamp();
 GET DIAGNOSTICS n=ROW_COUNT;IF n>0 THEN INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'exit.expired_files_purged',s);END IF;
 FOR c IN SELECT * FROM exit_cases WHERE store_id=s AND status='active' AND deadline_day<=(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date LOOP
  q:=salon_exit_summary(s,c.id);
  IF (q->>'unnotified')::int+(q->>'unarranged')::int+(q->>'unresolvedFunds')::int>0 AND NOT EXISTS(SELECT 1 FROM exit_events WHERE case_id=c.id AND kind='escalated') THEN
   UPDATE exit_cases SET status='escalated',version=version+1 WHERE id=c.id;
   INSERT INTO exit_events VALUES(gen_random_uuid(),s,c.id,'escalated','第91天仅升级未完成通知、权益安排及退款事项；不清零、不删账，继续人工跟进',actor,clock_timestamp());
   INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'exit.escalated',c.id);
  END IF;
 END LOOP;
END $$;

CREATE FUNCTION salon_exit_command(s uuid,cid uuid,op text,b jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c exit_cases;old exit_commands;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;rid uuid:=(b->>'requestId')::uuid;result uuid:=cid;at timestamptz:=clock_timestamp();q jsonb;v jsonb;lid uuid;mid uuid;g exit_export_grants;policy exit_retention_policies;expires timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF salon_exit_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_NOT_FOUND' USING ERRCODE='P0029';END IF;
 SELECT * INTO old FROM exit_commands WHERE store_id=s AND request_id=rid;
 IF FOUND THEN IF old.op IS DISTINCT FROM op OR old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.actor_id<>uid OR (op<>'start' AND old.case_id<>cid) THEN RAISE EXCEPTION 'EXIT_REQUEST_CONFLICT' USING ERRCODE='P0029';END IF;RETURN old.result_id;END IF;
 IF op='start' THEN
  IF NOT EXISTS(SELECT 1 FROM stores WHERE id=s) THEN RAISE EXCEPTION 'EXIT_NOT_FOUND' USING ERRCODE='P0029';END IF;
  IF EXISTS(SELECT 1 FROM exit_cases WHERE store_id=s AND status<>'completed') THEN RAISE EXCEPTION 'EXIT_ALREADY_OPEN' USING ERRCODE='P0029';END IF;
  IF b->>'confirmed' IS DISTINCT FROM 'true' OR length(COALESCE(b->>'reason',''))<8 OR length(COALESCE(b->>'notice',''))<8 OR length(COALESCE(b->>'plan',''))<8 OR b->>'contact' !~ '^1[3-9][0-9]{9}$' THEN RAISE EXCEPTION 'EXIT_INVALID' USING ERRCODE='P0029';END IF;
  IF b->>'kind'='closure' AND salon_store_policy(s)->>'operationStatus'<>'closed' THEN RAISE EXCEPTION 'EXIT_CLOSURE_REQUIRED' USING ERRCODE='P0029';END IF;
  SELECT user_id INTO mid FROM store_staff WHERE store_id=s AND role='owner' AND status='active' LIMIT 1;IF mid IS NULL THEN RAISE EXCEPTION 'EXIT_INVALID' USING ERRCODE='P0029';END IF;
  INSERT INTO exit_cases(id,store_id,kind,owner_id,platform_user_id,reason,contact,notice,plan,start_day,deadline_day,request_id,request_hash,created_by)
   VALUES(cid,s,b->>'kind',mid,CASE WHEN salon_subscription_admin() THEN uid ELSE NULL END,b->>'reason',b->>'contact',b->>'notice',b->>'plan',(at AT TIME ZONE 'Asia/Shanghai')::date,(at AT TIME ZONE 'Asia/Shanghai')::date+90,rid,b->>'requestHash',uid);
  INSERT INTO exit_events VALUES(gen_random_uuid(),s,cid,'started','已明确启动90自然日交接；原权益、退款与有效联系方式持续保留',uid,at);
 ELSE
  SELECT * INTO c FROM exit_cases WHERE store_id=s AND id=cid FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'EXIT_NOT_FOUND' USING ERRCODE='P0029';END IF;
  IF op<>'export' AND c.version IS DISTINCT FROM (b->>'expectedVersion')::int THEN RAISE EXCEPTION 'EXIT_VERSION_CHANGED' USING ERRCODE='P0029';END IF;
  IF c.status='completed' AND op NOT IN ('export','grant','revoke','retention','reopen') THEN RAISE EXCEPTION 'EXIT_CLOSED' USING ERRCODE='P0029';END IF;
  IF op='notice' THEN
   mid:=(b->>'memberId')::uuid;
   IF NOT EXISTS(SELECT 1 FROM exit_recipients WHERE case_id=cid AND member_id=mid) THEN RAISE EXCEPTION 'EXIT_NOT_FOUND' USING ERRCODE='P0029';END IF;
   IF b->>'channel' NOT IN ('phone','sms','in_person','letter') OR b->>'result' NOT IN ('reached','failed','unreachable') OR (b->>'occurredAt')::timestamptz<c.started_at OR (b->>'occurredAt')::timestamptz>at THEN RAISE EXCEPTION 'EXIT_INVALID' USING ERRCODE='P0029';END IF;
   INSERT INTO exit_notices VALUES(gen_random_uuid(),s,cid,mid,b->>'channel',b->>'result',(b->>'occurredAt')::timestamptz,b->>'encrypted',uid,at);
  ELSIF op='plan' THEN
   lid:=(b->>'lotId')::uuid;q:=salon_exit_lot(s,lid);mid:=(q->>'memberId')::uuid;
   IF q IS NULL OR q->>'snapshotHash' IS DISTINCT FROM b->>'snapshotHash' THEN RAISE EXCEPTION 'EXIT_RIGHTS_CHANGED' USING ERRCODE='P0029';END IF;
   IF b->>'holderAccepted' IS DISTINCT FROM 'true' OR b->>'holderVerified' IS DISTINCT FROM 'true' OR (b->>'reviewDay')::date<(at AT TIME ZONE 'Asia/Shanghai')::date OR b->>'contact' !~ '^1[3-9][0-9]{9}$' OR length(COALESCE(b->>'responsibleParty',''))<2 OR salon_transfer_busy(s,lid) OR EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=mid AND released_at IS NULL) THEN RAISE EXCEPTION 'EXIT_UNRESOLVED' USING ERRCODE='P0029';END IF;
   INSERT INTO exit_lot_plans VALUES(gen_random_uuid(),s,cid,lid,mid,q->>'snapshotHash',jsonb_build_object('responsibleParty',b->>'responsibleParty','contact',b->>'contact','reviewDay',b->>'reviewDay'),b->>'encrypted',uid,at);
  ELSIF op='finish' THEN
   q:=salon_exit_summary(s,cid);
   IF (q->>'unnotified')::int+(q->>'unarranged')::int+(q->>'unresolvedFunds')::int>0 OR EXISTS(SELECT 1 FROM members m WHERE m.store_id=s AND NOT EXISTS(SELECT 1 FROM exit_recipients r WHERE r.case_id=cid AND r.member_id=m.id)) THEN RAISE EXCEPTION 'EXIT_UNRESOLVED' USING ERRCODE='P0029';END IF;
   UPDATE exit_cases SET status='completed' WHERE id=cid;
  ELSIF op='grant' THEN
   IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_FORBIDDEN' USING ERRCODE='P0029';END IF;
   IF NOT EXISTS(SELECT 1 FROM platform_accounts p JOIN users u ON u.id=p.user_id WHERE p.user_id=(b->>'granteeId')::uuid AND p.role='admin' AND u.status='active') OR (b->>'expiresAt')::timestamptz<=at OR (b->>'expiresAt')::timestamptz>at+interval '24 hours' THEN RAISE EXCEPTION 'EXIT_INVALID' USING ERRCODE='P0029';END IF;
   result:=gen_random_uuid();INSERT INTO exit_export_grants VALUES(result,s,cid,(b->>'granteeId')::uuid,uid,ARRAY(SELECT jsonb_array_elements_text(b->'scopes')),(b->>'expiresAt')::timestamptz,b->>'encrypted',at);
  ELSIF op='revoke' THEN
   IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_FORBIDDEN' USING ERRCODE='P0029';END IF;
   SELECT * INTO g FROM exit_export_grants WHERE store_id=s AND case_id=cid AND id=(b->>'grantId')::uuid;IF NOT FOUND THEN RAISE EXCEPTION 'EXIT_NOT_FOUND' USING ERRCODE='P0029';END IF;
   INSERT INTO exit_grant_revocations VALUES(g.id,s,uid,at) ON CONFLICT DO NOTHING;
  ELSIF op='export' THEN
   IF salon_exit_export_authorized(s,cid,ARRAY(SELECT jsonb_array_elements_text(b->'scopes')),(b->>'grantId')::uuid) IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_EXPORT_DENIED' USING ERRCODE='P0029';END IF;
   expires:=at+interval '1 hour';IF b->>'grantId' IS NOT NULL THEN SELECT least(expires,expires_at) INTO expires FROM exit_export_grants WHERE id=(b->>'grantId')::uuid;END IF;
   result:=gen_random_uuid();INSERT INTO exit_export_jobs VALUES(result,s,cid,uid,(b->>'grantId')::uuid,ARRAY(SELECT jsonb_array_elements_text(b->'scopes')),b->>'filename',b->>'hash',(b->>'rowCount')::int,at,expires);
   INSERT INTO exit_export_payloads VALUES(result,s,b->>'encrypted');
  ELSIF op='reopen' THEN
   IF EXISTS(SELECT 1 FROM exit_cases WHERE store_id=s AND id<>cid AND status<>'completed') THEN RAISE EXCEPTION 'EXIT_ALREADY_OPEN' USING ERRCODE='P0029';END IF;
   UPDATE exit_cases SET status=CASE WHEN deadline_day<=(at AT TIME ZONE 'Asia/Shanghai')::date THEN 'escalated' ELSE 'active' END WHERE id=cid;
  ELSIF op='retention' THEN
   IF salon_subscription_admin() IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_FORBIDDEN' USING ERRCODE='P0029';END IF;
   mid:=(b->>'memberId')::uuid;SELECT * INTO policy FROM exit_retention_policies ORDER BY version DESC LIMIT 1;
   IF c.status<>'completed' OR policy.version IS DISTINCT FROM (b->>'policyVersion')::int OR b->>'verified' IS DISTINCT FROM 'true' OR at<greatest(c.started_at,(SELECT created_at FROM exit_recipients WHERE case_id=cid AND member_id=mid))+make_interval(days=>policy.contact_copy_days) OR salon_exit_fund_blockers(s,mid)>0
    OR EXISTS(SELECT 1 FROM benefit_lots WHERE store_id=s AND member_id=mid AND remaining_principal_fen+remaining_bonus_fen+remaining_unknown_fen+COALESCE(remaining_uses,0)>0)
    OR EXISTS(SELECT 1 FROM exit_cases x JOIN exit_recipients r ON r.case_id=x.id WHERE x.store_id=s AND r.member_id=mid AND x.status<>'completed') THEN RAISE EXCEPTION 'EXIT_RETENTION_BLOCKED' USING ERRCODE='P0029';END IF;
   IF NOT EXISTS(SELECT 1 FROM exit_recipients WHERE case_id=cid AND member_id=mid AND redacted_at IS NULL) THEN RAISE EXCEPTION 'EXIT_NOT_FOUND' USING ERRCODE='P0029';END IF;
   INSERT INTO exit_retention_actions VALUES(gen_random_uuid(),s,cid,mid,policy.version,b->>'encrypted',uid,at);
   UPDATE exit_recipients SET personal_encrypted=NULL,redacted_at=at WHERE case_id=cid AND member_id=mid;
  ELSIF op='followup' THEN
   IF b->>'contact' IS NOT NULL THEN IF b->>'contact' !~ '^1[3-9][0-9]{9}$' THEN RAISE EXCEPTION 'EXIT_INVALID' USING ERRCODE='P0029';END IF;UPDATE exit_cases SET contact=b->>'contact' WHERE id=cid;END IF;
   IF b->>'notice' IS NOT NULL THEN UPDATE exit_cases SET notice=b->>'notice' WHERE id=cid;END IF;
  ELSIF op<>'sync' THEN RAISE EXCEPTION 'EXIT_INVALID' USING ERRCODE='P0029';END IF;
  IF op<>'export' THEN UPDATE exit_cases SET version=version+1 WHERE id=cid;END IF;
  INSERT INTO exit_events VALUES(gen_random_uuid(),s,cid,op,CASE WHEN op='finish' THEN '交接清单核验完成；后续权益及约定责任仍保留' WHEN op='retention' THEN '仅清理交接联系副本，原合同、交易及未结证据不删除' WHEN op='followup' THEN COALESCE(b->>'message','')||CASE WHEN b->>'contact' IS NOT NULL THEN '；原联系：'||c.contact||'；更新为：'||(b->>'contact') ELSE '' END||CASE WHEN b->>'notice' IS NOT NULL THEN '；原公告：'||c.notice||'；更新为：'||(b->>'notice') ELSE '' END ELSE COALESCE(b->>'message','已登记并核验本次交接操作') END,uid,at);
 END IF;
 -- The service passes only bounded, encrypted contact copies from the authorized roster.
 IF op IN ('start','sync') THEN
  IF (SELECT count(*) FROM members WHERE store_id=s)>5000 THEN RAISE EXCEPTION 'EXIT_TOO_LARGE' USING ERRCODE='P0029';END IF;
  FOR v IN SELECT value FROM jsonb_array_elements(b->'recipients') LOOP
   mid:=(v->>'memberId')::uuid;
   IF NOT EXISTS(SELECT 1 FROM members WHERE store_id=s AND id=mid AND member_no=v->>'memberNo') THEN RAISE EXCEPTION 'EXIT_INVALID' USING ERRCODE='P0029';END IF;
   INSERT INTO exit_recipients(store_id,case_id,member_id,member_no,personal_encrypted) VALUES(s,cid,mid,v->>'memberNo',v->>'encrypted') ON CONFLICT(case_id,member_id) DO UPDATE SET personal_encrypted=excluded.personal_encrypted WHERE exit_recipients.redacted_at IS NULL;
  END LOOP;
  IF EXISTS(SELECT 1 FROM members m WHERE m.store_id=s AND NOT EXISTS(SELECT 1 FROM exit_recipients r WHERE r.case_id=cid AND r.member_id=m.id)) THEN RAISE EXCEPTION 'EXIT_ROSTER_INCOMPLETE' USING ERRCODE='P0029';END IF;
 END IF;
 INSERT INTO exit_commands VALUES(s,rid,cid,op,b->>'requestHash',uid,result);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'exit.'||op,result);
 RETURN result;
END $$;

CREATE FUNCTION salon_exit_roster(s uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_agg(to_jsonb(r)) FROM (SELECT id,member_no,display_name,phone_encrypted,phone_masked FROM member_current_profiles WHERE store_id=s AND salon_exit_access(s) ORDER BY id LIMIT 5001) r
$$;
CREATE FUNCTION salon_exit_lots(s uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(salon_exit_lot(s,l.id)||jsonb_build_object('memberNo',m.member_no,'name',CASE WHEN salon_store_access(s,true) THEN m.display_name ELSE NULL END,'blocked',salon_transfer_busy(s,l.id)) ORDER BY l.issued_at,l.id),'[]'::jsonb)
 FROM benefit_lots l JOIN members m ON m.store_id=l.store_id AND m.id=l.member_id WHERE l.store_id=s AND salon_exit_access(s) AND l.remaining_principal_fen+l.remaining_bonus_fen+l.remaining_unknown_fen+COALESCE(l.remaining_uses,0)>0
$$;
CREATE FUNCTION salon_exit_retention_policy(b jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old exit_retention_policies;v int;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;BEGIN
 IF salon_subscription_admin() IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_FORBIDDEN' USING ERRCODE='P0029';END IF;PERFORM pg_advisory_xact_lock(290054);
 SELECT * INTO old FROM exit_retention_policies WHERE request_id=(b->>'requestId')::uuid;IF FOUND THEN IF old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.created_by<>uid THEN RAISE EXCEPTION 'EXIT_REQUEST_CONFLICT' USING ERRCODE='P0029';END IF;RETURN;END IF;
 SELECT COALESCE(max(version),0) INTO v FROM exit_retention_policies;IF v IS DISTINCT FROM (b->>'expectedVersion')::int OR b->>'reviewed' IS DISTINCT FROM 'true' OR length(COALESCE(b->>'basis',''))<8 THEN RAISE EXCEPTION 'EXIT_INVALID' USING ERRCODE='P0029';END IF;
 INSERT INTO exit_retention_policies(version,contact_copy_days,basis,request_id,request_hash,created_by) VALUES(v+1,(b->>'contactCopyDays')::int,b->>'basis',(b->>'requestId')::uuid,b->>'requestHash',uid);
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),nullif(current_setting('app.store_id',true),'')::uuid,uid,'exit.retention_policy',uid);
END $$;
CREATE FUNCTION salon_exit_download(s uuid,cid uuid,jid uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE j exit_export_jobs;body text;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 SELECT * INTO j FROM exit_export_jobs WHERE id=jid AND store_id=s AND case_id=cid;
 IF j.id IS NULL OR j.created_by IS DISTINCT FROM uid OR salon_exit_export_authorized(s,cid,j.scopes,j.grant_id) IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_EXPORT_DENIED' USING ERRCODE='P0029';END IF;
 IF j.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'EXIT_EXPORT_EXPIRED' USING ERRCODE='P0029';END IF;
 SELECT content_encrypted INTO body FROM exit_export_payloads WHERE job_id=jid;IF body IS NULL THEN RAISE EXCEPTION 'EXIT_EXPORT_EXPIRED' USING ERRCODE='P0029';END IF;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'exit.export_downloaded',jid);
 RETURN jsonb_build_object('filename',j.filename,'hash',j.hash,'rowCount',j.row_count,'encrypted',body);
END $$;

ALTER FUNCTION salon_store_policy(uuid) RENAME TO salon_store_policy_before_exit;
REVOKE ALL ON FUNCTION salon_store_policy_before_exit(uuid) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_store_policy(s uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p jsonb;BEGIN p:=salon_store_policy_before_exit(s);
 IF p->>'mode' IN ('normal','fulfillment') AND EXISTS(SELECT 1 FROM exit_cases WHERE store_id=s AND kind='exit') THEN
  p:=p||jsonb_build_object('mode','fulfillment','reason','商家已明确退出：停止新增预付及无关新业务，保留旧权益履约、退款、查账和交接','newPrepay',false,'ordinaryService',false,'existingBenefits',true);
 END IF;RETURN p;END $$;
REVOKE ALL ON FUNCTION salon_store_policy(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION salon_exit_access(uuid),salon_exit_lot(uuid,uuid),salon_exit_fund_blockers(uuid,uuid),salon_exit_summary(uuid,uuid),salon_exit_grant_active(uuid),salon_exit_export_authorized(uuid,uuid,text[],uuid),salon_exit_tick(uuid),salon_exit_command(uuid,uuid,text,jsonb),salon_exit_roster(uuid),salon_exit_lots(uuid),salon_exit_retention_policy(jsonb),salon_exit_download(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_exit_access(uuid),salon_exit_summary(uuid,uuid),salon_exit_grant_active(uuid),salon_exit_tick(uuid),salon_exit_command(uuid,uuid,text,jsonb),salon_exit_roster(uuid),salon_exit_lots(uuid),salon_exit_retention_policy(jsonb),salon_exit_download(uuid,uuid,uuid) TO salon_runtime;
