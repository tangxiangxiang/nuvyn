<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NCard, NIcon, NInput, NModal } from 'naive-ui'
import { Plus, X } from '@vicons/tabler'
import { deductionNameLimit, isIncomeDeductions } from '../../../shared/ledgerIncome'
import { evaluateIncome, newDeductionId, type DeductionDraft } from '../../features/ledger/incomeDeductions'
import { evaluateLedgerAmountExpression, formatLedgerMoney } from '../../features/ledger/money'

const props = defineProps<{ currency: string; grossAmount: string }>()
const open = defineModel<boolean>('show', { required: true })
const deductions = defineModel<DeductionDraft[]>('deductions', { required: true })
const draft = ref<DeductionDraft[]>([])
const attempted = ref(false)

// Only confirmation publishes the isolated draft. Cancel, Escape and parent
// teardown discard it, including changes to existing object identities.
watch(open, (show) => {
  if (show) {
    draft.value = deductions.value.map(row => ({ ...row }))
    attempted.value = false
  }
}, { immediate: true })

const gross = computed(() => {
  const result = evaluateLedgerAmountExpression(props.grossAmount, props.currency)
  return result.status === 'complete' ? result.amountMinor : null
})
const income = computed(() => evaluateIncome(gross.value ?? 0, draft.value, props.currency))
const error = computed(() => {
  if (!draft.value.length) return ''
  const { payload, error } = income.value
  if (!payload || !isIncomeDeductions(payload.deductions)) return error || '扣减项目无效。'
  // Allow configuring valid items before the main amount has been entered.
  // The existing transaction validator still requires a positive net amount.
  return gross.value === null ? '' : error
})
function money(value: number | null): string {
  return value === null ? '—' : formatLedgerMoney(value, props.currency)
}
const net = computed(() => {
  const amount = income.value.payload?.amountMinor
  return gross.value !== null && amount !== undefined && amount > 0 ? amount : null
})

function updateRow(id: string, patch: Partial<DeductionDraft>) {
  draft.value = draft.value.map(row => row.id === id ? { ...row, ...patch } : row)
}
function normalize(row: DeductionDraft) {
  if (!/[+-]/.test(row.amount)) return
  const result = evaluateLedgerAmountExpression(row.amount, props.currency)
  if (result.status === 'complete' && result.amountMinor > 0) updateRow(row.id, { amount: result.normalized })
}
function allowAmount(value: string) {
  return evaluateLedgerAmountExpression(value, props.currency).status !== 'invalid'
}
function confirm() {
  attempted.value = true
  if (error.value) return
  deductions.value = draft.value.map(row => ({ ...row }))
  open.value = false
}
</script>

<template>
  <NModal v-model:show="open" :mask-closable="false">
    <NCard
      class="ledger-transaction-modal ledger-income-deductions-dialog ledger-scroll-area"
      data-testid="ledger-income-deductions-dialog"
      size="small" :bordered="false" role="dialog" aria-modal="true" aria-label="收入扣减"
    >
      <template #header><h2 class="ledger-transaction-modal-title">收入扣减</h2></template>
      <template #header-extra>
        <NButton class="ledger-close-button" attr-type="button" size="small" :bordered="false" aria-label="关闭收入扣减" @click="open = false">
          <NIcon :size="18" aria-hidden="true"><X /></NIcon>
        </NButton>
      </template>
      <div class="deduction-body">
        <div class="deduction-list-header">
          <span>扣减项目</span>
          <NButton size="small" quaternary attr-type="button" aria-label="添加扣减" @click="draft = [...draft, { id: newDeductionId(), name: '', amount: '' }]">
            <NIcon :size="17" aria-hidden="true"><Plus /></NIcon>
          </NButton>
        </div>
        <div v-if="!draft.length" class="deduction-empty">暂无扣减项目</div>
        <div v-for="(row, index) in draft" :key="row.id" class="deduction-row">
          <NInput :value="row.name" size="medium" placeholder="扣减名称" :maxlength="deductionNameLimit" :input-props="{ 'aria-label': '扣减名称 ' + (index + 1) }" @update:value="updateRow(row.id, { name: $event })" />
          <NInput :value="row.amount" size="medium" placeholder="0.00" :allow-input="allowAmount" :input-props="{ 'aria-label': '扣减金额 ' + (index + 1), inputmode: 'decimal' }" @update:value="updateRow(row.id, { amount: $event })" @blur="normalize(row)" />
          <NButton size="small" quaternary attr-type="button" :aria-label="'删除扣减 ' + (index + 1)" @click="draft = draft.filter(item => item.id !== row.id)">
            <NIcon :size="15" aria-hidden="true"><X /></NIcon>
          </NButton>
        </div>
        <div class="deduction-summary" aria-live="polite">
          <div><span>收入总额</span><strong>{{ money(gross) }}</strong></div>
          <div><span>扣减合计</span><strong>{{ money(income.total) }}</strong></div>
          <div class="deduction-net"><span>实际到账</span><strong>{{ money(net) }}</strong></div>
        </div>
        <p v-if="attempted && error" class="deduction-error" role="alert">{{ error }}</p>
        <div class="deduction-actions">
          <NButton class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" @click="open = false">取消</NButton>
          <NButton class="ledger-primary-button" attr-type="button" size="small" :bordered="false" @click="confirm">确认</NButton>
        </div>
      </div>
    </NCard>
  </NModal>
</template>

<style scoped>
.ledger-income-deductions-dialog.n-card { width: min(500px, calc(100vw - 32px)); background: var(--bg); }
.deduction-body { display: grid; gap: 8px; padding-top: 6px; }
.deduction-list-header { display: flex; align-items: center; justify-content: space-between; color: var(--text-h); font-size: .8rem; font-weight: 650; }
.deduction-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, .8fr) auto; align-items: center; gap: 8px; }
.deduction-row :deep(.n-input:nth-child(2) input) { text-align: right; font-variant-numeric: tabular-nums; }
.deduction-empty { padding: 12px 0; text-align: center; color: var(--text-muted); font-size: .8rem; }
.deduction-summary { display: grid; gap: 8px; padding-top: 12px; border-top: 1px solid var(--border); font-size: .83rem; }
.deduction-summary > div { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.deduction-summary span { color: var(--text-muted); }
.deduction-summary strong { font-variant-numeric: tabular-nums; }
.deduction-net strong { color: var(--ledger-income); }
.deduction-error { margin: 0; color: var(--ledger-expense); font-size: .8rem; }
.deduction-actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 2px; }
@media (max-width: 600px) {
  .ledger-income-deductions-dialog.n-card { width: 100%; }
  .deduction-actions > button { flex: 1; }
}
</style>
