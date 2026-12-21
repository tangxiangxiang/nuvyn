<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ArrowUpRight, Tag } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import type { LedgerBudgetExpensesPage } from '../../../shared/ledgerBudget'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { getCurrentLedgerBudgetExpenses } from '../ledger/api'
import { LedgerApiError } from '../ledger/ledgerErrors'
import { formatLedgerMoney } from '../ledger/money'
import LedgerAccountIcon from '../../components/ledger/LedgerAccountIcon.vue'
import HomeBudgetRing from './HomeBudgetRing.vue'

const auth = useAuth()
const { t, locale } = useI18n()
const data = shallowRef<LedgerBudgetExpensesPage | null>(null)
const budget = computed(() => data.value?.budget)
const criteria = computed(() => ({ from: budget.value?.cycle.start, to: budget.value?.cycle.end, type: 'expense' }))
const loading = ref(true)
const failed = ref(false)
const moreFailed = ref(false)
const loadingMore = ref(false)
const scroller = ref<HTMLElement>()
const sentinel = ref<HTMLElement>()
let job: AbortController | undefined
let timer: number | undefined
let observer: IntersectionObserver | undefined
let mounted = false

function current(active: AbortController): boolean {
  return job === active && !active.signal.aborted && auth.state.value === 'authenticated'
}

async function refresh(): Promise<void> {
  if (!mounted || auth.state.value !== 'authenticated' || job) return
  const active = job = new AbortController()
  if (!data.value) loading.value = true
  failed.value = false
  try {
    const result = await getCurrentLedgerBudgetExpenses(undefined, active.signal)
    if (!current(active)) return
    const previous = data.value
    if (result && previous?.snapshot === result.snapshot) {
      data.value = { ...previous, budget: result.budget }
    } else {
      data.value = result
      moreFailed.value = false
      await nextTick()
      if (current(active) && scroller.value) scroller.value.scrollTop = 0
    }
  } catch {
    if (current(active)) {
      failed.value = true
      data.value = null
    }
  } finally {
    if (current(active)) { job = undefined; loading.value = false }
  }
}

async function loadMore(): Promise<void> {
  const previous = data.value
  if (!mounted || auth.state.value !== 'authenticated' || job || !previous?.nextCursor) return
  const active = job = new AbortController()
  loadingMore.value = true
  moreFailed.value = false
  let changed = false
  try {
    const result = await getCurrentLedgerBudgetExpenses(previous.nextCursor, active.signal)
    if (!current(active)) return
    if (result?.snapshot !== previous.snapshot) changed = true
    else if (result) data.value = { ...result, rows: [...previous.rows, ...result.rows] }
  } catch (error) {
    if (current(active)) {
      changed = error instanceof LedgerApiError && error.status === 409
      moreFailed.value = !changed
    }
  } finally {
    if (current(active)) {
      job = undefined
      loadingMore.value = false
      if (changed) void refresh()
    }
  }
}

function refreshVisible(): void {
  if (!document.hidden) void refresh()
}

watch([scroller, sentinel], ([root, target]) => {
  observer?.disconnect()
  if (!root || !target || typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting) && !moreFailed.value) void loadMore()
  }, { root, rootMargin: '0px 0px 40px 0px' })
  observer.observe(target)
}, { flush: 'post' })

watch(() => auth.state.value, state => {
  if (state === 'authenticated') void refresh()
  else {
    job?.abort()
    job = undefined
    data.value = null
    loading.value = true
    loadingMore.value = failed.value = moreFailed.value = false
  }
}, { flush: 'sync' })

onMounted(() => {
  mounted = true
  void refresh()
  window.addEventListener('focus', refreshVisible)
  document.addEventListener('visibilitychange', refreshVisible)
  timer = window.setInterval(refreshVisible, 60_000)
})
onBeforeUnmount(() => {
  mounted = false
  job?.abort()
  observer?.disconnect()
  window.clearInterval(timer)
  window.removeEventListener('focus', refreshVisible)
  document.removeEventListener('visibilitychange', refreshVisible)
})

function amount(minor: number, currency: string): string {
  const value = formatLedgerMoney(Math.abs(minor), currency, locale.value === 'zh' ? 'zh-CN' : 'en')
  return minor > 0 ? `−${value}` : minor < 0 ? `+${value}` : value
}
</script>

<template>
  <div class="home-overview">
    <section class="home-panel budget-panel" aria-labelledby="home-budget-title">
      <header class="home-panel-heading">
        <h2 id="home-budget-title">{{ t('ledger.budget.title') }}<small v-if="locale === 'zh'" aria-hidden="true">BUDGET</small></h2>
        <div class="budget-actions">
          <span v-if="budget">{{ budget.cycle.start.replaceAll('-', '.') }} — {{ budget.cycle.end.replaceAll('-', '.') }}</span>
          <RouterLink :to="{ name: 'ledger-budget' }" custom v-slot="{ href, navigate }">
            <NButton tag="a" text size="small" :href="href" :aria-label="t('ledger.budget.manage')" @click="navigate">
              <NIcon :component="ArrowUpRight" :size="17" aria-hidden="true" />
            </NButton>
          </RouterLink>
        </div>
      </header>
      <div class="budget-body">
        <HomeBudgetRing v-if="budget && budget.budgetMinor !== null" :budget="budget" />
        <p v-else-if="loading" class="state" role="status">{{ t('home.expenses_loading') }}</p>
        <p v-else class="state">{{ t(failed ? 'ledger.budget.failed' : budget ? 'home.budget_unset' : 'ledger.budget.uninitialized') }}</p>
      </div>
    </section>
    <section class="home-panel expenses-panel" aria-labelledby="home-expenses-title">
      <header class="home-panel-heading">
        <h2 id="home-expenses-title">{{ t('home.expenses') }}<small v-if="locale === 'zh'" aria-hidden="true">EXPENSES</small></h2>
        <RouterLink v-if="budget" :to="{ name: 'ledger-transactions', query: criteria }" custom v-slot="{ href, navigate }">
          <NButton tag="a" text size="small" :href="href" :aria-label="t('home.expenses_open')" @click="navigate">
            <NIcon :component="ArrowUpRight" :size="17" aria-hidden="true" />
          </NButton>
        </RouterLink>
      </header>
      <div v-if="data?.rows.length" ref="scroller" class="expenses-scroll" tabindex="0" role="group" :aria-label="t('home.expenses')">
        <ul>
          <li v-for="row in data.rows" :key="row.id">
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
          <p v-if="moreFailed" class="state" role="alert">{{ t('home.expenses_failed') }}</p>
          <NButton text size="small" :loading="loadingMore" @click="loadMore">{{ t(moreFailed ? 'home.retry' : 'home.expenses_more') }}</NButton>
        </div>
      </div>
      <p v-else-if="loading" class="state" role="status">{{ t('home.expenses_loading') }}</p>
      <div v-else-if="failed" class="expenses-error">
        <p class="state" role="alert">{{ t('home.expenses_failed') }}</p>
        <NButton text size="small" @click="refresh">{{ t('home.retry') }}</NButton>
      </div>
      <p v-else class="state">{{ t(data ? 'home.expenses_empty' : 'ledger.budget.uninitialized') }}</p>
    </section>
  </div>
</template>

<style scoped>
.budget-panel, .expenses-panel { display: grid; grid-template-rows: auto minmax(0, 1fr); }
.budget-body { min-height: 122px; display: grid; align-content: center; }
.budget-actions { display: flex; align-items: center; gap: 12px; color: var(--text-muted); font-size: .79rem; font-variant-numeric: tabular-nums; text-align: end; }
.expenses-scroll { min-height: 0; contain: size; overflow: auto; scrollbar-width: none; padding: 1px; }
.expenses-scroll::-webkit-scrollbar { display: none; }
.expenses-scroll ul { margin: 0; padding: 0; list-style: none; }
.expense-row { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 8px; align-items: center; box-sizing: border-box; min-height: 40px; padding: 4px; border-radius: 5px; color: var(--text); text-decoration: none; font-size: .85rem; line-height: 1.25; }
.expense-row:hover { background: var(--home-hover); color: var(--text-h); }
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
