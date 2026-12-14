import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { withVaultStructureLock } from '../documentWriteLock.js'
import { captureDurableDirectoryIdentity } from '../durableDirectoryIdentity.js'
import { instanceWriteBarrier } from './barrier.js'
import { assertNoPendingCutover } from './cutoverGate.js'
import { DB_NAME } from './database.js'
import { pairingDatabaseDigest } from './enrollLegacy.js'
import { requireMigration } from './errors.js'
import { acquireOnlineWorkspace, type MigrationWorkspace } from './onlineWorkspace.js'
import { writePreEnrollmentBackup } from './package.js'
import { enrollStoragePairing, inspectStoragePairing } from './pairing.js'
import { ciphertextProof, compareSavedBackup } from './savedBackupProof.js'
import { captureOwnerEnrollmentCheckpoint, captureQuiescedOwnerEnrollmentCheckpoint, type SnapshotSource } from './snapshot.js'

const TTL_MS = 15 * 60_000
type Scope = {
  source: Omit<SnapshotSource, 'offlineConfirmed'> & { db: Database.Database }
  owner: { user: number; session: number }
  sessionValid: () => boolean
  authorize: () => Promise<void>
  signal: AbortSignal
  workspace: MigrationWorkspace
}

type Capture = Awaited<ReturnType<typeof captureOwnerEnrollmentCheckpoint>>
function capturedDatabaseDigest(capture: Capture, signal: AbortSignal) {
  const db = new Database(path.join(capture.root, 'data', DB_NAME), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    return pairingDatabaseDigest(db, signal)
  } finally { db.close() }
}

function payloadDigest(capture: Capture) {
  // Serialized snapshot pages can differ while the typed SQLite rows match.
  return createHash('sha256')
    .update(JSON.stringify([capture.vaultKey, capture.historyVaultId, capture.hiddenDirectoryBindings,
      capture.entries.filter(entry => entry.name !== 'data/' + DB_NAME)]))
    .digest('hex')
}

async function rootProof(source: Scope['source']) {
  await Promise.all([source.vault, source.data].map(assertNoPendingCutover))
  const file = path.join(await realpath(source.data), DB_NAME)
  const database = await lstat(file, { bigint: true })
  requireMigration(database.isFile() && database.nlink === 1n && await realpath(source.db.name) === file,
    'incorrect-live-database')
  return JSON.stringify([
    await Promise.all([source.vault, source.data].map(captureDurableDirectoryIdentity)),
    [database.dev, database.ino, database.birthtimeNs].map(String),
  ])
}

function checkOwner(scope: Scope) {
  scope.signal.throwIfAborted()
  requireMigration(scope.sessionValid(), 'auth-session-required')
}

function checkConsent(input: { confirmed: boolean; externalWritersPaused: boolean }) {
  requireMigration(input.confirmed === true && input.externalWritersPaused === true, 'storage-enrollment-confirmation-required')
}


type Plan = {
  id: string; expiresAt: number; owner: Scope['owner']; db: Scope['source']['db']; roots: string
  vault: string; data: string; payload: string; database: string; bytes: number; sha256: string
}

/** Only the authenticated serving process (already holding both lifetime
 * writer leases) may call this. One short-lived plan; nothing is auto-applied. */
export class OwnerEnrollmentPreparation {
  private plan: Plan | undefined

  async prepare<T>(scope: Scope & { password: Buffer; confirmed: boolean; externalWritersPaused: boolean },
    deliver: (file: Awaited<ReturnType<typeof open>>, info: { id: string; bytes: number; expiresAt: number }) => Promise<T>) {
    checkConsent(scope)
    await scope.authorize()
    checkOwner(scope)
    const { source, signal } = scope
    requireMigration((await inspectStoragePairing(source.db, source.vault)).state === 'unpaired', 'storage-pairing-not-unpaired')
    const roots = await rootProof(source)
    const workspace = await acquireOnlineWorkspace(scope.workspace, source, 'repair')
    try {
      await workspace.clean()
      await mkdir(workspace.job, { mode: 0o700 })
      const capture = await captureOwnerEnrollmentCheckpoint(source, source.db, workspace.job, signal)
      const database = capturedDatabaseDigest(capture, signal)
      const filename = path.join(workspace.job, 'checkpoint.nuvyn-enrollment-backup')
      await writePreEnrollmentBackup(capture, filename, workspace.job, scope.password, signal)
      const id = randomUUID()
      const file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const proof = await ciphertextProof(file, signal, 'storage-enrollment-backup-changed')
        requireMigration(await rootProof(source) === roots, 'source-changed')
        checkOwner(scope)
        const expiresAt = Date.now() + TTL_MS
        const result = await deliver(file, { id, bytes: proof.bytes, expiresAt })
        checkOwner(scope)
        this.plan = { id, expiresAt, owner: { ...scope.owner }, db: source.db,
          vault: source.vault, data: source.data, roots, payload: payloadDigest(capture), database, ...proof }
        return result
      } finally { await file.close() }
    } finally {
      try { await workspace.clean() } finally { await workspace.release() }
    }
  }

  async apply(scope: Scope & { id: string; saved: ReadableStream<Uint8Array>; backupSaved: boolean;
    confirmed: boolean; externalWritersPaused: boolean }) {
    checkConsent(scope)
    requireMigration(scope.backupSaved === true, 'storage-enrollment-backup-required')
    checkOwner(scope)
    const plan = this.plan
    const { source, signal } = scope
    const check = () => {
      checkOwner(scope)
      requireMigration(plan && plan === this.plan && plan.id === scope.id && Date.now() < plan.expiresAt
        && plan.owner.user === scope.owner.user && plan.owner.session === scope.owner.session && plan.db === source.db
        && plan.vault === source.vault && plan.data === source.data, 'storage-enrollment-plan-stale')
      return plan
    }
    const expected = check()
    await scope.authorize()
    await compareSavedBackup(scope.saved, expected, signal, 'storage-enrollment-backup-mismatch')
    check()
    const workspace = await acquireOnlineWorkspace(scope.workspace, source, 'repair')
    try {
      await workspace.clean()
      await mkdir(workspace.job, { mode: 0o700 })
      return await instanceWriteBarrier.freeze(signal, () => withVaultStructureLock(async () => {
        check()
        requireMigration(await rootProof(source) === expected.roots, 'source-changed')
        requireMigration((await inspectStoragePairing(source.db, source.vault)).state === 'unpaired', 'storage-pairing-not-unpaired')
        const observed = await captureQuiescedOwnerEnrollmentCheckpoint(source, source.db, workspace.job, signal)
        requireMigration(payloadDigest(observed) === expected.payload
          && capturedDatabaseDigest(observed, signal) === expected.database, 'source-changed')
        const identity = await enrollStoragePairing(source.db, source.vault, source.data, 'owner-enrolled', undefined, {
          verifyFilesystem: async () => {
            requireMigration(await rootProof(source) === expected.roots, 'source-changed')
            await observed.verifySourceUnchanged()
            check()
          },
          assertDatabaseUnchanged: () => {
            check()
            requireMigration(pairingDatabaseDigest(source.db, signal) === expected.database, 'source-changed')
          },
        })
        this.plan = undefined
        return { identity, integrity: observed.integrity }
      }))
    } finally {
      try { await workspace.clean() } finally { await workspace.release() }
    }
  }
}
