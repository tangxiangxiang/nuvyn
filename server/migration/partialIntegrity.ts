import { managedNoteImage } from '../../shared/managedNoteImage.js'
import { isAssetId } from '../../shared/assetProtocol.js'
import { isIntegrityNotePath } from '../knowledgeIntegrity.js'
import { safeName } from './inventory.js'
import type { DataIntegrityIssue, DataIntegrityReport } from '../../shared/dataIntegrity.js'
import { MigrationError, requireMigration } from './errors.js'

export type PartialIntegrityIssue = { domain: string; code: string; resource: string }

/** Only explicitly enumerated missing files may be omitted from a v2 package. */
export function partialMissingPackagePath(issue: PartialIntegrityIssue): string | undefined {
  if (issue.domain === 'note' && issue.code === 'document-file-missing' && issue.resource.endsWith('.md')) {
    const logical = issue.resource.slice(0, -3)
    if (isIntegrityNotePath(logical)) {
      const name = `vault/${issue.resource}`
      try { safeName(name) }
      catch (error) {
        if (error instanceof MigrationError && error.code === 'unsafe-path') return undefined
        throw error
      }
      return name
    }
  }
  if (issue.domain === 'attachments' && issue.code === 'registered-image-missing'
    && managedNoteImage(issue.resource)) {
    const name = `vault/${issue.resource}`
    safeName(name)
    return name
  }
  if (issue.domain === 'diary' && issue.code === 'diary-attachment-missing'
    && /^attachment\/[0-9a-f-]{36}$/i.test(issue.resource)) {
    return `data/diary-attachments/${issue.resource.slice('attachment/'.length)}`
  }
  if (issue.domain === 'board' && issue.code === 'board-asset-missing'
    && /^asset\/[0-9a-f-]{36}$/i.test(issue.resource)
    && isAssetId(issue.resource.slice('asset/'.length))) {
    return `data/assets/${issue.resource.slice('asset/'.length)}`
  }
}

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
      if (issue.status === 'missing' && partialMissingPackagePath(issue)) allowedMissing.push(issue)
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
