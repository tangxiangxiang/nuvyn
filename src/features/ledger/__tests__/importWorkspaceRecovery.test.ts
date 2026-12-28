// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { clearImportRecovery, newImportKey, proposalDigest, readImportRecovery, recoveryApplyRequest, recoveryStorageKey, saveImportRecovery, type ImportRecovery } from '../importWorkspaceRecovery'
import type { LedgerExchangeChangeSet } from '../../../../shared/ledgerExchange'

const proposal: LedgerExchangeChangeSet = {
  format: 'nuvyn-ledger-changeset', version: 1, baseline: { fingerprint: 'a'.repeat(64), sourceLedgerId: 'b'.repeat(64) },
  changes: [{ kind: 'transaction', id: 'tx', expectedVersion: 1, fields: { payee: 'sensitive payee' } }], categoryMappings: [],
}
function recovery(): ImportRecovery {
  return { version: 1, key: newImportKey(), fileHash: proposalDigest(new TextEncoder().encode(JSON.stringify(proposal))),
    baselineFingerprint: proposal.baseline.fingerprint, sourceLedgerId: proposal.baseline.sourceLedgerId,
    confirmedChangeSetFingerprint: 'c'.repeat(64), confirmedPlanFingerprint: 'd'.repeat(64),
    asOf: '2026-12-28T00:00:00.000Z', backup: { backupId: '12345678-1234-1234-1234-123456789012', expiresAt: 1790000000000, proof: 'e'.repeat(64) } }
}
beforeEach(() => sessionStorage.clear())
describe('Ledger import exact recovery', () => {
  it('retains only original key and confirmation metadata, not proposal or backup files', () => {
    const r = recovery()
    saveImportRecovery(1, r)
    expect(sessionStorage.getItem(recoveryStorageKey(1))).not.toContain('sensitive payee')
    expect(readImportRecovery(1)).toEqual(r)
    expect(readImportRecovery(2)).toBeNull()
    expect(recoveryApplyRequest(readImportRecovery(1)!, proposal)).toEqual({
      confirmed: true, confirmedChangeSetFingerprint: r.confirmedChangeSetFingerprint,
      confirmedPlanFingerprint: r.confirmedPlanFingerprint, asOf: r.asOf, backup: r.backup, changeSet: proposal,
    })
    expect(() => saveImportRecovery(1, recovery())).toThrow('unresolved import')
    clearImportRecovery(1, newImportKey())
    expect(readImportRecovery(1)).toEqual(r)
    clearImportRecovery(1, r.key)
    expect(readImportRecovery(1)).toBeNull()
  })
  it('rejects recovery into a different baseline and malformed data', () => {
    const r = recovery()
    expect(() => recoveryApplyRequest(r, { ...proposal, baseline: { ...proposal.baseline, sourceLedgerId: 'f'.repeat(64) } })).toThrow('baseline mismatch')
    sessionStorage.setItem(recoveryStorageKey(1), '{}')
    expect(() => readImportRecovery(1)).toThrow('invalid import recovery')
    expect(() => saveImportRecovery(1, r)).toThrow()
  })
  it('uses a deterministic byte digest, including whitespace and one changed byte', () => {
    const bytes = new TextEncoder().encode('{"name":"a"}')
    expect(proposalDigest(bytes)).toEqual(proposalDigest(bytes.slice()))
    expect(proposalDigest(bytes)).not.toEqual(proposalDigest(new TextEncoder().encode('{"name":"b"}')))
    expect(proposalDigest(bytes)).not.toEqual(proposalDigest(new TextEncoder().encode('{"name":"a"} ')))
  })
})
