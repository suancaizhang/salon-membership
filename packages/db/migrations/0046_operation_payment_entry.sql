-- Stop new provider preparation and payer authorization while retaining query/close.
CREATE FUNCTION salon_payment_dispatch_allowed(aid uuid,secret text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a payment_attempts;m mixed_settlements;BEGIN
 SELECT * INTO a FROM payment_attempts WHERE id=aid;
 IF a.id IS NULL OR a.token_hash IS DISTINCT FROM encode(sha256(convert_to(secret,'UTF8')),'hex') THEN RAISE EXCEPTION 'payment dispatch denied' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a.store_id::text,2));
 IF a.purpose<>'service' THEN RETURN salon_prepay_open(a.store_id);END IF;
 IF a.mixed_id IS NOT NULL THEN SELECT * INTO m FROM mixed_settlements WHERE id=a.mixed_id;RETURN salon_mixed_ready(m.id);END IF;
 RETURN salon_service_allowed(a.store_id,a.order_id,false);
END $$;
REVOKE ALL ON FUNCTION salon_payment_dispatch_allowed(uuid,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_payment_dispatch_allowed(uuid,text) TO salon_runtime;
ALTER FUNCTION salon_bind_wechat_payer(uuid,text) RENAME TO salon_bind_payer_before_operation;
REVOKE ALL ON FUNCTION salon_bind_payer_before_operation(uuid,text) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_bind_wechat_payer(aid uuid,secret text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF NOT salon_payment_dispatch_allowed(aid,secret) THEN RETURN 'changed';END IF;
 RETURN salon_bind_payer_before_operation(aid,secret);
END $$;
REVOKE ALL ON FUNCTION salon_bind_wechat_payer(uuid,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_bind_wechat_payer(uuid,text) TO salon_runtime;
