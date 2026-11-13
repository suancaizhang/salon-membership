ALTER TABLE platform_accounts ADD COLUMN role text NOT NULL DEFAULT 'admin' CHECK(role IN ('admin', 'support'));
ALTER TABLE sessions DROP CONSTRAINT sessions_client_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_client_check CHECK(client IN ('platform', 'merchant', 'customer'));

CREATE TABLE staff_invitations (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  consumed_by uuid REFERENCES users(id),
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_pending_cashier_invitation ON staff_invitations(store_id) WHERE consumed_at IS NULL AND revoked_at IS NULL;
ALTER TABLE store_staff ADD COLUMN disabled_at timestamptz;

DROP POLICY staff_read ON store_staff;
CREATE POLICY staff_read ON store_staff FOR SELECT USING (
  current_setting('app.platform_admin', true) = 'true'
  OR (current_setting('app.client', true) = 'merchant' AND user_id = nullif(current_setting('app.user_id', true), '')::uuid AND status = 'active')
  OR (store_id = nullif(current_setting('app.store_id', true), '')::uuid AND current_setting('app.store_role', true) = 'owner')
  OR store_id = nullif(current_setting('app.staff_grant_store', true), '')::uuid
);
CREATE POLICY staff_owner_insert ON store_staff FOR INSERT WITH CHECK (
  store_id = nullif(current_setting('app.staff_grant_store', true), '')::uuid AND role = 'cashier'
);
CREATE POLICY staff_owner_update ON store_staff FOR UPDATE USING (
  (store_id = nullif(current_setting('app.store_id', true), '')::uuid AND current_setting('app.store_role', true) = 'owner' AND role = 'cashier')
  OR (store_id = nullif(current_setting('app.staff_grant_store', true), '')::uuid AND role = 'cashier')
) WITH CHECK (role = 'cashier');
DROP POLICY stores_read ON stores;
CREATE POLICY stores_read ON stores FOR SELECT USING (
  current_setting('app.platform_admin', true) = 'true'
  OR (current_setting('app.client', true) = 'merchant' AND EXISTS (
    SELECT 1 FROM store_staff s WHERE s.store_id = stores.id AND s.user_id = nullif(current_setting('app.user_id', true), '')::uuid AND s.status = 'active'
  ))
);
CREATE POLICY audit_owner_read ON audit_logs FOR SELECT USING (
  store_id = nullif(current_setting('app.store_id', true), '')::uuid AND current_setting('app.store_role', true) = 'owner'
);
GRANT UPDATE ON store_staff TO salon_runtime;
-- Cryptographic capabilities are resolved only by the authorization Module.
GRANT SELECT, INSERT, UPDATE ON staff_invitations TO salon_runtime;
