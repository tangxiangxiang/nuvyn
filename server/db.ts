// Server-side SQLite — single connection to ./data/nuvyn.db, opened
// lazily on first call to getDb(). Migrations live in
// server/migrations/ and are applied in version order on the
// first getDb() call. The runner is also exported (applyMigrations)
// so tests can apply the same migrations to an in-memory DB without
// touching the on-disk file.
//
// Conventions:
//   - timestamps are INTEGER ms-since-epoch (Date.now())
//   - SQL uses snake_case; service modules map to camelCase for the client
//   - foreign_keys=ON so ON DELETE CASCADE actually fires
//   - journal_mode=WAL for better concurrent reads
import Database, { type Database as DatabaseT } from 'better-sqlite3'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { NUVYN_DATABASE_FILE_NAME } from './technicalNamespace.js'
import { readCanonicalEnv } from './env.js'
import { resolveManagedStorage } from './storageLayout.js'
import { enrollLegacySpeech } from './speech/legacyEnrollment.js'
import { initializeAiProfiles } from './ai/profiles.js'
import { AiKeyConfigurationError } from './ai/settings.js'
import { migrateLedgerIconDefault } from './migrations/0068_ledger_icon_default.js'
import { migrateLedgerCategoryCatalogV3 } from './migrations/0071_ledger_category_catalog_v3.js'
import { migrateLedgerIncomeCategories } from './migrations/0072_ledger_income_categories.js'
import { migrateLedgerAccountIconCatalog } from './migrations/0075_ledger_account_icon_catalog.js'
import { migrateLedgerCategorySupplement } from './migrations/0076_ledger_category_supplement.js'
import { protectLedgerSupplementCategories } from './migrations/0077_ledger_category_protection.js'
import { migrateLedgerBudgetCycleConfig } from './migrations/0090_ledger_budget_cycle_config.js'
import { restoreLedgerTransactionLocation } from './migrations/0087_restore_ledger_transaction_location.js'
import { LEDGER_TRANSACTION_LOCATION_REMOVAL_SCHEMA_VERSION } from './databaseSchema.js'

export { LATEST_SCHEMA_VERSION } from './databaseSchema.js'

// Browser integration harnesses may provide an explicitly isolated database
// path. Production otherwise uses the canonical process.cwd()/data/nuvyn.db
// location, while E2E servers can create real owners/sessions without
// touching a developer's database.
function configuredDbPath(): string {
  const managed = resolveManagedStorage(process.env)
  if (managed) return path.join(managed.data, NUVYN_DATABASE_FILE_NAME)
  const configured = readCanonicalEnv(process.env, 'NUVYN_E2E_DB_PATH')
  return configured
    ? path.resolve(configured)
    : path.resolve(process.cwd(), 'data', NUVYN_DATABASE_FILE_NAME)
}

const DB_PATH = configuredDbPath()
const DATA_DIR = path.dirname(DB_PATH)
// import.meta.dirname resolves to the directory of THIS source file
// at runtime, which is server/ — so server/migrations/ is found
// regardless of where vite/tsx was launched from.
const MIGRATIONS_DIR = path.resolve(import.meta.dirname, 'migrations')

export function getDatabasePath(): string { return DB_PATH }

/** The data root used by the current database connection configuration. */
export function getDataDir(): string {
  return DATA_DIR
}

/** Explicit production wait before SQLite reports an exhausted write lock. */
export const SQLITE_BUSY_TIMEOUT_MS = 5_000

function ensureDataDir() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true })
}

/**
 * Apply all un-applied migrations to the given DB. The runner is a
 * no-op on the second call (idempotent): it reads the current
 * version from `schema_version` and only runs files whose N > current.
 *
 * The schema_version table is created on the very first call (before
 * any migration runs), so subsequent migrations can record their
 * version. Tests may pass a maximum version to inspect an intermediate
 * schema.
 */
export function applyMigrations(db: DatabaseT, maxVersion = Number.POSITIVE_INFINITY) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`)
  const row = db.prepare('SELECT version FROM schema_version LIMIT 1').get() as
    | { version: number }
    | undefined
  const current = row?.version ?? 0

  const steps = readdirSync(MIGRATIONS_DIR)
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .map<{ file: string; version: number; apply: () => void }>(file => ({
      file, version: Number.parseInt(file, 10),
      apply: () => db.exec(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8')),
    }))
  steps.push(
    { file: '0068_ledger_icon_default.ts', version: 68, apply: () => migrateLedgerIconDefault(db) },
    { file: '0071_ledger_category_catalog_v3.ts', version: 71, apply: () => migrateLedgerCategoryCatalogV3(db) },
    { file: '0072_ledger_income_categories.ts', version: 72, apply: () => migrateLedgerIncomeCategories(db) },
    { file: '0075_ledger_account_icon_catalog.ts', version: 75, apply: () => migrateLedgerAccountIconCatalog(db) },
    { file: '0076_ledger_category_supplement.ts', version: 76, apply: () => migrateLedgerCategorySupplement(db) },
    { file: '0077_ledger_category_protection.ts', version: 77, apply: () => protectLedgerSupplementCategories(db) },
    { file: '0087_restore_ledger_transaction_location.ts', version: 87, apply: () => restoreLedgerTransactionLocation(db) },
    { file: '0090_ledger_budget_cycle_config.ts', version: 90, apply: () => migrateLedgerBudgetCycleConfig(db) },
  )
  steps.sort((a, b) => a.version - b.version)

  for (const { file, version, apply } of steps) {
    // The short-lived v86 removed location. Preserve the historical SQL for
    // already-migrated instances, but never apply that destructive step again.
    // v87 converges both v85 and actual v86 without rewriting any notes.
    if (version === LEDGER_TRANSACTION_LOCATION_REMOVAL_SCHEMA_VERSION) continue
    if (version <= current || version > maxVersion) continue
    db.transaction(() => {
      // v17 only populated empty bank/card numbers with random demo data.
      // Advance past this data-only step without touching any existing values.
      if (file !== '0017_seed_demo_card_numbers.sql') apply()
      // schema_version holds a single row of the current version. We
      // upsert: delete any existing row, then insert. A real UPSERT
      // works too but `DELETE + INSERT` is unambiguous and the table
      // is one row so the cost is trivial.
      db.prepare('DELETE FROM schema_version').run()
      db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(version)
    })()
    console.log(`[migrate] applied ${file} (→ v${version})`)
  }
}

let _db: DatabaseT | null = null
let _testDbOverride: DatabaseT | null = null

/**
 * Lazily open the canonical on-disk DB. The first call ensures data/ exists,
 * opens ./data/nuvyn.db, sets the two PRAGMAs, and runs the migration runner.
 * Subsequent calls return the same instance.
 */
export function getDb(): DatabaseT {
  if (_testDbOverride) return _testDbOverride
  if (_db) return _db
  ensureDataDir()
  const db = openApplicationDatabase(DB_PATH)
  try { enrollLegacySpeech(db); return _db = db }
  catch (error) { db.close(); throw error }
}

/** Initialize the standard schema and defaults at an explicitly selected path.
 * Callers of this uncached connection own its lifetime. */
export function openApplicationDatabase(filename: string): DatabaseT {
  const db = new Database(filename, { timeout: SQLITE_BUSY_TIMEOUT_MS })
  try {
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    applyMigrations(db)
    try { initializeAiProfiles(db) } catch (error) {
      // Keep credential recovery available without replacing the stored key.
      if (!(error instanceof AiKeyConfigurationError)) throw error
    }
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/**
 * Test-only database injection for mounted application fixtures. It changes
 * only which SQLite connection the existing handlers read/write; migrations,
 * auth/session semantics, and production path resolution remain untouched.
 */
export function __setDbForTesting(db: DatabaseT | null): void {
  _testDbOverride = db
}

/**
 * Test-only escape hatch: close the cached connection and forget it
 * so the next `getDb()` opens a fresh one. Use this in test
 * `beforeAll`/`beforeEach` after deleting the on-disk file so the
 * cached handle doesn't survive the rm. The on-disk file is NOT
 * deleted by this function — callers that want a clean slate should
 * `fs.rm(DATA_DIR, { recursive: true, force: true })` as well.
 */
export function __resetDbForTesting(): void {
  _testDbOverride = null
  closeDb()
}

export function closeDb(): void {
  if (_db) {
    _db.close()
    _db = null
  }
}
