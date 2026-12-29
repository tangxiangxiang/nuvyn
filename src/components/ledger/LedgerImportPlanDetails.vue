<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NInput, NSelect, NAlert } from 'naive-ui'
import type { LedgerImportPlan, LedgerImportDifference, LedgerImportFieldValue } from '../../../shared/ledgerImport'
import type { LedgerExchangeSnapshot } from '../../../shared/ledgerExchange'
import { formatLedgerMoney } from '../../features/ledger/money'
import { formatLedgerTransactionDateTime } from '../../features/ledger/time'

const props = defineProps<{ plan: LedgerImportPlan; snapshot: LedgerExchangeSnapshot }>()
const search = ref('')
const group = ref('all')
const source = ref('all')
const page = ref(1)
const rowsRegion = ref<HTMLElement>()
const perPage = 25
const groupOptions = [
  { label: '全部对象', value: 'all' }, { label: 'Accounts', value: 'account' },
  { label: 'Categories', value: 'category' }, { label: 'Transactions', value: 'transaction' },
  { label: 'Income Deductions', value: 'deductions' }, { label: 'No-op', value: 'noop' }, { label: '警告', value: 'warnings' },
]
const sourceOptions = [
  { label: '全部变化', value: 'all' }, { label: '直接修改', value: 'direct' },
  { label: '分类映射', value: 'mapping' }, { label: '派生变化', value: 'derived' },
]
const currency = computed(() => props.snapshot.state.settings.baseCurrency)
const timezone = computed(() => props.snapshot.state.settings.timezone)
const categories = computed(() => new Map(props.snapshot.state.categories.map(row => [row.id, row.name])))
const finalCategories = computed(() => new Map(props.plan.categoryDifferences.map(row => [row.id, row.after.name])))
const accounts = computed(() => new Map(props.snapshot.state.accounts.map(row => [row.id, row.name])))
const transactions = computed(() => new Map(props.snapshot.state.transactions.map(row => [row.id, row])))
const labels: Record<string, string> = { name: '名称', payee: '交易对象', note: '备注', location: '地点', categoryId: '交易分类',
  deductions: '收入扣减', version: '版本', normalizedName: '规范名称', income: '收入', expense: '支出', transfer: '转账', adjustment: '余额调整' }
const kindLabels: Record<string, string> = { account: '账户', category: '分类', transaction: '交易', direct: '直接', mapping: '映射', derived: '派生' }
const money = (n: number) => formatLedgerMoney(n, currency.value)
function display(field: string, value: LedgerImportFieldValue, afterChange = false): string {
  if (value === null || value === '') return '—'
  if (field === 'categoryId' && typeof value === 'string') {
    const original = categories.value.get(value) ?? value
    return afterChange ? finalCategories.value.get(value) ?? original : original
  }
  if (Array.isArray(value)) return value.map(item => item.name + ' · ' + money(item.amountMinor)).join('；')
  return String(value)
}
function matches(row: LedgerImportDifference) {
  const needle = search.value.trim().toLocaleLowerCase()
  if (!needle) return true
  return [row.identity, row.id, row.kind, ...row.fields.flatMap(f => [labels[f.field] ?? f.field, display(f.field, f.before), display(f.field, f.after, true)])]
    .some(s => s.toLocaleLowerCase().includes(needle))
}
const filtered = computed(() => props.plan.differences.filter(row =>
  (group.value === 'all' || group.value === row.kind || group.value === 'deductions' && row.fields.some(f => f.field === 'deductions'))
  && (source.value === 'all' || row.source === source.value || row.fields.some(f => f.source === source.value)) && matches(row)))
const noops = computed(() => props.plan.noOps.filter(row => (row.id + ' ' + row.kind).toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())))
const count = computed(() => group.value === 'noop' ? noops.value.length : group.value === 'warnings' ? props.plan.warnings.length : filtered.value.length)
const pageCount = computed(() => Math.max(1, Math.ceil(count.value / perPage)))
const range = computed(() => [(page.value - 1) * perPage, page.value * perPage] as const)
watch([search, group, source, () => props.plan.planFingerprint], () => { page.value = 1 })
watch(pageCount, value => { page.value = Math.min(page.value, value) })
watch([page, search, group, source], () => { if (rowsRegion.value) rowsRegion.value.scrollTop = 0 })
const summary = computed(() => [
  ['账户', props.plan.overview.accounts], ['分类', props.plan.overview.categories],
  ['逻辑交易', props.plan.overview.logicalTransactions], ['原子交易', props.plan.overview.atomicTransactions],
  ['字段变化', props.plan.differences.reduce((total, row) => total + row.fields.length, 0)], ['No-op', props.plan.overview.noOps],
  ['警告', props.plan.warnings.length], ['阻断', props.plan.overview.blockers],
])
const before = computed(() => props.plan.reconciliation.before)
const after = computed(() => props.plan.reconciliation.after)
const totals = computed(() => [
  ['总收入', money(before.value.totals.incomeMinor), money(after.value.totals.incomeMinor)],
  ['净支出（含应计入的利息、费用、优惠）', money(before.value.totals.expenseMinor), money(after.value.totals.expenseMinor)],
  ['还款本金', money(before.value.totals.repaymentMinor), money(after.value.totals.repaymentMinor)],
  ['含扣减收入的应发额', money(before.value.deductions.grossMinor), money(after.value.deductions.grossMinor)],
  ['收入扣减', money(before.value.deductions.amountMinor), money(after.value.deductions.amountMinor)],
  ['含扣减收入的到账额', money(before.value.deductions.netMinor), money(after.value.deductions.netMinor)],
  ['扣减项目', before.value.deductions.count, after.value.deductions.count],
  ['逻辑交易', before.value.transactions.logical, after.value.transactions.logical],
  ['原子交易', before.value.transactions.atomic, after.value.transactions.atomic],
  ['已删除交易', before.value.transactions.deleted, after.value.transactions.deleted],
  ['Activity', before.value.activity.reduce((sum, row) => sum + row.ledger, 0), after.value.activity.reduce((sum, row) => sum + row.ledger, 0)],
  ['Projects 引用', before.value.projectReferences, after.value.projectReferences],
  ['回收批次', before.value.recoveryBatches, after.value.recoveryBatches],
  ['归档账户', before.value.archivedAccounts, after.value.archivedAccounts],
  ['归档分类', before.value.archivedCategories, after.value.archivedCategories],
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
  const type = tx.type === 'transfer' && tx.transferKind === 'repayment' ? '还款'
    : tx.type === 'transfer' && tx.transferKind === 'withdrawal' ? '提现' : labels[row.transactionType ?? '']
  return [formatLedgerTransactionDateTime(row.occurredAt, timezone.value), type,
    category, money(row.amountMinor)].filter(Boolean).join(' · ')
}
</script>

<template>
  <section class="import-plan" data-testid="ledger-import-plan">
    <div class="summary-grid">
      <div v-for="item in summary" :key="item[0]"><small>{{ item[0] }}</small><strong>{{ item[1] }}</strong></div>
    </div>
    <NAlert v-if="plan.warnings.length" type="warning" :show-icon="false">
      <div v-for="warning in plan.warnings" :key="warning">{{ warning === 'ledger-exchange-no-changes' ? '没有需要应用的修改。' : warning }}</div>
    </NAlert>
    <div class="section-heading"><h3>差异详情</h3><span>{{ count }} 项</span></div>
    <div class="filters">
      <NInput v-model:value="search" placeholder="搜索名称、字段或值" clearable :input-props="{ 'aria-label': '搜索差异' }" />
      <NSelect v-model:value="group" :options="groupOptions" :to="'.settings-backdrop'" aria-label="对象类型" />
      <NSelect v-model:value="source" :options="sourceOptions" :to="'.settings-backdrop'" :disabled="group === 'noop' || group === 'warnings'" aria-label="变化类型" />
    </div>
    <div v-if="group === 'warnings'" ref="rowsRegion" class="rows ledger-scroll-area" tabindex="0" aria-label="警告列表">
      <p v-for="warning in plan.warnings.slice(...range)" :key="warning" class="context">{{ warning === 'ledger-exchange-no-changes' ? '没有需要应用的修改。' : warning }}</p>
      <small>警告属于整个计划；协议没有逐记录警告。</small>
    </div>
    <div v-else-if="group === 'noop'" ref="rowsRegion" class="rows ledger-scroll-area" tabindex="0" aria-label="未变更记录">
      <div v-for="row in noops.slice(...range)" :key="row.kind + row.id" class="diff-row">
        {{ kindLabels[row.kind] }} · {{ accounts.get(row.id) || categories.get(row.id) || transactionLabel(row.id) || row.id }} · v{{ row.expectedVersion }}
      </div>
    </div>
    <div v-else ref="rowsRegion" class="rows ledger-scroll-area" tabindex="0" aria-label="完整差异列表">
      <div class="field-row field-head"><span>字段</span><span>原始值</span><span>修改后</span></div>
      <article v-for="row in filtered.slice(...range)" :key="row.kind + row.id" class="diff-row" data-testid="ledger-import-difference">
        <div class="row-heading"><strong>{{ row.identity || '未填写' }}</strong><span>{{ kindLabels[row.kind] }} · {{ kindLabels[row.source] }}</span></div>
        <small v-if="transactionContext(row)" class="context">{{ transactionContext(row) }}</small>
        <div v-for="field in row.fields" :key="field.field" class="field-row">
          <span>{{ labels[field.field] ?? field.field }}<small v-if="field.source === 'derived'"> · 派生</small></span>
          <span class="old-value">{{ display(field.field, field.before) }}</span>
          <span class="new-value">{{ display(field.field, field.after, true) }}</span>
        </div>
      </article>
    </div>
    <p v-if="!count" class="context">没有符合条件的记录。</p>
    <div class="pagination"><NButton size="small" :disabled="page <= 1" @click="page--">上一页</NButton><span>{{ page }} / {{ pageCount }}</span><NButton size="small" :disabled="page >= pageCount" @click="page++">下一页</NButton></div>
    <details v-if="plan.mappings.length"><summary>分类映射 · {{ plan.mappings.length }}</summary>
      <div v-for="mapping in plan.mappings" :key="mapping.fromCategoryId" class="metric-row">
        <span>{{ display('categoryId', mapping.fromCategoryId) }} → {{ display('categoryId', mapping.toCategoryId, true) }}</span>
        <span>{{ mapping.transactionIds.length }} 笔 · 排除已删除 {{ mapping.excludedDeleted }} · 组合成员 {{ mapping.excludedCompanions }}</span>
      </div>
    </details>
    <div class="section-heading"><h3>财务对账</h3><span class="passed">服务端校验一致</span></div>
    <p class="context">逐笔金额、日期、账户方向、组合成员、利息及手续费、扣减金额、归档与关联身份均由服务端校验；下列数据来自同一计划。</p>
    <div class="metric-row metric-title"><strong>财务事实</strong><span>原始值</span><span>预计值</span></div>
    <div v-for="item in totals" :key="item[0]" class="metric-row"><span>{{ item[0] }}</span><span>{{ item[1] }}</span><span>{{ item[2] }}</span></div>
    <details><summary>账户余额 · {{ before.accounts.length }}</summary>
      <div v-for="(row, index) in before.accounts" :key="row.id" class="metric-row">
        <span>{{ accounts.get(row.id) ?? row.id }}</span><span>{{ money(row.balanceMinor) }}</span><span>{{ money(after.accounts[index]!.balanceMinor) }}</span>
      </div>
    </details>
    <details><summary>预算周期 · {{ before.budgetCycles.length }}（未改变）</summary>
      <div v-for="(row, index) in before.budgetCycles" :key="row.start" class="metric-row"><span>{{ row.start }} — {{ row.end }}</span><span>{{ money(row.spentMinor) }}</span><span>{{ money(after.budgetCycles[index]!.spentMinor) }}</span></div>
    </details>
    <details><summary>按月收支及还款 · {{ before.months.length }}（未改变）</summary>
      <div v-for="row in before.months" :key="row.month" class="metric-row"><span>{{ row.month }}</span><span>{{ money(row.incomeMinor) }} / {{ money(row.expenseMinor) }}</span><span>还款 {{ money(row.repaymentMinor) }}</span></div>
    </details>
    <details><summary>逐账户每月资金变化 · {{ before.accountMonths.length }}（未改变）</summary>
      <div v-for="row in before.accountMonths" :key="row.accountId + row.month" class="metric-row"><span>{{ accounts.get(row.accountId) ?? row.accountId }} · {{ row.month }}</span><span>增加 {{ money(row.increaseMinor) }}</span><span>减少 {{ money(row.decreaseMinor) }}</span></div>
    </details>
    <details><summary>Activity 每日计数 · {{ before.activity.length }}（未改变）</summary>
      <div v-for="row in before.activity" :key="row.date" class="metric-row"><span>{{ row.date }}</span><span>{{ row.ledger }}</span></div>
    </details>
    <details v-if="plan.categoryDifferences.length"><summary>允许变化的分类统计 · {{ plan.categoryDifferences.length }}</summary>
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
  .summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filters > :first-child { grid-column: 1/-1; }
  .field-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .field-row > :first-child { grid-column: 1/-1; }
  .metric-row { gap: 6px; font-size: .78rem; }
}
</style>
