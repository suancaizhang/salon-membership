CREATE FUNCTION salon_store_access(target uuid, owner_only boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT current_setting('app.client',true)='merchant'
    AND target=nullif(current_setting('app.store_id',true),'')::uuid
    AND EXISTS(SELECT 1 FROM store_staff s WHERE s.store_id=target
      AND s.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND s.status='active'
      AND (NOT owner_only OR s.role='owner'));
$$;
CREATE TABLE services (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  current_version integer NOT NULL CHECK(current_version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id,id)
);
CREATE TABLE service_versions (
  store_id uuid NOT NULL,
  service_id uuid NOT NULL,
  version integer NOT NULL CHECK(version>0),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  price_fen bigint NOT NULL CHECK(price_fen BETWEEN 1 AND 999999999),
  active boolean NOT NULL,
  published_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(store_id,service_id,version),
  UNIQUE(store_id,request_id),
  FOREIGN KEY(store_id,service_id) REFERENCES services(store_id,id)
);
ALTER TABLE services ADD FOREIGN KEY(store_id,id,current_version) REFERENCES service_versions(store_id,service_id,version) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE services ENABLE ROW LEVEL SECURITY;
ALTER TABLE services FORCE ROW LEVEL SECURITY;
ALTER TABLE service_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY services_read ON services FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY services_create ON services FOR INSERT WITH CHECK(salon_store_access(store_id,true));
CREATE POLICY services_publish ON services FOR UPDATE USING(salon_store_access(store_id,true)) WITH CHECK(salon_store_access(store_id,true));
CREATE POLICY versions_read ON service_versions FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY versions_publish ON service_versions FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND published_by=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE ON services TO salon_runtime;
GRANT SELECT,INSERT ON service_versions TO salon_runtime;
