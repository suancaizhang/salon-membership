-- Counts are financial data too. Even direct runtime calls must be case scoped.
ALTER FUNCTION salon_exit_summary(uuid,uuid) RENAME TO salon_exit_summary_internal;
REVOKE ALL ON FUNCTION salon_exit_summary_internal(uuid,uuid) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_exit_summary(s uuid,cid uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF salon_exit_access(s) IS NOT TRUE OR NOT EXISTS(SELECT 1 FROM exit_cases WHERE store_id=s AND id=cid) THEN RAISE EXCEPTION 'EXIT_NOT_FOUND' USING ERRCODE='P0029';END IF;
 RETURN salon_exit_summary_internal(s,cid);
END $$;
REVOKE ALL ON FUNCTION salon_exit_summary(uuid,uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_exit_summary(uuid,uuid) TO salon_runtime;
