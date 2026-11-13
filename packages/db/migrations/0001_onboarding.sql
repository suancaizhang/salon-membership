CREATE TABLE users (
  id uuid PRIMARY KEY,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE platform_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL
);
CREATE TABLE auth_identities (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  provider text NOT NULL,
  app_id text NOT NULL,
  subject_id text NOT NULL,
  UNIQUE(provider, app_id, subject_id)
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  client text NOT NULL CHECK(client IN ('platform', 'merchant')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE stores (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE,
  request_hash text NOT NULL,
  name text NOT NULL CHECK(length(name) BETWEEN 2 AND 60),
  address text NOT NULL CHECK(length(address) BETWEEN 4 AND 200),
  contact_name text NOT NULL,
  contact_phone_encrypted text NOT NULL,
  status text NOT NULL DEFAULT 'configuration' CHECK(status = 'configuration'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE store_staff (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK(role IN ('owner', 'cashier')),
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id, user_id),
  UNIQUE(store_id, id)
);
CREATE UNIQUE INDEX one_active_owner ON store_staff(store_id) WHERE role = 'owner' AND status = 'active';
CREATE INDEX staff_by_user ON store_staff(user_id, status);
CREATE TABLE owner_invitations (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  consumed_by uuid REFERENCES users(id),
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_pending_invitation ON owner_invitations(store_id) WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE TABLE audit_logs (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  actor_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL,
  subject_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE stores FORCE ROW LEVEL SECURITY;
ALTER TABLE store_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_staff FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY staff_read ON store_staff FOR SELECT USING (
  current_setting('app.platform_admin', true) = 'true'
  OR (user_id = nullif(current_setting('app.user_id', true), '')::uuid AND status = 'active')
);
CREATE POLICY staff_write ON store_staff FOR INSERT WITH CHECK (
  current_setting('app.platform_admin', true) = 'true'
);
CREATE POLICY stores_read ON stores FOR SELECT USING (
  current_setting('app.platform_admin', true) = 'true'
  OR EXISTS (SELECT 1 FROM store_staff s WHERE s.store_id = stores.id AND s.user_id = nullif(current_setting('app.user_id', true), '')::uuid AND s.status = 'active')
);
CREATE POLICY stores_write ON stores FOR INSERT WITH CHECK (current_setting('app.platform_admin', true) = 'true');
CREATE POLICY stores_lock ON stores FOR UPDATE USING (current_setting('app.platform_admin', true) = 'true') WITH CHECK (current_setting('app.platform_admin', true) = 'true');
CREATE POLICY audit_read ON audit_logs FOR SELECT USING (current_setting('app.platform_admin', true) = 'true');
CREATE POLICY audit_append ON audit_logs FOR INSERT WITH CHECK (
  actor_id = nullif(current_setting('app.user_id', true), '')::uuid
);

-- Invitations are server-only capabilities: no list/read route for a merchant.
-- Only the authorization Module can redeem their cryptographic random token.
GRANT USAGE ON SCHEMA public TO salon_runtime;
GRANT SELECT, INSERT ON users, auth_identities, stores, store_staff, audit_logs TO salon_runtime;
GRANT UPDATE ON stores TO salon_runtime;
GRANT SELECT ON platform_accounts TO salon_runtime;
GRANT SELECT, INSERT, UPDATE ON sessions, owner_invitations TO salon_runtime;

