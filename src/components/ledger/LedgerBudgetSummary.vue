<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { computed } from 'vue'
import { useI18n } from '../../composables/useI18n'
import { formatLedgerMoney } from '../../features/ledger/money'
import type { LedgerBudget } from '../../../shared/ledgerBudget'

const emit = defineEmits<{ navigate: [] }>()
const props = defineProps<{ budget: LedgerBudget }>()
const { t, locale } = useI18n()
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const over = computed(() => (props.budget.remainingMinor ?? 0) < 0)
const usage = computed(() => props.budget.usagePercent?.replace(/0+$/, '').replace(/\.$/, ''))
const money = (value: number | null) => value === null ? t('ledger.budget.unset') : formatLedgerMoney(value, props.budget.currency, language.value)
</script>

<template>
  <div class="budget-summary" :class="{ 'is-over': over, 'is-unset': budget.budgetMinor === null }">
    <dl class="budget-values">
      <div><dt>{{ t('ledger.budget.amount') }}</dt><dd>{{ money(budget.budgetMinor) }}</dd></div>
      <div><dt>{{ t(budget.excludedMinor ? 'ledger.budget.included' : 'ledger.budget.spent') }}</dt><dd>{{ money(budget.spentMinor) }}</dd></div>
      <div><dt>{{ t(over ? 'ledger.budget.over' : 'ledger.budget.remaining') }}</dt>
        <dd>{{ budget.budgetMinor !== null && budget.remainingMinor === null ? t('ledger.budget.overflow') : money(budget.remainingMinor) }}</dd>
      </div>
    </dl>
    <div v-if="budget.excludedMinor" class="budget-breakdown">
      <RouterLink :to="{ name: 'ledger-transactions', query: { type: 'budget-excluded', from: budget.cycle.start, to: budget.cycle.end } }"
        @click="emit('navigate')">{{ t('ledger.budget.excluded') }} {{ money(budget.excludedMinor) }} ›</RouterLink>
      <span>{{ t('ledger.budget.actual') }} {{ money(budget.actualExpenseMinor!) }}</span>
    </div>
    <div :class="{ 'budget-inapplicable': budget.budgetMinor === null }" :aria-hidden="budget.budgetMinor === null ? true : undefined">
      <progress :aria-label="t('ledger.budget.usage')" :value="budget.progress" max="100" />
      <div class="budget-meta">
        <span v-if="usage !== undefined">{{ t('ledger.budget.percent', { percent: usage }) }}</span>
        <span v-else>{{ t('ledger.budget.zero') }}</span>
        <span v-if="budget.daysRemaining !== null">{{ t('ledger.budget.days', { count: budget.daysRemaining }) }}</span>
      </div>
      <p class="budget-daily" :class="{ 'budget-inapplicable': budget.dailyAllowanceMinor === null }" :aria-hidden="budget.dailyAllowanceMinor === null ? true : undefined">
        <span>{{ t('ledger.budget.daily') }}</span><strong>{{ money(budget.dailyAllowanceMinor) }}</strong>
      </p>
    </div>
  </div>
</template>

<style scoped>
.budget-breakdown { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; margin-bottom: 10px; font-size: .82rem; color: var(--text-muted); }
.budget-breakdown a { color: var(--text-h); text-underline-offset: 3px; }
.budget-inapplicable { visibility: hidden; }
.budget-summary { min-width: 0; font-variant-numeric: tabular-nums; }
.budget-values { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin: 0 0 9px; }
.budget-values > div { min-width: 0; text-align: start; }
.budget-values dt, .budget-meta, .budget-daily { color: var(--text); font-size: .77rem; }
.budget-values dd { margin: 4px 0 0; color: var(--text-h); font-size: clamp(.85rem, 2.1vw, 1.17rem); font-weight: 650; overflow-wrap: anywhere; }
.budget-values > div:last-child dd { color: var(--ledger-income); }
.is-unset .budget-values > div:last-child dd { color: var(--text-muted); }
.is-over .budget-values > div:last-child dd { color: var(--ledger-expense); }
progress { display: block; width: 100%; height: 4px; border: 0; border-radius: 2px; appearance: none; color: var(--ledger-income); accent-color: currentColor; background: var(--border); overflow: hidden; }
.is-over progress { color: var(--ledger-expense); }
progress::-webkit-progress-bar { background: var(--border); }
progress::-webkit-progress-value { background: currentColor; }
progress::-moz-progress-bar { background: currentColor; }
.budget-meta, .budget-daily { display: flex; justify-content: space-between; gap: 8px; margin: 7px 0 0; flex-wrap: wrap; }
.budget-daily { align-items: center; padding-block-start: var(--budget-section-gap, 14px); border-top: 1px solid var(--border); }
.budget-daily strong { color: var(--text-h); overflow-wrap: anywhere; }
</style>
