import type { DataIntegrityReport } from './dataIntegrity.js'

export const MIGRATION_SETUP_PATH = '/api/migration/setup-package'
export const MIGRATION_EXPORT_PATH = '/api/migration/exports'
export const MIGRATION_PREFLIGHT_PATH = '/api/migration/preflight'
export const MIGRATION_SETUP_RESTORE_PATH = '/api/migration/setup-restore'
export const MIGRATION_OWNER_RESTORE_PATH = '/api/migration/restore'
export const MIGRATION_RESTORE_STATUS_PATH = '/api/migration/restore-status'
export const MIGRATION_OWNER_RESET_PATH = '/api/migration/reset'
// Presentation-only marker in the local development HTML shell.
export const RESET_SETUP_LOCAL_RECOVERY_META = 'nuvyn-reset-setup-local-recovery'
export const MIGRATION_MAX_PAYLOAD_BYTES = 16 * 1024 ** 3
export const MIGRATION_ENVELOPE_BYTES = 52
export const MIGRATION_MAX_WIRE_BYTES = MIGRATION_MAX_PAYLOAD_BYTES + MIGRATION_ENVELOPE_BYTES

export interface MigrationPreflightResponse {
  report: DataIntegrityReport
  pairing?: 'paired' | 'unpaired' | 'incomplete' | 'unverified' | 'mismatched'
  completeExportAvailable: boolean
  partialExportAvailable: boolean
  partialIssueIds: string[]
  migrationWorkspaceAvailable: boolean
  estimatedRequiredBytes: number
  availableBytes: number
}
