import { authFetch } from './auth-session'

import {
  MIGRATION_EXPORT_PATH, MIGRATION_PREFLIGHT_PATH, MIGRATION_SETUP_PATH, MIGRATION_OWNER_RESTORE_PATH,
  MIGRATION_SETUP_RESTORE_PATH, MIGRATION_RESTORE_STATUS_PATH, MIGRATION_ENVELOPE_BYTES,
  MIGRATION_MAX_WIRE_BYTES, type MigrationPreflightResponse,
} from '../../shared/instanceMigration'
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

export function chooseMigrationDestination(suggestedName = FILE_NAME): Promise<FileDestination> | undefined {
  const picker = (window as Window & { showSaveFilePicker?: FilePicker }).showSaveFilePicker
  return picker?.call(window, { suggestedName })
}

export async function getMigrationExportEnabled(signal: AbortSignal): Promise<boolean> {
  const response = await authFetch(MIGRATION_EXPORT_PATH, { signal })
  if (!response.ok) throw new InstanceMigrationError('unavailable')
  const status = await response.json()
  if (typeof status?.problem === 'string') throw new InstanceMigrationError(status.problem)
  return status?.enabled === true
}

export async function preflightMigrationExport(signal: AbortSignal): Promise<MigrationPreflightResponse> {
  const response = await authFetch(MIGRATION_PREFLIGHT_PATH, { method: 'POST', signal, cache: 'no-store' })
  if (!response.ok) throw new InstanceMigrationError(await errorCode(response))
  const result = await response.json()
  if (!result || !result.report || !Array.isArray(result.report.issues)
    || typeof result.completeExportAvailable !== 'boolean' || typeof result.partialExportAvailable !== 'boolean'
    || !Array.isArray(result.partialIssueIds) || !result.partialIssueIds.every((id: unknown) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id))
    || typeof result.migrationWorkspaceAvailable !== 'boolean'
    || !Number.isSafeInteger(result.estimatedRequiredBytes) || !Number.isSafeInteger(result.availableBytes)) {
    throw new InstanceMigrationError('invalid-preflight')
  }
  return result as MigrationPreflightResponse
}

async function errorCode(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null)
  return typeof payload?.code === 'string' ? payload.code : 'unavailable'
}

export type PreparedMigrationExport = { jobId: string; bytes: number; filename: string }
type ExportCredentials = {
  ownerPassword: string
  packagePassword: string
  externalWritersPaused: true
  exportMode: 'complete' | 'partial'
  confirmedPartialIssueIds?: readonly string[]
}

function validExportBytes(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > MIGRATION_ENVELOPE_BYTES && value <= MIGRATION_MAX_WIRE_BYTES
}

export async function prepareMigrationExport(credentials: ExportCredentials, signal: AbortSignal): Promise<PreparedMigrationExport> {
  const response = await authFetch(MIGRATION_EXPORT_PATH, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-Nuvyn-Export-Mode': 'prepare' },
    body: JSON.stringify(credentials),
  })
  if (!response.ok) throw new InstanceMigrationError(await errorCode(response))
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
    await response.body?.cancel()
    throw new InstanceMigrationError('invalid-download')
  }
  const payload = await response.json()
  if (typeof payload?.jobId !== 'string' || !/^[a-f0-9-]{36}$/.test(payload.jobId) || !validExportBytes(payload.bytes)
    || typeof payload.filename !== 'string' || !/^nuvyn-instance-[0-9TZ-]+(?:-partial)?\.nuvyn$/.test(payload.filename)) {
    throw new InstanceMigrationError('invalid-download')
  }
  return { jobId: payload.jobId, bytes: payload.bytes, filename: payload.filename }
}

export async function cancelPreparedMigrationExport(job: PreparedMigrationExport): Promise<void> {
  await authFetch(MIGRATION_EXPORT_PATH, { method: 'DELETE', keepalive: true, headers: { 'X-Nuvyn-Export-Id': job.jobId } })
}

export async function downloadPreparedMigrationExport(
  job: PreparedMigrationExport, destination: FileDestination | undefined, signal: AbortSignal,
): Promise<void> {
  if (!validExportBytes(job.bytes)) throw new InstanceMigrationError('invalid-download')
  if (!destination && job.bytes > MAX_BUFFERED_DOWNLOAD) throw new InstanceMigrationError('download-too-large')
  const response = await authFetch(MIGRATION_EXPORT_PATH, { signal, headers: { 'X-Nuvyn-Export-Id': job.jobId } })
  await saveVerifiedDownload(response, job, destination, signal)
}

/** Enforce the same response and byte-count contract for a verified backup. */
export async function saveVerifiedDownload(response: Response, job: Pick<PreparedMigrationExport, 'bytes' | 'filename'>,
  destination: FileDestination | undefined, signal: AbortSignal): Promise<void> {
  if (response.status !== 200) {
    if (!response.ok) throw new InstanceMigrationError(await errorCode(response))
    await response.body?.cancel()
    throw new InstanceMigrationError('invalid-download')
  }

  const body = response.body
  if (!body) throw new InstanceMigrationError('invalid-download')
  const length = response.headers.get('Content-Length')
  if (!validExportBytes(job.bytes) || !destination && job.bytes > MAX_BUFFERED_DOWNLOAD) {
    await body.cancel()
    throw new InstanceMigrationError(validExportBytes(job.bytes) ? 'download-too-large' : 'invalid-download')
  }
  if (!/^application\/octet-stream(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')
    || (length !== null && (!/^\d+$/.test(length) || Number(length) !== job.bytes))) {
    await body.cancel()
    throw new InstanceMigrationError('invalid-download')
  }

  let counted = 0
  // Do not close/commit a FileSystemWritableFileStream until the same size
  // check used by the fallback succeeds. pipeTo aborts it on any error.
  const meter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      counted += chunk.byteLength
      if (counted > job.bytes) throw new InstanceMigrationError('invalid-download')
      controller.enqueue(chunk)
    },
    flush() {
      if (!counted || counted !== job.bytes) throw new InstanceMigrationError('invalid-download')
    },
  })
  const parts: ArrayBuffer[] = []
  let writable: WritableStream<Uint8Array> | undefined
  try {
    signal.throwIfAborted()
    writable = destination ? await destination.createWritable() : new WritableStream<Uint8Array>({
      write(chunk) { parts.push(Uint8Array.from(chunk).buffer) },
    })
    // The transform's failure propagates to both the response and the
    // writable, including an incomplete stream flushed at EOF.
    await body.pipeThrough(meter, { signal }).pipeTo(writable, { signal })
  } catch (error) {
    await writable?.abort(error).catch(() => {})
    if (!body.locked) await body.cancel().catch(() => {})
    throw error
  }
  signal.throwIfAborted()
  if (destination) return
  const url = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = job.filename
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
    case 'migration-job-not-found': return 'migration.download_expired' as const
    case 'migration-preflight-stale': case 'migration-preflight-changed': return 'migration.preflight_changed' as const
    case 'migration-preflight-failed': case 'invalid-preflight': return 'migration.preflight_failed' as const
    case 'migration-integrity-blocked': case 'migration-integrity-scan-incomplete': return 'migration.integrity_blocked' as const
    case 'migration-partial-confirmation-required': return 'migration.partial_confirmation_required' as const
    case 'partial-package-not-restorable': case 'partial-integrity-manifest-mismatch': return 'migration.partial_package_not_restorable' as const
    case 'data-integrity-busy': case 'instance-maintenance-busy': return 'migration.preflight_busy' as const
    case 'storage-pairing-required': case 'storage-pairing-incomplete': case 'storage-pairing-unverified': case 'storage-pairing-mismatched': case 'storage-pairing-package-mismatch': return 'migration.pairing_blocked' as const
    case 'invalid-download': return 'migration.download_invalid' as const
    case 'overlapping-storage': return 'migration.workspace_overlap' as const
    case 'migration-workspace-unavailable': case 'unsafe-online-workspace': case 'invalid-directory': return 'migration.workspace_failed' as const
    case 'migration-permission-denied': return 'migration.permission_failed' as const
    case 'migration-database-failed': case 'database-integrity-failed': case 'database-foreign-key-failed': return 'migration.database_failed' as const
    case 'master-key-invalid': case 'master-key-file-unreadable': case 'master-key-unavailable-or-mismatched':
      return 'migration.export_key' as const
    case 'git-history-not-self-contained': case 'invalid-history-vault-id': return 'migration.export_history' as const
    case 'migration-crypto-failed': return 'migration.export_crypto' as const
    case 'migration-timeout': return 'migration.export_timeout' as const
    case 'insufficient-space': return 'migration.restore_space' as const
    case 'source-changed': case 'instance-drain-timeout': return 'migration.source_busy' as const
    default: return 'migration.export_failed' as const
  }
}


export type PartialPackageIntegrity = { issues: Array<{ domain: string; code: string; resource: string }> }
export type PackageVerification = { completeness: 'complete' | 'partial'; pairing?: 'paired' | 'unpaired'; integrity?: PartialPackageIntegrity }

function packageVerification(value: any): PackageVerification {
  const pairing = value?.pairing === 'paired' ? 'paired' as const : value?.pairing === 'unpaired' ? 'unpaired' as const : undefined
  const pairStatus = pairing ? { pairing } : {}
  if (value?.completeness === 'complete') return { completeness: 'complete', ...pairStatus }
  if (value?.completeness !== 'partial' || !value.integrity || !Array.isArray(value.integrity.issues)
    || !value.integrity.issues.every((issue: any) => issue && typeof issue.domain === 'string'
      && typeof issue.code === 'string' && typeof issue.resource === 'string')) {
    throw new InstanceMigrationError('invalid-package-review')
  }
  return { completeness: 'partial', ...pairStatus, integrity: value.integrity as PartialPackageIntegrity }
}

export async function checkSetupPackage(file: File, bootstrapToken: string, packagePassword: string, signal: AbortSignal): Promise<PackageVerification> {
  const response = await fetch(MIGRATION_SETUP_PATH, {
    method: 'POST', credentials: 'omit', signal, body: file,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Nuvyn-Setup-Token': encodeURIComponent(bootstrapToken),
      'X-Nuvyn-Package-Password': encodeURIComponent(packagePassword),
    },
  })
  if (!response.ok) throw new InstanceMigrationError(await errorCode(response))
  const result = await response.json()
  if (result.result !== 'package-verified') throw new InstanceMigrationError('unavailable')
  return packageVerification(result)
}

export type RestoreReview = PackageVerification & { inPlace?: boolean; id: string; snapshotAt: string; schemaVersion: number }
type RestoreOutcome = 'restored' | 'rolled-back' | 'failed'
type RestoreMode = { setupToken: string } | { setupToken?: undefined }

function restorePath(mode: RestoreMode) {
  return mode.setupToken === undefined ? MIGRATION_OWNER_RESTORE_PATH : MIGRATION_SETUP_RESTORE_PATH
}

async function restoreRequest(mode: RestoreMode, init: RequestInit) {
  const headers = new Headers(init.headers)
  if (mode.setupToken === undefined) return authFetch(restorePath(mode), { ...init, headers })
  if (init.method && init.method !== 'GET') headers.set('X-Nuvyn-Setup-Token', encodeURIComponent(mode.setupToken))
  return fetch(restorePath(mode), { ...init, headers, credentials: mode.setupToken ? 'omit' : 'same-origin' })
}

export async function getBrowserRestoreAvailability(mode: RestoreMode, signal: AbortSignal) {
  const response = await restoreRequest(mode, { signal })
  if (!response.ok) throw new InstanceMigrationError(await errorCode(response))
  const result = await response.json()
  return { enabled: result.enabled === true, retainedRollback: result.retainedRollback === true }
}

export async function prepareBrowserRestore(mode: RestoreMode, file: File, password: string, signal: AbortSignal): Promise<RestoreReview> {
  const response = await restoreRequest(mode, { method: 'POST', signal, body: file, headers: {
    'Content-Type': 'application/octet-stream', 'X-Nuvyn-Package-Password': encodeURIComponent(password),
  } })
  if (!response.ok) throw new InstanceMigrationError(await errorCode(response))
  const review = await response.json()
  if (review.result !== 'package-verified' || typeof review.id !== 'string'
    || !Number.isFinite(Date.parse(review.snapshotAt)) || !Number.isInteger(review.schemaVersion)) throw new InstanceMigrationError('unavailable')
  return { ...packageVerification(review), ...(review.inPlace === true ? { inPlace: true } : {}), id: review.id, snapshotAt: review.snapshotAt, schemaVersion: review.schemaVersion }
}

export async function confirmRestore(mode: RestoreMode, id: string, ownerPassword: string, signal: AbortSignal): Promise<void> {
  const response = await restoreRequest(mode, { method: 'PUT', signal, headers: {
    'Content-Type': 'application/json', 'X-Nuvyn-Restore-Id': id,
  }, body: JSON.stringify({ ownerPassword, confirmReplacement: true, externalWritersPaused: true }) })
  if (response.status !== 202) throw new InstanceMigrationError(await errorCode(response))
}

export async function cancelRestore(mode: RestoreMode, id: string): Promise<void> {
  await restoreRequest(mode, { method: 'DELETE', keepalive: true, headers: { 'X-Nuvyn-Restore-Id': id } })
}

export async function readRestoreStatus(id: string, signal: AbortSignal): Promise<RestoreOutcome | undefined> {
  const response = await fetch(MIGRATION_RESTORE_STATUS_PATH, {
    signal, cache: 'no-store', credentials: 'omit', headers: { 'X-Nuvyn-Restore-Id': id },
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    return
  }
  const { result } = await response.json()
  if (result === 'restored' || result === 'rolled-back' || result === 'failed') return result
}
