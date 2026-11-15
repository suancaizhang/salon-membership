-- Missing historical payment evidence enters a review queue; it is never a zero-principal cash refund.
ALTER TABLE opening_refund_reviews ADD UNIQUE(store_id,id);
CREATE TABLE opening_refund_notes(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,review_id uuid NOT NULL,request_id uuid NOT NULL,
 status text NOT NULL CHECK(status IN ('under_review','needs_materials','basis_verified')),
 message text NOT NULL CHECK(length(message) BETWEEN 8 AND 2000),created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,request_id),FOREIGN KEY(store_id,review_id) REFERENCES opening_refund_reviews(store_id,id)
);
ALTER TABLE opening_refund_notes ENABLE ROW LEVEL SECURITY;ALTER TABLE opening_refund_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY opening_note_read ON opening_refund_notes FOR SELECT USING(EXISTS(SELECT 1 FROM opening_refund_reviews r WHERE r.store_id=opening_refund_notes.store_id AND r.id=opening_refund_notes.review_id));
CREATE POLICY opening_note_create ON opening_refund_notes FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT ON opening_refund_notes TO salon_runtime;
