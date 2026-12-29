<script setup lang="ts">
import { ledgerTransferName } from '../../../shared/ledgerTransactionText'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NAlert, NButton, NCard, NIcon, NModal, NStatistic } from 'naive-ui'
import { X } from '@vicons/tabler'
import { deductionTotal } from '../../../shared/ledgerIncome'
import { ledgerTransactionContributesToStatistics } from '../../../shared/ledgerAnalytics'
import type { LedgerTransactionDto } from '../../../shared/ledgerProtocol'
import { useConfirm, type CancellableConfirm } from '../../composables/useConfirm'
import { useI18n } from '../../composables/useI18n'
import { useToast } from '../../composables/useToast'
import { ledgerErrorMessage } from '../../features/ledger/ledgerErrors'
import { formatLedgerMoney } from '../../features/ledger/money'
import { ledgerTransactionPresentationKind } from '../../features/ledger/presentation'
import { formatLedgerDateTime } from '../../features/ledger/time'
import { useLedgerStore } from '../../features/ledger/ledgerStore'
import { createLedgerTransactionPrefill, readLedgerTransferGroup, type LedgerTransactionPrefill } from '../../features/ledger/transactionPrefill'
import LedgerTransactionEditForm from './LedgerTransactionEditForm.vue'

const props = defineProps<{
  open: boolean
  transaction: LedgerTransactionDto | null
}>()
const emit = defineEmits<{
  close: []
  repeat: [prefill: LedgerTransactionPrefill]
  afterLeave: []
  updated: [transaction: LedgerTransactionDto]
  deleted: [transaction: LedgerTransactionDto]
}>()

const store = useLedgerStore()
const toast = useToast()
const { t } = useI18n()
const { confirm, confirmCancellable } = useConfirm()
const detailFocusTarget = ref<HTMLElement | null>(null)
const currentTransaction = ref<LedgerTransactionDto | null>(null)
const groupTransactions = ref<readonly LedgerTransactionDto[]>([])
const groupStatus = ref<'loading' | 'ready' | 'error'>('ready')
let groupRequestSerial = 0
const editSession = ref<{ transaction: LedgerTransactionDto; group: readonly LedgerTransactionDto[] } | null>(null)
const editDirty = ref(false)
let pendingDiscard: CancellableConfirm | null = null
const actionError = ref('')
const restoringId = ref<string | null>(null)
const updatingStatistics = ref(false)

const transaction = computed(() => currentTransaction.value ?? props.transaction)
const associatedAccounts = computed(() => {
  const value = transaction.value
  if (!value) return []
  const ids = value.type === 'transfer'
    ? [value.fromAccountId, value.toAccountId]
    : [value.accountId]
  return store.accounts.value.filter((account) => ids.includes(account.id))
})
const archivedAccounts = computed(() => associatedAccounts.value.filter((account) => account.archivedAt !== null))
const ordinaryTransaction = computed(() => transaction.value !== null && transaction.value.type !== 'adjustment')
const deleted = computed(() => transaction.value?.deletedAt !== null)
const groupedCompanion = computed(() => (transaction.value?.type === 'expense' || transaction.value?.type === 'income')
  && transaction.value.groupId !== undefined)
const canEdit = computed(() => ordinaryTransaction.value && !deleted.value && !groupedCompanion.value)
const editReady = computed(() => canEdit.value && (
  transaction.value?.type !== 'transfer' || !transaction.value.groupId || groupStatus.value === 'ready'
))
const repeatPrefill = computed(() => {
  const current = transaction.value
  const settings = store.settings.value
  if (!props.open || !current || !settings || !editReady.value || store.hasUnresolvedCreate.value) return null
  return createLedgerTransactionPrefill(current, groupTransactions.value, settings.baseCurrency)
})
const composition = computed(() => {
  const item = transaction.value
  if (item?.type !== 'income' || !item.deductions?.length) return null
  const total = deductionTotal(item.deductions)
  const money = (value: number) => formatLedgerMoney(value, store.settings.value?.baseCurrency ?? 'CNY')
  return {
    gross: money(item.amountMinor + total), total: money(total), net: money(item.amountMinor),
    items: item.deductions.map(row => ({ id: row.id, name: row.name, amount: money(row.amountMinor) })),
  }
})
const groupedFee = computed(() => groupTransactions.value.find((item) => item.type === 'expense' || item.type === 'income') ?? null)
const repaymentChargeMinor = computed(() => {
  const value = transaction.value
  if (value?.type !== 'transfer' || value.transferKind !== 'repayment') return 0
  if (value.bundle) return value.bundle.chargeMinor
  // Edit and refresh can return the atomic DTO; keep using its loaded companion.
  const fee = groupedFee.value
  return fee ? (fee.type === 'income' ? -fee.amountMinor : fee.amountMinor) : 0
})
const groupedTotalMinor = computed(() => {
  const value = transaction.value
  if (value?.type !== 'transfer') return null
  if (value.bundle) return value.bundle.totalMinor
  const fee = groupedFee.value
  if (!fee) return null
  const totalMinor = value.amountMinor + (fee.type === 'income' ? -fee.amountMinor : fee.amountMinor)
  return Number.isSafeInteger(totalMinor) ? totalMinor : null
})
const canDelete = computed(() => canEdit.value && archivedAccounts.value.length === 0)
const canUpdateStatistics = computed(() => !groupedCompanion.value && transaction.value?.deletedAt === null
  && ledgerTransactionContributesToStatistics(transaction.value))

function accountName(id: string): string {
  return store.accounts.value.find((account) => account.id === id)?.name ?? '未知账户'
}

function categoryName(id: string): string {
  return store.categories.value.find((category) => category.id === id)?.name ?? '未知分类'
}

function typeLabel(value: LedgerTransactionDto): string {
  if (value.type === 'income') return '收入'
  if (value.type === 'expense') return '支出'
  if (value.type === 'transfer') return ledgerTransferName(value.transferKind)
  return '余额调整'
}

function amountLabel(value: LedgerTransactionDto): string {
  const currency = store.settings.value?.baseCurrency ?? 'CNY'
  if (value.type === 'income') return `+${formatLedgerMoney(value.amountMinor, currency)}`
  if (value.type === 'expense') return `-${formatLedgerMoney(value.amountMinor, currency)}`
  if (value.type === 'transfer') {
    return formatLedgerMoney(groupedTotalMinor.value ?? value.amountMinor, currency)
  }
  return formatLedgerMoney(value.amountMinor, currency)
}

async function loadGroup(value: LedgerTransactionDto | null): Promise<void> {
  const serial = ++groupRequestSerial
  groupTransactions.value = []
  groupStatus.value = value?.groupId ? 'loading' : 'ready'
  if (!value?.groupId) return
  try {
    const group = await store.getTransactionGroup(value.groupId)
    if (serial !== groupRequestSerial) return
    if (value.type === 'transfer' && value.deletedAt === null && !readLedgerTransferGroup(value, group)) {
      groupStatus.value = 'error'
      return
    }
    groupTransactions.value = group
    groupStatus.value = 'ready'
  } catch {
    if (serial === groupRequestSerial) groupStatus.value = 'error'
  }
}

watch(() => props.transaction, (value, previous) => {
  currentTransaction.value = value
  if (value?.id !== previous?.id) {
    editSession.value = null
    editDirty.value = false
    actionError.value = ''
  }
}, { immediate: true })

watch([
  () => props.open,
  () => transaction.value?.id,
  () => transaction.value?.groupId,
  () => transaction.value?.version,
], ([open]) => {
  if (!open && transaction.value) {
    // Keep the loaded amounts visible through the modal's leave transition.
    groupRequestSerial++
    return
  }
  void loadGroup(open ? transaction.value : null)
}, { immediate: true })

watch(() => props.open, async (open) => {
  editSession.value = null
  editDirty.value = false
  actionError.value = ''
  if (open) focusInitialDetail()
})

function startEdit(): void {
  const current = transaction.value
  if (!current || !editReady.value || restoringId.value || updatingStatistics.value) return
  // Use the same group read for the transfer and its fee when both are present.
  const group = groupTransactions.value
  const primary = group.find((item) => item.id === current.id && item.type === current.type) ?? current
  if (primary.deletedAt !== null) return
  editDirty.value = false
  editSession.value = { transaction: primary, group }
}

function repeatTransaction(): void {
  if (repeatPrefill.value && !restoringId.value && !updatingStatistics.value) emit('repeat', repeatPrefill.value)
}

function focusInitialDetail(): void {
  void nextTick(() => detailFocusTarget.value?.focus())
}

watch(editSession, () => pendingDiscard?.cancel(), { flush: 'sync' })
onBeforeUnmount(() => {
  groupRequestSerial++
  pendingDiscard?.cancel()
})

async function requestExit(destination: 'read' | 'close'): Promise<void> {
  if (!props.open || pendingDiscard || restoringId.value) return
  const session = editSession.value
  if (session && editDirty.value) {
    const request = confirmCancellable('放弃这笔尚未保存的修改？', '已填写的内容将不会保存。')
    pendingDiscard = request
    try {
      const confirmed = await request.promise
      if (!confirmed || !props.open || editSession.value !== session) return
    } finally {
      pendingDiscard = null
    }
  }

  if (destination === 'close') {
    emit('close')
  } else {
    editDirty.value = false
    editSession.value = null
    focusInitialDetail()
  }
}

function requestClose(): Promise<void> {
  return requestExit('close')
}

defineExpose({ requestClose })

function requestEditCancel(): Promise<void> {
  return requestExit('read')
}

function handleMaskClick(event: MouseEvent | TouchEvent): void {
  const target = event.target
  // The scroll wrapper can receive backdrop clicks. Use container ownership
  // to exclude other teleported dialogs from Naive's outside-click callback.
  if (!(target instanceof Element)) return
  const container = detailFocusTarget.value?.closest('.n-modal-container')
  if (!container || target.closest('.n-modal-container') !== container) return
  // A backdrop tap can open the confirm on touchend. Suppress the synthetic
  // mouse events so the same tap cannot also dismiss that new confirm.
  if (event.type === 'touchend') event.preventDefault()
  void requestClose()
}

async function restoreAccount(id: string): Promise<void> {
  const current = transaction.value
  const account = store.accounts.value.find((item) => item.id === id)
  if (!current || !account || restoringId.value) return
  restoringId.value = id
  actionError.value = ''
  try {
    await store.restoreAccount(id, account.version)
    const refreshed = groupedCompanion.value
      ? current
      : await store.getTransaction(current.id)
    currentTransaction.value = refreshed
    emit('updated', refreshed)
    toast.success('账户已恢复，交易信息已刷新')
  } catch (cause) {
    actionError.value = ledgerErrorMessage(cause, '账户没有恢复，请刷新后重试。')
  } finally {
    restoringId.value = null
  }
}

function onSaved(updated: LedgerTransactionDto): void {
  if (transaction.value?.id !== updated.id) return
  currentTransaction.value = updated
  editSession.value = null
  editDirty.value = false
  emit('updated', updated)
  toast.success('交易已更新')
}

async function toggleStatistics(): Promise<void> {
  const current = transaction.value
  if (!current || !canUpdateStatistics.value || updatingStatistics.value || restoringId.value) return
  updatingStatistics.value = true
  actionError.value = ''
  const excluded = !current.excludedFromStatistics
  try {
    const result = await store.setTransactionStatisticsExcluded(current.id, excluded)
    const latest = transaction.value
    if (!props.open || !latest || latest.id !== current.id) return
    const updated = { ...latest, excludedFromStatistics: result.excludedFromStatistics }
    currentTransaction.value = updated
    emit('updated', updated)
    toast.success(excluded ? '已设为不计入统计' : '已恢复计入统计')
  } catch (cause) {
    if (props.open && transaction.value?.id === current.id) {
      actionError.value = ledgerErrorMessage(cause, excluded ? '交易没有排除，请刷新后重试。' : '交易没有恢复统计，请刷新后重试。')
    }
  } finally {
    updatingStatistics.value = false
  }
}

async function remove(): Promise<void> {
  const current = transaction.value
  if (!current || !canDelete.value || restoringId.value || updatingStatistics.value) return
  const confirmed = await confirm('删除这笔交易？', '删除记录会影响账户余额和相关汇总；本次操作不会提供恢复入口。', {
    destructive: true,
    confirmLabel: '删除记录',
  })
  if (!confirmed) return
  actionError.value = ''
  try {
    const deletedTransaction = await store.deleteTransaction(current.id, current.version)
    toast.success('交易已删除')
    emit('deleted', deletedTransaction)
    await requestClose()
  } catch (cause) {
    actionError.value = ledgerErrorMessage(cause, '交易没有删除，请刷新后重试。')
  }
}
</script>

<template>
  <NModal
    v-if="transaction"
    :show="props.open && Boolean(transaction)"
    :mask-closable="false"
    :close-on-esc="false"
    :auto-focus="false"
    :trap-focus="true"
    :on-esc="requestClose"
    :on-mask-click="handleMaskClick"
    :on-after-enter="focusInitialDetail"
    :on-after-leave="() => emit('afterLeave')"
  >
    <NCard
      class="ledger-detail-sheet-card ledger-detail-sheet ledger-transaction-modal ledger-scroll-area"
      data-testid="ledger-transaction-detail-sheet"
      :bordered="false"
      size="small"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ledger-transaction-detail-title"
    >
      <template #header>
          <div>
            <p class="ledger-eyebrow">交易详情</p>
            <h2 class="ledger-transaction-modal-title" id="ledger-transaction-detail-title">{{ typeLabel(transaction) }}</h2>
          </div>
      </template>
      <template #header-extra>
          <NButton class="ledger-close-button" attr-type="button" size="small" :bordered="false" aria-label="关闭交易详情" @click="requestClose"><NIcon aria-hidden="true" :size="18"><X /></NIcon></NButton>
      </template>

      <div ref="detailFocusTarget" class="ledger-detail-content" tabindex="-1">
        <LedgerTransactionEditForm v-if="editSession" :key="editSession.transaction.id" :transaction="editSession.transaction" :group-transactions="editSession.group" @saved="onSaved" @dirty="editDirty = $event" @cancel="requestEditCancel" />
        <template v-else>
          <NCard class="ledger-transaction-hero" :bordered="false" size="small">
            <NStatistic label="金额" :value="amountLabel(transaction)" :class="`is-${ledgerTransactionPresentationKind(transaction)}`" />
            <small>{{ formatLedgerDateTime(transaction.occurredAt, store.settings.value?.timezone ?? 'UTC') }}</small>
          </NCard>

          <section v-if="composition" class="ledger-detail-list income-composition">
            <h3>收入构成</h3>
            <div class="ledger-detail-row"><span>应发金额</span><strong>{{ composition.gross }}</strong></div>
            <div v-for="item in composition.items" :key="item.id" class="ledger-detail-row">
              <span>{{ item.name }}</span><strong>−{{ item.amount }}</strong>
            </div>
            <div class="ledger-detail-row"><span>扣减合计</span><strong>{{ composition.total }}</strong></div>
            <div class="ledger-detail-row"><span>实际到账</span><strong>{{ composition.net }}</strong></div>
          </section>

          <div class="ledger-detail-list">
            <div v-if="transaction.type === 'expense'" class="ledger-detail-row"><span>交易地点</span><strong>{{ transaction.location || '未填写' }}</strong></div>
            <template v-if="transaction.type === 'income' || transaction.type === 'expense'">
              <div class="ledger-detail-row"><span>账户</span><strong>{{ accountName(transaction.accountId) }}<em v-if="associatedAccounts.some((account) => account.archivedAt !== null)">（已归档）</em></strong></div>
              <div class="ledger-detail-row"><span>分类</span><strong>{{ categoryName(transaction.categoryId) }}</strong></div>
              <div class="ledger-detail-row"><span>交易对象</span><strong>{{ transaction.payee || '未填写' }}</strong></div>
            </template>
            <template v-else-if="transaction.type === 'transfer'">
              <div class="ledger-detail-row"><span>转账类型</span><strong>{{ typeLabel(transaction) }}</strong></div>
              <div class="ledger-detail-row"><span>交易对象</span><strong>{{ transaction.payee || ledgerTransferName(transaction.transferKind) }}</strong></div>
              <div v-if="groupedFee" class="ledger-detail-row"><span>{{ transaction.transferKind === 'repayment' ? '还款本金' : '到账金额' }}</span><strong>{{ formatLedgerMoney(transaction.amountMinor, store.settings.value?.baseCurrency ?? 'CNY') }}</strong></div>
              <div v-if="repaymentChargeMinor !== 0" class="ledger-detail-row"><span>{{ t(repaymentChargeMinor > 0 ? 'ledger.transaction_detail.repayment_interest' : 'ledger.transaction_detail.repayment_discount') }}</span><strong>{{ formatLedgerMoney(Math.abs(repaymentChargeMinor), store.settings.value?.baseCurrency ?? 'CNY') }}</strong></div>
              <div v-else-if="transaction.transferKind !== 'repayment' && groupedFee" class="ledger-detail-row"><span>手续费</span><strong>{{ formatLedgerMoney(groupedFee.type === 'income' ? -groupedFee.amountMinor : groupedFee.amountMinor, store.settings.value?.baseCurrency ?? 'CNY') }}</strong></div>
              <div v-if="groupedFee" class="ledger-detail-row"><span>实际扣款</span><strong>{{ formatLedgerMoney(groupedTotalMinor ?? transaction.amountMinor, store.settings.value?.baseCurrency ?? 'CNY') }}</strong></div>
              <div class="ledger-detail-row"><span>转出账户</span><strong>{{ accountName(transaction.fromAccountId) }}</strong></div>
              <div class="ledger-detail-row"><span>转入账户</span><strong>{{ accountName(transaction.toAccountId) }}</strong></div>
            </template>
            <template v-else>
              <div class="ledger-detail-row"><span>账户</span><strong>{{ accountName(transaction.accountId) }}</strong></div>
              <div class="ledger-detail-row"><span>状态</span><strong>余额调整由账户调整流程维护</strong></div>
            </template>
            <div v-if="transaction.type === 'expense' && transaction.excludedFromBudget" class="ledger-detail-row">
              <span>预算</span><strong>已排除预算</strong>
            </div>
            <div v-if="transaction.type === 'transfer' && transaction.interestExcludedFromBudget" class="ledger-detail-row">
              <span>预算</span><strong>利息已排除预算</strong>
            </div>
            <div class="ledger-detail-row"><span>备注</span><strong class="ledger-detail-note">{{ transaction.note || '未填写' }}</strong></div>
          </div>

          <NAlert
            v-if="transaction.excludedFromStatistics"
            class="ledger-statistics-exclusion-hint"
            type="info"
            :show-icon="false"
            role="status"
            data-testid="ledger-statistics-exclusion-hint"
          >此记录不计入收入、支出、还款及分析统计；账户余额和真实资金变化不受影响。</NAlert>

          <NAlert v-if="archivedAccounts.length" class="ledger-archived-warning" type="warning" :show-icon="false" role="alert">
            <template #header>关联账户已归档</template>
            <p>历史记录仍可查看。恢复账户后，才能修改交易的财务字段或删除这笔记录。</p>
            <div v-for="account in archivedAccounts" :key="account.id" class="ledger-restore-row">
              <span>{{ account.name }}（已归档）</span>
              <NButton class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" :disabled="Boolean(restoringId)" @click="restoreAccount(account.id)">{{ restoringId === account.id ? '正在恢复…' : '恢复账户' }}</NButton>
            </div>
          </NAlert>

          <NAlert v-if="transaction.type === 'adjustment'" class="ledger-form-info" type="info" :show-icon="false">余额调整为只读记录，不能通过普通交易编辑或删除。</NAlert>
          <NAlert v-if="actionError" class="ledger-form-error" type="error" :show-icon="false" role="alert">{{ actionError }}</NAlert>
          <NAlert v-if="canEdit && transaction.type === 'transfer' && groupStatus === 'error'" class="ledger-form-error" type="error" :show-icon="false" role="alert">
            关联交易暂时无法加载。
            <NButton class="ledger-secondary-button" attr-type="button" size="small" text @click="loadGroup(transaction)">重试</NButton>
          </NAlert>
          <div class="ledger-form-actions">
            <NButton v-if="canEdit" class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" :disabled="!repeatPrefill || Boolean(restoringId) || updatingStatistics" @click="repeatTransaction">再记一笔</NButton>
            <NButton v-if="canEdit || groupedCompanion" class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" :disabled="Boolean(restoringId) || updatingStatistics || !editReady" :loading="canEdit && groupStatus === 'loading'" :title="groupedCompanion ? '请从关联的还款记录中统一操作' : undefined" @click="startEdit">编辑交易</NButton>
            <NButton v-if="canUpdateStatistics" class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" :loading="updatingStatistics" :disabled="updatingStatistics || Boolean(restoringId)" @click="toggleStatistics">{{ transaction.excludedFromStatistics ? '恢复计入统计' : '不计入统计' }}</NButton>
            <NButton v-if="canDelete" class="ledger-danger-button" attr-type="button" size="small" :bordered="false" :disabled="Boolean(restoringId) || updatingStatistics" @click="remove">删除记录</NButton>
            <NButton v-else-if="canEdit && archivedAccounts.length" class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" disabled>恢复账户后可删除</NButton>
            <NButton v-else-if="groupedCompanion" class="ledger-danger-button" attr-type="button" size="small" :bordered="false" disabled title="请从关联的还款记录中统一操作">删除记录</NButton>
          </div>
        </template>
      </div>
    </NCard>
  </NModal>
</template>

<style scoped>
.ledger-detail-sheet-card :deep(.n-card__content) { display: grid; gap: 16px; }
.ledger-eyebrow { margin: 0 0 5px; color: var(--accent); font-size: .72rem; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; }
.ledger-detail-content { display: grid; gap: 16px; outline: none; }
.ledger-transaction-hero { border: 1px solid color-mix(in srgb, var(--accent) 16%, var(--border)); border-radius: 12px; background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 10%, transparent), transparent 68%), color-mix(in srgb, var(--bg-soft) 58%, transparent); }
.ledger-transaction-hero :deep(.n-card__content) { display: grid; gap: 6px; padding: 18px; }
.ledger-transaction-hero :deep(.n-statistic-label) { color: var(--text-muted); font-size: .76rem; }
.ledger-transaction-hero :deep(.n-statistic-value) { color: var(--text-h); font-size: 1.8rem; font-variant-numeric: tabular-nums; letter-spacing: -.025em; }
.ledger-transaction-hero :deep(.n-statistic-value__content) { color: inherit; }
.ledger-transaction-hero :deep(.n-statistic.is-income .n-statistic-value) { color: var(--ledger-income); }
.ledger-transaction-hero :deep(.n-statistic.is-expense .n-statistic-value) { color: var(--ledger-expense); }
.ledger-transaction-hero :deep(.n-statistic.is-repayment .n-statistic-value) { color: var(--ledger-repayment); }
.ledger-transaction-hero :deep(.n-statistic.is-transfer .n-statistic-value) { color: var(--ledger-transfer); }
.ledger-transaction-hero small { color: var(--text-muted); font-size: .75rem; }
.ledger-detail-list { display: grid; margin: 0; padding: 5px 14px; border: 1px solid color-mix(in srgb, var(--border) 48%, transparent); border-radius: 11px; background: color-mix(in srgb, var(--bg) 18%, transparent); }
.ledger-detail-row { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 16px; align-items: baseline; padding: 10px 0; }
.ledger-detail-row:not(:last-child) { border-bottom: 1px solid color-mix(in srgb, var(--border) 34%, transparent); }
.ledger-detail-row > span { color: var(--text-muted); font-size: .76rem; }
.ledger-detail-row > strong { min-width: 0; color: var(--text-h); font-size: .82rem; font-weight: 550; line-height: 1.45; overflow-wrap: anywhere; white-space: pre-wrap; }
.income-composition h3 { margin: 6px 0; font-size: .83rem; color: var(--text-h); }
.income-composition .ledger-detail-row { grid-template-columns: minmax(0, 1fr) auto; padding: 5px 0; border: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.income-composition .ledger-detail-row:last-child strong { color: var(--ledger-income); }
.ledger-detail-list em { color: var(--text-muted); font-style: normal; }
.ledger-statistics-exclusion-hint { margin: 0; color: var(--text-muted); font-size: .79rem; line-height: 1.45; }
.ledger-archived-warning { border: 1px solid color-mix(in srgb, #b7791f 35%, var(--border)); border-radius: 11px; background: color-mix(in srgb, #f6ad55 8%, transparent); }
.ledger-archived-warning :deep(.n-alert-body) { display: grid; gap: 9px; padding: 13px; }
.ledger-archived-warning :deep(.n-alert__title) { color: var(--text-h); font-size: .85rem; }
.ledger-archived-warning p { margin: 0; color: var(--text-muted); font-size: .77rem; line-height: 1.45; }
.ledger-restore-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; color: var(--text); font-size: .8rem; }
.ledger-form-info { margin: 0; color: var(--text-muted); font-size: .79rem; line-height: 1.45; }
.ledger-form-info :deep(.n-alert-body) { color: var(--text-muted); }
.ledger-form-error { margin: 0; color: #b42318; font-size: .81rem; }
.ledger-form-error :deep(.n-alert-body) { color: #b42318; }
.ledger-form-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; padding-top: 2px; }
.ledger-danger-button { border: 1px solid color-mix(in srgb, #b42318 55%, var(--border)); background: transparent; color: #b42318; }
.ledger-danger-button:hover:not(:disabled) { background: color-mix(in srgb, #b42318 8%, transparent); }
@media (max-width: 600px) {
  .ledger-form-actions > * { flex: 1 1 88px; }
}
.ledger-detail-note { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
