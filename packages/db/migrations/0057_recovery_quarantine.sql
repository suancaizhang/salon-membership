-- Only the database operator can change recovery state. Restored copies start sealed.
CREATE TABLE recovery_control (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 quarantined boolean NOT NULL DEFAULT false,
 backup_id uuid, witness_hash text, backup_at timestamptz, witness_at timestamptz, restored_at timestamptz,
 released_at timestamptz, released_by text,
 CHECK(NOT quarantined OR (backup_id IS NOT NULL AND restored_at IS NOT NULL))
);
INSERT INTO recovery_control(singleton) VALUES(true);
CREATE TABLE recovery_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 backup_id uuid NOT NULL, kind text NOT NULL,
 operator text NOT NULL, evidence jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE recovery_control ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_control FORCE ROW LEVEL SECURITY;
ALTER TABLE recovery_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON recovery_control,recovery_events FROM PUBLIC,salon_runtime;
CREATE TRIGGER recovery_event_immutable BEFORE UPDATE OR DELETE ON recovery_events
 FOR EACH ROW EXECUTE FUNCTION salon_transfer_immutable();
CREATE FUNCTION salon_recovery_quarantined() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT COALESCE((SELECT quarantined FROM recovery_control WHERE singleton),true)
$$;
REVOKE ALL ON FUNCTION salon_recovery_quarantined() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_recovery_quarantined() TO salon_runtime;
