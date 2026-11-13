ALTER TABLE benefit_lots DROP CONSTRAINT benefit_lots_kind_check;
ALTER TABLE benefit_lots ADD COLUMN total_uses integer;
ALTER TABLE benefit_lots ADD COLUMN remaining_uses integer;
ALTER TABLE benefit_lots ADD COLUMN service_id uuid;
ALTER TABLE benefit_lots ADD FOREIGN KEY(store_id,service_id) REFERENCES services(store_id,id);
ALTER TABLE benefit_lots ADD CHECK((kind='stored_value' AND total_uses IS NULL AND remaining_uses IS NULL AND service_id IS NULL)
 OR(kind='punch_card' AND bonus_fen=0 AND total_uses IS NOT NULL AND remaining_uses IS NOT NULL AND total_uses BETWEEN 1 AND 10000 AND remaining_uses BETWEEN 0 AND total_uses AND service_id IS NOT NULL));
ALTER TABLE stored_value_plans ADD COLUMN benefit_kind text NOT NULL DEFAULT 'stored_value' CHECK(benefit_kind IN ('stored_value','punch_card'));
ALTER TABLE stored_value_plans ALTER COLUMN binding_id DROP NOT NULL;
ALTER TABLE stored_value_plans ADD CHECK((benefit_kind='stored_value' AND binding_id IS NOT NULL AND snapshot->>'mode' IS NULL) OR(benefit_kind='punch_card' AND snapshot->>'mode'='punch_card'));
ALTER TABLE stored_value_plans ADD UNIQUE(store_id,id,benefit_kind);
ALTER TABLE stored_value_receipts ADD COLUMN punch_remaining_uses integer CHECK(punch_remaining_uses>=0);
ALTER TABLE stored_value_receipts ADD COLUMN benefit_kind text NOT NULL DEFAULT 'stored_value' CHECK(benefit_kind IN ('stored_value','punch_card'));
ALTER TABLE stored_value_receipts ADD COLUMN confirmation_mode text NOT NULL DEFAULT 'online' CHECK(confirmation_mode IN ('online','owner_exception'));
ALTER TABLE stored_value_receipts ADD COLUMN confirmation_evidence text NOT NULL DEFAULT '';
ALTER TABLE stored_value_receipts DROP CONSTRAINT stored_value_receipts_check;
ALTER TABLE stored_value_receipts ADD CHECK((benefit_kind='stored_value' AND principal_fen+bonus_fen>0 AND confirmation_mode='online') OR(benefit_kind='punch_card' AND bonus_fen=0 AND punch_remaining_uses IS NOT NULL));
ALTER TABLE stored_value_receipts ADD CHECK(confirmation_mode='online' OR length(confirmation_evidence) BETWEEN 8 AND 850);
ALTER TABLE stored_value_receipts ADD UNIQUE(store_id,id,benefit_kind);
ALTER TABLE stored_value_receipts ADD FOREIGN KEY(store_id,id,benefit_kind) REFERENCES stored_value_plans(store_id,id,benefit_kind);
CREATE TABLE punch_card_units (
 store_id uuid NOT NULL,card_id uuid NOT NULL,member_id uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal>0),principal_fen bigint NOT NULL CHECK(principal_fen>=0),
 PRIMARY KEY(store_id,card_id,ordinal),UNIQUE(store_id,card_id,ordinal,principal_fen),FOREIGN KEY(store_id,card_id,member_id) REFERENCES benefit_lots(store_id,id,member_id)
);
CREATE TABLE punch_card_reversals (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,receipt_id uuid NOT NULL,member_id uuid NOT NULL,card_id uuid NOT NULL,
 benefit_kind text NOT NULL DEFAULT 'punch_card' CHECK(benefit_kind='punch_card'),uses integer NOT NULL CHECK(uses>0),principal_fen bigint NOT NULL CHECK(principal_fen>=0),
 request_id uuid NOT NULL,request_hash text NOT NULL,reason text NOT NULL CHECK(length(reason) BETWEEN 4 AND 300),evidence text NOT NULL CHECK(length(evidence) BETWEEN 8 AND 500),
 reversed_by uuid NOT NULL REFERENCES users(id),reversed_at timestamptz NOT NULL,
 UNIQUE(store_id,id),UNIQUE(store_id,receipt_id),UNIQUE(store_id,request_id),UNIQUE(store_id,id,receipt_id,card_id,member_id),
 FOREIGN KEY(store_id,receipt_id,benefit_kind) REFERENCES stored_value_receipts(store_id,id,benefit_kind),
 FOREIGN KEY(store_id,card_id,member_id) REFERENCES benefit_lots(store_id,id,member_id)
);
CREATE TABLE punch_card_claims (
 id uuid PRIMARY KEY,store_id uuid NOT NULL,member_id uuid NOT NULL,card_id uuid NOT NULL,ordinal integer NOT NULL,principal_fen bigint NOT NULL,
 receipt_id uuid NOT NULL,reversal_id uuid,
 UNIQUE(store_id,receipt_id,ordinal),FOREIGN KEY(store_id,card_id,ordinal,principal_fen) REFERENCES punch_card_units(store_id,card_id,ordinal,principal_fen),
 FOREIGN KEY(store_id,receipt_id,member_id) REFERENCES stored_value_receipts(store_id,id,member_id),
 FOREIGN KEY(store_id,reversal_id,receipt_id,card_id,member_id) REFERENCES punch_card_reversals(store_id,id,receipt_id,card_id,member_id)
);
CREATE UNIQUE INDEX one_active_punch_unit ON punch_card_claims(store_id,card_id,ordinal) WHERE reversal_id IS NULL;
ALTER TABLE benefit_entries ADD COLUMN uses_delta integer NOT NULL DEFAULT 0;
ALTER TABLE benefit_entries ADD COLUMN reversal_id uuid;
ALTER TABLE benefit_entries ADD FOREIGN KEY(store_id,reversal_id) REFERENCES punch_card_reversals(store_id,id);
ALTER TABLE benefit_entries DROP CONSTRAINT benefit_entries_check;
ALTER TABLE benefit_entries ADD CHECK((kind='issuance' AND id=lot_id AND settlement_id IS NULL AND principal_fen>0 AND bonus_fen>=0 AND uses_delta>=0 AND reversal_id IS NULL)
 OR(kind='consumption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen<=0 AND principal_fen+bonus_fen<0 AND uses_delta=0 AND reversal_id IS NULL)
 OR(kind='pass_redemption' AND settlement_id IS NOT NULL AND principal_fen<=0 AND bonus_fen=0 AND uses_delta<0 AND reversal_id IS NULL)
 OR(kind='pass_restoration' AND settlement_id IS NOT NULL AND principal_fen>=0 AND bonus_fen=0 AND uses_delta>0 AND reversal_id IS NOT NULL));
CREATE UNIQUE INDEX one_punch_debit_or_restore ON benefit_entries(store_id,settlement_id,kind) WHERE kind IN ('pass_redemption','pass_restoration');
ALTER TABLE punch_card_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE punch_card_units FORCE ROW LEVEL SECURITY;
ALTER TABLE punch_card_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE punch_card_claims FORCE ROW LEVEL SECURITY;
ALTER TABLE punch_card_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE punch_card_reversals FORCE ROW LEVEL SECURITY;
CREATE POLICY punch_units_read ON punch_card_units FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY punch_units_create ON punch_card_units FOR INSERT WITH CHECK(salon_store_access(store_id) AND EXISTS(SELECT 1 FROM benefit_lots l WHERE l.store_id=punch_card_units.store_id AND l.id=punch_card_units.card_id AND l.member_id=punch_card_units.member_id AND l.kind='punch_card' AND punch_card_units.ordinal<=l.total_uses) AND NOT EXISTS(SELECT 1 FROM benefit_entries e WHERE e.store_id=punch_card_units.store_id AND e.lot_id=punch_card_units.card_id AND e.kind='issuance'));
CREATE POLICY punch_claim_read ON punch_card_claims FOR SELECT USING(salon_benefit_access(store_id,member_id));
CREATE POLICY punch_reversal_read ON punch_card_reversals FOR SELECT USING(salon_benefit_access(store_id,member_id));
GRANT SELECT,INSERT ON punch_card_units TO salon_runtime;
GRANT SELECT ON punch_card_claims,punch_card_reversals TO salon_runtime;
