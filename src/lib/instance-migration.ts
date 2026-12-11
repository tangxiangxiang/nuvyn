import { authFetch } from './auth-session'

import { MIGRATION_EXPORT_PATH, MIGRATION_SETUP_PATH } from '../../shared/instanceMigration'
const MAX_BUFFERED_DOWNLOAD = 64 * 1024 * 1024
const FILE_NAME = 'nuvyn-instance.nuvyn'

export class InstanceMigrationError extends Error {
  readonly code: string

  constructor(code: string) {
    super(code)
    this.code = code
  }
}

type FileDestination = { createWritable(): Promise<WritableStream<Uint8Array>> }
type FilePicker = (options: { suggestedName: string }) => Promise<FileDestination>

export function chooseMigrationDestination(): Promise<FileDestination> | undefined {
  const picker = (window as Window & { showSaveFilePicker?: FilePicker }).showSaveFilePicker
  return picker?.call(window, { suggestedName: FILE_NAME })
}

export async function getMigrationExportEnabled(signal: AbortSignal): Promise<boolean> {
  const response = await authFetch(MIGRATION_EXPORT_PATH, { signal })
  if (!response.ok) throw new InstanceMigrationError('unavailable')
  return (await response.json()).enabled === true
}

async function errorCode(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null)
  return typeof payload?.code === 'string' ? payload.code : 'unavailable'
}

export async function downloadMigrationExport(
  credentials: { ownerPassword: string; packagePassword: string; externalWritersPaused: true },
  destination: FileDestination | undefined,
  signal: AbortSignal,
): Promise<void> {
  const response = await authFetch(MIGRATION_EXPORT_PATH, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(credentials),
  })
  if (!response.ok) throw new InstanceMigrationError(await errorCode(response))
  if (!response.body) throw new InstanceMigrationError('unavailable')
  if (destination) {
    try {
      signal.throwIfAborted()
      await response.body.pipeTo(await destination.createWritable(), { signal })
    } catch (error) {
      if (!response.body.locked) await response.body.cancel().catch(() => {})
      throw error
    }
    return
  }

  // The fallback is bounded even if a proxy strips or misreports Content-Length.
  const header = response.headers.get('Content-Length')
  const size = Number(header)
  if (header !== null && (!Number.isSafeInteger(size) || size <= 0 || size > MAX_BUFFERED_DOWNLOAD)) {
    await response.body.cancel()
    throw new InstanceMigrationError('download-too-large')
  }
  const reader = response.body.getReader()
  const parts: ArrayBuffer[] = []
  let counted = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      counted += value.byteLength
      if (counted > MAX_BUFFERED_DOWNLOAD) throw new InstanceMigrationError('download-too-large')
      parts.push(Uint8Array.from(value).buffer)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally { reader.releaseLock() }
  signal.throwIfAborted()
  if (!counted || (header !== null && size !== counted)) throw new InstanceMigrationError('unavailable')
  const url = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = FILE_NAME
    link.click()
  } finally { window.setTimeout(() => URL.revokeObjectURL(url), 30_000) }
}

export function migrationExportErrorKey(error: unknown) {
  const code = error instanceof InstanceMigrationError ? error.code : ''
  switch (code) {
    case 'invalid-credentials': return 'migration.owner_invalid' as const
    case 'auth-rate-limited': return 'auth.rate_limited_generic' as const
    case 'download-too-large': return 'migration.download_too_large' as const
    case 'migration-job-busy': return 'migration.busy' as const
    default: return 'migration.export_failed' as const
  }
}


export async function checkSetupPackage(file: File, bootstrapToken: string, packagePassword: string, signal: AbortSignal) {
  const response = await fetch(MIGRATION_SETUP_PATH, {
    method: 'POST', credentials: 'omit', signal, body: file,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Nuvyn-Setup-Token': encodeURIComponent(bootstrapToken),
      'X-Nuvyn-Package-Password': encodeURIComponent(packagePassword),
    },
  })
  if (!response.ok) throw new InstanceMigrationError(await errorCode(response))
  if ((await response.json()).result !== 'package-verified') throw new InstanceMigrationError('unavailable')
}
