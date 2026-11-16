-- A refund of a duplicate/unapplied fund is not the reversal of the original service.
-- Keep the original refund kind and target authoritative when recording a correction.
CREATE FUNCTION guard_case_correction_service_refund() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c operation_cases;BEGIN
 SELECT * INTO c FROM operation_cases WHERE store_id=NEW.store_id AND id=NEW.case_id;
 IF c.source_kind='order' AND NEW.reversal_kind='channel_refund' AND NOT EXISTS(
 SELECT 1 FROM channel_refund_cases f WHERE f.store_id=NEW.store_id AND f.id=NEW.reversal_id AND f.kind='service' AND f.target_id=c.source_id)
 THEN RAISE EXCEPTION 'CASE_CORRECTION_INVALID' USING ERRCODE='P0027';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_case_correction_service_refund() FROM PUBLIC;
CREATE TRIGGER case_correction_service_refund BEFORE INSERT ON operation_case_corrections FOR EACH ROW EXECUTE FUNCTION guard_case_correction_service_refund();
