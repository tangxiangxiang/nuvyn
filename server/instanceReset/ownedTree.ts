import { lstat, open, realpath, rmdir, unlink } from 'node:fs/promises'
import { constants, type BigIntStats } from 'node:fs'
import path from 'node:path'
import { copyOrHash, safeName, sameStat, scan, type Node } from '../migration/inventory.js'
import { requireMigration } from '../migration/errors.js'
import { resetStorageBlockers } from './blockers.js'
import { openWindowsResetHandles } from './windowsDelete.js'
import { bindResetMount } from './mountBoundary.js'

type Identity = [device: string, inode: string, birth: string]
type Directory = { name: string; kind: 'directory'; id: Identity; retain?: true }
type File = { name: string; kind: 'file'; id: Identity; size: number; sha256: string }
type Owned = Directory | File
export type ResetTree = { root: string; generation: Identity; entries: Owned[] }

const identity = (stat: BigIntStats): Identity => {
  requireMigration(stat.ino > 0n && stat.birthtimeNs > 0n, 'reset-file-identity-unavailable')
  return [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]
}
const same = (a: Identity, b: Identity) => a.every((value, i) => value === b[i])

async function directoryAt(target: string, expected?: Identity) {
  requireMigration(path.isAbsolute(target) && path.resolve(target) === target && path.dirname(target) !== target
    && await realpath(target) === target, 'reset-storage-unsafe-path')
  const stat = await lstat(target, { bigint: true })
  requireMigration(stat.isDirectory() && (!expected || same(identity(stat), expected)), 'reset-storage-identity-changed')
  return stat
}

export async function assertResetRoot(tree: ResetTree) {
  await directoryAt(tree.root, tree.generation)
}

/** Ownership classification is reset-specific. Migration's broader export
 * inventory must never decide which files can be destroyed. */
export async function captureOwnedResetTree(root: string, own: (name: string, kind: Node['kind']) => 'owned' | 'retain' | 'container',
  signal: AbortSignal, store?: 'vault' | 'data'): Promise<ResetTree> {
  const bound = await directoryAt(root)
  const generation = identity(bound)
  const mount = bindResetMount(root, bound)
  const containers = new Set<string>()
  const blocked: string[] = []
  const nodes = await scan(root, (name, kind) => {
    let decision: ReturnType<typeof own>
    try { decision = own(name, kind) }
    catch (error) {
      if (!store || (error as { code?: string })?.code !== 'reset-storage-unrecognized-entry') throw error
      blocked.push(name)
      return 'keep'
    }
    if (decision === 'container') {
      requireMigration(kind === 'directory', 'reset-storage-unrecognized-entry')
      containers.add(name)
    }
    if (decision === 'retain' && name.includes('/')) {
      requireMigration(containers.has(path.posix.dirname(name)), 'reset-storage-unrecognized-entry')
    }
    return decision === 'retain' ? 'exclude' : 'keep'
  }, signal)
  if (store && blocked.length) throw resetStorageBlockers('reset-storage-unrecognized-entry', store, blocked)
  const entries: Owned[] = []
  for (const node of nodes) {
    mount.assertMember(path.join(root, node.name), node.stat)
    if (process.platform !== 'win32') requireMigration(node.stat.uid === bound.uid && (node.stat.mode & 0o022n) === 0n,
      'reset-storage-owner-unverified')
    const id = identity(node.stat)
    if (node.kind === 'directory') entries.push({ name: node.name, kind: 'directory', id, ...(containers.has(node.name) ? { retain: true } : {}) })
    else entries.push({ ...await copyOrHash(root, node, signal), id })
  }
  const currentRoot = await directoryAt(root, generation)
  requireMigration(sameStat(bound, currentRoot), 'reset-storage-identity-changed')
  mount.assertMember(root, currentRoot)
  return { root, generation, entries }
}

/** A lower OverlayFS directory can change physical identity when deleting
 * its first child creates an upper-layer whiteout. Prepare owned directories
 * before binding the authorization, while no deletion is possible. A
 * same-mode chmod copies up metadata without writing any file contents.
 *
 * Only call under the authenticated reset request's write barrier. The
 * caller must recapture the inventory and compare it to the returned tree
 * before publishing the authorization. */
export async function stabilizeOverlayResetDirectories(tree: ResetTree, signal: AbortSignal): Promise<ResetTree> {
  const mount = bindResetMount(tree.root, await directoryAt(tree.root, tree.generation))
  if (!mount.overlay) return tree
  const entries: Owned[] = []
  for (const entry of tree.entries) {
    signal.throwIfAborted()
    if (entry.kind !== 'directory') { entries.push(entry); continue }
    const target = path.join(tree.root, entry.name)
    const before = await directoryAt(target, entry.id)
    mount.assertMember(target, before)
    // Never let chmod silently clear set-ID bits or alter another owner's
    // directory; reject before making any change to such a directory.
    requireMigration(before.uid === BigInt(process.getuid!()) && (before.mode & 0o6000n) === 0n, 'reset-storage-owner-unverified')
    const directory = await open(target, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    try {
      const opened = await directory.stat({ bigint: true })
      requireMigration(same(identity(opened), entry.id) && sameStat(opened, before), 'reset-storage-identity-changed')
      mount.assertOpenOverlayMember(directory.fd, opened)
      await directory.chmod(Number(before.mode & 0o7777n))
      await directory.sync()
      const observed = await directory.stat({ bigint: true })
      const current = await directoryAt(target, identity(observed))
      mount.assertMember(target, current)
      requireMigration(current.uid === before.uid && current.gid === before.gid && current.mode === before.mode,
        'reset-storage-identity-changed')
      entries.push({ ...entry, id: identity(current) })
    } finally { await directory.close() }
  }
  mount.assertMember(tree.root, await directoryAt(tree.root, tree.generation))
  return { ...tree, entries }
}

/** Replay only the sealed files still present in the old generation.
 * The caller must hold active writer leases and a durable Deleting intent. */
export async function deleteOwnedResetTree(tree: ResetTree, retain: (name: string, kind: Node['kind']) => boolean,
  signal: AbortSignal, removed?: (name: string) => Promise<void>): Promise<void> {
  const handles = process.platform === 'win32' ? openWindowsResetHandles(signal) : undefined
  try {
    await (await validateResetRemainder(tree, retain, signal, handles))(removed)
  } finally { await handles?.close() }
}

/** Both stores can be checked before any planned changes in either store. */
export async function validateResetRemainder(tree: ResetTree, retain: (name: string, kind: Node['kind']) => boolean,
  signal: AbortSignal, handles?: ReturnType<typeof openWindowsResetHandles>) {
  const mount = bindResetMount(tree.root, await directoryAt(tree.root, tree.generation))
  await handles?.keep(tree.root, tree.generation)
  const planned = new Map<string, Owned>()
  for (const entry of tree.entries) {
    safeName(entry.name)
    requireMigration(!planned.has(entry.name) && mount.acceptsDevice(entry.id[0]), 'reset-intent-invalid')
    planned.set(entry.name, entry)
  }
  const nodes = await scan(tree.root, (name, kind) => {
    if (retain(name, kind)) {
      const parent = planned.get(path.posix.dirname(name))
      requireMigration(!name.includes('/') || parent?.kind === 'directory' && parent.retain,
        'reset-storage-unrecognized-entry')
      return 'exclude'
    }
    const expected = planned.get(name)
    requireMigration(expected?.kind === kind, 'reset-storage-unrecognized-entry')
    return 'keep'
  }, signal)
  // Validate the whole remainder before unlinking the first object, even
  // when resuming an interrupted transaction.
  for (const node of nodes) {
    const wanted = planned.get(node.name)!
    mount.assertMember(path.join(tree.root, node.name), node.stat)
    requireMigration(same(identity(node.stat), wanted.id), 'reset-storage-identity-changed')
    if (process.platform !== 'win32') requireMigration(node.stat.uid === BigInt(process.getuid!()) && (node.stat.mode & 0o022n) === 0n,
      'reset-storage-owner-unverified')
    if (handles) await handles.pin(path.join(tree.root, node.name), wanted)
    else if (wanted.kind === 'file') {
      const current = await copyOrHash(tree.root, node, signal)
      requireMigration(current.size === wanted.size && current.sha256 === wanted.sha256, 'reset-storage-content-changed')
    }
  }
  return async (removed?: (name: string) => Promise<void>) => {
    for (const node of nodes.toReversed()) {
      signal.throwIfAborted()
      mount.assertMember(tree.root, await directoryAt(tree.root, tree.generation))
      const target = path.join(tree.root, node.name)
      const parent = path.dirname(target)
      const parentName = path.relative(tree.root, parent).split(path.sep).join('/')
      await directoryAt(parent, parentName ? planned.get(parentName)?.id : tree.generation)
      const stat = await lstat(target, { bigint: true })
      mount.assertMember(target, stat)
      requireMigration(same(identity(stat), planned.get(node.name)!.id)
        && (node.kind === 'directory' ? stat.isDirectory() : stat.isFile() && sameStat(stat, node.stat)),
        'reset-storage-identity-changed')
      const wanted = planned.get(node.name)!
      if (wanted.kind === 'directory' && wanted.retain) continue
      if (process.platform === 'win32') {
        requireMigration(handles, 'reset-windows-handle-unavailable')
        await handles.remove(target, node.kind)
      } else if (node.kind === 'directory') await rmdir(target)
      else await unlink(target)
      await removed?.(node.name)
    }
  }
}
