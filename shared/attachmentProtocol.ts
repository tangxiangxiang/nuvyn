/** Attachment Manager contracts shared by the server and browser. */

export const ATTACHMENT_SOURCES = [
  'board-asset',
  'vault-file',
  'board-material',
] as const

export const ATTACHMENT_WORKSPACES = ['note', 'board'] as const
export const ATTACHMENT_SORTS = ['name', 'created', 'modified', 'size'] as const
export type AttachmentWorkspace = typeof ATTACHMENT_WORKSPACES[number]
export type AttachmentSort = typeof ATTACHMENT_SORTS[number]
export type AttachmentSource = typeof ATTACHMENT_SOURCES[number]
export type AttachmentResourceType = 'image' | 'file' | 'material'
export type AttachmentReferenceStatus = 'referenced' | 'unreferenced' | 'unknown'

export type AttachmentReferenceKind =
  | 'note-image'
  | 'note-snippet'
  | 'note-include'
  | 'board-scene'
  | 'board-thumbnail'
  | 'board-embed'
  | 'project-attachment'

export type AttachmentReferenceRelation = 'direct' | 'indirect'

export interface AttachmentReferenceVia {
  kind: 'include' | 'board'
  id: string
  title: string | null
}

export interface AttachmentReference {
  owner: {
    kind: 'note' | 'board' | 'project'
    id: string
    title: string | null
  }
  kind: AttachmentReferenceKind
  relation: AttachmentReferenceRelation
  /** The Note that contains the actual image, snippet, include, or Board embed. */
  sourcePath?: string
  /** One-based source line when it can be established from Markdown tokens. */
  line?: number
  via?: AttachmentReferenceVia[]
  target: {
    kind: 'vault-file' | 'asset' | 'board'
    id: string
  }
  navigable: boolean
}

export type AttachmentCoverage = 'complete' | 'partial' | 'unknown' | 'not-checked' | 'restricted'

export interface AttachmentReferenceCoverage {
  currentNotes: 'complete' | 'partial' | 'unknown'
  boardReferences: 'complete' | 'partial' | 'unknown'
  historicalVersions: 'not-checked'
  unsavedDrafts: 'not-checked'
  protectedDiary: 'restricted'
  boardCheckpoints: 'not-checked'
  externalChanges: 'not-checked'
}

export type AttachmentReferenceDiagnosticCode =
  | 'directory-unavailable' | 'directory-changed' | 'scan-limit' | 'note-read' | 'note-changed'
  | 'pending-import' | 'note-parse' | 'source-mapping'
  | 'include-unavailable' | 'snippet-unavailable' | 'image-unverifiable'
  | 'image-missing' | 'board-missing' | 'board-index-unavailable' | 'board-orphan-reference'
  | 'refresh-failed'

export interface AttachmentReferenceDiagnostic {
  code: AttachmentReferenceDiagnosticCode
  count: number
  blocking: boolean
  sample: Array<{ note?: string; resource?: string }>
}

export interface AttachmentReferenceIndexStatus {
  state: 'pending' | 'building' | 'ready' | 'partial' | 'stale' | 'failed'
  complete: boolean | null
  noteCount: number
  refreshedAt: number | null
  snapshotId: string | null
  coverage: AttachmentReferenceCoverage
  diagnostics?: AttachmentReferenceDiagnostic[]
}

export interface AttachmentReferenceQuery {
  resource: AttachmentResourceKey
  offset?: number
  limit?: number
}

export interface AttachmentReferencePage {
  resource: AttachmentResourceKey
  references: AttachmentReference[]
  referenceCount: number
  ownerCount: number
  offset: number
  limit: number
  nextOffset: number | null
  currentFinding: 'in-use' | 'no-current-reference' | 'unknown'
  /** True when this is a retained last-good snapshot that has not been revalidated. */
  stale: boolean
  coverage: AttachmentReferenceCoverage
  snapshotId: string | null
  checkedAt: number
}

export type AttachmentStorageBlockReason =
  | 'identity-changed'
  | 'storage-read-only'
  | 'storage-permission'
  | 'storage-cross-device'
  | 'storage-sync-unsupported'
  | 'trash-operation-pending'
  | 'storage-unavailable'

export interface AttachmentCleanupPreview {
  resource: AttachmentResourceKey
  currentFinding: 'in-use' | 'no-current-reference' | 'unknown'
  riskLevel: 'known-use' | 'review-required' | 'unverified'
  referenceCount: number
  ownerCount: number
  stale: boolean
  coverage: AttachmentReferenceCoverage
  riskReasons: Array<
    | 'current-references-found'
    | 'current-scan-incomplete'
    | 'historical-versions-not-checked'
    | 'draft-recovery-not-checked'
    | 'unsaved-editor-state-not-observable'
    | 'protected-diary-restricted'
    | 'board-checkpoints-not-checked'
    | 'external-changes-not-checked'
    | 'board-material-usage-unknown'
  >
  deletionAllowed: false
  quarantineAllowed?: boolean
  quarantineToken?: string
  /** Opaque verified generation retained across attachment preflights in a batch. */
  quarantineGeneration?: string
  quarantineReason?: 'unsupported' | 'in-use' | 'identity-unverified' | 'index-unverified' | 'index-refresh-failed' | AttachmentStorageBlockReason
  snapshotId: string | null
  checkedAt: number
}

export type AttachmentResourceKey =
  | { kind: 'asset'; id: string }
  | { kind: 'vault-file'; path: string }
  | { kind: 'board-material'; id: string }

export interface ManagedAttachment {
  key: AttachmentResourceKey
  source: AttachmentSource
  type: AttachmentResourceType
  displayName: string | null
  mimeType: string | null
  byteSize: number | null
  createdAt: number | null
  modifiedAt: number | null
  referenceStatus: AttachmentReferenceStatus
  /** A count from the existing Board reference table, not a deletion proof. */
  knownReferenceCount?: number
  /** Count of verified direct and indirect relationships in the current snapshot. */
  referenceCount?: number
  /** Number of distinct Note and Board owners in the current snapshot. */
  ownerCount?: number
  archived?: boolean
  /** Catalog hint from durable Bundle project-image registration; not deletion permission. */
  bundleImage?: true
}

export interface AttachmentSourceStatus {
  state: 'pending' | 'ready' | 'failed'
  itemCount: number
  errorCode?: 'source-unavailable' | 'scan-limited'
}

export interface AttachmentIndexStatus {
  ready: boolean
  refreshing: boolean
  complete: boolean | null
  refreshedAt: number | null
  sources: Record<AttachmentSource, AttachmentSourceStatus>
}

export interface AttachmentSourceSummary {
  count: number
  knownBytes: number
}

export interface AttachmentSummary {
  /** Active resources visible in the library, before search/workspace filters. */
  total: number
  /** Known bytes for those visible resources, not total instance storage. */
  knownBytes: number
  unknownByteSizeCount: number
  unknownReferenceCount: number
  sources: Record<AttachmentSource, AttachmentSourceSummary>
  complete: boolean
}

export interface AttachmentPage {
  items: ManagedAttachment[]
  total: number
  offset: number
  limit: number
  summary: AttachmentSummary
  indexStatus: AttachmentIndexStatus
  /** Whether cross-workspace Note links could be classified from the current index. */
  noteLinksComplete?: boolean
}

export interface AttachmentListQuery {
  search?: string
  workspace?: AttachmentWorkspace
  sort?: AttachmentSort
  type?: AttachmentResourceType
  source?: AttachmentSource
  referenceStatus?: AttachmentReferenceStatus
  offset?: number
  limit?: number
}

export type AttachmentAuditOperation =
  | 'attachment-quarantine'
  | 'attachment-restore'
  | 'attachment-purge'
  | 'attachment-manager-upload'
  | 'note-import-from-board-asset'
  | 'board-import-from-vault-image'
  | 'board-reuse-asset'

export const ATTACHMENT_TRASH_EMPTY_PREVIEW_PATH = '/api/attachments/trash/empty-preview'
export const ATTACHMENT_TRASH_EMPTY_PATH = '/api/attachments/trash/empty'

export interface AttachmentTrashEmptyPreview {
  token: string
  count: number
  readyCount: number
}

export interface AttachmentTrashEmptyResult {
  deleted: number
  retained: number
  skipped: number
  failed: number
  pending: number
}

/** Counts are cumulative; repeating a completed batch never adds to them. */
export interface AttachmentTrashEmptyBatch extends AttachmentTrashEmptyResult {
  nextBatch: number | null
  remaining: number
}

export const ATTACHMENT_TRASH_PURGE_PATH = '/api/attachments/trash/purge'
export const BOARD_ATTACHMENT_QUARANTINE_PATH = '/api/attachments/board-quarantine'

export interface AttachmentTrashItem {
  kind?: 'board-asset'
  id: string
  path: string
  resourceId: string
  mimeType: string
  byteSize: number
  sha256: string
  recycledAt: number
  state: 'recycling' | 'trashed' | 'restoring' | 'blocked' | 'purging'
}

export interface AttachmentTrashPage {
  items: AttachmentTrashItem[]
  total: number
  overallTotal: number
  knownBytes: number
  offset: number
  limit: number
}

export type AttachmentAuditWorkspace = 'local-file' | 'vault-image' | 'board-asset' | 'note-library' | 'board'

export interface AttachmentAuditEntry {
  id: number
  operation: AttachmentAuditOperation
  resourceType: 'vault-image' | 'board-asset'
  resourceId: string
  sourceWorkspace: AttachmentAuditWorkspace
  sourceResourceId: string | null
  targetWorkspace: 'note-library' | 'board'
  targetWorkspaceId: string | null
  result: 'success' | 'failure'
  failureCategory: 'validation' | 'authorization' | 'storage' | 'stale-target' | 'unknown' | null
  occurredAt: number
}
