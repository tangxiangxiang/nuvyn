import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { databaseSchemaFingerprint, databaseSchemaObjects } from '../databaseSchema.js'
import { captureDurableDirectoryIdentity, isDurableDirectoryIdentity } from '../durableDirectoryIdentity.js'
import { captureSourceMasterKey } from './sourceMasterKey.js'
import { DB_NAME } from './database.js'
import { pairingDatabaseDigest } from './enrollLegacy.js'
import { requireMigration } from './errors.js'
import { assertSameScan, copyOrHash, separateRoots } from './inventory.js'
import { inspectStoragePairing } from './pairing.js'
import { scanAuthoritativeSourceData, scanSourceVault, type LiveSnapshotSource } from './snapshot.js'

/** Caller must hold the write barrier or offline writer leases. Logical
 * SQLite rows, not raw WAL/page bytes, survive a clean stop and restart. */
export async function captureResetSourceProof(source: LiveSnapshotSource, db: Database.Database, signal: AbortSignal,
  backupKeyFingerprint?: string) {
  const { vault, data } = source
  separateRoots(vault, data)
  const filename = path.join(data, DB_NAME)
  const roots = async () => {
    const file = await lstat(filename, { bigint: true })
    const sqlite = { dev: String(file.dev), ino: String(file.ino), birthtimeNs: String(file.birthtimeNs) }
    requireMigration(file.isFile() && file.nlink === 1n && isDurableDirectoryIdentity(sqlite)
      && await realpath(vault) === vault && await realpath(data) === data
      && await realpath(db.name) === filename, 'reset-source-identity-invalid')
    return [await captureDurableDirectoryIdentity(vault), await captureDurableDirectoryIdentity(data), sqlite]
  }
  const ids = JSON.stringify(await roots())
  const paired = await inspectStoragePairing(db, vault)
  requireMigration(paired.state === 'paired' && paired.identity, 'storage-pairing-required')
  const rows = () => db.transaction(() => [
    databaseSchemaFingerprint(databaseSchemaObjects(db)), pairingDatabaseDigest(db, signal, true, { ignoreSessionTouch: true }),
  ].join(':'))()
  const database = rows()
  const scan = async () => Promise.all([scanSourceVault(vault, signal), scanAuthoritativeSourceData(data, signal)])
  const nodes = await scan()
  const digest = createHash('sha256')
  digest.update(JSON.stringify([ids, paired.identity, database]))
  for (const [i, root] of [vault, data].entries()) {
    digest.update(JSON.stringify(i))
    for (const node of nodes[i]!) {
      signal.throwIfAborted()
      const item = node.kind === 'file' ? await copyOrHash(root, node, signal) : { name: node.name, kind: node.kind }
      // Bytes alone cannot bind an Owner's approval to a particular file.
      // A same-content replacement after approval is still a different
      // physical Vault entry; shutdown must not authorize deleting it.
      const identity = i === 0 ? [node.stat.dev, node.stat.ino, node.stat.birthtimeNs].map(String) : undefined
      digest.update(JSON.stringify([item, identity]))
    }
  }
  const keySource = captureSourceMasterKey(source, data)
  const { key } = keySource
  try {
    requireMigration(backupKeyFingerprint === undefined || backupKeyFingerprint === keySource.fingerprint, 'reset-source-changed')
    digest.update(key ? 'key-present' : 'key-absent')
    if (key) digest.update(key)
  } finally { key?.fill(0) }
  const after = await scan()
  nodes.forEach((items, index) => assertSameScan(items, after[index]!))
  requireMigration(ids === JSON.stringify(await roots()) && database === rows(), 'reset-source-changed')
  keySource.assertUnchanged()
  return digest.digest('hex')
}
