import { createHash } from 'node:crypto'
import type { Database } from 'better-sqlite3'

export const LATEST_SCHEMA_VERSION = 68
export const PREVIOUS_MIGRATION_SCHEMA_VERSION = 67
export const CANONICAL_SCHEMA_FINGERPRINT = '6835ca5fe3c722b2887a4953d92bc875fbf395cf23b8413800fb167bf5c1ee09'

export function supportsMigrationSchemaVersion(version: unknown): version is number {
  return version === PREVIOUS_MIGRATION_SCHEMA_VERSION || version === LATEST_SCHEMA_VERSION
}

export function databaseSchemaObjects(db: Database) {
  const rows = db.prepare("SELECT type,name,tbl_name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name").all() as Array<{
    type: string; name: string; tbl_name: string; sql: string | null
  }>
  // SQLite retains CRLF from migration scripts checked out on Windows.
  return rows.map(row => ({ ...row, sql: row.sql?.replace(/\r\n/g, '\n') ?? null }))
}

export function databaseSchemaFingerprint(objects: ReturnType<typeof databaseSchemaObjects>) {
  return createHash('sha256').update(JSON.stringify(objects)).digest('hex')
}
