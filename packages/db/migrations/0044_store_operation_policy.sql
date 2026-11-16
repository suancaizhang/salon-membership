-- T25: software entitlement never changes the customer's benefit ledger.
CREATE TABLE store_operation_events(
 store_id uuid NOT NULL REFERENCES stores(id),version int NOT NULL CHECK(version>0),status text NOT NULL CHECK(status IN ('open','closed','risk')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 8 AND 500),contact text NOT NULL CHECK(contact ~ '^1[0-9]{10}$'),notice text NOT NULL CHECK(length(notice) BETWEEN 8 AND 500),
 request_id uuid NOT NULL,request_hash text NOT NULL,recorded_by uuid NOT NULL REFERENCES users(id),source text NOT NULL CHECK(source IN ('owner','platform')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(store_id,version),UNIQUE(store_id,request_id)
);
ALTER TABLE store_operation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_operation_events FORCE ROW LEVEL SECURITY;
CREATE POLICY operation_read ON store_operation_events FOR SELECT USING(salon_subscription_admin() OR salon_store_access(store_id));
CREATE POLICY operation_insert ON store_operation_events FOR INSERT WITH CHECK(recorded_by=nullif(current_setting('app.user_id',true),'')::uuid AND ((source='platform' AND salon_subscription_admin()) OR(source='owner' AND status='closed' AND salon_store_access(store_id,true))));
GRANT SELECT,INSERT ON store_operation_events TO salon_runtime;

CREATE FUNCTION salon_subscription_phase(s uuid,day date) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p subscription_periods;tail subscription_periods;has_paid boolean;phase text;
BEGIN
 SELECT * INTO p FROM subscription_periods WHERE store_id=s AND start_day<=day AND day<end_day ORDER BY sequence DESC LIMIT 1;
 IF p.id IS NOT NULL THEN RETURN jsonb_build_object('phase',p.kind,'endDay',p.end_day,'graceEndDay',NULL);END IF;
 SELECT * INTO tail FROM subscription_periods WHERE store_id=s AND end_day<=day ORDER BY end_day DESC,sequence DESC LIMIT 1;
 IF tail.id IS NULL THEN RETURN jsonb_build_object('phase','configuration','endDay',NULL,'graceEndDay',NULL);END IF;
 WITH RECURSIVE span AS (SELECT sequence,start_day,end_day,kind FROM subscription_periods WHERE id=tail.id UNION ALL SELECT prev.sequence,prev.start_day,prev.end_day,prev.kind FROM subscription_periods prev JOIN span n ON prev.sequence=n.sequence-1 AND prev.end_day=n.start_day WHERE prev.store_id=s)
 SELECT bool_or(kind='paid') INTO has_paid FROM span;
 phase:=CASE WHEN has_paid AND day<tail.end_day+30 THEN 'grace' ELSE 'expired' END;
 RETURN jsonb_build_object('phase',phase,'endDay',tail.end_day,'graceEndDay',CASE WHEN has_paid THEN tail.end_day+30 ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION salon_subscription_phase(uuid,date) FROM PUBLIC;

CREATE FUNCTION salon_store_policy(s uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE sub jsonb;op store_operation_events;manual text;mode text;reason text;
BEGIN
 sub:=salon_subscription_phase(s,(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date);
 SELECT * INTO op FROM store_operation_events WHERE store_id=s ORDER BY version DESC LIMIT 1;
 SELECT status INTO manual FROM store_prepay_states WHERE store_id=s ORDER BY version DESC LIMIT 1;
 mode:=CASE WHEN op.status='closed' OR manual='closed' THEN 'closed' WHEN op.status='risk' THEN 'risk' WHEN sub->>'phase'='configuration' THEN 'configuration' WHEN manual='fulfillment' OR sub->>'phase'='expired' THEN 'fulfillment' ELSE 'normal' END;
 reason:=CASE mode WHEN 'closed' THEN '门店停业：停止普通服务和新增预付，保留退款、查账和导出' WHEN 'risk' THEN '经营风险限制：停止普通服务和新增预付，保留退款、查账和导出' WHEN 'configuration' THEN '尚未启用软件服务：完成配置并由平台启用试用或登记年费' WHEN 'fulfillment' THEN '履约模式：仅可使用本店既有权益及必要补差，停止新增充值售卡和无关服务' ELSE CASE WHEN sub->>'phase'='grace' THEN '付费订阅已到期，30日宽限内继续正常使用，请及时续费' ELSE '正常模式，仍须满足业务渠道能力与顾客授权' END END;
 RETURN jsonb_build_object('storeId',s,'mode',mode,'reason',reason,'subscription',sub,'operationStatus',CASE WHEN mode='closed' THEN 'closed' WHEN mode='risk' THEN 'risk' ELSE COALESCE(op.status,'open') END,'version',COALESCE(op.version,0),'contact',op.contact,'notice',op.notice,'manualPrepayStatus',COALESCE(manual,'normal'),'newPrepay',mode='normal','ordinaryService',mode='normal','existingBenefits',mode IN ('normal','fulfillment'),'refund',true,'lookup',true,'export',true);
END $$;
REVOKE ALL ON FUNCTION salon_store_policy(uuid) FROM PUBLIC;
CREATE FUNCTION salon_read_store_policy(s uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN IF NOT(salon_subscription_admin() OR salon_store_access(s)) THEN RAISE EXCEPTION 'STORE_FORBIDDEN' USING ERRCODE='42501';END IF;RETURN salon_store_policy(s);END $$;
REVOKE ALL ON FUNCTION salon_read_store_policy(uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_read_store_policy(uuid) TO salon_runtime;
CREATE FUNCTION salon_operation_notice(s uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE p jsonb;BEGIN
 IF current_setting('app.client',true)<>'customer' OR NOT EXISTS(SELECT 1 FROM users WHERE id=nullif(current_setting('app.user_id',true),'')::uuid AND status='active') OR NOT EXISTS(SELECT 1 FROM stores WHERE id=s) THEN RAISE EXCEPTION 'STORE_NOT_FOUND' USING ERRCODE='42501';END IF;
 p:=salon_store_policy(s);RETURN jsonb_build_object('storeId',s,'status',p->'operationStatus','contact',p->'contact','notice',p->'notice','refundAvailable',true);
END $$;
REVOKE ALL ON FUNCTION salon_operation_notice(uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_operation_notice(uuid) TO salon_runtime;

CREATE OR REPLACE FUNCTION salon_prepay_open(s uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_store_policy(s)->>'mode'='normal' $$;

-- Immutable member/benefit association, separate from the final debit receipt.
CREATE TABLE order_benefit_intents(
 store_id uuid NOT NULL,order_id uuid NOT NULL,member_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN ('stored_value','punch_card')),card_id uuid,
 PRIMARY KEY(store_id,order_id),FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id),FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id),
 FOREIGN KEY(store_id,card_id,member_id) REFERENCES benefit_lots(store_id,id,member_id),CHECK((kind='punch_card')=(card_id IS NOT NULL))
);
ALTER TABLE order_benefit_intents ENABLE ROW LEVEL SECURITY;ALTER TABLE order_benefit_intents FORCE ROW LEVEL SECURITY;
CREATE POLICY intent_read ON order_benefit_intents FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY intent_insert ON order_benefit_intents FOR INSERT WITH CHECK(salon_store_access(store_id));
GRANT SELECT,INSERT ON order_benefit_intents TO salon_runtime;

CREATE FUNCTION salon_fulfillment_intent(s uuid,oid uuid,m uuid,k text,card uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM orders WHERE store_id=s AND id=oid) AND EXISTS(SELECT 1 FROM order_items WHERE store_id=s AND order_id=oid)
 AND EXISTS(SELECT 1 FROM members WHERE store_id=s AND id=m)
 AND NOT EXISTS(SELECT 1 FROM order_items i WHERE i.store_id=s AND i.order_id=oid AND NOT EXISTS(
 SELECT 1 FROM benefit_lots l JOIN benefit_sources b ON b.store_id=l.store_id AND b.lot_id=l.id
 WHERE l.store_id=s AND l.member_id=m AND l.kind=k AND l.return_lock_id IS NULL AND l.return_closed_id IS NULL
 AND b.subject_version=(SELECT max(version) FROM store_subject_versions WHERE store_id=s)
 AND ((k='stored_value' AND l.remaining_principal_fen+l.remaining_bonus_fen+l.remaining_unknown_fen>0 AND NOT isempty(salon_stored_available(s,l.id))
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(b.snapshot->'offer'->'services') svc WHERE svc->>'serviceId'=i.service_id::text))
 OR(k='punch_card' AND l.id=card AND l.service_id=i.service_id AND l.remaining_uses>=i.quantity))));
$$;
REVOKE ALL ON FUNCTION salon_fulfillment_intent(uuid,uuid,uuid,text,uuid) FROM PUBLIC;
CREATE FUNCTION guard_operation_order_create() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE mode text;i order_benefit_intents;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.store_id::text,2));mode:=salon_store_policy(NEW.store_id)->>'mode';
 IF mode='normal' THEN RETURN NULL;END IF;
 SELECT * INTO i FROM order_benefit_intents WHERE store_id=NEW.store_id AND order_id=NEW.id;
 IF mode<>'fulfillment' OR i.order_id IS NULL OR NOT salon_fulfillment_intent(i.store_id,i.order_id,i.member_id,i.kind,i.card_id) THEN RAISE EXCEPTION 'OPERATION_ORDER_BLOCKED' USING ERRCODE='P0025';END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER operation_order_create AFTER INSERT ON orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_operation_order_create();

CREATE FUNCTION salon_service_allowed(s uuid,oid uuid,benefit boolean,m uuid DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT salon_store_policy(s)->>'mode'='normal' OR (salon_store_policy(s)->>'mode'='fulfillment' AND benefit
 AND NOT EXISTS(SELECT 1 FROM order_benefit_intents WHERE store_id=s AND order_id=oid AND member_id IS DISTINCT FROM m))
$$;
REVOKE ALL ON FUNCTION salon_service_allowed(uuid,uuid,boolean,uuid) FROM PUBLIC;
CREATE FUNCTION guard_operation_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE mode text;oid uuid;m uuid;benefit boolean:=false;i order_benefit_intents;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.store_id::text,2));mode:=salon_store_policy(NEW.store_id)->>'mode';
 IF TG_TABLE_NAME IN ('purchase_orders','prepay_reservations') THEN IF mode<>'normal' THEN RAISE EXCEPTION 'OPERATION_PREPAY_BLOCKED' USING ERRCODE='P0025';END IF;RETURN NEW;END IF;
 IF TG_TABLE_NAME='orders' THEN
  IF NEW.status<>'completed' OR OLD.status='completed' THEN RETURN NEW;END IF;oid:=NEW.id;m:=NEW.member_id;benefit:=NEW.stored_value_receipt_id IS NOT NULL OR NEW.mixed_receipt_id IS NOT NULL;
 ELSIF TG_TABLE_NAME='payment_attempts' THEN oid:=NEW.order_id;benefit:=NEW.mixed_id IS NOT NULL;
  IF NEW.purpose<>'service' THEN IF mode<>'normal' THEN RAISE EXCEPTION 'OPERATION_PREPAY_BLOCKED' USING ERRCODE='P0025';END IF;RETURN NEW;END IF;
  IF benefit THEN SELECT member_id INTO m FROM mixed_settlements WHERE id=NEW.mixed_id;END IF;
 ELSE oid:=NEW.order_id;m:=NEW.member_id;benefit:=true;
 END IF;
 IF NOT salon_service_allowed(NEW.store_id,oid,benefit,m) THEN RAISE EXCEPTION 'OPERATION_SERVICE_BLOCKED' USING ERRCODE='P0025';END IF;
 IF TG_TABLE_NAME IN ('stored_value_plans','mixed_settlements') THEN
  SELECT * INTO i FROM order_benefit_intents WHERE store_id=NEW.store_id AND order_id=oid;
  IF i.order_id IS NOT NULL AND (i.member_id IS DISTINCT FROM m OR(TG_TABLE_NAME='stored_value_plans' AND (i.kind IS DISTINCT FROM to_jsonb(NEW)->>'benefit_kind' OR(i.kind='punch_card' AND i.card_id::text IS DISTINCT FROM to_jsonb(NEW)->'snapshot'->'card'->>'id'))) OR(TG_TABLE_NAME='mixed_settlements' AND i.kind<>'stored_value')) THEN RAISE EXCEPTION 'OPERATION_INTENT_CHANGED' USING ERRCODE='P0025';END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER operation_purchase BEFORE INSERT ON purchase_orders FOR EACH ROW EXECUTE FUNCTION guard_operation_write();
CREATE TRIGGER operation_reservation BEFORE INSERT ON prepay_reservations FOR EACH ROW EXECUTE FUNCTION guard_operation_write();
CREATE TRIGGER operation_plan BEFORE INSERT ON stored_value_plans FOR EACH ROW EXECUTE FUNCTION guard_operation_write();
CREATE TRIGGER operation_mixed BEFORE INSERT ON mixed_settlements FOR EACH ROW EXECUTE FUNCTION guard_operation_write();
CREATE TRIGGER operation_payment BEFORE INSERT ON payment_attempts FOR EACH ROW EXECUTE FUNCTION guard_operation_write();
CREATE TRIGGER operation_complete BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_operation_write();

-- Readiness returns false for trusted late funds; never roll back an authentic receipt.
ALTER FUNCTION salon_mixed_ready(uuid) RENAME TO salon_mixed_ready_before_operation;
REVOKE ALL ON FUNCTION salon_mixed_ready_before_operation(uuid) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_mixed_ready(mid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ SELECT salon_mixed_ready_before_operation(mid) AND EXISTS(SELECT 1 FROM mixed_settlements m WHERE m.id=mid AND m.stored_fen>0 AND salon_service_allowed(m.store_id,m.order_id,true,m.member_id)) $$;
REVOKE ALL ON FUNCTION salon_mixed_ready(uuid) FROM PUBLIC;

CREATE FUNCTION guard_operation_receipt() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.store_id::text,2));
 IF NOT salon_service_allowed(NEW.store_id,NEW.order_id,true,NEW.member_id) THEN RAISE EXCEPTION 'OPERATION_SERVICE_BLOCKED' USING ERRCODE='P0025';END IF;RETURN NEW;
END $$;
CREATE TRIGGER operation_stored_receipt BEFORE INSERT ON stored_value_receipts FOR EACH ROW EXECUTE FUNCTION guard_operation_receipt();
CREATE TRIGGER operation_mixed_receipt BEFORE INSERT ON mixed_receipts FOR EACH ROW EXECUTE FUNCTION guard_operation_receipt();

REVOKE ALL ON FUNCTION guard_operation_order_create(),guard_operation_write(),guard_operation_receipt() FROM PUBLIC;
