CREATE TABLE ledger_budget_amounts (
  cycle_start TEXT NOT NULL CHECK (
    cycle_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND substr(cycle_start, 1, 4) <> '0000'
    AND date(cycle_start, '+0 days') IS cycle_start
  ),
  kind TEXT NOT NULL CHECK (kind IN ('default', 'cycle')),
  amount_minor INTEGER CHECK (
    amount_minor IS NULL OR (typeof(amount_minor) = 'integer' AND amount_minor BETWEEN 0 AND 9007199254740991)
  ),
  ledger_id INTEGER NOT NULL DEFAULT 1 CHECK (ledger_id = 1) REFERENCES ledger_settings(singleton_id),
  PRIMARY KEY (kind, cycle_start)
) WITHOUT ROWID;

INSERT INTO ledger_budget_amounts (cycle_start, kind, amount_minor, ledger_id)
SELECT month || '-01', CASE kind WHEN 'month' THEN 'cycle' ELSE 'default' END, amount_minor, ledger_id
FROM ledger_monthly_budgets;

DROP TABLE ledger_monthly_budgets;

CREATE TABLE ledger_budget_cycle_rules (
  effective_on TEXT PRIMARY KEY CHECK (
    effective_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND substr(effective_on, 1, 4) <> '0000'
    AND date(effective_on, '+0 days') IS effective_on
  ),
  start_day INTEGER NOT NULL CHECK (typeof(start_day) = 'integer' AND start_day BETWEEN 1 AND 31),
  ledger_id INTEGER NOT NULL DEFAULT 1 CHECK (ledger_id = 1) REFERENCES ledger_settings(singleton_id)
) WITHOUT ROWID;
