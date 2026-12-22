<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { Tag } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import type { LedgerBudgetCycle, LedgerBudgetExpensesPage } from '../../../shared/ledgerBudget'
import { useI18n } from '../../composables/useI18n'
import { getCurrentLedgerBudgetExpenses } from '../ledger/api'
import { LedgerApiError } from '../ledger/ledgerErrors'
import { formatLedgerMoney } from '../ledger/money'
import LedgerAccountIcon from '../../components/ledger/LedgerAccountIcon.vue'

const props = defineProps<{ cycle: LedgerBudgetCycle; snapshot: string; categoryId?: string }>()
const emit = defineEmits<{ stale: []; ready: []; retry: [] }>()
const { t, locale } = useI18n()
const data = shallowRef<LedgerBudgetExpensesPage | null>(null)
const criteria = computed(() => ({ from: props.cycle.start, to: props.cycle.end, type: 'budget-expense' }))
const loading = ref(true)
const failed = ref(false)
const loadingMore = ref(false)
const scroller = ref<HTMLElement>()
const sentinel = ref<HTMLElement>()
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

function amount(minor: number, currency: string): string {
  const value = formatLedgerMoney(Math.abs(minor), currency, locale.value === 'zh' ? 'zh-CN' : 'en')
  return minor > 0 ? `−${value}` : minor < 0 ? `+${value}` : value
}
</script>

<template>
  <p class="expense-period" data-testid="budget-expense-detail-cycle">
    <time :datetime="cycle.start">{{ cycle.start.replaceAll('-', '.') }}</time>
    — <time :datetime="cycle.end">{{ cycle.end.replaceAll('-', '.') }}</time>
  </p>
  <div v-if="data?.rows.length" ref="scroller" class="expenses-scroll ledger-scroll-area" tabindex="0" role="group" :aria-label="t('home.expenses_details')">
    <ul>
      <li v-for="row in data.rows" :key="row.id" :data-expense-id="row.id">
        <RouterLink class="expense-row" :to="{ name: 'ledger-transactions', query: { ...criteria, transactionId: row.id } }">
          <span class="expense-icon" aria-hidden="true">
            <LedgerAccountIcon v-if="row.icon" :icon="row.icon" :size="16" />
            <NIcon v-else :component="Tag" :size="16" />
          </span>
          <span class="expense-description">
            <span>{{ row.title }}</span>
            <small><time :datetime="row.date">{{ Number(row.date.slice(5, 7)) }}/{{ Number(row.date.slice(8)) }}</time> · {{ row.category }}</small>
          </span>
          <span class="expense-amount" :class="{ 'is-credit': row.expenseMinor < 0 }">{{ amount(row.expenseMinor, data.budget.currency) }}</span>
        </RouterLink>
      </li>
    </ul>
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
</template>

<style scoped>
.expense-period { margin: 0 0 9px; color: var(--text-muted); font-size: .81rem; font-variant-numeric: tabular-nums; }
.expenses-scroll { max-height: min(54dvh, 480px); overflow: auto; overflow-anchor: none; padding: 1px; }
.expenses-scroll ul { margin: 0; padding: 0; list-style: none; }
.expense-row { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 8px; align-items: center; box-sizing: border-box; min-height: 40px; padding: 4px; border-radius: 5px; color: var(--text); text-decoration: none; font-size: .85rem; line-height: 1.25; }
.expense-row:hover { background: color-mix(in srgb, var(--accent) 5%, transparent); color: var(--text-h); }
.expense-row:focus-visible { outline-offset: -2px; }
.expense-icon { display: grid; place-items: center; color: var(--text-muted); }
.expense-description { display: grid; gap: 2px; min-width: 0; }
.expense-description > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.expense-description small { font-size: .73rem; color: var(--text-muted); }
.expense-amount { max-width: 18ch; overflow-wrap: anywhere; text-align: end; color: var(--ledger-expense); font-variant-numeric: tabular-nums; }
.expense-amount.is-credit { color: var(--ledger-income); }
.expenses-error, .expenses-more { align-self: start; display: flex; align-items: center; gap: 6px; }
.expenses-more { justify-content: center; padding: 3px; }
.state { align-self: start; margin: 0; padding: 6px 4px; color: var(--text-muted); font-size: .81rem; }
</style>
