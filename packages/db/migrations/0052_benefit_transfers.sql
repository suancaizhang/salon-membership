-- Original purchases, claims and ledger members are immutable facts. Only the lot's
-- current holder changes, together with balanced, append-only transfer entries.
ALTER TABLE benefit_lots ADD COLUMN original_member_id uuid;
UPDATE benefit_lots SET original_member_id=member_id;
ALTER TABLE benefit_lots ALTER COLUMN original_member_id SET NOT NULL;
ALTER TABLE benefit_lots ADD COLUMN last_transfer_id uuid;
ALTER TABLE benefit_lots ADD COLUMN fulfillment_subject_version int;
ALTER TABLE benefit_lots ADD UNIQUE(store_id,id);
ALTER TABLE benefit_lots ADD FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id);
ALTER TABLE benefit_lots ADD FOREIGN KEY(store_id,fulfillment_subject_version) REFERENCES store_subject_versions(store_id,version);

-- Historical child rows keep their member snapshots, not a cascading current owner.
DO $$ DECLARE c record;cols text;BEGIN
 FOR c IN SELECT * FROM pg_constraint WHERE contype='f' AND confrelid='benefit_lots'::regclass AND array_length(confkey,1)=3 LOOP
  SELECT string_agg(quote_ident(a.attname),',' ORDER BY k.ord) INTO cols FROM unnest(c.conkey) WITH ORDINALITY k(num,ord)
   JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num WHERE k.ord<=2;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',c.conrelid::regclass,c.conname);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY(%s) REFERENCES benefit_lots(store_id,id) DEFERRABLE INITIALLY DEFERRED',c.conrelid::regclass,c.conname,cols);
 END LOOP;
 FOR c IN SELECT * FROM pg_constraint WHERE contype='f' AND conrelid='benefit_lots'::regclass AND confrelid IN ('prepay_closures'::regclass,'member_opening_rows'::regclass) LOOP
  SELECT string_agg(CASE WHEN a.attname='member_id' THEN 'original_member_id' ELSE quote_ident(a.attname) END,',' ORDER BY k.ord) INTO cols
   FROM unnest(c.conkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num;
  EXECUTE format('ALTER TABLE benefit_lots DROP CONSTRAINT %I',c.conname);
  EXECUTE format('ALTER TABLE benefit_lots ADD CONSTRAINT %I FOREIGN KEY(%s) REFERENCES %s(store_id,id,member_id)',c.conname,cols,c.confrelid::regclass);
 END LOOP;
END $$;

CREATE TABLE benefit_transfers(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,lot_id uuid NOT NULL,from_member_id uuid NOT NULL,to_member_id uuid NOT NULL,
 previous_transfer_id uuid REFERENCES benefit_transfers(id),quote jsonb NOT NULL,evidence_encrypted text NOT NULL,
 request_id uuid NOT NULL,request_hash text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),UNIQUE(store_id,request_id),CHECK(from_member_id<>to_member_id),
 FOREIGN KEY(store_id,lot_id) REFERENCES benefit_lots(store_id,id),
 FOREIGN KEY(store_id,from_member_id) REFERENCES members(store_id,id),FOREIGN KEY(store_id,to_member_id) REFERENCES members(store_id,id)
);
ALTER TABLE benefit_lots ADD FOREIGN KEY(last_transfer_id) REFERENCES benefit_transfers(id);
CREATE INDEX transfer_lot_history ON benefit_transfers(store_id,lot_id,created_at,id);
ALTER TABLE benefit_entries ADD COLUMN transfer_id uuid REFERENCES benefit_transfers(id);
DO $$ DECLARE c record;BEGIN
 FOR c IN SELECT conname,pg_get_expr(conbin,conrelid) AS expr FROM pg_constraint WHERE conrelid='benefit_entries'::regclass AND contype='c' AND pg_get_expr(conbin,conrelid) LIKE '%kind%' LOOP
  EXECUTE format('ALTER TABLE benefit_entries DROP CONSTRAINT %I',c.conname);
  EXECUTE format('ALTER TABLE benefit_entries ADD CONSTRAINT %I CHECK((%s) OR (kind IN (''transfer_in'',''transfer_out'') AND transfer_id IS NOT NULL AND settlement_id IS NULL AND reversal_id IS NULL AND restoration_id IS NULL AND card_return_id IS NULL AND mixed_id IS NULL AND channel_refund_item_id IS NULL))',c.conname,c.expr);
 END LOOP;
END $$;
ALTER TABLE benefit_entries ADD CHECK((kind IN ('transfer_in','transfer_out'))=(transfer_id IS NOT NULL));
CREATE UNIQUE INDEX transfer_entry_once ON benefit_entries(transfer_id,kind) WHERE transfer_id IS NOT NULL;

CREATE TABLE subject_changes(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),from_version int NOT NULL,to_version int NOT NULL,
 original jsonb NOT NULL,current_subject jsonb NOT NULL,receiving_entity text NOT NULL,debt_bearer text NOT NULL,evidence_encrypted text NOT NULL,
 request_id uuid NOT NULL,request_hash text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),UNIQUE(store_id,to_version),UNIQUE(store_id,request_id),CHECK(to_version=from_version+1),
 FOREIGN KEY(store_id,from_version) REFERENCES store_subject_versions(store_id,version),
 FOREIGN KEY(store_id,to_version) REFERENCES store_subject_versions(store_id,version) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE subject_lot_acceptances(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,change_id uuid NOT NULL,lot_id uuid NOT NULL,member_id uuid NOT NULL,subject_version int NOT NULL,
 evidence_encrypted text NOT NULL,request_id uuid NOT NULL,request_hash text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,request_id),UNIQUE(store_id,lot_id,subject_version),FOREIGN KEY(store_id,change_id) REFERENCES subject_changes(store_id,id),
 FOREIGN KEY(store_id,lot_id) REFERENCES benefit_lots(store_id,id),FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id)
);

ALTER TABLE benefit_transfers ENABLE ROW LEVEL SECURITY;ALTER TABLE benefit_transfers FORCE ROW LEVEL SECURITY;
ALTER TABLE subject_changes ENABLE ROW LEVEL SECURITY;ALTER TABLE subject_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE subject_lot_acceptances ENABLE ROW LEVEL SECURITY;ALTER TABLE subject_lot_acceptances FORCE ROW LEVEL SECURITY;
CREATE POLICY transfers_read ON benefit_transfers FOR SELECT USING(salon_store_access(store_id,true) OR (current_setting('app.client',true)='customer' AND (salon_benefit_access(store_id,from_member_id) OR salon_benefit_access(store_id,to_member_id))));
CREATE POLICY changes_read ON subject_changes FOR SELECT USING(salon_subscription_admin() OR salon_store_access(store_id,true));
CREATE POLICY acceptances_read ON subject_lot_acceptances FOR SELECT USING(salon_subscription_admin() OR salon_benefit_access(store_id,member_id));
-- Encrypted verification is available only through the authenticated business service.
GRANT SELECT ON benefit_transfers,subject_changes,subject_lot_acceptances TO salon_runtime;

CREATE FUNCTION salon_transfer_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'transfer and handover facts are append only' USING ERRCODE='23514';END $$;
CREATE TRIGGER transfer_immutable BEFORE UPDATE OR DELETE ON benefit_transfers FOR EACH ROW EXECUTE FUNCTION salon_transfer_immutable();
CREATE TRIGGER change_immutable BEFORE UPDATE OR DELETE ON subject_changes FOR EACH ROW EXECUTE FUNCTION salon_transfer_immutable();
CREATE TRIGGER acceptance_immutable BEFORE UPDATE OR DELETE ON subject_lot_acceptances FOR EACH ROW EXECUTE FUNCTION salon_transfer_immutable();

CREATE OR REPLACE FUNCTION salon_lot_origin() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF NEW.opening_row_id IS NULL THEN NEW.issuance_receipt_id:=NEW.id;END IF;NEW.original_member_id:=NEW.member_id;RETURN NEW;END $$;
CREATE FUNCTION salon_transfer_lot_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.original_member_id IS DISTINCT FROM OLD.original_member_id THEN RAISE EXCEPTION 'original holder is immutable' USING ERRCODE='23514';END IF;
 IF NEW.member_id IS DISTINCT FROM OLD.member_id OR NEW.last_transfer_id IS DISTINCT FROM OLD.last_transfer_id THEN
  IF NOT EXISTS(SELECT 1 FROM benefit_transfers t WHERE t.id=NEW.last_transfer_id AND t.store_id=OLD.store_id AND t.lot_id=OLD.id
   AND t.from_member_id=OLD.member_id AND t.to_member_id=NEW.member_id AND t.previous_transfer_id IS NOT DISTINCT FROM OLD.last_transfer_id)
  THEN RAISE EXCEPTION 'holder change requires verified transfer' USING ERRCODE='23514';END IF;
 END IF;
 IF NEW.fulfillment_subject_version IS DISTINCT FROM OLD.fulfillment_subject_version AND NOT EXISTS(SELECT 1 FROM subject_lot_acceptances a
  WHERE a.store_id=NEW.store_id AND a.lot_id=NEW.id AND a.member_id=NEW.member_id AND a.subject_version=NEW.fulfillment_subject_version)
 THEN RAISE EXCEPTION 'subject change requires holder acceptance' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER transfer_lot_guard BEFORE UPDATE ON benefit_lots FOR EACH ROW EXECUTE FUNCTION salon_transfer_lot_guard();
CREATE FUNCTION salon_subject_change_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.store_id::text,2));
 IF EXISTS(SELECT 1 FROM store_subject_versions WHERE store_id=NEW.store_id) AND NOT EXISTS(SELECT 1 FROM subject_changes c WHERE c.store_id=NEW.store_id AND c.to_version=NEW.version AND c.recorded_by=NEW.published_by AND c.current_subject=NEW.details)
 THEN RAISE EXCEPTION 'SUBJECT_HANDOVER_REQUIRED' USING ERRCODE='P0028';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER subject_change_guard BEFORE INSERT ON store_subject_versions FOR EACH ROW EXECUTE FUNCTION salon_subject_change_guard();

-- A narrow source projection supplies original contract terms to the current holder.
-- It never grants access to the previous holder's purchase/phone/identity records.
CREATE FUNCTION salon_transfer_source(s uuid,lid uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;p purchase_orders;o member_opening_rows;m members;v int;sn text;snap jsonb;fm text;
BEGIN
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=lid;
 IF NOT FOUND OR NOT (salon_subscription_admin() OR salon_benefit_access(s,l.member_id)) THEN RETURN NULL;END IF;
 SELECT * INTO m FROM members WHERE store_id=s AND id=l.member_id;
 IF l.issuance_receipt_id IS NOT NULL THEN
  SELECT po.* INTO p FROM prepay_closures c JOIN prepay_reservations r ON r.store_id=c.store_id AND r.id=c.reservation_id JOIN purchase_orders po ON po.store_id=r.store_id AND po.id=r.purchase_id WHERE c.store_id=s AND c.id=l.id;
  v:=p.subject_version;snap:=p.snapshot;sn:='CZ-'||upper(l.id::text);SELECT funding_mode INTO fm FROM prepay_closures WHERE store_id=s AND id=l.id;
 ELSE
  SELECT * INTO o FROM member_opening_rows WHERE store_id=s AND id=l.opening_row_id;
  v:=o.subject_version;sn:='QC-'||upper(l.id::text);fm:='opening';
  snap:=jsonb_build_object('offer',jsonb_build_object('name','历史期初权益 · '||o.lot_key,'services',o.source->'serviceDetails','agreementText',o.source->>'terms','kind',l.kind));
 END IF;
 RETURN jsonb_build_object('purchase_id',p.id,'member_name',m.display_name,'member_no',m.member_no,'subject_version',COALESCE(l.fulfillment_subject_version,v),
  'original_subject_version',v,'snapshot',snap,'funding_mode',fm,'offer_name',snap->'offer'->>'name','services',snap->'offer'->'services','source_number',sn,'purchase_number',COALESCE(p.number,sn));
END $$;
CREATE OR REPLACE VIEW benefit_sources WITH(security_invoker=true) AS
 SELECT l.store_id,l.id AS lot_id,(v->>'purchase_id')::uuid AS purchase_id,v->>'member_name' AS member_name,v->>'member_no' AS member_no,
 (v->>'subject_version')::int AS subject_version,v->'snapshot' AS snapshot,v->>'funding_mode' AS funding_mode,v->>'offer_name' AS offer_name,v->'services' AS services,v->>'source_number' AS source_number,v->>'purchase_number' AS purchase_number
 FROM benefit_lots l CROSS JOIN LATERAL (SELECT salon_transfer_source(l.store_id,l.id) AS v) x WHERE v IS NOT NULL;

-- Original unit owners are historical. Current holders may read only the necessary inventory.
DROP POLICY IF EXISTS punch_units_read ON punch_card_units;
CREATE POLICY punch_units_read ON punch_card_units FOR SELECT USING(EXISTS(SELECT 1 FROM benefit_lots l WHERE l.store_id=punch_card_units.store_id AND l.id=punch_card_units.card_id AND salon_benefit_access(l.store_id,l.member_id)));

CREATE FUNCTION salon_transfer_busy(s uuid,lid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM benefit_lots l WHERE l.store_id=s AND l.id=lid AND (l.return_lock_id IS NOT NULL OR l.return_closed_id IS NOT NULL))
 OR EXISTS(SELECT 1 FROM mixed_holds h WHERE h.store_id=s AND h.lot_id=lid AND h.released_at IS NULL AND h.consumed_at IS NULL)
 OR EXISTS(SELECT 1 FROM card_return_cases c WHERE c.store_id=s AND c.lot_id=lid AND salon_card_return_state(s,c.id) NOT IN ('completed','cancelled','rejected'))
 OR EXISTS(SELECT 1 FROM benefit_refund_requests f CROSS JOIN LATERAL jsonb_array_elements(f.snapshot->'parts') p WHERE f.store_id=s AND p->>'lotId'=lid::text AND NOT EXISTS(SELECT 1 FROM benefit_refund_results r WHERE r.store_id=s AND r.id=f.id))
 OR EXISTS(SELECT 1 FROM channel_refund_parts p JOIN channel_refund_items i ON i.id=p.item_id WHERE p.store_id=s AND p.lot_id=lid AND i.application_state<>'applied')
 OR EXISTS(SELECT 1 FROM opening_refund_reviews r WHERE r.store_id=s AND r.lot_id=lid)
 OR EXISTS(SELECT 1 FROM operation_cases c WHERE c.store_id=s AND c.kind IN ('refund_exception','ledger_correction') AND c.status NOT IN ('resolved','rejected','cancelled')
  AND ((c.source_kind='lot' AND c.source_id=lid) OR (c.source_kind='order' AND
   (EXISTS(SELECT 1 FROM benefit_allocations a JOIN stored_value_receipts r ON r.store_id=a.store_id AND r.id=a.settlement_id WHERE a.store_id=s AND a.lot_id=lid AND r.order_id=c.source_id)
    OR EXISTS(SELECT 1 FROM punch_card_claims q JOIN stored_value_receipts r ON r.store_id=q.store_id AND r.id=q.receipt_id WHERE q.store_id=s AND q.card_id=lid AND r.order_id=c.source_id)))))
 OR EXISTS(SELECT 1 FROM stored_value_plans p JOIN orders o ON o.store_id=p.store_id AND o.id=p.order_id JOIN benefit_accounts ba ON ba.store_id=p.store_id AND ba.member_id=p.member_id
  WHERE p.store_id=s AND o.status='draft' AND o.stored_value_plan_id=p.id AND o.pricing_version=p.pricing_version AND ba.version=p.account_version
  AND p.expires_at>statement_timestamp() AND p.subject_version=(SELECT max(version) FROM store_subject_versions WHERE store_id=s)
  AND p.binding_id IS NOT DISTINCT FROM salon_purchase_binding_id(s,p.member_id)
  AND NOT EXISTS(SELECT 1 FROM stored_value_receipts r WHERE r.store_id=s AND r.id=p.id) AND NOT EXISTS(SELECT 1 FROM stored_value_cancellations c WHERE c.store_id=s AND c.plan_id=p.id)
  AND (p.snapshot->'card'->>'id'=lid::text OR EXISTS(SELECT 1 FROM jsonb_array_elements(p.snapshot->'allocations') a WHERE a->>'lotId'=lid::text)))
$$;

CREATE FUNCTION salon_handover_current(s uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT details FROM store_subject_versions WHERE store_id=s AND (salon_subscription_admin() OR salon_store_access(s,true)) ORDER BY version DESC LIMIT 1
$$;
CREATE FUNCTION salon_handover_target(s uuid,lid uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('lotId',l.id,'memberId',l.member_id,'memberName',m.display_name,'memberNo',m.member_no,'accountVersion',a.version,
 'principalFen',l.remaining_principal_fen::text,'bonusFen',l.remaining_bonus_fen::text,'unknownFen',l.remaining_unknown_fen::text,'uses',COALESCE(l.remaining_uses,0))
 FROM benefit_lots l JOIN benefit_accounts a ON a.store_id=l.store_id AND a.member_id=l.member_id JOIN members m ON m.store_id=l.store_id AND m.id=l.member_id
 WHERE l.store_id=s AND l.id=lid AND salon_subscription_admin()
$$;
REVOKE ALL ON FUNCTION salon_handover_current(uuid),salon_handover_target(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_handover_current(uuid),salon_handover_target(uuid,uuid) TO salon_runtime;

CREATE FUNCTION salon_transfer_quote(s uuid,lid uuid,target uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;src jsonb;f members;t members;fa benefit_accounts;ta benefit_accounts;q jsonb;
BEGIN
 IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'TRANSFER_NOT_FOUND' USING ERRCODE='P0028';END IF;
 SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=lid;SELECT * INTO t FROM members WHERE store_id=s AND id=target;
 IF l.id IS NULL OR t.id IS NULL OR l.member_id=target THEN RAISE EXCEPTION 'TRANSFER_NOT_FOUND' USING ERRCODE='P0028';END IF;
 IF EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id IN (l.member_id,target) AND released_at IS NULL) THEN RAISE EXCEPTION 'TRANSFER_IDENTITY_PROTECTED' USING ERRCODE='P0028';END IF;
 IF salon_transfer_busy(s,lid) THEN RAISE EXCEPTION 'TRANSFER_BUSY' USING ERRCODE='P0028';END IF;
 IF l.remaining_principal_fen+l.remaining_bonus_fen+l.remaining_unknown_fen=0 AND COALESCE(l.remaining_uses,0)=0 THEN RAISE EXCEPTION 'TRANSFER_EMPTY' USING ERRCODE='P0028';END IF;
 src:=salon_transfer_source(s,lid);
 IF (src->>'subject_version')::int IS DISTINCT FROM (SELECT max(version) FROM store_subject_versions WHERE store_id=s) THEN RAISE EXCEPTION 'TRANSFER_SUBJECT_UNVERIFIED' USING ERRCODE='P0028';END IF;
 SELECT * INTO f FROM members WHERE store_id=s AND id=l.member_id;
 SELECT * INTO fa FROM benefit_accounts WHERE store_id=s AND member_id=l.member_id;SELECT * INTO ta FROM benefit_accounts WHERE store_id=s AND member_id=target;
 IF COALESCE(ta.principal_fen,0)+l.remaining_principal_fen+COALESCE((SELECT sum(r.amount_fen) FROM prepay_reservations r WHERE r.store_id=s AND r.member_id=target AND NOT EXISTS(SELECT 1 FROM prepay_closures c WHERE c.store_id=s AND c.reservation_id=r.id)),0)>300000 THEN RAISE EXCEPTION 'TRANSFER_LIMIT' USING ERRCODE='P0028';END IF;
 q:=jsonb_build_object('lotId',lid,'kind',l.kind,'fromMemberId',l.member_id,'fromName',f.display_name,'fromNumber',f.member_no,'toMemberId',target,'toName',t.display_name,'toNumber',t.member_no,
 'principalFen',l.remaining_principal_fen::text,'bonusFen',l.remaining_bonus_fen::text,'unknownFen',l.remaining_unknown_fen::text,'uses',COALESCE(l.remaining_uses,0),
 'fromVersion',fa.version,'toVersion',COALESCE(ta.version,0),'fromBindingId',salon_purchase_binding_id(s,l.member_id),'toBindingId',salon_purchase_binding_id(s,target),
 'sourceNumber',src->>'source_number','offerName',src->>'offer_name','originalTerms',src->'snapshot'->'offer'->>'agreementText','originalSubjectVersion',(src->>'original_subject_version')::int,'subjectVersion',(src->>'subject_version')::int,'previousTransferId',l.last_transfer_id);
 RETURN q||jsonb_build_object('hash',encode(sha256(convert_to(q::text,'UTF8')),'hex'));
END $$;

CREATE FUNCTION salon_complete_transfer(s uuid,b jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old benefit_transfers;q jsonb;lid uuid:=(b->>'lotId')::uuid;target uuid:=(b->>'toMemberId')::uuid;actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;tid uuid:=gen_random_uuid();at timestamptz:=clock_timestamp();m uuid;sign int;ver int;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'TRANSFER_NOT_FOUND' USING ERRCODE='P0028';END IF;
 SELECT * INTO old FROM benefit_transfers WHERE store_id=s AND request_id=(b->>'requestId')::uuid;
 IF FOUND THEN IF old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.recorded_by<>actor THEN RAISE EXCEPTION 'TRANSFER_REQUEST_CONFLICT' USING ERRCODE='P0028';END IF;RETURN old.id;END IF;
 q:=salon_transfer_quote(s,lid,target);
 IF b->>'quoteHash' IS DISTINCT FROM q->>'hash' THEN RAISE EXCEPTION 'TRANSFER_CHANGED' USING ERRCODE='P0028';END IF;
 IF b->>'bothVerified' IS DISTINCT FROM 'true' OR b->>'bothAccepted' IS DISTINCT FROM 'true' OR b->>'bothNotified' IS DISTINCT FROM 'true' OR COALESCE(length(b->>'encrypted'),0)<20 THEN RAISE EXCEPTION 'TRANSFER_INVALID' USING ERRCODE='P0028';END IF;
 INSERT INTO benefit_accounts(store_id,member_id) VALUES(s,target) ON CONFLICT DO NOTHING;
 INSERT INTO benefit_transfers(id,store_id,lot_id,from_member_id,to_member_id,previous_transfer_id,quote,evidence_encrypted,request_id,request_hash,recorded_by,created_at)
 VALUES(tid,s,lid,(q->>'fromMemberId')::uuid,target,(q->>'previousTransferId')::uuid,q,b->>'encrypted',(b->>'requestId')::uuid,b->>'requestHash',actor,at);
 UPDATE benefit_lots SET member_id=target,last_transfer_id=tid WHERE store_id=s AND id=lid;
 FOR sign IN -1..1 BY 2 LOOP
  m:=CASE WHEN sign=-1 THEN (q->>'fromMemberId')::uuid ELSE target END;
  SELECT version INTO ver FROM benefit_accounts WHERE store_id=s AND member_id=m FOR UPDATE;
  INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,unknown_fen,uses_delta,account_version,created_at,transfer_id)
  VALUES(gen_random_uuid(),s,m,lid,CASE WHEN sign=-1 THEN 'transfer_out' ELSE 'transfer_in' END,sign*(q->>'principalFen')::bigint,sign*(q->>'bonusFen')::bigint,sign*(q->>'unknownFen')::bigint,sign*(q->>'uses')::int,ver+1,at,tid);
  UPDATE benefit_accounts SET principal_fen=principal_fen+sign*(q->>'principalFen')::bigint,bonus_fen=bonus_fen+sign*(q->>'bonusFen')::bigint,version=ver+1,
   principal_known=principal_known AND NOT(sign=1 AND ((q->>'unknownFen')::bigint>0 OR NOT (SELECT basis_known FROM benefit_lots WHERE id=lid))) WHERE store_id=s AND member_id=m;
 END LOOP;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'benefit.transferred',tid);
 RETURN tid;
END $$;

CREATE FUNCTION salon_transfer_bundle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t benefit_transfers;n int;e benefit_entries;sign int;tid uuid;BEGIN
 IF TG_TABLE_NAME='benefit_transfers' THEN tid:=NEW.id;ELSE tid:=NEW.transfer_id;END IF;
 SELECT * INTO t FROM benefit_transfers WHERE id=tid;
 SELECT count(*) INTO n FROM benefit_entries WHERE transfer_id=t.id;
 IF n<>2 THEN RAISE EXCEPTION 'transfer requires two balanced ledger entries' USING ERRCODE='23514';END IF;
 FOR e IN SELECT * FROM benefit_entries WHERE transfer_id=t.id LOOP
  sign:=CASE WHEN e.kind='transfer_out' THEN -1 ELSE 1 END;
  IF e.store_id<>t.store_id OR e.lot_id<>t.lot_id OR e.member_id<>(CASE WHEN sign=-1 THEN t.from_member_id ELSE t.to_member_id END)
   OR e.principal_fen<>sign*(t.quote->>'principalFen')::bigint OR e.bonus_fen<>sign*(t.quote->>'bonusFen')::bigint OR e.unknown_fen<>sign*(t.quote->>'unknownFen')::bigint OR e.uses_delta<>sign*(t.quote->>'uses')::int
  THEN RAISE EXCEPTION 'transfer ledger differs from verified complete rights' USING ERRCODE='23514';END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM benefit_lots WHERE id=t.lot_id AND last_transfer_id=t.id AND member_id=t.to_member_id)
  AND NOT EXISTS(SELECT 1 FROM benefit_transfers WHERE previous_transfer_id=t.id AND from_member_id=t.to_member_id AND lot_id=t.lot_id)
 THEN RAISE EXCEPTION 'transfer chain or current holder missing' USING ERRCODE='23514';END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER transfer_bundle AFTER INSERT ON benefit_transfers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION salon_transfer_bundle();
CREATE CONSTRAINT TRIGGER transfer_ledger_bundle AFTER INSERT ON benefit_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.transfer_id IS NOT NULL) EXECUTE FUNCTION salon_transfer_bundle();

CREATE FUNCTION salon_subject_handover(s uuid,b jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old subject_changes;cur store_subject_versions;v jsonb;cid uuid:=gen_random_uuid();actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;cap payment_capabilities;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF salon_subscription_admin() IS NOT TRUE THEN RAISE EXCEPTION 'TRANSFER_FORBIDDEN' USING ERRCODE='P0028';END IF;
 IF NOT EXISTS(SELECT 1 FROM stores WHERE id=s) THEN RAISE EXCEPTION 'TRANSFER_NOT_FOUND' USING ERRCODE='P0028';END IF;
 SELECT * INTO old FROM subject_changes WHERE store_id=s AND request_id=(b->>'requestId')::uuid;
 IF FOUND THEN IF old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.recorded_by<>actor THEN RAISE EXCEPTION 'TRANSFER_REQUEST_CONFLICT' USING ERRCODE='P0028';END IF;RETURN old.id;END IF;
 SELECT * INTO cur FROM store_subject_versions WHERE store_id=s ORDER BY version DESC LIMIT 1;
 IF cur.version IS NULL OR cur.version IS DISTINCT FROM (b->>'expectedVersion')::int THEN RAISE EXCEPTION 'TRANSFER_CHANGED' USING ERRCODE='P0028';END IF;
 IF b->>'entitiesVerified' IS DISTINCT FROM 'true' OR COALESCE(length(b->>'encrypted'),0)<20 OR COALESCE(length(b->>'receivingEntity'),0)<2 OR COALESCE(length(b->>'debtBearer'),0)<2 THEN RAISE EXCEPTION 'TRANSFER_INVALID' USING ERRCODE='P0028';END IF;
 v:=jsonb_build_object('version',cur.version+1,'storeName',(SELECT name FROM stores WHERE id=s),'legalName',b->>'legalName','registrationNo',b->>'registrationNo','businessAddress',b->>'businessAddress');
 INSERT INTO subject_changes(id,store_id,from_version,to_version,original,current_subject,receiving_entity,debt_bearer,evidence_encrypted,request_id,request_hash,recorded_by)
 VALUES(cid,s,cur.version,cur.version+1,cur.details,v,b->>'receivingEntity',b->>'debtBearer',b->>'encrypted',(b->>'requestId')::uuid,b->>'requestHash',actor);
 INSERT INTO store_subject_versions(store_id,version,request_id,request_hash,details,published_by,published_at) VALUES(s,cur.version+1,(b->>'requestId')::uuid,b->>'requestHash',v,actor,clock_timestamp());
 FOR cap IN SELECT DISTINCT ON(channel,purpose) * FROM payment_capabilities WHERE store_id=s ORDER BY channel,purpose,version DESC LOOP
  INSERT INTO payment_capabilities(store_id,channel,purpose,version,status,merchant_reference,reason,scenario,delay_ms,request_id,request_hash,configured_by,intent_key_hash,wechat_binding,alipay_binding,prepay_verified)
   VALUES(s,cap.channel,cap.purpose,cap.version+1,'disabled',cap.merchant_reference,'经营主体变化，须重新核验当前主体、收款主体及该用途准入',cap.scenario,cap.delay_ms,gen_random_uuid(),b->>'requestHash',actor,cap.intent_key_hash,cap.wechat_binding,cap.alipay_binding,false);
 END LOOP;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'subject.handover_verified',cid);
 RETURN cid;
END $$;

CREATE FUNCTION salon_accept_subject_lot(s uuid,b jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE old subject_lot_acceptances;c subject_changes;l benefit_lots;aid uuid:=gen_random_uuid();actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF salon_subscription_admin() IS NOT TRUE THEN RAISE EXCEPTION 'TRANSFER_FORBIDDEN' USING ERRCODE='P0028';END IF;
 SELECT * INTO old FROM subject_lot_acceptances WHERE store_id=s AND request_id=(b->>'requestId')::uuid;
 IF FOUND THEN IF old.request_hash IS DISTINCT FROM b->>'requestHash' OR old.recorded_by<>actor THEN RAISE EXCEPTION 'TRANSFER_REQUEST_CONFLICT' USING ERRCODE='P0028';END IF;RETURN old.id;END IF;
 SELECT * INTO c FROM subject_changes WHERE store_id=s AND id=(b->>'changeId')::uuid;SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=(b->>'lotId')::uuid FOR UPDATE;
 IF c.id IS NULL OR l.id IS NULL THEN RAISE EXCEPTION 'TRANSFER_NOT_FOUND' USING ERRCODE='P0028';END IF;
 IF c.to_version IS DISTINCT FROM (SELECT max(version) FROM store_subject_versions WHERE store_id=s) OR l.member_id IS DISTINCT FROM (b->>'expectedMemberId')::uuid
  OR (SELECT version FROM benefit_accounts WHERE store_id=s AND member_id=l.member_id) IS DISTINCT FROM (b->>'expectedAccountVersion')::int
  OR COALESCE(l.fulfillment_subject_version,(salon_transfer_source(s,l.id)->>'original_subject_version')::int)>=c.to_version
 THEN RAISE EXCEPTION 'TRANSFER_CHANGED' USING ERRCODE='P0028';END IF;
 IF salon_transfer_busy(s,l.id) THEN RAISE EXCEPTION 'TRANSFER_BUSY' USING ERRCODE='P0028';END IF;
 IF EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=l.member_id AND released_at IS NULL) THEN RAISE EXCEPTION 'TRANSFER_IDENTITY_PROTECTED' USING ERRCODE='P0028';END IF;
 IF b->>'holderVerified' IS DISTINCT FROM 'true' OR b->>'holderAccepted' IS DISTINCT FROM 'true' OR COALESCE(length(b->>'encrypted'),0)<20 THEN RAISE EXCEPTION 'TRANSFER_INVALID' USING ERRCODE='P0028';END IF;
 INSERT INTO subject_lot_acceptances(id,store_id,change_id,lot_id,member_id,subject_version,evidence_encrypted,request_id,request_hash,recorded_by)
 VALUES(aid,s,c.id,l.id,l.member_id,c.to_version,b->>'encrypted',(b->>'requestId')::uuid,b->>'requestHash',actor);
 UPDATE benefit_lots SET fulfillment_subject_version=c.to_version WHERE store_id=s AND id=l.id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'subject.lot_accepted',aid);
 RETURN aid;
END $$;

REVOKE ALL ON FUNCTION salon_transfer_immutable(),salon_transfer_lot_guard(),salon_subject_change_guard(),salon_transfer_source(uuid,uuid),salon_transfer_busy(uuid,uuid),salon_transfer_quote(uuid,uuid,uuid),salon_complete_transfer(uuid,jsonb),salon_transfer_bundle(),salon_subject_handover(uuid,jsonb),salon_accept_subject_lot(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_transfer_source(uuid,uuid),salon_transfer_quote(uuid,uuid,uuid),salon_complete_transfer(uuid,jsonb),salon_subject_handover(uuid,jsonb),salon_accept_subject_lot(uuid,jsonb) TO salon_runtime;
