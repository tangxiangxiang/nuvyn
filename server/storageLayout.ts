import path from 'node:path'
import { readCanonicalEnv } from './env.js'
import { NUVYN_MASTER_KEY_FILE_NAME } from './technicalNamespace.js'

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

export function instanceMasterKeyFiles(env: NodeJS.ProcessEnv, cwd = process.cwd()) {
  const managed = resolveManagedStorage(env, cwd)
  const mountKey = path.join(managed?.dataMount ?? path.resolve(cwd, 'data'), NUVYN_MASTER_KEY_FILE_NAME)
  return managed ? {
    primary: path.join(managed.data, NUVYN_MASTER_KEY_FILE_NAME),
    historical: mountKey,
  } : { primary: mountKey }
}

/** Only server-owned, currently configured source roots may opt in. Offline
 * package inputs and private candidates must not infer a key from the cwd. */
export function servingMasterKeySource(roots: { vault: string; data: string }, env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
  const managed = resolveManagedStorage(env, cwd)
  return {
    masterKeyEnv: { NUVYN_MASTER_KEY: env.NUVYN_MASTER_KEY, NUVYN_MASTER_KEY_FILE: env.NUVYN_MASTER_KEY_FILE },
    historicalMasterKeyFile: managed && roots.vault === managed.vault && roots.data === managed.data
      ? instanceMasterKeyFiles(env, cwd).historical : undefined,
  }
}
