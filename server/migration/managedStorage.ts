import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { MANAGED_STORAGE_DIRECTORY, resolveManagedStorage } from '../storageLayout.js'
import { acquireVaultWriterOwnership } from '../vaultWriterOwnership.js'
import { requireMigration } from './errors.js'
import { separateRoots } from './inventory.js'
import { cutoverJournalExists } from './cutoverJournal.js'

type ManagedStorage = NonNullable<ReturnType<typeof resolveManagedStorage>>
const MARKER = 'managed-storage-v1'
const STORE_PAIR_MARKER = 'store-pair-v1'
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\n$/

async function ownedDirectory(directory: string, privateMode = false) {
  const st = await lstat(directory)
  requireMigration(st.isDirectory() && st.uid === process.getuid!() && await realpath(directory) === directory
    && !(st.mode & (privateMode ? 0o077 : 0o022)), 'unsafe-managed-storage-directory')
}

async function syncDirectory(directory: string) {
  const fd = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { await fd.sync() } finally { await fd.close() }
}

async function checkMarker(filename: string) {
  let file
  try { file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e }
  try {
    const st = await file.stat()
    requireMigration(st.isFile() && st.nlink === 1 && st.uid === process.getuid!() && !(st.mode & 0o077)
      && st.size === 37, 'invalid-managed-storage-marker')
    const identity = await file.readFile('utf8')
    requireMigration(UUID.test(identity), 'invalid-managed-storage-marker')
    return identity
  } finally { await file.close() }
}

async function writeMarker(filename: string, identity: string) {
  const stamp = await open(filename, 'wx', 0o600)
  try { await stamp.writeFile(identity); await stamp.sync() } finally { await stamp.close() }
}

export async function assertNotManagedStorage(roots: string[]): Promise<void> {
  for (const root of roots) {
    const found = await lstat(path.join(root, MANAGED_STORAGE_DIRECTORY)).catch(error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    requireMigration(!found, 'managed-storage-volume-requires-managed-layout')
  }
}

/** Provision empty, owned mount pairs only. This path never converts, moves
 * or deletes existing data, and never fabricates missing roots on restart. */
export async function prepareManagedStorage(storage: ManagedStorage): Promise<void> {
  requireMigration(process.platform === 'linux' && !!process.getuid?.(), 'managed-storage-linux-non-root-required')
  const { vaultMount, dataMount, vault, data, control } = storage
  const mounts = [vaultMount, dataMount]
  const roots = [vault, data]
  const parents = roots.map(root => path.dirname(root))
  requireMigration(path.isAbsolute(control) && path.resolve(control) === control, 'managed-storage-control-not-canonical')
  separateRoots(vaultMount, dataMount)
  for (const mount of mounts) {
    separateRoots(mount, control)
    await ownedDirectory(mount)
  }
  await ownedDirectory(path.dirname(control), true)
  try { await mkdir(control, { mode: 0o700 }) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  await ownedDirectory(control, true)
  // A stable separate lease gives provisioning and restore the same
  // serialization boundary. The normal runtime takes it again before open.
  const lease = await acquireVaultWriterOwnership(control)
  try {
    const marker = path.join(control, MARKER)
    const identity = await checkMarker(marker)
    if (identity) {
      for (const parent of parents) {
        await ownedDirectory(parent, true)
        requireMigration(await checkMarker(path.join(parent, STORE_PAIR_MARKER)) === identity, 'managed-storage-pair-mismatch')
      }
      if (!await cutoverJournalExists(control)) {
        for (const root of roots) await ownedDirectory(root, true)
      }
      // If a journal exists, a root may be between renames. Only the
      // existing cutover recovery can decide which pair may be opened.
      return
    }
    requireMigration(!await cutoverJournalExists(control), 'managed-storage-marker-missing')
    for (const mount of mounts) {
      const entries = await readdir(mount)
      requireMigration(entries.length === 0, 'managed-storage-requires-fresh-volumes')
    }
    const newIdentity = randomUUID() + '\n'
    for (let i = 0; i < mounts.length; i++) {
      await mkdir(parents[i]!, { mode: 0o700 })
      await mkdir(roots[i]!, { mode: 0o700 })
      await writeMarker(path.join(parents[i]!, STORE_PAIR_MARKER), newIdentity)
      await syncDirectory(roots[i]!)
      await syncDirectory(parents[i]!)
      await syncDirectory(mounts[i]!)
    }
    await writeMarker(marker, newIdentity)
    await syncDirectory(control)
    await syncDirectory(path.dirname(control))
  } finally {
    requireMigration(await lease.release(), 'managed-storage-writer-release-failed')
  }
}
