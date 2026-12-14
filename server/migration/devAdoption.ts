import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, lstat, open, realpath, rename, rm, rmdir, unlink } from 'node:fs/promises'
import os from 'node:os'
import Database from 'better-sqlite3'
import path from 'node:path'
import { inspectStoragePairing } from './pairing.js'
import { captureSourceMasterKey } from './sourceMasterKey.js'
import { separateDevelopmentRoots, privateDevelopmentDirectory, supportedDevelopmentReset } from './devResetFilesystem.js'
import { initializeWindowsResetState, syncWindowsResetFiles, verifyWindowsResetDirectory } from './devResetWindows.js'
import { publishRestoreRecord, readRestoreRecord, syncRestoreCandidate, syncRestoreParent } from './cutoverJournal.js'
import { acquireInstanceWriterOwnership, acquireVaultWriterOwnership } from '../vaultWriterOwnership.js'
import { resolveManagedStorage, servingMasterKeySource } from '../storageLayout.js'
import { readCanonicalEnv } from '../env.js'
import { checkBrowserRestorePaths } from './cutover.js'
import { DB_NAME } from './database.js'
import { captureDevelopmentAdoptionSnapshot, validateHistory } from './snapshot.js'
import { rebindVerifiedSnapshotRoots, verifyInstalledRestore } from './restore.js'
import { requireMigration } from './errors.js'

const DEV_RESET_ROOT = 'NUVYN_DEV_RESET_ROOT'
const controlName = '.nuvyn-dev-adoption'
const selectionName = 'active.json'
const directoryPrefix = '.nuvyn-dev-storage-'

type Selection = {
  version: 1; project: string; directory: string; generation: string
  vault: string; data: string; database: string; pairing: string; keyFingerprint: string
}
const claimsName = '.nuvyn-dev-storage-claims'

async function generation(directory: string, file = false) {
  const stat = await lstat(directory, { bigint: true })
  requireMigration((file ? stat.isFile() && stat.nlink === 1n : stat.isDirectory()) && stat.ino > 0n && await realpath(directory) === directory, 'dev-adoption-profile-missing')
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':')
}

async function provision(directory: string) {
  try { await mkdir(directory, { mode: 0o700 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return privateDirectory(directory)
  }
  return privateDirectory(directory, true)
}


async function exists(filename: string) {
  return lstat(filename).then(() => true, error => {
    if (error.code === 'ENOENT') return false
    throw error
  })
}

async function privateDirectory(directory: string, provision = false) {
  if (process.platform === 'win32') await verifyWindowsResetDirectory(directory, provision, false, true)
  else await privateDevelopmentDirectory(directory)
}

/** This record is checkout-specific, not an override for arbitrary paths.
 * Once published, a missing or malformed profile is a startup failure. */
export async function readDevelopmentAdoption(project: string, home = os.homedir()) {
  return (await readAdoption(project, home))?.root
}

async function readAdoption(project: string, home: string) {
  const control = path.join(project, controlName)
  if (!await exists(control)) return
  await privateDirectory(control)
  const body = await readSelection(control)
  if (body === null) return
  let selection: Partial<Selection> | null
  try { selection = JSON.parse(body) as Partial<Selection> | null }
  catch { selection = null }
  requireMigration(selection && Object.keys(selection).length === 9 && selection.version === 1
    && selection.project === project && typeof selection.directory === 'string'
    && /^\.nuvyn-dev-storage-[A-Za-z0-9]{6}$/.test(selection.directory)
    && [selection.generation, selection.vault, selection.data, selection.database].every(value =>
      typeof value === 'string' && /^\d+:\d+:\d+$/.test(value))
    && typeof selection.pairing === 'string' && typeof selection.keyFingerprint === 'string',
    'dev-adoption-record-invalid')
  const root = path.join(await realpath(home), selection.directory)
  separateDevelopmentRoots(root, project)
  await privateDirectory(root)
  requireMigration(await generation(root) === selection.generation, 'dev-adoption-profile-missing')
  // The reset supervisor may initialize a deliberately empty explicit profile.
  // Do not allow this for a recorded adoption whose storage has disappeared.
  requireMigration(await exists(path.join(root, 'control')) && await exists(path.join(root, 'work')),
    'dev-adoption-profile-missing')
  return { root, selection }
}

/** Before any completed reset, the selected storage must be the original
 * rebound clone, not merely any structurally valid database at those paths. */
export async function verifyInitialDevelopmentAdoption(project: string, root: string, home = os.homedir()) {
  const adoption = await readAdoption(project, home)
  requireMigration(adoption?.root === root, 'dev-adoption-record-invalid')
  const { selection } = adoption
  const vault = path.join(root, 'vault')
  const data = path.join(root, 'data')
  const filename = path.join(data, DB_NAME)
  requireMigration(selection.vault === await generation(vault) && selection.data === await generation(data)
    && selection.database === await generation(filename, true), 'dev-adoption-profile-missing')
  const db = new Database(filename, { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    const pairing = await inspectStoragePairing(db, vault)
    requireMigration(pairing.state === 'paired' && pairing.identity?.id === selection.pairing,
      'dev-adoption-source-unverified')
    const key = captureSourceMasterKey({}, data)
    try {
      requireMigration(selection.keyFingerprint === 'absent' || key.fingerprint === selection.keyFingerprint,
        'master-key-source-changed')
      key.assertUnchanged()
    } finally { key.key?.fill(0) }
  } finally { db.close() }
}

async function readSelection(control: string, name = selectionName) {
  if (process.platform !== 'win32') return readRestoreRecord(control, name, 8192)
  const filename = path.join(control, name)
  const stat = await lstat(filename).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return null
  requireMigration(stat.isFile() && stat.size > 0 && stat.size < 8192 && await realpath(filename) === filename,
    'dev-adoption-record-invalid')
  const handle = await open(filename, 'r')
  try {
    const actual = await handle.stat()
    requireMigration(stat.ino === actual.ino && stat.dev === actual.dev && stat.birthtimeMs === actual.birthtimeMs
      && stat.size === actual.size, 'dev-adoption-record-invalid')
    return await handle.readFile('utf8')
  } finally { await handle.close() }
}

async function publishSelection(control: string, contents: string, name = selectionName) {
  if (process.platform !== 'win32') return publishRestoreRecord(control, name, contents)
  // On NTFS use a flushed file plus create-only hard link. This provides
  // atomic visibility after process interruption, not directory power-loss durability.
  const staged = path.join(control, 'pending-' + randomUUID())
  const handle = await open(staged, 'wx', 0o600)
  try { await handle.writeFile(contents); await handle.sync() }
  finally { await handle.close() }
  try { await link(staged, path.join(control, name)) }
  finally { await unlink(staged) }
}

async function claimName(directory: string) {
  return createHash('sha256').update(await generation(directory)).digest('hex') + '.json'
}

async function readClaim(claims: string, directory: string) {
  const name = await claimName(directory)
  const owner = await readSelection(claims, name)
  if (owner !== null) requireMigration(path.isAbsolute(owner) && path.resolve(owner) === owner
    && await realpath(owner) === owner, 'dev-adoption-claim-invalid')
  return { name, owner }
}

/** Called under both source writer leases. A failed pre-commit attempt can
 * still serve its original pair, but never from a different checkout. */
export async function assertDevelopmentSourcesNotAdopted(roots: string[], project: string, home = os.homedir()) {
  const directory = path.join(await realpath(home), claimsName)
  if (!await exists(directory)) return
  await privateDirectory(directory)
  for (const root of roots) {
    const { owner } = await readClaim(directory, await realpath(root))
    requireMigration(!owner || owner === project && !await readDevelopmentAdoption(owner, home),
      'dev-adoption-source-retired')
  }
}

export const developmentAdoptionEnvKeys = [
  DEV_RESET_ROOT, 'VAULT_DIR', 'NUVYN_E2E_DB_PATH', 'NUVYN_MIGRATION_WORK_DIR', 'NUVYN_MIGRATION_RESTORE_CONTROL_DIR',
  'NUVYN_MASTER_KEY', 'NUVYN_MASTER_KEY_FILE',
] as const

export function applyDevelopmentAdoptionEnvironment(env: NodeJS.ProcessEnv, root: string) {
  requireMigration(!readCanonicalEnv(env, DEV_RESET_ROOT) && !resolveManagedStorage(env), 'dev-adoption-config-conflict')
  const selected = { ...env }
  for (const key of developmentAdoptionEnvKeys) delete selected[key]
  selected[DEV_RESET_ROOT] = root
  return selected
}

export async function adoptDevelopmentStorage(project: string, env: NodeJS.ProcessEnv, signal: AbortSignal, home = os.homedir(), checkpoint?: (point: string) => Promise<void>) {
  requireMigration(supportedDevelopmentReset() && !resolveManagedStorage(env)
    && !readCanonicalEnv(env, DEV_RESET_ROOT)
    && !readCanonicalEnv(env, 'NUVYN_MIGRATION_RESTORE_CONTROL_DIR'), 'dev-adoption-config-conflict')
  const fromDb = readCanonicalEnv(env, 'NUVYN_E2E_DB_PATH')
  const filename = path.resolve(project, fromDb ?? path.join('data', DB_NAME))
  const vault = await realpath(path.resolve(project, readCanonicalEnv(env, 'VAULT_DIR') ?? 'src/content'))
  const data = await realpath(path.dirname(filename))
  const file = path.join(data, DB_NAME)
  requireMigration(path.basename(filename) === DB_NAME && await realpath(filename) === file
    && (await lstat(file)).isFile(), 'dev-adoption-source-unverified')
  separateDevelopmentRoots(vault, data)

  const privateHome = await realpath(home)
  const control = path.join(project, controlName)
  separateDevelopmentRoots(control, vault)
  separateDevelopmentRoots(control, data)
  await provision(control)
  const selector = await acquireVaultWriterOwnership(control)
  try {
    requireMigration(!await readDevelopmentAdoption(project, privateHome), 'dev-adoption-already-active')
    const source = await acquireInstanceWriterOwnership(vault, data)
    try {
      await assertDevelopmentSourcesNotAdopted([vault, data], project, privateHome)
      for (const old of [vault, data]) {
        requireMigration(old !== privateHome && !privateHome.startsWith(old + path.sep), 'dev-adoption-source-unverified')
      }
      const root = await mkdtemp(path.join(privateHome, directoryPrefix))
      let publishing = false
      try {
        for (const old of [project, vault, data]) separateDevelopmentRoots(root, old)
        await privateDirectory(root, true)
        const profileControl = path.join(root, 'control')
        await mkdir(profileControl, { mode: 0o700 })
        await mkdir(path.join(root, 'work'), { mode: 0o700 })
        const live = { vault, data, ...servingMasterKeySource({ vault, data }, env, project) }
        const capture = await captureDevelopmentAdoptionSnapshot(live, root, signal)
        const roots = { vault: path.join(root, 'vault'), data: path.join(root, 'data') }
        for (const key of ['vault', 'data'] as const) await rename(path.join(capture.root, key), roots[key])
        await rmdir(capture.root)
        const verified = await rebindVerifiedSnapshotRoots(roots, roots.vault, capture.manifest, env, signal)
        await verifyInstalledRestore(roots, verified.entries, verified.bindings, env, signal,
          capture.manifest.pairing, capture.manifest.schemaVersion)
        requireMigration(await validateHistory(root, verified.entries, signal) === capture.manifest.historyVaultId, 'dev-adoption-history-mismatch')
        if (process.platform === 'win32') {
          const lease = await acquireVaultWriterOwnership(profileControl)
          try { await initializeWindowsResetState(root, profileControl) }
          finally { requireMigration(await lease.release(), 'source-ownership-release-failed') }
          await syncWindowsResetFiles(root, signal)
          await verifyWindowsResetDirectory(root, false, true, true)
        } else {
          await checkBrowserRestorePaths(roots, path.join(root, 'work'), {
            NUVYN_MIGRATION_RESTORE_CONTROL_DIR: profileControl,
          }, true)
          await syncRestoreCandidate(root, signal)
          // root was created directly under home. The home directory need not
          // be private; its canonical identity was checked before use.
          await syncRestoreParent(root)
          await syncRestoreParent(control)
        }
        await capture.verifySourceUnchanged()
        const claims = path.join(privateHome, claimsName)
        await provision(claims)
        if (process.platform !== 'win32') await syncRestoreParent(claims)
        for (const old of [vault, data]) {
          const claim = await readClaim(claims, old)
          requireMigration(claim.owner === null || claim.owner === project, 'dev-adoption-source-retired')
          if (!claim.owner) await publishSelection(claims, project, claim.name)
        }
        await capture.verifySourceUnchanged()
        signal.throwIfAborted()
        await checkpoint?.('adoption-prepared')
        // Once publication is attempted, the durable record might exist even
        // if the final flush reports an error. Never erase its target.
        const key = captureSourceMasterKey({}, roots.data)
        try {
          requireMigration(capture.manifest.pairing, 'dev-adoption-source-unverified')
          const selection: Selection = {
            version: 1, project, directory: path.basename(root), generation: await generation(root),
            vault: await generation(roots.vault), data: await generation(roots.data),
            database: await generation(path.join(roots.data, DB_NAME), true),
            pairing: capture.manifest.pairing.id, keyFingerprint: key.fingerprint,
          }
          key.assertUnchanged()
          publishing = true
          await publishSelection(control, JSON.stringify(selection))
        } finally { key.key?.fill(0) }
        await checkpoint?.('adoption-committed')
        return root
      } finally {
        if (!publishing) await rm(root, { recursive: true, force: true })
      }
    } finally { requireMigration(await source.release(), 'source-ownership-release-failed') }
  } finally { requireMigration(await selector.release(), 'source-ownership-release-failed') }
}
