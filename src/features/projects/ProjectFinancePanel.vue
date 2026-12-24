<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { X } from '@vicons/tabler'
import type { ProjectFinanceSummary, ProjectReference } from '../../../shared/projects'
import LedgerRecentTransactionRow from '../../components/ledger/LedgerRecentTransactionRow.vue'
import { useI18n } from '../../composables/useI18n'
import { formatLedgerMoney, formatLedgerSignedMoney } from '../ledger/money'
import { openingDateInputFromInstant } from '../ledger/time'

const props = defineProps<{
  rows: ProjectReference[]
  summary: ProjectFinanceSummary | null
  locale: string
  busy: boolean
}>()
const emit = defineEmits<{ activate: [row: ProjectReference]; unlink: [row: ProjectReference] }>()
const { t } = useI18n()
type TransactionRow = ProjectReference & { transaction: NonNullable<ProjectReference['transaction']> }

const groups = computed(() => {
  const byDay = new Map<string, TransactionRow[]>()
  // The detail projection already provides Ledger's stable descending order.
  for (const row of props.rows) {
    if (!row.transaction) continue
    const date = openingDateInputFromInstant(row.transaction.at, row.transaction.timezone)
    const existing = byDay.get(date)
    if (existing) existing.push(row as TransactionRow)
    else byDay.set(date, [row as TransactionRow])
  }
  return [...byDay.entries()].map(([date, rows]) => {
    const first = rows[0]!.transaction
    const today = openingDateInputFromInstant(Date.now(), first.timezone)
    const label = new Intl.DateTimeFormat(props.locale, {
      timeZone: first.timezone,
      ...(date.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}),
      month: 'long', day: 'numeric',
    }).format(new Date(first.at))
    return { date, label, rows }
  })
})
const metrics = computed(() => {
  const summary = props.summary
  return [
    { key: 'income', label: 'projects.finance_income', value: summary ? formatLedgerMoney(summary.incomeMinor, summary.currency, props.locale) : '—' },
    { key: 'expense', label: 'projects.finance_expense', value: summary ? formatLedgerMoney(summary.expenseMinor, summary.currency, props.locale) : '—' },
    { key: 'net', label: 'projects.finance_net', value: summary ? formatLedgerSignedMoney(summary.balanceMinor, summary.currency, props.locale) : '—' },
  ]
})
</script>

<template>
  <section class="project-finance" data-project-group="ledger" :aria-label="t('projects.finance')">
    <dl class="project-finance-summary">
      <div v-for="metric in metrics" :key="metric.key" class="project-finance-metric" :data-metric="metric.key">
        <dt>{{ t(metric.label) }}</dt>
        <dd>{{ metric.value }}</dd>
      </div>
    </dl>
    <p v-if="!summary && rows.length" class="project-finance-unavailable" role="status">{{ t('projects.finance_summary_unavailable') }}</p>
    <div class="project-finance-list" tabindex="0" :aria-label="t('projects.linked_finance')">
      <section v-for="group in groups" :key="group.date" class="project-finance-day" :data-date="group.date">
        <h3>{{ group.label }}</h3>
        <ul>
          <li v-for="row in group.rows" :key="row.id" class="project-finance-row">
            <LedgerRecentTransactionRow class="project-finance-transaction" :transaction="row.transaction"
              :locale="locale" time-only @activate="emit('activate', row)" />
            <NButton size="tiny" quaternary class="project-finance-unlink" :disabled="busy"
              :aria-label="t('projects.unlink') + ': ' + row.title" @click="emit('unlink', row)">
              <NIcon :component="X" :size="15" aria-hidden="true" />
            </NButton>
          </li>
        </ul>
      </section>
      <p v-if="!groups.length" class="project-finance-empty">{{ t('projects.no_content') }}</p>
    </div>
  </section>
</template>

<style scoped>
.project-finance {
  display: flex; flex-direction: column; gap: 14px; max-height: 100%; min-height: 0; min-width: 0;
}
.project-finance-summary, .project-finance-list {
  border: 1px solid var(--border); border-radius: 12px; background: var(--bg); box-sizing: border-box;
}
.project-finance-summary {
  flex: none; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin: 0; padding: 15px 18px;
}
.project-finance-metric { min-width: 0; padding-inline: 24px; }
.project-finance-metric:first-child { padding-inline-start: 0; }
.project-finance-metric + .project-finance-metric { border-inline-start: 1px solid var(--border); }
.project-finance-metric dt { color: var(--text-muted); font-size: .84rem; margin-bottom: 5px; }
.project-finance-metric dd {
  margin: 0; color: var(--text-h); font-size: clamp(1rem, 1.5vw, 1.4rem); font-weight: 650;
  font-variant-numeric: tabular-nums; line-height: 1.35; overflow-wrap: anywhere;
}
.project-finance-metric[data-metric='income'] dd { color: var(--ledger-income); }
.project-finance-metric[data-metric='expense'] dd { color: var(--ledger-expense); }
.project-finance-unavailable, .project-finance-empty { font-size: .88rem; color: var(--text-muted); margin: 6px 2px; }
.project-finance-list {
  flex: 1 1 auto; min-height: 0; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain;
  padding: 9px 16px 12px;
}
.project-finance-list::-webkit-scrollbar { display: none; }
.project-finance-day + .project-finance-day { margin-top: 10px; }
.project-finance-day h3 { margin: 8px 3px 2px; color: var(--text-muted); font-size: .84rem; font-weight: 550; }
.project-finance-day ul { list-style: none; margin: 0; padding: 0; }
.project-finance-row {
  display: flex; min-width: 0; align-items: center; border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
}
.project-finance-row:last-child { border-bottom: 0; }
.project-finance-transaction { flex: 1; min-width: 0; padding-inline: 3px; }
.project-finance-unlink { flex: none; width: 24px; color: var(--text-muted); opacity: 0; }
.project-finance-row:hover .project-finance-unlink, .project-finance-row:focus-within .project-finance-unlink { opacity: 1; }
@media (max-width: 680px) {
  .project-finance-summary { padding: 12px; }
  .project-finance-metric { padding-inline: 10px; }
  .project-finance-list { padding-inline: 10px; }
}
</style>
