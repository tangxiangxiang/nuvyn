ALTER TABLE ledger_transactions ADD COLUMN excluded_from_budget INTEGER NOT NULL DEFAULT 0
  CHECK (excluded_from_budget = 0 OR (excluded_from_budget = 1 AND type = 'expense' AND group_id IS NULL));
