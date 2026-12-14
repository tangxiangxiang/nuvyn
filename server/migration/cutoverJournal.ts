import { constants, type BigIntStats } from 'node:fs'
import { link, lstat, open, realpath, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { requireMigration } from './errors.js'
import { scan, separateRoots } from './inventory.js'

type Generation = [device: string, inode: string, birth: string]
type Slot = { target: string; slot: string }
export type CutoverPlan = { control: string; vault: Slot; data: Slot }
type Binding = { old: Generation; next: Generation; parent: Generation; slot: Generation }
type Journal = {
  version: 1
  plan: CutoverPlan
  control: Generation
  roots: [Binding, Binding]
}
export type CutoverOutcome = 'committed' | 'rolled-back'
type Checkpoint = (step: string) => Promise<void>

const JOURNAL = 'cutover.json'
const COMMIT = 'committed'
const ROLLBACK = 'rolled-back'
const generation = (stat: BigIntStats): Generation => [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]
const same = (a: Generation | null, b: Generation | null) => a === null || b === null ? a === b :
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
const generationValid = (x: unknown): x is Generation => Array.isArray(x) && x.length === 3 &&
  x.every(part => typeof part === 'string' && /^\d{1,24}$/.test(part)) && x[1] !== '0' && x[2] !== '0'
const slots = (plan: CutoverPlan): [Slot, Slot] => [plan.vault, plan.data]
const incoming = (slot: Slot) => path.join(slot.slot, 'incoming')
const backup = (slot: Slot) => path.join(slot.slot, 'previous')

async function optionalDirectory(filename: string): Promise<Generation | null> {
  const stat = await lstat(filename, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return null
  const id = generation(stat)
  requireMigration(stat.isDirectory() && await realpath(filename) === filename && generationValid(id), 'cutover-directory-unverified')
  return id
}

async function directory(filename: string): Promise<Generation> {
  const id = await optionalDirectory(filename)
  requireMigration(id, 'cutover-directory-missing')
  return id
}

async function privateDirectory(filename: string): Promise<Generation> {
  const id = await directory(filename)
  const stat = await lstat(filename, { bigint: true })
  requireMigration(same(id, generation(stat)) && (stat.mode & 0o077n) === 0n && stat.uid === BigInt(process.getuid!()),
    'cutover-directory-not-private')
  return id
}

/** No best-effort fallback: publication requires real durable directory sync. */
async function flushDirectory(filename: string, id: Generation): Promise<void> {
  const fd = await open(filename, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    requireMigration(same(id, generation(await fd.stat({ bigint: true }))), 'cutover-directory-changed')
    await fd.sync()
    requireMigration(same(id, await directory(filename)), 'cutover-directory-changed')
  } finally { await fd.close() }
}

async function flushTree(root: string, signal: AbortSignal): Promise<void> {
  const id = await directory(root)
  const entries = await scan(root, () => 'keep', signal)
  for (const entry of entries.toReversed()) {
    signal.throwIfAborted()
    requireMigration(String(entry.stat.dev) === id[0], 'cutover-filesystem-unsupported')
    const filename = path.join(root, entry.name)
    if (entry.kind === 'directory') {
      await flushDirectory(filename, generation(entry.stat))
    } else {
      const fd = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        requireMigration(same(generation(await fd.stat({ bigint: true })), generation(entry.stat)), 'cutover-file-changed')
        await fd.sync()
      } finally { await fd.close() }
    }
  }
  await flushDirectory(root, id)
}

/** Write and fsync a private temporary inode, then publish once by hard link.
 * A crash leaves either no record or the complete record, never torn JSON. */
async function publish(control: string, id: Generation, name: string, body: string): Promise<void> {
  const pending = path.join(control, 'pending-' + randomUUID())
  const fd = await open(pending, 'wx', 0o600)
  try {
    await fd.writeFile(body)
    await fd.sync()
  } finally { await fd.close() }
  await link(pending, path.join(control, name))
  await flushDirectory(control, id)
  await unlink(pending)
  await flushDirectory(control, id)
}

async function readRecord(control: string, name: string, limit: number): Promise<string | null> {
  const fd = await open(path.join(control, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!fd) return null
  try {
    const st = await fd.stat()
    requireMigration(st.isFile() && st.size > 0 && st.size <= limit && st.uid === process.getuid!() && (st.mode & 0o077) === 0,
      'cutover-record-unverified')
    const contents = Buffer.alloc(st.size)
    requireMigration((await fd.read(contents, 0, contents.length, 0)).bytesRead === st.size, 'cutover-record-unverified')
    return contents.toString('utf8')
  } finally { await fd.close() }
}

export async function publishCutoverGuard(slot: string, name: string): Promise<void> {
  await publish(slot, await privateDirectory(slot), name, '1\n')
}

export async function clearCutoverGuard(slot: string, name: string): Promise<void> {
  const id = await privateDirectory(slot)
  const present = await readRecord(slot, name, 2)
  requireMigration(present === null || present === '1\n', 'cutover-record-unverified')
  if (present) await unlink(path.join(slot, name))
  await flushDirectory(slot, id)
}

/** A private workspace record uses the same bounded reads and durable
 * atomic publication as the cutover journal. */
export async function publishRestoreRecord(directory: string, name: string, body: string): Promise<void> {
  await publish(directory, await privateDirectory(directory), name, body)
}

export async function readRestoreRecord(directory: string, name: string, limit: number): Promise<string | null> {
  const location = await optionalDirectory(directory)
  if (!location) return null
  await privateDirectory(directory)
  return readRecord(directory, name, limit)
}

export async function syncRestoreDirectory(directory: string): Promise<void> {
  await flushDirectory(directory, await privateDirectory(directory))
}

export async function syncRestoreParent(privateChild: string): Promise<void> {
  await privateDirectory(privateChild)
  const parent = path.dirname(privateChild)
  requireMigration(await realpath(parent) === parent, 'cutover-path-invalid')
  await flushDirectory(parent, await directory(parent))
}

export async function syncRestoreCandidate(directory: string, signal: AbortSignal): Promise<void> {
  await flushTree(directory, signal)
}

function checkPlan(plan: CutoverPlan, development: boolean) {
  requireMigration((process.platform === 'linux' || development && process.platform === 'darwin') && process.getuid !== undefined && process.getuid() !== 0, 'cutover-platform-unsupported')
  const all = [plan.control, ...slots(plan).flatMap(slot => [slot.target, slot.slot])]
  for (let i = 0; i < all.length; i++) {
    const root = all[i]!
    requireMigration(path.isAbsolute(root) && path.resolve(root) === root && path.dirname(root) !== root, 'cutover-path-invalid')
    for (const other of all.slice(0, i)) separateRoots(root, other)
  }
  for (const slot of slots(plan)) requireMigration(path.dirname(slot.target) === path.dirname(slot.slot), 'cutover-slot-not-sibling')
}

export async function cutoverJournalExists(control: string): Promise<boolean> {
  return await readRecord(control, JOURNAL, 32 * 1024) !== null
}

async function readJournal(plan: CutoverPlan): Promise<Journal> {
  const control = await privateDirectory(plan.control)
  const raw = await readRecord(plan.control, JOURNAL, 32 * 1024)
  requireMigration(raw, 'cutover-journal-missing')
  let journal: Journal
  try { journal = JSON.parse(raw) } catch { requireMigration(false, 'cutover-journal-invalid') }
  requireMigration(journal?.version === 1 && journal.plan?.control === plan.control
    && generationValid(journal.control) && same(control, journal.control)
    && journal.roots?.length === 2 && Array.isArray(journal.roots), 'cutover-journal-invalid')
  for (const [i, slot] of slots(plan).entries()) {
    const stored = slots(journal.plan)[i]
    const b = journal.roots[i]
    requireMigration(stored?.target === slot.target && stored.slot === slot.slot && b
      && [b.old, b.next, b.parent, b.slot].every(generationValid)
      && !same(b.old, b.next) && [b.old, b.next, b.slot].every(id => id[0] === b.parent[0]),
    'cutover-journal-invalid')
  }
  return journal
}

async function state(slot: Slot, bound: Binding): Promise<'ready' | 'saved' | 'installed'> {
  requireMigration(same(await privateDirectory(slot.slot), bound.slot)
    && same(await directory(path.dirname(slot.target)), bound.parent), 'cutover-parent-changed')
  const [atTarget, atIncoming, atBackup] = await Promise.all(
    [slot.target, incoming(slot), backup(slot)].map(optionalDirectory),
  )
  if (same(atTarget, bound.old) && same(atIncoming, bound.next) && !atBackup) return 'ready'
  if (!atTarget && same(atIncoming, bound.next) && same(atBackup, bound.old)) return 'saved'
  requireMigration(same(atTarget, bound.next) && !atIncoming && same(atBackup, bound.old), 'cutover-generation-ambiguous')
  return 'installed'
}

async function move(slot: Slot, bound: Binding, from: string, to: string, id: Generation, afterRename?: () => Promise<void>): Promise<void> {
  requireMigration(same(await directory(from), id) && !await optionalDirectory(to), 'cutover-generation-ambiguous')
  await rename(from, to)
  await afterRename?.()
  requireMigration(same(await directory(to), id), 'cutover-generation-ambiguous')
  // A rename across sibling directories changes both containing directories.
  await flushDirectory(slot.slot, bound.slot)
  await flushDirectory(path.dirname(slot.target), bound.parent)
}

/** Internal engine: caller must hold the external cutover gate continuously,
 * stop external writers, and verify the incoming data/physical binding before
 * committing. No independently callable product entry point. */
export async function installCutover(
  plan: CutoverPlan, signal: AbortSignal, verifyInstalled: () => Promise<void>,
  beforeMoves: () => Promise<void>, checkpoint: Checkpoint = async () => {}, development = false,
): Promise<void> {
  checkPlan(plan, development)
  const control = await privateDirectory(plan.control)
  const [vault, data] = slots(plan)
  const roots: [Binding, Binding] = await Promise.all([vault, data].map(async slot => {
    const parentPath = path.dirname(slot.target)
    const parent = await privateDirectory(parentPath)
    const slotId = await privateDirectory(slot.slot)
    const old = await directory(slot.target)
    const next = await directory(incoming(slot))
    requireMigration([old, next, slotId].every(id => id[0] === parent[0])
      && !same(old, next) && !await optionalDirectory(backup(slot)), 'cutover-slot-not-local-or-occupied')
    await flushTree(incoming(slot), signal)
    await flushTree(slot.target, signal)
    await flushDirectory(slot.slot, slotId)
    await flushDirectory(parentPath, parent)
    return { old, next, parent, slot: slotId }
  })) as [Binding, Binding]
  // Make the control directory itself durable before it can authorize moves.
  await flushDirectory(path.dirname(plan.control), await privateDirectory(path.dirname(plan.control)))
  const journal: Journal = { version: 1, plan, control, roots }
  signal.throwIfAborted()
  await publish(plan.control, control, JOURNAL, JSON.stringify(journal))
  try {
    await checkpoint('journal')
    await beforeMoves()
    await checkpoint('ready-to-move')
    for (const [i, slot] of slots(plan).entries()) {
      const bound = roots[i]!
      signal.throwIfAborted()
      requireMigration(await state(slot, bound) === 'ready', 'cutover-generation-ambiguous')
      await move(slot, bound, slot.target, backup(slot), bound.old, () => checkpoint(i === 0 ? 'vault-backup-renamed' : 'data-backup-renamed'))
      await checkpoint(i === 0 ? 'vault-backed-up' : 'data-backed-up')
      signal.throwIfAborted()
      await move(slot, bound, incoming(slot), slot.target, bound.next, () => checkpoint(i === 0 ? 'vault-incoming-renamed' : 'data-incoming-renamed'))
      await checkpoint(i === 0 ? 'vault-installed' : 'data-installed')
    }
    signal.throwIfAborted()
    await verifyInstalled()
    signal.throwIfAborted()
    await publish(plan.control, control, COMMIT, '1\n')
    await checkpoint('committed')
  } catch (error) {
    // Recovery intentionally ignores the caller's cancellation after the
    // journal is durable. If recovery is itself blocked, leave it authoritative.
    if (await recoverCutover(plan, undefined, development) !== 'committed') throw error
  }
}

/** Once publication committed, never discard the installed roots; otherwise
 * prefer the proven original pair even when both incoming roots were moved. */
export async function recoverCutover(plan: CutoverPlan, checkpoint: Checkpoint = async () => {}, development = false): Promise<CutoverOutcome> {
  checkPlan(plan, development)
  const journal = await readJournal(plan)
  const committed = await readRecord(plan.control, COMMIT, 2)
  const rolledBack = await readRecord(plan.control, ROLLBACK, 2)
  requireMigration((committed === null || committed === '1\n') && (rolledBack === null || rolledBack === '1\n')
    && !(committed && rolledBack), 'cutover-journal-invalid')
  const pair = slots(plan)
  // Verify both states before touching either one, so ambiguity is not hidden
  // by partial recovery of the other filesystem.
  const states = await Promise.all(pair.map((slot, i) => state(slot, journal.roots[i]!)))
  for (const [i, slot] of pair.entries()) {
    const bound = journal.roots[i]!
    await flushDirectory(slot.slot, bound.slot)
    await flushDirectory(path.dirname(slot.target), bound.parent)
  }
  if (committed || rolledBack) {
    await flushDirectory(plan.control, journal.control)
    requireMigration(states.every(current => current === (committed ? 'installed' : 'ready')), 'cutover-generation-ambiguous')
    return committed ? 'committed' : 'rolled-back'
  }
  for (let i = pair.length - 1; i >= 0; i--) {
    const slot = pair[i]!
    const bound = journal.roots[i]!
    let current = await state(slot, bound)
    if (current === 'installed') {
      await move(slot, bound, slot.target, incoming(slot), bound.next,
        () => checkpoint(i === 0 ? 'vault-incoming-returned' : 'data-incoming-returned'))
      current = await state(slot, bound)
    }
    if (current === 'saved') {
      await move(slot, bound, backup(slot), slot.target, bound.old,
        () => checkpoint(i === 0 ? 'vault-previous-returned' : 'data-previous-returned'))
    }
    requireMigration(await state(slot, bound) === 'ready', 'cutover-generation-ambiguous')
  }
  await publish(plan.control, journal.control, ROLLBACK, '1\n')
  return 'rolled-back'
}
