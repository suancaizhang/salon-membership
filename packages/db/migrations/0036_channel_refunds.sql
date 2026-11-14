-- T21: refund facts are durable independently of benefit application.
CREATE TABLE channel_refund_cases (
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),kind text NOT NULL CHECK(kind IN ('service','fund','card')),
 target_id uuid NOT NULL,root_id uuid NOT NULL,member_id uuid,binding_id uuid,subject_version int,
 amount_fen bigint NOT NULL CHECK(amount_fen>=0),basis jsonb NOT NULL,title text NOT NULL,
 reason text NOT NULL CHECK(length(reason) BETWEEN 8 AND 300),evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 500),
 request_id uuid NOT NULL,request_hash text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),UNIQUE(store_id,request_id),FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id)
);
CREATE TABLE channel_refund_items (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,case_id uuid NOT NULL,method text NOT NULL CHECK(method IN ('wechat','alipay','stored','cash','external','zero')),
 fund_id uuid,amount_fen bigint NOT NULL CHECK(amount_fen>=0),observer_hash text NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','unknown','failed','manual_attention','succeeded')),
 application_state text NOT NULL DEFAULT 'pending' CHECK(application_state IN ('pending','applied','manual_attention')),
 message text NOT NULL DEFAULT '尚未执行退款',provider_refund_id text,refunded_at timestamptz,booked_at timestamptz,applied_at timestamptz,submitted_at timestamptz,
 version int NOT NULL DEFAULT 0,UNIQUE(store_id,id),UNIQUE(case_id,method),
 FOREIGN KEY(store_id,case_id) REFERENCES channel_refund_cases(store_id,id),FOREIGN KEY(store_id,fund_id) REFERENCES payment_fund_records(store_id,id),
 CHECK((method IN ('wechat','alipay'))=(fund_id IS NOT NULL)),CHECK((state='succeeded')=(booked_at IS NOT NULL)),CHECK((application_state='applied')=(applied_at IS NOT NULL))
);
CREATE UNIQUE INDEX refund_provider_identity ON channel_refund_items(fund_id,provider_refund_id) WHERE provider_refund_id IS NOT NULL;
CREATE TABLE channel_refund_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid NOT NULL,item_id uuid NOT NULL,kind text NOT NULL,message text NOT NULL,payload jsonb NOT NULL DEFAULT '{}',
 event_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(item_id,event_hash),FOREIGN KEY(store_id,item_id) REFERENCES channel_refund_items(store_id,id)
);
CREATE TABLE channel_refund_commands (
 store_id uuid NOT NULL,request_id uuid NOT NULL,case_id uuid NOT NULL,item_id uuid,action text NOT NULL,request_hash text NOT NULL,actor_id uuid NOT NULL REFERENCES users(id),
 PRIMARY KEY(store_id,request_id),FOREIGN KEY(store_id,case_id) REFERENCES channel_refund_cases(store_id,id)
);
CREATE TABLE channel_refund_parts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid NOT NULL,item_id uuid NOT NULL,hold_id uuid NOT NULL REFERENCES mixed_holds(id),
 lot_id uuid NOT NULL,member_id uuid NOT NULL,start_fen bigint NOT NULL,end_fen bigint NOT NULL,principal_fen bigint NOT NULL,bonus_fen bigint NOT NULL,applied_at timestamptz,
 FOREIGN KEY(store_id,item_id) REFERENCES channel_refund_items(store_id,id),FOREIGN KEY(store_id,lot_id,member_id) REFERENCES benefit_lots(store_id,id,member_id),
 CHECK(start_fen>=0 AND end_fen>start_fen AND principal_fen>=0 AND bonus_fen>=0 AND principal_fen+bonus_fen=end_fen-start_fen)
);
CREATE FUNCTION salon_refund_visible(cid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM channel_refund_cases c WHERE c.id=cid AND (salon_store_access(c.store_id) OR(c.member_id IS NOT NULL AND salon_benefit_access(c.store_id,c.member_id)) OR(current_setting('app.client',true)='customer' AND EXISTS(SELECT 1 FROM channel_refund_items i JOIN payment_fund_records f ON f.id=i.fund_id JOIN payment_attempts a ON a.id=f.attempt_id WHERE i.case_id=c.id AND a.payer_user_id=nullif(current_setting('app.user_id',true),'')::uuid))))
$$;
REVOKE ALL ON FUNCTION salon_refund_visible(uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_refund_visible(uuid) TO salon_runtime;
ALTER TABLE channel_refund_cases ENABLE ROW LEVEL SECURITY;ALTER TABLE channel_refund_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE channel_refund_items ENABLE ROW LEVEL SECURITY;ALTER TABLE channel_refund_items FORCE ROW LEVEL SECURITY;
ALTER TABLE channel_refund_events ENABLE ROW LEVEL SECURITY;ALTER TABLE channel_refund_events FORCE ROW LEVEL SECURITY;
ALTER TABLE channel_refund_commands ENABLE ROW LEVEL SECURITY;ALTER TABLE channel_refund_commands FORCE ROW LEVEL SECURITY;
ALTER TABLE channel_refund_parts ENABLE ROW LEVEL SECURITY;ALTER TABLE channel_refund_parts FORCE ROW LEVEL SECURITY;
CREATE POLICY refund_case_read ON channel_refund_cases FOR SELECT USING(salon_refund_visible(id));
CREATE POLICY refund_item_read ON channel_refund_items FOR SELECT USING(salon_refund_visible(case_id));
CREATE POLICY refund_event_read ON channel_refund_events FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY refund_command_read ON channel_refund_commands FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY refund_part_read ON channel_refund_parts FOR SELECT USING(salon_benefit_access(store_id,member_id));
GRANT SELECT ON channel_refund_cases,channel_refund_items,channel_refund_events,channel_refund_commands,channel_refund_parts TO salon_runtime;

CREATE FUNCTION salon_refund_target(s uuid,k text,tid uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE o orders;f payment_fund_records;m mixed_settlements;l benefit_lots;v jsonb;total bigint;used bigint;rootid uuid;memberid uuid;title text;bonus bigint:=0;uses int:=0;b jsonb;
BEGIN
 IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 IF k='service' THEN
  SELECT * INTO o FROM orders WHERE store_id=s AND id=tid AND status='completed';IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
  IF o.mixed_receipt_id IS NOT NULL THEN SELECT * INTO m FROM mixed_settlements WHERE id=o.mixed_receipt_id;END IF;
  SELECT f0.* INTO f FROM payment_fund_records f0 JOIN payment_receipts r ON r.id=f0.attempt_id AND r.provider_transaction_id=f0.provider_transaction_id AND r.amount_fen=f0.amount_fen WHERE f0.store_id=s AND r.id=COALESCE(o.payment_receipt_id,m.payment_attempt_id) AND f0.mode<>'simulation';
  IF f.id IS NULL AND m.id IS NULL THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
  total:=o.total_fen;rootid:=o.id;memberid:=o.member_id;title:='原服务单 '||left(o.id::text,8);
  b:=jsonb_build_object('fundId',f.id,'method',COALESCE(f.channel,m.method),'storedFen',COALESCE(m.stored_fen,0)::text,'supplementFen',COALESCE(m.supplement_fen,total)::text,'mixedId',m.id,'pricingVersion',o.pricing_version,'bindingId',m.binding_id,'subjectVersion',m.subject_version);
 ELSIF k='fund' THEN
  SELECT * INTO f FROM payment_fund_records WHERE store_id=s AND id=tid AND mode<>'simulation';IF NOT FOUND OR salon_fund_applied(f.id) THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
  total:=f.amount_fen;rootid:=f.root_id;title:='未应用渠道款 '||left(f.id::text,8);b:=jsonb_build_object('fundId',f.id,'method',f.channel,'storedFen','0','supplementFen',total::text);
 ELSIF k='card' THEN
  SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=tid;IF NOT FOUND OR l.return_closed_id IS NOT NULL OR l.return_lock_id IS NOT NULL THEN RAISE EXCEPTION 'REFUND_RIGHTS_CHANGED';END IF;
  SELECT f0.* INTO f FROM payment_fund_records f0 JOIN prepay_closures p ON p.payment_receipt_id=f0.attempt_id JOIN payment_receipts r ON r.id=f0.attempt_id AND r.provider_transaction_id=f0.provider_transaction_id AND r.amount_fen=f0.amount_fen WHERE p.store_id=s AND p.id=l.id AND p.funding_mode='channel' AND f0.mode<>'simulation';
  IF f.id IS NULL THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
  total:=l.remaining_principal_fen;rootid:=f.root_id;memberid:=l.member_id;bonus:=l.remaining_bonus_fen;uses:=COALESCE(l.remaining_uses,0);title:='原渠道退卡 '||left(l.id::text,8);
  b:=jsonb_build_object('fundId',f.id,'method',CASE WHEN total=0 THEN 'zero' ELSE f.channel END,'storedFen','0','supplementFen',total::text,'bonusFen',bonus::text,'uses',uses,'lotId',l.id,'bindingId',salon_purchase_binding_id(s,l.member_id),'subjectVersion',(SELECT max(version) FROM store_subject_versions WHERE store_id=s),'accountVersion',(SELECT version FROM benefit_accounts WHERE store_id=s AND member_id=l.member_id));
 ELSE RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT COALESCE(sum(amount_fen),0) INTO used FROM channel_refund_cases WHERE store_id=s AND kind=k AND target_id=tid;
 v:=jsonb_build_object('kind',k,'targetId',tid,'rootId',rootid,'title',title,'totalFen',total::text,'availableFen',(total-used)::text,'memberId',memberid,'memberName',(SELECT display_name FROM members WHERE store_id=s AND id=memberid),'bonusFen',bonus::text,'uses',uses,'basis',b);
 RETURN v||jsonb_build_object('snapshotHash',encode(sha256(convert_to(v::text,'UTF8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION salon_refund_target(uuid,text,uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_refund_target(uuid,text,uuid) TO salon_runtime;

CREATE FUNCTION salon_add_refund_item(s uuid,cid uuid,m text,fid uuid,amt bigint,b jsonb,idx int) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE iid uuid:=(b->'itemIds'->>idx)::uuid;
BEGIN INSERT INTO channel_refund_items(id,store_id,case_id,method,fund_id,amount_fen,observer_hash) VALUES(iid,s,cid,m,CASE WHEN m IN ('wechat','alipay') THEN fid END,amt,b->'itemTokens'->>idx);RETURN iid;END $$;
REVOKE ALL ON FUNCTION salon_add_refund_item(uuid,uuid,text,uuid,bigint,jsonb,int) FROM PUBLIC;
CREATE FUNCTION salon_create_channel_refund(s uuid,b jsonb,secret text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t jsonb;old channel_refund_cases;cid uuid:=(b->>'id')::uuid;amt bigint:=(b->>'amountFen')::bigint;iid uuid;storedamt bigint:=0;paidamt bigint;prior bigint;allocated bigint;cum bigint;sv bigint;total bigint;leftamt bigint;startat bigint;take bigint;pv bigint;h record;cardid uuid;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO old FROM channel_refund_cases WHERE store_id=s AND request_id=(b->>'requestId')::uuid;
 IF FOUND THEN IF old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.created_by<>uid THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN old.id;END IF;
 t:=salon_refund_target(s,b->>'kind',(b->>'targetId')::uuid);
 IF t->'basis'->>'fundId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM payment_capabilities WHERE store_id=s AND intent_key_hash=encode(sha256(convert_to(secret,'UTF8')),'hex')) THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 IF b->>'snapshotHash' IS DISTINCT FROM t->>'snapshotHash' OR b->>'rightsVerified' IS DISTINCT FROM 'true' OR amt<0 OR amt>(t->>'availableFen')::bigint OR(amt=0 AND t->>'kind'<>'card') THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
 IF EXISTS(SELECT 1 FROM channel_refund_cases c JOIN channel_refund_items i ON i.case_id=c.id WHERE c.store_id=s AND c.kind=b->>'kind' AND c.target_id=(b->>'targetId')::uuid AND (i.state<>'succeeded' OR i.application_state<>'applied')) THEN RAISE EXCEPTION 'REFUND_ALREADY_PENDING';END IF;
 INSERT INTO channel_refund_cases(id,store_id,kind,target_id,root_id,member_id,binding_id,subject_version,amount_fen,basis,title,reason,evidence,request_id,request_hash,created_by)
 VALUES(cid,s,b->>'kind',(b->>'targetId')::uuid,(t->>'rootId')::uuid,(t->>'memberId')::uuid,(t->'basis'->>'bindingId')::uuid,(t->'basis'->>'subjectVersion')::int,amt,t->'basis',t->>'title',b->>'reason',b->>'evidence',(b->>'requestId')::uuid,b->>'requestHash',uid);
 IF t->>'kind'='card' THEN
  IF amt<>(t->>'totalFen')::bigint OR(amt=0 AND (t->>'bonusFen')::bigint=0 AND (t->>'uses')::int=0) THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
  cardid:=salon_card_return_before_channel_refunds(s,cid,(t->>'targetId')::uuid,gen_random_uuid(),b->>'requestHash','request',jsonb_build_object('reason',b->>'reason','evidence',b->>'evidence','ownershipVerified',true));
  PERFORM salon_card_return_before_channel_refunds(s,cardid,NULL,gen_random_uuid(),b->>'requestHash','processing',jsonb_build_object('rightsVerified',true,'recipient','原渠道付款人','evidence',b->>'evidence'));
 END IF;
 sv:=(t->'basis'->>'storedFen')::bigint;total:=(t->>'totalFen')::bigint;
 IF sv>0 THEN
  SELECT COALESCE(sum(amount_fen),0) INTO prior FROM channel_refund_cases WHERE store_id=s AND kind='service' AND target_id=(b->>'targetId')::uuid AND id<>cid;
  SELECT COALESCE(sum(i.amount_fen),0) INTO allocated FROM channel_refund_items i JOIN channel_refund_cases c ON c.id=i.case_id WHERE c.store_id=s AND c.kind='service' AND c.target_id=(b->>'targetId')::uuid AND c.id<>cid AND i.method='stored';
  cum:=prior+amt;storedamt:=floor(cum::numeric*sv/total)::bigint;
  IF mod(cum::numeric*sv,total)>0 AND mod(cum::numeric*sv,total)>=mod(cum::numeric*(total-sv),total) THEN storedamt:=storedamt+1;END IF;
  storedamt:=storedamt-allocated;
  IF storedamt<0 OR storedamt>amt THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
  IF storedamt>0 THEN
   iid:=salon_add_refund_item(s,cid,'stored',NULL,storedamt,b,0);leftamt:=storedamt;
   FOR h IN SELECT h0.*,l.principal_fen AS original_principal,l.bonus_fen AS original_bonus FROM mixed_holds h0 JOIN benefit_lots l ON l.id=h0.lot_id WHERE h0.mixed_id=(t->'basis'->>'mixedId')::uuid AND h0.consumed_at IS NOT NULL ORDER BY h0.line_number,h0.start_fen,h0.id LOOP
    SELECT h.start_fen+COALESCE(sum(end_fen-start_fen),0) INTO startat FROM channel_refund_parts WHERE hold_id=h.id;
    take:=least(leftamt,h.end_fen-startat);IF take<=0 THEN CONTINUE;END IF;
    pv:=floor((startat+take)::numeric*h.original_principal/(h.original_principal+h.original_bonus))-floor(startat::numeric*h.original_principal/(h.original_principal+h.original_bonus));
    INSERT INTO channel_refund_parts(store_id,item_id,hold_id,lot_id,member_id,start_fen,end_fen,principal_fen,bonus_fen) VALUES(s,iid,h.id,h.lot_id,h.member_id,startat,startat+take,pv,take-pv);leftamt:=leftamt-take;EXIT WHEN leftamt=0;
   END LOOP;
   IF leftamt<>0 THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
  END IF;
 END IF;
 paidamt:=amt-storedamt;
 IF paidamt>0 OR(t->>'kind'='card' AND amt=0) THEN iid:=salon_add_refund_item(s,cid,t->'basis'->>'method',(t->'basis'->>'fundId')::uuid,paidamt,b,CASE WHEN storedamt>0 THEN 1 ELSE 0 END);END IF;
 IF EXISTS(SELECT 1 FROM channel_refund_items i JOIN payment_fund_records f ON f.id=i.fund_id WHERE i.case_id=cid AND (SELECT sum(amount_fen) FROM channel_refund_items WHERE fund_id=f.id)>f.amount_fen) THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'channel_refund.created',cid);RETURN cid;
END $$;
REVOKE ALL ON FUNCTION salon_create_channel_refund(uuid,jsonb,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_create_channel_refund(uuid,jsonb,text) TO salon_runtime;

CREATE FUNCTION salon_refund_context(iid uuid,secret text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE i channel_refund_items;BEGIN SELECT * INTO i FROM channel_refund_items WHERE id=iid;IF i.id IS NULL OR i.observer_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'refund observer denied' USING ERRCODE='42501';END IF;
 RETURN jsonb_build_object('item',to_jsonb(i),'case',(SELECT to_jsonb(c) FROM channel_refund_cases c WHERE c.id=i.case_id),'fund',(SELECT to_jsonb(f) FROM payment_fund_records f WHERE f.id=i.fund_id),'attempt',(SELECT to_jsonb(a) FROM payment_attempts a JOIN payment_fund_records f ON f.attempt_id=a.id WHERE f.id=i.fund_id));END $$;
REVOKE ALL ON FUNCTION salon_refund_context(uuid,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_refund_context(uuid,text) TO salon_runtime;
CREATE FUNCTION salon_observe_refund(iid uuid,secret text,e jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE i channel_refund_items;f payment_fund_records;a payment_attempts;at timestamptz:=clock_timestamp();ok boolean;
BEGIN
 SELECT * INTO i FROM channel_refund_items WHERE id=iid;PERFORM pg_advisory_xact_lock(hashtextextended(i.store_id::text,2));SELECT * INTO i FROM channel_refund_items WHERE id=iid;
 IF i.id IS NULL OR i.observer_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'refund observer denied' USING ERRCODE='42501';END IF;
 SELECT * INTO f FROM payment_fund_records WHERE id=i.fund_id;SELECT * INTO a FROM payment_attempts WHERE id=f.attempt_id;
 ok:=i.method IN ('wechat','alipay') AND e->>'itemId'=iid::text AND e->>'channel'=i.method AND e->>'outRefundNo'=replace(iid::text,'-','') AND e->>'outTradeNo'=replace(a.id::text,'-','') AND e->>'transactionId'=f.provider_transaction_id AND e->>'amountFen'=i.amount_fen::text AND e->>'totalFen'=f.amount_fen::text;
 IF i.method='wechat' THEN ok:=ok AND e->>'merchantId'=a.wechat_binding->>'spMerchantId' AND e->>'subMerchantId'=a.wechat_binding->>'subMerchantId';ELSE ok:=ok AND e->>'appId'=a.alipay_binding->>'appId' AND e->>'sellerId'=a.alipay_binding->>'sellerId';END IF;
 IF ok IS NOT TRUE OR e->>'state' NOT IN ('pending','unknown','failed','manual_attention','succeeded') OR(e->>'state'='succeeded' AND (COALESCE(e->>'providerRefundId','')='' OR (e->>'refundAt')::timestamptz IS NULL OR(e->>'refundAt')::timestamptz>at+interval '5 minutes')) THEN RAISE EXCEPTION 'REFUND_RESPONSE_MISMATCH';END IF;
 INSERT INTO channel_refund_events(store_id,item_id,kind,message,payload,event_hash) VALUES(i.store_id,iid,'channel',e->>'message',e,encode(sha256(convert_to(e::text,'UTF8')),'hex')) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN;END IF;
 IF i.state<>'succeeded' THEN UPDATE channel_refund_items SET state=e->>'state',message=e->>'message',provider_refund_id=CASE WHEN e->>'state'='succeeded' THEN e->>'providerRefundId' ELSE provider_refund_id END,refunded_at=CASE WHEN e->>'state'='succeeded' THEN (e->>'refundAt')::timestamptz END,booked_at=CASE WHEN e->>'state'='succeeded' THEN at END,submitted_at=COALESCE(submitted_at,at),version=version+1 WHERE id=iid;END IF;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) SELECT gen_random_uuid(),i.store_id,c.created_by,'channel_refund.observed',iid FROM channel_refund_cases c WHERE c.id=i.case_id;
END $$;
REVOKE ALL ON FUNCTION salon_observe_refund(uuid,text,jsonb) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_observe_refund(uuid,text,jsonb) TO salon_runtime;
CREATE FUNCTION salon_apply_refund_item(s uuid,iid uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE i channel_refund_items;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO i FROM channel_refund_items WHERE store_id=s AND id=iid;IF i.id IS NULL THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 IF i.application_state='applied' THEN RETURN;END IF;
 IF i.state='succeeded' THEN UPDATE channel_refund_items SET application_state='applied',applied_at=clock_timestamp(),version=version+1 WHERE id=iid;END IF;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,nullif(current_setting('app.user_id',true),'')::uuid,'channel_refund.applied',iid);
END $$;
REVOKE ALL ON FUNCTION salon_apply_refund_item(uuid,uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_apply_refund_item(uuid,uuid) TO salon_runtime;
CREATE FUNCTION salon_refund_command(s uuid,cid uuid,b jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old channel_refund_commands;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s,true) IS NOT TRUE OR NOT EXISTS(SELECT 1 FROM channel_refund_cases WHERE store_id=s AND id=cid) THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO old FROM channel_refund_commands WHERE store_id=s AND request_id=(b->>'requestId')::uuid;IF FOUND THEN IF old.case_id<>cid OR old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.actor_id<>uid THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 INSERT INTO channel_refund_commands VALUES(s,(b->>'requestId')::uuid,cid,NULL,b->>'action',b->>'requestHash',uid);
END $$;
REVOKE ALL ON FUNCTION salon_refund_command(uuid,uuid,jsonb) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_refund_command(uuid,uuid,jsonb) TO salon_runtime;

-- Channel returns use the existing lot freeze and original unit inventory, with a channel receipt.
ALTER TABLE card_return_receipts ADD COLUMN funding_mode text NOT NULL DEFAULT 'cash' CHECK(funding_mode IN ('cash','channel'));
ALTER TABLE card_return_receipts ADD COLUMN refund_item_id uuid REFERENCES channel_refund_items(id);
ALTER TABLE card_return_receipts ADD CHECK((funding_mode='channel')=(refund_item_id IS NOT NULL));
CREATE OR REPLACE FUNCTION guard_channel_cash_return() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF EXISTS(SELECT 1 FROM prepay_closures WHERE store_id=NEW.store_id AND id=NEW.lot_id AND funding_mode='channel') AND NOT EXISTS(SELECT 1 FROM channel_refund_cases WHERE store_id=NEW.store_id AND id=NEW.id AND kind='card' AND target_id=NEW.lot_id) THEN RAISE EXCEPTION 'CHANNEL_REFUND_REQUIRED';END IF;RETURN NEW;END $$;
ALTER FUNCTION salon_card_return_command(uuid,uuid,uuid,uuid,text,text,jsonb) RENAME TO salon_card_return_before_channel_refunds;
REVOKE ALL ON FUNCTION salon_card_return_before_channel_refunds(uuid,uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_card_return_command(s uuid,cid uuid,lid uuid,rid uuid,rh text,op text,b jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF EXISTS(SELECT 1 FROM channel_refund_cases WHERE store_id=s AND id=cid AND kind='card') THEN RAISE EXCEPTION 'CHANNEL_REFUND_REQUIRED';END IF;RETURN salon_card_return_before_channel_refunds(s,cid,lid,rid,rh,op,b);END $$;
REVOKE ALL ON FUNCTION salon_card_return_command(uuid,uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_card_return_command(uuid,uuid,uuid,uuid,text,text,jsonb) TO salon_runtime;

ALTER TABLE benefit_entries ADD COLUMN channel_refund_item_id uuid REFERENCES channel_refund_items(id);
DO $$ DECLARE n text;d text;BEGIN
 SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid='benefit_entries'::regclass AND conname='benefit_entries_check';
 ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_check;
 EXECUTE 'ALTER TABLE benefit_entries ADD CONSTRAINT benefit_entries_check CHECK ('||substring(d from 7)||' OR (kind=''mixed_restoration'' AND channel_refund_item_id IS NOT NULL AND mixed_id IS NOT NULL AND settlement_id IS NULL AND principal_fen>=0 AND bonus_fen>=0 AND principal_fen+bonus_fen>0 AND uses_delta=0 AND reversal_id IS NULL AND restoration_id IS NULL AND card_return_id IS NULL))';
 SELECT conname INTO n FROM pg_constraint WHERE conrelid='benefit_entries'::regclass AND contype='c' AND conname<>'benefit_entries_check' AND pg_get_constraintdef(oid) LIKE '%mixed_consumption%';
 EXECUTE format('ALTER TABLE benefit_entries DROP CONSTRAINT %I',n);
END $$;
ALTER TABLE benefit_entries ADD CHECK((kind IN ('mixed_consumption','mixed_restoration'))=(mixed_id IS NOT NULL));
ALTER TABLE benefit_entries ADD CHECK((kind='mixed_restoration')=(channel_refund_item_id IS NOT NULL));
DROP INDEX mixed_lot_debit;
CREATE UNIQUE INDEX mixed_lot_debit ON benefit_entries(store_id,mixed_id,lot_id) WHERE kind='mixed_consumption';
CREATE UNIQUE INDEX mixed_lot_credit ON benefit_entries(store_id,channel_refund_item_id,lot_id) WHERE channel_refund_item_id IS NOT NULL;
CREATE OR REPLACE FUNCTION salon_stored_unspent(s uuid,lid uuid) RETURNS int8multirange LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT salon_stored_unspent_before_mixed(s,lid)-COALESCE((SELECT range_agg(r) FROM mixed_holds h CROSS JOIN LATERAL unnest(int8multirange(int8range(h.start_fen,h.end_fen,'[)'))-COALESCE((SELECT range_agg(int8range(p.start_fen,p.end_fen,'[)')) FROM channel_refund_parts p WHERE p.hold_id=h.id AND p.applied_at IS NOT NULL),'{}'::int8multirange)) q(r) WHERE h.store_id=s AND h.lot_id=lid AND h.consumed_at IS NOT NULL),'{}'::int8multirange)
$$;

CREATE FUNCTION salon_fund_refunded(fid uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT COALESCE(sum(amount_fen),0)::bigint FROM channel_refund_items WHERE fund_id=fid AND state='succeeded' $$;
CREATE FUNCTION salon_fund_outstanding(fid uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT amount_fen-salon_fund_refunded(fid) FROM payment_fund_records WHERE id=fid $$;
REVOKE ALL ON FUNCTION salon_fund_refunded(uuid),salon_fund_outstanding(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_fund_refunded(uuid),salon_fund_outstanding(uuid) TO salon_runtime;
CREATE OR REPLACE FUNCTION salon_root_unapplied(s uuid,rid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT EXISTS(SELECT 1 FROM payment_fund_records WHERE store_id=s AND root_id=rid AND NOT salon_fund_applied(id) AND salon_fund_outstanding(id)>0) $$;

CREATE OR REPLACE FUNCTION salon_apply_refund_item(s uuid,iid uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE i channel_refund_items;c channel_refund_cases;l benefit_lots;ba benefit_accounts;locked card_return_events;pv bigint;gv bigint;idx int:=0;x record;at timestamptz:=clock_timestamp();uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;aid uuid;m mixed_settlements;pa payment_attempts;held prepay_reservations;ready boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO i FROM channel_refund_items WHERE store_id=s AND id=iid;IF i.id IS NULL THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO c FROM channel_refund_cases WHERE id=i.case_id;
 IF i.application_state='applied' THEN RETURN;END IF;
 IF i.method='stored' OR c.kind='card' THEN
  ready:=c.binding_id IS NOT DISTINCT FROM salon_purchase_binding_id(s,c.member_id) AND c.subject_version IS NOT DISTINCT FROM (SELECT max(version) FROM store_subject_versions WHERE store_id=s) AND NOT EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=c.member_id AND released_at IS NULL);
  IF i.method='stored' THEN ready:=ready AND NOT EXISTS(SELECT 1 FROM channel_refund_parts p JOIN benefit_lots bl ON bl.id=p.lot_id WHERE p.item_id=iid AND (bl.return_lock_id IS NOT NULL OR bl.return_closed_id IS NOT NULL));
  ELSE
   SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=c.target_id FOR UPDATE;SELECT * INTO locked FROM card_return_events WHERE id=l.return_lock_id AND case_id=c.id;
   ready:=ready AND locked.id IS NOT NULL AND l.return_closed_id IS NULL AND l.remaining_principal_fen=i.amount_fen AND l.remaining_bonus_fen=(c.basis->>'bonusFen')::bigint AND COALESCE(l.remaining_uses,0)=(c.basis->>'uses')::int;
  END IF;
  IF ready IS NOT TRUE THEN UPDATE channel_refund_items SET application_state='manual_attention',message=CASE WHEN state='succeeded' THEN '渠道款已实际退妥；原权益或权利人变化，保留原冻结，待人工核实' ELSE '原权益、主体或权利人变化，未恢复权益，待人工核实' END,version=version+1 WHERE id=iid;RETURN;END IF;
 END IF;
 IF i.method='stored' THEN
  SELECT * INTO ba FROM benefit_accounts WHERE store_id=s AND member_id=c.member_id FOR UPDATE;
  UPDATE channel_refund_parts SET applied_at=at WHERE item_id=iid;
  SELECT sum(principal_fen),sum(bonus_fen) INTO pv,gv FROM channel_refund_parts WHERE item_id=iid;
  FOR x IN SELECT lot_id,sum(principal_fen) AS p,sum(bonus_fen) AS g FROM channel_refund_parts WHERE item_id=iid GROUP BY lot_id ORDER BY lot_id LOOP
   idx:=idx+1;UPDATE benefit_lots SET consumed_fen=consumed_fen-x.p-x.g,remaining_principal_fen=remaining_principal_fen+x.p,remaining_bonus_fen=remaining_bonus_fen+x.g WHERE id=x.lot_id;
   INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,mixed_id,channel_refund_item_id) VALUES(gen_random_uuid(),s,c.member_id,x.lot_id,'mixed_restoration',x.p,x.g,ba.version+idx,at,(c.basis->>'mixedId')::uuid,iid);
  END LOOP;
  UPDATE benefit_accounts SET principal_fen=principal_fen+pv,bonus_fen=bonus_fen+gv,version=version+idx WHERE store_id=s AND member_id=c.member_id;
  UPDATE channel_refund_items SET state='succeeded',booked_at=at,refunded_at=at,message='按原消费坐标恢复本金和赠额，本子项不退现金' WHERE id=iid;
 ELSIF c.kind='card' AND (i.state='succeeded' OR i.method='zero') THEN
  SELECT * INTO ba FROM benefit_accounts WHERE store_id=s AND member_id=c.member_id FOR UPDATE;
  INSERT INTO card_return_events(id,store_id,case_id,lot_id,member_id,kind,reason,details,created_by,created_at) VALUES(iid,s,c.id,l.id,l.member_id,'completed','原渠道退款已确认，注销原剩余权益',jsonb_build_object('refundItemId',iid,'channel',i.method),uid,at);
  INSERT INTO card_return_receipts(id,store_id,case_id,lot_id,member_id,amount_fen,cancelled_bonus_fen,cancelled_uses,recipient,evidence,occurred_at,booked_at,funding_mode,refund_item_id) VALUES(iid,s,c.id,l.id,l.member_id,i.amount_fen,l.remaining_bonus_fen,COALESCE(l.remaining_uses,0),'原渠道付款人','可信原渠道退款凭证 '||COALESCE(i.provider_refund_id,'零本金注销'),COALESCE(i.refunded_at,at),at,'channel',iid);
  IF l.kind='punch_card' THEN INSERT INTO card_return_units SELECT s,u.card_id,u.ordinal,u.principal_fen,l.member_id,iid FROM punch_card_units u WHERE u.store_id=s AND u.card_id=l.id AND NOT EXISTS(SELECT 1 FROM punch_card_claims q WHERE q.store_id=s AND q.card_id=l.id AND q.ordinal=u.ordinal AND q.reversal_id IS NULL AND q.restoration_id IS NULL);END IF;
  UPDATE benefit_lots SET return_lock_id=NULL,return_closed_id=iid,consumed_fen=principal_fen+bonus_fen,remaining_principal_fen=0,remaining_bonus_fen=0,remaining_uses=CASE WHEN kind='punch_card' THEN 0 ELSE NULL END WHERE id=l.id;
  INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,uses_delta,card_return_id) VALUES(gen_random_uuid(),s,c.member_id,l.id,'card_return',-l.remaining_principal_fen,-l.remaining_bonus_fen,ba.version+1,at,-COALESCE(l.remaining_uses,0),iid);
  UPDATE benefit_accounts SET principal_fen=principal_fen-l.remaining_principal_fen,bonus_fen=bonus_fen-l.remaining_bonus_fen,version=version+1 WHERE store_id=s AND member_id=c.member_id;
  IF i.method='zero' THEN UPDATE channel_refund_items SET state='succeeded',booked_at=at,refunded_at=at,message='零本金权益已注销，本次没有渠道资金支出' WHERE id=iid;END IF;
 END IF;
 IF c.kind='fund' AND i.state='succeeded' THEN
  SELECT a.* INTO pa FROM payment_attempts a JOIN payment_fund_records f ON f.attempt_id=a.id WHERE f.id=i.fund_id;
  IF NOT EXISTS(SELECT 1 FROM payment_fund_records WHERE attempt_id=pa.id AND (salon_fund_applied(id) OR salon_fund_outstanding(id)>0)) THEN
   UPDATE payment_attempts SET state='closed',review_reason='原未应用款已退妥，原支付不再应用' WHERE id=pa.id;
   SELECT * INTO m FROM mixed_settlements WHERE id=pa.mixed_id;
   IF m.id IS NOT NULL AND m.state NOT IN ('completed','cancelled') THEN UPDATE mixed_holds SET released_at=at WHERE mixed_id=m.id AND consumed_at IS NULL AND released_at IS NULL;UPDATE mixed_settlements SET state='cancelled',cancel_reason='原未应用补款已原路退妥',cancelled_by=uid WHERE id=m.id;END IF;
   SELECT * INTO held FROM prepay_reservations WHERE id=pa.reservation_id;
   IF held.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM prepay_closures WHERE reservation_id=held.id) THEN INSERT INTO prepay_closures(id,store_id,member_id,reservation_id,kind,amount_fen,principal_fen,bonus_fen,booked_at,reason,request_id,request_hash,confirmed_by,funding_mode) VALUES(gen_random_uuid(),s,held.member_id,held.id,'cancelled',held.amount_fen,0,0,at,'未应用渠道款已原路退妥',gen_random_uuid(),'refund:'||iid::text,uid,'channel');END IF;
  END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM channel_refund_items WHERE id=iid AND state='succeeded') THEN UPDATE channel_refund_items SET application_state='applied',applied_at=at,version=version+1 WHERE id=iid;INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'channel_refund.applied',iid);END IF;
END $$;

CREATE FUNCTION salon_refund_note(s uuid,iid uuid,b jsonb,actual boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE i channel_refund_items;old channel_refund_commands;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;at timestamptz:=clock_timestamp();BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO i FROM channel_refund_items WHERE store_id=s AND id=iid;IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_NOT_FOUND';END IF;
 SELECT * INTO old FROM channel_refund_commands WHERE store_id=s AND request_id=(b->>'requestId')::uuid;IF FOUND THEN IF old.item_id IS DISTINCT FROM iid OR old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.actor_id<>uid THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 IF i.version IS DISTINCT FROM (b->>'expectedVersion')::int OR length(COALESCE(b->>'evidence','')) NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
 IF actual THEN
  IF i.method NOT IN ('cash','external') OR i.state='succeeded' OR b->>'actualRefunded' IS DISTINCT FROM 'true' OR(b->>'amountFen')::bigint<>i.amount_fen OR length(COALESCE(b->>'recipient','')) NOT BETWEEN 1 AND 80 OR(b->>'occurredAt')::timestamptz IS NULL OR(b->>'occurredAt')::timestamptz>at OR(b->>'occurredAt')::timestamptz<(SELECT created_at FROM channel_refund_cases WHERE id=i.case_id) THEN RAISE EXCEPTION 'REFUND_CHANGED';END IF;
  UPDATE channel_refund_items SET state='succeeded',booked_at=at,refunded_at=(b->>'occurredAt')::timestamptz,message='实际人工退付已留接收人及凭据',version=version+1 WHERE id=iid;
 ELSE UPDATE channel_refund_items SET version=version+1 WHERE id=iid;END IF;
 INSERT INTO channel_refund_commands VALUES(s,(b->>'requestId')::uuid,i.case_id,iid,CASE WHEN actual THEN 'manual_payment' ELSE 'manual_followup' END,b->>'requestHash',uid);
 INSERT INTO channel_refund_events(store_id,item_id,kind,message,payload,event_hash) VALUES(s,iid,CASE WHEN actual THEN 'manual_payment' ELSE 'manual_followup' END,b->>'evidence',b,b->>'requestHash');
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'channel_refund.manual_recorded',iid);
END $$;
REVOKE ALL ON FUNCTION salon_refund_note(uuid,uuid,jsonb,boolean) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_refund_note(uuid,uuid,jsonb,boolean) TO salon_runtime;

-- Retrying a refunded payment observation cannot fulfil it again.
CREATE FUNCTION salon_attempt_refunding(aid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT EXISTS(SELECT 1 FROM channel_refund_items i JOIN channel_refund_cases c ON c.id=i.case_id JOIN payment_fund_records f ON f.id=i.fund_id WHERE f.attempt_id=aid AND c.kind='fund') $$;
REVOKE ALL ON FUNCTION salon_attempt_refunding(uuid) FROM PUBLIC;
ALTER FUNCTION salon_apply_mixed(uuid) RENAME TO salon_apply_mixed_before_refunds;
REVOKE ALL ON FUNCTION salon_apply_mixed_before_refunds(uuid) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_apply_mixed(mid uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF salon_attempt_refunding((SELECT payment_attempt_id FROM mixed_settlements WHERE id=mid)) THEN RETURN;END IF;PERFORM salon_apply_mixed_before_refunds(mid);END $$;
REVOKE ALL ON FUNCTION salon_apply_mixed(uuid) FROM PUBLIC;
ALTER FUNCTION salon_apply_purchase_payment(uuid,boolean) RENAME TO salon_apply_purchase_before_refunds;
REVOKE ALL ON FUNCTION salon_apply_purchase_before_refunds(uuid,boolean) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_apply_purchase_payment(aid uuid,authorized boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF salon_attempt_refunding(aid) THEN RETURN;END IF;PERFORM salon_apply_purchase_before_refunds(aid,authorized);END $$;
REVOKE ALL ON FUNCTION salon_apply_purchase_payment(uuid,boolean) FROM PUBLIC;
CREATE FUNCTION guard_refund_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF NEW.status='completed' AND OLD.status='draft' AND salon_attempt_refunding(NEW.payment_receipt_id) THEN RETURN OLD;END IF;RETURN NEW;END $$;
CREATE TRIGGER refund_order_guard BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_refund_order();
ALTER FUNCTION salon_observe_payment(uuid,text,jsonb,boolean) RENAME TO salon_observe_payment_before_refunds;
REVOKE ALL ON FUNCTION salon_observe_payment_before_refunds(uuid,text,jsonb,boolean) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_observe_payment(aid uuid,secret text,e jsonb,authorized boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 PERFORM salon_observe_payment_before_refunds(aid,secret,e,authorized);
 IF salon_attempt_refunding(aid) AND NOT EXISTS(SELECT 1 FROM payment_fund_records WHERE attempt_id=aid AND salon_fund_applied(id)) THEN UPDATE payment_attempts SET state=CASE WHEN EXISTS(SELECT 1 FROM payment_fund_records WHERE attempt_id=aid AND salon_fund_outstanding(id)>0) THEN 'review' ELSE 'closed' END,review_reason='原款正在退款或已退妥，保留原资金与退款历史，不再应用' WHERE id=aid;END IF;
END $$;
REVOKE ALL ON FUNCTION salon_observe_payment(uuid,text,jsonb,boolean) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_observe_payment(uuid,text,jsonb,boolean) TO salon_runtime;

CREATE FUNCTION guard_refund_return() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF NEW.return_lock_id IS NOT NULL AND OLD.return_lock_id IS NULL AND EXISTS(SELECT 1 FROM channel_refund_parts p JOIN channel_refund_items i ON i.id=p.item_id WHERE p.lot_id=NEW.id AND i.application_state<>'applied') THEN RAISE EXCEPTION 'REFUND_RIGHTS_CHANGED';END IF;RETURN NEW;END $$;
CREATE TRIGGER refund_return_guard BEFORE UPDATE ON benefit_lots FOR EACH ROW EXECUTE FUNCTION guard_refund_return();

CREATE FUNCTION check_channel_refund_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE cid uuid;BEGIN
 IF TG_TABLE_NAME='channel_refund_cases' THEN cid:=NEW.id;ELSIF TG_TABLE_NAME='channel_refund_items' THEN cid:=NEW.case_id;ELSE SELECT case_id INTO cid FROM channel_refund_items WHERE id=NEW.item_id;END IF;
 IF EXISTS(SELECT 1 FROM channel_refund_cases c WHERE c.id=cid AND c.amount_fen<>(SELECT COALESCE(sum(amount_fen),0) FROM channel_refund_items WHERE case_id=cid))
 OR EXISTS(SELECT 1 FROM channel_refund_items i JOIN payment_fund_records f ON f.id=i.fund_id WHERE i.case_id=cid AND ((SELECT sum(amount_fen) FROM channel_refund_items WHERE fund_id=f.id)>f.amount_fen OR(i.application_state='applied' AND i.state<>'succeeded')))
 OR EXISTS(SELECT 1 FROM channel_refund_items i WHERE i.case_id=cid AND i.method='stored' AND (i.amount_fen<>(SELECT COALESCE(sum(end_fen-start_fen),0) FROM channel_refund_parts WHERE item_id=i.id) OR(i.application_state='applied' AND (i.state<>'succeeded' OR EXISTS(SELECT 1 FROM channel_refund_parts WHERE item_id=i.id AND applied_at IS NULL)))))
 OR EXISTS(SELECT 1 FROM channel_refund_parts p JOIN mixed_holds h ON h.id=p.hold_id JOIN benefit_lots l ON l.id=p.lot_id WHERE p.item_id IN (SELECT id FROM channel_refund_items WHERE case_id=cid) AND(p.start_fen<h.start_fen OR p.end_fen>h.end_fen OR h.consumed_at IS NULL OR p.lot_id<>h.lot_id OR p.member_id<>h.member_id OR p.principal_fen<>floor(p.end_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor(p.start_fen::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen)) OR EXISTS(SELECT 1 FROM channel_refund_parts p2 WHERE p2.hold_id=p.hold_id AND p2.id<>p.id AND int8range(p.start_fen,p.end_fen,'[)') && int8range(p2.start_fen,p2.end_fen,'[)')))) THEN RAISE EXCEPTION 'refund source, limits and original parts must commit together' USING ERRCODE='23514';END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER channel_refund_case_bundle AFTER INSERT ON channel_refund_cases DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_channel_refund_bundle();
CREATE CONSTRAINT TRIGGER channel_refund_item_bundle AFTER INSERT OR UPDATE ON channel_refund_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_channel_refund_bundle();
CREATE CONSTRAINT TRIGGER channel_refund_part_bundle AFTER INSERT OR UPDATE ON channel_refund_parts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_channel_refund_bundle();

CREATE OR REPLACE FUNCTION check_stored_inventory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;v bigint;p bigint;g bigint;free bigint;c card_return_receipts;
BEGIN
 FOR l IN SELECT * FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id AND kind='stored_value' LOOP
 SELECT COALESCE(sum(end_fen-start_fen),0),COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_allocations WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT v-COALESCE(sum(end_fen-start_fen),0),p-COALESCE(sum(principal_fen),0),g-COALESCE(sum(bonus_fen),0) INTO v,p,g FROM benefit_restoration_parts WHERE store_id=l.store_id AND lot_id=l.id;
 SELECT v+COALESCE(sum(end_fen-start_fen),0),p+COALESCE(sum(principal_fen),0),g+COALESCE(sum(bonus_fen),0) INTO v,p,g FROM mixed_holds WHERE store_id=l.store_id AND lot_id=l.id AND consumed_at IS NOT NULL;
 SELECT v-COALESCE(sum(end_fen-start_fen),0),p-COALESCE(sum(principal_fen),0),g-COALESCE(sum(bonus_fen),0) INTO v,p,g FROM channel_refund_parts WHERE store_id=l.store_id AND lot_id=l.id AND applied_at IS NOT NULL;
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

CREATE OR REPLACE FUNCTION guard_abandoned_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF OLD.status='cancelled' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'abandoned order is immutable';END IF;
 IF NEW.status='cancelled' AND (NOT EXISTS(SELECT 1 FROM payment_resolution_commands c LEFT JOIN payment_attempts a ON a.id=c.attempt_id WHERE c.id=NEW.abandoned_command_id AND c.store_id=NEW.store_id AND c.state='applied' AND c.action='abandon' AND (a.order_id=NEW.id OR c.order_id=NEW.id))
 OR EXISTS(SELECT 1 FROM payment_fund_records WHERE store_id=NEW.store_id AND root_id=NEW.id AND salon_fund_outstanding(id)>0)) THEN RAISE EXCEPTION 'RESOLUTION_UNPAID_REQUIRED';END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION salon_abandon_draft_order(s uuid,oid uuid,b jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old payment_resolution_commands;o orders;m mixed_settlements;uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));IF salon_store_access(s) IS NOT TRUE THEN RAISE EXCEPTION 'RESOLUTION_NOT_FOUND';END IF;
 SELECT * INTO old FROM payment_resolution_commands WHERE id=(b->>'requestId')::uuid;
 IF FOUND THEN IF old.store_id<>s OR old.order_id IS DISTINCT FROM oid OR old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.created_by<>uid THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN;END IF;
 SELECT * INTO o FROM orders WHERE store_id=s AND id=oid;
 IF NOT FOUND THEN RAISE EXCEPTION 'RESOLUTION_NOT_FOUND';END IF;
 IF o.status<>'draft' OR o.pricing_version IS DISTINCT FROM (b->>'expectedPricingVersion')::int OR b->>'verifiedNoManualFunds' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'RESOLUTION_CHANGED';END IF;
 IF EXISTS(SELECT 1 FROM payment_attempts WHERE store_id=s AND order_id=oid AND state NOT IN ('closed','failed')) OR EXISTS(SELECT 1 FROM payment_fund_records WHERE store_id=s AND root_id=oid AND salon_fund_outstanding(id)>0)
  OR EXISTS(SELECT 1 FROM mixed_manual_payments WHERE store_id=s AND order_id=oid)  THEN RAISE EXCEPTION 'RESOLUTION_UNPAID_REQUIRED';END IF;
 SELECT * INTO m FROM mixed_settlements WHERE store_id=s AND id=o.mixed_plan_id;
 IF m.id IS NOT NULL AND m.state NOT IN ('completed','cancelled') THEN PERFORM salon_mixed_command(s,m.id,'cancel',jsonb_build_object('requestId',b->>'requestId','requestHash',b->>'requestHash','noSupplementReceived',true,'reason',b->>'reason'));END IF;
 INSERT INTO payment_resolution_commands(id,store_id,order_id,request_hash,action,reason,created_by,state) VALUES((b->>'requestId')::uuid,s,oid,b->>'requestHash','abandon',b->>'reason',uid,'applied');
 UPDATE orders SET status='cancelled',abandoned_command_id=(b->>'requestId')::uuid WHERE store_id=s AND id=oid;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,uid,'order.draft_abandoned',oid);
END $$;

CREATE OR REPLACE FUNCTION salon_resolution_context(aid uuid,v jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;d payment_resolution_commands;unapplied bigint;
BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;SELECT c.* INTO d FROM payment_resolution_links l JOIN payment_resolution_commands c ON c.id=l.command_id WHERE l.attempt_id=aid;
 SELECT COALESCE(sum(salon_fund_outstanding(id)),0) INTO unapplied FROM payment_fund_records WHERE attempt_id=aid AND NOT salon_fund_applied(id);
 RETURN v||jsonb_build_object('canPrepare',COALESCE((v->>'canPrepare')::boolean,true) AND d.id IS NULL AND NOT salon_root_unapplied(a.store_id,salon_payment_resolution_root(aid)),
 'handling',CASE WHEN d.id IS NOT NULL OR unapplied>0 OR salon_root_unapplied(a.store_id,salon_payment_resolution_root(aid)) THEN jsonb_build_object('retired',d.id IS NOT NULL,'action',d.action,'method',d.method,'unappliedFen',unapplied::text,'rootBlocked',salon_root_unapplied(a.store_id,salon_payment_resolution_root(aid))) ELSE NULL END);
END $$;

CREATE FUNCTION guard_channel_refund_ledger() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF NEW.kind='mixed_restoration' AND current_user='salon_runtime' THEN RAISE EXCEPTION 'refund ledger requires controlled application' USING ERRCODE='42501';END IF;RETURN NEW;END $$;
CREATE TRIGGER channel_refund_ledger_guard BEFORE INSERT ON benefit_entries FOR EACH ROW EXECUTE FUNCTION guard_channel_refund_ledger();
