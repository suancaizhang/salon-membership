CREATE TABLE stored_value_cancellations (
 store_id uuid NOT NULL,plan_id uuid NOT NULL,request_id uuid NOT NULL,request_hash text NOT NULL,
 reason text NOT NULL CHECK(length(reason) BETWEEN 4 AND 500),cancelled_by uuid NOT NULL REFERENCES users(id),cancelled_at timestamptz NOT NULL,
 PRIMARY KEY(store_id,plan_id),UNIQUE(store_id,request_id),FOREIGN KEY(store_id,plan_id) REFERENCES stored_value_plans(store_id,id)
);
ALTER TABLE stored_value_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE stored_value_cancellations FORCE ROW LEVEL SECURITY;
CREATE POLICY stored_cancel_read ON stored_value_cancellations FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY stored_cancel_create ON stored_value_cancellations FOR INSERT WITH CHECK(salon_store_access(store_id) AND cancelled_by=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT ON stored_value_cancellations TO salon_runtime;
CREATE OR REPLACE FUNCTION salon_stored_plan_state(s uuid,pid uuid) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p stored_value_plans; o orders; a benefit_accounts;
BEGIN
 SELECT * INTO p FROM stored_value_plans WHERE store_id=s AND id=pid;
 IF NOT FOUND OR NOT salon_benefit_access(s,p.member_id) THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM stored_value_receipts WHERE store_id=s AND id=pid) THEN RETURN 'completed'; END IF;
 SELECT * INTO o FROM orders WHERE store_id=s AND id=p.order_id;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=p.member_id;
 IF EXISTS(SELECT 1 FROM stored_value_cancellations WHERE store_id=s AND plan_id=pid) OR o.status<>'draft' OR o.stored_value_plan_id IS DISTINCT FROM pid OR o.pricing_version<>p.pricing_version OR a.version<>p.account_version
 OR p.binding_id IS DISTINCT FROM salon_purchase_binding_id(s,p.member_id)
 OR EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=p.member_id AND released_at IS NULL)
 OR p.subject_version<>(SELECT max(version) FROM store_subject_versions WHERE store_id=s)
 OR NOT EXISTS(SELECT 1 FROM store_staff WHERE store_id=s AND user_id=p.created_by AND status='active' AND role IN ('owner','cashier'))
 THEN RETURN 'stale'; END IF;
 IF p.expires_at<=statement_timestamp() THEN RETURN 'expired'; END IF;
 RETURN 'pending';
END $$;
