-- Reports, statement collection attempts and owner checks are append-only evidence.
CREATE TABLE reconciliation_bills(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),business_day date NOT NULL,account_key text NOT NULL,
 request_id uuid NOT NULL,request_hash text NOT NULL,account jsonb NOT NULL,source text NOT NULL CHECK(source IN ('channel_verified','manual_file')),
 status text NOT NULL CHECK(status IN ('ready','unavailable','invalid')),message text NOT NULL,
 file_name text,source_hash text,source_encrypted text,rows jsonb,metadata jsonb NOT NULL DEFAULT '{}',
 created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),UNIQUE(store_id,request_id),CHECK((status='ready')=(rows IS NOT NULL AND source_hash IS NOT NULL AND source_encrypted IS NOT NULL AND file_name IS NOT NULL))
);
CREATE INDEX reconciliation_bill_day ON reconciliation_bills(store_id,business_day,account_key,created_at DESC,id);
CREATE TABLE daily_reports(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),business_day date NOT NULL,revision int NOT NULL CHECK(revision>0),
 content_hash text NOT NULL CHECK(content_hash ~ '^[a-f0-9]{64}$'),snapshot jsonb NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,id),UNIQUE(store_id,business_day,revision)
);
CREATE TABLE daily_review_records(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,report_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN ('manual','review','note')),
 request_id uuid NOT NULL,request_hash text NOT NULL,payload jsonb NOT NULL,
 recorded_by uuid NOT NULL REFERENCES users(id),recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(store_id,request_id),FOREIGN KEY(store_id,report_id) REFERENCES daily_reports(store_id,id)
);
ALTER TABLE reconciliation_bills ENABLE ROW LEVEL SECURITY;ALTER TABLE reconciliation_bills FORCE ROW LEVEL SECURITY;
ALTER TABLE daily_reports ENABLE ROW LEVEL SECURITY;ALTER TABLE daily_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE daily_review_records ENABLE ROW LEVEL SECURITY;ALTER TABLE daily_review_records FORCE ROW LEVEL SECURITY;
CREATE POLICY bill_owner_read ON reconciliation_bills FOR SELECT USING(salon_store_access(store_id,true));
CREATE POLICY bill_owner_append ON reconciliation_bills FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY daily_owner_read ON daily_reports FOR SELECT USING(salon_store_access(store_id,true));
CREATE POLICY daily_owner_append ON daily_reports FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY review_owner_read ON daily_review_records FOR SELECT USING(salon_store_access(store_id,true));
CREATE POLICY review_owner_append ON daily_review_records FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND recorded_by=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT ON reconciliation_bills,daily_reports,daily_review_records TO salon_runtime;
-- No UPDATE/DELETE grants: old statements, reports and acknowledgements remain reviewable.
