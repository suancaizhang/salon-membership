DO $$ DECLARE c record;BEGIN
 FOR c IN SELECT conname,pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid='members'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%source%' LOOP
 EXECUTE format('ALTER TABLE members DROP CONSTRAINT %I',c.conname);
 EXECUTE format('ALTER TABLE members ADD CONSTRAINT %I CHECK((%s) OR source=''legacy_import'')',c.conname,substring(c.d from 7));
 END LOOP;
END $$;
CREATE FUNCTION salon_post_member_import(s uuid,bid uuid,rid uuid,rh text,sh text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b member_import_batches;r jsonb;v jsonb;resolution jsonb;m uuid;lid uuid;a benefit_accounts;actor uuid:=nullif(current_setting('app.user_id',true),'')::uuid;
 p bigint;g bigint;rp bigint;rg bigint;u bigint;n int;ord int;kind text;services jsonb;at timestamptz:=statement_timestamp();
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF NOT salon_store_access(s,true) OR actor IS NULL THEN RAISE EXCEPTION 'IMPORT_NOT_FOUND';END IF;
 SELECT * INTO b FROM member_import_batches WHERE store_id=s AND id=bid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'IMPORT_NOT_FOUND';END IF;
 IF b.status='posted' THEN IF b.confirm_request<>rid OR b.confirm_hash<>rh OR b.posted_by<>actor THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;RETURN bid;END IF;
 IF EXISTS(SELECT 1 FROM member_import_batches WHERE store_id=s AND confirm_request=rid) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';END IF;
 IF b.status<>'reviewed' OR b.review_hash IS DISTINCT FROM sh OR jsonb_array_length(b.payload->'issues')<>0 OR jsonb_array_length(b.payload->'rows') NOT BETWEEN 1 AND 200
 OR (b.review->>'openingDay')::date>(at AT TIME ZONE 'Asia/Shanghai')::date OR (b.review->>'subjectVersion')::int IS DISTINCT FROM (SELECT max(version) FROM store_subject_versions WHERE store_id=s) THEN RAISE EXCEPTION 'IMPORT_REVIEW_CHANGED';END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(b.payload->'rows') LOOP
 SELECT value INTO resolution FROM jsonb_array_elements(b.review->'resolutions') WHERE value->>'memberKey'=r->>'memberKey';
 IF resolution IS NULL OR (resolution->>'identityVerified')::boolean IS DISTINCT FROM true OR length(resolution->>'reason') NOT BETWEEN 8 AND 500 THEN RAISE EXCEPTION 'IMPORT_IDENTITY_REQUIRED';END IF;
 m:=(resolution->>'memberId')::uuid;
 SELECT member_id INTO lid FROM member_import_keys WHERE store_id=s AND member_key=r->>'memberKey';
 IF lid IS NOT NULL THEN IF m IS DISTINCT FROM lid AND NOT(m IS NULL AND EXISTS(SELECT 1 FROM member_opening_rows WHERE store_id=s AND batch_id=bid AND member_id=lid AND source->>'memberKey'=r->>'memberKey')) THEN RAISE EXCEPTION 'IMPORT_MEMBER_KEY_USED';END IF;m:=lid;END IF;
 IF m IS NULL THEN
 m:=gen_random_uuid();INSERT INTO members(id,store_id,member_no,display_name,phone_encrypted,phone_lookup,phone_masked,source,created_by,request_id,request_hash,created_at)
 VALUES(m,s,'HY-'||upper(m::text),r->>'name',r->>'phoneEncrypted',r->>'phoneLookup',r->>'phoneMasked','legacy_import',actor,gen_random_uuid(),'opening:'||bid::text,at);
 -- Subsequent rows of the same old member key use this identity within the transaction.
 INSERT INTO member_import_keys VALUES(s,r->>'memberKey',m);
 ELSE
 IF NOT EXISTS(SELECT 1 FROM members WHERE store_id=s AND id=m) THEN RAISE EXCEPTION 'IMPORT_MEMBER_NOT_FOUND';END IF;
 IF EXISTS(SELECT 1 FROM member_identity_holds WHERE store_id=s AND member_id=m AND released_at IS NULL)
 OR EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=s AND e.member_id=m AND e.kind<>'opening')
 OR EXISTS(SELECT 1 FROM prepay_reservations WHERE store_id=s AND member_id=m)
 OR EXISTS(SELECT 1 FROM stored_value_plans WHERE store_id=s AND member_id=m)
 OR EXISTS(SELECT 1 FROM mixed_settlements WHERE store_id=s AND member_id=m) THEN RAISE EXCEPTION 'IMPORT_MEMBER_HAS_ACTIVITY';END IF;
 INSERT INTO member_import_keys VALUES(s,r->>'memberKey',m) ON CONFLICT DO NOTHING;
 END IF;
 IF EXISTS(SELECT 1 FROM member_opening_rows WHERE store_id=s AND lot_key=r->>'lotKey') THEN RAISE EXCEPTION 'IMPORT_LOT_ALREADY_POSTED';END IF;
 p:=(r->>'principalFen')::bigint;g:=(r->>'bonusFen')::bigint;rp:=(r->>'remainingPrincipalFen')::bigint;rg:=(r->>'remainingBonusFen')::bigint;u:=(r->>'unknownFen')::bigint;n:=(r->>'totalUses')::int;
 kind:=CASE WHEN r->>'kind'='punch_card' THEN 'punch_card' ELSE 'stored_value' END;
 IF least(p,g,rp,rg,u)<0 OR greatest(p,g,u)>999999999 OR rp>p OR rg>g OR length(r->>'terms') NOT BETWEEN 8 AND 2000 OR length(r->>'evidence') NOT BETWEEN 8 AND 1000 THEN RAISE EXCEPTION 'IMPORT_INVALID';END IF;
 IF kind='stored_value' AND ((u>0 AND (p+g+rp+rg<>0 OR (r->>'basisKnown')::boolean)) OR (u=0 AND (p<=0 OR rp+rg<=0 OR rp<>p-floor((p+g-rp-rg)::numeric*p/(p+g))))) THEN RAISE EXCEPTION 'IMPORT_INVALID';END IF;
 SELECT jsonb_agg(jsonb_build_object('serviceId',sv.service_id,'serviceVersion',sv.version,'name',sv.name) ORDER BY sv.service_id) INTO services
 FROM service_versions sv WHERE sv.store_id=s AND sv.active AND sv.version=(SELECT max(version) FROM service_versions WHERE store_id=s AND service_id=sv.service_id)
 AND sv.service_id IN (SELECT value::uuid FROM jsonb_array_elements_text(r->'services'));
 IF services IS NULL OR jsonb_array_length(services)<>jsonb_array_length(r->'services') OR jsonb_array_length(services) NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION 'IMPORT_SERVICE_INVALID';END IF;
 IF kind='punch_card' AND (jsonb_array_length(services)<>1 OR n NOT BETWEEN 1 AND 10000 OR jsonb_array_length(r->'remainingOrdinals') NOT BETWEEN 1 AND n OR u+g+rg<>0
 OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(r->'remainingOrdinals') q WHERE q.value::int NOT BETWEEN 1 AND n)
 OR (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(r->'remainingOrdinals'))<>jsonb_array_length(r->'remainingOrdinals')
 OR rp<>(SELECT sum(floor(value::numeric*p/n)-floor((value::numeric-1)*p/n)) FROM jsonb_array_elements_text(r->'remainingOrdinals'))
 OR (NOT (r->>'basisKnown')::boolean AND p+rp<>0)) THEN RAISE EXCEPTION 'IMPORT_INVALID';END IF;
 INSERT INTO benefit_accounts(store_id,member_id) VALUES(s,m) ON CONFLICT DO NOTHING;
 SELECT * INTO a FROM benefit_accounts WHERE store_id=s AND member_id=m FOR UPDATE;
 lid:=gen_random_uuid();
 INSERT INTO member_opening_rows(id,store_id,batch_id,member_id,lot_key,row_number,source,opening_day,subject_version)
 VALUES(lid,s,bid,m,r->>'lotKey',(r->>'row')::int,r||jsonb_build_object('serviceDetails',services),(b.review->>'openingDay')::date,(b.review->>'subjectVersion')::int);
 INSERT INTO benefit_lots(id,store_id,member_id,kind,principal_fen,bonus_fen,remaining_principal_fen,remaining_bonus_fen,issued_at,consumed_fen,total_uses,remaining_uses,service_id,opening_row_id,opening_spent_fen,opening_spent_principal_fen,opening_spent_bonus_fen,basis_known,priority,unknown_fen,remaining_unknown_fen)
 VALUES(lid,s,m,kind,p,g,rp,rg,at,p+g-rp-rg,CASE WHEN kind='punch_card' THEN n END,CASE WHEN kind='punch_card' THEN jsonb_array_length(r->'remainingOrdinals') END,CASE WHEN kind='punch_card' THEN (services->0->>'serviceId')::uuid END,lid,p+g-rp-rg,p-rp,g-rg,(r->>'basisKnown')::boolean,(r->>'priority')::int,u,u);
 IF kind='punch_card' THEN
 FOR ord IN 1..n LOOP
 INSERT INTO punch_card_units(store_id,member_id,card_id,ordinal,principal_fen) VALUES(s,m,lid,ord,floor(ord::numeric*p/n)-floor((ord-1)::numeric*p/n));
 IF NOT r->'remainingOrdinals' @> to_jsonb(ord) THEN INSERT INTO opening_used_units VALUES(s,lid,ord);END IF;
 END LOOP;END IF;
 INSERT INTO benefit_entries(id,store_id,member_id,lot_id,kind,principal_fen,bonus_fen,account_version,created_at,uses_delta)
 VALUES(lid,s,m,lid,'opening',rp,rg,a.version+1,at,CASE WHEN kind='punch_card' THEN jsonb_array_length(r->'remainingOrdinals') ELSE 0 END);
 UPDATE benefit_accounts SET principal_fen=principal_fen+rp,bonus_fen=bonus_fen+rg,version=version+1 WHERE store_id=s AND member_id=m;
 END LOOP;
 UPDATE member_import_batches SET status='posted',posted_at=at,posted_by=actor,confirm_request=rid,confirm_hash=rh WHERE store_id=s AND id=bid;
 INSERT INTO audit_logs(id,store_id,actor_id,action,subject_id) VALUES(gen_random_uuid(),s,actor,'member_import.opening_posted',bid);
 RETURN bid;
END $$;
REVOKE ALL ON FUNCTION salon_post_member_import(uuid,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION salon_post_member_import(uuid,uuid,uuid,text,text) TO salon_runtime;

-- Neither opening principal nor an unknown balance proves a real original-channel payment.
CREATE FUNCTION guard_opening_cash_return() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF EXISTS(SELECT 1 FROM member_opening_rows WHERE store_id=NEW.store_id AND id=NEW.lot_id) THEN RAISE EXCEPTION 'OPENING_REFUND_REVIEW_REQUIRED';END IF;RETURN NEW;END $$;
CREATE TRIGGER opening_cash_return BEFORE INSERT ON card_return_cases FOR EACH ROW EXECUTE FUNCTION guard_opening_cash_return();
REVOKE ALL ON FUNCTION guard_opening_cash_return() FROM PUBLIC;
