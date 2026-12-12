import { ApiRequestError } from '../apiErrors.js'
import { AiKeyConfigurationError } from '../ai/settings.js'
import { AuthServiceError } from '../auth/service.js'
import { MigrationError } from './errors.js'

export type ExportStage = 'preflight' | 'preparing' | 'quiescing' | 'snapshotting' | 'packaging' | 'encrypting'
  | 'verifying' | 'ready' | 'downloading' | 'cleanup' | 'cancelling'

const SYSTEM = /^(?:EACCES|EPERM|ENOENT|ENOTDIR|ENAMETOOLONG|EEXIST|EIO|EBUSY|ENOSPC|EROFS|EXDEV|ELOOP|ENOTSUP|EOPNOTSUPP|EINVAL|EMFILE|ENFILE|ENOSYS|EPIPE|ECONNRESET|ERR_CRYPTO_[A-Z_]{1,55}|SQLITE_[A-Z_]{1,55})$/
const CLEAN_FRAME = /[/\\](server[/\\](?:migration[/\\][a-zA-Z]+|apiErrors|ai[/\\]settings)\.[cm]?[jt]s|node:[a-zA-Z0-9_/]+):(\d{1,6}):(\d{1,4})/g

/** Never emit exception.message/stack/stdout verbatim: native errors,
 * package parsing and subprocess stderr can contain paths or source data. */
export function exportDiagnostic(jobId: string, stage: ExportStage, failure: unknown) {
  const err = failure as NodeJS.ErrnoException | undefined
  const cause = err?.cause as NodeJS.ErrnoException | undefined
  const system = [err?.code, cause?.code].find(code => typeof code === 'string' && SYSTEM.test(code)) ?? null
  const type = failure instanceof MigrationError ? 'MigrationError'
    : failure instanceof AuthServiceError ? 'AuthServiceError'
      : failure instanceof ApiRequestError ? 'ApiRequestError'
        : failure instanceof AiKeyConfigurationError ? 'AiKeyConfigurationError'
          : system?.startsWith('SQLITE_') ? 'SqliteError'
            : failure instanceof TypeError ? 'TypeError' : failure instanceof SyntaxError ? 'SyntaxError'
              : failure instanceof DOMException ? 'DOMException' : failure instanceof Error ? 'Error' : 'Unknown'
  const known = failure instanceof MigrationError || failure instanceof ApiRequestError
    || failure instanceof AuthServiceError || failure instanceof AiKeyConfigurationError
  const code = known && /^[a-z0-9-]{1,90}$/.test(failure.code) ? failure.code
    : failure instanceof DOMException && failure.name === 'TimeoutError' ? 'migration-timeout'
      : failure instanceof DOMException && failure.name === 'AbortError' ? 'migration-cancelled'
        : system === 'ENOSPC' ? 'insufficient-space'
          : stage === 'preparing' && (system === 'ENOENT' || system === 'ENOTDIR') ? 'migration-workspace-unavailable'
            : system === 'EACCES' || system === 'EPERM' || system === 'EROFS' ? 'migration-permission-denied'
              : system?.startsWith('SQLITE_') ? 'migration-database-failed'
                : system?.startsWith('ERR_CRYPTO_') ? 'migration-crypto-failed'
                  : stage === 'cleanup' ? 'migration-cleanup-failed' : 'migration-export-failed'
  const stack = typeof err?.stack === 'string' ? err.stack.split('\n').slice(1)
    .filter(line => /^\s+at\s/.test(line)).slice(0, 12).flatMap(line =>
      Array.from(line.matchAll(CLEAN_FRAME), ([, file, lineNo, col]) => `${file!.replace(/\\/g, '/')}:${lineNo}:${col}`)).slice(0, 6) : []
  return { jobId, stage, type, code, systemCode: system, message: `Migration export failed during ${stage} (${code}).`, stack }
}

export function reportExportFailure(jobId: string, stage: ExportStage, failure: unknown) {
  const event = exportDiagnostic(jobId, stage, failure)
  console.warn('[nuvyn] migration-export', JSON.stringify(event))
  return event
}
