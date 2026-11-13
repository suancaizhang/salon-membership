ALTER TABLE member_bindings ADD UNIQUE(store_id,id);
ALTER TABLE member_bindings ADD UNIQUE(store_id,id,member_id);
ALTER TABLE member_bindings ADD UNIQUE(store_id,decision_id);
ALTER TABLE member_bindings DROP CONSTRAINT member_bindings_store_id_member_id_key;
ALTER TABLE member_bindings DROP CONSTRAINT member_bindings_store_id_customer_id_key;
ALTER TABLE member_bindings ALTER COLUMN claim_id DROP NOT NULL;
ALTER TABLE member_bindings ALTER COLUMN decision_id DROP NOT NULL;
ALTER TABLE member_bindings ADD COLUMN parent_binding_id uuid;
ALTER TABLE member_bindings ADD COLUMN recovery_decision_id uuid;
ALTER TABLE member_bindings ADD COLUMN revoked_at timestamptz;
ALTER TABLE member_bindings ADD COLUMN revoked_by uuid REFERENCES users(id);
ALTER TABLE member_bindings ADD COLUMN revocation_decision_id uuid;
ALTER TABLE member_bindings ADD COLUMN revocation_reason text;
ALTER TABLE member_bindings ADD UNIQUE(store_id,recovery_decision_id);
CREATE UNIQUE INDEX one_active_member_binding ON member_bindings(store_id,member_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX one_active_customer_binding ON member_bindings(store_id,customer_id) WHERE revoked_at IS NULL;
ALTER TABLE member_bindings ADD CHECK((claim_id IS NOT NULL AND decision_id IS NOT NULL AND parent_binding_id IS NULL AND recovery_decision_id IS NULL)
  OR (claim_id IS NULL AND decision_id IS NULL AND parent_binding_id IS NOT NULL AND recovery_decision_id IS NOT NULL));
ALTER TABLE member_bindings ADD CHECK((revoked_at IS NULL AND revoked_by IS NULL AND revocation_decision_id IS NULL AND revocation_reason IS NULL)
  OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND revocation_decision_id IS NOT NULL AND revocation_reason IS NOT NULL));

CREATE TABLE member_recovery_events (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  recovery_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  member_id uuid,
  expected_binding_id uuid,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('protected','restored','rejected')),
  identity_verified boolean NOT NULL,
  original_ownership_verified boolean NOT NULL,
  verification_method text CHECK(verification_method IN ('original_account','in_person_documents')),
  evidence text NOT NULL CHECK(length(evidence)<=500),
  reason text NOT NULL CHECK(length(reason) BETWEEN 4 AND 300),
  decided_by uuid NOT NULL REFERENCES users(id),
  decided_at timestamptz NOT NULL,
  CHECK(outcome='rejected' OR (member_id IS NOT NULL AND expected_binding_id IS NOT NULL)),
  CHECK(outcome<>'restored' OR (identity_verified AND original_ownership_verified AND verification_method IS NOT NULL AND length(evidence)>=8)),
  UNIQUE(store_id,request_id),
  UNIQUE(store_id,id,recovery_id,member_id),
  UNIQUE(store_id,id,expected_binding_id,member_id,customer_id),
  FOREIGN KEY(store_id,recovery_id,customer_id) REFERENCES member_recovery_requests(store_id,id,customer_id),
  FOREIGN KEY(store_id,expected_binding_id,member_id) REFERENCES member_bindings(store_id,id,member_id),
  FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id)
);
CREATE UNIQUE INDEX recovery_terminal_once ON member_recovery_events(store_id,recovery_id) WHERE outcome IN ('restored','rejected');
CREATE UNIQUE INDEX recovery_protected_once ON member_recovery_events(store_id,recovery_id) WHERE outcome='protected';
ALTER TABLE member_bindings ADD FOREIGN KEY(store_id,recovery_decision_id,parent_binding_id,member_id,customer_id)
  REFERENCES member_recovery_events(store_id,id,expected_binding_id,member_id,customer_id);
ALTER TABLE member_bindings ADD FOREIGN KEY(revocation_decision_id) REFERENCES member_recovery_events(id);

CREATE TABLE member_identity_holds (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  member_id uuid NOT NULL,
  recovery_id uuid NOT NULL,
  protected_event_id uuid NOT NULL,
  protected_at timestamptz NOT NULL,
  released_at timestamptz,
  release_event_id uuid,
  CHECK((released_at IS NULL AND release_event_id IS NULL) OR (released_at IS NOT NULL AND release_event_id IS NOT NULL AND released_at>=protected_at)),
  UNIQUE(store_id,recovery_id),
  FOREIGN KEY(store_id,protected_event_id,recovery_id,member_id) REFERENCES member_recovery_events(store_id,id,recovery_id,member_id),
  FOREIGN KEY(store_id,release_event_id,recovery_id,member_id) REFERENCES member_recovery_events(store_id,id,recovery_id,member_id)
);
CREATE UNIQUE INDEX one_active_identity_hold ON member_identity_holds(store_id,member_id) WHERE released_at IS NULL;
CREATE TABLE member_contact_versions (
  store_id uuid NOT NULL,
  member_id uuid NOT NULL,
  version integer NOT NULL CHECK(version>0),
  recovery_id uuid NOT NULL,
  recovery_event_id uuid NOT NULL,
  phone_encrypted text NOT NULL,
  phone_lookup text NOT NULL CHECK(phone_lookup ~ '^[0-9a-f]{64}$'),
  phone_masked text NOT NULL,
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY(store_id,member_id,version),
  UNIQUE(store_id,recovery_event_id),
  FOREIGN KEY(store_id,recovery_event_id,recovery_id,member_id) REFERENCES member_recovery_events(store_id,id,recovery_id,member_id)
);
ALTER TABLE member_recovery_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_recovery_events FORCE ROW LEVEL SECURITY;
ALTER TABLE member_identity_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_identity_holds FORCE ROW LEVEL SECURITY;
ALTER TABLE member_contact_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_contact_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY recovery_events_read ON member_recovery_events FOR SELECT USING(salon_store_access(store_id,true)
  OR (current_setting('app.client',true)='customer' AND customer_id=nullif(current_setting('app.user_id',true),'')::uuid));
CREATE POLICY recovery_events_create ON member_recovery_events FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND decided_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY identity_holds_read ON member_identity_holds FOR SELECT USING(salon_store_access(store_id)
  OR (current_setting('app.client',true)='customer' AND EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=member_identity_holds.store_id AND b.member_id=member_identity_holds.member_id AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid AND b.revoked_at IS NULL)));
CREATE POLICY identity_holds_create ON member_identity_holds FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND released_at IS NULL);
CREATE POLICY identity_holds_release ON member_identity_holds FOR UPDATE USING(salon_store_access(store_id,true) AND released_at IS NULL)
  WITH CHECK(salon_store_access(store_id,true) AND released_at IS NOT NULL AND release_event_id IS NOT NULL);
CREATE POLICY contact_versions_read ON member_contact_versions FOR SELECT USING(salon_store_access(store_id)
  OR (current_setting('app.client',true)='customer' AND EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=member_contact_versions.store_id AND b.member_id=member_contact_versions.member_id AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid AND b.revoked_at IS NULL)
    AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=member_contact_versions.store_id AND h.member_id=member_contact_versions.member_id AND h.released_at IS NULL)));
CREATE POLICY contact_versions_create ON member_contact_versions FOR INSERT WITH CHECK(salon_store_access(store_id,true));
CREATE POLICY bindings_revoke ON member_bindings FOR UPDATE USING(salon_store_access(store_id,true) AND revoked_at IS NULL)
  WITH CHECK(salon_store_access(store_id,true) AND revoked_by=nullif(current_setting('app.user_id',true),'')::uuid AND revoked_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM member_recovery_events e WHERE e.id=revocation_decision_id AND e.store_id=member_bindings.store_id AND e.expected_binding_id=member_bindings.id AND e.member_id=member_bindings.member_id AND e.outcome='restored'));
DROP POLICY bindings_create ON member_bindings;
CREATE POLICY bindings_create ON member_bindings FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND revoked_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=member_bindings.store_id AND h.member_id=member_bindings.member_id AND h.released_at IS NULL));
DROP POLICY members_customer_read ON members;
CREATE POLICY members_customer_read ON members FOR SELECT USING(current_setting('app.client',true)='customer'
  AND EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=members.store_id AND b.member_id=members.id AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid AND b.revoked_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=members.store_id AND h.member_id=members.id AND h.released_at IS NULL));
GRANT SELECT,INSERT ON member_recovery_events,member_identity_holds,member_contact_versions TO salon_runtime;
GRANT UPDATE(revoked_at,revoked_by,revocation_decision_id,revocation_reason) ON member_bindings TO salon_runtime;
GRANT UPDATE(released_at,release_event_id) ON member_identity_holds TO salon_runtime;

CREATE VIEW member_current_profiles WITH (security_invoker=true) AS
  SELECT m.id,m.store_id,m.display_name,m.created_at,m.member_no,
    COALESCE(c.phone_encrypted,m.phone_encrypted) AS phone_encrypted,COALESCE(c.phone_lookup,m.phone_lookup) AS phone_lookup,
    COALESCE(c.phone_masked,m.phone_masked) AS phone_masked,m.source,m.created_by,m.request_id,m.request_hash
  FROM members m LEFT JOIN LATERAL(SELECT * FROM member_contact_versions v WHERE v.store_id=m.store_id AND v.member_id=m.id ORDER BY version DESC LIMIT 1)c ON true;
GRANT SELECT ON member_current_profiles TO salon_runtime;

CREATE FUNCTION check_member_recovery_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e member_recovery_events%ROWTYPE; r member_recovery_requests%ROWTYPE; event_id uuid;
BEGIN
  IF TG_TABLE_NAME='member_recovery_events' THEN event_id:=NEW.id;
  ELSIF TG_TABLE_NAME='member_bindings' THEN event_id:=COALESCE(NEW.revocation_decision_id,NEW.recovery_decision_id);
  ELSIF TG_TABLE_NAME='member_contact_versions' THEN event_id:=NEW.recovery_event_id;
  ELSE event_id:=COALESCE(NEW.release_event_id,NEW.protected_event_id); END IF;
  SELECT * INTO e FROM member_recovery_events WHERE id=event_id;
  IF e.id IS NULL THEN RAISE EXCEPTION 'recovery decision required' USING ERRCODE='23514'; END IF;
  SELECT * INTO r FROM member_recovery_requests WHERE id=e.recovery_id;
  IF e.outcome='protected' THEN
    IF NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=e.store_id AND h.protected_event_id=e.id AND h.member_id=e.member_id AND h.protected_at=e.decided_at)
    THEN RAISE EXCEPTION 'protection and decision must commit together' USING ERRCODE='23514'; END IF;
  ELSIF e.outcome='restored' THEN
    IF NOT EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=e.store_id AND b.id=e.expected_binding_id AND b.revocation_decision_id=e.id AND b.revoked_at=e.decided_at AND b.revoked_by=e.decided_by AND b.revocation_reason=e.reason)
      OR NOT EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=e.store_id AND b.recovery_decision_id=e.id AND b.parent_binding_id=e.expected_binding_id AND b.member_id=e.member_id AND b.customer_id=e.customer_id)
      OR (r.new_phone_lookup IS NOT NULL AND NOT EXISTS(SELECT 1 FROM member_contact_versions v WHERE v.store_id=e.store_id AND v.recovery_event_id=e.id AND v.phone_lookup=r.new_phone_lookup AND v.phone_masked=r.new_phone_masked AND v.phone_encrypted=r.new_phone_encrypted))
      OR (r.new_phone_lookup IS NULL AND EXISTS(SELECT 1 FROM member_contact_versions v WHERE v.store_id=e.store_id AND v.recovery_event_id=e.id))
    THEN RAISE EXCEPTION 'revocation, successor, contact and recovery must commit together' USING ERRCODE='23514'; END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=e.store_id AND (b.revocation_decision_id=e.id OR b.recovery_decision_id=e.id))
    THEN RAISE EXCEPTION 'rejection must preserve bindings' USING ERRCODE='23514'; END IF;
  END IF;
  IF e.outcome IN ('restored','rejected') AND EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=e.store_id AND h.recovery_id=e.recovery_id AND (h.release_event_id IS DISTINCT FROM e.id OR h.released_at IS DISTINCT FROM e.decided_at))
  THEN RAISE EXCEPTION 'terminal recovery must resolve its protection' USING ERRCODE='23514'; END IF;
  IF e.outcome='rejected' AND EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=e.store_id AND h.release_event_id=e.id)
    AND (NOT e.original_ownership_verified OR length(e.evidence)<8)
  THEN RAISE EXCEPTION 'protection release requires ownership verification' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER recovery_consistency AFTER INSERT ON member_recovery_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_member_recovery_consistency();
CREATE CONSTRAINT TRIGGER binding_recovery_consistency AFTER INSERT OR UPDATE ON member_bindings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.recovery_decision_id IS NOT NULL OR NEW.revocation_decision_id IS NOT NULL) EXECUTE FUNCTION check_member_recovery_consistency();
CREATE CONSTRAINT TRIGGER contact_recovery_consistency AFTER INSERT ON member_contact_versions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_member_recovery_consistency();
CREATE CONSTRAINT TRIGGER hold_recovery_consistency AFTER INSERT OR UPDATE ON member_identity_holds DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_member_recovery_consistency();
