ALTER TABLE cash_entries DROP CONSTRAINT cash_entries_method_check;
ALTER TABLE cash_entries ADD CONSTRAINT cash_entries_method_check CHECK(method IN ('cash','external'));
ALTER TABLE cash_entries ADD COLUMN external_channel text;
ALTER TABLE cash_entries ADD COLUMN business_reference text;
ALTER TABLE cash_entries ADD COLUMN received_at timestamptz;
UPDATE cash_entries SET received_at=booked_at;
ALTER TABLE cash_entries ADD COLUMN received_day date GENERATED ALWAYS AS ((received_at AT TIME ZONE 'Asia/Shanghai')::date) STORED;
ALTER TABLE cash_entries ADD CHECK(received_at IS NOT NULL AND received_at<=booked_at);
ALTER TABLE cash_entries ADD CHECK(
  (method='cash' AND external_channel IS NULL AND business_reference IS NULL AND received_at=booked_at)
  OR (method='external' AND external_channel IS NOT NULL AND external_channel IN ('wechat','alipay','other') AND business_reference IS NOT NULL AND length(business_reference) BETWEEN 4 AND 100)
);
CREATE UNIQUE INDEX external_business_reference ON cash_entries(store_id,external_channel,business_reference) WHERE method='external';
CREATE INDEX external_received_day ON cash_entries(store_id,received_day) WHERE method='external';
