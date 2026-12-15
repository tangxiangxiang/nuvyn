import { createHash } from 'node:crypto'
import { link, lstat, mkdir, open, readFile, readdir, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { readResetJournal } from '../instanceReset/journal.js'
import { assertLocalResetStorage } from '../instanceReset/platform.js'
import { deriveResetCapability, prepareResetControl, verifyResetControl } from '../instanceReset/control.js'
import { verifyWindowsResetDirectory } from '../instanceReset/windowsControl.js'
import { syncResetDirectory } from '../instanceReset/sync.js'
import { DB_NAME } from './database.js'
import { requireMigration } from './errors.js'
import { copyNodes, MAX_MANIFEST_BYTES, requireCapacity, scan, type Entry } from './inventory.js'
import { checkedManifest, isPartialManifest, verifyBrowserCandidate, type Manifest } from './package.js'
import { checkTargetKey, rebindRestoreRoots, verifyInstalledRestore, type RestoreRoots } from './restore.js'
import { measureSnapshot } from './snapshot.js'
import type { openWindowsResetHandles } from '../instanceReset/windowsDelete.js'

const digest = (body: Buffer) => createHash('sha256').update(body).digest('hex')
const jobPath = async (control: string, id: string) =>
  path.join(control, 'restore-' + id + '-' + await deriveResetCapability(control, id, 'restore-workspace'))

// Only the launcher holding both writer leases may discard abandoned uploads.
// An arbitrary directory named like a job is never deletion authority.
export async function cleanLocalRestores(control: string) {
  for (const name of await readdir(control)) {
    const id = /^restore-([0-9a-f-]{36})-[a-zA-Z0-9_-]{43}$/.exec(name)?.[1]
    if (!id) continue
    const job = await jobPath(control, id)
    if (path.basename(job) !== name) continue
    requireMigration((await lstat(job)).isDirectory() && await realpath(job) === job, 'restore-target-changed')
    await rm(job, { recursive: true })
    await sync(control)
  }
}
const sync = syncResetDirectory

export async function reserveLocalRestore(roots: RestoreRoots, id: string) {
  await assertLocalResetStorage(roots.vault, roots.data)
  const control = await prepareResetControl(roots.data)
  const job = await jobPath(control, id)
  await mkdir(job, { mode: 0o700 })
  await sync(control)
  return {
    job,
    async clean() {
      // An I/O error while closing the journal can outlive a successful
      // commit. A cancellation or review timeout must never discard its tree.
      const intent = await readResetJournal(control)
      requireMigration(intent?.id !== id, 'reset-forward-recovery-required')
      await verifyResetControl(control)
      requireMigration(await realpath(job) === job, 'restore-target-changed')
      await rm(job, { recursive: true })
    },
    async release() { /* The serving instance owns both writer leases. */ },
  }
}

async function flushTree(root: string, signal: AbortSignal) {
  for (const node of (await scan(root, () => 'keep', signal)).reverse()) {
    const target = path.join(root, node.name)
    if (node.kind === 'directory') await sync(target)
    else {
      const file = await open(target, process.platform === 'win32' ? 'r+' : 'r')
      try { await file.sync() } finally { await file.close() }
    }
  }
  await sync(root)
}

export async function stageLocalRestore(job: string, filename: string, password: Buffer, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const manifest = await verifyBrowserCandidate(filename, job, password, signal)
  await unlink(filename)
  const data = path.join(job, 'validated', 'data')
  if (!isPartialManifest(manifest)) {
    checkTargetKey(data, env)
    const db = new Database(path.join(data, DB_NAME), { readonly: true, fileMustExist: true })
    try {
      db.pragma('trusted_schema = OFF')
      requireMigration(db.prepare('SELECT 1 FROM auth_instance JOIN users ON users.id=owner_user_id WHERE auth_instance.id=1').get(),
        'restore-owner-missing')
    } finally { db.close() }
  }
  const body = Buffer.from(JSON.stringify(manifest))
  requireMigration(body.length <= MAX_MANIFEST_BYTES, 'manifest-size-limit')
  const file = await open(path.join(job, 'manifest.json'), 'wx', 0o600)
  try { await file.writeFile(body) } finally { await file.close() }
  await flushTree(job, signal)
  return { manifest, digest: digest(body) }
}

type Scope = RestoreRoots & { control: string; env?: NodeJS.ProcessEnv }
type Interrupt = (point: string) => Promise<void>

// A durable grant owns a complete, authenticated source until both installed
// stores verify. Never extract from an upload into either serving tree.
export async function loadLocalRestore(scope: Scope, id: string, hash: string, signal: AbortSignal) {
  const job = await jobPath(scope.control, id)
  const root = path.join(job, 'validated')
  const body = await readFile(path.join(job, 'manifest.json'))
  requireMigration(digest(body) === hash && await realpath(root) === root, 'restore-confirmation-invalid')
  const manifest = checkedManifest(body)
  requireMigration(manifest.version === 3 || manifest.version === 5, 'storage-pairing-required')
  const actual = await measureSnapshot(root, signal)
  const expected = new Map(manifest.entries.map(e => [e.name, e]))
  requireMigration(actual.length === expected.size && actual.every(e => {
    const wanted = expected.get(e.name)
    return wanted?.kind === e.kind && (e.kind === 'directory' || wanted.kind === 'file'
      && e.size === wanted.size && e.sha256 === wanted.sha256)
  }), 'restore-staged-content-changed')
  checkTargetKey(path.join(root, 'data'), scope.env ?? {})
  return { job, root, manifest }
}

type Candidate = Awaited<ReturnType<typeof loadLocalRestore>>

export async function checkInstallCapacity(scope: RestoreRoots, manifest: Manifest) {
  const bytes = (name: string) => manifest.entries.reduce((n, entry) =>
    entry.kind === 'file' && entry.name.startsWith(name + '/') ? n + entry.size : n, 0)
  const shared = (await lstat(scope.data)).dev === (await lstat(scope.vault)).dev
  const vault = bytes('vault')
  // In addition to the sealed tree, allow for both rebound and published data.
  await requireCapacity(scope.data, 2 * bytes('data') + (shared ? vault : 0) + 32 * 1024 ** 2)
  if (!shared) await requireCapacity(scope.vault, vault + 32 * 1024 ** 2)
}

export async function preflightLocalRestore(roots: RestoreRoots, id: string, hash: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const control = await prepareResetControl(roots.data)
  const { job, root, manifest } = await loadLocalRestore({ ...roots, control, env }, id, hash, signal)
  await checkInstallCapacity(roots, manifest)
  const data = path.join(job, 'preview')
  const source = path.join(root, 'data')
  await mkdir(data, { mode: 0o700 })
  try {
    await copyNodes(source, await scan(source, () => 'keep', signal), data, signal)
    await rebindRestoreRoots({ vault: path.join(root, 'vault'), data }, roots.vault, manifest, env, signal, { generationId: id, inPlace: true })
  } finally { await rm(data, { recursive: true, force: true }) }
}

async function existing(file: string) {
  return lstat(file, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
}

// Publish a complete file create-only. A crash between link and unlink is
// recognized by inode, never by a filename alone.
async function publish(source: string, destination: string, entry: Extract<Entry, { kind: 'file' }>, scratch: string, interrupt?: Interrupt) {
  const temp = path.join(scratch, entry.sha256)
  const pending = await existing(temp)
  const current = await existing(destination)
  // Interrupted installations can share one scratch name for
  // equal-content files. Leave a later entry's link for its own inode check.
  if (current) requireMigration(current.isFile() && current.size === BigInt(entry.size), 'restore-target-changed')
  if (current && pending?.nlink === 2n && (current.dev !== pending.dev || current.ino !== pending.ino)) return
  if (pending) {
    requireMigration(pending.isFile() && (pending.nlink === 1n || pending.nlink === 2n
      && current?.dev === pending.dev && current.ino === pending.ino), 'restore-target-changed')
    await unlink(temp)
  }
  if (current) return // The full installed scan verifies every digest before admission.
  const input = await open(source, 'r')
  try {
    const output = await open(temp, 'wx', 0o600)
    try {
      const hash = createHash('sha256')
      let size = 0
      for await (const chunk of input.createReadStream({ autoClose: false })) {
        size += chunk.length
        requireMigration(size <= entry.size, 'restore-staged-content-changed')
        hash.update(chunk)
        await output.writeFile(chunk)
      }
      requireMigration(size === entry.size && hash.digest('hex') === entry.sha256, 'restore-staged-content-changed')
      await output.sync()
    } finally { await output.close() }
  } finally { await input.close() }
  await link(temp, destination)
  await interrupt?.('linked:' + entry.name)
  await sync(path.dirname(destination))
  await unlink(temp)
  await sync(scratch)
}

export async function installLocalRestore(scope: Scope, candidate: Candidate, id: string, signal: AbortSignal,
  handles?: ReturnType<typeof openWindowsResetHandles>, interrupt?: Interrupt) {
  const { job, root, manifest } = candidate
  const env = scope.env ?? {}
  // Rebind a private SQLite copy against the final Vault. Rebuilding this
  // copy on replay avoids mutating the sealed source or a live database.
  const data = path.join(job, 'rebound')
  await rm(data, { recursive: true, force: true })
  await mkdir(data, { mode: 0o700 })
  let rebound: Awaited<ReturnType<typeof rebindRestoreRoots>> | undefined
  const sourceData = path.join(root, 'data')
  await copyNodes(sourceData, await scan(sourceData, () => 'keep', signal), data, signal)
  for (const store of ['vault', 'data'] as const) {
    const target = scope[store]
    const scratch = store === 'vault' ? path.join(target, '.nuvyn', 'install-' + id) : path.join(job, 'publish')
    const pinDirectory = async (dir: string) => {
      if (!await existing(dir)) {
        await mkdir(dir, { mode: 0o700 })
        await sync(path.dirname(dir))
      }
      const stat = await lstat(dir, { bigint: true })
      requireMigration(stat.isDirectory() && await realpath(dir) === dir, 'restore-target-changed')
      await handles?.keep(dir, [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)])
    }
    if (store === 'data') rebound = await rebindRestoreRoots(
      { vault: scope.vault, data }, scope.vault, manifest, env, signal, { generationId: id, inPlace: true })
    await pinDirectory(scratch)
    if (process.platform === 'win32') await verifyWindowsResetDirectory(scratch, (await readdir(scratch)).length === 0)
    else await verifyResetControl(scratch)
    const entries = rebound?.entries ?? manifest.entries
    for (const entry of entries) {
      if (!entry.name.startsWith(store + '/')) continue
      signal.throwIfAborted()
      const relative = entry.name.slice(store.length + 1)
      const dest = path.join(target, relative)
      if (entry.kind === 'directory') await pinDirectory(dest)
      else {
        const source = store === 'vault' ? path.join(root, entry.name) : path.join(data, relative)
        await publish(source, dest, entry, scratch, interrupt)
        await interrupt?.(store === 'data' && relative === DB_NAME ? 'installed:database' : 'installed:' + store)
      }
    }
    await handles?.release(scratch)
    await rmdir(scratch)
    await sync(path.dirname(scratch))
    await sync(target)
  }
  requireMigration(rebound, 'restore-confirmation-invalid')
  await verifyInstalledRestore(scope, rebound.entries, rebound.bindings, env, signal, manifest.pairing, manifest.schemaVersion, { generationId: id, inPlace: true })
}
