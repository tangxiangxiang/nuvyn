-- Preserve every nonempty historical location, including recycled transactions.
-- Keep existing notes verbatim and do not append a duplicate complete line.
-- Recycle-bin membership records the deleted version. Advance the
-- corresponding snapshot by the same delta as its transaction: any
-- preexisting version mismatch remains a mismatch, not a repaired batch.
UPDATE ledger_transaction_deletion_members
SET deleted_version = deleted_version + 1
WHERE EXISTS (
  SELECT 1 FROM ledger_transactions AS tx
  WHERE tx.id = ledger_transaction_deletion_members.transaction_id
    AND tx.location <> ''
    AND instr(char(10) || tx.note || char(10), char(10) || '交易地点：' || tx.location || char(10)) = 0
);

UPDATE ledger_transactions
SET note = note || CASE WHEN note = '' OR substr(note, -1) = char(10) THEN '' ELSE char(10) END || '交易地点：' || location,
    version = version + 1
WHERE location <> ''
  AND instr(char(10) || note || char(10), char(10) || '交易地点：' || location || char(10)) = 0;

-- Remove the obsolete column from the AI change trigger before dropping it.
DROP TRIGGER ledger_ai_transaction_update;
ALTER TABLE ledger_transactions DROP COLUMN location;

CREATE TRIGGER IF NOT EXISTS ledger_ai_transaction_update AFTER UPDATE ON ledger_transactions
WHEN OLD.type IS NOT NEW.type
  OR OLD.amount_minor IS NOT NEW.amount_minor
  OR OLD.account_id IS NOT NEW.account_id
  OR OLD.from_account_id IS NOT NEW.from_account_id
  OR OLD.to_account_id IS NOT NEW.to_account_id
  OR OLD.category_id IS NOT NEW.category_id
  OR OLD.occurred_at IS NOT NEW.occurred_at
  OR OLD.payee IS NOT NEW.payee
  OR OLD.note IS NOT NEW.note
  OR OLD.adjustment_calculated_balance_minor IS NOT NEW.adjustment_calculated_balance_minor
  OR OLD.adjustment_target_balance_minor IS NOT NEW.adjustment_target_balance_minor
  OR OLD.transfer_kind IS NOT NEW.transfer_kind
  OR OLD.group_id IS NOT NEW.group_id
  OR OLD.transfer_fee_mode IS NOT NEW.transfer_fee_mode
  OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
  INSERT INTO ledger_ai_changes (entity, entity_id)
  VALUES ('transaction', NEW.id);
END;
