export const DATA_INTEGRITY_PATH = '/api/data-integrity/inspect'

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
