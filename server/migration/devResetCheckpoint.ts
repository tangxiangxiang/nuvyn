import { createHash } from 'node:crypto'
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { backupLiveDatabase, checkDatabase, DB_NAME, finalizeSnapshotDatabase } from './database.js'
import { pairingDatabaseDigest } from './enrollLegacy.js'
import { requireMigration } from './errors.js'
import { assertSameScan, copyNodes, copyOrHash, requireCapacity } from './inventory.js'
import { inspectStoragePairing } from './pairing.js'
import { captureSourceMasterKey } from './sourceMasterKey.js'
import { measureSnapshot, scanAuthoritativeSourceData, scanSourceVault, validateHistory, type LiveSnapshotSource } from './snapshot.js'
import { syncRestoreCandidate, syncRestoreDirectory } from './cutoverJournal.js'
import { syncWindowsResetFiles, verifyWindowsResetDirectory } from './devResetWindows.js'

const masterKeyName = '.nuvyn-master-key'
const area = (root: string) => ({ vault: path.join(root, 'vault'), data: path.join(root, 'data') })
const sealEntries = (entries: unknown) => createHash('sha256').update(JSON.stringify(entries)).digest('hex')

/** Complete private rollback evidence, not a portable package. Caller owns the
 * offline pair exclusively; preserve typed rows (including sessions) and
 * diagnosed resource discrepancies rather than normalizing the source. */
export async function captureDevResetCheckpoint(source: LiveSnapshotSource, db: Database.Database, root: string, signal: AbortSignal, windowsDevelopment = false) {
  const pairing = await inspectStoragePairing(db, source.vault)
  requireMigration(pairing.state === 'paired' && pairing.identity, 'storage-pairing-required')
  checkDatabase(db)
  const database = pairingDatabaseDigest(db, signal)
  const vaultNodes = await scanSourceVault(source.vault, signal)
  const dataNodes = await scanAuthoritativeSourceData(source.data, signal)
  const sourceFiles = (await lstat(db.name, { bigint: true })).size
    + await lstat(db.name + '-wal', { bigint: true }).then(s => s.size, error => {
      if (error.code === 'ENOENT') return 0n
      throw error
    })
  await requireCapacity(path.dirname(root), Number(sourceFiles + [...vaultNodes, ...dataNodes]
    .reduce((size, node) => size + (node.kind === 'file' ? node.stat.size : 0n), 0n)) + 32 * 1024 * 1024)
  const copy = area(root)
  await mkdir(root, { mode: 0o700 })
  await Promise.all(Object.values(copy).map(dir => mkdir(dir, { mode: 0o700 })))
  await copyNodes(source.vault, vaultNodes, copy.vault, signal)
  await copyNodes(source.data, dataNodes, copy.data, signal)
  const basename = path.join(copy.data, DB_NAME)
  await backupLiveDatabase(db, basename, signal)
  await finalizeSnapshotDatabase(basename, true)
  const sourceKey = captureSourceMasterKey(source, source.data)
  try {
    if (sourceKey.key) await writeFile(path.join(copy.data, masterKeyName), sourceKey.key.toString('base64') + '\n', { flag: 'wx', mode: 0o600 })
    const entries = await measureSnapshot(root, signal)
    const report = new Database(basename, { fileMustExist: true, readonly: true })
    try {
      report.pragma('trusted_schema = OFF')
      checkDatabase(report)
      requireMigration(report.pragma('journal_mode', { simple: true }) === 'delete'
        && pairingDatabaseDigest(report, signal) === database && pairingDatabaseDigest(db, signal) === database,
      'dev-reset-checkpoint-database-mismatch')
      const copiedPair = await inspectStoragePairing(report, copy.vault)
      requireMigration(copiedPair.state === 'paired' && copiedPair.identity?.id === pairing.identity.id
        && copiedPair.identity.origin === pairing.identity.origin, 'dev-reset-checkpoint-pairing-mismatch')
    } finally { report.close() }
    const copiedKey = captureSourceMasterKey({}, copy.data)
    try {
      requireMigration(copiedKey.fingerprint === sourceKey.fingerprint, 'dev-reset-checkpoint-key-mismatch')
      sourceKey.assertUnchanged()
      copiedKey.assertUnchanged()
    } finally { copiedKey.key?.fill(0) }
    const history = await validateHistory(root, entries, signal)
    requireMigration(history, 'dev-reset-history-unverified')
    const index = new Map(entries.map(entry => [entry.name, entry]))
    for (const [label, nodes] of [['vault', vaultNodes], ['data', dataNodes]] as const) {
      for (const node of nodes) {
        const item = node.kind === 'file' ? await copyOrHash(source[label], node, signal)
          : { name: node.name, kind: node.kind }
        const copied = index.get(label + '/' + node.name)
        requireMigration(copied && JSON.stringify({ ...item, name: label + '/' + node.name }) === JSON.stringify(copied),
          'dev-reset-checkpoint-file-mismatch')
      }
    }
    assertSameScan(vaultNodes, await scanSourceVault(source.vault, signal))
    assertSameScan(dataNodes, await scanAuthoritativeSourceData(source.data, signal))
    if (windowsDevelopment && process.platform === 'win32') await syncWindowsResetFiles(root, signal)
    else {
      await syncRestoreCandidate(root, signal)
      await syncRestoreDirectory(path.dirname(root))
    }
    requireMigration(sealEntries(await measureSnapshot(root, signal)) === sealEntries(entries), 'dev-reset-checkpoint-file-mismatch')
    return { seal: sealEntries(entries), database, pairing: pairing.identity.id, history }
  } finally { sourceKey.key?.fill(0) }
}

/** Do not start a recovered instance with a replaced or incomplete rollback
 * copy whose independently measured bytes no longer match the sealed record. */
export async function verifyDevResetCheckpointSeal(root: string, expected: string, signal: AbortSignal, windowsDevelopment = false) {
  const stat = await lstat(root)
  if (windowsDevelopment && process.platform === 'win32') await verifyWindowsResetDirectory(root, false, true)
  else requireMigration(stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0
    && await realpath(root) === root,
    'dev-reset-checkpoint-unavailable')
  requireMigration(sealEntries(await measureSnapshot(root, signal)) === expected, 'dev-reset-checkpoint-file-mismatch')
}
