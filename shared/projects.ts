import type { LedgerTransactionSummary } from './ledgerProtocol.js'

export const PROJECT_REFERENCE_KINDS = ['note', 'board', 'todo', 'todo-series', 'event', 'ledger'] as const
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
export type Project = { id: string; name: string; description: string; pinned: boolean }
export const HOME_PROJECT_LIMIT = 3
export type HomeProject = Project & { counts: { note: number; board: number; ledger: number } }
export type HomeProjectScheduleCount = { projectId: string; count: number }
export type ProjectReferenceKey = { kind: ProjectReferenceKind; id: string }
export type ProjectLedgerTransaction = Omit<LedgerTransactionSummary, 'id' | 'updatedAt'>
export type ProjectReference = ProjectReferenceKey & {
  title: string
  completed?: boolean
  date?: string | null
  emoji?: string
  updatedAt?: number
  thumbnailAssetId?: string | null
  transaction?: ProjectLedgerTransaction
}
