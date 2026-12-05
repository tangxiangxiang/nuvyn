<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { NAlert, NButton, NCard, NIcon, NModal, NResult, NSelect, NSpin, NTooltip } from 'naive-ui'
import { ArrowDown, ArrowUp, ChartBar, Wallet } from '@vicons/tabler'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { init, use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import type { LineSeriesOption } from 'echarts/charts'
import type { GridComponentOption, TooltipComponentOption } from 'echarts/components'
import type { ComposeOption, ECharts } from 'echarts/core'
import { useRoute, useRouter } from 'vue-router'
import { useConfirm } from '../composables/useConfirm'
import { usePagePullRefresh } from '../composables/usePagePullRefresh'
import PagePullRefreshIndicator from '../components/PagePullRefreshIndicator.vue'
import { useTheme } from '../composables/useTheme'
import LedgerAnimatedMoney from '../components/ledger/LedgerAnimatedMoney.vue'
import LedgerAccountIcon from '../components/ledger/LedgerAccountIcon.vue'
import LedgerAccountEditForm from '../components/ledger/LedgerAccountEditForm.vue'
import LedgerPendingCreateGate from '../components/ledger/LedgerPendingCreateGate.vue'
import LedgerTransactionDetailSheet from '../components/ledger/LedgerTransactionDetailSheet.vue'
import LedgerTransactionSheet from '../components/ledger/LedgerTransactionSheet.vue'
import { ledgerAccountTypeOptionsForNature } from '../features/ledger/accountPresentation'
import { isLedgerApiError, ledgerErrorMessage } from '../features/ledger/ledgerErrors'
import { formatLedgerMoney } from '../features/ledger/money'
import { ledgerAccountTransactionDisplayMinor, ledgerTransactionPresentationKind } from '../features/ledger/presentation'
import { formatLedgerDateTime, formatLedgerTransactionDateTime } from '../features/ledger/time'
import { useLedgerStore } from '../features/ledger/ledgerStore'
import { useLedgerTransactionSheets } from '../features/ledger/useLedgerTransactionSheets'
import { registerFinanceCalendarNavigationGuard } from '../features/ledger/registerFinanceCalendarNavigationGuard'
import type {
  LedgerAccountBalanceTrendPoint,
  LedgerAccountDto,
  LedgerAccountTransactionBalance,
  LedgerMovementSummary,
  LedgerTransactionDto,
} from '../../shared/ledgerProtocol'

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])

type LedgerBalanceChartOption = ComposeOption<
  | LineSeriesOption
  | GridComponentOption
  | TooltipComponentOption
>

const route = useRoute()
const router = useRouter()
const store = useLedgerStore()
const { theme } = useTheme()
const { confirm } = useConfirm()

const account = ref<LedgerAccountDto | null>(null)
const hasHistory = ref(false)
const recentTransactions = ref<readonly LedgerTransactionDto[]>([])
const recentTransactionBalances = ref<readonly LedgerAccountTransactionBalance[]>([])
const nextTransactionCursor = ref<string | null>(null)
const loadingMoreTransactions = ref(false)
const initialTransactionLimit = 5
const moreTransactionLimit = 10
const accountTransactionPageLimit = 200
let expandedTransactionLimit = initialTransactionLimit
const initialTransactionRows = ref<HTMLElement[]>([])
const { height: initialTransactionHeight } = useElementSize(computed(() => initialTransactionRows.value[0]))
const transactionRowGroups = computed(() => [
  recentTransactions.value.slice(0, initialTransactionLimit),
  recentTransactions.value.slice(initialTransactionLimit),
])
const hasOlderTransactions = computed(() => recentTransactions.value.length > initialTransactionLimit)
const balanceTrendPoints = ref<readonly LedgerAccountBalanceTrendPoint[]>([])
const movement = ref<LedgerMovementSummary | null>(null)
const trendError = ref('')
const loading = ref(false)
const editing = ref(false)
const deleting = ref(false)
const transactionSheetRef = ref<InstanceType<typeof LedgerTransactionSheet> | null>(null)
const transactionDetailRef = ref<InstanceType<typeof LedgerTransactionDetailSheet> | null>(null)
const {
  transactionSheetOpen, detailOpen, selectedTransaction, prefill, handoffPending,
  closeTransactionSheet, inspectTransaction, repeatTransaction,
  finishTransactionDetailLeave, resetTransactionSheets,
} = useLedgerTransactionSheets()
async function allowFinanceCalendarNavigation(): Promise<boolean> {
  if (transactionSheetOpen.value) {
    await transactionSheetRef.value?.requestClose()
    if (transactionSheetOpen.value) return false
  }
  if (detailOpen.value) {
    await transactionDetailRef.value?.requestClose()
    if (detailOpen.value) return false
  }
  if (editing.value) editing.value = false
  return true
}
registerFinanceCalendarNavigationGuard(allowFinanceCalendarNavigation)
const actionError = ref('')
const defaultTrendRange = 30
const trendRange = ref<7 | 30 | 90 | 365>(defaultTrendRange)
const trendOptions: Array<{ value: 7 | 30 | 90 | 365; label: string }> = [
  { value: 7, label: '近7天' },
  { value: 30, label: '近30天' },
  { value: 90, label: '近3个月' },
  { value: 365, label: '近1年' },
]
const balanceTrendPlot = ref<HTMLElement | null>(null)
const balanceTrendReveal = ref<HTMLElement | null>(null)
const balanceTrendChart = shallowRef<ECharts | null>(null)
let balanceTrendResizeObserver: ResizeObserver | null = null
let loadSequence = 0
let balanceTrendSequence = 0
let balanceChartRenderSequence = 0
let balanceChartRevealAnimation: Animation | null = null

const accountId = computed(() => String(route.params.id ?? ''))
const returnFromOverview = computed(() => route.query.from === 'overview')
const breadcrumbRootRoute = computed(() => ({ name: returnFromOverview.value ? 'ledger' : 'ledger-accounts' }))
const typeLabels = new Map(
  ledgerAccountTypeOptionsForNature('asset').concat(ledgerAccountTypeOptionsForNature('liability'))
    .map((option) => [option.value, option.label]),
)

function typeLabel(type: string): string { return typeLabels.get(type as never) ?? type }

async function load(): Promise<void> {
  const id = accountId.value
  const sequence = ++loadSequence
  loadingMoreTransactions.value = false
  loading.value = true
  actionError.value = ''
  trendError.value = ''
  editing.value = false
  try {
    const history = await loadAccountHistory(id, expandedTransactionLimit, sequence)
    if (sequence !== loadSequence) return
    account.value = history.account
    hasHistory.value = history.hasHistory
    recentTransactions.value = history.transactions
    recentTransactionBalances.value = history.transactionBalances
    nextTransactionCursor.value = history.nextCursor
    balanceTrendPoints.value = history.balanceTrend
    trendError.value = history.balanceTrendError
    movement.value = history.movement
  } catch (cause) {
    if (sequence !== loadSequence) return
    account.value = null
    actionError.value = ledgerErrorMessage(cause, '账户详情暂时无法加载。')
  } finally {
    if (sequence === loadSequence) loading.value = false
  }
}

async function fetchTransactionHistory(id: string, limit: number, sequence: number) {
  const firstPage = await store.getAccountTransactions(id, { limit: Math.min(limit, accountTransactionPageLimit) })
  const transactions = [...firstPage.transactions]
  const transactionBalances = [...firstPage.transactionBalances]
  let nextCursor = firstPage.page.nextCursor
  while (nextCursor && transactions.length < limit && sequence === loadSequence && id === accountId.value) {
    const page = await store.getAccountTransactions(id, {
      limit: Math.min(limit - transactions.length, accountTransactionPageLimit),
      cursor: nextCursor,
    })
    transactions.push(...page.transactions)
    transactionBalances.push(...page.transactionBalances)
    nextCursor = page.page.nextCursor
  }
  return { ...firstPage, transactions, transactionBalances, nextCursor }
}

async function loadAccountHistory(id: string, transactionLimit: number, sequence: number) {
  const trendPromise = store.getAccountBalanceTrend(id, trendRange.value).then(
    (value) => ({ value, error: null as unknown }),
    (error: unknown) => ({ value: null, error }),
  )
  const [page, trend] = await Promise.all([
    fetchTransactionHistory(id, transactionLimit, sequence),
    trendPromise,
  ])
  return {
    ...page,
    balanceTrend: trend.value?.points ?? [],
    balanceTrendError: trend.error === null ? '' : '余额趋势暂时无法加载。',
  }
}

async function loadMoreTransactions(): Promise<void> {
  const cursor = nextTransactionCursor.value
  const id = accountId.value
  if (!cursor || loading.value || loadingMoreTransactions.value || account.value?.id !== id) return
  const sequence = loadSequence
  loadingMoreTransactions.value = true
  try {
    const page = await store.getAccountTransactions(id, { limit: moreTransactionLimit, cursor })
    if (sequence !== loadSequence || id !== accountId.value) return

    const knownIds = new Set(recentTransactions.value.map((transaction) => transaction.id))
    const newTransactions = page.transactions.filter((transaction) => !knownIds.has(transaction.id))
    const newIds = new Set(newTransactions.map((transaction) => transaction.id))
    recentTransactions.value = [...recentTransactions.value, ...newTransactions]
    recentTransactionBalances.value = [
      ...recentTransactionBalances.value,
      ...page.transactionBalances.filter((entry) => newIds.has(entry.transactionId)),
    ]
    nextTransactionCursor.value = page.page.nextCursor
    expandedTransactionLimit = Math.max(expandedTransactionLimit, recentTransactions.value.length)
  } catch {
    // Keep the current rows and cursor so the same page can be retried.
  } finally {
    if (sequence === loadSequence) loadingMoreTransactions.value = false
  }
}

const pullAvailable = computed(() => (
  store.workspaceState.value === 'READY' && !loading.value
  && Boolean(account.value)
  && !editing.value && !deleting.value && !detailOpen.value
  && !transactionSheetOpen.value && !handoffPending.value
  && !store.recoveryGateVisible.value
))
const {
  root: pullRoot, distance: pullDistance, refreshing: pullRefreshing,
  armed: pullArmed, offset: pullOffset, indicatorTop: pullIndicatorTop,
} = usePagePullRefresh(pullAvailable)
// The template ref is consumed by Vue's runtime and has no script-side reads.
void pullRoot

watch(accountId, () => {
  resetTransactionSheets()
  expandedTransactionLimit = initialTransactionLimit
  nextTransactionCursor.value = null
  void load()
}, { immediate: true })
watch(() => store.transactionRecoveryRevision.value, () => { void load() })
onMounted(() => { void store.bootstrap() })

async function archive(): Promise<void> {
  const current = account.value
  if (!current || current.archivedAt !== null || current.currentBalanceMinor !== 0) return
  const confirmed = await confirm(
    `归档账户“${current.name}”？`,
    '归档后不会删除历史记录；如需继续记账，可以随时恢复。',
  )
  if (!confirmed) return
  actionError.value = ''
  try {
    account.value = await store.archiveAccount(current.id, current.version)
  } catch (cause) {
    actionError.value = ledgerErrorMessage(cause, '账户没有归档，请刷新后重试。')
  }
}

async function restore(): Promise<void> {
  const current = account.value
  if (!current || current.archivedAt === null) return
  actionError.value = ''
  try {
    account.value = await store.restoreAccount(current.id, current.version)
  } catch (cause) {
    actionError.value = ledgerErrorMessage(cause, '账户没有恢复，请刷新后重试。')
  }
}

async function permanentlyDelete(): Promise<void> {
  const current = account.value
  if (!current || hasHistory.value || deleting.value) return
  const confirmed = await confirm(
    `永久删除“${current.name}”？`,
    '此操作无法撤销。该账户没有历史交易，删除后将从账本中永久移除。',
    { confirmLabel: '永久删除', cancelLabel: '取消', destructive: true },
  )
  if (!confirmed) return
  deleting.value = true
  actionError.value = ''
  try {
    await store.deleteAccount(current.id, current.version)
    await router.push({ name: 'ledger-accounts' })
  } catch (cause) {
    const deleteErrorMessage = ledgerErrorMessage(cause, '账户没有删除，请刷新后重试。')
    if (isLedgerApiError(cause) && cause.code === 'ledger-account-has-history') {
      await load()
      if (account.value === null) {
        const reloadErrorMessage = actionError.value || '账户详情暂时无法加载。'
        actionError.value = `${deleteErrorMessage} ${reloadErrorMessage} 请点击“重新加载”后重试。`
        return
      }
    }
    actionError.value = deleteErrorMessage
  } finally {
    deleting.value = false
  }
}

function onSaved(next: LedgerAccountDto): void {
  account.value = next
  editing.value = false
}

async function onTransactionUpdated(transaction: LedgerTransactionDto): Promise<void> {
  selectedTransaction.value = transaction
  await load()
}

async function onTransactionDeleted(): Promise<void> {
  await load()
}

function closeTransactionDetail(): void {
  detailOpen.value = false
}

function onRecoveryResolved(): void {
  resetTransactionSheets()
  void load()
}

function recentTransactionRowProps(transaction: LedgerTransactionDto) {
  return {
    class: 'ledger-recent-row',
    'data-testid': `ledger-account-recent-transaction-row-${transaction.id}`,
    role: 'button',
    tabindex: 0,
    'aria-label': `查看${transactionTitle(transaction)}交易详情`,
    'aria-haspopup': 'dialog' as const,
    onClick: () => inspectTransaction(transaction),
    onKeydown: (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        inspectTransaction(transaction)
      }
    },
  }
}

function transactionTitle(transaction: LedgerTransactionDto): string {
  if (transaction.type === 'income' || transaction.type === 'expense') return transaction.payee || store.categories.value.find((item) => item.id === transaction.categoryId)?.name || '未分类'
  if (transaction.type === 'transfer') {
    const from = store.accounts.value.find((item) => item.id === transaction.fromAccountId)?.name ?? '未知账户'
    const to = store.accounts.value.find((item) => item.id === transaction.toAccountId)?.name ?? '未知账户'
    return `${from} → ${to}`
  }
  return '余额调整'
}

function transactionTypeLabel(transaction: LedgerTransactionDto): string {
  if (transaction.type === 'income') return '收入'
  if (transaction.type === 'expense') return '支出'
  if (transaction.type === 'transfer') return transaction.transferKind === 'repayment' ? '还款' : transaction.transferKind === 'withdrawal' ? '提现' : '转账'
  return '调整'
}

function presentationKind(transaction: LedgerTransactionDto): string {
  return ledgerTransactionPresentationKind(transaction)
}

function transactionAmountMinor(transaction: LedgerTransactionDto): number | null {
  const amount = ledgerAccountTransactionDisplayMinor(transaction, accountId.value)
  return Number.isSafeInteger(amount) ? amount : null
}

function formatTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—'
  return formatLedgerDateTime(timestamp, store.settings.value?.timezone ?? 'UTC')
}

function formatTransactionTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—'
  return formatLedgerTransactionDateTime(timestamp, store.settings.value?.timezone ?? 'UTC')
}

function maskCardNumber(cardNumber: string | undefined): string {
  const value = cardNumber?.trim() ?? ''
  if (value.length <= 8) return value
  return `${value.slice(0, 4)}${'*'.repeat(value.length - 8)}${value.slice(-4)}`
}

function transactionCategory(transaction: LedgerTransactionDto): string {
  if (transaction.type === 'income' || transaction.type === 'expense') {
    return store.categories.value.find((category) => category.id === transaction.categoryId)?.name ?? '未分类'
  }
  if (transaction.type === 'transfer') return transaction.transferKind === 'repayment' ? '还款' : transaction.transferKind === 'withdrawal' ? '提现' : '账户转账'
  return '余额调整'
}

const transactionBalanceMap = computed(() => new Map(
  recentTransactionBalances.value.map((entry) => [entry.transactionId, entry.balanceMinor]),
))

const balanceTrend = computed(() => balanceTrendPoints.value.map((point) => ({
  ...point,
  label: point.date,
})))
const balanceTrendValueCount = computed(() =>
  balanceTrend.value.filter((point) => point.balanceMinor !== null).length)
const balanceTrendIsEmpty = computed(() =>
  balanceTrend.value.length > 0 && balanceTrendValueCount.value === 0)

async function reloadBalanceTrend(range: 7 | 30 | 90 | 365): Promise<void> {
  const id = accountId.value
  if (!id || !account.value) return
  const sequence = ++balanceTrendSequence
  try {
    const trend = await store.getAccountBalanceTrend(id, range)
    if (sequence !== balanceTrendSequence || id !== accountId.value || range !== trendRange.value) return
    balanceTrendPoints.value = trend.points
    trendError.value = ''
  } catch {
    if (sequence !== balanceTrendSequence || id !== accountId.value || range !== trendRange.value) return
    balanceTrendPoints.value = []
    trendError.value = '余额趋势暂时无法加载。'
  }
}

watch(trendRange, (range) => { void reloadBalanceTrend(range) })

function balanceChartToken(name: string, fallback: string): string {
  const element = balanceTrendPlot.value
  if (element === null || typeof getComputedStyle !== 'function') return fallback
  const value = getComputedStyle(element).getPropertyValue(name).trim()
  return value === '' ? fallback : value
}

function balanceTooltip(params: unknown): string {
  const entry = Array.isArray(params) ? params[0] : params
  const dataIndex = (entry as { dataIndex?: unknown } | null | undefined)?.dataIndex
  if (typeof dataIndex !== 'number') return ''
  const point = balanceTrend.value[dataIndex]
  if (point === undefined || point.balanceMinor === null) return ''
  return `<strong>${point.label}</strong><br/>余额：${formatLedgerMoney(point.balanceMinor, account.value?.currency ?? 'CNY')}`
}

function buildBalanceChartOption(): LedgerBalanceChartOption {
  const points = balanceTrend.value
  const balances = points.map((point) => point.balanceMinor)
  const visibleBalances = balances.filter((balance) => balance !== null)
  const minBalance = visibleBalances.length ? Math.min(...visibleBalances) : 0
  const maxBalance = visibleBalances.length ? Math.max(...visibleBalances) : 0
  const balanceSpan = maxBalance - minBalance
  // Keep small changes from filling the chart while leaving room for larger moves.
  const majorUnit = 10 ** (account.value?.currencyExponent ?? 2)
  const balanceMagnitude = Math.max(Math.abs(minBalance), Math.abs(maxBalance))
  const minimumSpan = Math.max(majorUnit, balanceMagnitude * 0.05)
  const axisPadding = Math.ceil(Math.max(balanceSpan * 0.1, (minimumSpan - balanceSpan) / 2))
  const trendColor = account.value?.nature === 'liability'
    ? balanceChartToken('--ledger-liability', '#b42318')
    : balanceChartToken('--ledger-income', '#15803d')
  const text = balanceChartToken('--text-muted', '#6b7280')
  const textHeading = balanceChartToken('--text-h', '#111827')
  const border = balanceChartToken('--border', '#e5e7eb')
  const grid = balanceChartToken('--border', '#edf0f4')
  const surface = balanceChartToken('--bg-soft', '#ffffff')
  const lastPointIndex = Math.max(points.length - 1, 0)
  const labelCount = points.length <= 7 ? points.length : 7
  const labelStep = labelCount > 1 ? lastPointIndex / (labelCount - 1) : 1
  return {
    animation: false,
    grid: { top: 14, left: 0, right: balanceTrendValueCount.value === 1 ? 5 : 0, bottom: 28, containLabel: false },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: border, type: 'dashed' } },
      backgroundColor: surface,
      borderColor: border,
      extraCssText: 'box-shadow:0 8px 24px rgba(0,0,0,.08);border-radius:8px',
      textStyle: { color: textHeading, fontSize: 12 },
      formatter: balanceTooltip,
    },
    xAxis: {
      type: 'category',
      data: points.map((point) => point.label),
      boundaryGap: false,
      axisTick: { show: false },
      axisLine: { onZero: false, lineStyle: { color: border } },
      axisLabel: {
        color: text,
        fontSize: 11,
        interval: 0,
        hideOverlap: true,
        margin: 10,
        formatter: (value: string, index: number) => {
          if (points.length <= 7) return value
          const nearestLabelIndex = Math.round(index / labelStep) * labelStep
          return index === 0 || index === lastPointIndex || Math.abs(index - nearestLabelIndex) < 0.01 ? value : ''
        },
      },
    },
    yAxis: {
      type: 'value',
      splitNumber: 3,
      scale: true,
      min: minBalance - axisPadding,
      max: maxBalance + axisPadding,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: { lineStyle: { color: grid, type: 'dashed' } },
    },
    series: [
      {
        name: '账户余额',
        type: 'line',
        data: balances,
        smooth: false,
        symbol: 'circle',
        symbolSize: 7,
        showSymbol: balanceTrendValueCount.value === 1,
        connectNulls: false,
        lineStyle: { color: trendColor, width: 2.5 },
        itemStyle: { color: surface, borderColor: trendColor, borderWidth: 2 },
        areaStyle: { color: trendColor, opacity: .12 },
      },
    ],
  }
}

function applyBalanceChartOption(): void {
  balanceTrendChart.value?.setOption(buildBalanceChartOption(), { notMerge: true })
}

function playBalanceChartAnimation(): void {
  const chart = balanceTrendChart.value
  const reveal = balanceTrendReveal.value
  const pointCount = balanceTrend.value.length
  if (chart === null || reveal === null || pointCount === 0) return
  chart.setOption(buildBalanceChartOption(), { notMerge: true })
  balanceChartRevealAnimation?.cancel()
  balanceChartRevealAnimation = reveal.animate(
    [
      { width: '0%' },
      { width: '100%' },
    ],
    { duration: 1400, easing: 'linear' },
  )
  balanceChartRevealAnimation.addEventListener('finish', () => {
    balanceChartRevealAnimation = null
  }, { once: true })
}

function createBalanceChart(): void {
  const element = balanceTrendPlot.value
  const reveal = balanceTrendReveal.value
  const chartWidth = reveal?.parentElement?.clientWidth ?? 0
  if (element === null || reveal === null || chartWidth === 0) return
  element.style.width = `${chartWidth}px`
  if (balanceTrendChart.value?.getDom() === element) return
  if (balanceTrendChart.value !== null) destroyBalanceChart()
  balanceTrendChart.value = init(element)
  if (typeof ResizeObserver === 'function') {
    balanceTrendResizeObserver = new ResizeObserver(handleBalanceChartResize)
    balanceTrendResizeObserver.observe(reveal.parentElement ?? reveal)
  } else {
    window.addEventListener('resize', handleBalanceChartResize)
  }
}

function handleBalanceChartResize(): void {
  const element = balanceTrendPlot.value
  const chartWidth = balanceTrendReveal.value?.parentElement?.clientWidth ?? 0
  if (element !== null && chartWidth > 0) element.style.width = `${chartWidth}px`
  balanceTrendChart.value?.resize()
}

function destroyBalanceChart(): void {
  balanceChartRevealAnimation?.cancel()
  balanceChartRevealAnimation = null
  balanceTrendResizeObserver?.disconnect()
  balanceTrendResizeObserver = null
  window.removeEventListener('resize', handleBalanceChartResize)
  balanceTrendChart.value?.dispose()
  balanceTrendChart.value = null
}

async function replayBalanceChart(): Promise<void> {
  const sequence = ++balanceChartRenderSequence
  destroyBalanceChart()
  await nextTick()
  if (sequence !== balanceChartRenderSequence) return
  if (balanceTrendValueCount.value === 0) {
    destroyBalanceChart()
    return
  }
  createBalanceChart()
  playBalanceChartAnimation()
}

watch(balanceTrend, () => { void replayBalanceChart() }, { flush: 'post' })
watch(() => theme.value, applyBalanceChartOption, { flush: 'post' })
onBeforeUnmount(() => {
  loadSequence += 1
  balanceChartRenderSequence += 1
  destroyBalanceChart()
})

const netMovement = computed(() => {
  if (!movement.value) return 0
  return movement.value.balanceIncreaseMinor - movement.value.balanceDecreaseMinor
})
</script>

<template>
  <main
    ref="pullRoot"
    class="ledger-page ledger-account-page page-pull-refresh-root"
    :class="{ 'is-pulling-refresh': pullDistance > 0 && !pullRefreshing }"
    :style="{ '--pull-offset': pullOffset }"
    data-testid="ledger-account-page"
  >
    <PagePullRefreshIndicator
      :distance="pullDistance"
      :refreshing="pullRefreshing"
      :armed="pullArmed"
      :offset="pullOffset"
      :top="pullIndicatorTop"
    />
    <LedgerPendingCreateGate v-if="store.recoveryGateVisible.value" @resolved="onRecoveryResolved" />

    <div v-else-if="loading" class="ledger-state-panel ledger-loading-state" data-testid="ledger-account-loading" role="status"><NSpin size="medium" description="正在加载账户…" /></div>
    <section v-else-if="!account" class="ledger-state-panel ledger-result-state" data-testid="ledger-account-error" role="alert">
      <NResult status="error" title="账户详情无法加载" :description="actionError">
        <template #footer>
          <div class="ledger-page-actions">
            <NButton class="ledger-primary-button" attr-type="button" type="primary" size="small" :bordered="false" @click="load">重新加载</NButton>
            <RouterLink class="ledger-secondary-button" :to="{ name: 'ledger-accounts' }">返回账户</RouterLink>
          </div>
        </template>
      </NResult>
    </section>

    <section v-else-if="account" class="ledger-account-detail" aria-labelledby="ledger-account-detail-title">
      <header class="ledger-detail-header">
        <div class="ledger-account-identity">
          <span class="ledger-detail-account-icon" :class="account.nature === 'asset' ? 'is-asset' : 'is-liability'" aria-hidden="true"><LedgerAccountIcon :icon="account.icon" :size="42" /></span>
          <div class="ledger-account-identity-copy">
            <h1 id="ledger-account-detail-title">{{ account.name }}</h1>
            <p>{{ account.nature === 'asset' ? '资产' : '负债' }} · {{ typeLabel(account.type) }} · {{ account.currency }}</p>
          </div>
        </div>

        <div class="ledger-page-actions ledger-detail-header-actions">
          <RouterLink class="ledger-secondary-button" :to="breadcrumbRootRoute">{{ returnFromOverview ? '返回总览' : '返回列表' }}</RouterLink>
          <NButton v-if="account.archivedAt === null" class="ledger-primary-button" attr-type="button" type="primary" size="small" :bordered="false" @click="editing = true">编辑账户</NButton>
          <NTooltip v-if="account.archivedAt === null && account.currentBalanceMinor !== 0" placement="bottom">
            <template #trigger><span class="ledger-action-trigger"><NButton class="ledger-secondary-button ledger-danger-button" attr-type="button" size="small" :bordered="false" disabled>归档账户</NButton></span></template>
            当前余额需调整为 0 后才能归档账户。
          </NTooltip>
          <NButton v-else-if="account.archivedAt === null" class="ledger-secondary-button ledger-danger-button" attr-type="button" size="small" :bordered="false" @click="archive">归档账户</NButton>
          <NButton v-else class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" @click="restore">恢复账户</NButton>
          <NButton
            v-if="account.archivedAt !== null && !hasHistory"
            class="ledger-secondary-button ledger-danger-button"
            attr-type="button"
            type="error"
            size="small"
            :bordered="false"
            :disabled="deleting"
            data-testid="ledger-account-permanent-delete"
            @click="permanentlyDelete"
          >{{ deleting ? '正在删除…' : '删除账户' }}</NButton>
        </div>
      </header>

      <NAlert v-if="actionError" class="ledger-form-error" type="error" :show-icon="false" role="alert">{{ actionError }}</NAlert>

      <section class="ledger-metric-grid" data-testid="ledger-account-movement" aria-label="账户本月概览">
        <div class="ledger-detail-card ledger-metric-item is-balance">
          <span class="ledger-metric-icon" aria-hidden="true"><NIcon><Wallet /></NIcon></span>
          <div><span>当前余额</span><strong><LedgerAnimatedMoney :minor="account.currentBalanceMinor" :currency="account.currency" animate-on-mount /></strong></div>
        </div>
        <div class="ledger-detail-card ledger-metric-item">
          <span class="ledger-metric-icon" :class="account.nature === 'asset' ? 'is-income' : 'is-expense'" aria-hidden="true"><NIcon><ArrowUp /></NIcon></span>
          <div><span>{{ account.nature === 'asset' ? '本月流入' : '新增负债' }}</span><strong :class="account.nature === 'asset' ? 'is-income' : 'is-expense'"><LedgerAnimatedMoney :minor="movement?.balanceIncreaseMinor ?? 0" :currency="account.currency" animate-on-mount /></strong></div>
        </div>
        <div class="ledger-detail-card ledger-metric-item">
          <span class="ledger-metric-icon" :class="account.nature === 'asset' ? 'is-expense' : 'is-income'" aria-hidden="true"><NIcon><ArrowDown /></NIcon></span>
          <div><span>{{ account.nature === 'asset' ? '本月流出' : '减少负债' }}</span><strong :class="account.nature === 'asset' ? 'is-expense' : 'is-income'"><LedgerAnimatedMoney :minor="movement?.balanceDecreaseMinor ?? 0" :currency="account.currency" animate-on-mount /></strong></div>
        </div>
        <div class="ledger-detail-card ledger-metric-item is-net">
          <span class="ledger-metric-icon" aria-hidden="true"><NIcon><ChartBar /></NIcon></span>
          <div><span>本月净变动</span><strong><LedgerAnimatedMoney :minor="netMovement" :currency="account.currency" signed animate-on-mount /></strong></div>
        </div>
      </section>

      <div class="ledger-detail-grid">
        <div class="ledger-detail-main-column">
          <section class="ledger-detail-card ledger-balance-trend" aria-labelledby="ledger-balance-trend-title">
            <div class="ledger-section-heading">
              <h2 class="ledger-card-title" id="ledger-balance-trend-title">余额趋势</h2>
              <NSelect :menu-props="{ class: 'ledger-scroll-scope' }"
                v-model:value="trendRange"
                class="ledger-trend-range"
                :class="{ 'is-custom-range': trendRange !== defaultTrendRange }"
                size="small"
                :options="trendOptions"
                aria-label="趋势时间范围"
              />
            </div>
            <NAlert v-if="trendError" class="ledger-trend-error" type="warning" :show-icon="false" role="alert" data-testid="ledger-balance-trend-error">
              <span>{{ trendError }}</span>
              <NButton class="ledger-link-button" attr-type="button" size="small" text :bordered="false" @click="reloadBalanceTrend(trendRange)">重试</NButton>
            </NAlert>
            <div v-if="balanceTrendIsEmpty" class="ledger-trend-chart ledger-trend-empty">
              所选范围内暂无余额数据。
            </div>
            <div v-else class="ledger-trend-chart" role="img" aria-label="账户余额变化趋势图">
              <div ref="balanceTrendReveal" class="ledger-balance-trend-reveal">
                <div ref="balanceTrendPlot" class="ledger-balance-trend-plot" data-testid="ledger-balance-trend-chart" aria-hidden="true" />
              </div>
            </div>
          </section>

          <section class="ledger-detail-card ledger-recent-transactions" aria-labelledby="ledger-recent-title">
            <div class="ledger-section-heading">
              <h2 class="ledger-card-title" id="ledger-recent-title">最近交易</h2>
              <button v-if="nextTransactionCursor" type="button" class="ledger-recent-more" :disabled="loadingMoreTransactions" @click="loadMoreTransactions">查看更多</button>
            </div>
            <div v-if="recentTransactions.length" class="ledger-recent-table">
              <div class="ledger-recent-table-head"><span>日期</span><span>类型</span><span>分类</span><span>摘要</span><span>金额</span><span>余额</span></div>
              <div
                class="ledger-recent-viewport ledger-scroll-area"
                :class="{ 'is-scrollable': hasOlderTransactions }"
                :style="hasOlderTransactions && initialTransactionHeight > 0 ? { maxHeight: `${initialTransactionHeight}px` } : undefined"
                :tabindex="hasOlderTransactions ? 0 : undefined"
                :role="hasOlderTransactions ? 'region' : undefined"
                :aria-labelledby="hasOlderTransactions ? 'ledger-recent-title' : undefined"
              >
                <div v-for="(rows, index) in transactionRowGroups" :key="index" :ref="index === 0 ? 'initialTransactionRows' : undefined">
                  <div v-for="transaction in rows" :key="transaction.id" v-bind="recentTransactionRowProps(transaction)">
                    <time>{{ formatTransactionTimestamp(transaction.occurredAt) }}</time>
                    <span class="ledger-recent-meta">
                      <span class="ledger-transaction-badge" :class="`is-${presentationKind(transaction)}`">{{ transactionTypeLabel(transaction) }}</span>
                      <span class="ledger-transaction-category" :class="{ 'is-repeated': transactionCategory(transaction) === transactionTypeLabel(transaction) }">{{ transactionCategory(transaction) }}</span>
                    </span>
                    <span class="ledger-transaction-summary">{{ transactionTitle(transaction) }}</span>
                    <strong class="ledger-recent-amount" :class="`is-${presentationKind(transaction)}`">
                      <LedgerAnimatedMoney v-if="transactionAmountMinor(transaction) !== null" :minor="transactionAmountMinor(transaction)!" :currency="account.currency" signed :animate-on-mount="false" :animate-on-change="false" />
                      <span v-else>—</span>
                    </strong>
                    <span class="ledger-recent-balance">
                      <span class="ledger-recent-balance-label">余额 </span><span class="ledger-transaction-balance"><LedgerAnimatedMoney v-if="transactionBalanceMap.has(transaction.id)" :minor="transactionBalanceMap.get(transaction.id)!" :currency="account.currency" :animate-on-mount="false" :animate-on-change="false" /><template v-else>—</template></span>
                    </span>
                  </div>
                </div>
              </div>
            </div>
            <p v-else class="ledger-empty-copy">暂无交易记录</p>
          </section>
        </div>

        <aside class="ledger-detail-side-column">
          <section class="ledger-detail-card ledger-account-info" aria-labelledby="ledger-account-info-title">
            <div class="ledger-side-heading"><h2 class="ledger-card-title" id="ledger-account-info-title">账户信息</h2></div>
            <dl>
              <div><dt>账户名称</dt><dd>{{ account.name }}</dd></div>
              <div><dt>账户类型</dt><dd>{{ typeLabel(account.type) }}</dd></div>
              <div><dt>资产类别</dt><dd>{{ account.nature === 'asset' ? '资产' : '负债' }}</dd></div>
              <div><dt>币种</dt><dd>{{ account.currency }}</dd></div>
              <div v-if="account.cardNumber"><dt>卡号</dt><dd>{{ maskCardNumber(account.cardNumber) }}</dd></div>
              <div><dt>期初余额</dt><dd><LedgerAnimatedMoney :minor="account.openingBalanceMinor" :currency="account.currency" :animate-on-mount="false" :animate-on-change="false" /></dd></div>
              <div><dt>开户日期</dt><dd>{{ account.openingDate }}</dd></div>
              <div><dt>创建时间</dt><dd>{{ formatTimestamp(account.createdAt) }}</dd></div>
              <div><dt>最后更新</dt><dd>{{ formatTimestamp(account.updatedAt) }}</dd></div>
            </dl>
          </section>

          <section class="ledger-detail-card ledger-detail-note" aria-labelledby="ledger-account-note-title">
            <div class="ledger-side-heading"><h2 class="ledger-card-title" id="ledger-account-note-title">备注</h2></div>
            <p>{{ account.note || '暂无备注' }}</p>
          </section>

        </aside>
      </div>
    </section>

    <NModal
      v-if="editing && account"
      :show="editing"
      :mask-closable="true"
      :close-on-esc="false"
      :auto-focus="false"
      :trap-focus="true"
      :on-esc="() => { editing = false }"
      :on-update-show="(show) => { if (!show) editing = false }"
    >
      <NCard
        class="ledger-account-edit-modal-card ledger-scroll-area"
        :bordered="false"
        size="small"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ledger-account-edit-title"
      >
        <LedgerAccountEditForm :account="account" :has-history="hasHistory" @saved="onSaved" @cancel="editing = false" />
      </NCard>
    </NModal>

    <LedgerTransactionSheet
      ref="transactionSheetRef"
      v-if="!store.recoveryGateVisible.value"
      :open="transactionSheetOpen"
      :prefill="prefill"
      @close="closeTransactionSheet"
      @saved="load"
    />
    <LedgerTransactionDetailSheet
      ref="transactionDetailRef"
      v-if="!store.recoveryGateVisible.value"
      :open="detailOpen"
      :transaction="selectedTransaction"
      @close="closeTransactionDetail"
      @repeat="repeatTransaction"
      @after-leave="finishTransactionDetailLeave"
      @updated="onTransactionUpdated"
      @deleted="onTransactionDeleted"
    />
  </main>
</template>

<style scoped>
.ledger-page { min-height: calc(100vh - 52px); background: var(--bg); }
.ledger-account-page { width: min(100%, 1240px); margin: 0 auto; padding: 30px 28px 64px; box-sizing: border-box; }
.ledger-detail-header { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 26px; margin-bottom: 24px; }
.ledger-account-identity { display: flex; align-items: center; gap: 15px; min-width: 0; }
.ledger-eyebrow { margin: 0 0 6px; color: var(--accent); font-size: .75rem; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
.ledger-detail-header h1 { margin: 0; color: var(--text-h); font-size: 2rem; line-height: 1.2; }
.ledger-detail-header p:not(.ledger-eyebrow) { margin: 8px 0 0; color: var(--text-muted); font-size: .84rem; }
.ledger-account-identity .ledger-account-status { display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; color: var(--text-muted); font-size: .76rem; }
.ledger-account-status i { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.ledger-page-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; }
.ledger-detail-header .ledger-page-actions { gap: 9px; }
.ledger-account-edit-modal-card {
  width: min(620px, calc(100vw - 32px));
  max-height: min(90vh, 760px);
  overflow: auto;
  border: 1px solid color-mix(in srgb, var(--border) 76%, transparent);
  border-radius: 16px;
  background:
    linear-gradient(135deg, color-mix(in srgb, var(--accent) 3%, transparent), transparent 52%),
    color-mix(in srgb, var(--bg-soft) 82%, transparent);
  box-shadow: 0 18px 55px color-mix(in srgb, var(--text-h) 20%, transparent), inset 0 1px 0 color-mix(in srgb, var(--text-h) 9%, transparent);
  -webkit-backdrop-filter: saturate(145%) blur(18px);
  backdrop-filter: saturate(145%) blur(18px);
}
.ledger-account-edit-modal-card :deep(.n-card__content) { padding: 28px; }
.ledger-account-edit-modal-card :deep(.ledger-account-edit-form) { width: 100%; padding: 0; border: 0; background: transparent; }
.ledger-primary-button,
.ledger-secondary-button { display: inline-flex; min-height: 32px; align-items: center; justify-content: center; box-sizing: border-box; padding: 6px 12px; border-radius: 7px; font: inherit; font-size: .78rem; font-weight: 650; text-decoration: none; cursor: pointer; }
.ledger-primary-button { border: 1px solid var(--accent); background: var(--accent); color: var(--nuvyn-on-accent); }
.ledger-primary-button:hover:not(:disabled) { background: var(--accent-hover); }
.ledger-secondary-button { border: 1px solid var(--border); background: var(--bg); color: var(--text-h); }
.ledger-secondary-button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.ledger-primary-button:disabled,
.ledger-secondary-button:disabled { cursor: wait; opacity: .65; }
.ledger-form-error { margin: 0 0 14px; color: #b42318; font-size: .82rem; }
.ledger-form-error :deep(.n-alert-body) { color: #b42318; }
.ledger-action-trigger { display: inline-flex; margin: 0; padding: 0; }
.ledger-detail-account-icon { display: grid; flex: 0 0 auto; width: 58px; height: 58px; place-items: center; border-radius: 15px; background: color-mix(in srgb, var(--accent) 11%, var(--bg)); color: var(--accent); }
.ledger-detail-account-icon.is-liability { background: color-mix(in srgb, var(--ledger-expense) 11%, var(--bg)); color: var(--ledger-expense); }
.ledger-account-hero-balance { min-width: 190px; text-align: right; }
.ledger-account-hero-balance :deep(.n-statistic-label) { color: var(--text-muted); font-size: .78rem; }
.ledger-account-hero-balance :deep(.n-statistic-value) { color: var(--text-h); font-size: 2.15rem; font-weight: 700; }
.ledger-detail-grid { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(280px, 1fr); gap: 16px; align-items: stretch; }
.ledger-detail-main-column, .ledger-detail-side-column { display: grid; gap: 16px; min-width: 0; align-content: start; }
.ledger-detail-side-column { grid-template-rows: auto minmax(0, 1fr); }
.ledger-detail-card, .ledger-detail-movement { box-sizing: border-box; border: 1px solid var(--border); border-radius: 12px; background: color-mix(in srgb, var(--bg-soft) 86%, transparent); }
.ledger-detail-card :deep(.n-card__content), .ledger-detail-movement :deep(.n-card__content) { padding: 20px; box-sizing: border-box; }
.ledger-detail-movement { margin: 0 0 16px; }
.ledger-section-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
.ledger-movement-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
.ledger-movement-grid > div { display: grid; gap: 7px; }
.ledger-movement-grid span { color: var(--text-muted); font-size: .76rem; }
.ledger-movement-grid strong { color: var(--text-h); font-size: 1rem; }
.ledger-movement-grid strong.is-negative { color: var(--ledger-expense); }
.ledger-recent-transactions { min-height: 250px; }
.ledger-recent-row { cursor: pointer; outline-offset: -1px; }
.ledger-recent-row:hover { background: color-mix(in srgb, var(--accent) 4%, transparent); }
.ledger-recent-row:focus-visible { outline: 1px solid color-mix(in srgb, var(--accent) 34%, transparent); }
.ledger-empty-copy { margin: 34px 0; color: var(--text-muted); font-size: .82rem; text-align: center; }
.ledger-account-info dl { display: grid; gap: 12px; margin: 0; }
.ledger-account-info dl div { display: flex; justify-content: space-between; gap: 12px; font-size: .78rem; }
.ledger-account-info dt { color: var(--text-muted); }
.ledger-account-info dd { margin: 0; color: var(--text-h); text-align: right; }
.ledger-detail-note { margin: 0; }
.ledger-detail-note :deep(.n-card__content) { padding: 20px; }
.ledger-detail-note p { margin: 0; color: var(--text-muted); font-size: .84rem; white-space: pre-wrap; }
.ledger-state-panel { display: grid; min-height: 300px; align-content: center; gap: 10px; color: var(--text-muted); }
.ledger-loading-state { place-items: center; text-align: center; }
.ledger-result-state {
  min-height: calc(100vh - var(--navbar-h, 52px) - 88px);
  place-items: center;
  text-align: center;
}
.ledger-loading-state :deep(.n-spin-container) { display: grid; place-items: center; }
.ledger-result-state :deep(.n-result) { display: grid; place-items: center; width: min(100%, 620px); padding: 0; text-align: center; }
.ledger-result-state :deep(.n-result-header__title),
.ledger-result-state :deep(.n-result-header__description),
.ledger-result-state :deep(.n-result-footer) { text-align: center; }
.ledger-result-state :deep(.n-result-footer .ledger-page-actions) { justify-content: center; }
.ledger-state-panel h1,
.ledger-state-panel p { margin: 0; }
.ledger-state-panel h1 { color: var(--text-h); font-size: 1.35rem; }
.ledger-state-panel :deep(.n-result-header__title) { color: var(--text-h); }
.ledger-state-panel :deep(.n-result-footer) { margin-top: 18px; }
.ledger-summary-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
.ledger-summary-grid :deep(.n-statistic-value), .ledger-summary-value { display: block; margin-top: 8px; font-size: 1.55rem; line-height: 1.4; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ledger-summary-label { color: var(--text-muted); font-size: .88rem; }
.ledger-section-description { margin: 6px 0 12px; color: var(--text-muted); font-size: .78rem; }
.ledger-summary-grid .ledger-section-description { margin: 8px 0 0; }
.ledger-section-heading { margin-bottom: 4px; }
.ledger-detail-card :deep(.n-card__content), .ledger-detail-movement :deep(.n-card__content), .ledger-detail-note :deep(.n-card__content) { padding: 16px; }
.ledger-movement-grid { padding: 14px; border-radius: 8px; background: var(--bg); }
.ledger-movement-grid > div + div { padding-left: 18px; border-left: 1px solid var(--border); }
.ledger-movement-grid > div:last-child strong, .is-positive { color: var(--nuvyn-positive); }
.ledger-movement-grid > div:last-child strong.is-negative, .is-negative { color: var(--nuvyn-negative); }
.ledger-transaction-symbol { flex: 0 0 30px; height: 30px; display: grid; place-items: center; border-radius: 9px; font-size: 1.2rem; font-style: normal; color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.ledger-transaction-symbol.is-income { color: var(--nuvyn-positive); background: color-mix(in srgb, var(--nuvyn-positive) 10%, transparent); }
.ledger-transaction-symbol.is-expense { color: var(--nuvyn-negative); background: color-mix(in srgb, var(--nuvyn-negative) 10%, transparent); }
.ledger-account-info dl { gap: 0; }
.ledger-account-info dl div { padding: 11px 0; border-bottom: 1px solid var(--border); }
.ledger-account-info dl div:last-child { border-bottom: 0; }
.ledger-detail-note { min-height: 0; box-sizing: border-box; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-soft); }
.ledger-detail-header h1, .ledger-account-info dd, .ledger-detail-note p { overflow-wrap: anywhere; }
.ledger-detail-note p { text-align: left; }
@media (max-width: 900px) {
  .ledger-detail-grid { grid-template-columns: 1fr; }
  .ledger-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 650px) {
  .ledger-summary-grid { grid-template-columns: 1fr; }
  .ledger-movement-grid > div + div { padding: 12px 0 0; border-left: 0; border-top: 1px solid var(--border); }
  .ledger-account-page { padding: 24px 16px 48px; }
  .ledger-detail-header { grid-template-columns: 1fr; align-items: stretch; gap: 16px; }
  .ledger-account-hero-balance { text-align: left; }
  .ledger-account-hero-balance :deep(.n-statistic-value) { font-size: 1.85rem; }
  .ledger-page-actions > * { flex: 1 1 150px; }
  .ledger-detail-grid, .ledger-movement-grid { grid-template-columns: 1fr; }
  .ledger-detail-movement :deep(.n-card__content) { padding: 16px 13px; }
  .ledger-account-edit-modal-card { width: calc(100vw - 24px); max-height: 92vh; }
  .ledger-account-edit-modal-card :deep(.n-card__content) { padding: 21px 17px; }
}

/* Account detail visual system: a compact hero followed by a dashboard-like
   overview. The older detail rules above remain as shared fallbacks for the
   loading and error states; these selectors intentionally come last so the
   account view can evolve without changing those states. */
.ledger-account-page {
  --ledger-glass-surface: color-mix(in srgb, var(--bg-soft) 74%, transparent);
  width: min(100%, 1240px);
  padding: 24px 28px 64px;
}
.ledger-account-detail { min-width: 0; }
.ledger-detail-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 28px;
  margin-bottom: 16px;
  padding: 8px 0 10px;
}
.ledger-detail-header .ledger-account-identity { display: flex; min-width: 0; align-items: center; gap: 20px; }
.ledger-detail-header .ledger-detail-account-icon { width: 76px; height: 76px; border-radius: 18px; }
.ledger-detail-header .ledger-account-identity-copy { min-width: 0; }
.ledger-detail-header .ledger-account-identity-copy h1 { overflow: hidden; margin: 0; color: var(--text-h); font-size: clamp(1.55rem, 2.4vw, 2rem); line-height: 1.2; text-overflow: ellipsis; white-space: nowrap; }
.ledger-detail-header .ledger-account-identity-copy p { margin: 8px 0 0; color: var(--text-muted); font-size: .82rem; }
.ledger-detail-header-actions { justify-content: flex-end; }
.ledger-action-trigger { display: inline-flex; }
.ledger-detail-hero {
  display: grid;
  grid-template-columns: minmax(520px, 1.5fr) minmax(300px, .8fr);
  align-items: stretch;
  gap: 0;
  min-height: 138px;
  padding: 22px;
  box-sizing: border-box;
  border: 1px solid color-mix(in srgb, var(--border) 76%, transparent);
  border-radius: 12px;
  background:
    linear-gradient(135deg, color-mix(in srgb, var(--accent) 4%, transparent), transparent 48%),
    color-mix(in srgb, var(--bg-soft) 82%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--text-h) 7%, transparent), 0 10px 30px color-mix(in srgb, var(--text-h) 7%, transparent);
  -webkit-backdrop-filter: saturate(145%) blur(18px);
  backdrop-filter: saturate(145%) blur(18px);
}
.ledger-account-identity { display: grid; min-width: 0; grid-template-columns: auto minmax(160px, 1fr) minmax(220px, .9fr); align-items: center; gap: 22px; }
.ledger-detail-account-icon { width: 88px; height: 88px; border-radius: 18px; }
.ledger-account-identity-copy { min-width: 0; }
.ledger-detail-title-row { display: grid; min-width: 0; gap: 8px; }
.ledger-account-name-label { color: var(--text-muted); font-size: .78rem; font-weight: 650; }
.ledger-detail-title-row h1 { overflow: hidden; margin: 0; color: var(--text-h); font-size: clamp(1.35rem, 2vw, 1.72rem); line-height: 1.2; text-overflow: ellipsis; white-space: nowrap; }
.ledger-account-identity-copy > p { margin: 8px 0 0; color: var(--text-muted); font-size: .82rem; }
.ledger-account-identity > .ledger-card-number { display: grid; min-height: 88px; align-content: center; gap: 8px; margin: 0; padding-left: 22px; border-left: 1px solid var(--border); }
.ledger-card-number span { color: var(--text-muted); font-size: .78rem; font-weight: 650; }
.ledger-card-number strong { overflow: hidden; color: var(--text-h); font: inherit; font-size: clamp(1.35rem, 2vw, 1.72rem); font-weight: 700; line-height: 1.2; font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }
.ledger-card-number small { color: var(--text-muted); font-size: .7rem; line-height: 1.35; }
.ledger-account-hero-balance { display: grid; min-width: 0; min-height: 88px; align-content: center; padding: 0 28px; border-left: 1px solid var(--border); text-align: left; }
.ledger-account-hero-balance > span { color: var(--text-muted); font-size: .78rem; }
.ledger-account-hero-balance > span i { margin-left: 4px; color: var(--text-muted); font-size: .67rem; font-style: normal; }
.ledger-account-hero-balance > strong { display: block; margin-top: 6px; color: var(--text-h); font-size: clamp(1.65rem, 3vw, 2.1rem); line-height: 1.15; font-variant-numeric: tabular-nums; }
.ledger-account-hero-balance > p { margin: 8px 0 0; color: var(--text-muted); font-size: .76rem; }
.ledger-account-hero-balance > p em { margin-left: 4px; font-style: normal; font-weight: 650; }
.ledger-page-actions { display: flex; align-items: center; justify-content: flex-start; flex-wrap: wrap; gap: 9px; }
.ledger-primary-button,
.ledger-secondary-button { display: inline-flex; min-height: 32px; align-items: center; justify-content: center; box-sizing: border-box; padding: 6px 12px; border-radius: 8px; font: inherit; font-size: .78rem; font-weight: 650; line-height: 1; text-decoration: none; cursor: pointer; }
.ledger-primary-button { border: 1px solid var(--accent); background: var(--accent); color: var(--nuvyn-on-accent); }
.ledger-primary-button:hover:not(:disabled) { background: var(--accent-hover); }
.ledger-secondary-button { border: 1px solid var(--border); background: color-mix(in srgb, var(--bg) 76%, transparent); color: var(--text-h); }
.ledger-secondary-button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.ledger-danger-button { border-color: color-mix(in srgb, #dc3f4d 45%, var(--border)); color: #dc3f4d; }
.ledger-danger-button:hover:not(:disabled) { border-color: #dc3f4d; background: color-mix(in srgb, #dc3f4d 7%, transparent); color: #dc3f4d; }
.ledger-primary-button:disabled,
.ledger-secondary-button:disabled { cursor: wait; opacity: .65; }
.ledger-form-error { margin: 0 0 14px; }
.ledger-metric-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.ledger-detail-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 334px); gap: 16px; align-items: stretch; margin-top: 16px; }
.ledger-detail-main-column,
.ledger-detail-side-column { display: grid; gap: 16px; min-width: 0; align-content: start; }
.ledger-detail-card { min-width: 0; box-sizing: border-box; border: 1px solid color-mix(in srgb, var(--border) 76%, transparent); border-radius: 12px; background: var(--ledger-glass-surface); -webkit-backdrop-filter: saturate(145%) blur(18px); backdrop-filter: saturate(145%) blur(18px); }
.ledger-metric-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); overflow: hidden; }
.ledger-metric-item { display: flex; min-width: 0; min-height: 96px; align-items: center; gap: 15px; padding: 18px 20px; }
.ledger-metric-item.is-balance { --ledger-metric-color: var(--ledger-balance); }
.ledger-metric-item.is-net { --ledger-metric-color: var(--ledger-net-movement); }
.ledger-metric-grid .ledger-metric-item + .ledger-metric-item { border-left: 1px solid var(--border); }
.ledger-metric-item + .ledger-metric-item { border-left: 1px solid var(--border); }
.ledger-metric-item > div { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 8px; }
.ledger-metric-item > div > span { overflow: hidden; color: var(--text-muted); font-size: .78rem; text-overflow: ellipsis; white-space: nowrap; }
.ledger-metric-item strong { color: var(--ledger-metric-color, var(--text-h)); font-size: 1.12rem; font-weight: 700; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ledger-metric-item strong.is-income { color: var(--ledger-income); }
.ledger-metric-item strong.is-expense { color: var(--ledger-expense); }
.ledger-metric-item strong small { color: var(--text-muted); font-size: .68rem; font-weight: 500; }
.ledger-metric-icon { display: grid; width: 44px; height: 44px; flex: 0 0 auto; place-items: center; border-radius: 13px; background: color-mix(in srgb, var(--ledger-metric-color, var(--accent)) 9%, transparent); color: var(--ledger-metric-color, var(--accent)); font-size: 1.42rem; font-weight: 500; }
.ledger-metric-icon.is-income { background: color-mix(in srgb, var(--ledger-income) 9%, transparent); color: var(--ledger-income); }
.ledger-metric-icon.is-expense { background: color-mix(in srgb, var(--ledger-expense) 9%, transparent); color: var(--ledger-expense); }
.ledger-metric-icon.is-count { background: color-mix(in srgb, #7f75ee 9%, transparent); color: #7f75ee; }
.ledger-balance-trend { padding: 18px 20px 14px; }
.ledger-section-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 10px; }
.ledger-recent-more,
.ledger-side-heading button { color: var(--accent); font: inherit; font-size: .78rem; text-decoration: none; }
.ledger-recent-more,
.ledger-side-heading button { padding: 0; border: 0; background: transparent; cursor: pointer; }
.ledger-side-heading button:hover { color: var(--accent-hover); }
.ledger-trend-range { width: 120px; opacity: 0; transition: opacity .18s ease; }
@media (hover: hover) {
  .ledger-balance-trend:hover .ledger-trend-range { opacity: 1; }
}
@media (hover: none) and (pointer: coarse) {
  .ledger-trend-range { opacity: .78; }
}
.ledger-trend-range:focus-within,
.ledger-trend-range.is-custom-range { opacity: 1; }
.ledger-trend-chart { min-height: 205px; padding-left: 0; }
.ledger-trend-empty { display: grid; place-items: center; color: var(--text-muted); font-size: .78rem; }
.ledger-balance-trend-reveal { width: 100%; height: 205px; overflow: hidden; }
.ledger-balance-trend-plot { width: 100%; height: 205px; }
.ledger-recent-transactions { container-type: inline-size; padding: 18px 20px 14px; }
.ledger-recent-viewport.is-scrollable { overflow-y: auto; }
@media (min-width: 651px) {
  .ledger-recent-viewport.is-scrollable { overscroll-behavior-y: contain; }
}
.ledger-recent-table-head,
.ledger-recent-row { display: grid; grid-template-columns: minmax(108px, .9fr) 58px minmax(60px, .7fr) minmax(120px, 1.25fr) minmax(96px, .85fr) minmax(96px, .85fr); align-items: center; gap: 12px; }
.ledger-recent-table-head { padding: 0 10px 9px; color: var(--text-muted); font-size: .7rem; }
.ledger-recent-row { min-height: 48px; padding: 8px 10px; border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent); color: var(--text); font-size: .76rem; }
.ledger-recent-row time { color: var(--text-muted); font-variant-numeric: tabular-nums; }
.ledger-recent-meta { display: contents; }
.ledger-recent-amount,
.ledger-recent-balance { min-width: 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.ledger-recent-amount { color: var(--text-h); font-size: .8rem; }
.ledger-recent-amount.is-income { color: var(--ledger-income); }
.ledger-recent-amount.is-expense { color: var(--ledger-expense); }
.ledger-recent-amount.is-repayment { color: var(--ledger-repayment); }
.ledger-recent-amount.is-transfer { color: var(--ledger-transfer); }
.ledger-recent-balance { color: var(--text-muted); }
.ledger-recent-balance-label { display: none; }
.ledger-recent-table-head > :nth-child(5),
.ledger-recent-table-head > :nth-child(6),
.ledger-recent-amount,
.ledger-recent-balance { justify-self: end; text-align: right; }
.ledger-recent-table-head > :nth-child(2),
.ledger-recent-row .ledger-transaction-badge { justify-self: center; text-align: center; }
.ledger-transaction-badge { justify-self: start; padding: 3px 8px; border-radius: 999px; background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); font-size: .68rem; white-space: nowrap; }
.ledger-transaction-badge.is-income { background: color-mix(in srgb, var(--ledger-income) 13%, transparent); color: var(--ledger-income); }
.ledger-transaction-badge.is-expense { background: color-mix(in srgb, var(--ledger-expense) 13%, transparent); color: var(--ledger-expense); }
.ledger-transaction-badge.is-repayment { background: color-mix(in srgb, var(--ledger-repayment) 13%, transparent); color: var(--ledger-repayment); }
.ledger-transaction-badge.is-transfer { background: color-mix(in srgb, var(--ledger-transfer) 11%, transparent); color: var(--ledger-transfer); }
.ledger-transaction-category,
.ledger-transaction-summary { overflow: hidden; color: var(--text-muted); text-overflow: ellipsis; white-space: nowrap; }
.ledger-transaction-summary { color: var(--text-h); }
@container (width < 640px) {
  .ledger-recent-table-head { display: none; }
  .ledger-recent-row {
    grid-template-columns: minmax(0, 1fr) fit-content(56%);
    grid-template-areas: 'summary amount' 'meta balance' 'time balance';
    align-items: baseline;
    gap: 3px 10px;
    padding: 10px 0;
  }
  .ledger-recent-viewport > :first-child > .ledger-recent-row:first-child { border-top: 0; }
  .ledger-transaction-summary { grid-area: summary; font-size: .85rem; font-weight: 700; }
  .ledger-recent-amount { grid-area: amount; font-size: .85rem; }
  .ledger-recent-meta { display: flex; grid-area: meta; align-items: baseline; gap: 4px; min-width: 0; }
  .ledger-recent-meta .ledger-transaction-badge { flex: none; padding: 1px 5px; border-radius: 4px; }
  .ledger-recent-meta .is-repeated { display: none; }
  .ledger-recent-row time { grid-area: time; min-width: 0; overflow-wrap: anywhere; }
  .ledger-recent-balance { grid-area: balance; align-self: start; }
  .ledger-recent-balance-label { display: inline; }
}
.ledger-empty-copy { margin: 34px 0; color: var(--text-muted); font-size: .82rem; text-align: center; }
.ledger-detail-side-column { height: 100%; grid-template-rows: auto minmax(0, 1fr); }
.ledger-account-info,
.ledger-detail-note { padding: 18px 20px; }
.ledger-side-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
.ledger-account-info dl { display: grid; gap: 0; margin: 0; }
.ledger-account-info dl div { display: flex; justify-content: space-between; gap: 18px; min-width: 0; padding: 8px 0; border-bottom: 1px solid color-mix(in srgb, var(--border) 78%, transparent); font-size: .78rem; }
.ledger-account-info dl div:last-child { border-bottom: 0; }
.ledger-account-info dt { color: var(--text-muted); }
.ledger-account-info dd { overflow: hidden; margin: 0; color: var(--text-h); text-align: right; text-overflow: ellipsis; white-space: nowrap; }
.ledger-detail-note { min-height: 0; }
.ledger-detail-note p { margin: 0; color: var(--text-muted); font-size: .82rem; line-height: 1.6; white-space: pre-wrap; }
.is-positive { color: var(--nuvyn-positive) !important; }
.is-negative { color: var(--nuvyn-negative) !important; }
@media (max-width: 1120px) {
  .ledger-detail-hero { grid-template-columns: minmax(270px, 1fr) minmax(180px, .75fr); }
}
@media (max-width: 900px) {
  .ledger-detail-header { grid-template-columns: 1fr; align-items: stretch; gap: 16px; }
  .ledger-detail-header-actions { justify-content: flex-start; }
  .ledger-metric-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ledger-detail-grid { grid-template-columns: 1fr; }
  .ledger-detail-side-column { height: auto; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: auto; }
  .ledger-account-info { grid-row: span 2; }
}
@media (max-width: 680px) {
  .ledger-account-page { padding: 20px 16px 48px; }
  .ledger-result-state { min-height: calc(100vh - var(--navbar-h, 52px) - 68px); }
  .ledger-detail-header .ledger-detail-account-icon { width: 68px; height: 68px; }
  .ledger-detail-header .ledger-account-identity-copy h1 { font-size: 1.5rem; }
  .ledger-detail-header-actions > * { flex: 1 1 120px; }
  .ledger-detail-header-actions :deep(.ledger-action-trigger) {
    flex: 1 1 120px;
    min-width: 0;
  }
  .ledger-detail-header-actions :deep(.ledger-action-trigger .ledger-danger-button) { width: 100%; }
  .ledger-metric-grid { gap: 8px; }
  .ledger-detail-hero { grid-template-columns: 1fr; gap: 20px; padding: 18px; }
  .ledger-account-identity { grid-template-columns: auto minmax(0, 1fr); }
  .ledger-account-identity > .ledger-card-number { grid-column: 2; min-height: 0; margin-top: -8px; padding-left: 0; border-left: 0; }
  .ledger-account-hero-balance { padding: 17px 0 0; border-top: 1px solid var(--border); border-right: 0; border-left: 0; }
  .ledger-page-actions { justify-content: flex-start; }
  .ledger-metric-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ledger-metric-item { display: grid; grid-template-columns: auto minmax(0, 1fr); justify-content: start; gap: 7px; padding: 12px; }
  .ledger-metric-item > div { display: contents; }
  .ledger-metric-item > div > span { white-space: normal; }
  .ledger-metric-item strong { grid-column: 1 / -1; }
  .ledger-metric-icon { width: 28px; height: 28px; border-radius: 8px; font-size: 1rem; }
  .ledger-metric-item:nth-child(3) { border-left: 0; border-top: 1px solid var(--border); }
  .ledger-metric-item:nth-child(4) { border-top: 1px solid var(--border); }
  .ledger-trend-range { width: min(120px, 100%); }
  .ledger-balance-trend,
  .ledger-recent-transactions,
  .ledger-account-info,
  .ledger-detail-note { padding: 16px 14px; }
  .ledger-detail-side-column { grid-template-columns: 1fr; }
  .ledger-account-info { grid-row: auto; }
  .ledger-detail-note { min-height: 190px; }
}
@media (min-width: 601px) and (max-width: 1199px) {
  .ledger-detail-header { display: flex; flex-wrap: wrap; align-items: center; gap: 16px 24px; }
  .ledger-detail-header .ledger-account-identity { flex: 1 1 320px; }
  .ledger-detail-header-actions { flex: 0 0 auto; flex-wrap: nowrap; justify-content: flex-end; }
  .ledger-detail-header-actions > *,
  .ledger-detail-header-actions :deep(.ledger-action-trigger) { flex: 0 0 auto; }
  .ledger-detail-grid { grid-template-columns: minmax(0, 1fr); }
  .ledger-detail-side-column { height: auto; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto; }
  .ledger-account-info { grid-row: auto; }
  .ledger-detail-note { min-height: 0; }
}
@media (max-width: 440px) {
  .ledger-detail-title-row { align-items: flex-start; flex-direction: column; gap: 7px; }
  .ledger-detail-account-icon { width: 68px; height: 68px; }
  .ledger-metric-item strong { font-size: .95rem; }
}
</style>
