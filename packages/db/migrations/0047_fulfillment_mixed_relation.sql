-- Every service line in a fulfillment supplement must actually use old rights.
-- A draft opened before expiry cannot carry unrelated cash-only new services along.
CREATE FUNCTION salon_mixed_operation_allowed(mid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM mixed_settlements m WHERE m.id=mid AND m.stored_fen>0 AND salon_service_allowed(m.store_id,m.order_id,true,m.member_id)
 AND (salon_store_policy(m.store_id)->>'mode'='normal' OR NOT EXISTS(SELECT 1 FROM order_items i WHERE i.store_id=m.store_id AND i.order_id=m.order_id AND NOT EXISTS(SELECT 1 FROM mixed_holds h WHERE h.mixed_id=mid AND h.line_number=i.line_number AND h.released_at IS NULL AND h.end_fen>h.start_fen))))
$$;
REVOKE ALL ON FUNCTION salon_mixed_operation_allowed(uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION salon_mixed_ready(mid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_mixed_ready_before_operation(mid) AND salon_mixed_operation_allowed(mid) $$;
CREATE FUNCTION guard_operation_mixed_relation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF salon_store_policy(NEW.store_id)->>'mode'='fulfillment' AND NOT salon_mixed_operation_allowed(NEW.id) THEN RAISE EXCEPTION 'OPERATION_UNRELATED_SERVICE' USING ERRCODE='P0025';END IF;RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER operation_mixed_relation AFTER INSERT ON mixed_settlements DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_operation_mixed_relation();
REVOKE ALL ON FUNCTION guard_operation_mixed_relation() FROM PUBLIC;
