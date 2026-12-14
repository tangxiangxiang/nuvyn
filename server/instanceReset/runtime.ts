import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { readCanonicalEnv } from '../env.js'
import { DB_NAME } from '../migration/database.js'
import { requireMigration } from '../migration/errors.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { materializeResetAuthorization } from './authorization.js'
import { deriveResetCapability } from './control.js'
import { openResetJournal } from './journal.js'
import { recoverInPlaceReset } from './offline.js'
import { resetControlPath } from './paths.js'
import { syncResetDirectory } from './sync.js'

export type ResetRuntimeScope = { vault: string; data: string; checkout: string; env: NodeJS.ProcessEnv }

export function developmentResetRuntimeScope(checkout: string, env: NodeJS.ProcessEnv): ResetRuntimeScope | undefined {
  const database = path.resolve(checkout, readCanonicalEnv(env, 'NUVYN_E2E_DB_PATH') ?? path.join('data', DB_NAME))
  if (path.basename(database) !== DB_NAME) return
  return { checkout, env, data: path.dirname(database),
    vault: path.resolve(checkout, readCanonicalEnv(env, 'VAULT_DIR') ?? 'src/content') }
}

async function optionalControl(data: string) {
  const control = resetControlPath(data)
  const state = await lstat(control).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!state) return
  requireMigration(state.isDirectory() && await realpath(control) === control, 'reset-control-unverified')
  return control
}

/** Last-chance startup fence even when Vite is launched without its parent. */
export async function refuseIncompleteInPlaceReset(data: string) {
  const control = await optionalControl(data)
  if (!control) return
  const journal = await openResetJournal(control)
  if (!journal) return
  try {
    const value = journal.read()
    requireMigration(!value || value.phase === 'completed', 'reset-forward-recovery-required')
  } finally { journal.close() }
}

/** Call before any normal business DB is opened, while no app child exists.
 * Do not prepare or initialize directories for a normal fresh dev startup. */
export async function recoverResetForLauncher(scope: ResetRuntimeScope, signal: AbortSignal, interrupt?: (point: string) => Promise<void>) {
  const control = await optionalControl(scope.data)
  if (!control) return
  for (const directory of [scope.vault, scope.data]) requireMigration((await lstat(directory)).isDirectory()
    && await realpath(directory) === directory, 'reset-storage-identity-changed')
  const leases = await acquireInstanceWriterOwnership(scope.vault, scope.data)
  try {
    const state = await materializeResetAuthorization(scope, signal)
    if (!state) return
    const token = await deriveResetCapability(control, state.id, 'setup')
    const result = await recoverInPlaceReset({ ...scope, control, tokenFor: id => {
      requireMigration(id === state.id, 'reset-intent-invalid')
      return token
    }, sync: syncResetDirectory }, signal, interrupt)
    requireMigration(result?.phase === 'completed', 'reset-forward-recovery-required')
    return { id: result.id, token }
  } finally { requireMigration(await leases.release(), 'source-ownership-release-failed') }
}
