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

const { t } = useI18n()
const emit = defineEmits<{ applied: []; reopen: [] }>()
const auth = useAuth(), store = useLedgerStore()
const ownerId = auth.user.value?.id ?? 0
const ownerIsCurrent = () => auth.state.value === 'authenticated'
  && auth.transitionKind.value === null && auth.user.value?.id === ownerId
const workspace = useLedgerImportWorkspace(ownerId, ownerIsCurrent)
const { state, file, snapshot, plan, proof, receipt, history, pending, storageBlocked, busy, error, canApply, canReplay } = workspace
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
const timeoutLabel = computed(() => proof.value ? new Date(proof.value.expiresAt).toLocaleString() : '—')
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
    backupError.value = '请选择尺寸符合要求的完整 .nuvyn 实例备份。'; backupFile.value = undefined; return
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
    if (store.workspaceError.value || store.overviewError.value) receiptRefresh.value = '导入已成功，账本刷新失败，请重试读取。'
  } catch { receiptRefresh.value = '导入已成功，账本刷新失败，请重试读取。' }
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
const stateLabels: Record<string, string> = {
  Empty: '等待提案', ExchangeLoaded: '文件已选择', Previewing: '正在预检', PreviewReady: '预检完成',
  PreviewExpired: '预检需要更新', BackupRequired: '等待备份验证', BackupVerifying: '正在验证备份',
  BackupVerified: '备份已验证', Applying: '正在处理导入请求', ApplyUncertain: '结果不确定',
  ApplySucceeded: '导入成功', ApplyFailed: '未提交修改', BaselineStale: '基线已变化',
}
</script>

<template>
  <section class="settings-section import-page" data-testid="ledger-import-workspace">
    <header class="settings-section-header">
      <h3>{{ t('settings.ledger_exchange') }}</h3>
    </header>
    <NAlert v-if="sessionInterrupted" type="warning" :show-icon="false">会话状态已变化。请重新打开导入工作区，原请求不会自动执行。<NButton size="small" :disabled="!canReopen" @click="reopenWorkspace">重新打开</NButton></NAlert>
    <template v-else>
    <div class="status-line" role="status" data-testid="ledger-import-state">{{ stateLabels[state] }}</div>
    <NAlert v-if="error" :type="pending ? 'warning' : 'error'" :show-icon="false" data-testid="ledger-import-error">{{ error }}</NAlert>
    <NAlert v-if="storageBlocked" type="warning" :show-icon="false">浏览器安全恢复记录不可用，禁止新导入。不要清空原请求标识来绕过保护。</NAlert>
    <NTabs v-model:value="tab" type="line" :animated="false">
      <NTabPane name="exchange" tab="Exchange" :tab-props="tabControls('exchange')" display-directive="show">
        <div class="panel">
          <section class="exchange-section">
            <h2>Exchange 文件</h2>
            <p>导出账本快照，交给你选择的外部 AI 整理分类、名称、交易对象和备注。文件含财务数据，请妥善保管；它不是完整实例备份。禁止改变金额、日期、资金流向和身份。</p>
            <NButton size="small" :loading="busy && state !== 'Applying'" :disabled="busy || !!pending || creatingBackup" data-testid="ledger-import-export" @click="workspace.exportExchange">导出 Exchange v1</NButton>
          </section>
          <section class="exchange-section">
            <h2>{{ pending ? '重新选择原始提案' : 'Change Set v1' }}</h2>
            <p>{{ pending ? '恢复原请求必须使用完全相同的文件，不会自动重新执行。' : '上传 AI 生成的 Change Set（JSON，最多 2 MiB）。预检完全只读。' }}</p>
            <label class="drop" @dragover.prevent @drop.prevent="dropProposal">
              <span>{{ file?.name ?? '选择或拖放 Change Set 文件' }}</span>
              <input type="file" accept=".json,application/json" aria-label="选择 Change Set" :disabled="busy || creatingBackup" data-testid="ledger-import-file" @change="selectProposal" />
            </label>
            <NButton v-if="!pending" type="primary" size="small" :disabled="!file || busy || storageBlocked || creatingBackup" :loading="state === 'Previewing'" data-testid="ledger-import-preview" @click="preview">预检差异</NButton>
            <NButton v-if="file && !pending" size="small" :disabled="busy || creatingBackup" @click="workspace.selectFile(undefined)">清空提案</NButton>
          </section>
        </div>
      </NTabPane>
      <NTabPane name="preview" tab="Preview" :tab-props="tabControls('preview')" display-directive="show">
        <div v-if="plan && snapshot && !pending" class="panel">
          <div class="section-heading"><h2>完整预检结果</h2><NButton size="small" :disabled="busy || creatingBackup" @click="preview">重新预检</NButton></div>
          <LedgerImportPlanDetails :plan="plan" :snapshot="snapshot" />
          <section v-if="plan.overview.canContinue && state !== 'BaselineStale' && state !== 'ApplySucceeded'" class="exchange-section">
            <h2>完整实例备份</h2>
            <p>导入前需要验证已独立保存的完整加密 .nuvyn 备份。恢复该备份会恢复整个 Nuvyn 实例，可能覆盖之后其他模块的更新，不是 Ledger 单独撤销。</p>
            <details><summary>尚无备份？Create Backup</summary>
              <LedgerImportBackupCreate v-if="!pending" :disabled="busy" @busy="creatingBackup = $event" />
            </details>
            <div class="form-grid">
              <label class="file-label">备份文件
                <input type="file" accept=".nuvyn" aria-label="选择完整实例备份" data-testid="ledger-import-backup-file" :disabled="busy || creatingBackup" @change="selectBackup" />
                <small>{{ backupFile?.name ?? '未选择文件' }}</small>
              </label>
              <label>账户密码<NInput v-model:value="ownerPassword" type="password" :disabled="busy" :input-props="{ autocomplete: 'current-password', 'aria-label': '备份验证账户密码' }" /></label>
              <label>备份密码<NInput v-model:value="packagePassword" type="password" :disabled="busy" :input-props="{ autocomplete: 'off', 'aria-label': '备份验证包密码' }" /></label>
            </div>
            <NAlert v-if="backupError" type="error" :show-icon="false">{{ backupError }}</NAlert>
            <NCheckbox v-model:checked="saved" :disabled="busy">我已安全保存这份完整实例备份</NCheckbox>
            <NButton size="small" :disabled="!verificationAllowed" :loading="state === 'BackupVerifying'" data-testid="ledger-import-verify-backup" @click="verify">验证备份</NButton>
            <div v-if="proof" class="proof-result" data-testid="ledger-import-proof">
              <strong>服务端验证通过</strong>
              <span>完整格式 · 加密完整性 · 实例身份及账本基线匹配 · 已签发证明</span>
              <span>备份 ID：{{ proof.backupId }}</span><span>证明期限：{{ timeoutLabel }}（实际有效性由服务端判断）</span>
            </div>
          </section>
          <section v-if="plan.overview.canContinue && !pending && state !== 'BaselineStale' && state !== 'ApplySucceeded'" class="exchange-section">
            <h2>最终确认</h2>
            <dl class="fingerprints">
              <dt>Change Set</dt><dd>{{ plan.changeSetFingerprint }}</dd>
              <dt>Plan Fingerprint</dt><dd>{{ plan.planFingerprint }}</dd>
              <dt>账本基线</dt><dd>{{ plan.baseline.fingerprint }}</dd>
              <dt>预计变更</dt><dd>{{ plan.overview.accounts }} 账户 · {{ plan.overview.categories }} 分类 · {{ plan.overview.logicalTransactions }} 逻辑交易</dd>
              <dt>预检时间</dt><dd>{{ new Date(plan.asOf).toLocaleString() }}（最长 15 分钟、同一 Ledger 业务日）</dd>
              <dt>财务对账</dt><dd>{{ plan.reconciliation.equal ? '一致' : '未通过' }}</dd>
              <dt>备份验证</dt><dd>{{ proof ? '已验证' : '未验证' }}</dd>
            </dl>
            <NCheckbox v-model:checked="reviewed" :disabled="!canApply">我已核对全部差异及财务对账，同意仅修改已确认的组织性字段。</NCheckbox>
            <NButton type="primary" :disabled="!canApply || !reviewed || creatingBackup" :loading="state === 'Applying'" data-testid="ledger-import-apply" @click="workspace.confirmApply">Apply Import</NButton>
          </section>
        </div>
        <div v-else class="panel"><p>{{ pending ? '原请求正在处理或结果不确定，请前往 History 查看。' : '请先在 Exchange 中上传并完成只读预检。' }}</p></div>
      </NTabPane>
      <NTabPane name="history" tab="History" :tab-props="tabControls('history')" display-directive="show">
        <div class="panel">
          <section v-if="pending" class="exchange-section">
            <h2>{{ state === 'Applying' ? '正在处理请求' : '结果不确定' }}</h2>
            <p>不要创建新请求、换证明或重新确认。网络恢复后选择原始提案，使用原请求标识重放；服务端以原子回执确认结果。</p>
            <dl class="fingerprints"><dt>原请求 ID</dt><dd>{{ pending.key }}</dd><dt>计划指纹</dt><dd>{{ pending.confirmedPlanFingerprint }}</dd><dt>账本基线</dt><dd>{{ pending.baselineFingerprint }}</dd></dl>
            <NButton size="small" :disabled="!canReplay" data-testid="ledger-import-replay" @click="workspace.replay">重放原请求</NButton>
            <NButton text size="small" :disabled="busy" @click="tab = 'exchange'">选择原始文件</NButton>
          </section>
          <section v-if="receipt" class="exchange-section" data-testid="ledger-import-receipt">
            <NAlert type="success" :show-icon="false">导入已成功提交，服务端财务对账通过。</NAlert>
            <dl class="fingerprints"><dt>提交时间</dt><dd>{{ new Date(receipt.committedAt).toLocaleString() }}</dd><dt>请求 ID</dt><dd>{{ receipt.idempotencyKey }}</dd><dt>计划指纹</dt><dd>{{ receipt.planFingerprint }}</dd><dt>结果指纹</dt><dd>{{ receipt.resultFingerprint }}</dd><dt>备份 ID</dt><dd>{{ receipt.backupId }}</dd><dt>变化</dt><dd>{{ receipt.changed.accounts }} 账户 · {{ receipt.changed.categories }} 分类 · {{ receipt.changed.logicalTransactions }} 交易</dd></dl>
            <div v-if="receiptRefresh"><p>{{ receiptRefresh }}</p><NButton size="small" @click="refreshAfterReceipt">重试刷新</NButton></div>
          </section>
          <section v-if="!receipt && !pending" class="exchange-section"><p>{{ state === 'ApplyFailed' ? '本次导入未提交修改，查看错误提示后重试。' : '本会话暂无已确认的导入结果。' }}</p></section>
          <details v-if="history.length"><summary>本会话记录 · {{ history.length }}</summary>
            <div v-for="entry in history" :key="entry.key" class="history-row">
              <strong>{{ entry.status === 'applied' ? '成功' : '未提交' }} · {{ new Date(entry.at).toLocaleString() }}</strong>
              <span>{{ entry.detail }}</span><small>请求 {{ entry.key }}</small><small>计划 {{ entry.planFingerprint }}</small>
            </div>
          </details>
          <p>History 仅保留当前会话的结果及尚未解决的原请求标识，不建立第二套历史数据库。</p>
        </div>
      </NTabPane>
    </NTabs>
    </template>
  </section>
</template>
<style scoped>
.import-page { width: 100%; min-width: 0; color: var(--text); }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.status-line { color: var(--text-muted); font-size: .85rem; padding: 8px 0; }
.panel { display: grid; gap: 16px; min-width: 0; padding: 6px 0; }
.exchange-section { display: grid; gap: 10px; justify-items: start; width: 100%; min-width: 0; border-bottom: 1px solid var(--border); padding: 10px 0 18px; }
h2 { font-size: 1rem; font-weight: 650; color: var(--text-h); margin: 0; }
p, small { color: var(--text-muted); font-size: .84rem; line-height: 1.6; margin: 0; }
.drop { border: 1px dashed var(--border); border-radius: 8px; padding: 14px; width: 100%; min-width: 0; box-sizing: border-box; display: grid; gap: 8px; overflow-wrap: anywhere; color: var(--text-h); }
input[type=file]::file-selector-button { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 5px; padding: 5px 10px; cursor: pointer; margin-right: 8px; }
input[type=file] { width: 100%; max-width: 100%; min-width: 0; color: var(--text-muted); font-size: .82rem; }
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr)); gap: 12px; width: 100%; }
.form-grid label { display: grid; gap: 6px; min-width: 0; font-size: .84rem; color: var(--text-muted); overflow-wrap: anywhere; }
.proof-result { display: grid; gap: 5px; min-width: 0; color: var(--text-muted); font-size: .84rem; overflow-wrap: anywhere; }
.proof-result strong { color: var(--text-h); }
.fingerprints { display: grid; grid-template-columns: minmax(90px, 170px) minmax(0,1fr); gap: 8px 16px; width: 100%; min-width: 0; font-size: .82rem; }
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
