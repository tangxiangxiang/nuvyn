import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { link, lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import { requireMigration } from '../migration/errors.js'
import { verifyWindowsResetDirectory } from './windowsControl.js'
import { resetControlPath } from './paths.js'
import { syncResetDirectory } from './sync.js'

const secretName = 'handoff.key'
export const RESET_HANDOFF_TTL = 60 * 60_000

/** Only called for the native server-owned storage, never with a path from
 * an HTTP request. The key derives short-lived scope proofs, not auth keys. */
export async function prepareResetControl(data: string) {
  const control = resetControlPath(data)
  const state = await lstat(path.dirname(control))
  requireMigration(state.isDirectory() && await realpath(path.dirname(control)) === path.dirname(control), 'reset-control-unverified')
  try {
    await mkdir(control, { mode: 0o700 })
    await syncResetDirectory(path.dirname(control))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  // An interrupted preparation may have created the directory but never
  // installed its private ACL. Recover only an empty control directory.
  // The Windows helper independently rechecks ownership, path and emptiness.
  if (process.platform === 'win32') {
    const state = await lstat(control, { bigint: true })
    requireMigration(state.isDirectory() && await realpath(control) === control, 'reset-control-unverified')
    if ((await readdir(control)).length === 0) await verifyWindowsResetDirectory(control, true)
    const after = await lstat(control, { bigint: true })
    requireMigration(after.isDirectory() && after.dev === state.dev && after.ino === state.ino
      && after.birthtimeNs === state.birthtimeNs, 'reset-control-unverified')
  }
  await verifyResetControl(control)
  await loadSecret(control, true).then(secret => secret.fill(0))
  return control
}

export async function verifyResetControl(control: string) {
  const stat = await lstat(control)
  requireMigration(stat.isDirectory() && await realpath(control) === control, 'reset-control-unverified')
  if (process.platform === 'win32') await verifyWindowsResetDirectory(control)
  else requireMigration(stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0, 'reset-control-unverified')
}

async function loadSecret(control: string, create = false) {
  const filename = path.join(control, secretName)
  const existing = await lstat(filename).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!existing && create) {
    const journal = await lstat(path.join(control, 'instance-reset.sqlite')).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    requireMigration(!journal, 'reset-control-key-unavailable')
    const staged = path.join(control, 'key-' + randomUUID())
    const key = randomBytes(32)
    const handle = await open(staged, 'wx', 0o600)
    try { await handle.writeFile(key); await handle.sync() }
    finally { key.fill(0); await handle.close() }
    try {
      await link(staged, filename)
      await syncResetDirectory(control)
    } finally { await unlink(staged) }
    return loadSecret(control)
  }
  requireMigration(existing?.isFile() && existing.size === 32 && await realpath(filename) === filename,
    'reset-control-key-unavailable')
  const fd = await open(filename, 'r')
  try {
    const stat = await fd.stat()
    requireMigration(existing && stat.isFile() && stat.dev === existing.dev && stat.ino === existing.ino
      && stat.size === 32 && (process.platform === 'win32' || stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0),
    'reset-control-key-unverified')
    const secret = Buffer.alloc(32)
    requireMigration((await fd.read(secret, 0, 32, 0)).bytesRead === 32, 'reset-control-key-unverified')
    return secret
  } finally { await fd.close() }
}

export async function deriveResetCapability(control: string, id: string, purpose: 'receipt' | 'setup' | 'restore-workspace') {
  await verifyResetControl(control)
  const secret = await loadSecret(control)
  try { return createHmac('sha256', secret).update(JSON.stringify(['nuvyn-in-place-reset-1', purpose, id])).digest('base64url') }
  finally { secret.fill(0) }
}

export function matchesResetCapability(expected: string, actual: string | undefined) {
  return typeof actual === 'string' && actual.length === 43 && /^[A-Za-z0-9_-]+$/.test(actual)
    && timingSafeEqual(Buffer.from(expected), Buffer.from(actual))
}
