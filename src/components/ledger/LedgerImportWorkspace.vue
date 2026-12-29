<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { NAlert, NButton, NCheckbox, NInput, NTabPane, NTabs } from 'naive-ui'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import LedgerImportPlanDetails from './LedgerImportPlanDetails.vue'
import LedgerImportBackupCreate from './LedgerImportBackupCreate.vue'
import { useLedgerImportWorkspace } from '../../features/ledger/importWorkspace'
import { useLedgerStore } from '../../features/ledger/ledgerStore'
import { MIGRATION_ENVELOPE_BYTES, MIGRATION_MAX_WIRE_BYTES } from '../../../shared/instanceMigration'

const { t, locale } = useI18n()
const emit = defineEmits<{ applied: []; reopen: [] }>()
const auth = useAuth(), store = useLedgerStore()
const ownerId = auth.user.value?.id ?? 0
const ownerIsCurrent = () => auth.state.value === 'authenticated'
  && auth.transitionKind.value === null && auth.user.value?.id === ownerId
const workspace = useLedgerImportWorkspace(ownerId, ownerIsCurrent)
const { state, file, snapshot, plan, proof, receipt, history, pending, storageBlocked, busy, error, canPreview, canApply, canReplay } = workspace
const tab = ref<'exchange' | 'preview' | 'history'>('exchange')
function tabControls(value: typeof tab.value) {
  return { role: 'button', tabindex: 0, 'aria-pressed': tab.value === value,
    onKeydown(event: KeyboardEvent) {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault(); tab.value = value
    } }
}
const backupFile = shallowRef<File>()
const ownerPassword = ref(''), packagePassword = ref(''), saved = ref(false), reviewed = ref(false)
const backupError = ref('')
const creatingBackup = ref(false)
const sessionInterrupted = ref(false)
const canReopen = computed(ownerIsCurrent)
function reopenWorkspace() {
  if (sessionInterrupted.value && canReopen.value) emit('reopen')
}
const receiptRefresh = ref('')
const verificationAllowed = computed(() => !busy.value && !pending.value && !creatingBackup.value
  && !!plan.value?.overview.canContinue && !!backupFile.value && saved.value && !!ownerPassword.value
  && [...packagePassword.value].length >= 12 && packagePassword.value !== ownerPassword.value)
const dateTime = (value: number | string) => new Date(value).toLocaleString(locale.value === 'zh' ? 'zh-CN' : 'en')
const timeoutLabel = computed(() => proof.value ? dateTime(proof.value.expiresAt) : '—')
watch([plan, proof], () => { reviewed.value = false })
watch(() => auth.transitionKind.value, transition => {
  if (transition) { sessionInterrupted.value = true; ownerPassword.value = ''; packagePassword.value = ''; backupFile.value = undefined; workspace.dispose() }
}, { flush: 'sync' })
function canLeave(): boolean {
  return sessionInterrupted.value || (state.value !== 'Applying' && !creatingBackup.value)
}
defineExpose({ canLeave })
async function selectProposal(event: Event) {
  if (creatingBackup.value) return
  const input = event.target as HTMLInputElement
  const selected = input.files?.[0]
  input.value = ''
  await workspace.selectFile(selected)
}
async function dropProposal(event: DragEvent) {
  if (busy.value || creatingBackup.value) return
  await workspace.selectFile(event.dataTransfer?.files[0])
}
async function preview() {
  await workspace.preview()
  if (plan.value && snapshot.value) tab.value = 'preview'
}
function selectBackup(event: Event) {
  const input = event.target as HTMLInputElement
  const chosen = input.files?.[0]
  input.value = ''; saved.value = false; backupError.value = ''; workspace.clearProof()
  if (!chosen) { backupFile.value = undefined; return }
  if (!chosen.name.toLowerCase().endsWith('.nuvyn') || chosen.size <= MIGRATION_ENVELOPE_BYTES || chosen.size > MIGRATION_MAX_WIRE_BYTES) {
    backupError.value = t('ledger.import.invalid_backup'); backupFile.value = undefined; return
  }
  backupFile.value = chosen
}
async function verify() {
  if (!verificationAllowed.value || !backupFile.value) return
  const owner = ownerPassword.value, password = packagePassword.value
  ownerPassword.value = ''; packagePassword.value = ''; reviewed.value = false
  await workspace.verifyBackup(backupFile.value, owner, password)
}
async function refreshAfterReceipt() {
  if (!ownerIsCurrent() || sessionInterrupted.value || !receipt.value) return
  receiptRefresh.value = ''
  try {
    store.setOwnerIdentity(auth.user.value?.username ?? null)
    await store.refreshData()
    if (store.workspaceError.value || store.overviewError.value) receiptRefresh.value = t('ledger.import.receipt_refresh_failed')
  } catch { receiptRefresh.value = t('ledger.import.receipt_refresh_failed') }
}
watch(state, value => { if (value === 'ApplyUncertain' || value === 'Applying') tab.value = 'history' })
watch(receipt, value => {
  if (!value || !ownerIsCurrent() || sessionInterrupted.value) return
  backupFile.value = undefined; saved.value = false; reviewed.value = false
  ownerPassword.value = ''; packagePassword.value = ''; tab.value = 'history'
  // The server-confirmed result invalidates the independent Home budget
  // snapshot immediately, even if the Ledger store refresh fails.
  emit('applied')
  void refreshAfterReceipt()
})
</script>

<template>
  <section class="settings-section import-page" data-testid="ledger-import-workspace">
    <header class="settings-section-header">
      <h3>{{ t('settings.ledger_exchange') }}</h3>
      <div v-if="!sessionInterrupted" class="status-line" role="status" data-testid="ledger-import-state">{{ t(`ledger.import.state.${state}`) }}</div>
    </header>
    <NAlert v-if="sessionInterrupted" type="warning" :show-icon="false">{{ t('ledger.import.session_changed') }}<NButton size="small" :disabled="!canReopen" @click="reopenWorkspace">{{ t('ledger.import.reopen') }}</NButton></NAlert>
    <template v-else>
    <NAlert v-if="error" :type="pending ? 'warning' : 'error'" :show-icon="false" data-testid="ledger-import-error">{{ error }}</NAlert>
    <NAlert v-if="storageBlocked" type="warning" :show-icon="false">{{ t('ledger.import.blocked') }}</NAlert>
    <NTabs v-model:value="tab" type="line" :animated="false">
      <NTabPane name="exchange" :tab="t('ledger.import.exchange')" :tab-props="tabControls('exchange')" display-directive="show">
        <div class="panel">
          <section class="exchange-section">
            <h2>{{ t('ledger.import.snapshot') }}</h2>
            <p>{{ t('ledger.import.export_help') }}</p>
            <NButton size="small" :loading="busy && state !== 'Applying'" :disabled="busy || !!pending || creatingBackup" data-testid="ledger-import-export" @click="workspace.exportExchange">{{ t('ledger.import.export') }}</NButton>
          </section>
          <section class="exchange-section">
            <h2>{{ t(pending ? 'ledger.import.original_proposal' : 'ledger.import.proposal') }}</h2>
            <p>{{ t(pending ? 'ledger.import.original_help' : 'ledger.import.proposal_help') }}</p>
            <label class="drop file-picker" :class="{ 'is-disabled': busy || creatingBackup }" @dragover.prevent @drop.prevent="dropProposal">
              <span>{{ t('ledger.import.drop') }}</span>
              <small v-if="file">{{ file.name }}</small>
              <input type="file" accept=".json,application/json" :aria-label="t('ledger.import.select_proposal')" :disabled="busy || creatingBackup" data-testid="ledger-import-file" @change="selectProposal" />
            </label>
            <div class="import-actions">
              <NButton v-if="!pending" type="primary" size="small" :disabled="!canPreview || creatingBackup" :loading="state === 'Previewing'" data-testid="ledger-import-preview" @click="preview">{{ t('ledger.import.check') }}</NButton>
              <NButton v-if="file && !pending" size="small" :disabled="busy || creatingBackup" @click="workspace.selectFile(undefined)">{{ t('ledger.import.clear') }}</NButton>
            </div>
          </section>
        </div>
      </NTabPane>
      <NTabPane name="preview" :tab="t('ledger.import.preview')" :tab-props="tabControls('preview')" display-directive="show">
        <div v-if="plan && snapshot && !pending" class="panel">
          <div class="section-heading"><h2>{{ t('ledger.import.preview_result') }}</h2><NButton size="small" :disabled="!canPreview || creatingBackup" @click="preview">{{ t('ledger.import.recheck') }}</NButton></div>
          <LedgerImportPlanDetails :plan="plan" :snapshot="snapshot" />
          <section v-if="plan.overview.canContinue && state !== 'BaselineStale' && state !== 'ApplySucceeded'" class="exchange-section">
            <h2>{{ t('ledger.import.backup') }}</h2>
            <p>{{ t('ledger.import.backup_help') }}</p>
            <details><summary>{{ t('ledger.import.create_backup_prompt') }}</summary>
              <LedgerImportBackupCreate v-if="!pending" :disabled="busy" @busy="creatingBackup = $event" />
            </details>
            <div class="form-grid">
              <label class="file-label">{{ t('ledger.import.backup_file') }}
                <span class="file-picker backup-picker" :class="{ 'is-disabled': busy || creatingBackup }">
                  <span>{{ backupFile?.name ?? t('ledger.import.choose_backup') }}</span>
                  <input type="file" accept=".nuvyn" :aria-label="t('ledger.import.choose_backup')" data-testid="ledger-import-backup-file" :disabled="busy || creatingBackup" @change="selectBackup" />
                </span>
              </label>
              <label>{{ t('ledger.import.owner_password') }}<NInput v-model:value="ownerPassword" type="password" :disabled="busy" :input-props="{ autocomplete: 'current-password', 'aria-label': t('ledger.import.verify_owner_aria') }" /></label>
              <label>{{ t('ledger.import.backup_password') }}<NInput v-model:value="packagePassword" type="password" :disabled="busy" :input-props="{ autocomplete: 'off', 'aria-label': t('ledger.import.verify_package_aria') }" /></label>
            </div>
            <NAlert v-if="backupError" type="error" :show-icon="false">{{ backupError }}</NAlert>
            <NCheckbox v-model:checked="saved" :disabled="busy">{{ t('ledger.import.backed_up') }}</NCheckbox>
            <NButton size="small" :disabled="!verificationAllowed" :loading="state === 'BackupVerifying'" data-testid="ledger-import-verify-backup" @click="verify">{{ t('ledger.import.verify') }}</NButton>
            <div v-if="proof" class="proof-result" data-testid="ledger-import-proof">
              <strong>{{ t('ledger.import.proof_ok') }}</strong>
              <span>{{ t('ledger.import.proof_scope') }}</span>
              <span>{{ t('ledger.import.proof_deadline', { time: timeoutLabel }) }}</span>
              <details><summary>{{ t('ledger.import.diagnostics') }}</summary>{{ t('ledger.import.backup_id') }}：{{ proof.backupId }}</details>
            </div>
          </section>
          <section v-if="plan.overview.canContinue && !pending && state !== 'BaselineStale' && state !== 'ApplySucceeded'" class="exchange-section">
            <h2>{{ t('ledger.import.final_confirmation') }}</h2>
            <dl class="fingerprints">
              <dt>{{ t('ledger.import.changes') }}</dt><dd>{{ t('ledger.import.changes_summary', { accounts: plan.overview.accounts, categories: plan.overview.categories, transactions: plan.overview.logicalTransactions }) }}</dd>
              <dt>{{ t('ledger.import.reconciliation') }}</dt><dd>{{ t(plan.reconciliation.equal ? 'ledger.import.result_equal' : 'ledger.import.result_failed') }}</dd>
              <dt>{{ t('ledger.import.backup_verify') }}</dt><dd>{{ t(proof ? 'ledger.import.verified' : 'ledger.import.unverified') }}</dd>
              <dt>{{ t('ledger.import.preview_time') }}</dt><dd>{{ t('ledger.import.preview_validity', { time: dateTime(plan.asOf) }) }}</dd>
            </dl>
            <details><summary>{{ t('ledger.import.diagnostics') }}</summary>
              <dl class="fingerprints">
                <dt>{{ t('ledger.import.change_set') }}</dt><dd>{{ plan.changeSetFingerprint }}</dd>
                <dt>{{ t('ledger.import.plan_fingerprint') }}</dt><dd>{{ plan.planFingerprint }}</dd>
                <dt>{{ t('ledger.import.baseline') }}</dt><dd>{{ plan.baseline.fingerprint }}</dd>
              </dl>
            </details>
            <NCheckbox v-model:checked="reviewed" :disabled="!canApply">{{ t('ledger.import.approve') }}</NCheckbox>
            <NButton type="primary" :disabled="!canApply || !reviewed || creatingBackup" :loading="state === 'Applying'" data-testid="ledger-import-apply" @click="workspace.confirmApply">{{ t('ledger.import.apply') }}</NButton>
          </section>
        </div>
        <div v-else class="panel"><p>{{ t(pending ? 'ledger.import.preview_pending' : 'ledger.import.preview_empty') }}</p></div>
      </NTabPane>
      <NTabPane name="history" :tab="t('ledger.import.history')" :tab-props="tabControls('history')" display-directive="show">
        <div class="panel">
          <section v-if="pending" class="exchange-section">
            <h2>{{ t(state === 'Applying' ? 'ledger.import.pending_request' : 'ledger.import.pending_unknown') }}</h2>
            <p>{{ t('ledger.import.replay_help') }}</p>
            <div class="import-actions">
              <NButton size="small" :disabled="!canReplay" data-testid="ledger-import-replay" @click="workspace.replay">{{ t('ledger.import.replay') }}</NButton>
              <NButton text size="small" :disabled="busy" @click="tab = 'exchange'">{{ t('ledger.import.select_original') }}</NButton>
            </div>
            <details><summary>{{ t('ledger.import.diagnostics') }}</summary><dl class="fingerprints"><dt>{{ t('ledger.import.request_id') }}</dt><dd>{{ pending.key }}</dd><dt>{{ t('ledger.import.plan_fingerprint') }}</dt><dd>{{ pending.confirmedPlanFingerprint }}</dd><dt>{{ t('ledger.import.baseline') }}</dt><dd>{{ pending.baselineFingerprint }}</dd></dl></details>
          </section>
          <section v-if="receipt" class="exchange-section" data-testid="ledger-import-receipt">
            <NAlert type="success" :show-icon="false">{{ t('ledger.import.receipt_ok') }}</NAlert>
            <dl class="fingerprints"><dt>{{ t('ledger.import.committed_at') }}</dt><dd>{{ dateTime(receipt.committedAt) }}</dd><dt>{{ t('ledger.import.changes') }}</dt><dd>{{ t('ledger.import.changes_summary', { accounts: receipt.changed.accounts, categories: receipt.changed.categories, transactions: receipt.changed.logicalTransactions }) }}</dd></dl>
            <details><summary>{{ t('ledger.import.diagnostics') }}</summary><dl class="fingerprints"><dt>{{ t('ledger.import.request_id') }}</dt><dd>{{ receipt.idempotencyKey }}</dd><dt>{{ t('ledger.import.plan_fingerprint') }}</dt><dd>{{ receipt.planFingerprint }}</dd><dt>{{ t('ledger.import.result_fingerprint') }}</dt><dd>{{ receipt.resultFingerprint }}</dd><dt>{{ t('ledger.import.backup_id') }}</dt><dd>{{ receipt.backupId }}</dd></dl></details>
            <div v-if="receiptRefresh"><p>{{ receiptRefresh }}</p><NButton size="small" @click="refreshAfterReceipt">{{ t('ledger.import.retry_refresh') }}</NButton></div>
          </section>
          <section v-if="!receipt && !pending" class="exchange-section"><p>{{ t(state === 'ApplyFailed' ? 'ledger.import.failed_empty' : 'ledger.import.history_empty') }}</p></section>
          <details v-if="history.length"><summary>{{ t('ledger.import.history_count', { count: history.length }) }}</summary>
            <div v-for="entry in history" :key="entry.key" class="history-row">
              <strong>{{ t(entry.status === 'applied' ? 'ledger.import.status_applied' : 'ledger.import.status_failed') }} · {{ dateTime(entry.at) }}</strong>
              <span>{{ entry.detail }}</span><small>{{ t('ledger.import.request_id') }} {{ entry.key }}</small><small>{{ t('ledger.import.plan_fingerprint') }} {{ entry.planFingerprint }}</small>
            </div>
          </details>
          <p>{{ t('ledger.import.history_scope') }}</p>
        </div>
      </NTabPane>
    </NTabs>
    </template>
  </section>
</template>
<style scoped>
.import-page { width: 100%; min-width: 0; color: var(--text); gap: 10px; }
.import-page .settings-section-header { flex-direction: row; flex-wrap: wrap; align-items: center; gap: 8px; }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.status-line { color: var(--text-muted); font-size: .85rem; }
.import-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.panel { display: grid; gap: 12px; min-width: 0; padding: 6px 0; }
.exchange-section { display: grid; gap: 8px; justify-items: start; width: 100%; min-width: 0; border-bottom: 1px solid var(--border); padding: 8px 0 14px; }
h2 { font-size: 1rem; font-weight: 650; color: var(--text-h); margin: 0; }
p, small { color: var(--text-muted); font-size: .84rem; line-height: 1.6; margin: 0; }
.drop { border: 1px dashed var(--border); border-radius: 8px; padding: 14px; width: 100%; min-width: 0; box-sizing: border-box; display: grid; gap: 8px; overflow-wrap: anywhere; color: var(--text-h); }
/* Keep the real keyboard-accessible file input; hide only its browser-owned labels. */
.file-picker { position: relative; cursor: pointer; min-width: 0; }
.file-picker > input[type=file] { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; cursor: pointer; }
.file-picker:focus-within { outline: 2px solid var(--text-muted); outline-offset: 2px; }
.file-picker.is-disabled, .file-picker.is-disabled > input { cursor: not-allowed; }
.backup-picker { display: grid; align-items: center; min-height: 32px; padding: 6px 10px; border: 1px solid var(--border); border-radius: 5px; color: var(--text-h); overflow-wrap: anywhere; }
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr)); gap: 12px; width: 100%; }
.form-grid label { display: grid; gap: 6px; min-width: 0; font-size: .84rem; color: var(--text-muted); overflow-wrap: anywhere; }
.proof-result { display: grid; gap: 5px; min-width: 0; color: var(--text-muted); font-size: .84rem; overflow-wrap: anywhere; }
.proof-result strong { color: var(--text-h); }
.fingerprints { display: grid; grid-template-columns: minmax(90px, 170px) minmax(0,1fr); gap: 8px 16px; width: 100%; min-width: 0; font-size: .82rem; margin: 0; }
.fingerprints dt { color: var(--text-muted); }
.fingerprints dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; color: var(--text-h); }
details { width: 100%; }
.history-row { display: grid; gap: 4px; padding: 10px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; font-size: .83rem; }
summary { cursor: pointer; font-size: .84rem; color: var(--text-h); margin-bottom: 8px; }
@media(max-width:600px) {
  .form-grid { grid-template-columns: minmax(0,1fr); }
  .fingerprints { grid-template-columns: minmax(0,1fr); gap: 4px; }
  .fingerprints dd { margin-bottom: 6px; }
}
</style>
