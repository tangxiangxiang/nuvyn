<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import {
  NButton,
  NCard,
  NForm,
  NIcon,
  NModal,
  NTab,
  NTabs,
  type SelectGroupOption,
  type SelectOption,
} from 'naive-ui'
import { X } from '@vicons/tabler'
import { ledgerBookkeepingUnresolved, type LedgerBookkeepingDraft } from '../../../shared/ledgerBookkeeping'
import type {
  LedgerTransferFeeMode,
  LedgerTransferKind,
  LedgerTransactionDto,
} from '../../../shared/ledgerProtocol'
import { useConfirm, type CancellableConfirm } from '../../composables/useConfirm'
import { useAuth } from '../../composables/useAuth'
import { useToast } from '../../composables/useToast'
import { recentCategoryIds } from '../../features/ledger/categoryUsage'
import { LedgerApiError, ledgerErrorMessage } from '../../features/ledger/ledgerErrors'
import { evaluateIncome, type DeductionDraft } from '../../features/ledger/incomeDeductions'
import { currencyExponentFor, evaluateLedgerAmountExpression, formatLedgerMoney, parseLedgerMoney } from '../../features/ledger/money'
import { useLedgerStore } from '../../features/ledger/ledgerStore'
import { readRecentTransactionAccount } from '../../features/ledger/recentTransactionAccount'
import { instantFromLocalDateTime, localDateTimeInputFromInstant } from '../../features/ledger/time'
import type { LedgerTransactionPrefill } from '../../features/ledger/transactionPrefill'
import LedgerPendingCreateRecovery from './LedgerPendingCreateRecovery.vue'
import LedgerTransactionFormFields from './LedgerTransactionFormFields.vue'
import { ledgerAccountSelectOptions, ledgerCategorySelectOptions, renderLedgerAccountLabel, renderLedgerCategoryLabel } from './ledgerSelectRenderers'

const props = defineProps<{ open: boolean; prefill?: LedgerTransactionPrefill | null; bookkeepingDraft?: LedgerBookkeepingDraft | null }>()
const emit = defineEmits<{ close: []; saved: [transaction: LedgerTransactionDto] }>()

const store = useLedgerStore()
const { user } = useAuth()
const toast = useToast()
const { confirmCancellable } = useConfirm()
const transactionFields = ref<InstanceType<typeof LedgerTransactionFormFields> | null>(null)
const phoneLayout = useMediaQuery('(max-width: 600px)')

type EntryType = 'expense' | 'income' | 'transfer' | 'adjustment'
const entryTypeOptions = computed<ReadonlyArray<readonly [EntryType, string]>>(() => [
  ['expense', '支出'],
  ['income', '收入'],
  ['transfer', '转账'],
  ...(props.bookkeepingDraft?.type === 'adjustment' ? [['adjustment', '调整'] as const] : []),
])
const type = ref<EntryType>('expense')
const amount = ref('')
const deductions = ref<DeductionDraft[]>([])
const accountId = ref('')
const categoryId = ref('')
const fromAccountId = ref('')
const toAccountId = ref('')
const transferKind = ref<LedgerTransferKind>('general')
const transferFeeAmount = ref('')
const defaultWithdrawalFeeMode = 'deducted'
const transferFeeMode = ref<LedgerTransferFeeMode | null>(defaultWithdrawalFeeMode)
const occurredAt = ref('')
const excludedFromBudget = ref(false)
const location = ref('')
const payee = ref('')
const note = ref('')
const formError = ref('')
const saving = ref(false)
const submitted = ref(false)
const dirty = ref(false)
const closing = ref(false)
const needsTransferFee = ref(false)
let pendingDiscard: CancellableConfirm | null = null
let copiedDraft = false
let resetting = false

const settings = computed(() => store.settings.value)
const activeAccounts = computed(() => store.activeAccounts.value)
const activeCategories = computed(() => store.activeCategories.value)
const applicableCategories = computed(() => activeCategories.value.filter((category) => category.kind === type.value))
const accountOptions = computed(() => ledgerAccountSelectOptions(activeAccounts.value))
const transferFromAccountOptions = computed(() => ledgerAccountSelectOptions(activeAccounts.value, {
  showBalance: true,
  allowedNatures: transferKind.value === 'general' ? undefined : ['asset'],
}))
const transferToAccountOptions = computed(() => ledgerAccountSelectOptions(activeAccounts.value, {
  showBalance: true,
  allowedNatures: transferKind.value === 'repayment' ? ['liability'] : transferKind.value === 'withdrawal' ? ['asset'] : undefined,
}))
const categoryOptions = computed(() => {
  if (!props.open || type.value === 'transfer' || type.value === 'adjustment') return []
  const categories = applicableCategories.value
  return ledgerCategorySelectOptions(categories, recentCategoryIds(user.value, type.value, categories))
})
const pendingTransaction = computed(() => {
  const pending = store.pendingCreate.value
  return store.mutationState.value === 'UNCERTAIN' && pending?.operation === 'transaction' ? pending : null
})
const recoveryBusy = computed(() => store.mutationState.value === 'SUBMITTING')
const canSubmit = computed(() => activeAccounts.value.length > 0 && !saving.value && !store.hasUnresolvedCreate.value)
const adjustmentAccount = computed(() => activeAccounts.value.find(account => account.id === accountId.value))
const adjustmentBalance = computed(() => type.value === 'adjustment' && adjustmentAccount.value && settings.value
  ? formatLedgerMoney(adjustmentAccount.value.currentBalanceMinor, settings.value.baseCurrency) : '')
const formTitle = computed(() => type.value === 'expense' ? '记一笔支出' : type.value === 'income' ? '记一笔收入' : type.value === 'adjustment' ? '调整余额' : '记一笔转账')

function renderAccountLabel(option: SelectOption | SelectGroupOption) {
  return renderLedgerAccountLabel(option, activeAccounts.value)
}

function renderCategoryLabel(option: SelectOption | SelectGroupOption) {
  return renderLedgerCategoryLabel(option, activeCategories.value)
}

function defaultOccurredAt(): string {
  return settings.value?.timezone
    ? localDateTimeInputFromInstant(Date.now(), settings.value.timezone)
    : ''
}

function defaultAccountId(): string {
  const recent = readRecentTransactionAccount(user.value)
  const accounts = activeAccounts.value
  if (accounts.some((account) => account.id === recent)) return recent
  return accounts.length === 1 ? accounts[0]!.id : ''
}

function selectAccount(id: string): void {
  if (accountId.value === id) return
  accountId.value = id
  dirty.value = true
}

function clearUnavailableSelections(): void {
  const accounts = activeAccounts.value
  if (type.value !== 'transfer') {
    if (!accounts.some((account) => account.id === accountId.value)) {
      accountId.value = copiedDraft ? '' : defaultAccountId()
    }
    if (copiedDraft && !applicableCategories.value.some((category) => category.id === categoryId.value)) categoryId.value = ''
    return
  }
  const from = accounts.find((account) => account.id === fromAccountId.value)
  const to = accounts.find((account) => account.id === toAccountId.value)
  if (!from || (transferKind.value !== 'general' && from.nature !== 'asset')) fromAccountId.value = ''
  if (!to || (transferKind.value === 'repayment' && to.nature !== 'liability')
    || (transferKind.value === 'withdrawal' && to.nature !== 'asset')) toAccountId.value = ''
}

function resetForm(prefill: LedgerTransactionPrefill | null = null): void {
  resetting = true
  const ai = props.bookkeepingDraft
  copiedDraft = prefill !== null || ai != null
  needsTransferFee.value = ai?.fee === ledgerBookkeepingUnresolved
  closing.value = false
  type.value = prefill?.type ?? 'expense'
  amount.value = prefill?.amount ?? ''
  deductions.value = prefill?.type === 'income' ? prefill.deductions ?? [] : []
  accountId.value = prefill ? (prefill.type === 'transfer' ? '' : prefill.accountId) : defaultAccountId()
  categoryId.value = prefill && prefill.type !== 'transfer' ? prefill.categoryId : ''
  fromAccountId.value = prefill?.type === 'transfer' ? prefill.fromAccountId : ''
  toAccountId.value = prefill?.type === 'transfer' ? prefill.toAccountId : ''
  transferKind.value = prefill?.type === 'transfer' ? prefill.transferKind : 'general'
  transferFeeAmount.value = prefill?.type === 'transfer' ? prefill.transferFeeAmount : ''
  transferFeeMode.value = prefill?.type === 'transfer' ? prefill.transferFeeMode : null
  occurredAt.value = defaultOccurredAt()
  excludedFromBudget.value = false
  location.value = prefill?.location ?? ''
  payee.value = prefill?.payee ?? ''
  note.value = prefill?.note ?? ''
  if (ai) {
    type.value = ai.type === 'repayment' || ai.type === 'withdrawal' ? 'transfer' : ai.type
    transferKind.value = ai.type === 'repayment' || ai.type === 'withdrawal' ? ai.type : 'general'
    amount.value = ai.amount ?? ''
    accountId.value = ai.accountId ?? ''
    categoryId.value = ai.categoryId ?? ''
    fromAccountId.value = ai.fromAccountId ?? ''
    toAccountId.value = ai.toAccountId ?? ''
    transferFeeAmount.value = ai.fee && ai.fee !== ledgerBookkeepingUnresolved ? ai.fee : ''
    transferFeeMode.value = ai.type !== 'withdrawal' || ai.feeMode === ledgerBookkeepingUnresolved
      ? null : ai.feeMode ?? defaultWithdrawalFeeMode
    payee.value = type.value === 'transfer' || type.value === 'adjustment' ? '' : ai.payee
    location.value = type.value === 'income' || type.value === 'expense' ? ai.location : ''
    note.value = ai.note
    const [date, time] = occurredAt.value.split('T')
    occurredAt.value = ai.needsDateTime || !date || !time ? '' : `${ai.date ?? date}T${ai.time ?? time}`
  }
  if (copiedDraft) clearUnavailableSelections()
  formError.value = ''
  submitted.value = false
  dirty.value = false
  void nextTick(() => {
    resetting = false
  })
}

watch(() => props.open, (open) => {
  if (open) {
    resetForm(props.prefill)
    // NModal owns trapping and restoration. The shared field component
    // supplies the sheet's initial amount focus after its content is mounted.
    focusInitialInput()
  } else pendingDiscard?.cancel()
}, { immediate: true })

watch([amount, deductions, categoryId, fromAccountId, toAccountId, transferKind, transferFeeAmount, transferFeeMode, occurredAt, excludedFromBudget, location, payee, note, type], () => {
  if (props.open && !resetting) dirty.value = true
})

watch(type, (nextType, previousType) => {
  if (resetting || nextType === previousType) return
  if (nextType === 'adjustment' || previousType === 'adjustment') amount.value = ''
  needsTransferFee.value = false
  if (nextType === 'transfer') accountId.value = ''
  else if (previousType === 'transfer' || !activeAccounts.value.some((account) => account.id === accountId.value)) {
    accountId.value = copiedDraft ? '' : defaultAccountId()
  }
  categoryId.value = ''
  excludedFromBudget.value = false
  location.value = ''
  payee.value = ''
  fromAccountId.value = ''
  toAccountId.value = ''
  transferKind.value = 'general'
  transferFeeAmount.value = ''
  transferFeeMode.value = null
})

watch(transferKind, () => {
  if (resetting || type.value !== 'transfer') return
  needsTransferFee.value = false
  excludedFromBudget.value = false
  clearUnavailableSelections()
  if (transferKind.value === 'general') {
    transferFeeAmount.value = ''
    transferFeeMode.value = null
  } else {
    transferFeeMode.value = transferKind.value === 'withdrawal' ? defaultWithdrawalFeeMode : null
  }
})

watch(activeAccounts, () => {
  if (props.open) clearUnavailableSelections()
})
watch(activeCategories, () => {
  if (props.open && copiedDraft && type.value !== 'transfer'
    && !applicableCategories.value.some((category) => category.id === categoryId.value)) categoryId.value = ''
})

watch(user, (owner, previous) => {
  if (props.open && (owner?.id !== previous?.id || owner?.username !== previous?.username)) {
    pendingDiscard?.cancel()
    resetForm()
  }
})
onBeforeUnmount(() => pendingDiscard?.cancel())

function onTypeTabKeydown(event: KeyboardEvent, selectedType: EntryType): void {
  const current = event.currentTarget as HTMLElement | null
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    type.value = selectedType
    return
  }
  if (!current || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const currentIndex = entryTypeOptions.value.findIndex(([value]) => value === selectedType)
  const nextIndex = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? entryTypeOptions.value.length - 1
      : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + entryTypeOptions.value.length) % entryTypeOptions.value.length
  const nextType = entryTypeOptions.value[nextIndex]![0]
  type.value = nextType
  void nextTick(() => {
    current.closest('[role="tablist"]')?.querySelector<HTMLElement>(`[data-ledger-tab="${nextType}"]`)?.focus()
  })
}

async function requestClose(): Promise<void> {
  if (!props.open || closing.value || saving.value || pendingDiscard) return
  if (dirty.value) {
    const request = confirmCancellable('放弃这笔尚未保存的记录？', '已填写的内容将不会保存。')
    pendingDiscard = request
    try {
      if (!await request.promise || !props.open) return
    } finally {
      pendingDiscard = null
    }
  }
  dirty.value = false
  closing.value = true
  emit('close')
}

defineExpose({ requestClose })

function handleVisibilityChange(value: boolean): void {
  if (!value && props.open) void requestClose()
}

function focusInitialInput(): void {
  void nextTick(() => {
    if (!props.open || !transactionFields.value) return
    if (!props.bookkeepingDraft) {
      if (copiedDraft || !phoneLayout.value) transactionFields.value.focusAmount()
      return
    }
    // Autofocusing a phone input can cover the draft with its soft keyboard.
    if (phoneLayout.value) return
    const { focusMissing } = transactionFields.value
    if (!amount.value) { focusMissing('amount'); return }
    if (type.value === 'transfer') {
      if (!fromAccountId.value) { focusMissing('from'); return }
      if (!toAccountId.value) { focusMissing('to'); return }
      if (needsTransferFee.value && !transferFeeAmount.value) { focusMissing('fee'); return }
      if (transferKind.value === 'withdrawal' && !transferFeeMode.value && /[1-9]/.test(transferFeeAmount.value)) {
        focusMissing('feeMode')
        return
      }
    } else {
      if (!accountId.value) { focusMissing('account'); return }
      if (type.value !== 'adjustment' && !categoryId.value) { focusMissing('category'); return }
    }
    if (!occurredAt.value) focusMissing('occurredAt')
  })
}

function allowAmountInput(value: string): boolean {
  const currency = settings.value?.baseCurrency
  if (!currency || value === '') return true
  const exponent = currencyExponentFor(currency)
  const pattern = exponent === 0
    ? /^\d*$/
    : new RegExp(`^\\d*(?:\\.\\d{0,${exponent}})?$`)
  if (!pattern.test(value)) return false
  if (value === '.' || value.endsWith('.')) return true
  try {
    parseLedgerMoney(value, currency)
    return true
  } catch {
    return false
  }
}

function validationFailure(message: string): null {
  formError.value = ''
  toast.error(message)
  return null
}

function validate(): { amountMinor: number; occurredAtMs: number; feeMinor: number } | null {
  submitted.value = true
  formError.value = ''
  if (!settings.value) {
    return validationFailure('账本设置尚未加载完成。')
  }
  if (!amount.value.trim()) {
    return validationFailure('请输入金额。')
  }
  let amountMinor: number
  if (type.value === 'adjustment') {
    try { amountMinor = parseLedgerMoney(amount.value, settings.value.baseCurrency) }
    catch { return validationFailure('请输入有效的目标余额。') }
  } else {
    const amountResult = evaluateLedgerAmountExpression(amount.value, settings.value.baseCurrency)
    if (amountResult.status !== 'complete') return validationFailure(`请输入有效的${settings.value.baseCurrency}金额。`)
    amountMinor = amountResult.amountMinor
    if (amountMinor <= 0) return validationFailure('金额必须大于 0。')
    if (/[+-]/.test(amount.value)) amount.value = amountResult.normalized
  }
  if (!occurredAt.value) {
    return validationFailure('请选择发生时间。')
  }
  let occurredAtMs: number
  try {
    occurredAtMs = instantFromLocalDateTime(occurredAt.value, settings.value.timezone)
  } catch {
    return validationFailure('请选择有效的发生时间。')
  }
  let feeMinor = 0
  if (type.value === 'transfer') {
    if (!fromAccountId.value || !toAccountId.value) {
      return validationFailure('请选择转出账户和转入账户。')
    }
    if (fromAccountId.value === toAccountId.value) {
      return validationFailure('转出账户和转入账户必须不同。')
    }
    const from = activeAccounts.value.find((account) => account.id === fromAccountId.value)
    const to = activeAccounts.value.find((account) => account.id === toAccountId.value)
    if (!from || !to) return validationFailure('请选择有效的转出账户和转入账户。')
    if (transferKind.value === 'repayment' && (from.nature !== 'asset' || to.nature !== 'liability')) {
      return validationFailure('还款必须从资产账户转入负债账户。')
    }
    if (transferKind.value === 'withdrawal' && (from.nature !== 'asset' || to.nature !== 'asset')) {
      return validationFailure('提现必须在两个资产账户之间进行。')
    }
    if (transferKind.value !== 'general') {
      if (needsTransferFee.value && !transferFeeAmount.value.trim()) {
        return validationFailure('请确认费用或利息，没有则填 0。')
      }
      if (transferFeeAmount.value.trim()) {
        try {
          feeMinor = parseLedgerMoney(transferFeeAmount.value, settings.value.baseCurrency)
        } catch {
          return validationFailure(`请输入有效的${settings.value.baseCurrency}费用金额。`)
        }
        if (feeMinor < 0 && transferKind.value !== 'repayment') {
          return validationFailure('只有还款利息 / 优惠可以为负数。')
        }
        const actualDebitMinor = amountMinor + feeMinor
        if (transferKind.value === 'repayment' && (!Number.isSafeInteger(actualDebitMinor) || actualDebitMinor <= 0)) {
          return validationFailure('实际扣款必须大于 0。')
        }
      }
      if (transferKind.value === 'withdrawal' && feeMinor > 0) {
        if (!transferFeeMode.value) return validationFailure('请选择手续费方式。')
        if (transferFeeMode.value === 'deducted' && feeMinor >= amountMinor) {
          return validationFailure('从提现金额中扣除时，手续费必须小于提现金额。')
        }
      }
    }
  } else {
    if (!activeAccounts.value.some((account) => account.id === accountId.value)) {
      return validationFailure('请选择账户。')
    }
    if (type.value !== 'adjustment' && !applicableCategories.value.some((category) => category.id === categoryId.value)) {
      return validationFailure('请选择分类，或先新建一个分类。')
    }
  }
  return { amountMinor, occurredAtMs, feeMinor }
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return
  const parsed = validate()
  if (!parsed) return
  const income = type.value === 'income' && deductions.value.length
    ? evaluateIncome(parsed.amountMinor, deductions.value, settings.value!.baseCurrency) : null
  if (income?.error) {
    validationFailure(income.error)
    return
  }
  saving.value = true
  try {
    if (type.value === 'adjustment') {
      const account = adjustmentAccount.value
      if (!account) return
      const result = await store.createAdjustment({
        type: 'adjustment', accountId: account.id,
        expectedCalculatedBalanceMinor: account.currentBalanceMinor,
        targetBalanceMinor: parsed.amountMinor, occurredAt: parsed.occurredAtMs, note: note.value.trim(),
      })
      toast.success(result.noOp ? '余额已一致，无需调整' : '已保存余额调整')
      if (result.adjustment) emit('saved', result.adjustment)
      emit('close')
      return
    }
    const payload = type.value === 'expense'
      ? {
          type: 'expense' as const,
          ...(excludedFromBudget.value ? { excludedFromBudget: true } : {}),
          amountMinor: parsed.amountMinor,
          accountId: accountId.value,
          categoryId: categoryId.value,
          occurredAt: parsed.occurredAtMs,
          location: location.value.trim(),
          payee: payee.value.trim(),
          note: note.value.trim(),
        }
      : type.value === 'income'
        ? {
            type: 'income' as const,
            ...(income?.payload ?? { amountMinor: parsed.amountMinor }),
            accountId: accountId.value,
            categoryId: categoryId.value,
            occurredAt: parsed.occurredAtMs,
            location: location.value.trim(),
            payee: payee.value.trim(),
            note: note.value.trim(),
          }
        : {
            type: 'transfer' as const,
            transferKind: transferKind.value,
            ...(transferKind.value === 'repayment' && parsed.feeMinor > 0 && excludedFromBudget.value ? { interestExcludedFromBudget: true } : {}),
            amountMinor: parsed.amountMinor,
            ...(parsed.feeMinor !== 0 ? {
              feeMinor: parsed.feeMinor,
              ...(transferKind.value === 'withdrawal' && transferFeeMode.value ? { feeMode: transferFeeMode.value } : {}),
            } : {}),
            fromAccountId: fromAccountId.value,
            toAccountId: toAccountId.value,
            occurredAt: parsed.occurredAtMs,
            location: location.value.trim(),
            payee: payee.value.trim(),
            note: note.value.trim(),
          }
    const saved = await store.createTransaction(payload)
    toast.success('已保存这笔交易')
    emit('saved', saved)
    emit('close')
  } catch (cause) {
    formError.value = ledgerErrorMessage(cause, '交易没有保存，请检查后重试。')
    if (type.value === 'adjustment' && cause instanceof LedgerApiError && cause.code === 'ledger-balance-conflict') {
      await store.refreshData()
      formError.value = '账户余额已变化，请核对当前余额后再保存。'
    }
  } finally {
    saving.value = false
  }
}

async function retryPending(): Promise<void> {
  try {
    const result = await store.retryPendingCreate()
    toast.success('已确认这笔交易')
    emit('saved', result as LedgerTransactionDto)
    emit('close')
  } catch (cause) {
    formError.value = ledgerErrorMessage(cause, '上一次操作仍未确认，请稍后再试。')
  }
}

</script>

<template>
  <NModal
    v-if="props.open && !closing"
    :show="props.open && !closing"
    :mask-closable="false"
    :close-on-esc="false"
    :auto-focus="false"
    :trap-focus="true"
    :on-esc="requestClose"
    :on-update-show="handleVisibilityChange"
    :on-after-enter="focusInitialInput"
  >
    <NCard
      class="ledger-sheet-card ledger-sheet ledger-transaction-modal ledger-scroll-area"
      data-testid="ledger-transaction-sheet"
      :bordered="false"
      size="small"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ledger-sheet-title"
    >
      <template #header>
          <div>
            <h2 class="ledger-transaction-modal-title" id="ledger-sheet-title">{{ formTitle }}</h2>
          </div>
      </template>
      <template #header-extra>
          <NButton class="ledger-close-button" attr-type="button" size="small" :bordered="false" :disabled="saving" aria-label="关闭记账窗口" @click="requestClose"><NIcon aria-hidden="true" :size="18"><X /></NIcon></NButton>
      </template>

        <LedgerPendingCreateRecovery
          v-if="pendingTransaction"
          :intent="pendingTransaction"
          :busy="recoveryBusy"
          :error="formError"
          @retry="retryPending"
        />

        <template v-else>
          <NTabs
            v-model:value="type"
            class="ledger-entry-types"
            type="segment"
            size="small"
            role="tablist"
            aria-label="交易类型"
            :animated="false"
            :tabs-padding="0"
          >
            <NTab
              v-for="option in entryTypeOptions"
              :key="option[0]"
              :name="option[0]"
              :tab="option[1]"
              class="ledger-entry-type"
              :data-ledger-tab="option[0]"
              role="tab"
              :aria-selected="type === option[0] ? 'true' : 'false'"
              :tabindex="type === option[0] ? 0 : -1"
              :disabled="saving"
              @keydown="onTypeTabKeydown($event, option[0])"
            />
          </NTabs>

          <NForm class="ledger-entry-form" :aria-busy="saving ? 'true' : undefined" @submit.prevent="submit">
            <LedgerTransactionFormFields
              ref="transactionFields"
              v-model:amount="amount"
              v-model:deductions="deductions"
              :account-id="accountId"
              @update:account-id="selectAccount"
              v-model:category-id="categoryId"
              v-model:from-account-id="fromAccountId"
              v-model:to-account-id="toAccountId"
              v-model:transfer-kind="transferKind"
              v-model:transfer-fee-amount="transferFeeAmount"
              v-model:transfer-fee-mode="transferFeeMode"
              v-model:occurred-at="occurredAt"
              v-model:excluded-from-budget="excludedFromBudget"
              v-model:location="location"
              v-model:payee="payee"
              v-model:note="note"
              mode="create"
              :type="type"
              :currency="settings?.baseCurrency ?? 'CNY'"
              :saving="saving"
              :account-options="accountOptions"
              :transfer-from-account-options="transferFromAccountOptions"
              :transfer-to-account-options="transferToAccountOptions"
              :category-options="categoryOptions"
              :render-account-label="renderAccountLabel"
              :render-category-label="renderCategoryLabel"
              :allow-amount-input="allowAmountInput"
              :show-payee="type !== 'adjustment'"
              :adjustment-balance="adjustmentBalance"
              :needs-transfer-fee="needsTransferFee"
            />

            <p v-if="!activeAccounts.length" class="ledger-form-error" role="alert">请先创建一个可用账户，再记账。</p>
            <p v-if="formError" class="ledger-form-error" role="alert">{{ formError }}</p>
            <div class="ledger-form-actions">
              <NButton class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" :disabled="saving" @click="requestClose">取消</NButton>
              <NButton class="ledger-primary-button" attr-type="submit" type="primary" size="small" :bordered="false" :disabled="!canSubmit">{{ saving ? '正在保存…' : '保存' }}</NButton>
            </div>
          </NForm>
        </template>
    </NCard>
  </NModal>
</template>

<style scoped>
.ledger-sheet-card :deep(.n-card__content) { display: grid; gap: 14px; }
.ledger-entry-types { width: 100%; }
.ledger-entry-types :deep(.n-tabs-rail) { padding: 3px; border: 1px solid color-mix(in srgb, var(--border) 82%, transparent); border-radius: 9px; background: color-mix(in srgb, var(--bg) 54%, transparent); }
.ledger-entry-types :deep(.n-tabs-tab) { min-height: 30px; padding: 0 12px; border-radius: 7px; color: var(--text-muted); font: inherit; font-size: .78rem; transition: background-color .18s ease, color .18s ease; }
.ledger-entry-types :deep(.n-tabs-tab--active) { background: color-mix(in srgb, var(--accent) 11%, transparent); color: var(--accent); font-weight: 700; }
.ledger-entry-types :deep(.n-tabs-tab:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.ledger-entry-types :deep(.n-tabs-tab--disabled) { cursor: wait; opacity: .6; }
.ledger-entry-form { display: grid; gap: 6px; }
.ledger-field-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.ledger-link-button { padding: 0; border: 0; background: transparent; color: var(--accent); font: inherit; font-size: .76rem; cursor: pointer; }
.ledger-link-button:hover:not(:disabled) { text-decoration: underline; }
.ledger-link-button:disabled { cursor: wait; opacity: .6; }
.ledger-quick-create { display: grid; gap: 6px; margin-top: 3px; padding: 10px; border: 1px solid color-mix(in srgb, var(--accent) 28%, var(--border)); border-radius: 8px; background: color-mix(in srgb, var(--accent) 6%, transparent); }
.ledger-quick-create label { font-size: .78rem; }
.ledger-quick-create-row { display: flex; gap: 7px; }
.ledger-quick-create-row :deep(.ledger-form-control) { flex: 1; min-width: 0; }
.ledger-form-actions { display: flex; justify-content: flex-end; gap: 9px; margin: 2px -4px -4px; padding: 4px 4px 0; border-top: 1px solid color-mix(in srgb, var(--border) 72%, transparent); }
.ledger-form-error { margin: 0; color: #b42318; font-size: .81rem; line-height: 1.45; }
@media (max-width: 600px) {
  .ledger-form-actions > * { flex: 1 1 140px; }
}
</style>
