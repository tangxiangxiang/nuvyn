import Database from 'better-sqlite3'
import type { Database as Connection } from 'better-sqlite3'
import { chmod, lstat, open } from 'node:fs/promises'
import path from 'node:path'
import { assertStoredMasterKeyCompatibility, resolveExistingMasterKey } from '../ai/settings.js'
import { SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_MAXMEM } from '../auth/password.js'
import { managedNoteImage } from '../../shared/managedNoteImage.js'
import { DIARY_ROOT, isManagedDiaryPath } from '../../shared/diaryProtocol.js'
import {
  databaseSchemaFingerprint, databaseSchemaObjects, migrationSchemaFingerprint, NOTE_BUNDLE_OWNERSHIP_SCHEMA_VERSION,
  LATEST_SCHEMA_VERSION, LEDGER_BUDGET_CONFIG_SCHEMA_VERSION, LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION, LEDGER_BUDGET_CYCLE_SCHEMA_VERSION, LEDGER_BUDGET_SCHEMA_VERSION, NOTE_RECENT_ACCESS_SCHEMA_VERSION, PROJECT_SCHEMA_VERSION, PROJECT_ATTACHMENT_SCHEMA_VERSION, SPEECH_PROFILE_SCHEMA_VERSION, supportsMigrationSchemaVersion,
} from '../databaseSchema.js'
import { hasInvalidIncomeDeductions } from '../ledger/domain.js'
import { readSafeRelativeFile } from '../paths.js'
import { createHash } from 'node:crypto'
import { generationOf, sameFileGeneration, MAX_VAULT_ATTACHMENT_BYTES, type VaultAttachmentIdentity } from '../attachments/vaultAttachmentIdentity.js'
import { hasInvalidProjectReferences } from '../projectIntegrity.js'
import { isBundleImageTrashIdentity, readBundleEntries } from '../noteBundleOwnership.js'
import { pendingHistoryMetadataOperations } from '../history/pendingMetadataOperations.js'
import { isDiaryAttachmentEnvelope, isDiaryAttachmentUuid } from '../diaryAttachments/envelope.js'
import { requireMigration } from './errors.js'
import { portableKey, safeName } from './inventory.js'
import type { Entry, Node } from './inventory.js'
import { missingResourceInventoryPath, type InventoryResourceFinding } from './resourceInventoryPath.js'

export { LATEST_SCHEMA_VERSION as SCHEMA_VERSION } from '../databaseSchema.js'
export const DB_NAME = 'nuvyn.db'

/** Snapshot is page-for-page logical SQLite, not a collection of table exports. */
export const storageTables = {
  authoritative: [
    'ai_finance_memory', 'ai_finance_memory_tombstones', 'ai_finance_skill_tombstones', 'ai_finance_skills',
    'ai_profiles', 'asset_references', 'assets', 'attachment_operation_audit', 'attachment_trash', 'auth_instance',
    'board_folders', 'board_materials', 'board_scenes', 'boards', 'diary_access_config', 'diary_day_attachments',
    'diary_days', 'diary_deleted_records', 'diary_events', 'diary_task_deleted_records', 'diary_task_list_cursor_key',
    'diary_task_list_revisions', 'diary_task_occurrences', 'diary_task_series', 'diary_task_series_deleted_records',
    'diary_tasks', 'document_tags', 'documents', 'hidden_note_directories', 'hidden_note_documents',
    'history_metadata_document_tombstones', 'history_metadata_operations', 'history_metadata_restore_journal', 'history_metadata_revisions',
    'ledger_accounts', 'ledger_ai_changes', 'ledger_budget_amounts', 'ledger_budget_cycle_config', 'ledger_budget_cycle_rules', 'ledger_categories', 'ledger_idempotency', 'ledger_monthly_budgets', 'ledger_settings',
    'ledger_transaction_deletion_batches', 'ledger_transaction_deletion_members', 'ledger_transaction_statistics_exclusions',
    'ledger_transactions', 'messages', 'metadata_migrations', 'note_bundle_entries', 'note_image_identity', 'note_recent_access', 'project_references', 'projects', 'schema_version', 'sessions',
    'settings', 'speech_profiles', 'tag_undo_association_deltas', 'tag_undo_records', 'tag_undo_state', 'tags', 'users', 'vault_attachment_identities',
  ],
  derivedPreserved: ['document_embeddings'],
  mustBeEmpty: ['asset_cleanup_journal', 'note_batch_journal', 'note_import_journal'],
  runtimeNeutralizedInCopy: ['auth_sessions', 'note_import_receipts'],
} as const

export function storageTablesAtVersion(version: number) {
  return Object.values(storageTables).flat().filter(table => (table !== 'speech_profiles' || version >= SPEECH_PROFILE_SCHEMA_VERSION)
    && (table !== 'ledger_monthly_budgets' || (version >= LEDGER_BUDGET_SCHEMA_VERSION && version < LEDGER_BUDGET_CYCLE_SCHEMA_VERSION))
    && (table !== 'ledger_budget_amounts' || version >= LEDGER_BUDGET_CYCLE_SCHEMA_VERSION)
    && (table !== 'ledger_budget_cycle_rules' || (version >= LEDGER_BUDGET_CYCLE_SCHEMA_VERSION && version < LEDGER_BUDGET_CONFIG_SCHEMA_VERSION))
    && (table !== 'ledger_budget_cycle_config' || version >= LEDGER_BUDGET_CONFIG_SCHEMA_VERSION)
    && (table !== 'note_recent_access' || version >= NOTE_RECENT_ACCESS_SCHEMA_VERSION)
    && (table !== 'note_bundle_entries' || version >= NOTE_BUNDLE_OWNERSHIP_SCHEMA_VERSION)
    && (table !== 'vault_attachment_identities' || version >= PROJECT_ATTACHMENT_SCHEMA_VERSION)
    && ((table !== 'projects' && table !== 'project_references') || version >= PROJECT_SCHEMA_VERSION))
}

type AutoRow = { name: string }
/** Null is reserved for offline inputs with no manifest; only a known
 * version with the same canonical DDL can pass. */
export function checkDatabase(db: Connection, expectedVersion: number | null = LATEST_SCHEMA_VERSION): number {
  const schema = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all() as AutoRow[]
  requireMigration(schema.some(row => row.name === 'schema_version'), 'unknown-database-schema')
  const versions = db.prepare('SELECT version FROM schema_version').pluck().all()
  const version = versions[0]
  requireMigration(versions.length === 1 && supportsMigrationSchemaVersion(version)
    && (expectedVersion === null || version === expectedVersion), 'unsupported-database-version')
  const expected = storageTablesAtVersion(version).sort()
  requireMigration(JSON.stringify(schema.map(row => row.name)) === JSON.stringify(expected), 'unknown-database-schema')
  requireMigration(databaseSchemaFingerprint(databaseSchemaObjects(db)) === migrationSchemaFingerprint(version), 'database-structure-mismatch')
  for (const table of storageTables.mustBeEmpty) {
    requireMigration(!db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get(), 'pending-cross-store-operation')
  }
  const { captures, restores } = pendingHistoryMetadataOperations(db)
  requireMigration(captures === 0 && restores === 0
    && !db.prepare("SELECT 1 FROM attachment_trash WHERE state NOT IN ('trashed','restored') LIMIT 1").get()
    && !db.prepare("SELECT 1 FROM diary_day_attachments WHERE status <> 'attached' LIMIT 1").get(),
  'pending-cross-store-operation')
  const integrity = db.pragma('integrity_check') as Array<{integrity_check: string}>
  requireMigration(integrity.length === 1 && integrity[0]?.integrity_check === 'ok', 'database-integrity-failed')
  requireMigration(!(db.pragma('foreign_key_check') as unknown[]).length, 'database-foreign-key-failed')
  requireMigration(version < LEDGER_INCOME_DEDUCTIONS_SCHEMA_VERSION || !hasInvalidIncomeDeductions(db), 'database-integrity-failed')
  requireMigration(version < PROJECT_SCHEMA_VERSION || !hasInvalidProjectReferences(db), 'database-foreign-key-failed')
  return version
}

export async function backupDatabase(input: string, output: string, signal: AbortSignal): Promise<void> {
  // input is a private offline copy of main + any committed WAL frames.
  const source = new Database(input, { fileMustExist: true })
  try {
    await backupConnection(source, output, signal)
  } finally {
    source.close()
  }
}

async function backupConnection(source: Connection, output: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  await source.backup(output, { progress: () => { signal.throwIfAborted(); return 256 } })
  signal.throwIfAborted()
}

export async function backupLiveDatabase(source: Connection, output: string, signal: AbortSignal): Promise<void> {
  requireMigration(source.open && !source.inTransaction, 'source-database-busy')
  await backupConnection(source, output, signal)
}

export async function finalizeSnapshotDatabase(output: string, preserveRows = false, attachmentSource?: SourceProof & { vault: string }): Promise<number> {
  await chmod(output, 0o600)
  const snapshot = new Database(output, { fileMustExist: true })
  try {
    snapshot.pragma('trusted_schema = OFF')
    snapshot.pragma('journal_mode = DELETE')
    const version = checkDatabase(snapshot, null)
    if (preserveRows) return version
    const unavailable: string[] = []
    if (version >= PROJECT_ATTACHMENT_SCHEMA_VERSION && attachmentSource) {
      const nodes = new Map(attachmentSource.vaultNodes.map(node => [node.name, node]))
      for (const row of snapshot.prepare('SELECT * FROM vault_attachment_identities WHERE available=1').all() as VaultAttachmentIdentity[]) {
        const node = nodes.get(row.path)
        if (row.vault_key !== attachmentSource.vaultKey || node?.kind !== 'file' || !sameFileGeneration(row, generationOf(node.stat))) {
          unavailable.push(row.id)
          continue
        }
        const bytes = await readSafeRelativeFile(attachmentSource.vault, row.path, undefined, { maxBytes: MAX_VAULT_ATTACHMENT_BYTES })
        if (!Buffer.isBuffer(bytes) || createHash('sha256').update(bytes).digest('hex') !== row.sha256) unavailable.push(row.id)
      }
    }
    snapshot.transaction(() => {
      snapshot.prepare('UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?)').run(Date.now())
      snapshot.prepare('DELETE FROM note_import_receipts').run()
      if (unavailable.length) {
        const retire = snapshot.prepare('UPDATE vault_attachment_identities SET available=0 WHERE id=?')
        for (const id of unavailable) retire.run(id)
      }
    })()
    return version
  } finally {
    snapshot.close()
  }
}

export type SourceProof = { vaultKey: string; vaultNodes: Node[] }
type Identity = { path: string; mime_type: string; dev: string; ino: string; mtime: string; byte_size: number; sha256: string; vault_key: string; resource_id: string }
type Trash = Identity & { id: string; state: 'trashed' | 'restored' }
type DiaryEnvelope = {
  vault_id: string; format_version: number; access_mode: 'protected' | 'standard';
  kdf_algorithm: string; kdf_version: number; salt: Buffer; wrap_algorithm: string; wrap_version: number;
  kdf_n: number; kdf_r: number; kdf_p: number; kdf_maxmem: number; wrap_nonce: Buffer; wrapped_dek: Buffer; wrap_tag: Buffer;
  server_wrap_algorithm: string; server_wrap_version: number;
}
function fileEntry(index: Map<string, Entry>, name: string, allowedMissing: ReadonlySet<string>, usedMissing: Set<string>): Extract<Entry, { kind: 'file' }> | null {
  safeName(name)
  const value = index.get(name)
  if (!value && allowedMissing.has(name)) {
    usedMissing.add(name)
    return null
  }
  requireMigration(value?.kind === 'file', 'declared-resource-missing')
  return value
}

export type HiddenDirectoryBinding = [device: string, inode: string, birthtimeNs: string, path: string | null]
export async function validateDatabase(
  data: string, entries: Entry[], vaultKey: string, physical?: SourceProof,
  expectedHidden?: HiddenDirectoryBinding[], declaredMissing: InventoryResourceFinding[] = [], schemaVersion = LATEST_SCHEMA_VERSION,
): Promise<HiddenDirectoryBinding[]> {
  return validateStorageDatabase(data, entries, vaultKey, { kind: 'package', physical, expectedHidden, declaredMissing, schemaVersion })
}

/** For independently compared checkpoints only. A package never opts into
 * legacy foreign registrations or retained live session/receipt records. */
export function validatePairingCheckpointDatabase(
  data: string, entries: Entry[], physical: SourceProof, declaredMissing: readonly InventoryResourceFinding[], schemaVersion: number,
  legacyDiaryRegistrations: readonly string[] = [],
) {
  return validateStorageDatabase(data, entries, physical.vaultKey, {
    kind: 'pairing-checkpoint', physical, declaredMissing, schemaVersion, legacyDiaryRegistrations,
  })
}

/** Archive readback validates logical resource bindings and checksums; copied
 * inodes aren't source inodes. Creation must use validatePairingCheckpointDatabase. */
export function validateArchivedPairingCheckpointDatabase(
  data: string, entries: Entry[], vaultKey: string, expectedHidden: HiddenDirectoryBinding[],
  declaredMissing: readonly InventoryResourceFinding[], schemaVersion: number, legacyDiaryRegistrations: readonly string[],
) {
  return validateStorageDatabase(data, entries, vaultKey, {
    kind: 'pairing-checkpoint', expectedHidden, declaredMissing, schemaVersion, legacyDiaryRegistrations,
  })
}

type DatabaseValidation = { schemaVersion: number } & (
  | { kind: 'package'; physical?: SourceProof; expectedHidden?: HiddenDirectoryBinding[]; declaredMissing: readonly InventoryResourceFinding[] }
  | ({ kind: 'pairing-checkpoint'; declaredMissing: readonly InventoryResourceFinding[]; legacyDiaryRegistrations: readonly string[] }
    & ({ physical: SourceProof; expectedHidden?: never } | { physical?: never; expectedHidden: HiddenDirectoryBinding[] })))

async function validateStorageDatabase(data: string, entries: Entry[], vaultKey: string, policy: DatabaseValidation): Promise<HiddenDirectoryBinding[]> {
  const { physical, expectedHidden, declaredMissing } = policy
  const index = new Map(entries.map(e => [e.name, e]))
  const sourceIndex = physical ? new Map(physical.vaultNodes.map(e => [e.name, e])) : undefined
  const physicalDirectories = new Map(physical?.vaultNodes.filter(n => n.kind === 'directory').map(n =>
    [`${n.stat.dev}:${n.stat.ino}:${n.stat.birthtimeNs}`, n.name]))
  const bindings: HiddenDirectoryBinding[] = []
  const allowedNames = declaredMissing.map(issue => missingResourceInventoryPath(issue))
  requireMigration(allowedNames.every((name): name is string => typeof name === 'string')
    && new Set(allowedNames).size === allowedNames.length, 'invalid-partial-integrity-manifest')
  const allowedMissing = new Set(allowedNames as string[])
  const usedMissing = new Set<string>()
  fileEntry(index, 'data/' + DB_NAME, allowedMissing, usedMissing)
  const db = new Database(path.join(data, DB_NAME), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    const version = checkDatabase(db, policy.schemaVersion)
    if (version >= PROJECT_ATTACHMENT_SCHEMA_VERSION && policy.kind === 'package') {
      for (const row of db.prepare('SELECT * FROM vault_attachment_identities WHERE available=1').iterate() as Iterable<VaultAttachmentIdentity>) {
        const entry = index.get('vault/' + row.path)
        const node = sourceIndex?.get(row.path)
        requireMigration(row.vault_key === vaultKey && entry?.kind === 'file' && entry.size === row.byte_size
          && entry.sha256 === row.sha256 && (!sourceIndex || node?.kind === 'file'
            && sameFileGeneration(row, generationOf(node.stat))), 'attachment-content-mismatch')
      }
    }
    const locations = new Map<string, string | null>()
    for (const row of expectedHidden ?? []) {
      requireMigration(Array.isArray(row) && row.length === 4 && row.slice(0, 3).every(value => typeof value === 'string' && /^\d+$/.test(value)), 'invalid-directory-binding')
      const key = row.slice(0, 3).join(':')
      requireMigration(!locations.has(key) && (row[3] === null || typeof row[3] === 'string'
        && index.get('vault/' + row[3])?.kind === 'directory'), 'invalid-directory-binding')
      locations.set(key, row[3])
    }
    for (const row of db.prepare('SELECT device,inode,birthtime_ns FROM hidden_note_directories ORDER BY device,inode,birthtime_ns').iterate() as Iterable<{device: string; inode: string; birthtime_ns: string}>) {
      const key = [row.device, row.inode, row.birthtime_ns].join(':')
      if (!physical) requireMigration(locations.has(key), 'missing-directory-binding')
      bindings.push([row.device, row.inode, row.birthtime_ns, (physical ? physicalDirectories.get(key) : locations.get(key)) ?? null])
    }
    if (!physical) requireMigration(locations.size === bindings.length, 'unexpected-directory-binding')
    const legacy = new Set(policy.kind === 'pairing-checkpoint' ? policy.legacyDiaryRegistrations : [])
    if (policy.kind === 'pairing-checkpoint') requireMigration(legacy.size === policy.legacyDiaryRegistrations.length,
      'invalid-legacy-diary-registration')
    const portableEntries = legacy.size ? new Map(entries.map(entry => [portableKey(entry.name), entry])) : undefined
    const diaryRoot = 'vault/' + DIARY_ROOT
    for (const { path: logicalPath } of db.prepare('SELECT path FROM documents').iterate() as Iterable<{path: string}>) {
      const filename = 'vault/' + logicalPath + '.md'
      if (legacy.delete(logicalPath)) {
        requireMigration(isManagedDiaryPath(logicalPath), 'invalid-legacy-diary-registration')
        safeName(filename)
        const body = portableEntries!.get(portableKey(filename))
        const root = portableEntries!.get(portableKey(diaryRoot))
        requireMigration((!root || root.name === diaryRoot && root.kind === 'directory')
          && (!body || body.name === filename && body.kind === 'file'), 'invalid-legacy-diary-registration')
        // Exact existing content is part of the checked inventory, and an
        // absent file is never synthesized. Preserve the registration itself.
        continue
      }
      fileEntry(index, filename, allowedMissing, usedMissing)
    }
    requireMigration(legacy.size === 0, 'invalid-legacy-diary-registration')
    for (const entry of readBundleEntries(db, policy.schemaVersion)) {
      const observed = index.get('vault/' + entry.name)
      requireMigration(observed?.kind === (entry.kind === 'directory' ? 'directory' : 'file'), 'declared-note-bundle-entry-missing')
      if (entry.kind !== 'directory') {
        requireMigration(observed.kind === 'file' && observed.size === entry.size && observed.sha256 === entry.sha256,
          'declared-note-bundle-entry-mismatch')
      }
    }

    if (policy.kind === 'package') {
      requireMigration(!db.prepare('SELECT 1 FROM auth_sessions WHERE revoked_at IS NULL LIMIT 1').get()
        && !db.prepare('SELECT 1 FROM note_import_receipts LIMIT 1').get(), 'migration-session-still-active')
    }
    const hasKey = index.has('data/.nuvyn-master-key')
    const keyPath = path.join(data, '.nuvyn-master-key')
    if (hasKey) requireMigration(fileEntry(index, 'data/.nuvyn-master-key', allowedMissing, usedMissing)?.size === 45, 'master-key-invalid')
    const key = hasKey ? resolveExistingMasterKey({}, keyPath) : undefined
    try {
      assertStoredMasterKeyCompatibility(db, key)
    } catch {
      requireMigration(false, 'master-key-unavailable-or-mismatched')
    } finally {
      key?.fill(0)
    }
    const diary = db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get() as DiaryEnvelope | undefined
    if (diary) {
      requireMigration(diary.format_version === 1 && /^[a-zA-Z0-9_-]{1,128}$/.test(diary.vault_id), 'diary-envelope-invalid')
      if (diary.access_mode === 'protected') {
        requireMigration(diary.kdf_algorithm === 'scrypt' && diary.kdf_version === 1 && diary.wrap_algorithm === 'aes-256-gcm'
          && diary.kdf_n === SCRYPT_N && diary.kdf_r === SCRYPT_R && diary.kdf_p === SCRYPT_P
          && diary.kdf_maxmem === SCRYPT_MAXMEM && diary.wrap_version === 1 && diary.salt?.length === 16 && diary.wrap_nonce?.length === 12
          && diary.wrap_tag?.length === 16 && diary.wrapped_dek?.length === 32, 'diary-envelope-invalid')
      } else {
        requireMigration(diary.server_wrap_algorithm === 'aes-256-gcm' && diary.server_wrap_version === 1, 'diary-envelope-invalid')
      }
    }
    const diaryFiles = new Set<string>()
    const diaryAttachments = db.prepare(`
      SELECT id, length(encrypted_metadata) AS metadata_size, substr(encrypted_metadata, 1, 1) AS metadata_prefix
      FROM diary_day_attachments WHERE status = 'attached'
    `).iterate() as Iterable<{ id: string; metadata_size: number; metadata_prefix: Buffer }>
    for (const row of diaryAttachments) {
      requireMigration(isDiaryAttachmentUuid(row.id), 'diary-attachment-id-invalid')
      requireMigration(diary && isDiaryAttachmentEnvelope(row.metadata_size, row.metadata_prefix?.[0]), 'diary-attachment-envelope-invalid')
      const f = fileEntry(index, 'data/diary-attachments/' + row.id, allowedMissing, usedMissing)
      if (f) {
        const handle = await open(path.join(data, f.name.slice('data/'.length)), 'r')
        try {
          const first = Buffer.alloc(1)
          const { bytesRead } = await handle.read(first, 0, 1, 0)
          requireMigration(isDiaryAttachmentEnvelope(f.size, bytesRead === 1 ? first[0] : undefined), 'diary-attachment-envelope-invalid')
        } finally { await handle.close() }
      }
      diaryFiles.add('data/diary-attachments/' + row.id)
    }
    const assetFiles = new Set<string>()
    for (const row of db.prepare('SELECT storage_key, byte_size, sha256 FROM assets').iterate() as Iterable<{storage_key: string; byte_size: number; sha256: string}>) {
      requireMigration(!row.storage_key.includes('/'), 'unsafe-path')
      const fileName = 'data/assets/' + row.storage_key
      const f = fileEntry(index, fileName, allowedMissing, usedMissing)
      if (f) requireMigration(f.size === row.byte_size && f.sha256 === row.sha256, 'asset-content-mismatch')
      assetFiles.add(fileName)
    }
    const quarantined = new Map<string, Trash>()
    const trashFiles = new Set<string>()
    function checkRegistration(row: Identity, allowBundle = false) {
      const managed = managedNoteImage(row.path)
      requireMigration(managed?.id === row.resource_id && managed.mimeType === row.mime_type
        || allowBundle && isBundleImageTrashIdentity(row), 'attachment-record-mismatch')
    }
    function checkIdentity(row: Identity, file: string, allowBundle = false) {
      checkRegistration(row, allowBundle)
      requireMigration(row.vault_key === vaultKey, 'attachment-vault-identity-mismatch')
      const f = fileEntry(index, 'vault/' + file, allowedMissing, usedMissing)
      if (!f) {
        requireMigration(allowedMissing.has('vault/' + file), 'declared-resource-missing')
        return
      }
      requireMigration(f.size === row.byte_size && f.sha256 === row.sha256, 'attachment-content-mismatch')
      if (sourceIndex) {
        const stat = sourceIndex.get(file)?.stat
        requireMigration(physical!.vaultKey === row.vault_key && stat && String(stat.dev) === row.dev
          && String(stat.ino) === row.ino && String(stat.mtimeNs) === row.mtime, 'source-attachment-generation-mismatch')
      }
    }
    for (const row of db.prepare("SELECT * FROM attachment_trash WHERE state = 'trashed'").iterate() as Iterable<Trash>) {
      requireMigration(/^[0-9a-f-]{36}$/i.test(row.id) && (/^attachments\/images\/[^/]+$/.test(row.path) || isBundleImageTrashIdentity(row)), 'unsafe-path')
      if (!managedNoteImage(row.path)) requireMigration(!index.has('vault/' + row.path), 'attachment-record-mismatch')
      const file = '.nuvyn/attachment-trash/' + row.id + path.posix.extname(row.path)
      checkIdentity(row, file, true)
      quarantined.set(row.path, row)
      trashFiles.add('vault/' + file)
    }
    for (const row of db.prepare('SELECT * FROM note_image_identity').iterate() as Iterable<Identity>) {
      requireMigration(/^attachments\/images\/[^/]+$/.test(row.path), 'unsafe-path')
      if (policy.kind === 'pairing-checkpoint' && row.vault_key !== vaultKey) {
        // Exact row comparison preserves the old registration but does not
        // prove what it owns. Never match it to current trash or live bytes.
        checkRegistration(row)
        requireMigration(/^[a-f0-9]{64}$/.test(row.vault_key) && /^[a-f0-9]{64}$/.test(row.sha256)
          && Number.isSafeInteger(row.byte_size) && row.byte_size > 0, 'attachment-record-mismatch')
        continue
      }
      const trash = quarantined.get(row.path)
      if (trash) {
        requireMigration(row.resource_id === trash.resource_id && row.vault_key === trash.vault_key && row.sha256 === trash.sha256
          && row.byte_size === trash.byte_size && row.dev === trash.dev && row.ino === trash.ino && row.mtime === trash.mtime,
        'attachment-record-mismatch')
      } else {
        checkIdentity(row, row.path)
      }
    }
    for (const entry of entries) {
      if (entry.kind === 'directory') continue
      if (entry.name.startsWith('data/assets/')) requireMigration(assetFiles.has(entry.name), 'unclassified-asset-file')
      if (entry.name.startsWith('data/diary-attachments/')) requireMigration(diaryFiles.has(entry.name), 'unclassified-diary-file')
      if (entry.name.startsWith('vault/.nuvyn/attachment-trash/')) requireMigration(trashFiles.has(entry.name), 'unclassified-trash-file')
    }
    requireMigration(usedMissing.size === allowedMissing.size
      && [...allowedMissing].every(name => usedMissing.has(name)), 'invalid-partial-integrity-manifest')
  } finally {
    db.close()
  }
  const dbStat = await lstat(path.join(data, DB_NAME))
  requireMigration(dbStat.isFile() && dbStat.nlink === 1, 'unsupported-file-type')
  return bindings
}
