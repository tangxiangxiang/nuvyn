import { MIGRATION_OWNER_RESET_PATH, MIGRATION_RESTORE_STATUS_PATH } from '../../shared/instanceMigration'
import { authFetch } from './auth-session'
import { chooseMigrationDestination, InstanceMigrationError, saveVerifiedDownload } from './instance-migration'

const filename = 'nuvyn-before-reset.nuvyn'
export type ResetBackup = { id: string; bytes: number }
export type ResetAvailability = { available: boolean; code?: string; mode?: 'development'; storage?: { vault: string; data: string } }
export type ResetOutcome = 'reset' | 'rolled-back' | 'failed'

async function checked(response: Response) {
  if (response.ok) return response
  const error = await response.json().catch(() => null)
  throw new InstanceMigrationError(typeof error?.code === 'string' ? error.code : 'reset-failed')
}

export async function getInstanceResetStatus(signal: AbortSignal): Promise<ResetAvailability> {
  const status = await (await checked(await authFetch(MIGRATION_OWNER_RESET_PATH, { signal, cache: 'no-store' }))).json()
  return { available: status?.available === true, ...(typeof status?.code === 'string' ? { code: status.code } : {}),
    ...(status?.mode === 'development' ? { mode: 'development' } : {}),
    ...(typeof status?.storage?.vault === 'string' && typeof status.storage.data === 'string'
      ? { storage: { vault: status.storage.vault, data: status.storage.data } } : {}) }
}

export async function cancelInstanceReset(id: string): Promise<void> {
  await authFetch(MIGRATION_OWNER_RESET_PATH, { method: 'DELETE', keepalive: true, headers: { 'X-Nuvyn-Reset-Id': id } })
}

export async function downloadResetBackup(ownerPassword: string, packagePassword: string, signal: AbortSignal): Promise<ResetBackup> {
  const destination = await chooseMigrationDestination(filename)
  signal.throwIfAborted()
  const response = await checked(await authFetch(MIGRATION_OWNER_RESET_PATH, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ownerPassword, packagePassword, externalWritersPaused: true }),
  }))
  const id = response.headers.get('X-Nuvyn-Reset-Id') ?? ''
  const length = response.headers.get('Content-Length') ?? ''
  if (!/^[a-f0-9-]{36}$/.test(id) || !/^\d+$/.test(length)) {
    await response.body?.cancel()
    throw new InstanceMigrationError('invalid-download')
  }
  const bytes = Number(length)
  try { await saveVerifiedDownload(response, { filename, bytes }, destination, signal) }
  catch (error) {
    await cancelInstanceReset(id).catch(() => {})
    throw error
  }
  return { id, bytes }
}

export async function confirmInstanceReset(backup: ResetBackup, file: File, ownerPassword: string, signal: AbortSignal) {
  const response = await authFetch(MIGRATION_OWNER_RESET_PATH, {
    method: 'PUT', signal, body: file,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Nuvyn-Reset-Id': backup.id, 'X-Nuvyn-Owner-Password': encodeURIComponent(ownerPassword),
      'X-Nuvyn-Reset-Acknowledged': 'true', 'X-Nuvyn-Reset-Confirmation': 'RESET',
      'X-Nuvyn-Backup-Saved': 'true', 'X-Nuvyn-External-Writers-Paused': 'true',
    },
  })
  if (response.status !== 202) {
    await checked(response)
    throw new InstanceMigrationError('reset-failed')
  }
}

export async function checkResetOutcome(id: string, signal: AbortSignal): Promise<ResetOutcome | undefined> {
  const response = await fetch(MIGRATION_RESTORE_STATUS_PATH, {
    signal, cache: 'no-store', credentials: 'omit', headers: { 'X-Nuvyn-Restore-Id': id },
  })
  if (!response.ok) { await response.body?.cancel().catch(() => {}); return }
  const { result } = await response.json()
  if (result === 'reset' || result === 'rolled-back' || result === 'failed') return result
}

export async function prepareDevelopmentReset(ownerPassword: string, signal: AbortSignal): Promise<string> {
  const response = await checked(await authFetch(MIGRATION_OWNER_RESET_PATH, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ownerPassword, confirmation: 'RESET', externalWritersPaused: true }),
  }))
  const result = await response.json()
  if (result?.result !== 'reset-prepared' || typeof result.id !== 'string' || !/^[a-f0-9-]{36}$/.test(result.id)) {
    throw new InstanceMigrationError('reset-failed')
  }
  return result.id
}

export async function activateDevelopmentReset(id: string, signal: AbortSignal): Promise<void> {
  const response = await checked(await authFetch(MIGRATION_OWNER_RESET_PATH, {
    method: 'PUT', signal, headers: { 'Content-Type': 'application/json', 'X-Nuvyn-Reset-Id': id }, body: '{}',
  }))
  if (response.status !== 202) throw new InstanceMigrationError('reset-failed')
}

export async function cancelDevelopmentReset(id: string): Promise<void> {
  await checked(await authFetch(MIGRATION_OWNER_RESET_PATH, {
    method: 'PUT', keepalive: true, headers: {
      'Content-Type': 'application/json', 'X-Nuvyn-Reset-Id': id, 'X-Nuvyn-Reset-Cancel': '1',
    }, body: '{}',
  }))
}
