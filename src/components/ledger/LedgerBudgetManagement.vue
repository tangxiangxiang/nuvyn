<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { NButton, NInput } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { getLedgerBudget, saveLedgerBudget } from '../../features/ledger/api'
import { ledgerDecimalFromMinor, parseLedgerMoney } from '../../features/ledger/money'
import type { LedgerBudget, LedgerBudgetChange } from '../../../shared/ledgerBudget'
import LedgerBudgetSummary from './LedgerBudgetSummary.vue'

const { t } = useI18n()
const result = shallowRef<LedgerBudget | null>()
const loading = ref(false)
const saving = ref(false)
const failure = ref(false)
const invalid = ref(false)
const amount = ref('')
const defaultAmount = ref('')
const monthInput = ref('')
let active: AbortController | undefined
const month = computed(() => result.value?.month)
const source = computed(() => result.value?.source === 'month' ? 'ledger.budget.override' : 'ledger.budget.inherited')

function apply(value: LedgerBudget | null) {
  result.value = value
  if (!value) return
  monthInput.value = value.month
  amount.value = value.budgetMinor === null ? '' : ledgerDecimalFromMinor(value.budgetMinor, value.currency)
  defaultAmount.value = value.currentDefaultMinor === null ? '' : ledgerDecimalFromMinor(value.currentDefaultMinor, value.currency)
}

async function load(next?: string) {
  active?.abort()
  const request = active = new AbortController()
  loading.value = true
  failure.value = invalid.value = false
  try {
    const value = await getLedgerBudget(next, request.signal)
    if (!request.signal.aborted) apply(value)
  } catch {
    if (!request.signal.aborted) failure.value = true
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}

function selectMonth() {
  try {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthInput.value) || monthInput.value.startsWith('0000')) throw Error()
    void load(monthInput.value)
  } catch { invalid.value = true }
}
function step(direction: number) {
  if (!month.value) return
  monthInput.value = Temporal.PlainYearMonth.from(month.value).add({ months: direction }).toString()
  selectMonth()
}
async function save(kind: LedgerBudgetChange['kind'], cancel = false) {
  const value = result.value
  if (!value || loading.value || saving.value) return
  failure.value = invalid.value = false
  let change: LedgerBudgetChange
  try {
    if (kind === 'inherit') {
      change = { kind, month: value.month }
    } else {
      const parsed = cancel ? null : parseLedgerMoney(kind === 'default' ? defaultAmount.value : amount.value, value.currency)
      if (parsed !== null && parsed < 0) throw Error()
      change = kind === 'default' ? { kind, amountMinor: parsed } : { kind, month: value.month, amountMinor: parsed }
    }
  } catch { invalid.value = true; return }
  active?.abort()
  const request = active = new AbortController()
  saving.value = true
  try {
    const updated = await saveLedgerBudget(change, request.signal)
    if (!request.signal.aborted) {
      if (value.month === updated.month) apply(updated)
      else await load(value.month)
    }
  } catch {
    if (!request.signal.aborted) failure.value = true
  } finally { saving.value = false }
}
onMounted(() => void load())
onBeforeUnmount(() => active?.abort())
</script>

<template>
  <section class="budget-manager" :aria-busy="loading || saving">
    <h2>{{ t('ledger.budget.manage') }}</h2>
    <p v-if="failure" role="alert">{{ t('ledger.budget.failed') }}
      <NButton v-if="!result" text @click="load()">{{ t('home.retry') }}</NButton>
    </p>
    <p v-if="invalid" role="alert">{{ t('ledger.budget.invalid') }}</p>
    <p v-if="result === null">{{ t('ledger.budget.uninitialized') }}</p>
    <template v-if="result">
      <form class="budget-controls" @submit.prevent="selectMonth">
        <NButton attr-type="button" :aria-label="t('ledger.budget.prev')" :disabled="saving" @click="step(-1)">‹</NButton>
        <NInput v-model:value="monthInput" :input-props="{ 'aria-label': t('ledger.budget.month') }" placeholder="YYYY-MM" :disabled="saving" />
        <NButton attr-type="button" :aria-label="t('ledger.budget.next')" :disabled="saving" @click="step(1)">›</NButton>
        <NButton attr-type="submit" :disabled="saving" :loading="loading">{{ t('ledger.budget.view') }}</NButton>
      </form>
      <LedgerBudgetSummary :budget="result" />
      <p class="budget-source">{{ t(source) }}</p>
      <form class="budget-edit" @submit.prevent="save('month')">
        <label for="budget-month-amount">{{ t('ledger.budget.month_amount') }}</label>
        <NInput v-model:value="amount" :input-props="{ id: 'budget-month-amount', inputmode: 'decimal' }" :disabled="saving || loading" />
        <div class="budget-controls">
          <NButton attr-type="submit" type="primary" :disabled="saving || loading">{{ t('projects.save') }}</NButton>
          <NButton v-if="result.source === 'month'" attr-type="button" :disabled="saving || loading" @click="save('inherit')">{{ t('ledger.budget.inherit') }}</NButton>
          <NButton v-if="result.budgetMinor !== null" attr-type="button" :disabled="saving || loading" @click="save('month', true)">{{ t('ledger.budget.disable_month') }}</NButton>
        </div>
      </form>
      <form class="budget-edit" @submit.prevent="save('default')">
        <label for="budget-default-amount">{{ t('ledger.budget.default') }}</label>
        <NInput v-model:value="defaultAmount" :input-props="{ id: 'budget-default-amount', inputmode: 'decimal' }" :disabled="saving || loading" />
        <p class="budget-source">{{ t('ledger.budget.default_hint') }}</p>
        <div class="budget-controls">
          <NButton attr-type="submit" type="primary" :disabled="saving || loading">{{ t('projects.save') }}</NButton>
          <NButton v-if="result.currentDefaultMinor !== null" attr-type="button" :disabled="saving || loading" @click="save('default', true)">{{ t('ledger.budget.disable_default') }}</NButton>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
.budget-manager { display: grid; gap: 12px; min-width: 0; }
.budget-manager h2, .budget-manager p { margin: 0; }
.budget-manager h2 { color: var(--text-h); font-size: 1.05rem; }
.budget-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.budget-controls :deep(.n-input) { width: 7.5rem; }
.budget-edit { display: grid; justify-items: start; gap: 8px; padding-top: 12px; border-top: 1px solid var(--border); }
.budget-edit :deep(.n-input) { max-width: 16rem; }
.budget-source { color: var(--text-muted); font-size: .78rem; }
</style>
