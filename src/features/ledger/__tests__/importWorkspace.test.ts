// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LedgerExchangeChangeSet, LedgerExchangeSnapshot } from '../../../../shared/ledgerExchange'
import type { LedgerImportApplyResult, LedgerImportBackupProof, LedgerImportPlan } from '../../../../shared/ledgerImport'
import { LedgerApiError } from '../ledgerErrors'
import { useI18n } from '../../../composables/useI18n'
import { useLedgerImportWorkspace } from '../importWorkspace'
import { readImportRecovery, recoveryStorageKey } from '../importWorkspaceRecovery'
import * as api from '../api'

vi.mock('../api', () => ({
  applyLedgerChangeSet: vi.fn(), getLedgerExchange: vi.fn(), previewLedgerChangeSet: vi.fn(), verifyLedgerImportBackup: vi.fn(),
}))
const baseline = { fingerprint: 'a'.repeat(64), sourceLedgerId: 'b'.repeat(64) }
const proposal: LedgerExchangeChangeSet = { format: 'nuvyn-ledger-changeset', version: 1, baseline,
  changes: [{ kind: 'transaction', id: 'tx', expectedVersion: 1, fields: { payee: 'Updated' } }], categoryMappings: [] }
const snapshot = { fingerprint: baseline.fingerprint, state: { sourceLedgerId: baseline.sourceLedgerId } } as LedgerExchangeSnapshot
const plan = { baseline, changeSetFingerprint: 'c'.repeat(64), planFingerprint: 'd'.repeat(64), asOf: new Date().toISOString(),
  overview: { canContinue: true, blockers: 0 }, reconciliation: { equal: true } } as LedgerImportPlan
const proof: LedgerImportBackupProof = { proof: 'e'.repeat(64), backupId: '12345678-1234-1234-1234-123456789012', expiresAt: Date.now() + 60_000 }
const result = { status: 'applied', reconciliationPassed: true } as LedgerImportApplyResult
const file = (text = JSON.stringify(proposal)) => {
  const bytes = new TextEncoder().encode(text)
  return Object.assign(new File([bytes], 'changes.json'), { arrayBuffer: async () => bytes.buffer })
}
const backup = new File(['synthetic backup'], 'backup.nuvyn')
let ownerCurrent = true
function setup() {
  let workspace!: ReturnType<typeof useLedgerImportWorkspace>
  const wrapper = mount(defineComponent({ setup() { workspace = useLedgerImportWorkspace(1, () => ownerCurrent); return () => null } }))
  return { workspace, wrapper }
}
beforeEach(() => {
  useI18n().setLocale('zh')
  sessionStorage.clear(); ownerCurrent = true; vi.resetAllMocks()
  vi.mocked(api.previewLedgerChangeSet).mockResolvedValue(plan)
  vi.mocked(api.getLedgerExchange).mockResolvedValue(snapshot)
  vi.mocked(api.verifyLedgerImportBackup).mockResolvedValue(proof)
  vi.mocked(api.applyLedgerChangeSet).mockResolvedValue(result)
})
async function ready(workspace: ReturnType<typeof useLedgerImportWorkspace>) {
  await workspace.selectFile(file()); await workspace.preview()
  await workspace.verifyBackup(backup, 'owner password', 'package password')
}
describe('Ledger import workspace', () => {
  it('rejects invalid-size or unreadable proposals and enables preview only after a valid replacement', async () => {
    const { wrapper, workspace: w } = setup()
    const empty = new File([], 'empty.json')
    const tooLarge = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'oversized.json')
    const unreadable = Object.assign(new File(['{}'], 'unreadable.json'), { arrayBuffer: async () => { throw new Error('read failed') } })
    for (const candidate of [empty, tooLarge, unreadable]) {
      await w.selectFile(candidate)
      expect(w.file.value).toBeUndefined()
      expect(w.state.value).toBe('Empty')
      expect(w.error.value).toBeTruthy()
      expect(w.canPreview.value).toBe(false)
      await w.preview()
      expect(api.previewLedgerChangeSet).not.toHaveBeenCalled()
    }
    await w.selectFile(file())
    expect(w.canPreview.value).toBe(true)
    await w.preview()
    expect(api.previewLedgerChangeSet).toHaveBeenCalledTimes(1)
    expect(w.state.value).toBe('BackupRequired')
    wrapper.unmount()
  })
  it('requires server preview, proof and explicit Apply; rapid duplicate actions send once', async () => {
    const { wrapper, workspace: w } = setup()
    await w.selectFile(file())
    await w.confirmApply()
    expect(api.applyLedgerChangeSet).not.toHaveBeenCalled()
    await w.preview()
    expect(w.state.value).toBe('BackupRequired')
    await w.confirmApply()
    expect(api.applyLedgerChangeSet).not.toHaveBeenCalled()
    await w.verifyBackup(backup, 'owner', 'package')
    expect(w.canApply.value).toBe(true)
    expect(api.applyLedgerChangeSet).not.toHaveBeenCalled()
    await Promise.all([w.confirmApply(), w.confirmApply()])
    expect(api.applyLedgerChangeSet).toHaveBeenCalledTimes(1)
    expect(w.state.value).toBe('ApplySucceeded')
    expect(readImportRecovery(1)).toBeNull()
    wrapper.unmount()
  })
  it('rejects a stale baseline after preview without accepting a plan', async () => {
    const { wrapper, workspace: w } = setup()
    vi.mocked(api.getLedgerExchange).mockResolvedValue({ ...snapshot, fingerprint: 'f'.repeat(64) })
    await w.selectFile(file()); await w.preview()
    expect(w.state.value).toBe('BaselineStale')
    expect(w.plan.value).toBeUndefined()
    expect(w.canApply.value).toBe(false)
    wrapper.unmount()
  })
  it('replays identical input after lost response and refresh, never automatically', async () => {
    const initial = setup()
    await ready(initial.workspace)
    vi.mocked(api.applyLedgerChangeSet).mockRejectedValueOnce(new LedgerApiError('', 0, 'ledger-network-error', null, true, true))
    await initial.workspace.confirmApply()
    expect(initial.workspace.state.value).toBe('ApplyUncertain')
    const [request, key] = vi.mocked(api.applyLedgerChangeSet).mock.calls[0]!
    expect(readImportRecovery(1)?.key).toBe(key)
    initial.wrapper.unmount()
    const { wrapper, workspace: w } = setup()
    expect(w.state.value).toBe('ApplyUncertain')
    expect(api.applyLedgerChangeSet).toHaveBeenCalledTimes(1)
    await w.selectFile(file(JSON.stringify(proposal) + ' '))
    expect(w.canReplay.value).toBe(false)
    await w.replay()
    expect(api.applyLedgerChangeSet).toHaveBeenCalledTimes(1)
    await w.selectFile(file())
    await w.replay()
    expect(vi.mocked(api.applyLedgerChangeSet).mock.calls[1]?.slice(0, 2)).toEqual([request, key])
    expect(w.state.value).toBe('ApplySucceeded')
    expect(readImportRecovery(1)).toBeNull()
    wrapper.unmount()
  })
  it('invalidates proof on file replacement and uses a new confirmation after definite expiry', async () => {
    const { wrapper, workspace: w } = setup()
    await ready(w)
    vi.mocked(api.applyLedgerChangeSet).mockRejectedValueOnce(new LedgerApiError('', 409, 'ledger-exchange-preview-expired'))
    await w.confirmApply()
    expect(w.state.value).toBe('PreviewExpired')
    expect(readImportRecovery(1)).toBeNull()
    expect(w.canApply.value).toBe(false)
    await w.preview()
    expect(w.canApply.value).toBe(true)
    w.clearProof()
    expect(w.canApply.value).toBe(false)
    await w.selectFile(file())
    expect(w.plan.value).toBeUndefined()
    expect(w.proof.value).toBeUndefined()
    wrapper.unmount()
  })
  it('retains a valid plan after explicit backup expiry, requires re-verification and re-confirmation', async () => {
    const { wrapper, workspace: w } = setup()
    await ready(w)
    vi.mocked(api.applyLedgerChangeSet).mockRejectedValueOnce(new LedgerApiError('', 409, 'ledger-exchange-backup-stale'))
    await w.confirmApply()
    expect(w.state.value).toBe('BackupRequired')
    expect(w.plan.value).toEqual(plan)
    expect(w.proof.value).toBeUndefined()
    expect(w.canApply.value).toBe(false)
    expect(readImportRecovery(1)).toBeNull()
    await w.verifyBackup(backup, 'owner', 'package')
    expect(api.applyLedgerChangeSet).toHaveBeenCalledTimes(1)
    await w.confirmApply()
    expect(api.applyLedgerChangeSet).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.applyLedgerChangeSet).mock.calls[0]?.[1]).not.toBe(vi.mocked(api.applyLedgerChangeSet).mock.calls[1]?.[1])
    wrapper.unmount()
  })
  it('never treats gateway or replay lookup errors as a confirmed rollback', async () => {
    const { wrapper, workspace: w } = setup()
    await ready(w)
    vi.mocked(api.applyLedgerChangeSet).mockRejectedValueOnce(new LedgerApiError('', 502, 'ledger-exchange-apply-failed', null, false, true))
    await w.confirmApply()
    const key = vi.mocked(api.applyLedgerChangeSet).mock.calls[0]![1]
    expect(w.state.value).toBe('ApplyUncertain')
    expect(w.error.value).not.toContain('已回滚')
    vi.mocked(api.getLedgerExchange).mockRejectedValueOnce(new LedgerApiError('', 409, 'ledger-version-conflict'))
    await w.replay()
    await w.preview()
    await w.confirmApply()
    expect(w.state.value).toBe('ApplyUncertain')
    expect(readImportRecovery(1)?.key).toBe(key)
    expect(api.previewLedgerChangeSet).toHaveBeenCalledTimes(1)
    expect(api.applyLedgerChangeSet).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
  it('keeps an inconsistent recovery baseline blocked without an unhandled rejection', async () => {
    const first = setup()
    await ready(first.workspace)
    vi.mocked(api.applyLedgerChangeSet).mockRejectedValueOnce(new Error('disconnect'))
    await first.workspace.confirmApply()
    first.wrapper.unmount()
    const recovery = readImportRecovery(1)!
    sessionStorage.setItem(recoveryStorageKey(1), JSON.stringify({ ...recovery, baselineFingerprint: 'f'.repeat(64) }))
    const { wrapper, workspace: w } = setup()
    await w.selectFile(file())
    await w.replay()
    expect(w.state.value).toBe('ApplyUncertain')
    expect(w.canReplay.value).toBe(false)
    expect(w.error.value).toBeTruthy()
    expect(readImportRecovery(1)?.key).toBe(recovery.key)
    expect(api.applyLedgerChangeSet).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
  it('retains past history without showing an earlier success as the current receipt', async () => {
    const { wrapper, workspace: w } = setup()
    await ready(w)
    await w.confirmApply()
    expect(w.receipt.value).toBeDefined()
    await ready(w)
    vi.mocked(api.applyLedgerChangeSet).mockRejectedValueOnce(new Error('disconnect'))
    await w.confirmApply()
    expect(w.receipt.value).toBeUndefined()
    expect(w.history.value).toHaveLength(1)
    expect(w.state.value).toBe('ApplyUncertain')
    wrapper.unmount()
  })
  it('refuses to replay an uncertain request to another ledger identity', async () => {
    const { wrapper, workspace: w } = setup()
    await ready(w)
    vi.mocked(api.applyLedgerChangeSet).mockRejectedValueOnce(new LedgerApiError('', 0, 'ledger-network-error'))
    await w.confirmApply()
    vi.mocked(api.getLedgerExchange).mockResolvedValue({ ...snapshot, state: { ...snapshot.state, sourceLedgerId: 'f'.repeat(64) } })
    await w.replay()
    expect(api.applyLedgerChangeSet).toHaveBeenCalledTimes(1)
    expect(w.state.value).toBe('ApplyUncertain')
    expect(readImportRecovery(1)).not.toBeNull()
    wrapper.unmount()
  })
  it('fails closed if the original request cannot be recovered safely', async () => {
    sessionStorage.setItem(recoveryStorageKey(1), 'invalid')
    const { wrapper, workspace: w } = setup()
    await ready(w)
    expect(w.storageBlocked.value).toBe(true)
    await w.confirmApply()
    expect(api.applyLedgerChangeSet).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('does not publish data after the owner lifecycle ends', async () => {
    const { wrapper, workspace: w } = setup()
    await w.selectFile(file())
    let resolve!: (p: LedgerImportPlan) => void
    vi.mocked(api.previewLedgerChangeSet).mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const operation = w.preview()
    ownerCurrent = false
    resolve(plan)
    await operation
    expect(w.plan.value).toBeUndefined()
    wrapper.unmount()
  })
})
