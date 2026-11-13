-- A narrow storefront projection avoids granting customers access to stores/contact columns.
CREATE FUNCTION salon_customer_store(target uuid) RETURNS TABLE(id uuid,name text,address text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT s.id,s.name,s.address FROM public.stores s WHERE s.id=target
    AND current_setting('app.client',true)='customer'
    AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=nullif(current_setting('app.user_id',true),'')::uuid AND u.status='active');
$$;
REVOKE ALL ON FUNCTION salon_customer_store(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_customer_store(uuid) TO salon_runtime;
CREATE TABLE customer_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  first_store_id uuid NOT NULL REFERENCES stores(id),
  current_store_id uuid NOT NULL REFERENCES stores(id)
);
CREATE TABLE customer_store_entries (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  store_id uuid NOT NULL REFERENCES stores(id),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  entered_at timestamptz NOT NULL,
  UNIQUE(user_id,request_id)
);
CREATE INDEX customer_store_visits ON customer_store_entries(user_id,entered_at DESC);
CREATE TABLE member_claims (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  customer_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  phone_encrypted text,
  phone_lookup text,
  phone_masked text,
  requested_member_no text,
  submitted_at timestamptz NOT NULL,
  CHECK((phone_encrypted IS NOT NULL AND phone_lookup IS NOT NULL AND phone_lookup ~ '^[0-9a-f]{64}$' AND phone_masked IS NOT NULL AND requested_member_no IS NULL)
    OR (phone_encrypted IS NULL AND phone_lookup IS NULL AND phone_masked IS NULL AND requested_member_no IS NOT NULL AND length(requested_member_no) BETWEEN 1 AND 50)),
  UNIQUE(customer_id,request_id),
  UNIQUE(store_id,id,customer_id)
);
CREATE INDEX member_claims_by_store ON member_claims(store_id,submitted_at DESC);
ALTER TABLE customer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE customer_store_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_store_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE member_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_claims FORCE ROW LEVEL SECURITY;
CREATE POLICY profiles_own ON customer_profiles USING(current_setting('app.client',true)='customer' AND user_id=nullif(current_setting('app.user_id',true),'')::uuid)
  WITH CHECK(current_setting('app.client',true)='customer' AND user_id=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY entries_own_read ON customer_store_entries FOR SELECT USING(current_setting('app.client',true)='customer' AND user_id=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY entries_own_create ON customer_store_entries FOR INSERT WITH CHECK(current_setting('app.client',true)='customer' AND user_id=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY claims_read ON member_claims FOR SELECT USING(salon_store_access(store_id,true)
  OR (current_setting('app.client',true)='customer' AND customer_id=nullif(current_setting('app.user_id',true),'')::uuid));
CREATE POLICY claims_create ON member_claims FOR INSERT WITH CHECK(current_setting('app.client',true)='customer'
  AND customer_id=nullif(current_setting('app.user_id',true),'')::uuid
  AND EXISTS(SELECT 1 FROM customer_profiles p WHERE p.user_id=customer_id AND p.current_store_id=store_id));
GRANT SELECT,INSERT ON customer_profiles,customer_store_entries,member_claims TO salon_runtime;
GRANT UPDATE(current_store_id) ON customer_profiles TO salon_runtime;
