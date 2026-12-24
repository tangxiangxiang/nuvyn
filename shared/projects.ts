import type { AttachmentResourceKey } from './attachmentProtocol.js'
import type { LedgerTransactionSummary } from './ledgerProtocol.js'

export const PROJECT_REFERENCE_KINDS = ['note', 'board', 'todo', 'todo-series', 'event', 'ledger', 'attachment-asset', 'attachment-note-image', 'attachment-file'] as const
export type ProjectReferenceKind = typeof PROJECT_REFERENCE_KINDS[number]

export const PROJECT_NAME_MAX = 100
export const PROJECT_DESCRIPTION_MAX = 500
export const PROJECT_ID_PATTERN = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const uuid = new RegExp(`^${PROJECT_ID_PATTERN}$`)
export function isProjectResourceId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value)
}
export function isProjectReferenceKind(value: unknown): value is ProjectReferenceKind {
  return PROJECT_REFERENCE_KINDS.some(kind => kind === value)
}
export function isPrivateProjectReference(kind: ProjectReferenceKind): boolean {
  return kind === 'todo' || kind === 'todo-series' || kind === 'event'
}
export const PROJECT_STATUSES = ['active', 'completed', 'failed', 'closed'] as const
export type ProjectStatus = typeof PROJECT_STATUSES[number]
export function isProjectStatus(value: unknown): value is ProjectStatus {
  return PROJECT_STATUSES.some(status => status === value)
}
export type Project = { id: string; name: string; description: string; pinned: boolean; status: ProjectStatus }
export const HOME_PROJECT_LIMIT = 3
export type HomeProject = Project & { counts: { note: number; board: number; ledger: number; attachments: number } }
export type HomeProjectScheduleCount = { projectId: string; count: number }
export type ProjectReferenceKey = { kind: ProjectReferenceKind; id: string }
export type ProjectAttachment = {
  name: string
  mimeType: string
  byteSize: number
  source: 'asset' | 'vault-file'
  available: boolean
}
export type ProjectAttachmentCandidate = {
  resource: AttachmentResourceKey
  generation: string
}
export function isProjectAttachmentKind(kind: ProjectReferenceKind): boolean {
  return kind === 'attachment-asset' || kind === 'attachment-note-image' || kind === 'attachment-file'
}
export type ProjectFinanceSummary = {
  currency: string
  incomeMinor: number
  expenseMinor: number
  balanceMinor: number
}
export type ProjectLedgerTransaction = Omit<LedgerTransactionSummary, 'id' | 'updatedAt'>
export type ProjectReference = ProjectReferenceKey & {
  title: string
  /** Current vault-relative path of a verified linked Note. Never an association key. */
  notePath?: string
  completed?: boolean
  date?: string | null
  emoji?: string
  /** Current occurrence presentation, returned only with an authorized Diary reference. */
  eventSchedule?: { date: string; upcoming: boolean; time: string | null; ongoing?: true }
  updatedAt?: number
  thumbnailAssetId?: string | null
  transaction?: ProjectLedgerTransaction
  attachment?: ProjectAttachment
  attachmentCandidate?: ProjectAttachmentCandidate
}

export type ProjectPickerKind = 'note' | 'board' | 'todo' | 'event' | 'ledger' | 'attachment-file'
export type ProjectPickerFilters = {
  directory?: string
  status?: 'open' | 'completed' | 'all'
  from?: string
  to?: string
  transactionType?: 'all' | 'income' | 'expense' | 'transfer' | 'repayment' | 'withdrawal' | 'adjustment'
  attachmentType?: 'image' | 'file' | 'pdf' | 'presentation'
}
export type ProjectPickerReference = ProjectReference & { directory?: string }
export type ProjectPickerPage = { results: ProjectPickerReference[]; cursor: string | null; directories?: string[] }
