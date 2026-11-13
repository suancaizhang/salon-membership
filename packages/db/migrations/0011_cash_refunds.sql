CREATE TABLE cash_refunds (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  application_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('refund','correction')),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  receipt_number text NOT NULL UNIQUE,
  amount_fen bigint NOT NULL CHECK(amount_fen>0),
  evidence text NOT NULL CHECK(length(evidence) BETWEEN 4 AND 300),
  cash_returned boolean NOT NULL,
  no_cash_collected boolean NOT NULL,
  confirmed_by uuid NOT NULL REFERENCES users(id),
  occurred_at timestamptz NOT NULL,
  booked_at timestamptz NOT NULL,
  occurred_day date GENERATED ALWAYS AS ((occurred_at AT TIME ZONE 'Asia/Shanghai')::date) STORED,
  booked_day date GENERATED ALWAYS AS ((booked_at AT TIME ZONE 'Asia/Shanghai')::date) STORED,
  CHECK(occurred_at<=booked_at),
  CHECK((kind='refund' AND cash_returned AND NOT no_cash_collected) OR (kind='correction' AND NOT cash_returned AND no_cash_collected)),
  UNIQUE(store_id,request_id),
  UNIQUE(store_id,receipt_id),
  UNIQUE(store_id,application_id),
  FOREIGN KEY(store_id,application_id,receipt_id,order_id,kind) REFERENCES cash_refund_requests(store_id,id,receipt_id,order_id,kind)
);
CREATE INDEX cash_refunds_occurred_day ON cash_refunds(store_id,occurred_day);
CREATE INDEX cash_refunds_booked_day ON cash_refunds(store_id,booked_day);
ALTER TABLE cash_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY cash_refund_read ON cash_refunds FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY cash_refund_complete ON cash_refunds FOR INSERT WITH CHECK (
  salon_store_access(store_id,true) AND confirmed_by=nullif(current_setting('app.user_id',true),'')::uuid
  AND EXISTS(SELECT 1 FROM cash_entries c WHERE c.store_id=cash_refunds.store_id AND c.id=cash_refunds.receipt_id
    AND c.method='cash' AND c.amount_fen=cash_refunds.amount_fen AND c.booked_at<=cash_refunds.occurred_at)
);
GRANT SELECT,INSERT ON cash_refunds TO salon_runtime;
