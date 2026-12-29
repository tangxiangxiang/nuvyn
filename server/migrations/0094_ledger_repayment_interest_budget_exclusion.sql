ALTER TABLE ledger_transactions ADD COLUMN interest_excluded_from_budget INTEGER NOT NULL DEFAULT 0
  CHECK (interest_excluded_from_budget = 0 OR (interest_excluded_from_budget = 1 AND type = 'transfer' AND transfer_kind = 'repayment' AND group_id IS NOT NULL));
