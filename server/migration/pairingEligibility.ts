import type { DataIntegrityIssue, DataIntegrityReport } from '../../shared/dataIntegrity.js'
import { isManagedDiaryPath } from '../../shared/diaryProtocol.js'
import { requireMigration } from './errors.js'
import { missingResourceInventoryPath } from './resourceInventoryPath.js'

// Pairing has its own allowlist. These omissions only describe evidence to
// compare; they never authorize manufacturing a file or building a package.
const confirmedMissing = new Set([
  'note:document-file-missing',
  'attachments:registered-image-missing',
  'diary:diary-attachment-missing',
  'board:board-asset-missing',
])
const retainedFindings = new Set([
  'note:document-registration-missing:unregistered',
  'attachments:image-file-unregistered:unregistered',
  'attachments:foreign-vault-registration:unverified',
  'attachments:foreign-vault-records-retained:historical',
  'diary:diary-attachment-encrypted-content-unverified:unverified',
  'note:markdown-reference-uncreated-wiki:unverified',
  'note:markdown-reference-ambiguous-document:unverified',
])
const missingReferences = new Set([
  'note:markdown-reference-missing-document',
  'note:markdown-reference-missing-anchor',
  'note:markdown-reference-missing-resource',
  'attachments:markdown-reference-missing-asset',
  'board:markdown-reference-missing-board',
])

/** This only qualifies reported health findings for exact evidence comparison.
 * It cannot prove provenance or replace file, database or transaction checks. */
export function requirePairingEligibility(report: DataIntegrityReport, scope: 'historical-evidence' | 'owner-enrollment') {
  requireMigration(report.complete && !report.truncated, 'storage-pairing-inspection-incomplete')
  const missing: DataIntegrityIssue[] = []
  const legacyDiaryRegistrations: string[] = []
  for (const issue of report.issues) {
    const key = issue.domain + ':' + issue.code
    // Owner enrollment preserves these exact old Note rows as evidence,
    // whether the old payload still exists or not. It is not a migration or
    // a judgment that the Diary data was successfully imported.
    if (scope === 'owner-enrollment' && key === 'note:document-path-invalid'
      && issue.status === 'mismatched' && issue.severity === 'critical'
      && issue.occurrences === 1 && isManagedDiaryPath(issue.resource)) {
      legacyDiaryRegistrations.push(issue.resource)
      continue
    }
    if (issue.severity === 'missing-data' && issue.status === 'missing' && confirmedMissing.has(key)
      && missingResourceInventoryPath(issue)) {
      missing.push(issue)
      continue
    }
    requireMigration(issue.severity === 'informational' && (retainedFindings.has(key + ':' + issue.status)
      || issue.status === 'missing' && missingReferences.has(key)), 'storage-pairing-integrity-blocked')
  }
  return { missing, legacyDiaryRegistrations }
}
