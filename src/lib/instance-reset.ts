import { MIGRATION_OWNER_RESET_PATH, MIGRATION_RESTORE_STATUS_PATH } from '../../shared/instanceMigration'
import { authFetch } from './auth-session'
import { InstanceMigrationError } from './instance-migration'

export type ResetAvailability = { available: boolean; code?: string }
export type ResetOutcome = 'reset'

export class InstanceResetStorageError extends InstanceMigrationError {
  readonly count: number
  readonly paths: { store: 'vault' | 'data'; path: string }[]

  constructor(code: string, count: number, paths: InstanceResetStorageError['paths']) {
    super(code)
    this.count = count
    this.paths = paths
  }
}

async function checked(response: Response) {
  if (response.ok) return response
  const error = await response.json().catch(() => null)
  const code = typeof error?.code === 'string' ? error.code : 'reset-failed'
  const blocked = error?.blocked
  if (Number.isSafeInteger(blocked?.count) && blocked.count > 0 && Array.isArray(blocked.paths)) {
    const paths = blocked.paths.slice(0, 30).filter((entry: unknown): entry is { store: 'vault' | 'data'; path: string } => {
      if (!entry || typeof entry !== 'object' || !('path' in entry) || !('store' in entry)) return false
      return (entry.store === 'vault' || entry.store === 'data') && typeof entry.path === 'string'
        && entry.path.length <= 1024 && !/[\\:\u0000-\u001f\u007f]/u.test(entry.path)
        && entry.path.split('/').every(part => part && part !== '.' && part !== '..')
    })
    if (paths.length) throw new InstanceResetStorageError(code, blocked.count, paths)
  }
  throw new InstanceMigrationError(code)
}

export async function getInstanceResetStatus(signal: AbortSignal): Promise<ResetAvailability> {
  const status = await (await checked(await authFetch(MIGRATION_OWNER_RESET_PATH, { signal, cache: 'no-store' }))).json()
  return { available: status?.available === true, ...(typeof status?.code === 'string' ? { code: status.code } : {}) }
}

export async function checkResetOutcome(id: string, signal: AbortSignal): Promise<ResetOutcome | undefined> {
  const response = await fetch(MIGRATION_RESTORE_STATUS_PATH, {
    signal, cache: 'no-store', credentials: 'omit', headers: { 'X-Nuvyn-Restore-Id': id },
  })
  if (!response.ok) { await response.body?.cancel().catch(() => {}); return }
  const { result } = await response.json()
  if (result === 'reset') return result
}

export async function prepareInstanceReset(ownerPassword: string, signal: AbortSignal): Promise<string> {
  const response = await checked(await authFetch(MIGRATION_OWNER_RESET_PATH, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ownerPassword, confirmation: 'RESET' }),
  }))
  const result = await response.json()
  if (result?.result !== 'reset-prepared' || typeof result.id !== 'string' || !/^[a-f0-9-]{36}$/.test(result.id)) {
    throw new InstanceMigrationError('reset-failed')
  }
  return result.id
}

export async function activateInstanceReset(id: string, signal: AbortSignal): Promise<void> {
  const response = await authFetch(MIGRATION_OWNER_RESET_PATH, {
    method: 'PUT', signal, headers: { 'Content-Type': 'application/json', 'X-Nuvyn-Reset-Id': id }, body: '{}',
  })
  try {
    await checked(response)
    if (response.status !== 202) throw new InstanceMigrationError('reset-failed')
  } catch (error) {
    if (response.headers.get('X-Nuvyn-Reset-Reservation') !== 'released'
      && error instanceof InstanceMigrationError
      && !['reset-restart-required', 'reset-plan-stale', 'reset-in-progress'].includes(error.code)) {
      await cancelInstanceReset(id).catch(() => {})
    }
    throw error
  }
}

async function cancelInstanceReset(id: string): Promise<void> {
  await checked(await authFetch(MIGRATION_OWNER_RESET_PATH, {
    method: 'PUT', keepalive: true, headers: {
      'Content-Type': 'application/json', 'X-Nuvyn-Reset-Id': id, 'X-Nuvyn-Reset-Cancel': '1',
    }, body: '{}',
  }))
}
