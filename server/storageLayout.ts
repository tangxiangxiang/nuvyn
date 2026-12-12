import path from 'node:path'
import { readCanonicalEnv } from './env.js'

export const MANAGED_STORAGE_DIRECTORY = '.nuvyn-instance'
export const MANAGED_MIGRATION_ROOT = '/app/migration'

/** The two paths are selected together. Existing deployments deliberately
 * keep the original paths unless the operator opts into fresh storage. */
export function resolveManagedStorage(env: NodeJS.ProcessEnv, cwd = process.cwd()) {
  const layout = readCanonicalEnv(env, 'NUVYN_STORAGE_LAYOUT')
  if (!layout || layout === 'legacy') return undefined
  if (layout !== 'managed') throw new Error('invalid-storage-layout')
  if (readCanonicalEnv(env, 'VAULT_DIR') || readCanonicalEnv(env, 'NUVYN_E2E_DB_PATH')) {
    throw new Error('managed-storage-path-override-not-supported')
  }
  const vaultMount = path.resolve(cwd, 'src/content')
  const dataMount = path.resolve(cwd, 'data')
  return {
    vaultMount,
    dataMount,
    vault: path.join(vaultMount, MANAGED_STORAGE_DIRECTORY, 'active'),
    data: path.join(dataMount, MANAGED_STORAGE_DIRECTORY, 'active'),
    control: readCanonicalEnv(env, 'NUVYN_MIGRATION_RESTORE_CONTROL_DIR')
      ?? path.join(MANAGED_MIGRATION_ROOT, 'control', 'state'),
  }
}

export function migrationControlPath(env: NodeJS.ProcessEnv) {
  return resolveManagedStorage(env)?.control ?? readCanonicalEnv(env, 'NUVYN_MIGRATION_RESTORE_CONTROL_DIR')
}
