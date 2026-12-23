<script setup lang="ts">
import { computed } from 'vue'
import type { LedgerBudget } from '../../../shared/ledgerBudget'
import { useI18n } from '../../composables/useI18n'
import { formatLedgerMoney } from '../ledger/money'
import { projectHomeBudgetRing } from './budgetRing'

const props = defineProps<{ budget: LedgerBudget }>()
const { t, locale } = useI18n()
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const over = computed(() => (props.budget.remainingMinor ?? 0) < 0)
const percent = computed(() => props.budget.usagePercent?.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''))
const ring = computed(() => projectHomeBudgetRing(props.budget))
const center = computed(() => percent.value === undefined ? '—' : `${percent.value}%`)
const money = (value: number | null) => value === null ? '—' : formatLedgerMoney(value, props.budget.currency, language.value)
</script>

<template>
  <div class="home-budget-body" :class="{ 'is-over': over }">
    <div class="home-budget-ring" :class="`is-${ring.tone}`" role="img"
      :aria-label="(percent === undefined ? t('ledger.budget.zero') : t('ledger.budget.percent', { percent }))
        + ' · ' + t('home.budget_time_progress', { percent: Math.round(ring.timeProgress * 10) / 10 })">
      <svg viewBox="0 0 58 58" fill="none" aria-hidden="true" focusable="false">
        <circle class="ring-track" cx="29" cy="29" r="26.5" />
        <circle v-if="budget.progress > 0" class="ring-fill" cx="29" cy="29" r="26.5" pathLength="100"
          :stroke-dasharray="`${budget.progress} 100`" transform="rotate(-90 29 29)" />
        <circle class="ring-track" cx="29" cy="29" r="23" />
        <circle v-if="ring.timeProgress > 0" class="ring-time" cx="29" cy="29" r="23" pathLength="100"
          :stroke-dasharray="`${ring.timeProgress} 100`" transform="rotate(-90 29 29)" />
      </svg>
      <div class="ring-label" aria-hidden="true">
        <strong :class="{ 'is-long': center.length > 6, 'is-wide': center.length > 7 }">{{ center }}</strong>
      </div>
    </div>
    <div class="home-budget-details">
      <dl>
        <div><dt>{{ t('ledger.budget.amount') }}</dt><dd>{{ money(budget.budgetMinor) }}</dd></div>
        <div><dt>{{ t('ledger.budget.spent') }}</dt><dd>{{ money(budget.spentMinor) }}</dd></div>
        <div>
          <dt>{{ t('ledger.budget.remaining') }}<span v-if="over" class="budget-warning">{{ t('ledger.budget.over') }}</span></dt>
          <dd class="budget-remaining">{{ budget.budgetMinor !== null && budget.remainingMinor === null ? t('ledger.budget.overflow') : money(budget.remainingMinor) }}</dd>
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
.home-budget-ring { position: relative; width: clamp(82px, 9vw, 100px); aspect-ratio: 1; color: var(--ledger-income); color: light-dark(#258451, var(--ledger-income)); }
.home-budget-ring.is-near { color: var(--nuvyn-warning); color: light-dark(#a26612, var(--nuvyn-warning)); }
.home-budget-ring.is-over { color: var(--ledger-expense); color: light-dark(#c94a45, var(--ledger-expense)); }
.home-budget-ring svg { display: block; width: 100%; }
.home-budget-ring circle { stroke-width: 1.45; }
.ring-track { stroke: color-mix(in srgb, var(--text-muted) 18%, transparent); }
.ring-fill { stroke: currentColor; stroke-linecap: round; }
.ring-time { stroke: #638aa8; stroke: light-dark(#638aa8, #7ca3c2); stroke-linecap: round; }
.ring-label { position: absolute; inset: 12%; display: grid; place-items: center; text-align: center; }
.ring-label strong { font-size: clamp(1.025rem, 1.8vw, 1.25rem); font-weight: 600; overflow-wrap: anywhere; line-height: 1.08; }
.ring-label strong.is-long { font-size: clamp(.875rem, 1.53vw, 1.0625rem); }
.ring-label strong.is-wide { font-size: .76rem; }
.home-budget-details { font-size: .8rem; color: var(--text-muted); }
.home-budget-details dl { margin: 0; }
.home-budget-details dl > div { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); gap: 8px; align-items: baseline; padding: 4px 0; }
.home-budget-details dd { margin: 0; text-align: end; color: var(--text-h); font-weight: 650; overflow-wrap: anywhere; }
.home-budget-details dt { min-width: 0; overflow-wrap: anywhere; }
.home-budget-details small { color: var(--text-muted); opacity: .85; font-size: .69rem; white-space: nowrap; }
.home-budget-details .budget-remaining { color: var(--ledger-income); }
.is-over .budget-remaining, .budget-warning { color: var(--ledger-expense); }
.budget-warning { margin-inline-start: .5em; font-size: .68rem; }
</style>
