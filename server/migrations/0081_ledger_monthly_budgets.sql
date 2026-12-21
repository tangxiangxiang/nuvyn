CREATE TABLE ledger_monthly_budgets (
  month TEXT NOT NULL CHECK (
    month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
    AND substr(month, 1, 4) <> '0000'
    AND substr(month, 6, 2) BETWEEN '01' AND '12'
  ),
  kind TEXT NOT NULL CHECK (kind IN ('default', 'month')),
  amount_minor INTEGER CHECK (
    amount_minor IS NULL OR (typeof(amount_minor) = 'integer' AND amount_minor BETWEEN 0 AND 9007199254740991)
  ),
  ledger_id INTEGER NOT NULL DEFAULT 1 CHECK (ledger_id = 1) REFERENCES ledger_settings(singleton_id),
  PRIMARY KEY (kind, month)
) WITHOUT ROWID;
