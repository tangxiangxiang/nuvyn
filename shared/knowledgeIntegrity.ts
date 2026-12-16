export const integrityCategories = [
  'document', 'anchor', 'asset', 'board', 'snippet', 'include', 'ambiguity', 'verification',
] as const
export type IntegrityCategory = typeof integrityCategories[number]

export interface ReferenceLocation {
  /** Logical vault path without the .md suffix. */
  path: string
  line: number
  column?: number
  /** Original Markdown expression with normalized line endings. */
  raw: string
}

interface DependencyBase {
  source: ReferenceLocation
  target: string
}

export type MarkdownDependency =
  | (DependencyBase & { relation: 'navigation'; kind: 'wiki' | 'link' | 'anchor'; anchor?: string })
  | (DependencyBase & { relation: 'content'; kind: 'image' | 'attachment' | 'board' | 'snippet' | 'include' })

export type IntegrityReason =
  | 'missing-document' | 'uncreated-wiki' | 'ambiguous-document' | 'missing-anchor'
  | 'missing-asset' | 'invalid-asset' | 'missing-board' | 'invalid-board'
  | 'board-preview-unavailable' | 'board-in-trash' | 'invalid-directive' | 'invalid-resource-path'
  | 'missing-resource' | 'invalid-selection' | 'include-cycle' | 'resource-limit'
  | 'protected-target' | 'unverifiable'

export interface IntegrityIssue {
  id: string
  category: IntegrityCategory
  reason: IntegrityReason
  severity: 'error' | 'warning' | 'info'
  source: ReferenceLocation & { title: string; documentId?: string; savedHash?: string; navigable: boolean }
  dependencyChain?: string[]
}

export interface IntegrityReport {
  state: 'completed' | 'partial' | 'stale'
  checkedAt: number
  total: number
  /** Notes with complete reference coverage. */
  checked: number
  /** Fully checked notes with no confirmed issues. */
  clean: number
  /** Notes with confirmed issues, including any with incomplete coverage. */
  affected: number
  /** Notes with references that could not be checked, including out-of-scope targets. */
  incomplete: number
  issues: IntegrityIssue[]
}

export type IntegrityScanEvent =
  | { type: 'progress'; total: number; processed: number; phase: 'analyzing' | 'verifying' }
  | { type: 'report'; report: IntegrityReport }
  | { type: 'failed' }
