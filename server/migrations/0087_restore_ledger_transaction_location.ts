import type { Database } from 'better-sqlite3'
import {
  databaseSchemaFingerprint, databaseSchemaObjects, migrationSchemaFingerprint,
  LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION, LEDGER_TRANSACTION_LOCATION_REMOVAL_SCHEMA_VERSION,
} from '../databaseSchema.js'

/** Converge the two known predecessors to one schema, without running v86 on
 * instances which still have structured locations. v86 already appended the
 * legacy locations to notes; there is no reliable provenance to split those
 * lines back out, so preserve every note verbatim. */
export function restoreLedgerTransactionLocation(db: Database): void {
  const version = db.prepare('SELECT version FROM schema_version').pluck().get()
  if ((version !== LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION && version !== LEDGER_TRANSACTION_LOCATION_REMOVAL_SCHEMA_VERSION)
    || databaseSchemaFingerprint(databaseSchemaObjects(db)) !== migrationSchemaFingerprint(version)) {
    throw new Error('Unrecognized Ledger location migration predecessor')
  }

  // Both predecessors finish with precisely the same column order and DDL.
  // The temporary table is connection-local, within the migration transaction.
  db.exec('DROP TRIGGER ledger_ai_transaction_update')
  if (version === LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION) {
    db.exec(`
      CREATE TEMP TABLE ledger_location_restore (id TEXT PRIMARY KEY, location TEXT NOT NULL);
      INSERT INTO ledger_location_restore SELECT id, location FROM ledger_transactions WHERE location <> '';
      ALTER TABLE ledger_transactions DROP COLUMN location;
    `)
  }
  db.exec(`ALTER TABLE ledger_transactions ADD COLUMN location TEXT NOT NULL DEFAULT '' CHECK (typeof(location) = 'text')`)
  if (version === LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION) {
    db.exec(`
      UPDATE ledger_transactions SET location = (
        SELECT location FROM ledger_location_restore WHERE id = ledger_transactions.id
      ) WHERE id IN (SELECT id FROM ledger_location_restore);
      DROP TABLE ledger_location_restore;
    `)
  }
  db.exec(`CREATE TRIGGER ledger_ai_transaction_update AFTER UPDATE ON ledger_transactions
WHEN OLD.type IS NOT NEW.type
  OR OLD.amount_minor IS NOT NEW.amount_minor
  OR OLD.account_id IS NOT NEW.account_id
  OR OLD.from_account_id IS NOT NEW.from_account_id
  OR OLD.to_account_id IS NOT NEW.to_account_id
  OR OLD.category_id IS NOT NEW.category_id
  OR OLD.occurred_at IS NOT NEW.occurred_at
  OR OLD.payee IS NOT NEW.payee
  OR OLD.location IS NOT NEW.location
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
END;`)
}
