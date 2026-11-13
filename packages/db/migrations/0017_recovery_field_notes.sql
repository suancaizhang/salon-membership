ALTER TABLE member_recovery_requests ADD UNIQUE(store_id,id);
CREATE TABLE member_recovery_field_notes (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  recovery_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  note text NOT NULL CHECK(length(note) BETWEEN 4 AND 500),
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL,
  UNIQUE(store_id,request_id),
  FOREIGN KEY(store_id,recovery_id) REFERENCES member_recovery_requests(store_id,id)
);
ALTER TABLE member_recovery_field_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_recovery_field_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY recovery_notes_read ON member_recovery_field_notes FOR SELECT USING(salon_store_access(store_id,true)
  OR (salon_store_access(store_id) AND recorded_by=nullif(current_setting('app.user_id',true),'')::uuid));
CREATE POLICY recovery_notes_create ON member_recovery_field_notes FOR INSERT WITH CHECK(salon_store_access(store_id)
  AND recorded_by=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT ON member_recovery_field_notes TO salon_runtime;
