-- A closure report now requires a verified contact and customer-facing notice.
-- Existing T18 closed controls need platform reopening before an owner may reset them.
CREATE FUNCTION guard_legacy_operation_control() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior store_prepay_states;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.store_id::text,2));
 IF NEW.status='closed' THEN RAISE EXCEPTION 'OPERATION_REPORT_REQUIRED' USING ERRCODE='P0025';END IF;
 SELECT * INTO prior FROM store_prepay_states WHERE store_id=NEW.store_id ORDER BY version DESC LIMIT 1;
 IF prior.status='closed' AND NOT EXISTS(SELECT 1 FROM store_operation_events WHERE store_id=NEW.store_id AND status='open' AND source='platform' AND created_at>prior.created_at) THEN RAISE EXCEPTION 'OPERATION_REOPEN_VERIFICATION_REQUIRED' USING ERRCODE='P0025';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER operation_legacy_control BEFORE INSERT ON store_prepay_states FOR EACH ROW EXECUTE FUNCTION guard_legacy_operation_control();
REVOKE ALL ON FUNCTION guard_legacy_operation_control() FROM PUBLIC;
