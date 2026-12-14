import { describe, expect, it } from 'vitest'
import type { DataIntegrityIssue, DataIntegrityReport } from '../../shared/dataIntegrity.js'
import { requirePairingEligibility } from '../migration/pairingEligibility.js'
import { migrationEligibility, requireMigrationEligibility } from '../migration/partialIntegrity.js'

const missingNote: DataIntegrityIssue = {
  id: 'missing', domain: 'note', code: 'document-file-missing', resource: 'inbox/missing.md',
  status: 'missing', severity: 'missing-data', occurrences: 1,
}
const healthy: DataIntegrityReport = { checkedAt: 0, complete: true, truncated: false, domains: [], issues: [] }
const legacyDiary: DataIntegrityIssue = {
  ...missingNote, code: 'document-path-invalid', resource: 'diary/2000-02-29',
  status: 'mismatched', severity: 'critical',
}

describe('migration integrity eligibility', () => {
  it('allows only complete export for healthy data or non-blocking reference diagnostics', () => {
    const issue: DataIntegrityIssue = { ...missingNote, code: 'markdown-reference-missing-image', severity: 'informational' }
    expect(requireMigrationEligibility({ ...healthy, issues: [issue] })).toEqual({
      completeExportAvailable: true, partialExportAvailable: false, allowedMissing: [], blockers: [],
    })
  })

  it('requires explicit omission for positively identified, supported missing files', () => {
    expect(requireMigrationEligibility({ ...healthy, issues: [missingNote] })).toEqual({
      completeExportAvailable: false, partialExportAvailable: true, allowedMissing: [missingNote], blockers: [],
    })
  })

  it.each([
    { ...missingNote, status: 'unverified' } as const,
    { ...missingNote, resource: 'inbox/con.md' },
    { ...missingNote, code: 'trashed-image-missing' },
    { ...missingNote, severity: 'repairable' } as const,
    { ...missingNote, code: 'foreign-vault-registration', severity: 'informational' } as const,
  ])('blocks both export modes for $code ($resource, $status, $severity)', blocker => {
    const report = { ...healthy, issues: [missingNote, blocker] }
    expect(migrationEligibility(report)).toEqual({
      completeExportAvailable: false, partialExportAvailable: false, allowedMissing: [missingNote], blockers: [blocker],
    })
    expect(() => requireMigrationEligibility(report)).toThrow('migration-integrity-blocked')
  })

  it.each([{ complete: false }, { truncated: true }])('does not allow an incomplete inspection: %j', fields => {
    const report = { ...healthy, ...fields, issues: [missingNote] }
    expect(migrationEligibility(report)).toMatchObject({ completeExportAvailable: false, partialExportAvailable: false })
    expect(() => requireMigrationEligibility(report)).toThrow('migration-integrity-scan-incomplete')
  })
})


describe('pairing inspection eligibility', () => {
  it('retains recognized missing files without changing migration policy', () => {
    const report = { ...healthy, issues: [missingNote] }
    expect(requirePairingEligibility(report, 'historical-evidence')).toEqual({
      missing: [missingNote], legacyDiaryRegistrations: [],
    })
    expect(migrationEligibility(report)).toMatchObject({ completeExportAvailable: false, partialExportAvailable: true })
  })

  it.each([
    { ...missingNote, severity: 'informational', code: 'future-finding' } as const,
    { ...missingNote, status: 'unverified' } as const,
    { ...missingNote, resource: 'inbox/con.md' },
    { ...missingNote, domain: 'attachments', code: 'trashed-image-missing' } as const,
  ])('fails closed for $code ($resource, $status)', issue => {
    for (const scope of ['historical-evidence', 'owner-enrollment'] as const) {
      expect(() => requirePairingEligibility({ ...healthy, issues: [issue] }, scope)).toThrow('storage-pairing-integrity-blocked')
    }
  })

  it.each([{ complete: false }, { truncated: true }])('rejects an incomplete pairing inspection: %j', fields => {
    expect(() => requirePairingEligibility({ ...healthy, ...fields }, 'historical-evidence')).toThrow('storage-pairing-inspection-incomplete')
  })

  it('retains an exact legacy Diary registration only for current-owner enrollment', () => {
    const report = { ...healthy, issues: [legacyDiary, missingNote] }
    expect(requirePairingEligibility(report, 'owner-enrollment')).toEqual({
      missing: [missingNote], legacyDiaryRegistrations: [legacyDiary.resource],
    })
    expect(() => requirePairingEligibility(report, 'historical-evidence')).toThrow('storage-pairing-integrity-blocked')
    expect(() => requireMigrationEligibility(report)).toThrow('migration-integrity-blocked')
  })

  it.each(['diary/2001-02-29', 'diary/2020-01-01.md', 'diary/../2020-01-01',
    'diary/sub/2020-01-01', 'diary\\2020-01-01', 'Diary/2020-01-01', 'ledger/2020-01-01'])(
    'keeps blocking other invalid paths during Owner enrollment: %s', resource => {
      const report = { ...healthy, issues: [{ ...legacyDiary, resource }] }
      expect(() => requirePairingEligibility(report, 'owner-enrollment')).toThrow('storage-pairing-integrity-blocked')
    },
  )
})
