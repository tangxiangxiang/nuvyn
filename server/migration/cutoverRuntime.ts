import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { migrationControlPath } from '../storageLayout.js'
import {
  acquireInstanceWriterOwnership, acquireVaultWriterOwnership, type VaultWriterOwnership,
} from '../vaultWriterOwnership.js'
import { cutoverPlan, PENDING_CUTOVER } from './cutoverGate.js'
import { clearCutoverGuard, cutoverJournalExists, recoverCutover } from './cutoverJournal.js'
import { requireMigration } from './errors.js'
import { separateRoots } from './inventory.js'

export type RestoreConfiguration = { vault: string; data: string }
export const RESTORE_CONTROL_ENV = 'NUVYN_MIGRATION_RESTORE_CONTROL_DIR'

export async function configuredRestoreControl(roots: RestoreConfiguration, env = process.env, development = false): Promise<string | undefined> {
  const configured = migrationControlPath(env)
  if (!configured) return undefined
  requireMigration((process.platform === 'linux' || development && process.platform === 'darwin') && !!process.getuid?.() && path.resolve(configured) === configured
    && configured !== path.parse(configured).root && await realpath(configured) === configured,
  'cutover-control-invalid')
  const st = await lstat(configured)
  requireMigration(st.isDirectory() && st.uid === process.getuid!() && (st.mode & 0o077) === 0, 'cutover-control-invalid')
  for (const root of [roots.vault, roots.data]) separateRoots(configured, path.resolve(root))
  return configured
}

/** Configured instances take an external lifetime lease before touching either
 * storage tree. Replacement and recovery hold the same lease while offline. */
export async function recoverConfiguredCutover(control: string, roots: RestoreConfiguration, checkpoint?: (step: string) => Promise<void>, development = false) {
  if (!await cutoverJournalExists(control)) return undefined
  const plan = cutoverPlan(control, roots.vault, roots.data)
  const result = await recoverCutover(plan, checkpoint, development)
  // Both file systems have been proven and synchronized, even if removing
  // either guard was interrupted during the previous attempt.
  for (const slot of [plan.vault, plan.data]) await clearCutoverGuard(slot.slot, PENDING_CUTOVER)
  return result
}

export async function acquireRuntimeInstanceWriterOwnership(vault: string, data: string): Promise<VaultWriterOwnership> {
  const control = await configuredRestoreControl({ vault, data })
  const fence = control ? await acquireVaultWriterOwnership(control) : undefined
  try {
    if (control) await recoverConfiguredCutover(control, { vault: path.resolve(vault), data: path.resolve(data) })
    const storage = await acquireInstanceWriterOwnership(vault, data)
    if (!fence) return storage
    let releasing: Promise<boolean> | undefined
    return {
      ...storage,
      release() {
        if (!releasing) {
          releasing = (async () => await storage.release() && await fence.release())()
          void releasing.then(ok => { if (!ok) releasing = undefined }, () => { releasing = undefined })
        }
        return releasing
      },
    }
  } catch (error) {
    await fence?.release()
    throw error
  }
}
