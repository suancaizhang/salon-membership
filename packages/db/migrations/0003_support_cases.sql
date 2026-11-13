-- Minimal read model for T02 access control; member creation/claiming is T07.
CREATE TABLE members (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id,id)
);
CREATE TABLE support_cases (
  id uuid PRIMARY KEY,
  request_hash text NOT NULL,
  store_id uuid NOT NULL REFERENCES stores(id),
  support_user_id uuid NOT NULL REFERENCES platform_accounts(user_id),
  reason text NOT NULL CHECK(length(reason) BETWEEN 4 AND 300),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id,id)
);
CREATE TABLE support_access_grants (
  id uuid PRIMARY KEY,
  request_hash text NOT NULL,
  store_id uuid NOT NULL,
  case_id uuid NOT NULL,
  action text NOT NULL DEFAULT 'member.read' CHECK(action='member.read'),
  granted_by uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(store_id,case_id) REFERENCES support_cases(store_id,id),
  UNIQUE(store_id,id)
);
CREATE UNIQUE INDEX one_live_case_grant ON support_access_grants(case_id) WHERE revoked_at IS NULL;
CREATE TABLE support_grant_members (
  store_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  member_id uuid NOT NULL,
  PRIMARY KEY(grant_id,member_id),
  FOREIGN KEY(store_id,grant_id) REFERENCES support_access_grants(store_id,id),
  FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id)
);
ALTER TABLE audit_logs ADD COLUMN case_id uuid;
ALTER TABLE audit_logs ADD COLUMN grant_id uuid;
ALTER TABLE audit_logs ADD FOREIGN KEY(store_id,case_id) REFERENCES support_cases(store_id,id);
ALTER TABLE audit_logs ADD FOREIGN KEY(store_id,grant_id) REFERENCES support_access_grants(store_id,id);

ALTER TABLE members ENABLE ROW LEVEL SECURITY;
ALTER TABLE members FORCE ROW LEVEL SECURITY;
ALTER TABLE support_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE support_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_access_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE support_grant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_grant_members FORCE ROW LEVEL SECURITY;

CREATE POLICY cases_read ON support_cases FOR SELECT USING (
  current_setting('app.platform_admin',true)='true'
  OR (current_setting('app.client',true)='platform' AND support_user_id=nullif(current_setting('app.user_id',true),'')::uuid)
  OR (store_id=nullif(current_setting('app.store_id',true),'')::uuid AND current_setting('app.store_role',true)='owner')
);
CREATE POLICY cases_create ON support_cases FOR INSERT WITH CHECK (current_setting('app.platform_admin',true)='true');
CREATE POLICY grants_read ON support_access_grants FOR SELECT USING (
  (store_id=nullif(current_setting('app.store_id',true),'')::uuid AND current_setting('app.store_role',true)='owner')
  OR (current_setting('app.client',true)='platform' AND EXISTS (SELECT 1 FROM support_cases c WHERE c.id=case_id AND c.support_user_id=nullif(current_setting('app.user_id',true),'')::uuid))
);
CREATE POLICY grants_create ON support_access_grants FOR INSERT WITH CHECK (
  store_id=nullif(current_setting('app.store_id',true),'')::uuid AND current_setting('app.store_role',true)='owner'
  AND granted_by=nullif(current_setting('app.user_id',true),'')::uuid
);
CREATE POLICY grants_revoke ON support_access_grants FOR UPDATE USING (
  store_id=nullif(current_setting('app.store_id',true),'')::uuid AND current_setting('app.store_role',true)='owner'
);
CREATE POLICY grant_members_read ON support_grant_members FOR SELECT USING (
  (store_id=nullif(current_setting('app.store_id',true),'')::uuid AND current_setting('app.store_role',true)='owner')
  OR EXISTS (SELECT 1 FROM support_access_grants g JOIN support_cases c ON c.id=g.case_id
    WHERE g.id=grant_id AND c.id=nullif(current_setting('app.case_id',true),'')::uuid
    AND c.support_user_id=nullif(current_setting('app.user_id',true),'')::uuid AND current_setting('app.client',true)='platform'
    AND g.revoked_at IS NULL AND g.expires_at > COALESCE(nullif(current_setting('app.access_time',true),'')::timestamptz,statement_timestamp()))
);
CREATE POLICY grant_members_create ON support_grant_members FOR INSERT WITH CHECK (
  store_id=nullif(current_setting('app.store_id',true),'')::uuid AND current_setting('app.store_role',true)='owner'
);
-- Even platform admins receive no blanket member access.
CREATE POLICY members_read ON members FOR SELECT USING (
  (current_setting('app.client',true)='merchant' AND store_id=nullif(current_setting('app.store_id',true),'')::uuid
    AND EXISTS(SELECT 1 FROM store_staff s WHERE s.store_id=members.store_id AND s.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND s.status='active'))
  OR (current_setting('app.client',true)='platform' AND EXISTS (
    SELECT 1 FROM support_grant_members gm JOIN support_access_grants g ON g.id=gm.grant_id JOIN support_cases c ON c.id=g.case_id
    WHERE gm.member_id=members.id AND gm.store_id=members.store_id
    AND c.id=nullif(current_setting('app.case_id',true),'')::uuid AND c.support_user_id=nullif(current_setting('app.user_id',true),'')::uuid
    AND g.revoked_at IS NULL AND g.expires_at > COALESCE(nullif(current_setting('app.access_time',true),'')::timestamptz,statement_timestamp())
  ))
);
GRANT SELECT ON members TO salon_runtime;
GRANT SELECT,INSERT ON support_cases,support_grant_members TO salon_runtime;
GRANT SELECT,INSERT,UPDATE ON support_access_grants TO salon_runtime;
