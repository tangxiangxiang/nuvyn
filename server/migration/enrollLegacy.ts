import { createHash } from 'node:crypto'
import { serialize } from 'node:v8'
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { assertNoPendingCutover } from './cutoverGate.js'
import { checkDatabase, DB_NAME, storageTablesAtVersion } from './database.js'
import { requireMigration } from './errors.js'
import { supportsMigrationSchemaVersion } from '../databaseSchema.js'
import { assertSameScan, canonicalDir, copyOrHash, requireCapacity, scan, separateRoots, type Entry } from './inventory.js'
import { withVerifiedCandidate } from './package.js'
import { enrollStoragePairing, inspectStoragePairing } from './pairing.js'
import { captureLegacyCheckpointEvidence, captureLegacyEnrollmentEvidence, classifyPackagePath, type SnapshotSource } from './snapshot.js'

const quote = (id: string) => '"' + id.replaceAll('"', '""') + '"'

/** Both SQLite snapshots have already passed the exact schema and integrity
 * checks. Compare typed rows, not pages. Only ignore the timestamp written
 * by the exporter itself when revoking copied auth sessions. */
function databaseEvidence(root: string, signal: AbortSignal, checkpoint = false): string {
  const db = new Database(path.join(root, 'data', DB_NAME), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    if (checkpoint) {
      requireMigration(db.pragma('journal_mode', { simple: true }) === 'delete', 'storage-pairing-checkpoint-database-not-standalone')
      checkDatabase(db, null)
    }
    return pairingDatabaseDigest(db, signal, checkpoint)
  } finally { db.close() }
}

/** Canonical typed rows. The Owner flow compares all rows, including auth.
 * Legacy v1 evidence alone uses its established exporter exception. */
export function pairingDatabaseDigest(db: Database.Database, signal: AbortSignal, preserveSessions = true,
  options: { ignoreSessionTouch?: boolean } = {}) {
  const digest = createHash('sha256')
  const versions = db.prepare('SELECT version FROM schema_version').pluck().all()
  const version = versions[0]
  requireMigration(versions.length === 1 && supportsMigrationSchemaVersion(version), 'unsupported-database-version')
  const tables = [...storageTablesAtVersion(version), 'sqlite_sequence']
  for (const table of tables) {
    const name = quote(table)
    const columns = db.prepare('SELECT * FROM ' + name).columns().map(column => column.name)
      .filter(column => table !== 'auth_sessions' || (preserveSessions || column !== 'revoked_at')
        && (!options.ignoreSessionTouch || column !== 'last_seen_at')).map(quote).join(',')
    digest.update(serialize([table, columns]))
    for (const row of db.prepare(`SELECT ${columns} FROM ${name} ORDER BY ${columns}`).safeIntegers().raw().iterate()) {
      signal.throwIfAborted()
      const bytes = serialize(row)
      const length = Buffer.alloc(4)
      length.writeUInt32BE(bytes.length)
      digest.update(length).update(bytes)
    }
  }
  return digest.digest('hex')
}

type Enrollment = { source: SnapshotSource; workspace: string; signal: AbortSignal }
const excludeDatabase = (entry: Entry) => entry.name !== 'data/' + DB_NAME
// Acquiring the writer lease creates this container even in an old empty
// Vault. Its contents (history identity, trash, etc.) still must match.
const checkpointPayload = (entry: Entry) => excludeDatabase(entry) && entry.name !== 'vault/.nuvyn'

/** The recorded digest commits to both stores, including the raw SQLite bytes,
 * without needing a v1 migration envelope. Never generate a trusted digest
 * from the questionable instance as a substitute for historical evidence. */
export async function fingerprintPairingCheckpoint(directory: string, signal: AbortSignal, databaseCopy?: string) {
  const root = await canonicalDir(directory)
  const nodes = await scan(root, classifyPackagePath, signal)
  const sqlite = nodes.find(node => node.name === 'data/' + DB_NAME && node.kind === 'file')
  requireMigration(sqlite && nodes.some(node => node.name === 'vault' && node.kind === 'directory'), 'storage-pairing-checkpoint-layout')
  if (databaseCopy) await requireCapacity(databaseCopy, Number(sqlite.stat.size) + 32 * 1024 ** 2)
  const entries: Entry[] = []
  for (const node of nodes) {
    signal.throwIfAborted()
    entries.push(node.kind === 'directory' ? { name: node.name, kind: node.kind } : await copyOrHash(root, node, signal,
      databaseCopy && node === sqlite ? path.join(databaseCopy, 'data', DB_NAME) : undefined))
  }
  assertSameScan(nodes, await scan(root, classifyPackagePath, signal))
  const digest = createHash('sha256').update('nuvyn-storage-checkpoint-v1\0').update(JSON.stringify(entries)).digest('hex')
  return { digest, entries }
}

async function enrollmentRoots(options: Enrollment) {
  requireMigration(options.source.offlineConfirmed, 'offline-confirmation-required')
  await Promise.all([options.source.vault, options.source.data].map(assertNoPendingCutover))
  const [vault, data, staging] = await Promise.all([
    canonicalDir(options.source.vault), canonicalDir(options.source.data), canonicalDir(options.workspace),
  ])
  separateRoots(vault, data)
  separateRoots(vault, staging)
  separateRoots(data, staging)
  return { vault, data, staging }
}

async function enrollAfterComparison<T>(options: Enrollment, roots: Awaited<ReturnType<typeof enrollmentRoots>>,
  compare: (work: string, db: Database.Database) => Promise<{ evidence: T; recheck?: () => Promise<void> }>) {
  const { vault, data, staging } = roots
  const ownership = await acquireInstanceWriterOwnership(vault, data, { refuseExisting: true })
  try {
    const work = await mkdtemp(path.join(staging, 'nuvyn-enroll-'))
    try {
      await chmod(work, 0o700)
      const db = new Database(path.join(data, DB_NAME), { readonly: true, fileMustExist: true })
      try {
        db.pragma('trusted_schema = OFF')
        await Promise.all([vault, data].map(assertNoPendingCutover))
        requireMigration((await inspectStoragePairing(db, vault)).state === 'unpaired', 'storage-pairing-not-unpaired')
        const observedVersion = db.pragma('data_version', { simple: true })
        const { evidence, recheck } = await compare(work, db)
        options.signal.throwIfAborted()
        const writer = new Database(path.join(data, DB_NAME), { fileMustExist: true })
        try {
          writer.pragma('trusted_schema = OFF')
          const identity = await enrollStoragePairing(writer, vault, data, 'verified-backup', undefined, {
            verifyFilesystem: async () => {
              await recheck?.()
              options.signal.throwIfAborted()
            },
            assertDatabaseUnchanged: () => {
              requireMigration(db.pragma('data_version', { simple: true }) === observedVersion, 'source-changed')
            },
          })
          return { identity, evidence }
        } finally { writer.close() }
      } finally { db.close() }
    } finally { await rm(work, { recursive: true, force: true }) }
  } finally { requireMigration(await ownership.release(), 'source-ownership-release-failed') }
}

export async function enrollFromKnownCheckpoint(options: Enrollment & { checkpoint: string; trustedDigest: string }) {
  const { signal } = options
  requireMigration(/^[a-f0-9]{64}$/.test(options.trustedDigest), 'storage-pairing-checkpoint-digest-required')
  const roots = await enrollmentRoots(options)
  const checkpoint = await canonicalDir(options.checkpoint)
  for (const root of Object.values(roots)) separateRoots(root, checkpoint)
  return enrollAfterComparison(options, roots, async (work, db) => {
    await mkdir(path.join(work, 'data'), { mode: 0o700 })
    const backup = await fingerprintPairingCheckpoint(checkpoint, signal, work)
    requireMigration(backup.digest === options.trustedDigest, 'storage-pairing-checkpoint-digest-mismatch')
    const current = await captureLegacyCheckpointEvidence({ ...options.source, vault: roots.vault, data: roots.data }, db, work, signal)
    requireMigration(JSON.stringify(backup.entries.filter(checkpointPayload)) === JSON.stringify(current.entries.filter(checkpointPayload))
      && databaseEvidence(work, signal, true) === databaseEvidence(current.root, signal, true), 'storage-pairing-backup-differs')
    return { evidence: current.integrity, recheck: current.verifySourceUnchanged }
  })
}

/** Conservative opt-in enrollment for a stopped legacy instance. The Owner
 * must independently know the backup is a matched, same-point pair. We then
 * compare all snapshot files and directories, not just Note path counts.
 * Even benign differences require other evidence, not a fuzzy fallback. */
export async function enrollFromKnownBackup(options: Enrollment & { input: string; password: Buffer }) {
  const { input, password, signal } = options
  const roots = await enrollmentRoots(options)
  const { vault, data, staging } = roots
  return withVerifiedCandidate(input, staging, password, signal, async (backupRoot, backup) => {
    requireMigration(backup.version === 1, 'storage-pairing-evidence-required')
    return enrollAfterComparison(options, roots, async (work, db) => {
      const { root: currentRoot, manifest: current } = await captureLegacyEnrollmentEvidence({ ...options.source, vault, data }, db, work, signal)
      requireMigration(!current.completeness && !current.pairing && backup.historyVaultId === current.historyVaultId
        && JSON.stringify(backup.entries.filter(excludeDatabase)) === JSON.stringify(current.entries.filter(excludeDatabase))
        && databaseEvidence(backupRoot, signal) === databaseEvidence(currentRoot, signal), 'storage-pairing-backup-differs')
      return { evidence: undefined }
    }).then(result => result.identity)
  })
}
