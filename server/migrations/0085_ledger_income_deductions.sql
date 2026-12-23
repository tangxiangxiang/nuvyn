-- Array order is display order. Only the net amount participates in accounting.
ALTER TABLE ledger_transactions ADD COLUMN income_deductions_json TEXT
  CHECK (income_deductions_json IS NULL OR (
    type = 'income' AND group_id IS NULL
    AND json_valid(income_deductions_json)
    AND json_type(income_deductions_json) = 'array'
    AND json_array_length(income_deductions_json) > 0
  ));
