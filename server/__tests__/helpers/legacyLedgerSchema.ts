import type { Database } from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { applyMigrations } from '../../db.js'

export const oldIconList = '["wallet","credit_card","cash","building_bank","briefcase"]'

export function insertLedgerSettings(db: Database) {
  db.exec("INSERT INTO ledger_settings (singleton_id,base_currency,timezone,created_at,updated_at) VALUES (1,'CNY','Asia/Shanghai',1,2)")
}

export function applyLegacyLedgerSchema(db: Database) {
  applyMigrations(db, 14)
  // This row predates the icon columns. SQLite reads absent physical fields
  // using the column default, unlike a row inserted after the ALTER.
  insertLedgerSettings(db)
  const original = readFileSync(new URL('../../migrations/0015_ledger_account_icon_preferences.sql', import.meta.url), 'utf8')
  const sql = original.replace(/(account_icon_available_json TEXT NOT NULL DEFAULT )'[^']+'/,
    (_, prefix: string) => prefix + "'" + oldIconList + "'")
  db.exec(sql)
  db.exec('UPDATE schema_version SET version = 15')
  applyMigrations(db, 67)
}
