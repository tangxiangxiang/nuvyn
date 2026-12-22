<script setup lang="ts">
import { computed } from 'vue'
import type { LedgerBudget } from '../../../shared/ledgerBudget'
import { useI18n } from '../../composables/useI18n'
import { formatLedgerMoney } from '../ledger/money'

const props = defineProps<{ budget: LedgerBudget }>()
const { t, locale } = useI18n()
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const over = computed(() => (props.budget.remainingMinor ?? 0) < 0)
const percent = computed(() => props.budget.usagePercent?.replace(/0+$/, '').replace(/\.$/, ''))
const center = computed(() => percent.value === undefined ? '—' : `${percent.value}%`)
const money = (value: number | null) => value === null ? '—' : formatLedgerMoney(value, props.budget.currency, language.value)
</script>

<template>
  <div class="home-budget-body" :class="{ 'is-over': over }">
    <div class="home-budget-ring" role="img"
      :aria-label="percent === undefined ? t('ledger.budget.zero') : t('ledger.budget.percent', { percent })">
      <svg viewBox="0 0 58 58" fill="none" aria-hidden="true" focusable="false">
        <circle class="ring-track" cx="29" cy="29" r="26.5" />
        <circle v-if="budget.progress > 0" class="ring-fill" cx="29" cy="29" r="26.5" pathLength="100"
          :stroke-dasharray="`${budget.progress} 100`" transform="rotate(-90 29 29)" />
      </svg>
      <div class="ring-label" aria-hidden="true">
        <strong :class="{ 'is-wide': center.length > 7 }">{{ center }}</strong>
        <span>{{ t(percent === undefined ? 'ledger.budget.zero' : 'home.budget_used') }}</span>
      </div>
    </div>
    <div class="home-budget-details">
      <dl>
        <div><dt>{{ t('ledger.budget.amount') }}</dt><dd>{{ money(budget.budgetMinor) }}</dd></div>
        <div><dt>{{ t('ledger.budget.spent') }}</dt><dd>{{ money(budget.spentMinor) }}</dd></div>
        <div>
          <dt>{{ t('ledger.budget.remaining') }}<span v-if="over" class="budget-warning">{{ t('ledger.budget.over') }}</span></dt>
          <dd class="budget-remaining">{{ money(budget.remainingMinor) }}</dd>
        </div>
        <div v-if="budget.dailyAllowanceMinor !== null">
          <dt>
            {{ t('home.budget_daily') }}
            <small v-if="budget.daysRemaining !== null"> · {{ t('home.budget_days', { count: budget.daysRemaining }) }}</small>
          </dt>
          <dd>{{ money(budget.dailyAllowanceMinor) }}</dd>
        </div>
      </dl>
    </div>
  </div>
</template>

<style scoped>
.home-budget-body { display: grid; align-items: center; grid-template-columns: auto minmax(0, 1fr); gap: clamp(16px, 3vw, 32px); font-variant-numeric: tabular-nums; }
.home-budget-ring { position: relative; width: clamp(82px, 9vw, 100px); aspect-ratio: 1; color: var(--ledger-income); }
.home-budget-ring svg { display: block; width: 100%; stroke-width: 1.75; }
.ring-track { stroke: var(--border); }
.ring-fill { stroke: currentColor; }
.ring-label { position: absolute; inset: 14%; display: grid; align-content: center; gap: 3px; text-align: center; }
.ring-label strong { font-size: 1.1rem; font-weight: 650; overflow-wrap: anywhere; line-height: 1.08; }
.ring-label strong.is-wide { font-size: .76rem; }
.ring-label span, .home-budget-details { font-size: .8rem; color: var(--text-muted); }
.home-budget-details dl { margin: 0; }
.home-budget-details dl > div { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); gap: 8px; align-items: baseline; padding: 4px 0; }
.home-budget-details dd { margin: 0; text-align: end; color: var(--text-h); font-weight: 650; overflow-wrap: anywhere; }
.home-budget-details dt { min-width: 0; overflow-wrap: anywhere; }
.home-budget-details small { color: var(--text-muted); opacity: .85; font-size: .69rem; white-space: nowrap; }
.home-budget-details .budget-remaining { color: var(--ledger-income); }
.is-over .home-budget-ring, .is-over .budget-remaining, .budget-warning { color: var(--ledger-expense); }
.budget-warning { margin-inline-start: .5em; font-size: .68rem; }
</style>
