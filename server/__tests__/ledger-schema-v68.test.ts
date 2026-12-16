import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { applyMigrations } from '../db.js'
import { databaseSchemaFingerprint, databaseSchemaObjects } from '../databaseSchema.js'
import { checkDatabase } from '../migration/database.js'
import { migrateLedgerIconDefault } from '../migrations/0068_ledger_icon_default.js'
import { applyLegacyLedgerSchema, insertLedgerSettings, oldIconList } from './helpers/legacyLedgerSchema.js'

const fingerprint = (db: Database.Database) => databaseSchemaFingerprint(databaseSchemaObjects(db))

describe('schema 68 reconciliation', () => {
  it('upgrades an unpaired v66 store directly without enrolling it or dropping records', () => {
    const db = new Database(':memory:')
    try {
      applyMigrations(db, 66)
      insertLedgerSettings(db)
      const rows = db.prepare('SELECT * FROM ledger_settings').all()
      applyMigrations(db, 68)
      expect(checkDatabase(db, 68)).toBe(68)
      expect(db.prepare('SELECT * FROM ledger_settings').all()).toEqual(rows)
      expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'storage.pairing%'").all()).toEqual([])
    } finally { db.close() }
  })

  it.each([false, true])('upgrades the exact historical layout, preserving settings and revisions (custom=%s)', custom => {
    const db = new Database(':memory:')
    try {
      db.pragma('foreign_keys = ON')
      applyLegacyLedgerSchema(db)
      expect(fingerprint(db)).toBe('7b882ee8a52bc5379fe28555b6b37154776cc0e229eef15a7f227d4de630b4e5')
      expect(db.prepare('SELECT account_icon_available_json FROM ledger_settings').pluck().get()).toBe(oldIconList)
      if (custom) db.exec(`UPDATE ledger_settings SET account_icon_available_json = '["cash"]', account_icon_custom_json = '{"custom":"fixture"}', account_icon_names_json = '{"cash":"Fixture"}'`)
      expect(() => checkDatabase(db, 67)).toThrow('database-structure-mismatch')
      const rows = db.prepare('SELECT * FROM ledger_settings').all()
      const sequence = db.prepare('SELECT * FROM sqlite_sequence').all()
      applyMigrations(db, 68)
      expect(checkDatabase(db, 68)).toBe(68)
      expect(db.prepare('SELECT * FROM ledger_settings').all()).toEqual(rows)
      expect(db.prepare('SELECT * FROM sqlite_sequence').all()).toEqual(sequence)
      expect(db.prepare('SELECT * FROM ledger_ai_changes').all()).toEqual([])
      db.exec('DELETE FROM ledger_settings')
      insertLedgerSettings(db)
      const icons = JSON.parse(db.prepare('SELECT account_icon_available_json FROM ledger_settings').pluck().get() as string)
      expect(icons).toHaveLength(14)
      expect(icons).toContain('custom_builtin_unionpay')
      expect(db.prepare('SELECT entity FROM ledger_ai_changes ORDER BY revision').pluck().all()).toEqual(['settings', 'settings'])
    } finally { db.close() }
  })

  it('advances the canonical v67 database without rebuilding its table', () => {
    const db = new Database(':memory:')
    try {
      applyMigrations(db, 67)
      expect(checkDatabase(db, 67)).toBe(67)
      expect(() => checkDatabase(db, 68)).toThrow('unsupported-database-version')
      const cookie = db.pragma('schema_version', { simple: true })
      applyMigrations(db, 68)
      applyMigrations(db, 68)
      expect(checkDatabase(db, 68)).toBe(68)
      expect(db.pragma('schema_version', { simple: true })).toBe(cookie)
    } finally { db.close() }
  })

  it('leaves unknown structure unchanged and rolls back a known repair on failure', () => {
    const db = new Database(':memory:')
    try {
      applyLegacyLedgerSchema(db)
      const before = db.serialize()
      expect(() => db.transaction(() => {
        migrateLedgerIconDefault(db)
        throw new Error('synthetic rollback')
      })()).toThrow('synthetic rollback')
      // Compare SQLite images byte-for-byte without Vitest traversing each byte.
      expect(db.serialize().equals(before), 'rollback changed database bytes').toBe(true)
      db.exec('CREATE VIEW unexpected_view AS SELECT singleton_id FROM ledger_settings')
      const unknown = db.serialize()
      expect(() => applyMigrations(db)).toThrow('database-structure-mismatch')
      expect(db.serialize().equals(unknown), 'rejected migration changed database bytes').toBe(true)
    } finally { db.close() }
  })
})
