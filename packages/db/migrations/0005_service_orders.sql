CREATE TABLE service_staff (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  active boolean NOT NULL,
  version integer NOT NULL CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id,id)
);
CREATE TABLE service_staff_changes (
  store_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  staff_id uuid NOT NULL,
  version integer NOT NULL,
  name text NOT NULL,
  active boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(store_id,request_id),
  UNIQUE(store_id,staff_id,version),
  FOREIGN KEY(store_id,staff_id) REFERENCES service_staff(store_id,id)
);
CREATE TABLE orders (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  type text NOT NULL DEFAULT 'service' CHECK(type='service'),
  customer_type text NOT NULL DEFAULT 'walk_in' CHECK(customer_type='walk_in'),
  status text NOT NULL DEFAULT 'draft' CHECK(status='draft'),
  total_fen bigint NOT NULL CHECK(total_fen>0),
  service_staff_id uuid NOT NULL,
  service_staff_name text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  opened_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id,id),
  UNIQUE(store_id,request_id),
  FOREIGN KEY(store_id,service_staff_id) REFERENCES service_staff(store_id,id)
);
CREATE INDEX orders_by_store_time ON orders(store_id,opened_at DESC,id);
CREATE TABLE order_items (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  line_number integer NOT NULL CHECK(line_number BETWEEN 1 AND 20),
  service_id uuid NOT NULL,
  service_version integer NOT NULL,
  service_name text NOT NULL,
  unit_price_fen bigint NOT NULL CHECK(unit_price_fen>0),
  quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 20),
  line_total_fen bigint NOT NULL CHECK(line_total_fen=unit_price_fen*quantity),
  UNIQUE(store_id,order_id,line_number),
  FOREIGN KEY(store_id,order_id) REFERENCES orders(store_id,id),
  FOREIGN KEY(store_id,service_id,service_version) REFERENCES service_versions(store_id,service_id,version)
);

ALTER TABLE service_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_staff FORCE ROW LEVEL SECURITY;
ALTER TABLE service_staff_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_staff_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY service_staff_read ON service_staff FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY service_staff_create ON service_staff FOR INSERT WITH CHECK(salon_store_access(store_id,true));
CREATE POLICY service_staff_edit ON service_staff FOR UPDATE USING(salon_store_access(store_id,true)) WITH CHECK(salon_store_access(store_id,true));
CREATE POLICY staff_changes_read ON service_staff_changes FOR SELECT USING(salon_store_access(store_id,true));
CREATE POLICY staff_changes_append ON service_staff_changes FOR INSERT WITH CHECK(salon_store_access(store_id,true));
CREATE POLICY orders_read ON orders FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY orders_create ON orders FOR INSERT WITH CHECK(salon_store_access(store_id) AND created_by=nullif(current_setting('app.user_id',true),'')::uuid);
CREATE POLICY order_items_read ON order_items FOR SELECT USING(salon_store_access(store_id));
CREATE POLICY order_items_create ON order_items FOR INSERT WITH CHECK(salon_store_access(store_id));
GRANT SELECT,INSERT,UPDATE ON service_staff TO salon_runtime;
GRANT SELECT,INSERT ON service_staff_changes,orders,order_items TO salon_runtime;
-- No DELETE rights; service versions and order snapshots are append-only in T03.
