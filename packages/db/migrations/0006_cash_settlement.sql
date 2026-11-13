ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN ('draft','completed'));
ALTER TABLE orders ADD COLUMN completed_at timestamptz;
ALTER TABLE orders ADD COLUMN service_occurred_at timestamptz;
ALTER TABLE orders ADD COLUMN cash_receipt_id uuid;

CREATE TABLE cash_entries (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  receipt_number text NOT NULL UNIQUE,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  amount_fen bigint NOT NULL CHECK(amount_fen>0),
  method text NOT NULL DEFAULT 'cash' CHECK(method='cash'),
  source text NOT NULL DEFAULT 'manual_confirmation' CHECK(source='manual_confirmation'),
  reconciliation_status text NOT NULL DEFAULT 'unreconciled' CHECK(reconciliation_status='unreconciled'),
  store_name text NOT NULL,
  confirmed_by uuid NOT NULL REFERENCES users(id),
  service_occurred_at timestamptz NOT NULL,
  booked_at timestamptz NOT NULL,
  service_day date GENERATED ALWAYS AS ((service_occurred_at AT TIME ZONE 'Asia/Shanghai')::date) STORED,
  booked_day date GENERATED ALWAYS AS ((booked_at AT TIME ZONE 'Asia/Shanghai')::date) STORED,
  CHECK(service_occurred_at<=booked_at),
  UNIQUE(store_id,request_id),
  UNIQUE(store_id,order_id),
  UNIQUE(store_id,id,order_id),
  FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id)
);
CREATE INDEX cash_entries_by_booked_day ON cash_entries(store_id,booked_day);
CREATE INDEX completed_orders_by_service_time ON orders(store_id,service_occurred_at) WHERE status='completed';
ALTER TABLE orders ADD FOREIGN KEY(store_id,cash_receipt_id,id) REFERENCES cash_entries(store_id,id,order_id);
ALTER TABLE orders ADD CONSTRAINT orders_completion_fields CHECK (
  (status='draft' AND completed_at IS NULL AND service_occurred_at IS NULL AND cash_receipt_id IS NULL)
  OR (status='completed' AND completed_at IS NOT NULL AND service_occurred_at IS NOT NULL AND cash_receipt_id IS NOT NULL)
);

ALTER TABLE cash_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY cash_read ON cash_entries FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY cash_create ON cash_entries FOR INSERT WITH CHECK (
  salon_store_access(store_id) AND confirmed_by=nullif(current_setting('app.user_id',true),'')::uuid
  AND EXISTS(SELECT 1 FROM orders o WHERE o.store_id=cash_entries.store_id AND o.id=cash_entries.order_id AND o.status='draft' AND o.total_fen=cash_entries.amount_fen)
);
CREATE POLICY orders_finish ON orders FOR UPDATE USING(salon_store_access(store_id) AND status='draft')
  WITH CHECK(salon_store_access(store_id) AND status='completed');
GRANT SELECT,INSERT ON cash_entries TO salon_runtime;
GRANT UPDATE(status,completed_at,service_occurred_at,cash_receipt_id) ON orders TO salon_runtime;
DROP POLICY order_items_create ON order_items;
CREATE POLICY order_items_create ON order_items FOR INSERT WITH CHECK (
  salon_store_access(store_id) AND EXISTS(SELECT 1 FROM orders o WHERE o.store_id=order_items.store_id AND o.id=order_items.order_id AND o.status='draft')
);

-- Deferred checks protect the final transaction state: neither a receipt alone
-- nor a completed order without its matching cash fact can commit.
CREATE FUNCTION check_cash_order_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_store uuid; target_order uuid;
BEGIN
  target_store:=NEW.store_id;
  IF TG_TABLE_NAME='orders' THEN target_order:=NEW.id; ELSE target_order:=NEW.order_id; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM orders o JOIN cash_entries c ON c.store_id=o.store_id AND c.order_id=o.id AND c.id=o.cash_receipt_id
    WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed'
      AND o.total_fen=c.amount_fen AND o.completed_at=c.booked_at AND o.service_occurred_at=c.service_occurred_at
      AND o.total_fen=(SELECT COALESCE(sum(i.line_total_fen),0) FROM order_items i WHERE i.store_id=o.store_id AND i.order_id=o.id)
  ) THEN RAISE EXCEPTION 'cash receipt and completed order must commit together' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cash_order_consistency AFTER INSERT ON cash_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_cash_order_consistency();
CREATE CONSTRAINT TRIGGER completed_order_consistency AFTER UPDATE ON orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status='completed') EXECUTE FUNCTION check_cash_order_consistency();
