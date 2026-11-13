CREATE TABLE member_claim_decisions (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('approved','rejected')),
  member_id uuid,
  identity_verified boolean NOT NULL,
  reason text NOT NULL CHECK(length(reason) BETWEEN 4 AND 300),
  decided_by uuid NOT NULL REFERENCES users(id),
  decided_at timestamptz NOT NULL,
  CHECK((outcome='approved' AND member_id IS NOT NULL AND identity_verified) OR (outcome='rejected' AND member_id IS NULL AND NOT identity_verified)),
  UNIQUE(store_id,request_id),
  UNIQUE(store_id,claim_id),
  UNIQUE(store_id,id,claim_id,member_id,customer_id),
  FOREIGN KEY(store_id,claim_id,customer_id) REFERENCES member_claims(store_id,id,customer_id),
  FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id)
);
CREATE TABLE member_bindings (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  member_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  decision_id uuid NOT NULL,
  UNIQUE(store_id,member_id),
  UNIQUE(store_id,customer_id),
  FOREIGN KEY(store_id,decision_id,claim_id,member_id,customer_id) REFERENCES member_claim_decisions(store_id,id,claim_id,member_id,customer_id)
);
ALTER TABLE member_claim_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_claim_decisions FORCE ROW LEVEL SECURITY;
ALTER TABLE member_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_bindings FORCE ROW LEVEL SECURITY;
CREATE POLICY decisions_read ON member_claim_decisions FOR SELECT USING(salon_store_access(store_id,true)
  OR (current_setting('app.client',true)='customer' AND customer_id=nullif(current_setting('app.user_id',true),'')::uuid));
CREATE POLICY decisions_create ON member_claim_decisions FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND decided_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY bindings_read ON member_bindings FOR SELECT USING(salon_store_access(store_id,true)
  OR (current_setting('app.client',true)='customer' AND customer_id=nullif(current_setting('app.user_id',true),'')::uuid));
CREATE POLICY bindings_create ON member_bindings FOR INSERT WITH CHECK(salon_store_access(store_id,true));
CREATE POLICY members_customer_read ON members FOR SELECT USING(current_setting('app.client',true)='customer'
  AND EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=members.store_id AND b.member_id=members.id AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid));
GRANT SELECT,INSERT ON member_claim_decisions,member_bindings TO salon_runtime;
CREATE FUNCTION check_member_claim_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.outcome='approved' AND NOT EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=NEW.store_id AND b.decision_id=NEW.id
    AND b.member_id=NEW.member_id AND b.customer_id=NEW.customer_id AND b.claim_id=NEW.claim_id)
  THEN RAISE EXCEPTION 'approved claim and binding must commit together' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER claim_binding_consistency AFTER INSERT ON member_claim_decisions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_member_claim_binding();
