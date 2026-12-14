import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { requireMigration } from './errors.js'

import type { CutoverPlan } from './cutoverJournal.js'

export const PENDING_CUTOVER = 'pending'

export function cutoverSlot(target: string): string {
  const name = createHash('sha256').update(path.basename(target)).digest('hex').slice(0, 32)
  return path.join(path.dirname(target), '.nuvyn-restore-' + name)
}

export function cutoverPlan(control: string, vault: string, data: string): CutoverPlan {
  return { control, vault: { target: vault, slot: cutoverSlot(vault) }, data: { target: data, slot: cutoverSlot(data) } }
}

async function optionalRealpath(target: string): Promise<string | undefined> {
  return realpath(target).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
}

/** Even a process started without control-directory configuration must not
 * serve a mixed instance. Do not follow slot symlinks. */
export async function assertNoPendingCutover(target: string): Promise<void> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') return
  const resolved = path.resolve(target)
  const parent = await optionalRealpath(path.dirname(resolved))
  const paths = new Set<string>()
  if (parent) paths.add(path.join(parent, path.basename(resolved)))
  const canonical = await optionalRealpath(resolved)
  if (canonical) paths.add(canonical)
  // Isolated APFS development profiles have fixed ASCII storage names.
  // Block aliases even if the target is absent in the middle of cutover.
  if (process.platform === 'darwin' && parent && /^(vault|data)$/i.test(path.basename(resolved))) {
    paths.add(path.join(parent, path.basename(resolved).toLowerCase()))
  }
  for (const root of paths) {
    const slot = cutoverSlot(root)
    const stat = await lstat(slot).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!stat) continue
    requireMigration(stat.isDirectory(), 'cutover-storage-blocked')
    const pending = await lstat(path.join(slot, PENDING_CUTOVER)).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    requireMigration(!pending, 'cutover-recovery-required')
  }
}
