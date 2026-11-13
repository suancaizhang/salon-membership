ALTER TABLE members ADD COLUMN member_no text;
UPDATE members SET member_no='HY-'||upper(id::text);
ALTER TABLE members ALTER COLUMN member_no SET NOT NULL;
-- Legacy T02 fixtures/imports may omit the number; new registrations supply it.
ALTER TABLE members ALTER COLUMN member_no SET DEFAULT ('HY-'||upper(gen_random_uuid()::text));
ALTER TABLE members ADD UNIQUE(store_id,member_no);
ALTER TABLE members ADD COLUMN phone_encrypted text;
ALTER TABLE members ADD COLUMN phone_lookup text;
ALTER TABLE members ADD COLUMN phone_masked text;
ALTER TABLE members ADD COLUMN source text NOT NULL DEFAULT 'legacy_t02' CHECK(source IN ('legacy_t02','owner_web','merchant_mini'));
ALTER TABLE members ADD COLUMN created_by uuid REFERENCES users(id);
ALTER TABLE members ADD COLUMN request_id uuid;
ALTER TABLE members ADD COLUMN request_hash text;
ALTER TABLE members ADD UNIQUE(store_id,request_id);
ALTER TABLE members ADD CHECK((phone_encrypted IS NULL AND phone_lookup IS NULL AND phone_masked IS NULL)
  OR (phone_encrypted IS NOT NULL AND phone_lookup IS NOT NULL AND phone_masked IS NOT NULL AND phone_lookup ~ '^[0-9a-f]{64}$' AND phone_masked ~ '^1[3-9][0-9][*]{4}[0-9]{4}$'));
CREATE INDEX member_phone_lookup ON members(store_id,phone_lookup) WHERE phone_lookup IS NOT NULL;
CREATE POLICY members_create ON members FOR INSERT WITH CHECK(salon_store_access(store_id)
  AND created_by=nullif(current_setting('app.user_id',true),'')::uuid
  AND source IN ('owner_web','merchant_mini') AND request_id IS NOT NULL AND request_hash IS NOT NULL);
GRANT INSERT ON members TO salon_runtime;
