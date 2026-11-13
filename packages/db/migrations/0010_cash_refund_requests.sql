CREATE TABLE cash_refund_requests (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('refund','correction')),
  reason text NOT NULL CHECK(length(reason) BETWEEN 2 AND 300),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL,
  UNIQUE(store_id,request_id),
  UNIQUE(store_id,order_id),
  UNIQUE(store_id,receipt_id),
  UNIQUE(store_id,id,receipt_id,order_id,kind),
  FOREIGN KEY(store_id,receipt_id,order_id) REFERENCES cash_entries(store_id,id,order_id)
);
ALTER TABLE cash_refund_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_refund_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY cash_refund_request_read ON cash_refund_requests FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY cash_refund_request_create ON cash_refund_requests FOR INSERT WITH CHECK (
  salon_store_access(store_id) AND requested_by=nullif(current_setting('app.user_id',true),'')::uuid
  AND EXISTS(SELECT 1 FROM cash_entries c JOIN orders o ON o.store_id=c.store_id AND o.id=c.order_id
    WHERE c.store_id=cash_refund_requests.store_id AND c.id=cash_refund_requests.receipt_id
      AND c.method='cash' AND o.status='completed' AND o.cash_receipt_id=c.id)
);
GRANT SELECT,INSERT ON cash_refund_requests TO salon_runtime;
