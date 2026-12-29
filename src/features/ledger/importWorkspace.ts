import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { useI18n } from '../../composables/useI18n'
import { ledgerImportStrings } from './importStrings'
import type { LedgerExchangeChangeSet, LedgerExchangeSnapshot } from '../../../shared/ledgerExchange'
import type { LedgerImportApplyResult, LedgerImportBackupProof, LedgerImportPlan } from '../../../shared/ledgerImport'
import { captureAuthSessionGeneration } from '../../lib/auth-session'
import { downloadJson } from '../../lib/downloadJson'
import { applyLedgerChangeSet, getLedgerExchange, previewLedgerChangeSet, verifyLedgerImportBackup } from './api'
import { LedgerApiError } from './ledgerErrors'
import { clearImportRecovery, newImportKey, proposalDigest, readImportRecovery, recoveryApplyRequest, saveImportRecovery, type ImportRecovery } from './importWorkspaceRecovery'

export type ImportWorkspaceState = 'Empty' | 'ExchangeLoaded' | 'Previewing' | 'PreviewReady' | 'PreviewExpired'
  | 'BackupRequired' | 'BackupVerifying' | 'BackupVerified' | 'Applying' | 'ApplyUncertain'
  | 'ApplySucceeded' | 'ApplyFailed' | 'BaselineStale'

const proposalMaxBytes = 2 * 1024 * 1024 // UX hint; authoritative limit remains server-side.
const staleCodes = new Set(['ledger-exchange-baseline-stale', 'ledger-exchange-source-mismatch'])
const previewCodes = new Set(['ledger-exchange-preview-expired', 'ledger-exchange-confirmation-mismatch'])
// These explicit server conflicts occur after its exact receipt lookup and
// prove that this attempt did not commit. Generic gateways/auth/transport
// errors and admission conflicts cannot resolve a possibly committed request.
const definiteApplyFailure = new Set([...staleCodes, ...previewCodes, 'ledger-exchange-backup-stale',
  'ledger-exchange-no-changes', 'ledger-exchange-apply-failed', 'ledger-version-conflict',
  'ledger-exchange-mapping-conflict', 'ledger-exchange-field-forbidden', 'ledger-exchange-deduction-invalid'])
export function importErrorMessage(error: unknown): string {
  const { t } = useI18n()
  if (error instanceof LedgerApiError) return Object.hasOwn(ledgerImportStrings, `ledger.import.error.${error.code}`)
    ? t(`ledger.import.error.${error.code}`)
    : t('ledger.import.error.unknown_code', { code: error.code })
  return t('ledger.import.error.unknown')
}

export function useLedgerImportWorkspace(ownerId: number, isOwnerCurrent: () => boolean) {
  const { t } = useI18n()
  const state = ref<ImportWorkspaceState>('Empty')
  const file = shallowRef<File>()
  const snapshot = shallowRef<LedgerExchangeSnapshot>()
  const plan = shallowRef<LedgerImportPlan>()
  const proof = shallowRef<LedgerImportBackupProof>()
  const receipt = shallowRef<LedgerImportApplyResult>()
  const history = shallowRef<readonly { key: string; planFingerprint: string; at: string; status: 'applied' | 'failed'; detail: string }[]>([])
  const pending = shallowRef<ImportRecovery>()
  const storageBlocked = ref(false)
  const error = ref('')
  const busy = ref(false)
  const selectedHash = ref('')
  let request: AbortController | undefined
  let admittedProposal: LedgerExchangeChangeSet | undefined
  let disposed = false
  const epoch = captureAuthSessionGeneration()
  const current = () => !disposed && isOwnerCurrent() && captureAuthSessionGeneration() === epoch
  const sameBaseline = (s: LedgerExchangeSnapshot, p: LedgerImportPlan) =>
    s.fingerprint === p.baseline.fingerprint && s.state.sourceLedgerId === p.baseline.sourceLedgerId
  const canPreview = computed(() => !!file.value && !!selectedHash.value && !pending.value && !busy.value && !storageBlocked.value)
  const canApply = computed(() => !busy.value && !pending.value && !storageBlocked.value
    && state.value === 'BackupVerified' && plan.value?.overview.canContinue === true
    && plan.value.overview.blockers === 0 && plan.value.reconciliation.equal === true && !!proof.value)
  const canReplay = computed(() => !!pending.value && selectedHash.value === pending.value.fileHash && !busy.value && !storageBlocked.value)

  try {
    pending.value = readImportRecovery(ownerId) ?? undefined
    if (pending.value) state.value = 'ApplyUncertain'
  } catch { storageBlocked.value = true; error.value = t('ledger.import.recovery_read_failed') }

  function invalidate() {
    plan.value = undefined; proof.value = undefined; snapshot.value = undefined
    admittedProposal = undefined
  }
  async function run<T>(operation: (signal: AbortSignal) => Promise<T>, publish: (result: T) => void, rejected?: (error: unknown) => void) {
    if (busy.value || !current()) return
    const controller = new AbortController()
    request = controller; busy.value = true; error.value = ''
    try {
      const result = await operation(controller.signal)
      if (request === controller && current() && !controller.signal.aborted) publish(result)
    } catch (err) {
      if (request === controller && current() && !controller.signal.aborted) {
        error.value = importErrorMessage(err); rejected?.(err)
      }
    } finally {
      if (request === controller) { request = undefined; busy.value = false }
    }
  }
  async function exportExchange() {
    await run(getLedgerExchange, data => downloadJson(data, 'nuvyn-ledger-exchange-' + data.exportedAt.slice(0, 10) + '.json'))
  }
  async function selectFile(next: File | undefined) {
    if (busy.value || !current()) return
    file.value = next; selectedHash.value = ''; admittedProposal = undefined
    if (!pending.value) { invalidate(); receipt.value = undefined; state.value = next ? 'ExchangeLoaded' : 'Empty' }
    error.value = ''
    if (!next) return
    if (next.size === 0 || next.size > proposalMaxBytes) {
      file.value = undefined
      if (!pending.value) state.value = 'Empty'
      error.value = t('ledger.import.invalid_file')
      return
    }
    // In recovery mode, accept only exact bytes of the previously server-
    // validated file. Never run a fresh preview or replace its confirmation.
    await run(async () => {
      const bytes = new Uint8Array(await next.arrayBuffer())
      return { digest: proposalDigest(bytes), bytes }
    }, ({ digest, bytes }) => {
      selectedHash.value = digest
      if (pending.value) {
        if (digest !== pending.value.fileHash) { error.value = t('ledger.import.wrong_file'); return }
        try {
          const proposal = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
          recoveryApplyRequest(pending.value, proposal)
          admittedProposal = proposal
        } catch { error.value = t('ledger.import.file_mismatch'); selectedHash.value = '' }
      }
    }, () => {
      file.value = undefined
      if (!pending.value) state.value = 'Empty'
    })
  }
  async function preview() {
    if (!canPreview.value || !current() || !file.value) return
    const source = file.value
    const previousProof = proof.value, previousPlan = plan.value
    invalidate(); state.value = 'Previewing'
    await run(async signal => {
      const next = await previewLedgerChangeSet(source, signal)
      const baseline = await getLedgerExchange(signal)
      if (!sameBaseline(baseline, next)) throw new LedgerApiError('', 409, 'ledger-exchange-baseline-stale')
      const bytes = new Uint8Array(await source.arrayBuffer())
      if (proposalDigest(bytes) !== selectedHash.value) throw new Error('file changed')
      return { next, baseline, proposal: JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) as LedgerExchangeChangeSet }
    }, ({ next, baseline, proposal }) => {
      plan.value = next; snapshot.value = baseline; admittedProposal = proposal
      // Proof and plan are independent; the same baseline may reuse the proof.
      proof.value = previousPlan?.baseline.fingerprint === next.baseline.fingerprint ? previousProof : undefined
      state.value = !next.overview.canContinue ? 'PreviewReady' : proof.value ? 'BackupVerified' : 'BackupRequired'
    }, err => { state.value = err instanceof LedgerApiError && staleCodes.has(err.code) ? 'BaselineStale' : 'ExchangeLoaded' })
  }
  function clearProof() {
    if (busy.value || pending.value) return
    proof.value = undefined
    if (plan.value?.overview.canContinue) state.value = 'BackupRequired'
  }
  async function verifyBackup(savedFile: File, ownerPassword: string, packagePassword: string) {
    if (!plan.value?.overview.canContinue || pending.value || busy.value) return
    proof.value = undefined; state.value = 'BackupVerifying'
    const baseline = plan.value
    await run(async signal => {
      const result = await verifyLedgerImportBackup(savedFile, ownerPassword, packagePassword, signal)
      // The signed proof covers the current ledger, not a client-supplied
      // plan. Never attach it to an already stale preview.
      const check = await getLedgerExchange(signal)
      if (!sameBaseline(check, baseline)) throw new LedgerApiError('', 409, 'ledger-exchange-baseline-stale')
      return result
    }, result => { proof.value = result; state.value = 'BackupVerified' }, err => {
      state.value = err instanceof LedgerApiError && staleCodes.has(err.code) ? 'BaselineStale' : 'BackupRequired'
    })
  }
  async function send(recovery: ImportRecovery, replaying = false) {
    if (!admittedProposal || selectedHash.value !== recovery.fileHash) return
    const proposal = admittedProposal
    let submitted = false
    state.value = 'Applying'
    await run(async signal => {
      const input = recoveryApplyRequest(recovery, proposal)
      if (replaying) {
        const live = await getLedgerExchange(signal)
        if (!current() || signal.aborted) throw new Error('workspace disposed')
        if (live.state.sourceLedgerId !== recovery.sourceLedgerId)
          throw new LedgerApiError('', 409, 'ledger-exchange-instance-changed')
      }
      submitted = true
      return applyLedgerChangeSet(input, recovery.key, AbortSignal.any([signal, AbortSignal.timeout(120_000)]))
    }, result => {
      receipt.value = result
      history.value = [{ key: result.idempotencyKey, planFingerprint: result.planFingerprint,
        at: result.committedAt, status: 'applied', detail: t('ledger.import.reconciled') }, ...history.value]
      state.value = 'ApplySucceeded'
      try { clearImportRecovery(ownerId, recovery.key) }
      catch { storageBlocked.value = true }
      pending.value = undefined
      proof.value = undefined; admittedProposal = undefined
    }, err => {
      if (!submitted || !(err instanceof LedgerApiError) || err.status !== 409 || err.requiresIdempotentReplay
        || err.transportOutcomeUnknown || !definiteApplyFailure.has(err.code)) {
        state.value = 'ApplyUncertain'
        error.value = t('ledger.import.uncertain')
          + (err instanceof LedgerApiError && !definiteApplyFailure.has(err.code) ? ' ' + error.value : '')
        return
      }
      history.value = [{ key: recovery.key, planFingerprint: recovery.confirmedPlanFingerprint,
        at: new Date().toISOString(), status: 'failed', detail: importErrorMessage(err) }, ...history.value]
      try { clearImportRecovery(ownerId, recovery.key); pending.value = undefined }
      catch { storageBlocked.value = true; state.value = 'ApplyUncertain'; return }
      state.value = staleCodes.has(err.code) ? 'BaselineStale' : previewCodes.has(err.code) ? 'PreviewExpired'
        : err.code === 'ledger-exchange-backup-stale' ? 'BackupRequired' : 'ApplyFailed'
      if (state.value === 'BackupRequired' || state.value === 'BaselineStale') proof.value = undefined
      if (state.value === 'BaselineStale') invalidate()
      if (state.value === 'PreviewExpired' && !plan.value) state.value = 'ExchangeLoaded'
    })
  }
  async function confirmApply() {
    if (!canApply.value || !current() || !plan.value || !proof.value || !admittedProposal || !selectedHash.value) return
    const next: ImportRecovery = { version: 1, key: newImportKey(), fileHash: selectedHash.value,
      confirmedPlanFingerprint: plan.value.planFingerprint, confirmedChangeSetFingerprint: plan.value.changeSetFingerprint,
      sourceLedgerId: plan.value.baseline.sourceLedgerId, baselineFingerprint: plan.value.baseline.fingerprint,
      asOf: plan.value.asOf, backup: proof.value }
    try { saveImportRecovery(ownerId, next) }
    catch { storageBlocked.value = true; error.value = t('ledger.import.recovery_write_failed'); return }
    pending.value = next
    await send(next)
  }
  async function replay() {
    if (!canReplay.value || !pending.value || !current()) return
    await send(pending.value, true)
  }
  function dispose() {
    disposed = true; request?.abort(); state.value = pending.value ? 'ApplyUncertain' : 'Empty'; invalidate(); file.value = undefined; selectedHash.value = ''; receipt.value = undefined; history.value = []
  }
  onBeforeUnmount(dispose)
  return { state, file, snapshot, plan, proof, receipt, history, pending, storageBlocked, error, busy, canPreview, canApply, canReplay,
    exportExchange, selectFile, preview, clearProof, verifyBackup, confirmApply, replay, dispose }
}
