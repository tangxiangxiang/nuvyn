import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import Database, { type Database as DatabaseT } from 'better-sqlite3'
import { captureDurableFile, removeCreatedDurableFile, writeCreateOnlyDurableFile } from '../durableCreateOnlyFile.js'
import { captureDurableDirectoryIdentity, isDurableDirectoryIdentity, matchesDurableDirectoryIdentity, type DurableDirectoryIdentity } from '../durableDirectoryIdentity.js'
import { syncVerifiedDirectory } from '../durableDirectorySync.js'
import { separateRoots } from './inventory.js'
import { MigrationError, requireMigration } from './errors.js'

const KEY = 'storage.pairing'
const PENDING = 'storage.pairing.pending'
const MARKER = 'storage-identity.json'
export const PAIRING_VAULT_PATH = '.nuvyn/' + MARKER
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export type PairingIdentity = { id: string; origin: 'new-instance' | 'verified-backup' | 'owner-enrolled' }
export type PairingState = 'paired' | 'unpaired' | 'incomplete' | 'unverified' | 'mismatched'
type EnrollmentCheckpoint = (step: 'journal-committed' | 'vault-published') => void | Promise<void>
type Pending = { identity: PairingIdentity; expected: 'unpaired'; vault: DurableDirectoryIdentity; data: DurableDirectoryIdentity; database: DurableDirectoryIdentity | null }

async function databaseGeneration(db: DatabaseT, data: string) {
  if (db.memory) return null
  const filename = await realpath(db.name)
  requireMigration(path.dirname(filename) === data, 'storage-pairing-unverified')
  const st = await lstat(db.name, { bigint: true })
  const result = { dev: st.dev.toString(), ino: st.ino.toString(), birthtimeNs: st.birthtimeNs.toString() }
  requireMigration(st.isFile() && st.nlink === 1n && isDurableDirectoryIdentity(result), 'storage-pairing-unverified')
  return result
}

function optionalMissing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' }

export function isPairingIdentity(value: unknown): value is PairingIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Partial<PairingIdentity>
  return Object.keys(row).length === 2 && typeof row.id === 'string' && UUID.test(row.id)
    && (row.origin === 'new-instance' || row.origin === 'verified-backup' || row.origin === 'owner-enrolled')
}

function same(a: PairingIdentity, b: PairingIdentity) { return a.id === b.id && a.origin === b.origin }
function setting(db: DatabaseT, key: string): string | undefined {
  return (db.prepare("SELECT CASE WHEN length(value) <= 2048 THEN value ELSE '' END AS value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value
}
function durableTransaction(db: DatabaseT, write: () => void) {
  const previous = db.pragma('synchronous', { simple: true })
  requireMigration(typeof previous === 'number' && Number.isInteger(previous) && previous >= 0 && previous <= 3,
    'storage-pairing-unverified')
  if (previous < 2) db.pragma('synchronous = FULL')
  try { db.transaction(write).immediate() }
  finally { if (previous < 2) db.pragma('synchronous = ' + previous) }
}
function decode(raw: string): PairingIdentity {
  try {
    const value: unknown = JSON.parse(raw)
    if (isPairingIdentity(value)) return value
  } catch { /* invalid persisted marker */ }
  throw new MigrationError('storage-pairing-unverified')
}

/** Read only the persisted database lineage; callers needing filesystem
 * pairing verification must still use inspectStoragePairing. */
export function readDatabasePairingIdentity(db: DatabaseT): PairingIdentity | undefined {
  requireMigration(setting(db, PENDING) === undefined, 'storage-pairing-unverified')
  const raw = setting(db, KEY)
  return raw === undefined ? undefined : decode(raw)
}

async function readMarker(vault: string): Promise<PairingIdentity | undefined> {
  const marker = path.join(vault, PAIRING_VAULT_PATH)
  const parent = path.dirname(marker)
  let before
  try {
    const parentBefore = await lstat(parent, { bigint: true })
    requireMigration(parentBefore.isDirectory() && !parentBefore.isSymbolicLink(), 'storage-pairing-unverified')
    before = await lstat(marker, { bigint: true })
    requireMigration(before.isFile() && before.size <= 256n && before.nlink === 1n, 'storage-pairing-unverified')
    const handle = await open(marker, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const initial = await handle.stat({ bigint: true })
      requireMigration(initial.ino === before.ino && initial.dev === before.dev, 'storage-pairing-unverified')
      const buffer = Buffer.alloc(257)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const [after, parentAfter] = await Promise.all([lstat(marker, { bigint: true }), lstat(parent, { bigint: true })])
      requireMigration(after.isFile() && before.dev === after.dev && before.ino === after.ino
        && before.ctimeNs === after.ctimeNs && bytesRead === Number(before.size)
        && parentBefore.dev === parentAfter.dev && parentBefore.ino === parentAfter.ino, 'storage-pairing-unverified')
      return decode(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)))
    } finally { await handle.close() }
  } catch (error) {
    if (optionalMissing(error) && !before) return undefined
    throw error
  }
}

export async function inspectStoragePairing(db: DatabaseT | undefined, vault: string): Promise<{ state: PairingState; identity?: PairingIdentity }> {
  try {
    if (db && setting(db, PENDING) !== undefined) return { state: 'incomplete' }
    const raw = db ? setting(db, KEY) : undefined
    const sql = raw === undefined ? undefined : decode(raw)
    const file = await readMarker(vault)
    if (!sql && !file) return { state: 'unpaired' }
    if (!sql || !file) return { state: 'incomplete' }
    return same(sql, file) ? { state: 'paired', identity: sql } : { state: 'mismatched' }
  } catch { return { state: 'unverified' } }
}

export function permitsPairingExport(state: PairingState, kind: 'complete' | 'partial') {
  return state === 'paired' || kind === 'partial' && state === 'unpaired'
}

export function requireUsablePairing(result: Awaited<ReturnType<typeof inspectStoragePairing>>) {
  requireMigration(permitsPairingExport(result.state, 'partial'), 'storage-pairing-' + result.state)
  return result.identity
}

export function assertPackagePairing(actual?: PairingIdentity, expected?: PairingIdentity) {
  requireMigration(actual && expected ? same(actual, expected) : !actual && !expected, 'storage-pairing-package-mismatch')
}

export async function verifyStoragePairing(db: DatabaseT, vault: string, expected?: PairingIdentity) {
  assertPackagePairing(requireUsablePairing(await inspectStoragePairing(db, vault)), expected)
}

/** Only called before startup seeding/DB initialization, while both writer leases are held. */
export async function isFreshStorage(vault: string, data: string): Promise<boolean> {
  const emptyOwnershipOnly = async (root: string) => {
    const names = await readdir(root)
    if (names.some(name => name !== '.nuvyn')) return false
    return (await readdir(path.join(root, '.nuvyn'))).every(name => name === 'vault-writer.json')
  }
  const canonicalVault = await realpath(vault), canonicalData = await realpath(data)
  if (canonicalVault === canonicalData) return false
  return await emptyOwnershipOnly(canonicalVault) && await emptyOwnershipOnly(canonicalData)
}

/** Resume only a durable enrollment issued by this database for these roots.
 * Physical identity is a crash fence, never the final pairing identity. */
export async function recoverStoragePairing(db: DatabaseT, vault: string, data: string, checkpoint?: EnrollmentCheckpoint) {
  const raw = setting(db, PENDING)
  if (raw === undefined) return
  vault = await realpath(vault)
  data = await realpath(data)
  separateRoots(vault, data)
  let pending: Pending
  try { pending = JSON.parse(raw) } catch { throw new MigrationError('storage-pairing-unverified') }
  requireMigration(pending?.expected === 'unpaired' && isPairingIdentity(pending.identity) && isDurableDirectoryIdentity(pending.vault)
    && isDurableDirectoryIdentity(pending.data) && setting(db, KEY) === undefined
    && matchesDurableDirectoryIdentity(await lstat(vault, { bigint: true }), pending.vault)
    && matchesDurableDirectoryIdentity(await lstat(data, { bigint: true }), pending.data)
    && JSON.stringify(pending.database) === JSON.stringify(await databaseGeneration(db, data)), 'storage-pairing-unverified')

  const marker = path.join(vault, PAIRING_VAULT_PATH)
  const temporary = marker + '.' + pending.identity.id + '.pending'
  const bytes = JSON.stringify(pending.identity) + '\n'
  // Hardlink publishes only a fully written marker and cannot replace an
  // incumbent. A crash between link and unlink legitimately leaves nlink=2.
  const stageStat = await lstat(temporary, { bigint: true }).catch(error => {
    if (optionalMissing(error)) return undefined
    throw error
  })
  requireMigration(!stageStat || stageStat.isFile() && stageStat.size <= BigInt(Buffer.byteLength(bytes)), 'storage-pairing-unverified')
  const staged = stageStat ? await captureDurableFile(temporary) : undefined
  if (staged) {
    const handle = await open(temporary, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat({ bigint: true })
      requireMigration(stat.isFile() && stat.size <= BigInt(Buffer.byteLength(bytes))
        && stat.dev.toString() === staged.fileIdentity.dev && stat.ino.toString() === staged.fileIdentity.ino,
      'storage-pairing-unverified')
      const small = Buffer.alloc(Buffer.byteLength(bytes) + 1)
      const read = await handle.read(small, 0, small.length, 0)
      const current = small.subarray(0, read.bytesRead)
      requireMigration(Buffer.from(bytes).subarray(0, current.length).equals(current), 'storage-pairing-unverified')
    } finally { await handle.close() }
    const incumbent = await lstat(marker, { bigint: true }).catch(error => {
      if (optionalMissing(error)) return undefined
      throw error
    })
    if (incumbent) requireMigration(incumbent.dev.toString() === staged.fileIdentity.dev
      && incumbent.ino.toString() === staged.fileIdentity.ino, 'storage-pairing-mismatched')
    await removeCreatedDurableFile(staged)
  }
  const existing = await readMarker(vault)
  if (existing) requireMigration(same(existing, pending.identity), 'storage-pairing-mismatched')
  else {
    const next = await writeCreateOnlyDurableFile(temporary, bytes, { mode: 0o600 })
    await link(temporary, marker)
    await checkpoint?.('vault-published')
    await removeCreatedDurableFile(next)
  }
  const parent = path.dirname(marker)
  const parentIdentity = await captureDurableDirectoryIdentity(parent)
  await syncVerifiedDirectory(parent, parentIdentity, { identityMismatchError: () => new MigrationError('storage-pairing-unverified') })
  const verified = await readMarker(vault)
  requireMigration(verified && same(verified, pending.identity), 'storage-pairing-unverified')
  durableTransaction(db, () => {
    requireMigration(setting(db, PENDING) === raw, 'storage-pairing-unverified')
    db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)').run(KEY, JSON.stringify(pending.identity))
    db.prepare('DELETE FROM settings WHERE key = ?').run(PENDING)
  })
}

/** The caller must hold both writer leases and prove new roots, match
 * historical evidence, or complete the separate Owner enrollment workflow.
 * No UUID is created as a side effect of inspection. */
export async function enrollStoragePairing(db: DatabaseT, vault: string, data: string, origin: PairingIdentity['origin'], checkpoint?: EnrollmentCheckpoint,
  evidence?: { verifyFilesystem: () => Promise<void>; assertDatabaseUnchanged: () => void }) {
  requireMigration(origin !== 'owner-enrolled' || evidence, 'storage-enrollment-evidence-required')
  vault = await realpath(vault)
  data = await realpath(data)
  separateRoots(vault, data)
  requireMigration((await inspectStoragePairing(db, vault)).state === 'unpaired', 'storage-pairing-not-unpaired')
  const pending: Pending = { identity: { id: randomUUID(), origin }, expected: 'unpaired',
    vault: await captureDurableDirectoryIdentity(vault), data: await captureDurableDirectoryIdentity(data),
    database: await databaseGeneration(db, data) }
  await evidence?.verifyFilesystem()
  durableTransaction(db, () => {
    evidence?.assertDatabaseUnchanged()
    db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)').run(PENDING, JSON.stringify(pending))
  })
  await checkpoint?.('journal-committed')
  await recoverStoragePairing(db, vault, data, checkpoint)
  return pending.identity
}


/** Called under both instance writer leases, before opening the application
 * connection. Only recovery of a durable pending intent can write before
 * the pairing is accepted. Do not run migrations or reconciliation on a
 * database whose relationship to this Vault could not be verified. */
export async function prepareStoragePairingForStartup(
  vault: string, data: string, filename: string, openAppDatabase: () => DatabaseT,
): Promise<void> {
  const fresh = await isFreshStorage(vault, data)
  let state: Awaited<ReturnType<typeof inspectStoragePairing>>
  let pending = false
  let probe: DatabaseT | undefined
  try {
    const stat = await lstat(filename).catch(error => {
      if (!optionalMissing(error)) throw error
    })
    if (stat) {
      requireMigration(stat.isFile() && stat.nlink === 1, 'storage-pairing-unverified')
      probe = new Database(filename, { readonly: true, fileMustExist: true })
      probe.pragma('trusted_schema = OFF')
    }
    // Old or just-created databases may not have run the first migration.
    // An absent settings table cannot establish any SQLite-side pairing.
    const hasSettings = probe?.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'settings'").get()
    pending = Boolean(probe && hasSettings && setting(probe, PENDING) !== undefined)
    state = await inspectStoragePairing(hasSettings ? probe : undefined, vault)
  } catch (cause) {
    throw new MigrationError('storage-pairing-unverified', { cause })
  } finally { probe?.close() }
  if (pending) {
    // Open only the existing SQLite file. Do not run application migrations.
    const recovery = new Database(filename, { fileMustExist: true })
    try {
      recovery.pragma('trusted_schema = OFF')
      await recoverStoragePairing(recovery, vault, data)
      state = await inspectStoragePairing(recovery, vault)
    } finally { recovery.close() }
  }
  requireUsablePairing(state)
  if (fresh) await enrollStoragePairing(openAppDatabase(), vault, data, 'new-instance')
}
