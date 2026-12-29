<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NForm, type SelectGroupOption, type SelectOption } from 'naive-ui'
import type {
  LedgerTransactionDto,
  LedgerTransferFeeMode,
  LedgerTransferKind,
} from '../../../shared/ledgerProtocol'
import { deductionTotal } from '../../../shared/ledgerIncome'
import { deductionDrafts, evaluateIncome, type DeductionDraft } from '../../features/ledger/incomeDeductions'
import { ledgerErrorMessage } from '../../features/ledger/ledgerErrors'
import { evaluateLedgerAmountExpression, ledgerDecimalFromMinor, parseLedgerMoney } from '../../features/ledger/money'
import { useLedgerStore } from '../../features/ledger/ledgerStore'
import { instantFromLocalDateTime, localDateTimeInputFromInstant } from '../../features/ledger/time'
import { ledgerTransferFormAmounts } from '../../features/ledger/transactionPrefill'
import LedgerTransactionFormFields from './LedgerTransactionFormFields.vue'
import { ledgerAccountSelectOptions, renderLedgerAccountLabel, renderLedgerCategoryLabel } from './ledgerSelectRenderers'

const props = withDefaults(defineProps<{
  transaction: LedgerTransactionDto
  cancelable?: boolean
  groupTransactions?: readonly LedgerTransactionDto[]
}>(), { cancelable: true })

const emit = defineEmits<{
  saved: [transaction: LedgerTransactionDto]
  cancel: []
  dirty: [value: boolean]
}>()
const store = useLedgerStore()

const amount = ref('')
const deductions = ref<DeductionDraft[]>([])
const accountId = ref('')
const categoryId = ref('')
const fromAccountId = ref('')
const toAccountId = ref('')
const transferKind = ref<LedgerTransferKind>('general')
const transferFeeAmount = ref('')
const transferFeeMode = ref<LedgerTransferFeeMode | null>('deducted')
const occurredAt = ref('')
const excludedFromBudget = ref(false)
const location = ref('')
const payee = ref('')
const note = ref('')
const error = ref('')
const saving = ref(false)
let resetting = false
type FormSnapshot = {
  deductions: DeductionDraft[]
  amount: string
  accountId: string
  categoryId: string
  fromAccountId: string
  toAccountId: string
  transferKind: LedgerTransferKind
  transferFeeAmount: string
  transferFeeMode: LedgerTransferFeeMode | null
  occurredAt: string
  excludedFromBudget: boolean
  location: string
  payee: string
  note: string
}
const initialSnapshot = ref<FormSnapshot | null>(null)

const transaction = computed(() => props.transaction)
const groupedFee = computed(() => {
  const companion = props.groupTransactions?.find((item) =>
    (item.type === 'expense' || item.type === 'income') && item.deletedAt === null)
  return companion?.type === 'expense' || companion?.type === 'income' ? companion : null
})
const formType = computed<'income' | 'expense' | 'transfer'>(() => transaction.value.type === 'adjustment' ? 'expense' : transaction.value.type)
const associatedAccounts = computed(() => {
  const value = transaction.value
  if (value.type === 'income' || value.type === 'expense' || value.type === 'adjustment') {
    return store.accounts.value.filter((account) => account.id === value.accountId)
  }
  return store.accounts.value.filter((account) => account.id === value.fromAccountId || account.id === value.toAccountId)
})
const hasArchivedAccount = computed(() => associatedAccounts.value.some((account) => account.archivedAt !== null))
const archivedEditableFields = computed(() => transaction.value.type === 'expense'
  ? '交易地点、交易对象和备注'
  : transaction.value.type === 'adjustment' ? '备注' : '交易对象和备注')
const financialFieldsEditable = computed(() => transaction.value.type !== 'adjustment' && !hasArchivedAccount.value && transaction.value.deletedAt === null)
const categories = computed(() => {
  const value = transaction.value
  if (value.type !== 'income' && value.type !== 'expense') return []
  const currentId = value.categoryId
  const current = store.categories.value.find((category) => category.id === currentId)
  const active = store.activeCategories.value.filter((category) => category.kind === value.type)
  if (current && !active.some((category) => category.id === current.id)) return [current, ...active]
  return active
})
const accountOptions = computed<SelectGroupOption[]>(() => ledgerAccountSelectOptions(store.activeAccounts.value))
const transferFromAccountOptions = computed<SelectGroupOption[]>(() => accountOptionsForTransferSide('from'))
const transferToAccountOptions = computed<SelectGroupOption[]>(() => accountOptionsForTransferSide('to'))
const categoryOptions = computed<SelectOption[]>(() => categories.value.map((category) => ({
  value: category.id,
  label: `${category.name}${category.archivedAt !== null ? '（已归档）' : ''}`,
})))
function accountOptionsForTransferSide(side: 'from' | 'to'): SelectGroupOption[] {
  const allowedNatures = transferKind.value === 'general'
    ? undefined
    : side === 'from'
      ? ['asset'] as const
      : transferKind.value === 'repayment'
        ? ['liability'] as const
        : ['asset'] as const
  return ledgerAccountSelectOptions(store.activeAccounts.value, {
    showBalance: true,
    allowedNatures,
  })
}

function renderAccountLabel(option: SelectOption | SelectGroupOption) {
  return renderLedgerAccountLabel(option, store.activeAccounts.value)
}

function renderCategoryLabel(option: SelectOption | SelectGroupOption) {
  return renderLedgerCategoryLabel(option, categories.value)
}

function associatedAccountIds(): string[] {
  const value = transaction.value
  if (value.type === 'transfer') return [value.fromAccountId, value.toAccountId]
  return [value.accountId]
}

async function refreshAssociatedAccounts(): Promise<void> {
  await Promise.all([...new Set(associatedAccountIds())].map((id) => store.getAccount(id)))
}

function reset(): void {
  const value = transaction.value
  const currency = store.settings.value?.baseCurrency ?? 'CNY'
  const transferAmounts = value.type === 'transfer' ? ledgerTransferFormAmounts(value, groupedFee.value, currency) : null
  const items = value.type === 'income' ? value.deductions ?? [] : []
  deductions.value = deductionDrafts(items, currency)
  amount.value = transferAmounts?.amount ?? (value.type === 'adjustment' ? '' : ledgerDecimalFromMinor(value.amountMinor + deductionTotal(items), currency))
  occurredAt.value = store.settings.value?.timezone
    ? localDateTimeInputFromInstant(value.occurredAt, store.settings.value.timezone)
    : ''
  excludedFromBudget.value = value.type === 'expense' ? Boolean(value.excludedFromBudget)
    : value.type === 'transfer' && Boolean(value.interestExcludedFromBudget)
  location.value = value.location ?? ''
  payee.value = value.type !== 'adjustment' ? value.payee : ''
  note.value = value.note
  accountId.value = value.type === 'income' || value.type === 'expense' ? value.accountId : ''
  categoryId.value = value.type === 'income' || value.type === 'expense' ? value.categoryId : ''
  fromAccountId.value = value.type === 'transfer' ? value.fromAccountId : ''
  toAccountId.value = value.type === 'transfer' ? value.toAccountId : ''
  resetting = true
  transferKind.value = value.type === 'transfer' ? value.transferKind : 'general'
  resetting = false
  transferFeeAmount.value = transferAmounts?.transferFeeAmount ?? ''
  transferFeeMode.value = transferAmounts?.transferFeeMode ?? null
  error.value = ''
  initialSnapshot.value = snapshot()
}

watch(() => props.transaction, reset, { immediate: true })
watch([amount, deductions, accountId, categoryId, fromAccountId, toAccountId, transferKind, transferFeeAmount, transferFeeMode, occurredAt, excludedFromBudget, location, payee, note], () => {
  if (!initialSnapshot.value) return
  emit('dirty', JSON.stringify(snapshot()) !== JSON.stringify(initialSnapshot.value))
})

watch(transferKind, () => {
  if (resetting || transaction.value.type !== 'transfer') return
  excludedFromBudget.value = false
  if (transferKind.value === 'general') {
    transferFeeAmount.value = ''
    transferFeeMode.value = null
  } else if (transferKind.value === 'repayment') {
    transferFeeMode.value = null
  } else if (transferKind.value === 'withdrawal') {
    transferFeeMode.value = 'deducted'
  }
  const from = store.activeAccounts.value.find((account) => account.id === fromAccountId.value)
  const to = store.activeAccounts.value.find((account) => account.id === toAccountId.value)
  if (transferKind.value !== 'general' && from?.nature !== 'asset') fromAccountId.value = ''
  if (transferKind.value === 'repayment' && to?.nature !== 'liability') toAccountId.value = ''
  if (transferKind.value === 'withdrawal' && to?.nature !== 'asset') toAccountId.value = ''
}, { flush: 'sync' })

function snapshot(): FormSnapshot {
  return {
    amount: amount.value,
    deductions: deductions.value,
    accountId: accountId.value,
    categoryId: categoryId.value,
    fromAccountId: fromAccountId.value,
    toAccountId: toAccountId.value,
    transferKind: transferKind.value,
    transferFeeAmount: transferFeeAmount.value,
    transferFeeMode: transferFeeMode.value,
    occurredAt: occurredAt.value,
    excludedFromBudget: excludedFromBudget.value,
    location: location.value,
    payee: payee.value,
    note: note.value,
  }
}

function validateFinancialFields(): {
  amountMinor: number
  occurredAtMs: number
  feeMinor: number
  feeMode?: LedgerTransferFeeMode
} | null {
  const settings = store.settings.value
  if (!settings) {
    error.value = '账本设置尚未加载完成。'
    return null
  }
  const amountResult = evaluateLedgerAmountExpression(amount.value, settings.baseCurrency)
  if (amountResult.status !== 'complete') {
    error.value = `请输入有效的${settings.baseCurrency}金额。`
    return null
  }
  const amountMinor = amountResult.amountMinor
  if (amountMinor > 0 && /[+-]/.test(amount.value)) amount.value = amountResult.normalized
  if (amountMinor <= 0) {
    error.value = '金额必须大于 0。'
    return null
  }
  if (!occurredAt.value) {
    error.value = '请选择发生时间。'
    return null
  }
  let occurredAtMs: number
  try {
    occurredAtMs = instantFromLocalDateTime(occurredAt.value, settings.timezone, transaction.value.occurredAt)
  } catch {
    error.value = '请选择有效的发生时间。'
    return null
  }
  let feeMinor = 0
  if (transaction.value.type === 'transfer') {
    if (!fromAccountId.value || !toAccountId.value) {
      error.value = '请选择转出账户和转入账户。'
      return null
    }
    if (fromAccountId.value === toAccountId.value) {
      error.value = '转出账户和转入账户必须不同。'
      return null
    }
    const from = store.accounts.value.find((account) => account.id === fromAccountId.value)
    const to = store.accounts.value.find((account) => account.id === toAccountId.value)
    if (transferKind.value === 'repayment' && (from?.nature !== 'asset' || to?.nature !== 'liability')) {
      error.value = '还款必须从资产账户转入负债账户。'
      return null
    }
    if (transferKind.value === 'withdrawal' && (from?.nature !== 'asset' || to?.nature !== 'asset')) {
      error.value = '提现必须在两个资产账户之间进行。'
      return null
    }
    if (transferKind.value !== 'general') {
      try {
        feeMinor = transferFeeAmount.value.trim()
          ? parseLedgerMoney(transferFeeAmount.value, settings.baseCurrency)
          : 0
      } catch {
        error.value = `请输入有效的${settings.baseCurrency}利息或手续费。`
        return null
      }
      if (feeMinor < 0 && transferKind.value !== 'repayment') {
        error.value = '只有还款利息 / 优惠可以为负数。'
        return null
      }
      const actualDebitMinor = amountMinor + feeMinor
      if (transferKind.value === 'repayment' && (!Number.isSafeInteger(actualDebitMinor) || actualDebitMinor <= 0)) {
        error.value = '实际扣款必须大于 0。'
        return null
      }
      if (feeMinor > 0 && transferKind.value === 'withdrawal') {
        if (!transferFeeMode.value) {
          error.value = '请选择手续费方式。'
          return null
        }
        if (transferFeeMode.value === 'deducted' && feeMinor >= amountMinor) {
          error.value = '从提现金额中扣除时，手续费必须小于提现金额。'
          return null
        }
      }
    }
  } else if (!accountId.value || !categoryId.value) {
    error.value = '请选择账户和分类。'
    return null
  }
  return {
    amountMinor,
    occurredAtMs,
    feeMinor,
    ...(transaction.value.type === 'transfer'
      && transferKind.value === 'withdrawal'
      && feeMinor > 0
      && transferFeeMode.value
      ? { feeMode: transferFeeMode.value }
      : {}),
  }
}

function categoryPatchField(): { categoryId?: string } {
  const value = transaction.value
  if (value.type !== 'income' && value.type !== 'expense') return {}
  const current = store.categories.value.find((category) => category.id === value.categoryId)
  // The server permits an existing archived Category to remain attached to a
  // historical transaction, but rejects it as a new candidate. Omit the
  // unchanged archived identity from a partial edit; selecting an active
  // replacement still sends the new categoryId.
  if (current && current.archivedAt !== null && categoryId.value === current.id) return {}
  return { categoryId: categoryId.value }
}

async function submit(): Promise<void> {
  if (saving.value) return
  error.value = ''
  if (transaction.value.type === 'adjustment' || transaction.value.deletedAt !== null) {
    error.value = '这笔记录当前不可编辑。'
    return
  }

  saving.value = true
  try {
    const initial = initialSnapshot.value
    const budgetPatch = initial && initial.excludedFromBudget !== excludedFromBudget.value
      ? { excludedFromBudget: excludedFromBudget.value } : {}
    const interestPatch = transaction.value.type === 'transfer' && transferKind.value === 'repayment'
      && initial && initial.excludedFromBudget !== excludedFromBudget.value
      ? { interestExcludedFromBudget: excludedFromBudget.value } : {}
    if (initial && (transaction.value.type === 'expense' && 'excludedFromBudget' in budgetPatch
      || 'interestExcludedFromBudget' in interestPatch)
      && JSON.stringify({ ...snapshot(), excludedFromBudget: initial.excludedFromBudget }) === JSON.stringify(initial)) {
      const updated = await store.patchTransaction(transaction.value.id, {
        expectedVersion: transaction.value.version,
        ...(transaction.value.type === 'expense' ? budgetPatch : interestPatch),
      })
      emit('saved', updated)
      return
    }
    if (financialFieldsEditable.value) {
      // An Account can be archived in another session while this form is
      // open. Re-read the server-owned Account state immediately before
      // constructing a financial patch; do not rely on the old snapshot or
      // let an avoidable generic 409 decide the UX.
      await refreshAssociatedAccounts()
      if (!financialFieldsEditable.value) {
        error.value = `关联账户已归档，无法保存财务字段。请先恢复账户；当前只允许修改${archivedEditableFields.value}。`
        return
      }
    }

    const financial = financialFieldsEditable.value ? validateFinancialFields() : null
    if (financialFieldsEditable.value && !financial) return
    const income = financial && transaction.value.type === 'income' && (deductions.value.length || transaction.value.deductions)
      ? evaluateIncome(financial.amountMinor, deductions.value, store.settings.value!.baseCurrency) : null
    if (income?.error) {
      error.value = income.error
      return
    }
    const body = financialFieldsEditable.value && financial
      ? transaction.value.type === 'income'
        ? {
            expectedVersion: transaction.value.version,
            ...(income?.payload ?? { amountMinor: financial.amountMinor }),
            accountId: accountId.value,
            ...categoryPatchField(),
            occurredAt: financial.occurredAtMs,
            payee: payee.value.trim(),
            note: note.value,
          }
        : transaction.value.type === 'expense'
          ? {
              expectedVersion: transaction.value.version,
              amountMinor: financial.amountMinor,
              accountId: accountId.value,
              ...categoryPatchField(),
              occurredAt: financial.occurredAtMs,
              ...budgetPatch,
              location: location.value.trim(),
              payee: payee.value.trim(),
              note: note.value,
            }
          : {
              expectedVersion: transaction.value.version,
              transferKind: transferKind.value,
              amountMinor: financial.amountMinor,
              feeMinor: financial.feeMinor,
              ...(transferKind.value === 'repayment' && financial.feeMinor > 0
                ? { interestExcludedFromBudget: excludedFromBudget.value } : {}),
              ...(financial.feeMinor > 0 && transferKind.value === 'withdrawal'
                ? { feeMode: financial.feeMode }
                : {}),
              fromAccountId: fromAccountId.value,
              toAccountId: toAccountId.value,
              occurredAt: financial.occurredAtMs,
              payee: payee.value.trim(),
              note: note.value,
            }
      : { expectedVersion: transaction.value.version, ...(transaction.value.type === 'expense' ? { location: location.value.trim(), ...budgetPatch } : interestPatch), payee: payee.value.trim(), note: note.value }
    const updated = await store.patchTransaction(transaction.value.id, body)
    emit('saved', updated)
  } catch (cause) {
    error.value = ledgerErrorMessage(cause, '交易没有保存，请刷新后重试。')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <NForm class="ledger-transaction-edit-form" data-testid="ledger-transaction-edit-form" :aria-busy="saving ? 'true' : undefined" @submit.prevent="submit">
    <p v-if="hasArchivedAccount" class="ledger-form-info">关联账户已归档；当前只能修改{{ archivedEditableFields }}。恢复账户后才能修改财务字段。</p>

    <LedgerTransactionFormFields
      v-model:amount="amount"
      v-model:deductions="deductions"
      v-model:account-id="accountId"
      v-model:category-id="categoryId"
      v-model:from-account-id="fromAccountId"
      v-model:to-account-id="toAccountId"
      v-model:transfer-kind="transferKind"
      v-model:occurred-at="occurredAt"
      v-model:excluded-from-budget="excludedFromBudget"
      v-model:location="location"
      v-model:payee="payee"
      v-model:note="note"
      mode="edit"
      :type="formType"
      :currency="store.settings.value?.baseCurrency ?? 'CNY'"
      :saving="saving"
      :financial-fields-editable="financialFieldsEditable"
      :account-options="accountOptions"
      :transfer-from-account-options="transferFromAccountOptions"
      :transfer-to-account-options="transferToAccountOptions"
      :render-account-label="renderAccountLabel"
      v-model:transfer-fee-amount="transferFeeAmount"
      v-model:transfer-fee-mode="transferFeeMode"
      :category-options="categoryOptions"
      :render-category-label="renderCategoryLabel"
      :readonly-amount="transaction.type === 'adjustment' ? '由余额调整维护' : ledgerDecimalFromMinor(transaction.amountMinor, store.settings.value?.baseCurrency ?? 'CNY')"
      :readonly-occurred-at="occurredAt || '—'"
      :show-payee="transaction.type !== 'adjustment'"
    />

    <p v-if="error" class="ledger-form-error" role="alert">{{ error }}</p>
    <div class="ledger-form-actions">
      <NButton v-if="props.cancelable" class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" :disabled="saving" @click="emit('cancel')">取消</NButton>
      <NButton class="ledger-primary-button" attr-type="submit" type="primary" size="small" :bordered="false" :disabled="saving">{{ saving ? '正在保存…' : '保存' }}</NButton>
    </div>
  </NForm>
</template>

<style scoped>
.ledger-transaction-edit-form { display: grid; gap: 14px; width: 100%; padding: 0 4px 4px; box-sizing: border-box; }
.ledger-form-info { margin: 0; padding: 9px 10px; border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--border)); border-radius: 8px; background: color-mix(in srgb, var(--accent) 6%, transparent); color: var(--text-muted); font-size: .8rem; line-height: 1.5; }
.ledger-form-error { margin: 0; color: #b42318; font-size: .81rem; }
.ledger-form-actions { display: flex; justify-content: flex-end; gap: 9px; margin-top: -8px; padding: 12px 0 0; border-top: 1px solid color-mix(in srgb, var(--border) 42%, transparent); }
@media (max-width: 620px) {
  .ledger-transaction-edit-form { padding: 0 2px 4px; }
  .ledger-form-actions > * { flex: 1 1 140px; }
}
</style>
