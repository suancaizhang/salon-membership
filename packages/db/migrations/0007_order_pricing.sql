ALTER TABLE orders ADD COLUMN original_total_fen bigint;
ALTER TABLE orders ADD COLUMN pricing_version integer NOT NULL DEFAULT 1 CHECK(pricing_version>0);
UPDATE orders SET original_total_fen=total_fen;
ALTER TABLE orders ALTER COLUMN original_total_fen SET NOT NULL;
ALTER TABLE orders ADD CHECK(original_total_fen>0);
ALTER TABLE orders DROP CONSTRAINT orders_total_fen_check;
ALTER TABLE orders ADD CHECK(total_fen>=0 AND total_fen<=9999999999999);
ALTER TABLE cash_entries ADD COLUMN pricing_version integer NOT NULL DEFAULT 1;

CREATE TABLE order_approvals (
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  version integer NOT NULL CHECK(version>1),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  original_total_fen bigint NOT NULL CHECK(original_total_fen>0),
  previous_total_fen bigint NOT NULL CHECK(previous_total_fen>=0),
  approved_total_fen bigint NOT NULL CHECK(approved_total_fen BETWEEN 0 AND 9999999999999),
  reason text NOT NULL CHECK(length(reason) BETWEEN 2 AND 300),
  kind text NOT NULL CHECK(kind IN ('price_change','waiver')),
  CHECK((approved_total_fen=0 AND kind='waiver') OR (approved_total_fen>0 AND kind='price_change')),
  approved_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL,
  PRIMARY KEY(store_id,order_id,version),
  UNIQUE(store_id,request_id),
  FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id)
);
CREATE TABLE order_price_items (
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  version integer NOT NULL,
  line_number integer NOT NULL,
  payable_fen bigint NOT NULL CHECK(payable_fen>=0),
  PRIMARY KEY(store_id,order_id,version,line_number),
  FOREIGN KEY(store_id,order_id,version) REFERENCES order_approvals(store_id,order_id,version),
  FOREIGN KEY(store_id,order_id,line_number) REFERENCES order_items(store_id,order_id,line_number)
);
ALTER TABLE order_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_approvals FORCE ROW LEVEL SECURITY;
ALTER TABLE order_price_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_price_items FORCE ROW LEVEL SECURITY;
CREATE POLICY approvals_read ON order_approvals FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY approvals_create ON order_approvals FOR INSERT WITH CHECK(salon_store_access(store_id,true) AND approved_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY priced_items_read ON order_price_items FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY priced_items_create ON order_price_items FOR INSERT WITH CHECK(salon_store_access(store_id,true));
CREATE POLICY orders_approve_price ON orders FOR UPDATE USING(salon_store_access(store_id,true) AND status='draft') WITH CHECK(salon_store_access(store_id,true) AND status='draft');
GRANT SELECT,INSERT ON order_approvals,order_price_items TO salon_runtime;
GRANT UPDATE(total_fen,pricing_version) ON orders TO salon_runtime;

CREATE FUNCTION guard_order_pricing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.total_fen,NEW.pricing_version) IS DISTINCT FROM (OLD.total_fen,OLD.pricing_version)
    AND current_user='salon_runtime' AND (OLD.status<>'draft' OR NOT salon_store_access(OLD.store_id,true))
  THEN RAISE EXCEPTION 'only an active owner may approve draft pricing' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_order_pricing BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION guard_order_pricing();
CREATE FUNCTION check_order_pricing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o orders%ROWTYPE; original_amount bigint; item_count integer;
BEGIN
  SELECT * INTO o FROM orders WHERE store_id=NEW.store_id AND id=NEW.id;
  SELECT COALESCE(sum(line_total_fen),0),count(*) INTO original_amount,item_count FROM order_items WHERE store_id=o.store_id AND order_id=o.id;
  IF o.original_total_fen<>original_amount OR item_count=0 THEN RAISE EXCEPTION 'original order pricing mismatch' USING ERRCODE='23514'; END IF;
  IF o.pricing_version=1 THEN
    IF o.total_fen<>original_amount THEN RAISE EXCEPTION 'unapproved order price' USING ERRCODE='23514'; END IF;
  ELSIF NOT EXISTS(SELECT 1 FROM order_approvals a WHERE a.store_id=o.store_id AND a.order_id=o.id AND a.version=o.pricing_version AND a.approved_total_fen=o.total_fen AND a.original_total_fen=o.original_total_fen)
    OR (SELECT count(*) FROM order_price_items p WHERE p.store_id=o.store_id AND p.order_id=o.id AND p.version=o.pricing_version)<>item_count
    OR (SELECT sum(payable_fen) FROM order_price_items p WHERE p.store_id=o.store_id AND p.order_id=o.id AND p.version=o.pricing_version)<>o.total_fen
  THEN RAISE EXCEPTION 'approved order pricing mismatch' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_pricing_consistency AFTER INSERT OR UPDATE ON orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_order_pricing();

CREATE OR REPLACE FUNCTION check_cash_order_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_store uuid; target_order uuid;
BEGIN
  target_store:=NEW.store_id;
  IF TG_TABLE_NAME='orders' THEN target_order:=NEW.id; ELSE target_order:=NEW.order_id; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM orders o JOIN cash_entries c ON c.store_id=o.store_id AND c.order_id=o.id AND c.id=o.cash_receipt_id
    WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed'
      AND o.total_fen=c.amount_fen AND o.completed_at=c.booked_at AND o.service_occurred_at=c.service_occurred_at AND o.pricing_version=c.pricing_version
      AND o.total_fen=(SELECT sum(COALESCE(p.payable_fen,i.line_total_fen)) FROM order_items i LEFT JOIN order_price_items p
        ON p.store_id=i.store_id AND p.order_id=i.order_id AND p.line_number=i.line_number AND p.version=o.pricing_version WHERE i.store_id=o.store_id AND i.order_id=o.id)
  ) THEN RAISE EXCEPTION 'cash receipt and completed order must commit together' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
