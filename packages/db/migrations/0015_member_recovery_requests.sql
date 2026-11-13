CREATE TABLE member_recovery_requests (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  customer_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  member_no text NOT NULL CHECK(length(member_no) BETWEEN 1 AND 50),
  new_phone_encrypted text,
  new_phone_lookup text,
  new_phone_masked text,
  reason text NOT NULL CHECK(length(reason) BETWEEN 4 AND 300),
  submitted_at timestamptz NOT NULL,
  CHECK((new_phone_encrypted IS NULL AND new_phone_lookup IS NULL AND new_phone_masked IS NULL)
    OR (new_phone_encrypted IS NOT NULL AND new_phone_lookup IS NOT NULL AND new_phone_lookup ~ '^[0-9a-f]{64}$' AND new_phone_masked IS NOT NULL)),
  UNIQUE(customer_id,request_id),
  UNIQUE(store_id,id,customer_id)
);
CREATE INDEX recovery_requests_by_store ON member_recovery_requests(store_id,submitted_at DESC);
ALTER TABLE member_recovery_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_recovery_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY recovery_requests_read ON member_recovery_requests FOR SELECT USING(salon_store_access(store_id,true)
  OR (current_setting('app.client',true)='customer' AND customer_id=nullif(current_setting('app.user_id',true),'')::uuid));
CREATE POLICY recovery_requests_create ON member_recovery_requests FOR INSERT WITH CHECK(current_setting('app.client',true)='customer'
  AND customer_id=nullif(current_setting('app.user_id',true),'')::uuid
  AND EXISTS(SELECT 1 FROM customer_profiles p WHERE p.user_id=customer_id AND p.current_store_id=store_id));
GRANT SELECT,INSERT ON member_recovery_requests TO salon_runtime;
