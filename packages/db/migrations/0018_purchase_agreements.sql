CREATE TABLE store_subject_versions (
  store_id uuid NOT NULL REFERENCES stores(id), version integer NOT NULL CHECK(version>0),
  request_id uuid NOT NULL, request_hash text NOT NULL, details jsonb NOT NULL CHECK(jsonb_typeof(details)='object'),
  published_by uuid NOT NULL REFERENCES users(id), published_at timestamptz NOT NULL,
  PRIMARY KEY(store_id,version), UNIQUE(store_id,request_id)
);
CREATE TABLE offer_versions (
  store_id uuid NOT NULL, offer_id uuid NOT NULL, version integer NOT NULL CHECK(version>0), subject_version integer NOT NULL,
  request_id uuid NOT NULL, request_hash text NOT NULL, details jsonb NOT NULL CHECK(jsonb_typeof(details)='object'),
  published_by uuid NOT NULL REFERENCES users(id), published_at timestamptz NOT NULL,
  PRIMARY KEY(store_id,offer_id,version), UNIQUE(store_id,request_id), UNIQUE(store_id,offer_id,version,subject_version),
  FOREIGN KEY(store_id,subject_version) REFERENCES store_subject_versions(store_id,version)
);
CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY, store_id uuid NOT NULL, member_id uuid NOT NULL, binding_id uuid,
  offer_id uuid NOT NULL, offer_version integer NOT NULL, subject_version integer NOT NULL,
  request_id uuid NOT NULL, request_hash text NOT NULL, number text NOT NULL UNIQUE,
  member_no text NOT NULL, member_name text NOT NULL, snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
  snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'), created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL,
  UNIQUE(store_id,request_id), UNIQUE(store_id,id,snapshot_hash),
  FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id),
  FOREIGN KEY(store_id,binding_id,member_id) REFERENCES member_bindings(store_id,id,member_id),
  FOREIGN KEY(store_id,offer_id,offer_version,subject_version) REFERENCES offer_versions(store_id,offer_id,version,subject_version),
  FOREIGN KEY(store_id,subject_version) REFERENCES store_subject_versions(store_id,version)
);
CREATE TABLE purchase_confirmations (
  id uuid PRIMARY KEY, store_id uuid NOT NULL, purchase_id uuid NOT NULL, snapshot_hash text NOT NULL,
  request_id uuid NOT NULL, request_hash text NOT NULL, mode text NOT NULL CHECK(mode IN ('online','offline')),
  evidence text NOT NULL, confirmed_by uuid NOT NULL REFERENCES users(id), confirmed_at timestamptz NOT NULL,
  CHECK((mode='online' AND evidence='顾客已阅读并确认本次完整购买约定') OR (mode='offline' AND length(evidence) BETWEEN 8 AND 500)),
  UNIQUE(store_id,request_id), UNIQUE(store_id,purchase_id),
  FOREIGN KEY(store_id,purchase_id,snapshot_hash) REFERENCES purchase_orders(store_id,id,snapshot_hash)
);
CREATE INDEX purchase_member_history ON purchase_orders(store_id,member_id,created_at DESC,id);
CREATE INDEX purchase_store_history ON purchase_orders(store_id,created_at DESC,id);
-- Cashiers need the current binding version for stale-confirmation checks, not customer identities.
CREATE FUNCTION salon_purchase_binding_id(selected_store uuid,selected_member uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT b.id FROM public.member_bindings b WHERE b.store_id=selected_store AND b.member_id=selected_member AND b.revoked_at IS NULL
  AND (public.salon_store_access(selected_store) OR (current_setting('app.client',true)='customer' AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid))
$$;
REVOKE ALL ON FUNCTION salon_purchase_binding_id(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_purchase_binding_id(uuid,uuid) TO salon_runtime;
ALTER TABLE store_subject_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_subject_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE offer_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE offer_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE purchase_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY subject_read ON store_subject_versions FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY subject_create ON store_subject_versions FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND published_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY offer_read ON offer_versions FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY offer_create ON offer_versions FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND published_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY purchase_read ON purchase_orders FOR SELECT USING(salon_store_access(store_id) OR
  (current_setting('app.client',true)='customer' AND store_id=nullif(current_setting('app.store_id',true),'')::uuid
   AND EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=purchase_orders.store_id AND b.member_id=purchase_orders.member_id AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid AND b.revoked_at IS NULL)
   AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=purchase_orders.store_id AND h.member_id=purchase_orders.member_id AND h.released_at IS NULL)));
CREATE POLICY purchase_create ON purchase_orders FOR INSERT WITH CHECK(salon_store_access(store_id) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY confirmation_read ON purchase_confirmations FOR SELECT USING(EXISTS(SELECT 1 FROM purchase_orders p WHERE p.store_id=purchase_confirmations.store_id AND p.id=purchase_confirmations.purchase_id));
CREATE POLICY confirmation_create ON purchase_confirmations FOR INSERT WITH CHECK(confirmed_by=nullif(current_setting('app.user_id',true),'')::uuid
  AND EXISTS(SELECT 1 FROM purchase_orders p WHERE p.store_id=purchase_confirmations.store_id AND p.id=purchase_confirmations.purchase_id
    AND p.binding_id IS NOT DISTINCT FROM salon_purchase_binding_id(p.store_id,p.member_id)
    AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=p.store_id AND h.member_id=p.member_id AND h.released_at IS NULL)) AND
  ((mode='offline' AND salon_store_access(store_id)) OR (mode='online' AND current_setting('app.client',true)='customer' AND EXISTS(
    SELECT 1 FROM purchase_orders p JOIN member_bindings b ON b.store_id=p.store_id AND b.id=p.binding_id AND b.member_id=p.member_id
    WHERE p.store_id=purchase_confirmations.store_id AND p.id=purchase_confirmations.purchase_id AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid AND b.revoked_at IS NULL))));
GRANT SELECT,INSERT ON store_subject_versions,offer_versions,purchase_orders,purchase_confirmations TO salon_runtime;
