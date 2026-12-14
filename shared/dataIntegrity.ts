import { isManagedDiaryPath } from './diaryProtocol.js'

export const DATA_INTEGRITY_PATH = '/api/data-integrity/inspect'
export const DATA_CLEANUP_PREVIEW_PATH = '/api/data-integrity/cleanup/preview'

export interface HistoricalCleanupPreview {
  protectedCount?: number
  legacyDiaryOnly?: true
  missingNotes: { total: number; items: Array<{
    resource: string; tagCount: number; selection?: string; recoverable?: boolean; legacyDiary?: true
    legacyDiaryProtection?: 'body-present' | 'day-unverified' | 'history-present' | 'references-unverified'
  }> }
  foreignImages: { total: number; items: Array<{
    selection?: string
    vaultKey: string
    resource: string | null
    protection: 'current-registration' | 'current-reference' | 'trash-registration' | 'invalid-registration' | 'review-required' | 'conflict' | 'coverage' | 'physical'
  }> }
  reviewId: string
  page: number
  pageSize: number
  pageCount: number
  complete: boolean
  pairing: 'paired' | 'unpaired' | 'incomplete' | 'mismatched' | 'unverified'
}

export const dataIntegrityDomains = [
  'note', 'attachments', 'diary', 'board', 'ledger', 'system',
] as const

export type DataIntegrityDomain = typeof dataIntegrityDomains[number]
export type DataIntegrityStatus =
  | 'verified'
  | 'missing'
  | 'unregistered'
  | 'mismatched'
  | 'orphaned'
  | 'historical'
  | 'unverified'
  | 'unrecoverable'

export type DataIntegritySeverity = 'critical' | 'missing-data' | 'repairable' | 'cleanup-candidate' | 'informational'

export interface DataIntegrityIssue {
  id: string
  domain: DataIntegrityDomain
  code: string
  status: DataIntegrityStatus
  severity: DataIntegritySeverity
  resource: string
  occurrences: number
}

export function isLegacyDiaryRegistrationIssue(issue: Pick<DataIntegrityIssue, 'domain' | 'code' | 'status' | 'severity' | 'occurrences' | 'resource'>) {
  return issue.domain === 'note' && issue.code === 'document-path-invalid'
    && issue.status === 'mismatched' && issue.severity === 'critical'
    && issue.occurrences === 1 && isManagedDiaryPath(issue.resource)
}

export interface DataIntegrityDomainSummary {
  domain: DataIntegrityDomain
  issueCount: number
  status: 'clean' | 'issues' | 'not-verified'
}

export interface DataIntegrityReport {
  checkedAt: number
  complete: boolean
  truncated: boolean
  domains: DataIntegrityDomainSummary[]
  issues: DataIntegrityIssue[]
}

export const DATA_REPAIR_PLAN_PATH = '/api/data-integrity/repair/plan'
export const DATA_REPAIR_BACKUP_PATH = '/api/data-integrity/repair/backup'

export interface MissingNoteRepairPlan {
  id: string
  issueId: string
  resource: string
  operation: 'restore-missing-note-body'
  expiresAt: number
  impact: { documentRecords: 1; tags: number; body: 'missing' }
  backupRequired: true
  appliesChanges: false
}

export const DATA_REPAIR_CANDIDATES_PATH = '/api/data-integrity/repair/candidates'
export const DATA_REPAIR_APPLY_PATH = '/api/data-integrity/repair/apply'
export const DATA_REPAIR_MAX_BACKUP_BYTES = 1024 * 1024

export interface NoteRepairCandidate {
  source: 'git-history'
  resource: string
  commitSha: string
  capturedAt: number
  sha256: string
  bytes: number
  preview: string
  previewTruncated: boolean
}

export const DATA_REPAIR_ATTACHMENT_PLAN_PATH = '/api/data-integrity/repair/attachment/plan'
export const DATA_REPAIR_ATTACHMENT_BACKUP_PATH = '/api/data-integrity/repair/attachment/backup'
export const DATA_REPAIR_ATTACHMENT_APPLY_PATH = '/api/data-integrity/repair/attachment/apply'

export interface AttachmentRebindPlan {
  id: string
  issueId: string
  resource: string
  resourceId: string
  originalVaultKey: string
  targetVaultKey: string
  mimeType: string
  sha256: string
  bytes: number
  references: number
  expiresAt: number
  operation: 'rebind-note-image'
  backupRequired: true
  appliesChanges: false
}

export const CLEANUP_MAX_ROWS = 2000
export const CLEANUP_PLAN = '/api/data-integrity/cleanup/plan'
export const CLEANUP_BACKUP = '/api/data-integrity/cleanup/backup'
export const CLEANUP_APPLY = '/api/data-integrity/cleanup/apply'
export type CleanupPlan = { id: string; notes: number; legacyDiaryNotes?: number; images: number; expiresAt: number }

export const STORAGE_ENROLLMENT_STATUS = '/api/data-integrity/enrollment/status'
export const STORAGE_ENROLLMENT_BACKUP = '/api/data-integrity/enrollment/backup'
export const STORAGE_ENROLLMENT_APPLY = '/api/data-integrity/enrollment/apply'

export type StorageEnrollmentStatus = {
  state: HistoricalCleanupPreview['pairing']
  origin?: 'new-instance' | 'verified-backup' | 'owner-enrolled'
  available: boolean
  vault: string
  database: string
}
