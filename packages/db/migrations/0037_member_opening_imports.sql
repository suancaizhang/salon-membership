-- T22: opening benefits are their own source, never fabricated sales or payment receipts.
CREATE TABLE member_import_grants(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),code_hash text NOT NULL UNIQUE,
 created_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,
 revoked_at timestamptz,CHECK(expires_at>created_at AND expires_at<=created_at+interval '24 hours')
);
CREATE TABLE member_import_batches(
 id uuid PRIMARY KEY,store_id uuid NOT NULL REFERENCES stores(id),created_by uuid NOT NULL REFERENCES users(id),grant_id uuid REFERENCES member_import_grants(id),
 request_id uuid NOT NULL,request_hash text NOT NULL,source_hash text NOT NULL,source_encrypted text NOT NULL,
 payload jsonb NOT NULL,status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','reviewed','posted')),
 review jsonb,review_hash text,review_state jsonb,created_at timestamptz NOT NULL DEFAULT now(),posted_at timestamptz,
 posted_by uuid REFERENCES users(id),confirm_request uuid,confirm_hash text,
 UNIQUE(store_id,id),UNIQUE(store_id,request_id),UNIQUE(store_id,source_hash),
 CHECK((status='posted')=(posted_at IS NOT NULL AND posted_by IS NOT NULL AND confirm_request IS NOT NULL AND confirm_hash IS NOT NULL)),
 CHECK(status='draft' OR (review IS NOT NULL AND review_hash IS NOT NULL AND review_state IS NOT NULL))
);
CREATE TABLE member_import_keys(
 store_id uuid NOT NULL,member_key text NOT NULL,member_id uuid NOT NULL,
 PRIMARY KEY(store_id,member_key),FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id)
);
CREATE TABLE member_opening_rows(
 id uuid NOT NULL,store_id uuid NOT NULL,batch_id uuid NOT NULL,member_id uuid NOT NULL,lot_key text NOT NULL,
 row_number int NOT NULL,source jsonb NOT NULL,opening_day date NOT NULL,subject_version int NOT NULL,
 PRIMARY KEY(store_id,id),UNIQUE(store_id,lot_key),UNIQUE(store_id,id,member_id),
 FOREIGN KEY(store_id,batch_id) REFERENCES member_import_batches(store_id,id),
 FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id),
 FOREIGN KEY(store_id,subject_version) REFERENCES store_subject_versions(store_id,version)
);
CREATE TABLE opening_refund_reviews(
 id uuid PRIMARY KEY,store_id uuid NOT NULL,member_id uuid NOT NULL,lot_id uuid NOT NULL,request_id uuid NOT NULL,
 requested_by uuid NOT NULL REFERENCES users(id),evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 2000),
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(store_id,request_id),
 FOREIGN KEY(store_id,lot_id,member_id) REFERENCES member_opening_rows(store_id,id,member_id)
);
CREATE FUNCTION salon_import_access(s uuid,g uuid,u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT salon_store_access(s,true) OR (current_setting('app.client',true)='platform'
 AND u=nullif(current_setting('app.user_id',true),'')::uuid
 AND EXISTS(SELECT 1 FROM platform_accounts WHERE user_id=u AND role IN ('admin','support'))
 AND EXISTS(SELECT 1 FROM member_import_grants WHERE id=g AND store_id=s AND revoked_at IS NULL AND expires_at>statement_timestamp())
 AND current_setting('app.import_grant',true)=g::text)
$$;
ALTER TABLE member_import_grants ENABLE ROW LEVEL SECURITY;ALTER TABLE member_import_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY import_grant_owner ON member_import_grants USING(salon_store_access(store_id,true)) WITH CHECK(salon_store_access(store_id,true) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT ON member_import_grants TO salon_runtime;GRANT UPDATE(revoked_at) ON member_import_grants TO salon_runtime;
CREATE FUNCTION salon_use_import_grant(s uuid,code text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gid uuid;
BEGIN
 IF current_setting('app.client',true)<>'platform' OR NOT EXISTS(SELECT 1 FROM platform_accounts WHERE user_id=nullif(current_setting('app.user_id',true),'')::uuid AND role IN ('admin','support')) THEN RETURN NULL;END IF;
 SELECT id INTO gid FROM member_import_grants WHERE store_id=s AND code_hash=code AND revoked_at IS NULL AND expires_at>statement_timestamp();
 PERFORM set_config('app.import_grant',COALESCE(gid::text,''),true);RETURN gid;
END $$;
ALTER TABLE member_import_batches ENABLE ROW LEVEL SECURITY;ALTER TABLE member_import_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY import_batch_read ON member_import_batches FOR SELECT USING(salon_import_access(store_id,grant_id,created_by));
CREATE POLICY import_batch_insert ON member_import_batches FOR INSERT WITH CHECK(salon_import_access(store_id,grant_id,created_by) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid AND status='draft');
CREATE POLICY import_batch_review ON member_import_batches FOR UPDATE USING(salon_store_access(store_id,true) AND status<>'posted') WITH CHECK(salon_store_access(store_id,true) AND status<>'posted');
GRANT SELECT,INSERT ON member_import_batches TO salon_runtime;
GRANT UPDATE(status,review,review_hash,review_state) ON member_import_batches TO salon_runtime;
ALTER TABLE member_import_keys ENABLE ROW LEVEL SECURITY;ALTER TABLE member_import_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE member_opening_rows ENABLE ROW LEVEL SECURITY;ALTER TABLE member_opening_rows FORCE ROW LEVEL SECURITY;
ALTER TABLE opening_refund_reviews ENABLE ROW LEVEL SECURITY;ALTER TABLE opening_refund_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY import_keys_read ON member_import_keys FOR SELECT USING(salon_store_access(store_id,true));
CREATE POLICY opening_rows_read ON member_opening_rows FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY opening_refund_read ON opening_refund_reviews FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY opening_refund_request ON opening_refund_reviews FOR INSERT WITH CHECK(salon_benefit_access(store_id,member_id) AND requested_by=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT ON member_import_keys,member_opening_rows TO salon_runtime;
GRANT SELECT,INSERT ON opening_refund_reviews TO salon_runtime;

ALTER TABLE benefit_lots ADD COLUMN opening_row_id uuid;
ALTER TABLE benefit_lots ADD COLUMN issuance_receipt_id uuid;
UPDATE benefit_lots SET issuance_receipt_id=id;
ALTER TABLE benefit_lots DROP CONSTRAINT benefit_lots_store_id_id_member_id_fkey;
ALTER TABLE benefit_lots ADD FOREIGN KEY(store_id,issuance_receipt_id,member_id) REFERENCES prepay_closures(store_id,id,member_id);
ALTER TABLE benefit_lots ADD FOREIGN KEY(store_id,opening_row_id,member_id) REFERENCES member_opening_rows(store_id,id,member_id);
ALTER TABLE benefit_lots ADD CHECK(num_nonnulls(opening_row_id,issuance_receipt_id)=1 AND COALESCE(opening_row_id,issuance_receipt_id)=id);
ALTER TABLE benefit_lots ADD COLUMN opening_spent_fen bigint NOT NULL DEFAULT 0 CHECK(opening_spent_fen>=0);
ALTER TABLE benefit_lots ADD COLUMN opening_spent_principal_fen bigint NOT NULL DEFAULT 0 CHECK(opening_spent_principal_fen>=0);
ALTER TABLE benefit_lots ADD COLUMN opening_spent_bonus_fen bigint NOT NULL DEFAULT 0 CHECK(opening_spent_bonus_fen>=0);
ALTER TABLE benefit_lots ADD COLUMN basis_known boolean NOT NULL DEFAULT true;
ALTER TABLE benefit_lots ADD COLUMN priority int NOT NULL DEFAULT 1000 CHECK(priority BETWEEN 0 AND 2000);
CREATE TABLE opening_used_units(
 store_id uuid NOT NULL,card_id uuid NOT NULL,ordinal int NOT NULL,
 PRIMARY KEY(store_id,card_id,ordinal),FOREIGN KEY(store_id,card_id,ordinal) REFERENCES punch_card_units(store_id,card_id,ordinal)
);
ALTER TABLE opening_used_units ENABLE ROW LEVEL SECURITY;ALTER TABLE opening_used_units FORCE ROW LEVEL SECURITY;
CREATE POLICY opening_used_read ON opening_used_units FOR SELECT USING(salon_store_access(store_id) OR EXISTS(SELECT 1 FROM benefit_lots l WHERE l.store_id=opening_used_units.store_id AND l.id=opening_used_units.card_id AND salon_benefit_access(l.store_id,l.member_id)));
GRANT SELECT ON opening_used_units TO salon_runtime;
CREATE FUNCTION salon_lot_origin() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF NEW.opening_row_id IS NULL THEN NEW.issuance_receipt_id:=NEW.id; END IF;RETURN NEW;END $$;
CREATE TRIGGER lot_origin BEFORE INSERT ON benefit_lots FOR EACH ROW EXECUTE FUNCTION salon_lot_origin();
-- A read projection, not a synthetic purchase order. All opening sources retain QC numbers.
CREATE VIEW benefit_sources WITH(security_invoker=true) AS
 SELECT l.store_id,l.id AS lot_id,p.id AS purchase_id,p.member_name,p.member_no,p.subject_version,p.snapshot,
 c.funding_mode,p.snapshot->'offer'->>'name' AS offer_name,p.snapshot->'offer'->'services' AS services,'CZ-'||upper(l.id::text) AS source_number,p.number AS purchase_number
 FROM benefit_lots l JOIN prepay_closures c ON c.store_id=l.store_id AND c.id=l.issuance_receipt_id
 JOIN prepay_reservations r ON r.store_id=c.store_id AND r.id=c.reservation_id JOIN purchase_orders p ON p.store_id=r.store_id AND p.id=r.purchase_id
 UNION ALL
 SELECT l.store_id,l.id,NULL::uuid,m.display_name,m.member_no,o.subject_version,
 jsonb_build_object('offer',jsonb_build_object('name','历史期初权益 · '||o.lot_key,'services',o.source->'serviceDetails','agreementText',o.source->>'terms','kind',l.kind)),
 'opening','历史期初权益 · '||o.lot_key,o.source->'serviceDetails','QC-'||upper(l.id::text),'QC-'||upper(l.id::text)
 FROM benefit_lots l JOIN member_opening_rows o ON o.store_id=l.store_id AND o.id=l.opening_row_id JOIN members m ON m.store_id=l.store_id AND m.id=l.member_id;
GRANT SELECT ON benefit_sources TO salon_runtime;
REVOKE ALL ON FUNCTION salon_import_access(uuid,uuid,uuid),salon_use_import_grant(uuid,text),salon_lot_origin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_import_access(uuid,uuid,uuid),salon_use_import_grant(uuid,text) TO salon_runtime;
