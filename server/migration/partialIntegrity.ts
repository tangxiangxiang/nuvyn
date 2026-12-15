import type { DataIntegrityIssue, DataIntegrityReport } from '../../shared/dataIntegrity.js'
import { requireMigration } from './errors.js'
import { missingResourceInventoryPath, type InventoryResourceFinding } from './resourceInventoryPath.js'

export type PartialIntegrityIssue = InventoryResourceFinding

export function canonicalPartialIssues(issues: PartialIntegrityIssue[]): PartialIntegrityIssue[] {
  return issues.map(issue => ({ domain: issue.domain, code: issue.code, resource: issue.resource }))
    .sort((a, b) => {
      const left = `${a.domain}\0${a.code}\0${a.resource}`
      const right = `${b.domain}\0${b.code}\0${b.resource}`
      return left < right ? -1 : left > right ? 1 : 0
    })
}

export function samePartialIssues(left: PartialIntegrityIssue[], right: PartialIntegrityIssue[]): boolean {
  const a = canonicalPartialIssues(left)
  const b = canonicalPartialIssues(right)
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The same data-only decision applies to live scans, captured snapshots and unpacked archives. */
export function migrationEligibility(report: DataIntegrityReport) {
  const allowedMissing: DataIntegrityIssue[] = []
  const blockers: DataIntegrityIssue[] = []
  for (const issue of report.issues) {
    if (issue.severity === 'critical' || issue.severity === 'repairable' || issue.code.startsWith('foreign-vault-')) {
      blockers.push(issue)
    } else if (issue.severity === 'missing-data') {
      if (issue.status === 'missing' && missingResourceInventoryPath(issue)) allowedMissing.push(issue)
      else blockers.push(issue)
    }
  }
  const eligible = report.complete && !report.truncated && blockers.length === 0
  return {
    completeExportAvailable: eligible && allowedMissing.length === 0,
    partialExportAvailable: eligible && allowedMissing.length > 0,
    blockers,
    allowedMissing,
  }
}

export function requireMigrationEligibility(report: DataIntegrityReport) {
  requireMigration(report.complete && !report.truncated, 'migration-integrity-scan-incomplete')
  const eligibility = migrationEligibility(report)
  requireMigration(!eligibility.blockers.some(issue => issue.code === 'master-key-unavailable-or-mismatched'),
    'master-key-unavailable-or-mismatched')
  requireMigration(eligibility.completeExportAvailable || eligibility.partialExportAvailable, 'migration-integrity-blocked')
  return eligibility
}
