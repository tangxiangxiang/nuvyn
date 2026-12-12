import { authFetch } from './auth-session'
import { chooseMigrationDestination, saveVerifiedDownload } from './instance-migration'
import { STORAGE_ENROLLMENT_STATUS, STORAGE_ENROLLMENT_BACKUP, STORAGE_ENROLLMENT_APPLY,
  type StorageEnrollmentStatus } from '../../shared/dataIntegrity'

const filename = 'nuvyn-pre-enrollment.nuvyn-enrollment-backup'

async function checked(response: Response) {
  if (response.ok) return response
  const body = await response.json().catch(() => null)
  throw new Error(typeof body?.code === 'string' ? body.code : 'storage-enrollment-failed')
}

export async function readStorageEnrollment(signal: AbortSignal): Promise<StorageEnrollmentStatus> {
  return (await checked(await authFetch(STORAGE_ENROLLMENT_STATUS, { method: 'POST', signal }))).json()
}

export async function downloadEnrollmentBackup(ownerPassword: string, backupPassword: string,
  signal: AbortSignal): Promise<{ id: string; bytes: number }> {
  const destination = await chooseMigrationDestination(filename)
  signal.throwIfAborted()
  const response = await checked(await authFetch(STORAGE_ENROLLMENT_BACKUP, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ownerPassword, backupPassword, confirmed: true, externalWritersPaused: true }),
  }))
  const id = response.headers.get('X-Nuvyn-Enrollment-Id') ?? ''
  const length = response.headers.get('Content-Length') ?? ''
  const bytes = Number(length)
  if (!/^[a-f0-9-]{36}$/.test(id) || !/^\d+$/.test(length)) {
    await response.body?.cancel()
    throw new Error('storage-enrollment-failed')
  }
  await saveVerifiedDownload(response, { filename, bytes }, destination, signal)
  return { id, bytes }
}

export async function enrollOwnerStorage(id: string, ownerPassword: string, backup: File, signal: AbortSignal) {
  await checked(await authFetch(STORAGE_ENROLLMENT_APPLY, {
    method: 'POST', signal, body: backup,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Nuvyn-Enrollment-Id': id,
      'X-Nuvyn-Owner-Password': encodeURIComponent(ownerPassword),
      'X-Nuvyn-Backup-Saved': 'true',
      'X-Nuvyn-Enrollment-Confirmed': 'true',
      'X-Nuvyn-External-Writers-Paused': 'true',
    },
  }))
}
