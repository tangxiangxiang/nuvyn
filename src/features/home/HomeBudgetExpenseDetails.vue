<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { Tag } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import type { LedgerBudgetCycle, LedgerBudgetExpense, LedgerBudgetExpensesPage } from '../../../shared/ledgerBudget'
import { useI18n } from '../../composables/useI18n'
import { getCurrentLedgerBudgetExpenses } from '../ledger/api'
import { LedgerApiError } from '../ledger/ledgerErrors'
import { formatLedgerMoney } from '../ledger/money'
import { ledgerBudgetDisplayBounds } from '../ledger/time'
import LedgerAccountIcon from '../../components/ledger/LedgerAccountIcon.vue'

const props = defineProps<{ cycle: LedgerBudgetCycle; snapshot: string; categoryId?: string }>()
const emit = defineEmits<{ stale: []; ready: []; retry: [] }>()
const { t, locale } = useI18n()
const data = shallowRef<LedgerBudgetExpensesPage | null>(null)
const groups = computed(() => {
  const current = data.value
  if (!current) return []
  const totals = new Map(current.days.map(day => [day.date, day.amountMinor]))
  const grouped = new Map<string, LedgerBudgetExpense[]>()
  for (const row of current.rows) {
    const rows = grouped.get(row.date)
    if (rows) rows.push(row)
    else grouped.set(row.date, [row])
  }
  return [...grouped].map(([date, rows]) => ({ date, rows, amountMinor: totals.get(date)! }))
})
const displayCycle = computed(() => ledgerBudgetDisplayBounds(props.cycle))
const criteria = computed(() => ({ from: props.cycle.start, to: props.cycle.end }))
const loading = ref(true)
const failed = ref(false)
const loadingMore = ref(false)
const scroller = ref<HTMLElement>()
const sentinel = ref<HTMLElement>()
const groupList = ref<HTMLElement>()
const hasClippedRows = ref(false)

function updateScrollEdge(): void {
  const viewport = scroller.value
  const list = groupList.value
  hasClippedRows.value = !!(viewport && list
    && list.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom > 1)
}

watch([scroller, groupList], ([viewport, list], _previous, onCleanup) => {
  updateScrollEdge()
  if (!viewport || !list) return
  const resize = new ResizeObserver(updateScrollEdge)
  resize.observe(viewport)
  resize.observe(list)
  onCleanup(() => resize.disconnect())
}, { flush: 'post' })
let request: AbortController | undefined
let observer: IntersectionObserver | undefined

async function load(cursor?: string): Promise<void> {
  if (request) return
  const active = request = new AbortController()
  failed.value = false
  loadingMore.value = !!cursor
  loading.value = !cursor
  const current = () => request === active && !active.signal.aborted
  try {
    const result = await getCurrentLedgerBudgetExpenses({ cursor, categoryId: props.categoryId, snapshot: props.snapshot }, active.signal)
    if (!current()) return
    if (!result || result.snapshot !== props.snapshot) {
      failed.value = true
      emit('stale')
    } else {
      data.value = { ...result, rows: cursor ? [...data.value!.rows, ...result.rows] : result.rows }
      emit('ready')
    }
  } catch (error) {
    if (!current()) return
    failed.value = true
    if (error instanceof LedgerApiError && error.status === 409) emit('stale')
  } finally {
    if (current()) {
      request = undefined
      loading.value = loadingMore.value = false
    }
  }
}

function retry(cursor?: string): void {
  emit('retry')
  void load(cursor)
}

function loadMore(): void {
  if (data.value?.nextCursor) void load(data.value.nextCursor)
}

watch([scroller, sentinel, loadingMore, failed], ([root, target, busy, error]) => {
  observer?.disconnect()
  observer = undefined
  if (!root || !target || busy || error || typeof IntersectionObserver === 'undefined') return
  const active = new IntersectionObserver(entries => {
    if (observer === active && !document.hidden && entries.some(entry => entry.isIntersecting)) loadMore()
  }, { root, rootMargin: '0px 0px 40px 0px' })
  observer = active
  observer.observe(target)
}, { flush: 'post' })

onMounted(() => { void load() })
onBeforeUnmount(() => {
  request?.abort()
  request = undefined
  observer?.disconnect()
  observer = undefined
})

function dateLabel(date: string): string {
  const crossYear = props.cycle.start.slice(0, 4) !== props.cycle.end.slice(0, 4)
  return new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en', {
    month: 'short', day: 'numeric', ...(crossYear ? { year: 'numeric' } : {}), timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`))
}

function money(minor: number, currency: string): string {
  return formatLedgerMoney(minor, currency, locale.value === 'zh' ? 'zh-CN' : 'en')
}

function amount(minor: number, currency: string): string {
  const value = money(Math.abs(minor), currency)
  return minor > 0 ? `−${value}` : minor < 0 ? `+${value}` : value
}
</script>

<template>
  <div class="expense-details">
    <div class="expense-summary">
      <p class="expense-period" data-testid="budget-expense-detail-cycle" :title="displayCycle.endExclusive ? t('ledger.budget.range_end_exclusive') : undefined">
        <time :datetime="displayCycle.start">{{ displayCycle.start.replaceAll('-', '.') }}</time>
        — <time :datetime="displayCycle.end">{{ displayCycle.end.replaceAll('-', '.') }}</time>
      </p>
      <strong v-if="data" class="expense-total" data-testid="budget-expense-detail-total">{{ money(data.totalMinor, data.budget.currency) }}</strong>
    </div>
    <div v-if="data?.rows.length" ref="scroller" class="expenses-scroll ledger-scroll-area" :class="{ 'has-clipped-rows': hasClippedRows }"
      tabindex="0" role="group" :aria-label="t('home.expenses_details')" @scroll.passive="updateScrollEdge">
      <div ref="groupList" class="expense-groups">
        <section v-for="group in groups" :key="group.date" class="expense-day" :data-expense-date="group.date">
          <h3 class="expense-day-heading">
            <time :datetime="group.date">{{ dateLabel(group.date) }}</time>
            <span class="expense-day-total">{{ money(group.amountMinor, data.budget.currency) }}</span>
          </h3>
          <ul>
            <li v-for="row in group.rows" :key="row.id" :data-expense-id="row.id">
              <RouterLink class="expense-row" :to="{ name: 'ledger-transactions', query: { ...criteria, type: 'budget-expense', transactionId: row.id } }">
                <span class="expense-icon" aria-hidden="true">
                  <LedgerAccountIcon v-if="row.icon" :icon="row.icon" :size="20" />
                  <NIcon v-else :component="Tag" :size="20" />
                </span>
                <span class="expense-description">
                  <span>{{ row.title }}</span>
                  <small>{{ row.category }}</small>
                </span>
                <span class="expense-amount" :class="{ 'is-credit': row.expenseMinor < 0 }">{{ amount(row.expenseMinor, data.budget.currency) }}</span>
              </RouterLink>
            </li>
          </ul>
        </section>
      </div>
      <div v-if="data.nextCursor" :key="data.nextCursor" ref="sentinel" class="expenses-more">
        <p v-if="failed" class="state" role="alert">{{ t('home.expenses_failed') }}</p>
        <NButton text size="small" :loading="loadingMore" @click="failed ? retry(data.nextCursor ?? undefined) : loadMore()">{{ t(failed ? 'home.retry' : 'home.expenses_more') }}</NButton>
      </div>
    </div>
    <p v-else-if="loading" class="state" role="status">{{ t('home.expenses_loading') }}</p>
    <div v-else-if="failed" class="expenses-error">
      <p class="state" role="alert">{{ t('home.expenses_failed') }}</p>
      <NButton text size="small" @click="retry()">{{ t('home.retry') }}</NButton>
    </div>
    <p v-else class="state">{{ t('home.expenses_empty') }}</p>
  </div>
</template>

<style scoped>
.expense-details { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; min-width: 0; }
.expense-summary { display: flex; flex: 0 0 auto; align-items: baseline; justify-content: space-between; gap: 12px; margin: 0 0 14px; font-variant-numeric: tabular-nums; }
.expense-period { margin: 0; color: var(--text-muted); font-size: .81rem; }
.expense-total { text-align: end; color: var(--text-h); font-size: 1rem; font-weight: 650; overflow-wrap: anywhere; }
.expenses-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; overflow-anchor: none; padding: 1px 2px 8px; scroll-padding-block-end: 8px; }
.expenses-scroll.has-clipped-rows { mask-image: linear-gradient(to bottom, black calc(100% - 14px), transparent); }
.expense-day + .expense-day { margin-top: 14px; }
.expense-day-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 0 4px; margin: 0 0 4px; font-size: .8rem; font-weight: 600; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.expense-day-total { text-align: end; overflow-wrap: anywhere; opacity: 0; transition: opacity 140ms ease; }
.expense-day:hover .expense-day-total, .expense-day:focus-within .expense-day-total { opacity: 1; }
@media (prefers-reduced-motion: reduce) { .expense-day-total { transition: none; } }
.expenses-scroll ul { margin: 0; padding: 0; list-style: none; }
.expense-row { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; gap: 10px; align-items: center; box-sizing: border-box; min-height: 52px; padding: 7px 4px; border-radius: 5px; color: var(--text); text-decoration: none; font-size: .9rem; line-height: 1.35; }
.expense-row:hover { background: color-mix(in srgb, var(--accent) 5%, transparent); color: var(--text-h); }
.expense-row:focus-visible { outline-offset: -2px; }
.expense-icon { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; background: var(--bg-soft); color: var(--text-muted); }
.expense-description { display: grid; gap: 3px; min-width: 0; }
.expense-description > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.expense-description > span { font-weight: 550; }
.expense-description small { font-size: .75rem; color: var(--text-muted); }
.expense-amount { max-width: 18ch; overflow-wrap: anywhere; text-align: end; color: var(--ledger-expense); font-variant-numeric: tabular-nums; }
.expense-amount.is-credit { color: var(--ledger-income); }
.expenses-error, .expenses-more { align-self: start; display: flex; align-items: center; gap: 6px; }
.expenses-more { justify-content: center; padding: 3px; }
.state { align-self: start; margin: 0; padding: 6px 4px; color: var(--text-muted); font-size: .81rem; }
</style>
