<script setup lang="ts">
import { computed, ref, watch, type VNodeChild } from 'vue'
import { evaluateIncome, type DeductionDraft } from '../../features/ledger/incomeDeductions'
import { ChevronRight } from '@vicons/tabler'
import { NButton, NCheckbox, NFormItem, NIcon, NInput, NPopover, useThemeVars, type InputInst, type SelectGroupOption, type SelectOption } from 'naive-ui'
import type { LedgerTransferFeeMode, LedgerTransferKind } from '../../../shared/ledgerProtocol'
import { evaluateLedgerAmountExpression, formatLedgerMoney, parseLedgerMoney } from '../../features/ledger/money'
import LedgerDateTimePicker from './LedgerDateTimePicker.vue'
import LedgerTransactionSelect from './LedgerTransactionSelect.vue'
import LedgerIncomeDeductionsDialog from './LedgerIncomeDeductionsDialog.vue'

type TransactionFormType = 'income' | 'expense' | 'transfer' | 'adjustment'
type OptionRenderer = (option: SelectOption | SelectGroupOption, selected?: boolean) => VNodeChild

const props = withDefaults(defineProps<{
  mode: 'create' | 'edit'
  type: TransactionFormType
  currency: string
  saving: boolean
  financialFieldsEditable?: boolean
  accountOptions: Array<SelectOption | SelectGroupOption>
  transferAccountOptions?: Array<SelectOption | SelectGroupOption>
  transferFromAccountOptions?: Array<SelectOption | SelectGroupOption>
  transferToAccountOptions?: Array<SelectOption | SelectGroupOption>
  categoryOptions: Array<SelectOption | SelectGroupOption>
  renderAccountLabel?: OptionRenderer
  renderCategoryLabel?: OptionRenderer
  allowAmountInput?: (value: string) => boolean
  readonlyAmount?: string
  readonlyOccurredAt?: string
  showPayee?: boolean
  adjustmentBalance?: string
  needsTransferFee?: boolean
}>(), {
  financialFieldsEditable: true,
  transferAccountOptions: () => [],
  transferFromAccountOptions: undefined,
  transferToAccountOptions: undefined,
  readonlyAmount: '—',
  readonlyOccurredAt: '—',
  showPayee: true,
})

const amount = defineModel<string>('amount', { required: true })
const deductions = defineModel<DeductionDraft[]>('deductions', { required: true })
const deductionsOpen = ref(false)
const themeVars = useThemeVars()
const deductionButtonTheme = computed(() => ({
  color: themeVars.value.inputColor,
  colorHover: themeVars.value.inputColor,
  colorFocus: themeVars.value.inputColor,
  colorPressed: themeVars.value.inputColor,
  colorDisabled: themeVars.value.inputColorDisabled,
}))
watch(() => [props.type, props.financialFieldsEditable, props.saving] as const, ([type, editable, saving]) => {
  if (type !== 'income' || !editable || saving) deductionsOpen.value = false
})
const accountId = defineModel<string>('accountId', { required: true })
const categoryId = defineModel<string>('categoryId', { required: true })
const fromAccountId = defineModel<string>('fromAccountId', { required: true })
const toAccountId = defineModel<string>('toAccountId', { required: true })
const transferKind = defineModel<LedgerTransferKind>('transferKind', { default: 'general' })
const transferFeeAmount = defineModel<string>('transferFeeAmount', { default: '' })
const transferFeeMode = defineModel<LedgerTransferFeeMode | null>('transferFeeMode', { default: 'deducted' })
const occurredAt = defineModel<string>('occurredAt', { required: true })
const excludedFromBudget = defineModel<boolean>('excludedFromBudget', { required: true })
const location = defineModel<string>('location', { required: true })
const payee = defineModel<string>('payee', { required: true })
const note = defineModel<string>('note', { required: true })

const fieldsRoot = ref<HTMLElement | null>(null)
const amountInput = ref<InputInst | null>(null)
const feeInput = ref<InputInst | null>(null)
const accountInput = ref<InstanceType<typeof LedgerTransactionSelect> | null>(null)
const categoryInput = ref<InstanceType<typeof LedgerTransactionSelect> | null>(null)
const fromAccountInput = ref<InstanceType<typeof LedgerTransactionSelect> | null>(null)
const toAccountInput = ref<InstanceType<typeof LedgerTransactionSelect> | null>(null)
const occurredAtInput = ref<InstanceType<typeof LedgerDateTimePicker> | null>(null)
const feeModePopoverOpen = ref(false)
const transferKindOptions = [
  { label: '普通转账', value: 'general' },
  { label: '还款', value: 'repayment' },
  { label: '提现', value: 'withdrawal' },
]
function selectTransferKind(value: string) {
  if (value === 'general' || value === 'repayment' || value === 'withdrawal') transferKind.value = value
}
const idPrefix = props.mode === 'create' ? 'ledger-transaction' : 'ledger-edit-transaction'

const amountExpressionResult = computed(() => evaluateLedgerAmountExpression(amount.value, props.currency))
const income = computed(() => {
  if (props.type !== 'income' || !deductions.value.length) return null
  const result = amountExpressionResult.value
  return evaluateIncome(result.status === 'complete' ? result.amountMinor : 0, deductions.value, props.currency)
})
const deductionButtonLabel = computed(() => {
  if (!deductions.value.length) return '设置扣减'
  const total = income.value?.total
  return `扣减 ${deductions.value.length} 项 · ${total == null ? '—' : formatLedgerMoney(total, props.currency)}`
})
const amountExpressionPreview = computed(() => {
  if (!/[+-]/.test(amount.value) || amountExpressionResult.value.status !== 'complete') return null
  return formatLedgerMoney(amountExpressionResult.value.amountMinor, props.currency)
})

const hasPositiveTransferFee = computed(() => {
  if (props.type !== 'transfer' || transferKind.value !== 'withdrawal' || !transferFeeAmount.value.trim()) return false
  try {
    return parseLedgerMoney(transferFeeAmount.value, props.currency) > 0
  } catch {
    return false
  }
})
const canExcludeRepaymentInterest = computed(() => {
  if (props.type !== 'transfer' || transferKind.value !== 'repayment') return false
  try { return parseLedgerMoney(transferFeeAmount.value, props.currency) > 0 } catch { return false }
})
const repaymentFeeIsDiscount = computed(() => transferFeeAmount.value.trim().startsWith('-'))
const transferFeeLabel = computed(() => transferKind.value === 'repayment'
  ? repaymentFeeIsDiscount.value ? '优惠（可选）' : props.needsTransferFee ? '利息（无则填 0）' : '利息（可选）'
  : props.needsTransferFee ? '手续费（无则填 0）' : '手续费（可选）')
const transferFeeModeLabel = computed(() => transferFeeMode.value === 'deducted'
  ? '从提现金额中扣除'
  : transferFeeMode.value === 'extra'
    ? '额外扣除'
    : '扣费方式')
const withdrawalReceivedAmount = computed(() => {
  if (props.type !== 'transfer' || transferKind.value !== 'withdrawal') return null
  try {
    const amountResult = evaluateLedgerAmountExpression(amount.value, props.currency)
    if (amountResult.status !== 'complete') return null
    const amountMinor = amountResult.amountMinor
    const feeMinor = transferFeeAmount.value.trim()
      ? parseLedgerMoney(transferFeeAmount.value, props.currency)
      : 0
    if (amountMinor < 0 || feeMinor < 0 || (feeMinor > 0 && !transferFeeMode.value)) return null
    const receivedMinor = transferFeeMode.value === 'deducted'
      ? amountMinor - feeMinor
      : amountMinor
    return receivedMinor >= 0 ? formatLedgerMoney(receivedMinor, props.currency) : null
  } catch {
    return null
  }
})
const repaymentTotalAmount = computed(() => {
  if (props.type !== 'transfer' || transferKind.value !== 'repayment') return null
  try {
    const amountResult = evaluateLedgerAmountExpression(amount.value, props.currency)
    if (amountResult.status !== 'complete') return null
    const amountMinor = amountResult.amountMinor
    const feeMinor = transferFeeAmount.value.trim()
      ? parseLedgerMoney(transferFeeAmount.value, props.currency)
      : 0
    const totalMinor = amountMinor + feeMinor
    if (amountMinor <= 0 || !Number.isSafeInteger(totalMinor) || totalMinor <= 0) return null
    return formatLedgerMoney(totalMinor, props.currency)
  } catch {
    return null
  }
})

watch(hasPositiveTransferFee, (visible) => {
  if (!visible) feeModePopoverOpen.value = false
})

function selectTransferFeeMode(value: LedgerTransferFeeMode): void {
  transferFeeMode.value = value
  feeModePopoverOpen.value = false
}

function allowTransferFeeInput(value: string): boolean {
  const allowAmountInput = props.allowAmountInput
  if (!allowAmountInput) return true
  if (props.type === 'transfer' && transferKind.value === 'repayment' && value.startsWith('-')) {
    return allowAmountInput(value.slice(1))
  }
  return allowAmountInput(value)
}

function allowAmountExpressionInput(value: string): boolean {
  if (props.type === 'adjustment') return props.allowAmountInput?.(value.replace(/^-/, '')) ?? true
  return evaluateLedgerAmountExpression(value, props.currency).status !== 'invalid'
}

function normalizeAmountExpression(): void {
  if (!/[+-]/.test(amount.value)) return
  const result = evaluateLedgerAmountExpression(amount.value, props.currency)
  if (result.status === 'complete' && result.amountMinor > 0) amount.value = result.normalized
}

function onAmountKeydown(event: KeyboardEvent): void {
  if (props.type === 'adjustment' || event.key !== 'Enter' || !/[+-]/.test(amount.value)) return
  // Enter commits an expression rather than submitting the surrounding form.
  event.preventDefault()
  normalizeAmountExpression()
}

defineExpose({
  focusAmount: () => amountInput.value?.focus(),
  focusMissing(field: 'amount' | 'account' | 'category' | 'from' | 'to' | 'fee' | 'feeMode' | 'occurredAt') {
    // Do not move focus away from a field the user reached during the transition.
    if (fieldsRoot.value?.contains(document.activeElement)) return
    switch (field) {
      case 'amount': amountInput.value?.focus(); break
      case 'account': accountInput.value?.focus(); break
      case 'category': categoryInput.value?.focus(); break
      case 'from': fromAccountInput.value?.focus(); break
      case 'to': toAccountInput.value?.focus(); break
      case 'fee': feeInput.value?.focus(); break
      case 'feeMode': fieldsRoot.value?.querySelector<HTMLButtonElement>('.ledger-fee-mode-trigger')?.focus(); break
      case 'occurredAt': occurredAtInput.value?.focus(); break
    }
  },
})
</script>

<template>
  <div ref="fieldsRoot" class="ledger-transaction-form-fields" :data-mode="mode">
    <template v-if="financialFieldsEditable">
      <div :class="type === 'transfer' && transferKind !== 'general' ? 'ledger-transfer-amount-grid' : undefined">
        <NFormItem
          class="ledger-form-field ledger-amount-field"
          :show-feedback="false"
          required
        >
          <template #label>
            <div class="ledger-amount-label-row">
              <span>{{ income ? '应发金额' : type === 'adjustment' ? '目标余额' : type === 'transfer' && transferKind === 'repayment' ? '还款本金' : type === 'transfer' && transferKind === 'withdrawal' ? '提现金额' : '金额' }}</span>
              <span v-if="type === 'adjustment' && adjustmentBalance" class="ledger-received-amount">当前余额 {{ adjustmentBalance }}</span>
              <span v-if="amountExpressionPreview" class="ledger-amount-expression-preview" data-testid="ledger-amount-expression-preview" aria-live="polite">计算结果：{{ amountExpressionPreview }}</span>
              <span v-if="repaymentTotalAmount" class="ledger-received-amount">实际扣款 {{ repaymentTotalAmount }}</span>
              <span v-if="withdrawalReceivedAmount" class="ledger-received-amount">实际到账 {{ withdrawalReceivedAmount }}</span>
            </div>
          </template>
          <div class="ledger-money-field-control" @focusout="normalizeAmountExpression">
            <div class="ledger-money-input">
              <span>{{ currency }}</span>
              <NInput
                ref="amountInput"
                v-model:value="amount"
                class="ledger-money-control"
                type="text"
                size="small"
                :allow-input="allowAmountExpressionInput"
                :bordered="false"
                :input-props="{ id: `${idPrefix}-amount`, name: 'amount', inputmode: 'decimal', autocomplete: 'off', required: true }"
                placeholder="0.00"
                :disabled="saving"
                @keydown="onAmountKeydown"
              />
            </div>
          </div>
        </NFormItem>

        <NFormItem v-if="type === 'transfer' && transferKind !== 'general'" class="ledger-form-field" :show-feedback="false">
          <template #label>
            <div class="ledger-fee-label-row">
              <span>{{ transferFeeLabel }}</span>
              <NPopover
                v-if="hasPositiveTransferFee"
                v-model:show="feeModePopoverOpen"
                trigger="click"
                placement="bottom-end"
                :width="180"
                :content-style="{ padding: '4px' }"
                :show-arrow="false"
              >
                <template #trigger>
                  <NButton
                    class="ledger-fee-mode-trigger"
                    text
                    size="tiny"
                    :disabled="saving"
                    :aria-label="transferFeeMode ? `修改手续费方式：${transferFeeModeLabel}` : '选择手续费方式'"
                  >
                    {{ transferFeeModeLabel }}
                  </NButton>
                </template>
                <div class="ledger-fee-mode-options" role="radiogroup" aria-label="手续费方式">
                  <button
                    type="button"
                    role="radio"
                    :aria-checked="transferFeeMode === 'deducted'"
                    @click="selectTransferFeeMode('deducted')"
                  >
                    从提现金额中扣除
                  </button>
                  <button
                    type="button"
                    role="radio"
                    :aria-checked="transferFeeMode === 'extra'"
                    @click="selectTransferFeeMode('extra')"
                  >
                    额外扣除
                  </button>
                </div>
              </NPopover>
            </div>
          </template>
          <div class="ledger-money-input">
            <span>{{ currency }}</span>
            <NInput
              ref="feeInput"
              v-model:value="transferFeeAmount"
              class="ledger-money-control"
              type="text"
              size="small"
              :allow-input="allowTransferFeeInput"
              :bordered="false"
              :input-props="{ id: `${idPrefix}-fee-amount`, name: 'feeAmount', inputmode: transferKind === 'repayment' ? 'text' : 'decimal', autocomplete: 'off' }"
              placeholder="0.00"
              :disabled="saving"
            />
          </div>
        </NFormItem>
      </div>

      <div v-if="type !== 'transfer'" class="ledger-form-grid">
        <NFormItem class="ledger-form-field" label="账户" :show-feedback="false" required>
          <LedgerTransactionSelect
            ref="accountInput"
            v-model="accountId"
            label="账户"
            :id="`${idPrefix}-account`"
            name="accountId"
            required
            :options="accountOptions"
            :render-label="renderAccountLabel"
            placeholder="请选择账户"
            :disabled="saving"
          />
        </NFormItem>

        <NFormItem v-if="type !== 'adjustment'" class="ledger-form-field" label="分类" :show-feedback="false" required>
          <LedgerTransactionSelect
            ref="categoryInput"
            v-model="categoryId"
            label="分类"
            :id="`${idPrefix}-category`"
            name="categoryId"
            required
            option-layout="grid"
            :options="categoryOptions"
            :render-label="renderCategoryLabel"
            :placeholder="categoryOptions.length ? '请选择分类' : '暂无可用分类'"
            :disabled="saving"
          />
        </NFormItem>
      </div>

      <div v-else class="ledger-form-grid">
        <NFormItem class="ledger-form-field" label="转出账户" :show-feedback="false" required>
          <LedgerTransactionSelect
            ref="fromAccountInput"
            v-model="fromAccountId"
            label="转出账户"
            :id="`${idPrefix}-from-account`"
            name="fromAccountId"
            required
            :options="transferFromAccountOptions ?? transferAccountOptions"
            :render-label="renderAccountLabel"
            placeholder="请选择转出账户"
            :disabled="saving"
          />
        </NFormItem>
        <NFormItem class="ledger-form-field" label="转入账户" :show-feedback="false" required>
          <LedgerTransactionSelect
            ref="toAccountInput"
            v-model="toAccountId"
            label="转入账户"
            :id="`${idPrefix}-to-account`"
            name="toAccountId"
            required
            :options="transferToAccountOptions ?? transferAccountOptions"
            :render-label="renderAccountLabel"
            placeholder="请选择转入账户"
            :disabled="saving"
          />
        </NFormItem>
      </div>

      <div :class="type !== 'adjustment' ? 'ledger-form-grid ledger-transfer-time-grid' : undefined">
        <NFormItem class="ledger-form-field" label="发生时间" :show-feedback="false" required>
          <LedgerDateTimePicker
            ref="occurredAtInput"
            v-model="occurredAt"
            label="发生时间"
            :test-id="`${idPrefix}-occurred-at`"
            :disabled="saving"
          />
        </NFormItem>
        <NFormItem v-if="type === 'expense'" class="ledger-form-field" label="交易地点（可选）" :show-feedback="false">
          <NInput v-model:value="location" class="ledger-form-control" type="text" size="medium" maxlength="200"
            :input-props="{ id: `${idPrefix}-location`, name: 'location', autocomplete: 'off' }" :disabled="saving" />
        </NFormItem>
        <NFormItem v-if="type === 'income'" class="ledger-form-field" label="收入扣减（可选）" :show-feedback="false">
          <NButton attr-type="button" size="medium" class="ledger-form-control ledger-deduction-button"
            :theme-overrides="deductionButtonTheme"
            :title="deductionButtonLabel" :disabled="saving" aria-haspopup="dialog" :aria-expanded="deductionsOpen" @click="deductionsOpen = true">
            <span class="ledger-deduction-button-label">{{ deductionButtonLabel }}</span>
            <NIcon :size="15" aria-hidden="true"><ChevronRight /></NIcon>
          </NButton>
        </NFormItem>
        <NFormItem v-if="type === 'transfer'" class="ledger-form-field" label="转账类型" :show-feedback="false" required>
          <LedgerTransactionSelect
            :model-value="transferKind"
            label="转账类型"
            :id="`${idPrefix}-transfer-kind`"
            name="transferKind"
            required
            :options="transferKindOptions"
            placeholder="请选择转账类型"
            :disabled="saving"
            @update:model-value="selectTransferKind"
          />
        </NFormItem>
      </div>
    </template>

    <template v-else>
      <div class="ledger-readonly-fields" aria-label="交易财务字段只读">
        <span>金额：{{ readonlyAmount }}</span>
        <span>发生时间：{{ readonlyOccurredAt }}</span>
      </div>
      <NFormItem v-if="type === 'expense'" class="ledger-form-field" label="交易地点（可选）" :show-feedback="false">
        <NInput v-model:value="location" class="ledger-form-control" type="text" size="medium" maxlength="200" :disabled="saving"
          :input-props="{ id: `${idPrefix}-location`, name: 'location', autocomplete: 'off' }" />
      </NFormItem>
    </template>

    <LedgerIncomeDeductionsDialog v-if="type === 'income' && financialFieldsEditable" v-model:show="deductionsOpen" v-model:deductions="deductions"
      :currency="currency" :gross-amount="amount" />

    <NFormItem v-if="showPayee" class="ledger-form-field" label="交易对象（可选）" :show-feedback="false">
      <NInput
        v-model:value="payee"
        class="ledger-form-control"
        type="text"
        size="medium"
        :input-props="{ id: `${idPrefix}-payee`, name: 'payee', autocomplete: 'off' }"
        :disabled="saving"
      />
    </NFormItem>

    <NFormItem class="ledger-form-field note-field" :show-feedback="false">
      <template #label>
        <span>备注（可选）</span>
        <span v-if="type === 'expense'" class="budget-option">
          <NCheckbox v-model:checked="excludedFromBudget" size="small" :disabled="saving">排除预算</NCheckbox>
          <small>不计入预算，仍计入实际支出。</small>
        </span>
        <span v-else-if="type === 'transfer' && transferKind === 'repayment'" class="budget-option">
          <NCheckbox :checked="canExcludeRepaymentInterest && excludedFromBudget" size="small" :disabled="saving || !canExcludeRepaymentInterest" :aria-disabled="saving || !canExcludeRepaymentInterest" @update:checked="excludedFromBudget = $event">利息排除预算</NCheckbox>
          <small>仍计入实际支出。</small>
        </span>
      </template>
      <NInput
        v-model:value="note"
        class="ledger-form-control"
        type="textarea"
        size="medium"
        :input-props="{ id: `${idPrefix}-note`, name: 'note', rows: 3 }"
        :disabled="saving"
      />
    </NFormItem>
  </div>
</template>

<style scoped>
.note-field :deep(.n-form-item-label__text) { display: flex; align-items: center; justify-content: space-between; width: 100%; flex-wrap: wrap; }
.budget-option { display: inline-flex; align-items: center; gap: 6px; }
.budget-option :deep(.n-checkbox.n-checkbox--show-label) { line-height: 1rem; }
.budget-option small { color: var(--text-muted); font-size: 11px; }
.ledger-transaction-form-fields { display: grid; gap: 12px; min-width: 0; }
.ledger-deduction-button { min-width: 0; color: var(--text-muted); }
.ledger-deduction-button :deep(.n-button__content) { display: flex; width: 100%; min-width: 0; justify-content: space-between; gap: 4px; }
.ledger-deduction-button-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ledger-deduction-button :deep(.n-icon) { flex: none; }
.ledger-form-field { display: grid; gap: 4px; min-width: 0; }
.ledger-amount-field { margin-top: 12px; }
.ledger-form-field :deep(.n-form-item-label) { color: var(--text-h); font-size: .8rem; font-weight: 700; letter-spacing: .01em; }
.ledger-form-field :deep(.n-form-item-blank) { min-width: 0; }
.ledger-form-control { width: 100%; }
.ledger-form-field :deep(.ledger-form-control .n-input),
.ledger-form-field :deep(.ledger-form-control .n-base-selection),
.ledger-form-field :deep(.ledger-date-time-picker),
.ledger-form-field :deep(.ledger-date-time-picker .n-input-group) { width: 100%; }
.ledger-form-field :deep(.ledger-date-time-picker .n-date-picker),
.ledger-form-field :deep(.ledger-date-time-picker .n-time-picker) { min-width: 0; flex: 1 1 0; }
.ledger-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.ledger-transfer-amount-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
.ledger-transfer-amount-grid .ledger-amount-field { margin-top: 0; }
.ledger-fee-label-row { display: flex; width: 100%; align-items: center; justify-content: space-between; gap: 8px; }
.ledger-amount-label-row { display: flex; width: 100%; min-width: 0; align-items: center; justify-content: space-between; gap: 8px; }
.ledger-received-amount { color: var(--accent); font-size: .72rem; font-weight: 650; }
.ledger-fee-mode-trigger { color: var(--accent); font-size: .72rem; font-weight: 650; }
.ledger-fee-mode-options { display: grid; gap: 2px; }
.ledger-fee-mode-options button { padding: 5px 7px; border: 0; border-radius: 5px; background: transparent; color: var(--text); cursor: pointer; font: inherit; font-size: .82rem; text-align: left; }
.ledger-fee-mode-options button:hover,
.ledger-fee-mode-options button[aria-checked="true"] { background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); }
.ledger-money-input { display: flex; align-items: center; width: 100%; min-height: 34px; box-sizing: border-box; gap: 8px; padding: 2px 10px; border: 1px solid color-mix(in srgb, var(--accent) 28%, var(--border)); border-radius: 8px; background: color-mix(in srgb, var(--bg) 78%, transparent); box-shadow: 0 3px 12px color-mix(in srgb, var(--accent) 5%, transparent); }
.ledger-money-input:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent); }
.ledger-money-input > span { color: var(--accent); font-size: .78rem; font-weight: 750; }
.ledger-money-control { flex: 1; min-width: 0; font-size: .95rem; font-weight: 650; }
.ledger-money-field-control { display: grid; width: 100%; min-width: 0; gap: 4px; }
.ledger-amount-expression-preview { min-width: 0; overflow: hidden; color: var(--accent); font-size: .72rem; font-weight: 650; line-height: 1.35; text-overflow: ellipsis; white-space: nowrap; }
.ledger-readonly-fields { display: flex; flex-wrap: wrap; gap: 8px; color: var(--text-muted); font-size: .78rem; }
.ledger-readonly-fields span { padding: 6px 9px; border: 1px solid color-mix(in srgb, var(--border) 68%, transparent); border-radius: 7px; background: color-mix(in srgb, var(--bg-soft) 60%, transparent); }
.ledger-transaction-form-fields :deep(.n-base-selection-label__render-label),
.ledger-transaction-form-fields :deep(.n-base-selection-input__content),
.ledger-transaction-form-fields :deep(.n-base-selection-overlay__wrapper) { width: 100%; min-width: 0; }
.ledger-transaction-form-fields :deep(.n-base-selection-label__render-label),
.ledger-transaction-form-fields :deep(.n-base-selection-overlay__wrapper),
.ledger-transaction-form-fields :deep(.n-base-selection-input),
.ledger-transaction-form-fields :deep(.n-base-selection-input__content) { display: flex; height: 100%; align-items: center; }
@media (max-width: 600px) {
  .ledger-deduction-button { padding-inline: 8px; font-size: .75rem; }
  .ledger-transfer-amount-grid { grid-template-columns: 1fr; }
  /* Keep the date readable and align both two-column rows to the same dividers. */
  .ledger-form-grid { grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); }
}
</style>
