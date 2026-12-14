import { MIGRATION_OWNER_RESET_PATH, MIGRATION_RESTORE_STATUS_PATH } from '../../shared/instanceMigration'
import { authFetch } from './auth-session'
import { InstanceMigrationError } from './instance-migration'

export type ResetAvailability = { available: boolean; code?: string }
export type ResetOutcome = 'reset'

async function checked(response: Response) {
  if (response.ok) return response
  const error = await response.json().catch(() => null)
  throw new InstanceMigrationError(typeof error?.code === 'string' ? error.code : 'reset-failed')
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
