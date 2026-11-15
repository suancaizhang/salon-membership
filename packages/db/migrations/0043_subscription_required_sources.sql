-- SQL CHECK treats NULL as unknown. Required sources must explicitly reject it.
ALTER TABLE subscription_periods ADD CONSTRAINT subscription_paid_ordinal_required CHECK(kind<>'paid' OR ordinal IS NOT NULL);
ALTER TABLE subscription_periods ADD CONSTRAINT subscription_free_approval_required CHECK(kind NOT IN ('gift','extension') OR approval_reference IS NOT NULL);
