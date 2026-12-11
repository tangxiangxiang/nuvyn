import { managedNoteImage } from '../../shared/managedNoteImage.js'
import { isAssetId } from '../../shared/assetProtocol.js'
import { isIntegrityNotePath } from '../knowledgeIntegrity.js'
import { safeName } from './inventory.js'
import type { DataIntegrityReport } from '../../shared/dataIntegrity.js'
import { requireMigration } from './errors.js'

export type PartialIntegrityIssue = { domain: string; code: string; resource: string }

/** Only explicitly enumerated missing files may be omitted from a v2 package. */
export function partialMissingPackagePath(issue: PartialIntegrityIssue): string | undefined {
  if (issue.domain === 'note' && issue.code === 'document-file-missing' && issue.resource.endsWith('.md')) {
    const logical = issue.resource.slice(0, -3)
    if (isIntegrityNotePath(logical)) {
      const name = `vault/${issue.resource}`
      safeName(name)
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

export function declaredPartialIssues(report: DataIntegrityReport): PartialIntegrityIssue[] {
  requireMigration(report.complete, 'migration-integrity-scan-incomplete')
  requireMigration(!report.issues.some(issue => issue.code === 'master-key-unavailable-or-mismatched'),
    'master-key-unavailable-or-mismatched')
  const missing = report.issues.filter(issue => issue.severity === 'missing-data')
  const blockers = report.issues.filter(issue => issue.severity === 'critical' || issue.severity === 'repairable'
    || issue.severity === 'missing-data' && !partialMissingPackagePath(issue)
    || issue.code.startsWith('foreign-vault-'))
  requireMigration(blockers.length === 0, 'migration-integrity-blocked')
  return canonicalPartialIssues(missing)
}
