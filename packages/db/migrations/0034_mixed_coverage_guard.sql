-- Keep the applied T19 migration intact. The public command must also reject
-- fabricated negative coverage that would spend a service-specific lot on another line.
ALTER FUNCTION salon_mixed_command(uuid,uuid,text,jsonb) RENAME TO salon_mixed_command_before_coverage_guard;
REVOKE ALL ON FUNCTION salon_mixed_command_before_coverage_guard(uuid,uuid,text,jsonb) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_mixed_command(s uuid,mid uuid,op text,body jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF op='create' AND EXISTS(
  SELECT 1 FROM jsonb_array_elements(body->'snapshot'->'uncovered') x
  WHERE (x->>'amountFen')::bigint<=0
   OR NOT EXISTS(SELECT 1 FROM order_items i WHERE i.store_id=s
    AND i.order_id=(body->'snapshot'->'order'->>'id')::uuid AND i.line_number=(x->>'lineNumber')::int)
 ) THEN RAISE EXCEPTION 'MIXED_CHANGED'; END IF;
 PERFORM salon_mixed_command_before_coverage_guard(s,mid,op,body);
END $$;
REVOKE ALL ON FUNCTION salon_mixed_command(uuid,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_mixed_command(uuid,uuid,text,jsonb) TO salon_runtime;
