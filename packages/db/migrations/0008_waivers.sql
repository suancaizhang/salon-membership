ALTER TABLE orders ADD COLUMN waiver_receipt_id uuid;
CREATE TABLE waiver_completions (
  id uuid PRIMARY KEY, store_id uuid NOT NULL, order_id uuid NOT NULL, pricing_version integer NOT NULL,
  request_id uuid NOT NULL, request_hash text NOT NULL, receipt_number text NOT NULL UNIQUE, store_name text NOT NULL,
  confirmed_by uuid NOT NULL REFERENCES users(id), service_occurred_at timestamptz NOT NULL, booked_at timestamptz NOT NULL,
  CHECK(service_occurred_at<=booked_at),
  UNIQUE(store_id,order_id),UNIQUE(store_id,request_id),UNIQUE(store_id,id,order_id),
  FOREIGN KEY(store_id,order_id,pricing_version) REFERENCES order_approvals(store_id,order_id,version)
);
ALTER TABLE orders ADD FOREIGN KEY(store_id,waiver_receipt_id,id) REFERENCES waiver_completions(store_id,id,order_id);
ALTER TABLE orders DROP CONSTRAINT orders_completion_fields;
ALTER TABLE orders ADD CONSTRAINT orders_completion_fields CHECK (
  (status='draft' AND completed_at IS NULL AND service_occurred_at IS NULL AND cash_receipt_id IS NULL AND waiver_receipt_id IS NULL)
  OR (status='completed' AND completed_at IS NOT NULL AND service_occurred_at IS NOT NULL AND
    ((total_fen>0 AND cash_receipt_id IS NOT NULL AND waiver_receipt_id IS NULL)
      OR (total_fen=0 AND cash_receipt_id IS NULL AND waiver_receipt_id IS NOT NULL)))
);
ALTER TABLE waiver_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE waiver_completions FORCE ROW LEVEL SECURITY;
CREATE POLICY waiver_read ON waiver_completions FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY waiver_create ON waiver_completions FOR INSERT WITH CHECK(salon_store_access(store_id) AND confirmed_by=nullif(current_setting('app.user_id',true),'')::uuid AND
  EXISTS(SELECT 1 FROM orders o JOIN order_approvals a ON a.store_id=o.store_id AND a.order_id=o.id AND a.version=o.pricing_version WHERE o.store_id=waiver_completions.store_id AND o.id=waiver_completions.order_id AND o.status='draft' AND o.total_fen=0 AND o.pricing_version=waiver_completions.pricing_version AND a.kind='waiver'));
GRANT SELECT,INSERT ON waiver_completions TO salon_runtime;
GRANT UPDATE(waiver_receipt_id) ON orders TO salon_runtime;
CREATE OR REPLACE FUNCTION check_cash_order_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_store uuid; target_order uuid;
BEGIN
  target_store:=NEW.store_id;
  IF TG_TABLE_NAME='orders' THEN target_order:=NEW.id; ELSE target_order:=NEW.order_id; END IF;
  IF EXISTS (
    SELECT 1 FROM orders o JOIN waiver_completions w ON w.store_id=o.store_id AND w.order_id=o.id AND w.id=o.waiver_receipt_id
    JOIN order_approvals a ON a.store_id=o.store_id AND a.order_id=o.id AND a.version=w.pricing_version
    WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed' AND o.total_fen=0 AND o.cash_receipt_id IS NULL
      AND o.pricing_version=w.pricing_version AND a.kind='waiver' AND a.approved_total_fen=0
      AND o.completed_at=w.booked_at AND o.service_occurred_at=w.service_occurred_at
  ) THEN RETURN NULL; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM orders o JOIN cash_entries c ON c.store_id=o.store_id AND c.order_id=o.id AND c.id=o.cash_receipt_id
    WHERE o.store_id=target_store AND o.id=target_order AND o.status='completed' AND o.waiver_receipt_id IS NULL
      AND o.total_fen=c.amount_fen AND o.completed_at=c.booked_at AND o.service_occurred_at=c.service_occurred_at AND o.pricing_version=c.pricing_version
      AND o.total_fen=(SELECT sum(COALESCE(p.payable_fen,i.line_total_fen)) FROM order_items i LEFT JOIN order_price_items p
        ON p.store_id=i.store_id AND p.order_id=i.order_id AND p.line_number=i.line_number AND p.version=o.pricing_version WHERE i.store_id=o.store_id AND i.order_id=o.id)
  ) THEN RAISE EXCEPTION 'receipt and completed order must commit together' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER waiver_order_consistency AFTER INSERT ON waiver_completions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_cash_order_consistency();
