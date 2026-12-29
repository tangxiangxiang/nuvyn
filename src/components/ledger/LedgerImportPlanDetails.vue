<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NInput, NSelect, NAlert } from 'naive-ui'
import type { LedgerImportPlan, LedgerImportDifference, LedgerImportFieldValue } from '../../../shared/ledgerImport'
import type { LedgerExchangeSnapshot } from '../../../shared/ledgerExchange'
import { formatLedgerMoney } from '../../features/ledger/money'
import { useI18n } from '../../composables/useI18n'
import { formatLedgerBudgetCycle, ledgerBudgetDisplayBounds, formatLedgerTransactionDateTime } from '../../features/ledger/time'

const props = defineProps<{ plan: LedgerImportPlan; snapshot: LedgerExchangeSnapshot }>()
const { t, locale } = useI18n()
const search = ref('')
const group = ref('all')
const source = ref('all')
const page = ref(1)
const rowsRegion = ref<HTMLElement>()
const perPage = 25
const groupOptions = computed(() => [
  { label: t('ledger.import.all_objects'), value: 'all' },
  { label: t('ledger.import.accounts'), value: 'account' },
  { label: t('ledger.import.categories'), value: 'category' },
  { label: t('ledger.import.transactions'), value: 'transaction' },
  { label: t('ledger.import.deductions'), value: 'deductions' },
  { label: t('ledger.import.noops'), value: 'noop' },
  { label: t('ledger.import.warnings'), value: 'warnings' },
])
const sourceOptions = computed(() => [
  { label: t('ledger.import.all_changes'), value: 'all' },
  ...['direct', 'mapping', 'derived'].map(value => ({ label: t(`ledger.import.${value}`), value })),
])
const currency = computed(() => props.snapshot.state.settings.baseCurrency)
const timezone = computed(() => props.snapshot.state.settings.timezone)
const categories = computed(() => new Map(props.snapshot.state.categories.map(row => [row.id, row.name])))
const finalCategories = computed(() => new Map(props.plan.categoryDifferences.map(row => [row.id, row.after.name])))
const accounts = computed(() => new Map(props.snapshot.state.accounts.map(row => [row.id, row.name])))
const transactions = computed(() => new Map(props.snapshot.state.transactions.map(row => [row.id, row])))
const labeledFields = new Set(['name', 'payee', 'note', 'location', 'categoryId', 'deductions', 'version', 'normalizedName', 'income', 'expense', 'transfer', 'adjustment'])
const fieldLabel = (field: string) => labeledFields.has(field) ? t(`ledger.import.${field}`) : field
const kindLabel = (kind: string) => t(`ledger.import.${kind}`)
const money = (n: number) => formatLedgerMoney(n, currency.value, locale.value === 'zh' ? 'zh-CN' : 'en')
function display(field: string, value: LedgerImportFieldValue, afterChange = false): string {
  if (value === null || value === '') return '—'
  if (field === 'categoryId' && typeof value === 'string') {
    const original = categories.value.get(value) ?? value
    return afterChange ? finalCategories.value.get(value) ?? original : original
  }
  if (Array.isArray(value)) return value.map(item => item.name + ' · ' + money(item.amountMinor)).join(locale.value === 'zh' ? '；' : '; ')
  return String(value)
}
function matchesText(...values: string[]) {
  const needle = search.value.trim().toLocaleLowerCase(locale.value)
  return !needle || values.some(value => value.toLocaleLowerCase(locale.value).includes(needle))
}
function matches(row: LedgerImportDifference) {
  return matchesText(row.identity, row.id, row.kind, kindLabel(row.kind), kindLabel(row.source), transactionContext(row),
    ...row.fields.flatMap(f => [fieldLabel(f.field), display(f.field, f.before), display(f.field, f.after, true)]))
}
const filtered = computed(() => props.plan.differences.filter(row =>
  (group.value === 'all' || group.value === row.kind || group.value === 'deductions' && row.fields.some(f => f.field === 'deductions'))
  && (source.value === 'all' || row.source === source.value || row.fields.some(f => f.source === source.value)) && matches(row)))
function noopLabel(row: LedgerImportPlan['noOps'][number]) {
  const name = row.kind === 'account' ? accounts.value.get(row.id)
    : row.kind === 'category' ? categories.value.get(row.id) : transactionLabel(row.id)
  return name || row.id
}
const noops = computed(() => props.plan.noOps.filter(row => matchesText(row.id, row.kind, kindLabel(row.kind), noopLabel(row), `v${row.expectedVersion}`)))
function warningLabel(warning: string) {
  return warning === 'ledger-exchange-no-changes' ? t('ledger.import.notices_no_changes') : warning
}
const warnings = computed(() => props.plan.warnings.filter(warning => matchesText(warning, warningLabel(warning))))
const count = computed(() => group.value === 'noop' ? noops.value.length : group.value === 'warnings' ? warnings.value.length : filtered.value.length)
const pageCount = computed(() => Math.max(1, Math.ceil(count.value / perPage)))
const range = computed(() => [(page.value - 1) * perPage, page.value * perPage] as const)
watch([search, group, source, locale, () => props.plan.planFingerprint], () => { page.value = 1 })
watch(pageCount, value => { page.value = Math.min(page.value, value) })
watch([page, search, group, source, locale], () => { if (rowsRegion.value) rowsRegion.value.scrollTop = 0 })
const primarySummary = computed(() => [
  [t('ledger.import.accounts'), props.plan.overview.accounts], [t('ledger.import.categories'), props.plan.overview.categories],
  [t('ledger.import.logical'), props.plan.overview.logicalTransactions],
  [t('ledger.import.fields'), props.plan.differences.reduce((total, row) => total + row.fields.length, 0)],
])
const technicalSummary = computed(() => [
  [t('ledger.import.atomic'), props.plan.overview.atomicTransactions], [t('ledger.import.noops'), props.plan.overview.noOps],
  [t('ledger.import.warnings'), props.plan.warnings.length], [t('ledger.import.blockers'), props.plan.overview.blockers],
])
const before = computed(() => props.plan.reconciliation.before)
const after = computed(() => props.plan.reconciliation.after)
const totals = computed(() => [
  [t('ledger.import.total_income'), money(before.value.totals.incomeMinor), money(after.value.totals.incomeMinor)],
  [t('ledger.import.net_expense'), money(before.value.totals.expenseMinor), money(after.value.totals.expenseMinor)],
  [t('ledger.import.repayment_principal'), money(before.value.totals.repaymentMinor), money(after.value.totals.repaymentMinor)],
  [t('ledger.import.gross_deductions'), money(before.value.deductions.grossMinor), money(after.value.deductions.grossMinor)],
  [t('ledger.import.deductions'), money(before.value.deductions.amountMinor), money(after.value.deductions.amountMinor)],
  [t('ledger.import.net_deductions'), money(before.value.deductions.netMinor), money(after.value.deductions.netMinor)],
  [t('ledger.import.deduction_count'), before.value.deductions.count, after.value.deductions.count],
  [t('ledger.import.logical'), before.value.transactions.logical, after.value.transactions.logical],
  [t('ledger.import.atomic'), before.value.transactions.atomic, after.value.transactions.atomic],
  [t('ledger.import.deleted_transactions'), before.value.transactions.deleted, after.value.transactions.deleted],
  [t('ledger.import.activity'), before.value.activity.reduce((sum, row) => sum + row.ledger, 0), after.value.activity.reduce((sum, row) => sum + row.ledger, 0)],
  [t('ledger.import.project_refs'), before.value.projectReferences, after.value.projectReferences],
  [t('ledger.import.recovery_batches'), before.value.recoveryBatches, after.value.recoveryBatches],
  [t('ledger.import.archived_accounts'), before.value.archivedAccounts, after.value.archivedAccounts],
  [t('ledger.import.archived_categories'), before.value.archivedCategories, after.value.archivedCategories],
])
function transactionLabel(id: string): string | undefined {
  const tx = transactions.value.get(id)
  return tx && 'payee' in tx ? tx.payee : undefined
}
function transactionContext(row: LedgerImportDifference): string {
  if (row.kind !== 'transaction') return ''
  const tx = transactions.value.get(row.id)
  if (!tx || row.occurredAt === undefined || row.amountMinor === undefined) return ''
  const category = 'categoryId' in tx ? categories.value.get(tx.categoryId ?? '') : undefined
  const type = tx.type === 'transfer' && tx.transferKind === 'repayment' ? t('ledger.import.repayment')
    : tx.type === 'transfer' && tx.transferKind === 'withdrawal' ? t('ledger.import.withdrawal') : fieldLabel(row.transactionType ?? '')
  return [formatLedgerTransactionDateTime(row.occurredAt, timezone.value), type,
    category, money(row.amountMinor)].filter(Boolean).join(' · ')
}
</script>

<template>
  <section class="import-plan" data-testid="ledger-import-plan">
    <div class="summary-grid">
      <div v-for="item in primarySummary" :key="item[0]"><small>{{ item[0] }}</small><strong>{{ item[1] }}</strong></div>
    </div>
    <NAlert v-if="plan.warnings.length" type="warning" :show-icon="false">
      <div v-for="warning in plan.warnings" :key="warning">{{ warningLabel(warning) }}</div>
    </NAlert>
    <div class="section-heading"><h3>{{ t('ledger.import.diff_title') }}</h3><span>{{ t('ledger.import.count', { count }) }}</span></div>
    <div class="filters">
      <NInput v-model:value="search" :placeholder="t('ledger.import.search_hint')" clearable :input-props="{ 'aria-label': t('ledger.import.search_label') }" />
      <NSelect v-model:value="group" :options="groupOptions" :to="'.settings-backdrop'" :aria-label="t('ledger.import.object_type')" />
      <NSelect v-model:value="source" :options="sourceOptions" :to="'.settings-backdrop'" :disabled="group === 'noop' || group === 'warnings'" :aria-label="t('ledger.import.change_type')" />
    </div>
    <div v-if="group === 'warnings'" ref="rowsRegion" class="rows ledger-scroll-area" tabindex="0" :aria-label="t('ledger.import.warning_list')">
      <p v-for="warning in warnings.slice(...range)" :key="warning" class="context">{{ warningLabel(warning) }}</p>
      <small>{{ t('ledger.import.warning_scope') }}</small>
    </div>
    <div v-else-if="group === 'noop'" ref="rowsRegion" class="rows ledger-scroll-area" tabindex="0" :aria-label="t('ledger.import.noop_list')">
      <div v-for="row in noops.slice(...range)" :key="row.kind + row.id" class="diff-row">
        {{ kindLabel(row.kind) }} · {{ noopLabel(row) }} · v{{ row.expectedVersion }}
      </div>
    </div>
    <div v-else ref="rowsRegion" class="rows ledger-scroll-area" tabindex="0" :aria-label="t('ledger.import.difference_list')">
      <div class="field-row field-head"><span>{{ t('ledger.import.field') }}</span><span>{{ t('ledger.import.before') }}</span><span>{{ t('ledger.import.after') }}</span></div>
      <article v-for="row in filtered.slice(...range)" :key="row.kind + row.id" class="diff-row" data-testid="ledger-import-difference">
        <div class="row-heading"><strong>{{ row.identity || t('ledger.import.none') }}</strong><span>{{ kindLabel(row.kind) }} · {{ kindLabel(row.source) }}</span></div>
        <small v-if="transactionContext(row)" class="context">{{ transactionContext(row) }}</small>
        <div v-for="field in row.fields" :key="field.field" class="field-row">
          <span>{{ fieldLabel(field.field) }}<small v-if="field.source === 'derived'"> · {{ kindLabel('derived') }}</small></span>
          <span class="old-value">{{ display(field.field, field.before) }}</span>
          <span class="new-value">{{ display(field.field, field.after, true) }}</span>
        </div>
      </article>
    </div>
    <p v-if="!count" class="context">{{ t('ledger.import.no_matches') }}</p>
    <div class="pagination"><NButton size="small" :disabled="page <= 1" @click="page--">{{ t('ledger.import.previous') }}</NButton><span>{{ page }} / {{ pageCount }}</span><NButton size="small" :disabled="page >= pageCount" @click="page++">{{ t('ledger.import.next') }}</NButton></div>
    <details><summary>{{ t('ledger.import.diagnostics') }}</summary>
      <div class="summary-grid"><div v-for="item in technicalSummary" :key="item[0]"><small>{{ item[0] }}</small><strong>{{ item[1] }}</strong></div></div>
    </details>
    <details v-if="plan.mappings.length"><summary>{{ t('ledger.import.mapping') }} · {{ plan.mappings.length }}</summary>
      <div v-for="mapping in plan.mappings" :key="mapping.fromCategoryId" class="metric-row">
        <span>{{ display('categoryId', mapping.fromCategoryId) }} → {{ display('categoryId', mapping.toCategoryId, true) }}</span>
        <span>{{ t('ledger.import.mapping_summary', { count: mapping.transactionIds.length, deleted: mapping.excludedDeleted, companions: mapping.excludedCompanions }) }}</span>
      </div>
    </details>
    <div class="section-heading"><h3>{{ t('ledger.import.reconciliation') }}</h3><span class="passed">{{ t('ledger.import.reconciliation_ok') }}</span></div>
    <p class="context">{{ t('ledger.import.reconciliation_info') }}</p>
    <div class="metric-row metric-title"><strong>{{ t('ledger.import.facts') }}</strong><span>{{ t('ledger.import.before') }}</span><span>{{ t('ledger.import.after') }}</span></div>
    <div v-for="item in totals.slice(0, 3)" :key="item[0]" class="metric-row"><span>{{ item[0] }}</span><span>{{ item[1] }}</span><span>{{ item[2] }}</span></div>
    <details><summary>{{ t('ledger.import.reconciliation_detail') }}</summary>
      <div v-for="item in totals.slice(3)" :key="item[0]" class="metric-row"><span>{{ item[0] }}</span><span>{{ item[1] }}</span><span>{{ item[2] }}</span></div>
      <details><summary>{{ t('ledger.import.balances_count', { count: before.accounts.length }) }}</summary>
        <div v-for="(row, index) in before.accounts" :key="row.id" class="metric-row">
          <span>{{ accounts.get(row.id) ?? row.id }}</span><span>{{ money(row.balanceMinor) }}</span><span>{{ money(after.accounts[index]!.balanceMinor) }}</span>
        </div>
      </details>
      <details><summary>{{ t('ledger.import.cycles_count', { count: before.budgetCycles.length }) }}</summary>
        <div v-for="(row, index) in before.budgetCycles" :key="row.start" class="metric-row"><span :title="ledgerBudgetDisplayBounds(row).endExclusive ? t('ledger.budget.range_end_exclusive') : undefined">{{ formatLedgerBudgetCycle(row) }}</span><span>{{ money(row.spentMinor) }}</span><span>{{ money(after.budgetCycles[index]!.spentMinor) }}</span></div>
      </details>
      <details><summary>{{ t('ledger.import.months_count', { count: before.months.length }) }}</summary>
        <div v-for="row in before.months" :key="row.month" class="metric-row"><span>{{ row.month }}</span><span>{{ money(row.incomeMinor) }} / {{ money(row.expenseMinor) }}</span><span>{{ t('ledger.import.repayment_value', { amount: money(row.repaymentMinor) }) }}</span></div>
      </details>
      <details><summary>{{ t('ledger.import.account_months_count', { count: before.accountMonths.length }) }}</summary>
        <div v-for="row in before.accountMonths" :key="row.accountId + row.month" class="metric-row"><span>{{ accounts.get(row.accountId) ?? row.accountId }} · {{ row.month }}</span><span>{{ t('ledger.import.gain', { amount: money(row.increaseMinor) }) }}</span><span>{{ t('ledger.import.loss', { amount: money(row.decreaseMinor) }) }}</span></div>
      </details>
      <details><summary>{{ t('ledger.import.activity_count', { count: before.activity.length }) }}</summary>
        <div v-for="row in before.activity" :key="row.date" class="metric-row"><span>{{ row.date }}</span><span>{{ row.ledger }}</span></div>
      </details>
    </details>
    <details v-if="plan.categoryDifferences.length"><summary>{{ t('ledger.import.category_changes_count', { count: plan.categoryDifferences.length }) }}</summary>
      <div v-for="row in plan.categoryDifferences" :key="row.id" class="metric-row"><span>{{ row.before.name }} → {{ row.after.name }}</span><span>{{ row.before.count }} · {{ money(row.before.amountMinor) }}</span><span>{{ row.after.count }} · {{ money(row.after.amountMinor) }}</span></div>
    </details>
  </section>
</template>

<style scoped>
.import-plan { display: grid; gap: 12px; min-width: 0; }
.summary-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.summary-grid > div { display: grid; gap: 3px; padding: 7px 0; border-bottom: 1px solid var(--border); }
.summary-grid strong { color: var(--text-h); font-size: 1.05rem; font-variant-numeric: tabular-nums; }
.summary-grid small, .context, .row-heading span, small { color: var(--text-muted); }
.section-heading, .row-heading, .pagination { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.section-heading h3 { font-size: .98rem; margin: 0; color: var(--text-h); }
.filters { display: grid; grid-template-columns: minmax(0, 2fr) repeat(2, minmax(0, 1fr)); gap: 8px; }
.rows { max-height: min(48dvh, 430px); overflow: auto; min-height: 0; overscroll-behavior-y: contain; }
.field-head { color: var(--text-muted); border-bottom: 1px solid var(--border); position: sticky; top: 0; background: var(--bg); z-index: 1; }
.diff-row { padding: 9px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.row-heading strong { color: var(--text-h); min-width: 0; }
.row-heading span { flex: none; font-size: .76rem; }
.context { display: block; font-size: .8rem; margin: 3px 0; line-height: 1.5; }
.field-row, .metric-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 1.4fr); gap: 10px; font-size: .83rem; padding: 7px 0; overflow-wrap: anywhere; }
.field-row > span:first-child, .old-value { color: var(--text-muted); }
.new-value { color: var(--text-h); white-space: pre-wrap; }
.old-value { white-space: pre-wrap; }
.metric-row { border-bottom: 1px solid var(--border); font-variant-numeric: tabular-nums; }
.metric-row > :not(:first-child) { text-align: right; }
.metric-title, .passed { color: var(--text-h); }
.passed { color: #258451; font-size: .8rem; }
details { border-bottom: 1px solid var(--border); padding: 9px 0; }
summary { cursor: pointer; color: var(--text-h); font-size: .86rem; }
@media(max-width: 600px) {
  .summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 10px; }
  .summary-grid > div { padding: 3px 0; }
  .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filters > :first-child { grid-column: 1/-1; }
  .field-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .field-row > :first-child { grid-column: 1/-1; }
  .metric-row { gap: 6px; font-size: .78rem; }
}
</style>
