import type { Database } from 'better-sqlite3'
import { CANONICAL_SCHEMA_FINGERPRINT, databaseSchemaFingerprint, databaseSchemaObjects } from '../databaseSchema.js'

// Exact historical v67 variant. This is accepted only by the upgrade,
// never by the package validator or the Owner enrollment checks.
const LEGACY_FINGERPRINT = '7b882ee8a52bc5379fe28555b6b37154776cc0e229eef15a7f227d4de630b4e5'
const OLD_DEFAULT = `account_icon_available_json TEXT NOT NULL DEFAULT '["wallet","credit_card","cash","building_bank","briefcase"]'`
const NEW_DEFAULT = `account_icon_available_json TEXT NOT NULL DEFAULT '["wallet","credit_card","cash","building_bank","briefcase","custom_builtin_boc","custom_builtin_icbc","custom_builtin_cmb","custom_builtin_abc","custom_builtin_psbc","custom_builtin_ccb","custom_builtin_wechat_pay","custom_builtin_alipay","custom_builtin_unionpay"]'`

export function migrateLedgerIconDefault(db: Database): void {
  if (!db.inTransaction) throw new Error('ledger-icon-default-migration-requires-transaction')
  const versions = db.prepare('SELECT version FROM schema_version').pluck().all()
  if (versions.length !== 1 || versions[0] !== 67) throw new Error('unsupported-database-version')
  const objects = databaseSchemaObjects(db)
  const fingerprint = databaseSchemaFingerprint(objects)
  if (fingerprint === CANONICAL_SCHEMA_FINGERPRINT) return
  if (fingerprint !== LEGACY_FINGERPRINT) throw new Error('database-structure-mismatch')
  const table = objects.find(row => row.type === 'table' && row.name === 'ledger_settings')
  if (!table?.sql?.includes(OLD_DEFAULT)) throw new Error('database-structure-mismatch')
  const ddl = table.sql.replace(OLD_DEFAULT, NEW_DEFAULT)
  if (databaseSchemaFingerprint(objects.map(row => row === table ? { ...row, sql: ddl } : row)) !== CANONICAL_SCHEMA_FINGERPRINT) {
    throw new Error('database-structure-mismatch')
  }
  if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('database-integrity-failed')
  if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('database-foreign-key-failed')

  // The exact schema above has no incoming foreign keys or secondary indexes
  // for this singleton table. Copy before dropping it so values supplied by
  // the old SQLite default are materialized. Reinstall triggers only after
  // copying back, so the repair never increments Ledger's AI revision.
  db.exec('CREATE TEMP TABLE ledger_settings_v68_copy AS SELECT * FROM main.ledger_settings')
  db.exec('DROP TABLE main.ledger_settings')
  db.exec(ddl)
  db.exec('INSERT INTO main.ledger_settings SELECT * FROM temp.ledger_settings_v68_copy')
  db.exec('DROP TABLE temp.ledger_settings_v68_copy')
  for (const trigger of objects.filter(row => row.type === 'trigger' && row.tbl_name === 'ledger_settings')) {
    if (!trigger.sql) throw new Error('database-structure-mismatch')
    db.exec(trigger.sql)
  }
  if (databaseSchemaFingerprint(databaseSchemaObjects(db)) !== CANONICAL_SCHEMA_FINGERPRINT) {
    throw new Error('database-structure-mismatch')
  }
  if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('database-foreign-key-failed')
}
