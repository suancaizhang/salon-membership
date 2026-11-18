-- Restoring pre-transfer consumption or refunding transferred purchase funds needs
-- a verified recipient/path case. Never silently credit the old or current holder.
CREATE FUNCTION salon_transfer_old_receipt(s uuid,pid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM benefit_transfers t JOIN stored_value_receipts r ON r.store_id=t.store_id AND r.id=pid
 WHERE t.store_id=s AND t.created_at>=r.confirmed_at AND
  (EXISTS(SELECT 1 FROM benefit_allocations a WHERE a.store_id=s AND a.settlement_id=pid AND a.lot_id=t.lot_id)
   OR EXISTS(SELECT 1 FROM punch_card_claims c WHERE c.store_id=s AND c.receipt_id=pid AND c.card_id=t.lot_id)))
$$;
CREATE FUNCTION salon_transfer_refund_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE blocked boolean:=false;BEGIN
 IF TG_TABLE_NAME IN ('benefit_refund_requests','punch_card_reversals') THEN blocked:=salon_transfer_old_receipt(NEW.store_id,NEW.receipt_id);
 ELSIF TG_TABLE_NAME='card_return_cases' THEN blocked:=EXISTS(SELECT 1 FROM benefit_lots WHERE store_id=NEW.store_id AND id=NEW.lot_id AND last_transfer_id IS NOT NULL);
 ELSIF TG_TABLE_NAME='channel_refund_cases' THEN
  IF NEW.kind='card' THEN blocked:=EXISTS(SELECT 1 FROM benefit_lots WHERE store_id=NEW.store_id AND id=NEW.target_id AND last_transfer_id IS NOT NULL);
  ELSIF NEW.kind='service' THEN
   SELECT salon_transfer_old_receipt(NEW.store_id,o.stored_value_receipt_id) OR EXISTS(SELECT 1 FROM mixed_receipts m JOIN mixed_holds h ON h.store_id=m.store_id AND h.mixed_id=m.id JOIN benefit_transfers t ON t.store_id=h.store_id AND t.lot_id=h.lot_id WHERE m.store_id=NEW.store_id AND m.order_id=o.id AND t.created_at>=h.consumed_at)
    INTO blocked FROM orders o WHERE o.store_id=NEW.store_id AND o.id=NEW.target_id;
  END IF;
 END IF;
 IF blocked THEN RAISE EXCEPTION 'TRANSFER_MANUAL_REQUIRED' USING ERRCODE='P0028';END IF;RETURN NEW;
END $$;
CREATE TRIGGER transfer_refund_guard BEFORE INSERT ON benefit_refund_requests FOR EACH ROW EXECUTE FUNCTION salon_transfer_refund_guard();
CREATE TRIGGER transfer_reverse_guard BEFORE INSERT ON punch_card_reversals FOR EACH ROW EXECUTE FUNCTION salon_transfer_refund_guard();
CREATE TRIGGER transfer_return_guard BEFORE INSERT ON card_return_cases FOR EACH ROW EXECUTE FUNCTION salon_transfer_refund_guard();
CREATE TRIGGER transfer_channel_refund_guard BEFORE INSERT ON channel_refund_cases FOR EACH ROW EXECUTE FUNCTION salon_transfer_refund_guard();
CREATE FUNCTION salon_transfer_entry_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF NEW.transfer_id IS NOT NULL AND current_user='salon_runtime' THEN RAISE EXCEPTION 'transfer requires controlled command' USING ERRCODE='42501';END IF;RETURN NEW;END $$;
CREATE TRIGGER transfer_entry_guard BEFORE INSERT ON benefit_entries FOR EACH ROW EXECUTE FUNCTION salon_transfer_entry_guard();
REVOKE ALL ON FUNCTION salon_transfer_old_receipt(uuid,uuid),salon_transfer_refund_guard(),salon_transfer_entry_guard() FROM PUBLIC;

ALTER FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) RENAME TO salon_reverse_punch_before_transfers;
REVOKE ALL ON FUNCTION salon_reverse_punch_before_transfers(uuid,uuid,uuid,text,text,text) FROM PUBLIC,salon_runtime;
CREATE FUNCTION salon_reverse_punch_card(s uuid,pid uuid,rid uuid,rh text,why text,proof text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(s::text,2));
 IF salon_store_access(s,true) IS NOT TRUE THEN RAISE EXCEPTION 'STORED_NOT_FOUND';END IF;
 IF NOT EXISTS(SELECT 1 FROM punch_card_reversals WHERE store_id=s AND request_id=rid) AND salon_transfer_old_receipt(s,pid) THEN RAISE EXCEPTION 'TRANSFER_MANUAL_REQUIRED' USING ERRCODE='P0028';END IF;
 RETURN salon_reverse_punch_before_transfers(s,pid,rid,rh,why,proof);
END $$;
REVOKE ALL ON FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_reverse_punch_card(uuid,uuid,uuid,text,text,text) TO salon_runtime;

CREATE OR REPLACE FUNCTION salon_opening_projection() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l benefit_lots;v bigint:=0;
BEGIN
 IF TG_TABLE_NAME='benefit_lots' THEN
 IF NEW.unknown_fen>0 THEN NEW.remaining_unknown_fen:=NEW.unknown_fen-NEW.consumed_fen;END IF;RETURN NEW;
 ELSIF TG_TABLE_NAME IN ('benefit_allocations','mixed_holds','benefit_restoration_parts','channel_refund_parts') THEN
 SELECT * INTO l FROM benefit_lots WHERE store_id=NEW.store_id AND id=NEW.lot_id;
 IF l.unknown_fen>0 THEN
 IF NEW.principal_fen<>0 OR NEW.bonus_fen<>0 THEN RAISE EXCEPTION 'unknown balance cannot become principal or gift';END IF;
 NEW.unknown_fen:=NEW.end_fen-NEW.start_fen;
 ELSIF NEW.unknown_fen<>0 THEN RAISE EXCEPTION 'unexpected unknown amount';END IF;RETURN NEW;
 ELSIF TG_TABLE_NAME='stored_value_receipts' THEN
 SELECT COALESCE((snapshot->>'unknownFen')::bigint,0) INTO v FROM stored_value_plans WHERE store_id=NEW.store_id AND id=NEW.id;
 NEW.unknown_fen:=v;SELECT unknown_fen-v INTO NEW.balance_unknown_fen FROM benefit_accounts WHERE store_id=NEW.store_id AND member_id=NEW.member_id;RETURN NEW;
 ELSIF TG_TABLE_NAME='mixed_settlements' THEN NEW.unknown_fen:=COALESCE((NEW.snapshot->>'unknownFen')::bigint,0);RETURN NEW;
 ELSIF TG_TABLE_NAME='mixed_receipts' THEN SELECT unknown_fen INTO NEW.unknown_fen FROM mixed_settlements WHERE id=NEW.id;RETURN NEW;
 ELSIF TG_TABLE_NAME='benefit_refund_results' THEN
 IF NEW.outcome='completed' THEN SELECT COALESCE((snapshot->>'unknownFen')::bigint,0) INTO NEW.unknown_fen FROM benefit_refund_requests WHERE id=NEW.id;END IF;RETURN NEW;
 ELSIF TG_TABLE_NAME='benefit_entries' THEN
 SELECT * INTO l FROM benefit_lots WHERE store_id=NEW.store_id AND id=NEW.lot_id;
 IF l.unknown_fen>0 THEN
 CASE NEW.kind
 WHEN 'opening' THEN v:=l.remaining_unknown_fen;
 WHEN 'transfer_in' THEN SELECT (quote->>'unknownFen')::bigint INTO v FROM benefit_transfers WHERE id=NEW.transfer_id;
 WHEN 'transfer_out' THEN SELECT -(quote->>'unknownFen')::bigint INTO v FROM benefit_transfers WHERE id=NEW.transfer_id;
 WHEN 'consumption' THEN SELECT -COALESCE(sum(unknown_fen),0) INTO v FROM benefit_allocations WHERE store_id=NEW.store_id AND settlement_id=NEW.settlement_id AND lot_id=NEW.lot_id;
 WHEN 'consumption_restoration' THEN SELECT COALESCE(sum(unknown_fen),0) INTO v FROM benefit_restoration_parts WHERE result_id=NEW.restoration_id AND lot_id=NEW.lot_id;
 WHEN 'mixed_consumption' THEN SELECT -COALESCE(sum(unknown_fen),0) INTO v FROM mixed_holds WHERE mixed_id=NEW.mixed_id AND lot_id=NEW.lot_id;
 WHEN 'mixed_restoration' THEN SELECT COALESCE(sum(unknown_fen),0) INTO v FROM channel_refund_parts WHERE item_id=NEW.channel_refund_item_id AND lot_id=NEW.lot_id;
 ELSE RAISE EXCEPTION 'unknown opening amount requires historical refund review';END CASE;
 NEW.unknown_fen:=v;
 ELSIF NEW.unknown_fen<>0 THEN RAISE EXCEPTION 'unexpected unknown ledger amount';END IF;
 RETURN NEW;
 END IF;RAISE EXCEPTION 'unexpected opening projection table';
END $$;
