CREATE TABLE benefit_accounts (
 store_id uuid NOT NULL, member_id uuid NOT NULL, principal_fen bigint NOT NULL DEFAULT 0 CHECK(principal_fen>=0),
 bonus_fen bigint NOT NULL DEFAULT 0 CHECK(bonus_fen>=0), principal_known boolean NOT NULL DEFAULT true,
 version integer NOT NULL DEFAULT 0 CHECK(version>=0), PRIMARY KEY(store_id,member_id),
 FOREIGN KEY(store_id,member_id) REFERENCES members(store_id,id)
);
CREATE TABLE prepay_reservations (
 id uuid PRIMARY KEY, store_id uuid NOT NULL, member_id uuid NOT NULL, purchase_id uuid NOT NULL, snapshot_hash text NOT NULL,
 amount_fen bigint NOT NULL CHECK(amount_fen BETWEEN 1 AND 100000), request_id uuid NOT NULL, request_hash text NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL,
 UNIQUE(store_id,id), UNIQUE(store_id,purchase_id), UNIQUE(store_id,request_id),
 UNIQUE(store_id,id,member_id,amount_fen), FOREIGN KEY(store_id,member_id) REFERENCES benefit_accounts(store_id,member_id),
 FOREIGN KEY(store_id,purchase_id,snapshot_hash) REFERENCES purchase_orders(store_id,id,snapshot_hash)
);
CREATE TABLE prepay_closures (
 id uuid PRIMARY KEY, store_id uuid NOT NULL, member_id uuid NOT NULL, reservation_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('issued','cancelled')), amount_fen bigint NOT NULL CHECK(amount_fen BETWEEN 1 AND 100000),
 principal_fen bigint NOT NULL CHECK(principal_fen>=0), bonus_fen bigint NOT NULL CHECK(bonus_fen>=0), lot_id uuid,
 received_at timestamptz, booked_at timestamptz NOT NULL, reason text NOT NULL,
 request_id uuid NOT NULL, request_hash text NOT NULL, confirmed_by uuid NOT NULL REFERENCES users(id),
 received_day date GENERATED ALWAYS AS ((received_at AT TIME ZONE 'Asia/Shanghai')::date) STORED,
 booked_day date GENERATED ALWAYS AS ((booked_at AT TIME ZONE 'Asia/Shanghai')::date) STORED,
 UNIQUE(store_id,id), UNIQUE(store_id,reservation_id), UNIQUE(store_id,request_id), UNIQUE(store_id,id,member_id),
 FOREIGN KEY(store_id,reservation_id,member_id,amount_fen) REFERENCES prepay_reservations(store_id,id,member_id,amount_fen),
 CHECK((kind='issued' AND principal_fen=amount_fen AND received_at IS NOT NULL AND received_at<=booked_at AND lot_id=id)
 OR (kind='cancelled' AND principal_fen=0 AND bonus_fen=0 AND received_at IS NULL AND lot_id IS NULL AND length(reason) BETWEEN 8 AND 500))
);
CREATE TABLE benefit_lots (
 id uuid PRIMARY KEY, store_id uuid NOT NULL, member_id uuid NOT NULL,
 kind text NOT NULL DEFAULT 'stored_value' CHECK(kind='stored_value'),
 principal_fen bigint NOT NULL CHECK(principal_fen>0), bonus_fen bigint NOT NULL CHECK(bonus_fen>=0),
 remaining_principal_fen bigint NOT NULL, remaining_bonus_fen bigint NOT NULL, issued_at timestamptz NOT NULL,
 CHECK(remaining_principal_fen BETWEEN 0 AND principal_fen AND remaining_bonus_fen BETWEEN 0 AND bonus_fen),
 UNIQUE(store_id,id,member_id), FOREIGN KEY(store_id,id,member_id) REFERENCES prepay_closures(store_id,id,member_id)
);
ALTER TABLE prepay_closures ADD FOREIGN KEY(store_id,lot_id,member_id) REFERENCES benefit_lots(store_id,id,member_id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE benefit_entries (
 id uuid PRIMARY KEY, store_id uuid NOT NULL, member_id uuid NOT NULL, lot_id uuid NOT NULL,
 kind text NOT NULL DEFAULT 'issuance' CHECK(kind='issuance'), principal_fen bigint NOT NULL CHECK(principal_fen>0), bonus_fen bigint NOT NULL CHECK(bonus_fen>=0),
 account_version integer NOT NULL CHECK(account_version>0), created_at timestamptz NOT NULL,
 CHECK(id=lot_id), UNIQUE(store_id,member_id,account_version),
 FOREIGN KEY(store_id,lot_id,member_id) REFERENCES benefit_lots(store_id,id,member_id)
);
CREATE INDEX prepay_member_history ON prepay_reservations(store_id,member_id,created_at DESC,id);
CREATE INDEX prepay_store_history ON prepay_reservations(store_id,created_at DESC,id);
CREATE INDEX benefit_member_lots ON benefit_lots(store_id,member_id,issued_at,id);
CREATE INDEX topup_received_day ON prepay_closures(store_id,received_day) WHERE kind='issued';
CREATE INDEX topup_booked_day ON prepay_closures(store_id,booked_day) WHERE kind='issued';

-- Invoker functions retain the caller's RLS. No extra privilege or customer identity is exposed.
CREATE FUNCTION salon_benefit_access(s uuid,m uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT salon_store_access(s) OR (current_setting('app.client',true)='customer' AND s=nullif(current_setting('app.store_id',true),'')::uuid
 AND EXISTS(SELECT 1 FROM member_bindings b WHERE b.store_id=s AND b.member_id=m AND b.customer_id=nullif(current_setting('app.user_id',true),'')::uuid AND b.revoked_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=s AND h.member_id=m AND h.released_at IS NULL))
$$;
CREATE FUNCTION salon_prepay_ready(s uuid,pid uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM purchase_orders p JOIN purchase_confirmations c ON c.store_id=p.store_id AND c.purchase_id=p.id
 WHERE p.store_id=s AND p.id=pid AND p.binding_id IS NOT DISTINCT FROM salon_purchase_binding_id(s,p.member_id)
 AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=s AND h.member_id=p.member_id AND h.released_at IS NULL)
 AND p.subject_version=(SELECT max(version) FROM store_subject_versions WHERE store_id=s))
$$;
ALTER TABLE benefit_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE benefit_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE prepay_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE prepay_reservations FORCE ROW LEVEL SECURITY;
ALTER TABLE prepay_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE prepay_closures FORCE ROW LEVEL SECURITY;
ALTER TABLE benefit_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE benefit_lots FORCE ROW LEVEL SECURITY;
ALTER TABLE benefit_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE benefit_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY benefits_read ON benefit_accounts FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY benefits_create ON benefit_accounts FOR INSERT WITH CHECK(salon_store_access(store_id) AND principal_known AND principal_fen=0 AND bonus_fen=0 AND version=0);
CREATE POLICY benefits_update ON benefit_accounts FOR UPDATE USING(salon_store_access(store_id)) WITH CHECK(salon_store_access(store_id));
CREATE POLICY reservation_read ON prepay_reservations FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY reservation_create ON prepay_reservations FOR INSERT WITH CHECK(salon_store_access(store_id)
 AND created_by=nullif(current_setting('app.user_id',true),'')::uuid AND salon_prepay_ready(store_id,purchase_id)
 AND EXISTS(SELECT 1 FROM purchase_orders p WHERE p.store_id=prepay_reservations.store_id AND p.id=prepay_reservations.purchase_id
 AND p.member_id=prepay_reservations.member_id AND (p.snapshot->'offer'->>'priceFen')::bigint=prepay_reservations.amount_fen));
CREATE POLICY closure_read ON prepay_closures FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY closure_create ON prepay_closures FOR INSERT WITH CHECK(salon_store_access(store_id) AND confirmed_by=nullif(current_setting('app.user_id',true),'')::uuid
 AND (kind='cancelled' OR EXISTS(SELECT 1 FROM prepay_reservations r WHERE r.store_id=prepay_closures.store_id AND r.id=prepay_closures.reservation_id AND salon_prepay_ready(r.store_id,r.purchase_id))));
CREATE POLICY lot_read ON benefit_lots FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY lot_create ON benefit_lots FOR INSERT WITH CHECK(salon_store_access(store_id));
CREATE POLICY entry_read ON benefit_entries FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY entry_create ON benefit_entries FOR INSERT WITH CHECK(salon_store_access(store_id));
GRANT SELECT,INSERT ON benefit_accounts,prepay_reservations,prepay_closures,benefit_lots,benefit_entries TO salon_runtime;
GRANT UPDATE(principal_fen,bonus_fen,version) ON benefit_accounts TO salon_runtime;

CREATE FUNCTION check_prepay_limit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a benefit_accounts; held bigint;
BEGIN
 SELECT * INTO a FROM benefit_accounts WHERE store_id=NEW.store_id AND member_id=NEW.member_id FOR UPDATE;
 IF NOT FOUND OR NOT a.principal_known THEN RAISE EXCEPTION 'unknown principal blocks prepay' USING ERRCODE='23514'; END IF;
 SELECT COALESCE(sum(r.amount_fen),0) INTO held FROM prepay_reservations r WHERE r.store_id=NEW.store_id AND r.member_id=NEW.member_id
 AND NOT EXISTS(SELECT 1 FROM prepay_closures c WHERE c.store_id=r.store_id AND c.reservation_id=r.id);
 IF a.principal_fen+held+NEW.amount_fen>300000 THEN RAISE EXCEPTION 'prepay principal limit exceeded' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER prepay_limit BEFORE INSERT ON prepay_reservations FOR EACH ROW EXECUTE FUNCTION check_prepay_limit();

-- Every issued receipt, lot, ledger entry and account projection must commit together.
CREATE FUNCTION check_topup_bundle() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a benefit_accounts; p bigint; g bigint; n integer;
BEGIN
 SELECT * INTO a FROM benefit_accounts WHERE store_id=NEW.store_id AND member_id=NEW.member_id;
 SELECT COALESCE(sum(principal_fen),0),COALESCE(sum(bonus_fen),0),count(*) INTO p,g,n FROM benefit_entries WHERE store_id=NEW.store_id AND member_id=NEW.member_id;
 IF a.store_id IS NULL OR a.principal_fen<>p OR a.bonus_fen<>g OR a.version<>n THEN RAISE EXCEPTION 'benefit ledger projection mismatch' USING ERRCODE='23514'; END IF;
 IF a.principal_fen<>(SELECT COALESCE(sum(remaining_principal_fen),0) FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id)
 OR a.bonus_fen<>(SELECT COALESCE(sum(remaining_bonus_fen),0) FROM benefit_lots WHERE store_id=NEW.store_id AND member_id=NEW.member_id)
 THEN RAISE EXCEPTION 'benefit lot projection mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM prepay_closures c JOIN prepay_reservations r ON r.store_id=c.store_id AND r.id=c.reservation_id
 JOIN purchase_orders po ON po.store_id=r.store_id AND po.id=r.purchase_id
 LEFT JOIN benefit_lots l ON l.store_id=c.store_id AND l.id=c.id
 LEFT JOIN benefit_entries e ON e.store_id=l.store_id AND e.lot_id=l.id
 WHERE c.store_id=NEW.store_id AND c.member_id=NEW.member_id AND
 ((c.kind='cancelled' AND (l.id IS NOT NULL OR e.id IS NOT NULL)) OR (c.kind='issued' AND
 (l.id IS NULL OR e.id IS NULL OR po.snapshot->'offer'->>'kind'<>'stored_value'
 OR c.bonus_fen<>(po.snapshot->'offer'->>'bonusFen')::bigint
 OR l.principal_fen<>c.principal_fen OR l.bonus_fen<>c.bonus_fen OR l.issued_at<>c.booked_at
 OR e.principal_fen<>l.principal_fen OR e.bonus_fen<>l.bonus_fen OR e.created_at<>l.issued_at))))
 THEN RAISE EXCEPTION 'topup receipt, lot and ledger must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER topup_closure_bundle AFTER INSERT ON prepay_closures DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_topup_bundle();
CREATE CONSTRAINT TRIGGER topup_lot_bundle AFTER INSERT ON benefit_lots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_topup_bundle();
CREATE CONSTRAINT TRIGGER topup_entry_bundle AFTER INSERT ON benefit_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_topup_bundle();
CREATE CONSTRAINT TRIGGER topup_account_bundle AFTER INSERT OR UPDATE ON benefit_accounts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_topup_bundle();
