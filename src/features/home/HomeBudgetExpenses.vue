<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NModal, NTooltip } from 'naive-ui'
import { ListDetails, Settings } from '@vicons/tabler'
import { ledgerPositiveCategoryTotalMinor, ledgerRoundedCategorySharePercent } from '../../../shared/ledgerAnalytics'
import type { LedgerBudgetExpenseCategory, LedgerBudgetExpenseOverview } from '../../../shared/ledgerBudget'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { getCurrentLedgerBudgetExpenseOverview } from '../ledger/api'
import { formatLedgerMoney } from '../ledger/money'
import HomeBudgetExpenseDetails from './HomeBudgetExpenseDetails.vue'
import HomeBudgetRing from './HomeBudgetRing.vue'
import LedgerBudgetManagement from '../../components/ledger/LedgerBudgetManagement.vue'

const auth = useAuth()
const { t, locale } = useI18n()
const data = shallowRef<LedgerBudgetExpenseOverview | null>(null)
const budget = computed(() => data.value?.budget)
const categories = computed(() => {
  const rows = data.value?.categories ?? []
  const total = ledgerPositiveCategoryTotalMinor(rows)
  return rows.map(row => ({ ...row, percent: ledgerRoundedCategorySharePercent(row.amountMinor, total) }))
})
const loading = ref(true)
const failed = ref(false)
const scroller = ref<HTMLElement>()
const hasClippedCategories = ref(false)
const budgetSettingsOpen = ref(false)
const budgetSettings = ref<InstanceType<typeof LedgerBudgetManagement> | null>(null)
function closeBudgetSettings(): void {
  if (!budgetSettings.value?.saving) budgetSettingsOpen.value = false
}
const details = shallowRef<{ category?: LedgerBudgetExpenseCategory } | null>(null)
const heading = computed(() => {
  const selected = details.value?.category
  if (!selected) return t('home.expenses_details')
  const category = data.value?.categories.find(row => row.categoryId === selected.categoryId) ?? selected
  return t('home.expenses_category_details', { name: category.name })
})
let job: AbortController | undefined
let refreshQueued = false
let detailRecoveryUsed = false
let timer: number | undefined
let mounted = false

function openDetails(category?: LedgerBudgetExpenseCategory): void {
  if (!data.value) return
  detailRecoveryUsed = false
  details.value = { category }
}

function recoverDetails(): void {
  if (!details.value || detailRecoveryUsed) return
  // Continuous writes must not drive an unbounded overview/detail request
  // loop. Another retry is allowed after a good page or an explicit retry.
  detailRecoveryUsed = true
  void refresh(true)
}

async function refresh(force = false): Promise<void> {
  if (!mounted || auth.state.value !== 'authenticated') return
  if (job) {
    refreshQueued ||= force
    return
  }
  const active = job = new AbortController()
  if (!data.value) { loading.value = true; failed.value = false }
  const current = () => job === active && !active.signal.aborted
  try {
    const result = await getCurrentLedgerBudgetExpenseOverview(active.signal)
    if (!current()) return
    failed.value = false
    const previous = data.value
    if (result && previous?.snapshot === result.snapshot) {
      data.value = { ...previous, budget: result.budget }
      return
    }
    const sameCycle = previous && result && previous.budget.cycle.start === result.budget.cycle.start
      && previous.budget.cycle.end === result.budget.cycle.end
    const root = scroller.value
    const top = root?.getBoundingClientRect().top ?? 0
    const scrollTop = sameCycle ? root?.scrollTop ?? 0 : 0
    const anchor = scrollTop > 0 ? [...root!.querySelectorAll<HTMLElement>('[data-category-id]')]
      .find(row => row.getBoundingClientRect().bottom > top) : undefined
    const offset = anchor ? anchor.getBoundingClientRect().top - top : 0
    if (!sameCycle) details.value = null
    data.value = result
    await nextTick()
    if (!current() || !scroller.value) return
    const viewport = scroller.value
    const row = anchor && [...viewport.querySelectorAll<HTMLElement>('[data-category-id]')]
      .find(item => item.dataset.categoryId === anchor.dataset.categoryId)
    viewport.scrollTop = row
      ? viewport.scrollTop + row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset
      : scrollTop
    updateCompositionEdge()
  } catch {
    if (current()) failed.value = true
  } finally {
    if (current()) {
      job = undefined
      loading.value = false
      if (refreshQueued) {
        refreshQueued = false
        void refresh()
      }
    }
  }
}

function updateCompositionEdge(): void {
  const viewport = scroller.value
  const list = viewport?.firstElementChild
  // Measure the list, not scrollHeight: the trailing gutter alone should not
  // show a fade over a last row that is already fully visible.
  hasClippedCategories.value = !!(viewport && list
    && list.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom > 1)
}

watch(scroller, (viewport, _previous, onCleanup) => {
  updateCompositionEdge()
  if (!viewport?.firstElementChild) return
  const observer = new ResizeObserver(updateCompositionEdge)
  observer.observe(viewport)
  observer.observe(viewport.firstElementChild)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

function refreshVisible(): void {
  if (!document.hidden) void refresh()
}

watch(() => auth.state.value, state => {
  if (state === 'authenticated') void refresh()
  else {
    job?.abort()
    job = undefined
    refreshQueued = false
    budgetSettingsOpen.value = false
    details.value = data.value = null
    loading.value = true
    failed.value = false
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
  job = undefined
  refreshQueued = false
  window.clearInterval(timer)
  window.removeEventListener('focus', refreshVisible)
  document.removeEventListener('visibilitychange', refreshVisible)
})
</script>

<template>
  <div class="home-overview">
    <section class="home-panel budget-panel" aria-labelledby="home-budget-title">
      <header class="home-panel-heading">
        <h2 id="home-budget-title">{{ t('ledger.budget.title') }}<small v-if="locale === 'zh'" aria-hidden="true">BUDGET</small></h2>
        <div class="budget-actions">
          <span v-if="budget">{{ budget.cycle.start.replaceAll('-', '.') }} — {{ budget.cycle.end.replaceAll('-', '.') }}</span>
          <NTooltip>
            <template #trigger>
              <NButton class="budget-settings-action" text size="small" :aria-label="t('ledger.budget.settings')" @click="budgetSettingsOpen = true">
                <NIcon :component="Settings" :size="17" aria-hidden="true" />
              </NButton>
            </template>
            {{ t('ledger.budget.settings') }}
          </NTooltip>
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
        <NTooltip v-if="budget">
          <template #trigger>
            <NButton text size="small" :aria-label="t('home.expenses_details')" @click="openDetails()">
              <NIcon :component="ListDetails" :size="17" aria-hidden="true" />
            </NButton>
          </template>
          {{ t('home.expenses_details') }}
        </NTooltip>
      </header>
      <div class="expenses-content">
        <div v-if="failed" class="expenses-error">
          <p class="state" role="alert">{{ t('home.expenses_failed') }}</p>
          <NButton text size="small" @click="refresh()">{{ t('home.retry') }}</NButton>
        </div>
        <div v-if="data && categories.length" ref="scroller" class="composition-scroll ledger-scroll-area"
          :class="{ 'has-clipped-categories': hasClippedCategories }" @scroll.passive="updateCompositionEdge" tabindex="0" role="group" :aria-label="t('home.expenses')">
          <ul>
            <li v-for="category in categories" :key="category.categoryId" :data-category-id="category.categoryId">
              <button type="button" class="ledger-breakdown-row composition-row" @click="openDetails(category)">
                <span class="ledger-breakdown-label">
                  <span class="ledger-breakdown-name">{{ category.name }}</span>
                  <span v-if="category.percent !== null" class="ledger-breakdown-share">{{ category.percent }}%</span>
                </span>
                <strong class="ledger-breakdown-amount">
                  {{ formatLedgerMoney(category.amountMinor, data.budget.currency, locale === 'zh' ? 'zh-CN' : 'en') }}
                </strong>
                <span class="ledger-breakdown-bar" aria-hidden="true">
                  <span v-if="category.percent !== null" class="ledger-breakdown-bar-fill is-expense" :style="{ width: `${category.percent}%` }" />
                </span>
              </button>
            </li>
          </ul>
        </div>
        <p v-else-if="loading" class="state" role="status">{{ t('home.expenses_loading') }}</p>
        <p v-else-if="!failed" class="state">{{ t(data ? 'home.expenses_empty' : 'ledger.budget.uninitialized') }}</p>
      </div>
    </section>
  </div>
  <NModal :show="budgetSettingsOpen" preset="card" class="home-budget-settings-dialog ledger-scroll-area"
    :title="t('ledger.budget.settings')" :aria-label="t('ledger.budget.settings')"
    :style="{ width: 'min(680px, calc(100vw - 24px))', maxHeight: 'calc(100dvh - 32px)', overflow: 'auto' }"
    :closable="!budgetSettings?.saving" :mask-closable="!budgetSettings?.saving" :close-on-esc="!budgetSettings?.saving"
    @update:show="show => !show && closeBudgetSettings()">
    <LedgerBudgetManagement v-if="budgetSettingsOpen" ref="budgetSettings" @saved="refresh(true)" />
  </NModal>
  <NModal :show="!!details" preset="card" :title="heading" :aria-label="heading"
    :style="{ width: 'min(540px, calc(100vw - 24px))', height: 'min(640px, calc(100dvh - 32px))' }"
    :content-style="{ display: 'flex', flexDirection: 'column', minHeight: '0' }" @update:show="show => !show && (details = null)">
    <HomeBudgetExpenseDetails v-if="details && data" :key="data.snapshot + ':' + (details.category?.categoryId ?? '')"
      :cycle="data.budget.cycle" :snapshot="data.snapshot" :category-id="details.category?.categoryId" @stale="recoverDetails" @ready="detailRecoveryUsed = false" @retry="detailRecoveryUsed = false" />
  </NModal>
</template>

<style scoped>
.budget-panel, .expenses-panel { display: grid; grid-template-rows: auto minmax(0, 1fr); }
.budget-body { min-height: 122px; display: grid; align-content: center; }
.budget-actions { display: flex; align-items: center; gap: 12px; color: var(--text-muted); font-size: .79rem; font-variant-numeric: tabular-nums; text-align: end; }
.budget-settings-action { inline-size: 28px; block-size: 28px; color: var(--text-muted); }
.expenses-content { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; contain: size; }
.composition-scroll {
  grid-row: 2;
  min-height: 0;
  overflow: hidden auto;
  overflow-anchor: none;
  padding: 1px 1px 8px;
  scroll-padding-block-end: 8px;
}
.composition-scroll.has-clipped-categories {
  mask-image: linear-gradient(to bottom, black calc(100% - 14px), transparent);
}
.composition-scroll ul { margin: 0; padding: 0; list-style: none; }
.composition-row { width: 100%; padding: 2px 4px; border: 0; border-radius: 5px; background: transparent; font-family: inherit; text-align: start; gap: 4px 12px; }
.composition-row:hover { background: var(--home-hover); }
.composition-row:focus-visible { outline-offset: -2px; }
.expenses-error { align-self: start; display: flex; align-items: center; gap: 6px; }
.state { align-self: start; margin: 0; padding: 6px 4px; color: var(--text-muted); font-size: .81rem; }
</style>
