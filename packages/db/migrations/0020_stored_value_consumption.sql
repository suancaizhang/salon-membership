ALTER TABLE orders ADD COLUMN stored_value_plan_id uuid;
ALTER TABLE orders ADD COLUMN stored_value_receipt_id uuid;
ALTER TABLE orders ADD COLUMN member_id uuid;
ALTER TABLE orders ADD FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id);
ALTER TABLE orders DROP CONSTRAINT orders_customer_type_check;
ALTER TABLE orders ADD CHECK(customer_type IN ('walk_in','member'));
CREATE TABLE stored_value_plans (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,order_id uuid NOT NULL,member_id uuid NOT NULL,binding_id uuid NOT NULL,
 pricing_version integer NOT NULL,account_version integer NOT NULL,subject_version integer NOT NULL,
 snapshot jsonb NOT NULL,snapshot_hash text NOT NULL,token_hash text NOT NULL,
 request_id uuid NOT NULL,request_hash text NOT NULL,created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,
 UNIQUE(store_id,id),UNIQUE(store_id,id,order_id),UNIQUE(store_id,id,member_id),UNIQUE(store_id,request_id),
 CHECK(expires_at>created_at),FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id),
 FOREIGN KEY(store_id,binding_id,member_id) REFERENCES member_bindings(store_id,id,member_id),
 FOREIGN KEY(store_id,subject_version) REFERENCES store_subject_versions(store_id,version)
);
ALTER TABLE orders ADD FOREIGN KEY(store_id,stored_value_plan_id,id) REFERENCES stored_value_plans(store_id,id,order_id);
CREATE TABLE stored_value_receipts (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,order_id uuid NOT NULL,member_id uuid NOT NULL,request_id uuid NOT NULL,request_hash text NOT NULL,
 principal_fen bigint NOT NULL CHECK(principal_fen>=0),bonus_fen bigint NOT NULL CHECK(bonus_fen>=0),
 balance_principal_fen bigint NOT NULL CHECK(balance_principal_fen>=0),balance_bonus_fen bigint NOT NULL CHECK(balance_bonus_fen>=0),
 confirmed_by uuid NOT NULL REFERENCES users(id),confirmed_at timestamptz NOT NULL,accepted boolean NOT NULL CHECK(accepted),
 UNIQUE(store_id,id),UNIQUE(store_id,id,order_id),UNIQUE(store_id,id,member_id),UNIQUE(store_id,order_id),UNIQUE(store_id,request_id),
 CHECK(principal_fen+bonus_fen>0),FOREIGN KEY(store_id,id,member_id) REFERENCES stored_value_plans(store_id,id,member_id)
);
ALTER TABLE orders ADD FOREIGN KEY(store_id,stored_value_receipt_id,id) REFERENCES stored_value_receipts(store_id,id,order_id);
ALTER TABLE orders DROP CONSTRAINT orders_completion_fields;
ALTER TABLE orders ADD CONSTRAINT orders_completion_fields CHECK(
 (status='draft' AND completed_at IS NULL AND service_occurred_at IS NULL AND cash_receipt_id IS NULL AND waiver_receipt_id IS NULL AND stored_value_receipt_id IS NULL)
 OR (status='completed' AND completed_at IS NOT NULL AND service_occurred_at IS NOT NULL AND
 ((cash_receipt_id IS NOT NULL AND waiver_receipt_id IS NULL AND stored_value_receipt_id IS NULL AND total_fen>0)
 OR (cash_receipt_id IS NULL AND waiver_receipt_id IS NOT NULL AND stored_value_receipt_id IS NULL AND total_fen=0)
 OR (cash_receipt_id IS NULL AND waiver_receipt_id IS NULL AND stored_value_receipt_id IS NOT NULL AND member_id IS NOT NULL AND customer_type='member' AND total_fen>0))));
ALTER TABLE benefit_lots ADD COLUMN consumed_fen bigint NOT NULL DEFAULT 0;
ALTER TABLE benefit_lots ADD CHECK(consumed_fen BETWEEN 0 AND principal_fen+bonus_fen
 AND remaining_principal_fen=principal_fen-floor(consumed_fen::numeric*principal_fen/(principal_fen+bonus_fen))::bigint
 AND remaining_bonus_fen=bonus_fen-consumed_fen+floor(consumed_fen::numeric*principal_fen/(principal_fen+bonus_fen))::bigint);
CREATE TABLE benefit_allocations (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,member_id uuid NOT NULL,settlement_id uuid NOT NULL,lot_id uuid NOT NULL,
 line_number integer NOT NULL,start_fen bigint NOT NULL CHECK(start_fen>=0),end_fen bigint NOT NULL CHECK(end_fen>start_fen),
 principal_fen bigint NOT NULL CHECK(principal_fen>=0),bonus_fen bigint NOT NULL CHECK(bonus_fen>=0),
 CHECK(principal_fen+bonus_fen=end_fen-start_fen),UNIQUE(store_id,lot_id,start_fen),
 FOREIGN KEY(store_id,settlement_id,member_id) REFERENCES stored_value_receipts(store_id,id,member_id),
 FOREIGN KEY(store_id,lot_id,member_id) REFERENCES benefit_lots(store_id,id,member_id)
);
ALTER TABLE benefit_entries ADD COLUMN settlement_id uuid;
ALTER TABLE benefit_entries ADD FOREIGN KEY(store_id,settlement_id,member_id) REFERENCES stored_value_receipts(store_id,id,member_id);
ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_kind_check;
ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_principal_fen_check;
ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_bonus_fen_check;
ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_check;
ALTER TABLE benefit_entries ADD CHECK((kind='issuance' AND id=lot_id AND settlement_id IS NULL AND principal_fen>0 AND bonus_fen>=0)
 OR(kind='consumption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen<=0 AND principal_fen+bonus_fen<0));
CREATE UNIQUE INDEX one_debit_per_lot_settlement ON benefit_entries(store_id,settlement_id,lot_id) WHERE kind='consumption';
CREATE INDEX stored_plans_by_store ON stored_value_plans(store_id,created_at DESC,id);
CREATE INDEX stored_receipts_by_member ON stored_value_receipts(store_id,member_id,confirmed_at DESC,id);
ALTER TABLE stored_value_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE stored_value_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE stored_value_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE stored_value_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE benefit_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE benefit_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY stored_plan_read ON stored_value_plans FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY stored_plan_create ON stored_value_plans FOR INSERT WITH CHECK(salon_store_access(store_id) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY stored_receipt_read ON stored_value_receipts FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY allocation_read ON benefit_allocations FOR SELECT USING(salon_benefit_access(store_id,member_id));
GRANT SELECT,INSERT ON stored_value_plans TO salon_runtime;
GRANT SELECT ON stored_value_receipts,benefit_allocations TO salon_runtime;
GRANT UPDATE(stored_value_plan_id) ON orders TO salon_runtime;
CREATE POLICY orders_prepare_stored ON orders FOR UPDATE USING(salon_store_access(store_id) AND status='draft') WITH CHECK(salon_store_access(store_id) AND status='draft');

-- No financial table write rights are granted to customers. This one purpose-built function
-- rechecks current ownership, token, price, account version and issuer authorization under locks.
CREATE FUNCTION salon_stored_plan_state(s uuid,pid uuid) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p stored_value_plans; o orders; a benefit_accounts;
BEGIN
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;
 IF NOT FOUND OR NOT salon_benefit_access(s,p.member_id) THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM stored_value_receipts WHERE store_id=s AND id=pid) THEN RETURN 'completed'; END IF;
 SELECT * INTO o FROM orders WHERE store_id=s AND id=p.order_id;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=p.member_id;
 IF o.status<>'draft' OR o.stored_value_plan_id IS DISTINCT FROM pid OR o.pricing_version<>p.pricing_version OR a.version<>p.account_version
 OR p.binding_id IS DISTINCT FROM salon_purchase_binding_id(s,p.member_id)
 OR EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=p.member_id AND released_at IS NULL)
 OR p.subject_version<>(SELECT max(version) FROM store_subject_versions WHERE store_id=s)
 OR NOT EXISTS(SELECT 1 FROM store_staff WHERE store_id=s AND user_id=p.created_by AND status='active' AND role IN ('owner','cashier'))
 THEN RETURN 'stale'; END IF;
 IF p.expires_at<=statement_timestamp() THEN RETURN 'expired'; END IF;
 RETURN 'pending';
END $$;
REVOKE ALL ON FUNCTION salon_stored_plan_state(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_stored_plan_state(uuid,uuid) TO salon_runtime;
CREATE FUNCTION salon_confirm_stored_value(s uuid,pid uuid,token text,sh text,rid uuid,rh text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p stored_value_plans; a benefit_accounts; previous stored_value_receipts; x record; l benefit_lots; idx integer:=0;
 actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid; at timestamptz:=statement_timestamp(); st text;
BEGIN
 IF current_setting('app.client',true) IS DISTINCT FROM 'customer' OR actor IS NULL THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;
 IF NOT FOUND OR NOT salon_benefit_access(s,p.member_id) OR NOT EXISTS(SELECT 1 FROM member_bindings WHERE store_id=s AND id=p.binding_id AND customer_id=actor AND revoked_at IS NULL)
 THEN RAISE EXCEPTION 'STORED_NOT_FOUND'; END IF;
 IF p.token_hash<>token OR p.snapshot_hash<>sh THEN RAISE EXCEPTION 'STORED_CONFIRMATION_MISMATCH'; END IF;
 SELECT * INTO previous FROM stored_value_receipts WHERE store_id=s AND request_id=rid;
 IF FOUND THEN
  IF previous.id<>pid OR previous.request_hash<>rh OR previous.confirmed_by<>actor THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
  RETURN pid;
 END IF;
 st:=salon_stored_plan_state(s,pid);
 IF st='completed' THEN RAISE EXCEPTION 'STORED_ALREADY_COMPLETED'; END IF;
 IF st='expired' THEN RAISE EXCEPTION 'STORED_PLAN_EXPIRED'; END IF;
 IF st IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=p.member_id FOR UPDATE;
 IF a.version<>p.account_version THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
 INSERT INTO stored_value_receipts(id,store_id,order_id,member_id,request_id,request_hash,principal_fen,bonus_fen,balance_principal_fen,balance_bonus_fen,confirmed_by,confirmed_at,accepted)
 VALUES(pid,s,p.order_id,p.member_id,rid,rh,(p.snapshot->>'principalFen')::bigint,(p.snapshot->>'bonusFen')::bigint,
 a.principal_fen-(p.snapshot->>'principalFen')::bigint,a.bonus_fen-(p.snapshot->>'bonusFen')::bigint,actor,at,true);
 FOR x IN SELECT * FROM jsonb_to_recordset(p.snapshot->'allocations') AS v("lineNumber" integer,"lotId" uuid,"startFen" bigint,"endFen" bigint,"principalFen" bigint,"bonusFen" bigint) LOOP
  SELECT * INTO l FROM benefit_lots WHERE store_id=s AND id=x."lotId" AND member_id=p.member_id FOR UPDATE;
  IF NOT FOUND OR l.consumed_fen<>x."startFen" OR x."endFen">l.principal_fen+l.bonus_fen
   OR x."principalFen"<>floor(x."endFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))-floor(x."startFen"::numeric*l.principal_fen/(l.principal_fen+l.bonus_fen))
  THEN RAISE EXCEPTION 'STORED_PLAN_CHANGED'; END IF;
  INSERT INTO benefit_allocations VALUES(gen_random_uuid(),s,p.member_id,pid,l.id,x."lineNumber",x."startFen",x."endFen",x."principalFen",x."bonusFen");
  UPDATE benefit_lots SET consumed_fen=x."endFen",remaining_principal_fen=remaining_principal_fen-x."principalFen",remaining_bonus_fen=remaining_bonus_fen-x."bonusFen" WHERE store_id=s AND id=l.id;
 END LOOP;
 FOR x IN SELECT lot_id,sum(principal_fen)::bigint AS p,sum(bonus_fen)::bigint AS g FROM benefit_allocations WHERE store_id=s AND settlement_id=pid GROUP BY lot_id ORDER BY lot_id LOOP
  idx:=idx+1;
  INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,settlement_id)
  VALUES(gen_random_uuid(),s,p.member_id,x.lot_id,'consumption',-x.p,-x.g,a.version+idx,at,pid);
 END LOOP;
 UPDATE benefit_accounts SET principal_fen=principal_fen-(p.snapshot->>'principalFen')::bigint,bonus_fen=bonus_fen-(p.snapshot->>'bonusFen')::bigint,version=version+idx WHERE store_id=s AND member_id=p.member_id;
 UPDATE orders SET status='completed',customer_type='member',member_id=p.member_id,stored_value_receipt_id=pid,completed_at=at,service_occurred_at=(p.snapshot->'order'->>'serviceOccurredAt')::timestamptz WHERE store_id=s AND id=p.order_id;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'stored_value.consumed',pid);
 RETURN pid;
END $$;
REVOKE ALL ON FUNCTION salon_confirm_stored_value(uuid,uuid,text,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_confirm_stored_value(uuid,uuid,text,text,uuid,text) TO salon_runtime;
