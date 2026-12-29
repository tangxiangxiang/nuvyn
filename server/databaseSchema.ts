import { createHash } from 'node:crypto'
import type { Database } from 'better-sqlite3'

export const SPEECH_PROFILE_SCHEMA_VERSION = 73
export const NOTE_BUNDLE_OWNERSHIP_SCHEMA_VERSION = 78
export const PROJECT_SCHEMA_VERSION = 79
export const NOTE_RECENT_ACCESS_SCHEMA_VERSION = 80
export const LEDGER_BUDGET_SCHEMA_VERSION = 81
export const LEDGER_BUDGET_CYCLE_SCHEMA_VERSION = 82
export const LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION = 85
export const LEDGER_TRANSACTION_LOCATION_REMOVAL_SCHEMA_VERSION = 86
export const LEDGER_TRANSACTION_LOCATION_RESTORE_SCHEMA_VERSION = 87
export const PROJECT_LEDGER_REFERENCE_SCHEMA_VERSION = 88
export const PROJECT_ATTACHMENT_SCHEMA_VERSION = 89
export const LEDGER_BUDGET_CONFIG_SCHEMA_VERSION = 90
export const PROJECT_STATUS_SCHEMA_VERSION = 91
export const PROJECT_PIN_LIMIT_SCHEMA_VERSION = 92
export const LATEST_SCHEMA_VERSION = 94
// The v68 migration imports this historical fingerprint; never redefine it for a later schema.
export const CANONICAL_SCHEMA_FINGERPRINT = '6835ca5fe3c722b2887a4953d92bc875fbf395cf23b8413800fb167bf5c1ee09'

// V71 and v72 change Ledger data only; v70–v72 share the exact same DDL.
const ATTACHMENT_PURGE_SCHEMA_FINGERPRINT = '2ac8c6da843eb52d0944a6a98ceea1d687b117dea61e5d7090ee3ade2ae070dd'

// V75–v77 only change Ledger data; the SQLite structure is unchanged.
const SPEECH_PROVIDER_SCHEMA_FINGERPRINT = '351f9ef1b0463ca7832904811d4ffb475a4794f0a9226f49f0504a18534927e4'

const supportedMigrationFingerprints = new Map([
  [67, CANONICAL_SCHEMA_FINGERPRINT],
  [68, CANONICAL_SCHEMA_FINGERPRINT],
  [69, '57b11c7706de9b871f507782789d970a3b95646dde1cf8a20fb7f3886654f398'],
  [70, ATTACHMENT_PURGE_SCHEMA_FINGERPRINT],
  [71, ATTACHMENT_PURGE_SCHEMA_FINGERPRINT],
  [72, ATTACHMENT_PURGE_SCHEMA_FINGERPRINT],
  [73, '90bfb44ac52968afbb8719a3ab06fb76c15539ff22514e80b091ff0d46766336'],
  [74, SPEECH_PROVIDER_SCHEMA_FINGERPRINT],
  [75, SPEECH_PROVIDER_SCHEMA_FINGERPRINT],
  [76, SPEECH_PROVIDER_SCHEMA_FINGERPRINT],
  [77, SPEECH_PROVIDER_SCHEMA_FINGERPRINT],
  [78, '57145bf0ee128e77cd16c285126a083f7ec912a2de9ed9665b95be4f3120fe1c'],
  [79, '067611a14bd28a85b926641eea03ed6d603ff5e1c58eeb95b9d6f74d3dd0a474'],
  [80, 'a89c210c7ffd09f552b962cc02e2ab728d3a04c9e1ed4e90338c98a343eb7e61'],
  [81, 'ef71097732d70c9d9b728f47529a9aaa10b076ace6b06697ff43524f7ea7c8ca'],
  [82, '0bea620351d851461606945c2bcb2efe60497908324928eceeb8f9aa13053ffd'],
  [83, '9a547daee8eea00af872abebbeecde842243af46223f6b081cc488d97b6d66ad'],
  // V84 removes the temporary v83 Board column, restoring the v82 DDL.
  [84, '0bea620351d851461606945c2bcb2efe60497908324928eceeb8f9aa13053ffd'],
  [85, '3eb27f0f0a2972cda1c723a231a49c6a513b00c2db83672baab1846c5e7fd057'],
  [86, '3476c525f0244e94773a0957ce98c3bf96bd13dc74efdc824f286dd374d8d5dd'],
  [87, '48bcc390323a63c879ddb3be0d9b9d1b1d8e72fa68861a78b717c9c7614a7e4e'],
  [88, 'ad1030a46a6a500c0459915737f488ab82153922aa1ecb9d321c655c457726e2'],
  [89, '94ba992a911d7c0c783c717bb1a6cebb9a6ffd6eb43ade469ea213e46bb6c651'],
  [90, '61cea7c99947f0d27e86f12928ea62988c0921003d949efb1fd788a58d5a8792'],
  [91, 'edc9ea5181a1557e89f0e41fdd09ee3508c908797ec8f452629ff721ef3d2b5b'],
  // V92 only normalizes existing excess active pins; DDL is unchanged.
  [92, 'edc9ea5181a1557e89f0e41fdd09ee3508c908797ec8f452629ff721ef3d2b5b'],
  [93, 'c8f5550cf32ecd129d3d3402ec157369e54261b7bf2505fd4b7d232fd70f87fb'],
  [94, 'afcd4aa8507ece5454c870fcc2a09f2736fd7c48f954f7f88baf1dfc9d5bfc01'],
])

export function supportsMigrationSchemaVersion(version: unknown): version is number {
  return typeof version === 'number' && supportedMigrationFingerprints.has(version)
}

export function migrationSchemaFingerprint(version: number): string | undefined {
  return supportedMigrationFingerprints.get(version)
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
