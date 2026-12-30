<script setup lang="ts">
import { ledgerTransactionName, ledgerTransferName, ledgerTransferAccountFlow } from '../../shared/ledgerTransactionText'
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import {
  NAlert,
  NButton,
  NCard,
  NDataTable,
  NDropdown,
  NEmpty,
  NForm,
  NIcon,
  NInput,
  NNumberAnimation,
  NPagination,
  NResult,
  NSelect,
  NSpin,
  type DataTableColumns,
  type DataTableSortOrder,
  type DataTableSortState,
  type DropdownOption,
  type SelectGroupOption,
  type SelectOption,
} from 'naive-ui'
import { ArrowsSort, ArrowsVertical, Calendar, Check, ChevronLeft, ChevronRight, Search, Tag, Wallet } from '@vicons/tabler'
import { Temporal } from '@js-temporal/polyfill'
import { useRoute, useRouter } from 'vue-router'
import type {
  LedgerCategoryDto,
  LedgerTransactionDto,
  LedgerTransferKind,
  LedgerTransactionFilterType,
  LedgerTransactionQuery,
} from '../../shared/ledgerProtocol'
import { ledgerTransactionContributesToStatistics } from '../../shared/ledgerAnalytics'
import LedgerTransactionDetailSheet from '../components/ledger/LedgerTransactionDetailSheet.vue'
import LedgerPendingCreateGate from '../components/ledger/LedgerPendingCreateGate.vue'
import LedgerBookkeepingDialog from '../components/ledger/LedgerBookkeepingDialog.vue'
import LedgerTransactionSheet from '../components/ledger/LedgerTransactionSheet.vue'
import { getLedgerTransaction } from '../features/ledger/api'
import { ledgerErrorMessage, ledgerWorkspaceReadErrorMessage } from '../features/ledger/ledgerErrors'
import { formatLedgerDateTime, formatLedgerTransactionDateTime, instantFromLedgerDate } from '../features/ledger/time'
import { ledgerTransactionDisplayMinor, ledgerTransactionPresentationKind } from '../features/ledger/presentation'
import { transactionTypeIcon } from '../features/ledger/transactionTypeIcon'
import { ledgerTransactionQueryKey, useLedgerStore } from '../features/ledger/ledgerStore'
import { useLedgerTransactionSheets } from '../features/ledger/useLedgerTransactionSheets'
import { registerFinanceCalendarNavigationGuard } from '../features/ledger/registerFinanceCalendarNavigationGuard'
import { useToast } from '../composables/useToast'
import { usePagePullRefresh } from '../composables/usePagePullRefresh'
import PagePullRefreshIndicator from '../components/PagePullRefreshIndicator.vue'
import { ledgerSelectNodeProps } from '../features/ledger/naiveControls'
import LedgerDatePicker from '../components/ledger/LedgerDatePicker.vue'
import LedgerModuleEyebrow from '../components/ledger/LedgerModuleEyebrow.vue'
import LedgerAnimatedMoney from '../components/ledger/LedgerAnimatedMoney.vue'
import { ledgerAccountSelectOptions, renderLedgerAccountLabel, renderLedgerCategoryLabel } from '../components/ledger/ledgerSelectRenderers'

const store = useLedgerStore()
const toast = useToast()
const route = useRoute()
const router = useRouter()
const transactionSheetRef = ref<InstanceType<typeof LedgerTransactionSheet> | null>(null)
const transactionDetailRef = ref<InstanceType<typeof LedgerTransactionDetailSheet> | null>(null)
const desktopTableFlexHeight = useMediaQuery('(min-width: 651px)')
const phoneLayout = useMediaQuery('(max-width: 600px)')
const phoneAccountMenuProps = { class: 'ledger-phone-account-menu ledger-scroll-scope', style: { width: 'min(280px, calc(100vw - 64px))' } }
const compactTableScroll = useMediaQuery('(max-width: 720px)')
const tabletTable = useMediaQuery('(min-width: 601px) and (max-width: 1199px)')
const paginationPageSlot = computed(() => compactTableScroll.value ? 5 : 7)
const {
  transactionSheetOpen, detailOpen, selectedTransaction, prefill, handoffPending,
  bookkeepingDraft, bookkeepingOpen, closeBookkeeping, finishBookkeeping,
  openTransactionSheet, closeTransactionSheet, inspectTransaction: inspect, repeatTransaction,
  finishTransactionDetailLeave, resetTransactionSheets,
} = useLedgerTransactionSheets(() => !phoneSortOpen.value)

async function allowFinanceCalendarNavigation(): Promise<boolean> {
  closeBookkeeping(false)
  if (transactionSheetOpen.value) {
    await transactionSheetRef.value?.requestClose()
    if (transactionSheetOpen.value) return false
  }
  if (detailOpen.value) {
    await transactionDetailRef.value?.requestClose()
    if (detailOpen.value) return false
  }
  contextMenuOpen.value = false
  phoneSortOpen.value = false
  return true
}

registerFinanceCalendarNavigationGuard(allowFinanceCalendarNavigation)
const filterType = ref<LedgerTransactionFilterType | 'all'>('all')
const filterAccountId = ref('')
const filterCategoryId = ref('')
const filterFrom = ref('')
const filterTo = ref('')
const filterSearch = ref('')
type DatePreset = 'all' | 'today' | 'week' | 'month' | 'year' | 'custom'
const filterDatePreset = ref<DatePreset>('all')
const searchPending = ref(false)
const tablePage = ref(1)
const selectedPageSize = ref<number | null>(null)
const tablePageSize = computed(() => selectedPageSize.value ?? (phoneLayout.value ? 10 : 25))
type TransactionTableSortKey = 'time' | 'amount'
type TransactionTableSortDirection = 'asc' | 'desc'
const transactionSortKey = ref<TransactionTableSortKey>('time')
const transactionSortDirection = ref<TransactionTableSortDirection>('desc')
const phoneSortOpen = ref(false)
const phoneSortValue = computed(() => `${transactionSortKey.value}-${transactionSortDirection.value}`)
const phoneSortOptions: DropdownOption[] = [
  { key: 'time-desc', label: '时间从新到旧' },
  { key: 'time-asc', label: '时间从旧到新' },
  { key: 'amount-desc', label: '金额从高到低' },
  { key: 'amount-asc', label: '金额从低到高' },
]

type TransactionContextMenuAction = 'view' | 'exclude' | 'restore'
const contextMenuOpen = ref(false)
const contextMenuTransaction = ref<LedgerTransactionDto | null>(null)
const contextMenuPosition = ref({ left: 0, top: 0 })
const contextMenuPending = ref(false)
const contextMenuElement = ref<HTMLElement | null>(null)
const contextMenuItemElements = ref<HTMLElement[]>([])
let contextMenuSource: HTMLElement | null = null
let contextMenuSourceTestId: string | null = null
let contextMenuGeneration = 0

const contextMenuItems = computed<readonly { action: TransactionContextMenuAction; label: string }[]>(() => {
  const transaction = contextMenuTransaction.value
  if (!transaction) return []
  return [
    { action: 'view', label: '查看详情' },
    ...(ledgerTransactionContributesToStatistics(transaction)
      ? [{
          action: transaction.excludedFromStatistics ? 'restore' as const : 'exclude' as const,
          label: transaction.excludedFromStatistics ? '恢复计入统计' : '不计入统计',
        }]
      : []),
  ]
})

const standardTypeOptions: SelectOption[] = [
  { value: 'all', label: '全部' },
  { value: 'income', label: '收入' },
  { value: 'expense', label: '支出' },
  { value: 'transfer', label: '转账' },
]
function isBudgetType(type: unknown): type is 'budget-expense' | 'budget-excluded' {
  return type === 'budget-expense' || type === 'budget-excluded'
}
watch([filterFrom, filterTo], ([from, to]) => {
  if (isBudgetType(filterType.value) && (!from || !to)) filterType.value = 'expense'
})
const datePresetOptions: SelectOption[] = [
  { value: 'all', label: '全部日期' },
  { value: 'today', label: '今天' },
  { value: 'week', label: '本周' },
  { value: 'month', label: '本月' },
  { value: 'year', label: '今年' },
  { value: 'custom', label: '自定义' },
]
const pageSizeOptions = [
  { value: 5, label: '5 / 页' },
  { value: 10, label: '10 / 页' },
  { value: 25, label: '25 / 页' },
  { value: 50, label: '50 / 页' },
  { value: 100, label: '100 / 页' },
]
const accountOptions = computed<Array<SelectOption | SelectGroupOption>>(() => [
  { value: '', label: '全部账户' },
  ...ledgerAccountSelectOptions(store.accounts.value),
])
const categoryOptions = computed<SelectOption[]>(() => [
  { value: '', label: '全部分类' },
  ...store.categories.value.map((category) => ({
    value: category.id,
    label: categoryLabel(category),
  })),
])

const workspaceState = store.workspaceState
const historyAvailable = computed(() => workspaceState.value === 'READY'
  || workspaceState.value === 'NO_ACTIVE_ACCOUNT' || workspaceState.value === 'FIRST_ACCOUNT_REQUIRED')
const currentQuery = computed(() => {
  try {
    return buildQuery()
  } catch {
    return null
  }
})
const queryMatches = computed(() => currentQuery.value !== null
  && ledgerTransactionQueryKey(currentQuery.value) === ledgerTransactionQueryKey(store.transactionQuery.value))
const loading = computed(() => workspaceState.value === 'BOOTSTRAPPING' || searchPending.value || store.transactionsLoading.value)
const page = computed(() => queryMatches.value ? store.transactions.value : null)
const filterError = computed(() => {
  if (!currentQuery.value) return '请选择有效的日期范围。'
  if (!searchPending.value && queryMatches.value && store.transactionsError.value) {
    return ledgerErrorMessage(store.transactionsError.value, '交易列表暂时无法加载。')
  }
  return ''
})
const transactions = computed(() => page.value?.transactions ?? [])
const transactionTotal = computed(() => page.value?.page.total ?? transactions.value.length)
const tablePageCount = computed(() => Math.max(1, Math.ceil(transactionTotal.value / tablePageSize.value)))
const visibleTransactions = computed(() => [...transactions.value])
const hasFilters = computed(() => filterType.value !== 'all' || Boolean(filterAccountId.value || filterCategoryId.value || filterFrom.value || filterTo.value || filterSearch.value.trim()))
const resultSummary = computed(() => ({
  incomeMinor: page.value?.page.incomeMinor ?? transactions.value
    .filter((transaction) => transaction.type === 'income')
    .reduce((total, transaction) => total + transaction.amountMinor, 0),
  expenseMinor: page.value?.page.expenseMinor ?? transactions.value
    .filter((transaction) => transaction.type === 'expense')
    .reduce((total, transaction) => total + transaction.amountMinor, 0),
  repaymentMinor: page.value?.page.repaymentMinor ?? transactions.value
    .filter((transaction) => ledgerTransactionPresentationKind(transaction) === 'repayment')
    .reduce((total, transaction) => total + transaction.amountMinor, 0),
}))
const statisticsExcludedCount = computed(() => page.value?.page.statisticsExcludedCount ?? 0)

function resolveContextMenuElement(value: unknown): HTMLElement | null {
  if (value instanceof HTMLElement) return value
  if (!value || typeof value !== 'object') return null
  const root = (value as { $el?: unknown }).$el
  return root instanceof HTMLElement ? root : null
}

function setContextMenuElement(value: unknown): void {
  contextMenuElement.value = resolveContextMenuElement(value)
}

function setContextMenuItemElement(value: unknown, index: number): void {
  const element = resolveContextMenuElement(value)
  if (element) contextMenuItemElements.value[index] = element
  else delete contextMenuItemElements.value[index]
}

function positionContextMenu(): void {
  const element = contextMenuElement.value
  if (!element) return
  const margin = 8
  const rect = element.getBoundingClientRect()
  contextMenuPosition.value = {
    left: Math.max(margin, Math.min(contextMenuPosition.value.left, window.innerWidth - margin - rect.width)),
    top: Math.max(margin, Math.min(contextMenuPosition.value.top, window.innerHeight - margin - rect.height)),
  }
}

function focusContextMenuItem(index: number): void {
  contextMenuItemElements.value[index]?.focus()
}

function firstContextMenuItem(): void {
  focusContextMenuItem(0)
}

function closeContextMenu(restoreFocus = false): void {
  contextMenuGeneration += 1
  const source = contextMenuSource
  const sourceTestId = contextMenuSourceTestId
  contextMenuOpen.value = false
  contextMenuTransaction.value = null
  contextMenuItemElements.value = []
  contextMenuPending.value = false
  contextMenuSource = null
  contextMenuSourceTestId = null
  removeContextMenuListeners()
  if (restoreFocus) {
    void nextTick(() => {
      const target = source && source.isConnected
        ? source
        : sourceTestId === null
          ? null
          : Array.from(document.querySelectorAll<HTMLElement>('.ledger-transaction-row'))
            .find((row) => row.dataset.testid === sourceTestId) ?? null
      target?.focus()
    })
  }
}

function removeContextMenuListeners(): void {
  document.removeEventListener('pointerdown', onContextMenuOutsidePointerDown, true)
  document.removeEventListener('keydown', onContextMenuKeydown)
  window.removeEventListener('resize', closeContextMenuWithoutFocus)
  window.removeEventListener('scroll', closeContextMenuWithoutFocus, true)
}

function addContextMenuListeners(): void {
  document.addEventListener('pointerdown', onContextMenuOutsidePointerDown, true)
  document.addEventListener('keydown', onContextMenuKeydown)
  window.addEventListener('resize', closeContextMenuWithoutFocus)
  window.addEventListener('scroll', closeContextMenuWithoutFocus, true)
}

function closeContextMenuWithoutFocus(): void {
  closeContextMenu(false)
}

function openContextMenu(
  transaction: LedgerTransactionDto,
  x: number,
  y: number,
  source: HTMLElement,
): void {
  const generation = ++contextMenuGeneration
  removeContextMenuListeners()
  contextMenuTransaction.value = transaction
  contextMenuSource = source
  contextMenuSourceTestId = source.dataset.testid ?? null
  contextMenuPosition.value = { left: x, top: y }
  contextMenuOpen.value = true
  void nextTick(() => {
    if (generation !== contextMenuGeneration || !contextMenuOpen.value) return
    positionContextMenu()
    firstContextMenuItem()
    addContextMenuListeners()
  })
}

function onContextMenuOutsidePointerDown(event: PointerEvent): void {
  if (!contextMenuElement.value?.contains(event.target as Node)) closeContextMenu(false)
}

function moveContextMenuFocus(direction: 1 | -1): void {
  const length = contextMenuItems.value.length
  if (length === 0) return
  const activeIndex = contextMenuItemElements.value.findIndex((element) => element === document.activeElement)
  const nextIndex = (Math.max(0, activeIndex) + direction + length) % length
  focusContextMenuItem(nextIndex)
}

function onContextMenuKeydown(event: KeyboardEvent): void {
  if (!contextMenuOpen.value) return
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    closeContextMenu(true)
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    moveContextMenuFocus(event.key === 'ArrowDown' ? 1 : -1)
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    focusContextMenuItem(event.key === 'Home' ? 0 : contextMenuItems.value.length - 1)
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const activeIndex = contextMenuItemElements.value.findIndex((element) => element === document.activeElement)
    const item = contextMenuItems.value[activeIndex]
    if (item) void activateContextMenuAction(item.action)
  }
}

async function activateContextMenuAction(action: TransactionContextMenuAction): Promise<void> {
  const transaction = contextMenuTransaction.value
  if (!transaction || contextMenuPending.value) return
  if (action === 'view') {
    closeContextMenu(false)
    inspect(transaction)
    return
  }
  if (!ledgerTransactionContributesToStatistics(transaction)) return
  contextMenuPending.value = true
  const excluded = action === 'exclude'
  closeContextMenu(true)
  try {
    await store.setTransactionStatisticsExcluded(transaction.id, excluded)
    toast.success(excluded ? '已设为不计入统计' : '已恢复计入统计')
  } catch (cause) {
    toast.error(ledgerErrorMessage(cause, excluded ? '交易没有排除，请刷新后重试。' : '交易没有恢复统计，请刷新后重试。'))
  } finally {
    contextMenuPending.value = false
  }
}

function queryValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function initializeFiltersFromRoute(): void {
  filterAccountId.value = queryValue(route.query.accountId)
  filterCategoryId.value = queryValue(route.query.categoryId)
  const type = queryValue(route.query.type)
  if (type === 'income' || type === 'expense' || type === 'transfer' || type === 'all' || (isBudgetType(type) && route.query.from && route.query.to)) {
    filterType.value = type
  }
  filterFrom.value = queryValue(route.query.from)
  filterTo.value = queryValue(route.query.to)
  filterSearch.value = queryValue(route.query.search)
  if (filterFrom.value || filterTo.value) filterDatePreset.value = 'custom'
}

const pullAvailable = computed(() => (
  historyAvailable.value && !loading.value
  && !transactionSheetOpen.value && !detailOpen.value && !handoffPending.value
  && !contextMenuOpen.value && !store.recoveryGateVisible.value
))
const {
  root: pullRoot, distance: pullDistance, refreshing: pullRefreshing,
  armed: pullArmed, offset: pullOffset, indicatorTop: pullIndicatorTop,
} = usePagePullRefresh(pullAvailable)
// The template ref is consumed by Vue's runtime and has no script-side reads.
void pullRoot

onMounted(async () => {
  document.body.classList.add('ledger-transactions-mode')
  document.documentElement.classList.add('ledger-transactions-mode')
  initializeFiltersFromRoute()
  await bootstrapHistory()
})

watch([() => route.query.type, () => route.query.from, () => route.query.to], ([type]) => {
  if (!isBudgetType(type) || !historyAvailable.value) return
  initializeFiltersFromRoute()
  void loadTransactions()
})

watch([() => route.query.transactionId, historyAvailable], async ([value, ready], _, onCleanup) => {
  if (!ready || typeof value !== 'string' || !value) return
  const active = new AbortController()
  onCleanup(() => active.abort())
  try {
    const transaction = await getLedgerTransaction(value, active.signal)
    if (!active.signal.aborted) {
      if (transaction.deletedAt === null) inspect(transaction)
      else toast.error('找不到这笔交易。')
    }
  } catch (cause) {
    if (!active.signal.aborted) toast.error(ledgerErrorMessage(cause, '无法打开这笔交易。'))
  } finally {
    if (!active.signal.aborted && route.name === 'ledger-transactions' && route.query.transactionId === value) {
      const { transactionId: _, ...query } = route.query
      await router.replace({ name: 'ledger-transactions', query, hash: route.hash }).catch(() => undefined)
    }
  }
}, { immediate: true })

async function bootstrapHistory(): Promise<void> {
  await store.bootstrap()
  if (historyAvailable.value) await loadTransactions(tablePage.value)
}

function accountName(id: string): string {
  return store.accounts.value.find((account) => account.id === id)?.name ?? '未知账户'
}

function categoryName(id: string): string {
  return store.categories.value.find((category) => category.id === id)?.name ?? '未知分类'
}

function categoryLabel(category: LedgerCategoryDto): string {
  return `${category.name}${category.archivedAt !== null ? '（已归档）' : ''}`
}

function renderAccountLabel(option: SelectOption | SelectGroupOption) {
  return renderLedgerAccountLabel(option, store.accounts.value)
}

function renderCategoryLabel(option: SelectOption) {
  return renderLedgerCategoryLabel(option, store.categories.value)
}

function selectFilterType(type: LedgerTransactionFilterType | 'all'): void {
  filterType.value = type
  void applyFilters()
}

function refreshAfterFilterChange(): void {
  void applyFilters()
}

function ledgerTodayDate(): string {
  return store.overview.value?.context.todayDate
    ?? Temporal.Now.zonedDateTimeISO(store.settings.value?.timezone ?? 'UTC').toPlainDate().toString()
}

function selectDatePreset(value: string | number | null): void {
  if (typeof value !== 'string') return
  const preset = value as DatePreset
  filterDatePreset.value = preset
  if (preset === 'custom') {
    if (filterFrom.value || filterTo.value) void applyFilters()
    return
  }
  if (preset === 'all') {
    filterFrom.value = ''
    filterTo.value = ''
    void applyFilters()
    return
  }
  const today = Temporal.PlainDate.from(ledgerTodayDate())
  const from = preset === 'today'
    ? today
    : preset === 'week'
      ? today.subtract({ days: today.dayOfWeek - 1 })
      : preset === 'month'
        ? today.with({ day: 1 })
        : today.with({ month: 1, day: 1 })
  filterFrom.value = from.toString()
  filterTo.value = today.toString()
  void applyFilters()
}

function typeLabel(type: string, transferKind?: LedgerTransferKind): string {
  if (type === 'income') return '收入'
  if (type === 'expense') return '支出'
  if (type === 'transfer') return ledgerTransferName(transferKind)
  return '余额调整'
}

function transactionTitle(transaction: LedgerTransactionDto): string {
  return ledgerTransactionName(transaction.type, transaction.type === 'adjustment' ? undefined : transaction.payee,
    transaction.type === 'income' || transaction.type === 'expense' ? categoryName(transaction.categoryId) : '',
    transaction.type === 'transfer' ? transaction.transferKind : undefined)
}

function transactionCategory(transaction: LedgerTransactionDto): string {
  if (transaction.type === 'income' || transaction.type === 'expense') return categoryName(transaction.categoryId)
  if (transaction.type === 'transfer') return ledgerTransferName(transaction.transferKind)
  return '余额调整'
}

function transactionAccount(transaction: LedgerTransactionDto): string {
  if (transaction.type === 'income' || transaction.type === 'expense') return accountName(transaction.accountId)
  if (transaction.type === 'transfer') return ledgerTransferAccountFlow(accountName(transaction.fromAccountId), accountName(transaction.toAccountId))
  return accountName(transaction.accountId)
}

function tableAmount(transaction: LedgerTransactionDto): number {
  return transaction.budgetExpenseMinor === undefined ? ledgerTransactionDisplayMinor(transaction) : -transaction.budgetExpenseMinor
}

function amountKind(transaction: LedgerTransactionDto): string {
  return transaction.budgetExpenseMinor === undefined
    ? presentationKind(transaction)
    : transaction.budgetExpenseMinor < 0 ? 'income' : 'expense'
}

function presentationKind(transaction: LedgerTransactionDto): string {
  return ledgerTransactionPresentationKind(transaction)
}

let searchTimer: ReturnType<typeof setTimeout> | undefined

function cancelSearch(): void {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = undefined
  searchPending.value = false
}

function scheduleSearch(): void {
  cancelSearch()
  searchPending.value = true
  searchTimer = setTimeout(() => {
    searchTimer = undefined
    void applyFilters()
  }, 300)
}

function formatTransactionTableTime(instantMs: number): string {
  const formatted = formatLedgerTransactionDateTime(instantMs, store.settings.value?.timezone ?? 'UTC')
  return tabletTable.value ? formatted.slice(0, 10) : formatted
}

function tableSortOrder(key: TransactionTableSortKey): DataTableSortOrder {
  if (transactionSortKey.value !== key) return false
  return transactionSortDirection.value === 'asc' ? 'ascend' : 'descend'
}

function nextTableSortOrder(order: DataTableSortOrder): DataTableSortOrder {
  return order === 'ascend' ? 'descend' : 'ascend'
}

function changeTableSort(sorter: DataTableSortState | DataTableSortState[] | null): void {
  const next = Array.isArray(sorter) ? sorter[0] : sorter
  const nextKey = next?.columnKey === 'amount' || next?.columnKey === 'time'
    ? next.columnKey
    : 'time'
  const nextDirection: TransactionTableSortDirection = next?.order === 'ascend' ? 'asc' : 'desc'
  if (nextKey === transactionSortKey.value && nextDirection === transactionSortDirection.value) return
  transactionSortKey.value = nextKey
  transactionSortDirection.value = nextDirection
  void loadTransactions(1)
}

function changePhoneSort(value: string): void {
  changeTableSort({
    columnKey: value.startsWith('amount-') ? 'amount' : 'time',
    order: value.endsWith('-asc') ? 'ascend' : 'descend',
    sorter: true,
  })
}

function phoneTransactionTitle(transaction: LedgerTransactionDto): string {
  return transaction.type === 'adjustment' ? accountName(transaction.accountId) : transactionTitle(transaction)
}

function phoneTransactionTime(transaction: LedgerTransactionDto): string {
  return formatLedgerTransactionDateTime(transaction.occurredAt, store.settings.value?.timezone ?? 'UTC')
}

function buildQuery(pageNumber = tablePage.value): LedgerTransactionQuery {
  const timezone = store.settings.value?.timezone ?? 'UTC'
  const offset = (pageNumber - 1) * tablePageSize.value
  return {
    type: isBudgetType(filterType.value) && (!filterFrom.value || !filterTo.value) ? 'expense' : filterType.value,
    limit: tablePageSize.value,
    ...(offset > 0 ? { offset } : {}),
    ...(filterAccountId.value ? { accountId: filterAccountId.value } : {}),
    ...(filterCategoryId.value ? { categoryId: filterCategoryId.value } : {}),
    ...(filterFrom.value ? { from: instantFromLedgerDate(filterFrom.value, timezone, 'start') } : {}),
    ...(filterTo.value ? { to: instantFromLedgerDate(filterTo.value, timezone, 'end') } : {}),
    ...(filterSearch.value.trim() ? { search: filterSearch.value.trim() } : {}),
    ...(transactionSortKey.value !== 'time' || transactionSortDirection.value !== 'desc'
      ? {
          sortBy: transactionSortKey.value === 'amount' ? 'amount' as const : 'occurredAt' as const,
          sortDirection: transactionSortDirection.value,
        }
      : {}),
  }
}

async function loadTransactions(targetPage = 1): Promise<void> {
  cancelSearch()
  if (!historyAvailable.value) return
  tablePage.value = targetPage
  if (currentQuery.value) await store.refreshTransactions(currentQuery.value)
}

async function applyFilters(): Promise<void> {
  await loadTransactions()
}

async function clearFilters(): Promise<void> {
  filterType.value = 'all'
  filterAccountId.value = ''
  filterCategoryId.value = ''
  filterFrom.value = ''
  filterTo.value = ''
  filterSearch.value = ''
  filterDatePreset.value = 'all'
  await loadTransactions()
}

async function changeTablePage(nextPage: number): Promise<void> {
  const targetPage = Math.max(1, Math.min(nextPage, tablePageCount.value))
  if (targetPage !== tablePage.value && !loading.value) await loadTransactions(targetPage)
}

function changePageSize(value: string | number | null): void {
  if (typeof value !== 'number' || value === tablePageSize.value) return
  selectedPageSize.value = value
}

async function reconcilePageAfterMutation(): Promise<void> {
  const total = page.value?.page.total
  if (total === undefined) return
  const maxPage = Math.max(1, Math.ceil(total / tablePageSize.value))
  if (tablePage.value > maxPage) await loadTransactions(maxPage)
}

watch(tablePageSize, () => loadTransactions())

watch(
  [currentQuery, page],
  () => {
    if (contextMenuOpen.value) closeContextMenu(false)
  },
)

onBeforeUnmount(() => {
  closeContextMenu(false)
  document.body.classList.remove('ledger-transactions-mode')
  document.documentElement.classList.remove('ledger-transactions-mode')
  cancelSearch()
})

async function onTransactionUpdated(transaction: LedgerTransactionDto): Promise<void> {
  selectedTransaction.value = transaction
  await reconcilePageAfterMutation()
}

async function onTransactionDeleted(): Promise<void> {
  await reconcilePageAfterMutation()
}

function onRecoveryResolved(): void {
  resetTransactionSheets()
}

function transactionRowElement(event: Event): HTMLElement {
  const target = event.target
  if (target instanceof Element) {
    const row = target.closest('.ledger-transaction-row')
    if (row instanceof HTMLElement) return row
  }
  if (event.currentTarget instanceof HTMLElement) return event.currentTarget
  return document.body
}

function transactionRowProps(transaction: LedgerTransactionDto) {
  return {
    class: transaction.excludedFromStatistics && transaction.budgetExpenseMinor === undefined
      ? 'ledger-transaction-row is-statistics-excluded'
      : 'ledger-transaction-row',
    'data-testid': `ledger-transaction-row-${transaction.id}`,
    tabindex: 0,
    'aria-haspopup': 'menu' as const,
    onClick: () => inspect(transaction),
    onContextmenu: (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      openContextMenu(transaction, event.clientX, event.clientY, transactionRowElement(event))
    },
    onKeydown: (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        inspect(transaction)
      } else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
        event.preventDefault()
        const source = transactionRowElement(event)
        const rect = source.getBoundingClientRect()
        openContextMenu(transaction, rect.left + 12, rect.bottom - 2, source)
      }
    },
  }
}

const transactionColumns = computed<DataTableColumns<LedgerTransactionDto>>(() => [
  {
    key: 'transaction',
    title: '交易对象',
    width: 210,
    render: (transaction) => h('span', { class: 'ledger-table-primary' }, [
      h('strong', { title: transactionTitle(transaction) }, transactionTitle(transaction)),
    ]),
  },
  {
    key: 'type',
    title: '类型',
    width: 100,
    align: 'center',
    titleAlign: 'center',
    render: (transaction) => h('span', { class: ['ledger-transaction-type', `is-${presentationKind(transaction)}`] }, [
      h(NIcon, { size: 14, 'aria-hidden': 'true' }, { default: () => h(transactionTypeIcon(presentationKind(transaction))) }),
      ` ${typeLabel(transaction.type, transaction.type === 'transfer' ? transaction.transferKind : undefined)}`,
    ]),
  },
  {
    key: 'category',
    title: '分类',
    width: 95,
    render: (transaction) => h('span', { class: 'ledger-transaction-category', title: transactionCategory(transaction) }, transactionCategory(transaction)),
  },
  {
    key: 'account',
    title: '账户',
    width: 165,
    render: (transaction) => h('span', { class: 'ledger-transaction-account', title: transactionAccount(transaction) }, transactionAccount(transaction)),
  },
  {
    key: 'note',
    title: '备注',
    width: 200,
    render: (transaction) => {
      const detail = transaction.note
      return h('span', { class: 'ledger-transaction-note', title: detail || undefined }, detail || '—')
    },
  },
  {
    key: 'time',
    title: '时间',
    className: 'ledger-transaction-time-column',
    width: 175,
    sorter: true,
    sortOrder: tableSortOrder('time'),
    customNextSortOrder: nextTableSortOrder,
    render: (transaction) => h('span', {
      class: 'ledger-transaction-date',
      title: formatLedgerDateTime(transaction.occurredAt, store.settings.value?.timezone ?? 'UTC'),
    }, formatTransactionTableTime(transaction.occurredAt)),
  },
  {
    key: 'amount',
    title: '金额',
    className: 'ledger-transaction-amount-column',
    width: 145,
    align: 'right',
    sorter: true,
    sortOrder: tableSortOrder('amount'),
    customNextSortOrder: nextTableSortOrder,
    render: (transaction) => {
      return h('strong', { class: ['ledger-transaction-amount', `is-${amountKind(transaction)}`] }, [
        h(LedgerAnimatedMoney, {
          minor: tableAmount(transaction),
          currency: store.settings.value?.baseCurrency ?? 'CNY',
          signed: transaction.type !== 'transfer' || transaction.budgetExpenseMinor !== undefined,
          animateOnMount: false,
          animateOnChange: false,
        }),
      ])
    },
  },
])
const visibleTransactionColumns = computed(() => {
  if (!tabletTable.value) return transactionColumns.value
  const widths: Record<string, number | string | undefined> = {
    transaction: undefined, type: 90, account: '20%', time: 110, amount: 140,
  }
  return transactionColumns.value
    .filter((column) => !('key' in column) || (column.key !== 'category' && column.key !== 'note'))
    .map((column) => 'key' in column ? { ...column, width: widths[String(column.key)] } : column)
})
</script>

<template>
  <main
    ref="pullRoot"
    class="ledger-page ledger-transactions-page page-pull-refresh-root"
    :class="{ 'is-pulling-refresh': pullDistance > 0 && !pullRefreshing }"
    :style="{ '--pull-offset': pullOffset }"
    data-testid="ledger-transactions-page"
  >
    <PagePullRefreshIndicator
      :distance="pullDistance"
      :refreshing="pullRefreshing"
      :armed="pullArmed"
      :offset="pullOffset"
      :top="pullIndicatorTop"
    />
    <header class="ledger-transactions-header">
      <div>
        <LedgerModuleEyebrow />
        <h1>交易记录</h1>
        <p>查看所有收入、支出和账户间转账。</p>
      </div>
      <div class="ledger-transactions-header-actions">
        <div
          class="ledger-header-date-range"
          :class="{ 'is-visible': filterDatePreset === 'custom' }"
          :aria-hidden="filterDatePreset === 'custom' ? 'false' : 'true'"
        >
          <LedgerDatePicker v-model="filterFrom" label="从日期" test-id="ledger-filter-from" size="small" placeholder="开始日期" @update:model-value="refreshAfterFilterChange" />
          <span aria-hidden="true">至</span>
          <LedgerDatePicker v-model="filterTo" label="到日期" test-id="ledger-filter-to" size="small" placeholder="结束日期" @update:model-value="refreshAfterFilterChange" />
        </div>
        <RouterLink class="ledger-secondary-button" :to="{ name: 'ledger' }" data-testid="ledger-transactions-overview-button">返回总览</RouterLink>
        <NButton class="ledger-primary-button" attr-type="button" type="primary" size="small" :bordered="false" :disabled="workspaceState !== 'READY' || loading || store.hasUnresolvedCreate.value || !store.activeAccounts.value.length" data-testid="ledger-transactions-record-button" @click="openTransactionSheet">＋ 记一笔</NButton>
      </div>
    </header>

    <LedgerPendingCreateGate v-if="store.recoveryGateVisible.value" @resolved="onRecoveryResolved" />

    <NCard v-else-if="store.settings.value" class="ledger-filters" :bordered="false" size="small" aria-label="交易筛选">
      <NForm class="ledger-filters-form" size="small" data-testid="ledger-filters-form" @submit.prevent="applyFilters">
        <div class="ledger-filter-bar">
          <div class="ledger-filter-select-grid">
            <div class="ledger-filter-select-card">
              <span class="ledger-filter-icon" aria-hidden="true"><NIcon :size="18"><Wallet /></NIcon></span>
              <div class="ledger-filter-select-copy">
                <span class="ledger-filter-label">账户</span>
                <NSelect
                  v-model:value="filterAccountId"
                  class="ledger-filter-control"
                  size="small"
                  :options="accountOptions"
                  :render-label="renderAccountLabel"
                  :node-props="ledgerSelectNodeProps"
                  :consistent-menu-width="!phoneLayout"
                  :menu-props="phoneLayout ? phoneAccountMenuProps : { class: 'ledger-scroll-scope' }"
                  :input-props="{ id: 'ledger-filter-account', name: 'accountId' }"
                  role="combobox"
                  aria-haspopup="listbox"
                  aria-label="账户"
                  @update:value="refreshAfterFilterChange"
                />
              </div>
            </div>
            <div class="ledger-filter-select-card">
              <span class="ledger-filter-icon" aria-hidden="true"><NIcon :size="18"><Tag /></NIcon></span>
              <div class="ledger-filter-select-copy">
                <span class="ledger-filter-label">分类</span>
                <NSelect :menu-props="{ class: 'ledger-scroll-scope' }" v-model:value="filterCategoryId" class="ledger-filter-control ledger-filter-category-select" size="small" :options="categoryOptions" :render-label="renderCategoryLabel" :node-props="ledgerSelectNodeProps" :input-props="{ id: 'ledger-filter-category', name: 'categoryId' }" role="combobox" aria-haspopup="listbox" aria-label="分类" @update:value="refreshAfterFilterChange" />
              </div>
            </div>
            <div class="ledger-filter-select-card ledger-filter-date-card">
              <span class="ledger-filter-icon" aria-hidden="true"><NIcon :size="18"><Calendar /></NIcon></span>
              <div class="ledger-filter-select-copy">
                <span class="ledger-filter-label">日期</span>
                <NSelect :menu-props="{ class: 'ledger-scroll-scope' }"
                  v-model:value="filterDatePreset"
                  class="ledger-filter-control"
                  size="small"
                  :options="datePresetOptions"
                  :node-props="ledgerSelectNodeProps"
                  :input-props="{ id: 'ledger-filter-date-preset', name: 'datePreset' }"
                  role="combobox"
                  aria-haspopup="listbox"
                  aria-label="日期"
                  @update:value="selectDatePreset"
                />
              </div>
            </div>
          </div>
        </div>
      </NForm>
    </NCard>

    <div v-if="!store.hasUnresolvedCreate.value && workspaceState === 'BOOTSTRAPPING'" class="ledger-transactions-state ledger-loading-state" data-testid="ledger-transactions-loading" role="status"><NSpin size="medium" description="正在加载交易…" /></div>
    <section v-else-if="!store.hasUnresolvedCreate.value && workspaceState === 'RECOVERABLE_ERROR'" class="ledger-transactions-state" role="alert">
      <NResult status="error" title="交易记录暂时无法加载" :description="ledgerWorkspaceReadErrorMessage(store.workspaceError.value)">
        <template #footer><NButton class="ledger-primary-button" attr-type="button" type="primary" size="small" :bordered="false" data-testid="ledger-transactions-retry-bootstrap" @click="bootstrapHistory">重新加载</NButton></template>
      </NResult>
    </section>
    <NEmpty v-else-if="!store.hasUnresolvedCreate.value && workspaceState === 'UNINITIALIZED'" class="ledger-transactions-state ledger-empty-state" data-testid="ledger-transactions-needs-settings" :show-icon="false" description="请先完成账本初始化">
      <template #extra><div class="ledger-state-extra">设置基础货币、时区并创建账户后，交易记录才会出现在这里。</div></template>
    </NEmpty>
    <NCard v-else-if="!store.hasUnresolvedCreate.value && historyAvailable" class="ledger-transaction-history" :bordered="false" size="small" aria-label="交易记录列表">
      <div v-if="!store.activeAccounts.value.length" class="ledger-no-active-account-notice" data-testid="ledger-transactions-no-account" role="status">
        <div>
          <strong>当前没有可用于新增交易的账户。</strong>
          <p>历史记录仍然可以查看；恢复账户或创建新账户后即可继续记账。</p>
        </div>
        <div class="ledger-notice-actions">
          <RouterLink class="ledger-secondary-button" :to="{ name: 'ledger-accounts' }">恢复账户</RouterLink>
          <RouterLink class="ledger-secondary-button" :to="{ name: 'ledger-accounts' }">创建新账户</RouterLink>
        </div>
      </div>
      <div class="ledger-history-tools">
        <div class="ledger-type-switch" role="tablist" aria-label="类型" data-testid="ledger-filter-type-switch">
          <button
            v-for="option in standardTypeOptions"
            :key="String(option.value)"
            type="button"
            :class="['ledger-type-option', { 'is-active': filterType === option.value }]"
            role="tab"
            :aria-selected="filterType === option.value ? 'true' : 'false'"
            :aria-pressed="filterType === option.value ? 'true' : 'false'"
            :data-ledger-filter-type="option.value"
            @click="selectFilterType(option.value as LedgerTransactionFilterType | 'all')"
          >
            <NIcon v-if="option.value !== 'all'" :size="15" aria-hidden="true"><component :is="transactionTypeIcon(String(option.value))" /></NIcon>
            <NIcon v-else :size="15" aria-hidden="true"><ArrowsVertical /></NIcon>
            {{ option.label }}
          </button>
        </div>
        <div class="ledger-search-row">
          <NInput
            v-model:value="filterSearch"
            class="ledger-search-input"
            size="small"
            clearable
            placeholder="搜索交易"
            aria-label="搜索交易"
            :input-props="{ id: 'ledger-filter-search', name: 'search', autocomplete: 'off' }"
            @update:value="scheduleSearch"
            @keyup.enter="applyFilters"
          >
            <template #prefix><NIcon :size="18" aria-hidden="true"><Search /></NIcon></template>
          </NInput>
          <NDropdown
            v-if="phoneLayout"
            v-model:show="phoneSortOpen"
            size="small"
            trigger="click"
            placement="bottom-end"
            :value="phoneSortValue"
            :options="phoneSortOptions"
            :menu-props="() => ({ role: 'menu', 'aria-label': '交易排序' })"
            :node-props="(option) => ({ role: 'menuitemradio', 'aria-checked': option.key === phoneSortValue ? 'true' : 'false' })"
            :render-icon="(option) => option.key === phoneSortValue ? h(NIcon, { 'aria-hidden': 'true' }, () => h(Check)) : null"
            @select="changePhoneSort"
          >
            <NButton
              class="ledger-phone-sort"
              attr-type="button"
              size="small"
              aria-label="交易排序"
              aria-haspopup="menu"
              :aria-expanded="phoneSortOpen"
            >
              <template #icon><NIcon :size="18" aria-hidden="true"><ArrowsSort /></NIcon></template>
            </NButton>
          </NDropdown>
        </div>
        <div v-if="page" class="ledger-history-summary" aria-label="交易汇总">
          <span>收入 <strong class="is-income"><LedgerAnimatedMoney :minor="resultSummary.incomeMinor" :currency="store.settings.value?.baseCurrency ?? 'CNY'" :hide-fraction="compactTableScroll" animate-on-mount /></strong></span>
          <i aria-hidden="true" />
          <span>支出 <strong class="is-expense"><LedgerAnimatedMoney :minor="resultSummary.expenseMinor" :currency="store.settings.value?.baseCurrency ?? 'CNY'" :hide-fraction="compactTableScroll" animate-on-mount /></strong></span>
          <i aria-hidden="true" />
          <span>还款 <strong class="is-repayment"><LedgerAnimatedMoney :minor="resultSummary.repaymentMinor" :currency="store.settings.value?.baseCurrency ?? 'CNY'" :hide-fraction="compactTableScroll" animate-on-mount /></strong></span>
        </div>
      </div>

      <NAlert v-if="filterError" class="ledger-inline-error" type="error" :show-icon="false" role="alert"><span>{{ filterError }}</span><NButton class="ledger-link-button" attr-type="button" size="small" text :bordered="false" @click="loadTransactions(tablePage)">重试</NButton></NAlert>
      <div v-if="loading && !page" class="ledger-table-skeleton" data-testid="ledger-transactions-inline-loading" role="status" aria-label="正在加载交易">
        <span v-for="row in 5" :key="row" class="ledger-skeleton-row" aria-hidden="true">
          <i /><i /><i /><i /><i /><i /><i />
        </span>
      </div>
      <ul v-else-if="phoneLayout && transactions.length" class="ledger-phone-transactions" data-testid="ledger-compact-transaction-list" aria-label="交易记录">
        <li v-for="transaction in visibleTransactions" :key="transaction.id">
          <button
            type="button"
            class="ledger-transaction-row ledger-phone-transaction"
            :class="{ 'is-statistics-excluded': transaction.excludedFromStatistics && transaction.budgetExpenseMinor === undefined }"
            :data-testid="`ledger-transaction-row-${transaction.id}`"
            aria-haspopup="dialog"
            @click="inspect(transaction)"
          >
            <strong class="ledger-phone-transaction-title">{{ phoneTransactionTitle(transaction) }}</strong>
            <strong class="ledger-transaction-amount" :class="`is-${amountKind(transaction)}`">
              <LedgerAnimatedMoney :minor="tableAmount(transaction)" :currency="store.settings.value?.baseCurrency ?? 'CNY'" :signed="transaction.type !== 'transfer' || transaction.budgetExpenseMinor !== undefined" :animate-on-mount="false" :animate-on-change="false" />
            </strong>
            <span class="ledger-phone-transaction-meta">
              <template v-if="transaction.type === 'income' || transaction.type === 'expense'">
                <span class="ledger-phone-transaction-category">{{ transactionCategory(transaction) }}</span>
                <span class="ledger-phone-transaction-account"><span aria-hidden="true">· </span>{{ transactionAccount(transaction) }}</span>
              </template>
              <template v-else-if="transaction.type === 'transfer'">
                <span class="ledger-phone-transaction-category">{{ typeLabel(transaction.type, transaction.transferKind) }}</span>
                <span class="ledger-phone-transaction-account" :title="transactionAccount(transaction)"><span aria-hidden="true">· </span>{{ transactionAccount(transaction) }}</span>
              </template>
              <template v-else>{{ typeLabel(transaction.type) }}</template>
            </span>
            <time class="ledger-phone-transaction-time" :datetime="new Date(transaction.occurredAt).toISOString()">{{ phoneTransactionTime(transaction) }}</time>
          </button>
        </li>
      </ul>
      <NDataTable
        v-else-if="transactions.length"
        class="ledger-transaction-table ledger-scroll-scope"
        data-testid="ledger-transaction-list"
        aria-label="交易记录表格"
        :data="visibleTransactions"
        :columns="visibleTransactionColumns"
        remote
        @update:sorter="changeTableSort"
        :row-key="(transaction) => transaction.id"
        :row-props="transactionRowProps"
        :loading="loading"
        :flex-height="desktopTableFlexHeight"
        :max-height="desktopTableFlexHeight ? undefined : 268"
        :scroll-x="tabletTable ? undefined : '100%'"
        size="small"
        :bordered="false"
        :bottom-bordered="false"
        :single-line="false"
      />
      <NEmpty v-else-if="page && !filterError" class="ledger-transactions-empty" data-testid="ledger-transactions-empty" size="medium" :description="hasFilters ? '没有符合当前筛选条件的交易' : '暂无交易记录'">
        <template #icon>
          <span class="ledger-empty-icon" aria-hidden="true">
            <NIcon :size="24"><component :is="hasFilters ? Search : Wallet" /></NIcon>
          </span>
        </template>
        <template #extra>
          <div class="ledger-empty-extra">
            <p>{{ hasFilters ? '可以清除筛选，或尝试其他日期、账户和分类。' : '保存第一笔收入、支出或转账后，它会显示在这里。' }}</p>
            <NButton v-if="hasFilters" class="ledger-secondary-button" attr-type="button" size="small" :bordered="false" @click="clearFilters">清除筛选</NButton>
            <NButton v-else class="ledger-primary-button" attr-type="button" type="primary" size="small" :bordered="false" :disabled="!store.activeAccounts.value.length" @click="openTransactionSheet">记下第一笔</NButton>
          </div>
        </template>
      </NEmpty>
      <div v-if="transactions.length" class="ledger-transaction-pagination">
        <div class="ledger-pagination-meta ledger-pagination-summary">
          <span>共 <span class="ledger-animated-count"><NNumberAnimation :key="transactionTotal" :from="transactionTotal" :to="transactionTotal" :duration="0" /></span> 条</span>
          <template v-if="statisticsExcludedCount > 0">
            <span class="ledger-pagination-summary-separator" aria-hidden="true">·</span>
            <span class="ledger-statistics-excluded-count">已排除 {{ statisticsExcludedCount }} 笔</span>
          </template>
        </div>
        <div v-if="phoneLayout" class="ledger-mobile-page-navigation" role="group" aria-label="交易分页">
          <NButton quaternary :bordered="false" size="small" attr-type="button" aria-label="上一页"
            :disabled="loading || tablePage <= 1" @click="changeTablePage(tablePage - 1)">
            <template #icon><NIcon :size="16" aria-hidden="true"><ChevronLeft /></NIcon></template>
          </NButton>
          <span class="ledger-mobile-page-position" aria-live="polite">{{ tablePage }}/{{ tablePageCount }}</span>
          <NButton quaternary :bordered="false" size="small" attr-type="button" aria-label="下一页"
            :disabled="loading || tablePage >= tablePageCount" @click="changeTablePage(tablePage + 1)">
            <template #icon><NIcon :size="16" aria-hidden="true"><ChevronRight /></NIcon></template>
          </NButton>
        </div>
        <NSelect
          v-if="phoneLayout"
          class="ledger-mobile-pagination-size"
          :value="tablePageSize"
          :options="pageSizeOptions"
          :disabled="loading"
          :consistent-menu-width="false"
          size="small"
          aria-label="每页条数"
          @update:value="changePageSize"
        />
        <div v-else class="ledger-pagination-controls">
          <NPagination
            :page="tablePage"
            :page-size="tablePageSize"
            :item-count="transactionTotal"
            :page-sizes="pageSizeOptions"
            :disabled="loading"
            :page-slot="paginationPageSlot"
            :theme-overrides="{ selectWidthMedium: '104px' }"
            show-size-picker
            size="medium"
            @update:page="changeTablePage"
            @update:page-size="changePageSize"
          />
        </div>
      </div>
    </NCard>

    <Teleport to="body">
      <div
        v-if="contextMenuOpen"
        :ref="setContextMenuElement"
        class="ledger-transaction-context-menu"
        role="menu"
        aria-label="交易操作"
        :style="{ left: `${contextMenuPosition.left}px`, top: `${contextMenuPosition.top}px` }"
        @click.stop
      >
        <NButton
          v-for="(item, index) in contextMenuItems"
          :key="item.action"
          :ref="(element) => setContextMenuItemElement(element, index)"
          class="ledger-transaction-context-menu-item"
          attr-type="button"
          text
          :bordered="false"
          role="menuitem"
          :tabindex="index === 0 ? 0 : -1"
          :disabled="contextMenuPending"
          @click="activateContextMenuAction(item.action)"
        >{{ item.label }}</NButton>
      </div>
    </Teleport>

    <LedgerBookkeepingDialog
      v-if="bookkeepingOpen"
      @close="closeBookkeeping()"
      @manual="finishBookkeeping()"
      @draft="finishBookkeeping"
    />
    <LedgerTransactionSheet ref="transactionSheetRef" v-if="!store.recoveryGateVisible.value" :open="transactionSheetOpen" :prefill="prefill" :bookkeeping-draft="bookkeepingDraft" @close="closeTransactionSheet" />
    <LedgerTransactionDetailSheet
      ref="transactionDetailRef"
      :open="detailOpen"
      :transaction="selectedTransaction"
      @close="detailOpen = false"
      @repeat="repeatTransaction"
      @after-leave="finishTransactionDetailLeave"
      @updated="onTransactionUpdated"
      @deleted="onTransactionDeleted"
    />
  </main>
</template>

<style scoped>
.ledger-page { min-height: calc(100vh - var(--navbar-h, 52px)); box-sizing: border-box; background: var(--bg); }
.ledger-transactions-page { width: min(100%, 1120px); margin: 0 auto; padding: 34px 28px 64px; box-sizing: border-box; }
.ledger-transactions-header { display: flex; align-items: flex-end; justify-content: space-between; gap: 22px; margin-bottom: 22px; }
.ledger-transactions-header-actions { display: flex; align-items: center; gap: 10px; }
.ledger-transactions-header h1 { margin: 0; color: var(--text-h); font-size: 2rem; line-height: 1.2; }
.ledger-transactions-header p:not(.ledger-eyebrow) { margin: 8px 0 0; color: var(--text-muted); font-size: .84rem; }
.ledger-primary-button,
.ledger-secondary-button { display: inline-flex; min-height: 32px; align-items: center; justify-content: center; box-sizing: border-box; padding: 6px 12px; border-radius: 7px; font: inherit; font-size: .78rem; font-weight: 650; text-decoration: none; cursor: pointer; }
.ledger-primary-button { border: 1px solid var(--accent); background: var(--accent); color: var(--nuvyn-on-accent); }
.ledger-primary-button:hover:not(:disabled) { background: var(--accent-hover); }
.ledger-secondary-button { border: 1px solid var(--border); background: var(--bg); color: var(--text-h); }
.ledger-secondary-button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.ledger-primary-button:disabled,
.ledger-secondary-button:disabled { cursor: wait; opacity: .65; }
.ledger-link-button { padding: 0; border: 0; background: transparent; color: var(--accent); font: inherit; font-size: .78rem; cursor: pointer; }
.ledger-link-button:hover { text-decoration: underline; }
.ledger-filters { margin-bottom: 21px; padding: 17px 18px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-soft); }
.ledger-filters :deep(.n-card__content),
.ledger-transaction-history :deep(.n-card__content) { padding: 0; }
.ledger-filters :deep(.n-card-content),
.ledger-transaction-history :deep(.n-card-content) { padding: 0; }
.ledger-filters :deep(.n-card-content) { width: 100%; box-sizing: border-box; }
.ledger-filters-form { display: grid; gap: 12px; }
.ledger-filters-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.ledger-filters-heading h2 { margin: 0; color: var(--text-h); font-size: .92rem; }
.ledger-filters-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)) auto; gap: 10px; align-items: end; }
.ledger-filter-item { min-width: 0; }
.ledger-filter-item :deep(.n-form-item-label) { color: var(--text-muted); font-size: .72rem; }
.ledger-filter-control { width: 100%; }
.ledger-filters-grid :deep(.ledger-filter-control .n-base-selection),
.ledger-filters-grid :deep(.ledger-date-picker),
.ledger-filters-grid :deep(.ledger-date-picker .n-date-picker) { width: 100%; }
.ledger-filters-grid :deep(.ledger-date-picker .n-input) { width: 100%; }
.ledger-filter-submit { white-space: nowrap; }
.ledger-transactions-state { display: grid; min-height: 340px; align-content: center; gap: 9px; padding: 30px 18px; color: var(--text-muted); }
.ledger-loading-state { place-items: center; text-align: center; }
.ledger-empty-state { place-items: center start; text-align: left; }
.ledger-loading-state :deep(.n-spin-container) { display: grid; place-items: center; }
.ledger-empty-state :deep(.n-empty__extra) { text-align: left; }
.ledger-transactions-state :deep(.n-empty__description) { color: var(--text-h); font-size: 1.1rem; }
.ledger-transactions-state :deep(.n-empty__extra) { max-width: 34rem; color: var(--text-muted); font-size: .82rem; line-height: 1.5; }
.ledger-transactions-state h2,
.ledger-transactions-state p { margin: 0; }
.ledger-transactions-state h2 { color: var(--text-h); font-size: 1.2rem; }
.ledger-transaction-history { padding: 20px; border: 1px solid var(--border); border-radius: 11px; background: var(--bg); }
.ledger-history-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 13px; }
.ledger-history-heading h2 { margin: 0; color: var(--text-h); font-size: 1rem; }
.ledger-history-heading p { margin: 4px 0 0; color: var(--text-muted); font-size: .75rem; }
.ledger-timezone-note { color: var(--text-muted); font-size: .73rem; }
.ledger-inline-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; color: #b42318; font-size: .78rem; }
.ledger-inline-error :deep(.n-alert-body) { width: 100%; }
.ledger-inline-error :deep(.n-alert__content) { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; }
.ledger-transactions-inline-loading { display: grid; min-height: 220px; place-items: center; color: var(--text-muted); }
.ledger-transaction-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.ledger-transaction-table th { padding: 0 8px 9px; border-bottom: 1px solid var(--border); color: var(--text-muted); font-size: .73rem; font-weight: 650; text-align: left; }
.ledger-transaction-table td { padding: 13px 8px; border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent); vertical-align: middle; }
.ledger-transaction-table th:first-child,
.ledger-transaction-table td:first-child { width: 34%; }
.ledger-transaction-table th:nth-child(2),
.ledger-transaction-table td:nth-child(2) { width: 13%; }
.ledger-transaction-table th:nth-child(3),
.ledger-transaction-table td:nth-child(3) { width: 20%; }
.ledger-transaction-table th:nth-child(4),
.ledger-transaction-table td:nth-child(4) { width: 20%; }
.ledger-transaction-table th:nth-child(5),
.ledger-transaction-table td:nth-child(5) { width: 13%; }
.ledger-transaction-row { cursor: pointer; }
.ledger-transaction-row:hover td { background: var(--bg-soft); }
.ledger-table-primary { display: grid; gap: 3px; min-width: 0; }
.ledger-table-primary strong { overflow: hidden; color: var(--text-h); font-size: .84rem; text-overflow: ellipsis; white-space: nowrap; }
.ledger-table-primary small,
.ledger-transaction-date { overflow: hidden; color: var(--text-muted); font-size: .72rem; text-overflow: ellipsis; white-space: nowrap; }
.ledger-transaction-date { display: block; text-align: right; }
.ledger-transaction-type { color: var(--text-muted); font-size: .78rem; }
.ledger-transaction-type.is-income { color: #18794e; }
.ledger-transaction-type.is-expense { color: #b42318; }
.ledger-transaction-note { display: block; overflow: hidden; color: var(--text-muted); font-size: .78rem; text-overflow: ellipsis; white-space: nowrap; }
.ledger-transaction-amount { text-align: right; color: var(--text-h); font-size: .83rem; }
.ledger-transaction-amount.is-income { color: #18794e; }
.ledger-transaction-amount.is-expense { color: #b42318; }
.ledger-transaction-amount.is-transfer { color: var(--ledger-transfer); }
.ledger-transactions-empty {
  display: grid;
  min-height: 240px;
  place-items: center;
  align-content: center;
  gap: 12px;
  padding: 42px 24px;
  box-sizing: border-box;
  color: var(--text-muted);
  text-align: center;
}
.ledger-empty-icon {
  display: grid;
  width: 56px;
  height: 56px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--accent) 16%, var(--ledger-border));
  border-radius: 18px;
  background: color-mix(in srgb, var(--accent) 8%, var(--ledger-surface-strong));
  box-shadow: inset 0 1px 0 var(--ledger-highlight);
  color: var(--accent);
}
.ledger-transactions-empty :deep(.n-empty__description) { color: var(--text-h); font-size: 1rem; font-weight: 650; }
.ledger-transactions-empty :deep(.n-empty__extra) { display: grid; gap: 14px; max-width: 360px; color: var(--text-muted); font-size: .8rem; line-height: 1.6; text-align: center; }
.ledger-empty-extra { display: grid; justify-items: center; gap: 14px; text-align: center; }
.ledger-transactions-empty p { margin: 0; }
.ledger-no-active-account-notice { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 18px; padding: 12px 13px; border: 1px solid color-mix(in srgb, #b7791f 30%, var(--border)); border-radius: 8px; background: color-mix(in srgb, #f6ad55 7%, var(--bg-soft)); }
.ledger-no-active-account-notice strong { color: var(--text-h); font-size: .8rem; }
.ledger-no-active-account-notice p { margin: 4px 0 0; color: var(--text-muted); font-size: .75rem; }
.ledger-notice-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.ledger-transaction-pagination { display: flex; align-items: center; justify-content: center; gap: 12px; margin-top: 18px; }
.ledger-transaction-context-menu { position: fixed; z-index: 3000; display: grid; min-width: 132px; gap: 2px; padding: 5px; border: 1px solid color-mix(in srgb, var(--border) 82%, transparent); border-radius: 9px; background: var(--bg); box-shadow: 0 12px 30px color-mix(in srgb, #0f172a 20%, transparent); }
.ledger-transaction-context-menu-item { justify-content: flex-start; width: 100%; padding: 7px 9px; border-radius: 6px; color: var(--text); font: inherit; font-size: .78rem; text-align: left; }
.ledger-transaction-context-menu-item:hover:not(:disabled),
.ledger-transaction-context-menu-item:focus-visible { background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); outline: none; }
@media (max-width: 850px) {
  .ledger-filters-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .ledger-filter-submit { grid-column: span 3; }
}
@media (max-width: 620px) {
  .ledger-transactions-page { padding: 28px 16px 48px; }
  .ledger-transactions-header { align-items: stretch; flex-direction: column; }
  .ledger-transactions-header-actions { width: 100%; }
  .ledger-transactions-header-actions > * { flex: 1; }
  .ledger-no-active-account-notice { align-items: stretch; flex-direction: column; }
  .ledger-notice-actions > * { flex: 1 1 140px; }
  .ledger-filters-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ledger-filter-submit { grid-column: span 2; }
  .ledger-transaction-history { padding: 16px 13px; }
  .ledger-transaction-table th,
  .ledger-transaction-table td { padding-right: 6px; padding-left: 6px; }
  .ledger-transaction-table th:nth-child(4),
  .ledger-transaction-table td:nth-child(4) { display: none; }
  .ledger-transaction-table th:first-child,
  .ledger-transaction-table td:first-child { width: 42%; }
  .ledger-transaction-table th:nth-child(2),
  .ledger-transaction-table td:nth-child(2) { width: 18%; }
  .ledger-transaction-table th:nth-child(3),
  .ledger-transaction-table td:nth-child(3) { width: 18%; }
  .ledger-transaction-table th:nth-child(5),
  .ledger-transaction-table td:nth-child(5) { width: 22%; }
}

/* Transaction history workspace — the page uses one calm glass surface for
   filters and another for the result table, matching the Ledger dashboard. */
.ledger-transactions-page {
  --ledger-border: color-mix(in srgb, var(--border) 72%, transparent);
  --ledger-divider: color-mix(in srgb, var(--border) 58%, transparent);
  --ledger-surface: color-mix(in srgb, var(--bg-soft) 72%, transparent);
  --ledger-surface-strong: color-mix(in srgb, var(--bg-soft) 82%, transparent);
  --ledger-highlight: color-mix(in srgb, #fff 38%, transparent);
  width: min(100%, 1240px);
  margin: 0 auto;
  padding: 42px 28px 20px;
  box-sizing: border-box;
}

.ledger-transactions-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: 28px;
  margin-bottom: 28px;
}

.ledger-transactions-header h1 {
  margin: 0;
  color: var(--text-h);
  font-size: clamp(1.85rem, 3vw, 2.35rem);
  font-weight: 720;
  letter-spacing: -.035em;
  line-height: 1.16;
}

.ledger-transactions-header p:not(.ledger-eyebrow) {
  margin: 8px 0 0;
  color: var(--text-muted);
  font-size: .78rem;
}

.ledger-transactions-header-actions {
  display: flex;
  align-items: center;
  justify-self: end;
  flex-wrap: nowrap;
  gap: 10px;
}

.ledger-header-date-range {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  width: 320px;
  align-items: center;
  gap: 4px;
  visibility: hidden;
  opacity: 0;
  transform: translateY(2px);
  pointer-events: none;
  transition: opacity .18s ease, transform .18s ease, visibility .18s ease;
}
.ledger-header-date-range.is-visible {
  visibility: visible;
  opacity: 1;
  transform: translateY(0);
  pointer-events: auto;
}
.ledger-header-date-range > span { color: var(--text-muted); font-size: .76rem; }
.ledger-header-date-range :deep(.ledger-date-picker),
.ledger-header-date-range :deep(.ledger-date-picker .n-date-picker),
.ledger-header-date-range :deep(.n-input) { width: 100%; min-width: 0; }
.ledger-header-date-range :deep(.n-input) { height: 32px; border-radius: 8px; }

.ledger-transactions-header-actions .ledger-primary-button,
.ledger-transactions-header-actions .ledger-secondary-button {
  height: 32px;
  min-height: 32px;
  box-sizing: border-box;
  padding: 6px 12px;
  border-radius: 8px;
  font-size: .78rem;
}

.ledger-filters,
.ledger-transaction-history {
  border: 1px solid var(--ledger-border);
  background: var(--ledger-surface);
  -webkit-backdrop-filter: saturate(145%) blur(18px);
  backdrop-filter: saturate(145%) blur(18px);
}

.ledger-filters {
  margin-bottom: 14px;
  padding: 6px 24px;
  border-radius: 11px;
}

.ledger-filters-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
}
.ledger-search-row { display: flex; align-items: center; gap: 12px; width: 320px; min-width: 0; }
.ledger-search-input { flex: 1 1 auto; min-width: 0; }
.ledger-search-input :deep(.n-input) {
  border: 1px solid var(--ledger-border);
  border-radius: 9px;
  background: color-mix(in srgb, var(--bg) 34%, transparent);
  box-shadow: none;
}
.ledger-search-input :deep(.n-input--focus) {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 15%, transparent);
}
.ledger-search-input :deep(.n-input__input-el) { font-size: .82rem; }
.ledger-search-input :deep(.n-input__prefix) { color: var(--text-muted); }

.ledger-filter-bar { display: contents; }
.ledger-type-switch {
  display: grid;
  grid-column: 1;
  grid-row: 1;
  min-width: 0;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  min-height: 28px;
  padding: 2px;
  border: 1px solid var(--ledger-border);
  border-radius: 9px;
  background: color-mix(in srgb, var(--bg) 35%, transparent);
}
.ledger-type-option {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: .74rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color .18s ease, color .18s ease, box-shadow .18s ease;
}
.ledger-type-option:hover { color: var(--text-h); }
.ledger-type-option.is-active {
  background: var(--accent);
  color: var(--nuvyn-on-accent);
  box-shadow: none;
}
.ledger-filter-divider { display: none; }
.ledger-filter-select-grid {
  display: grid;
  grid-column: 1;
  grid-row: 1;
  width: 100%;
  margin-left: 0;
  box-sizing: border-box;
  min-width: 0;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.ledger-filter-select-card {
  display: flex;
  width: 100%;
  min-width: 0;
  min-height: 42px;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  box-sizing: border-box;
  border: 0;
  border-radius: 9px;
  background: color-mix(in srgb, var(--bg) 18%, transparent);
}
.ledger-filter-icon {
  display: grid;
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  place-items: center;
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent) 10%, var(--bg-soft));
  color: var(--accent);
}
.ledger-filter-select-copy { display: grid; min-width: 0; flex: 1; gap: 1px; }
.ledger-filter-label { display: none; }
.ledger-filter-control { width: 100%; min-width: 0; }
.ledger-filter-select-card :deep(.n-base-selection) {
  min-height: 25px;
  border: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
}
.ledger-filter-select-card :deep(.n-base-selection-label) { padding: 0; }
.ledger-filter-select-card :deep(.n-base-selection-input__content .ledger-account-select-icon),
.ledger-filter-select-card :deep(.n-base-selection-input__content .ledger-category-select-icon) { display: none; }
.ledger-filter-select-card :deep(.n-base-selection-input__content) {
  color: var(--text-h);
  font-size: .8rem;
  font-weight: 650;
}
.ledger-filter-select-card :deep(.n-base-selection__arrow) { color: var(--text-muted); }
.ledger-filter-category-select :deep(.n-base-selection) { min-height: 25px; }
.ledger-filter-category-select :deep(.n-base-selection-input__content) { font-size: .8rem; }
.ledger-transaction-history {
  overflow: hidden;
  padding: 0;
  border-radius: 11px;
}
.ledger-history-heading {
  margin: 0;
  padding: 21px 24px 17px;
  border-bottom: 1px solid var(--ledger-divider);
}
.ledger-history-tools {
  display: grid;
  grid-template-columns: minmax(240px, 320px) 320px 320px;
  align-items: center;
  gap: 18px;
  justify-content: space-between;
  margin: 0 24px;
  padding: 12px 0;
  border-bottom: 1px solid var(--ledger-divider);
}
.ledger-history-tools .ledger-history-summary { grid-column: 3; grid-row: 1; }
.ledger-history-tools .ledger-type-switch { grid-column: 1; grid-row: 1; }
.ledger-history-tools .ledger-type-switch {
  box-sizing: border-box;
  height: 28px;
  min-height: 0;
}
.ledger-history-tools .ledger-search-row { grid-column: 2; grid-row: 1; }
.ledger-history-heading h2 { font-size: 1.08rem; font-weight: 720; }
.ledger-history-heading p { margin-top: 5px; font-size: .73rem; }
.ledger-history-summary { display: flex; align-items: baseline; justify-content: flex-end; gap: 9px; width: 320px; color: var(--text-muted); font-size: .76rem; white-space: nowrap; }
.ledger-history-summary strong { color: var(--text-h); font-size: .84rem; font-variant-numeric: tabular-nums; }
.ledger-history-summary strong.is-income { color: var(--ledger-income); }
.ledger-history-summary strong.is-expense { color: var(--ledger-expense); }
.ledger-history-summary strong.is-repayment { color: var(--ledger-repayment); }
.ledger-history-summary i { width: 1px; height: 13px; background: var(--ledger-divider); }
.ledger-animated-count { display: inline-block; animation: ledger-number-pop .42s ease-out both; }
@keyframes ledger-number-pop {
  from { opacity: .45; transform: translateY(2px) scale(.96); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.ledger-transaction-history :deep(.n-card__content) { overflow-x: auto; scrollbar-width: none; }
.ledger-transaction-history :deep(.n-card__content)::-webkit-scrollbar { display: none; }
.ledger-transaction-table {
  width: 100%;
  min-width: 0;
}
.ledger-transaction-table :deep(.n-data-table) { width: 100%; }
/* Keep the shell inside the card; NDataTable owns horizontal scrolling and
   synchronizes its header/body using scroll-x. */
.ledger-transaction-table :deep(.n-data-table-wrapper) { min-width: 0; }
.ledger-transaction-table :deep(.n-data-table-table) {
  display: table;
  width: 100%;
  margin: 0;
  table-layout: fixed;
}
.ledger-transaction-table :deep(.n-data-table-thead),
.ledger-transaction-table :deep(.n-data-table-tr),
.ledger-transaction-table :deep(.n-data-table-th),
.ledger-transaction-table :deep(.n-data-table-td) {
  transition: none;
}
.ledger-transaction-table :deep(.n-data-table-th),
.ledger-transaction-table :deep(.n-data-table-td) {
  border-right: 0;
  text-align: left;
}
.ledger-transaction-table :deep(.n-data-table-th) {
  padding: 10px 22px;
  border: 0 !important;
  box-shadow: none;
  background: color-mix(in srgb, var(--accent) 3%, var(--ledger-surface-strong)) !important;
  color: var(--text-muted);
  font-size: .7rem;
  font-weight: 650;
}
.ledger-transaction-table :deep(.n-data-table-td) {
  padding: 9px 22px;
  border-bottom: 1px solid var(--ledger-divider);
  background: transparent;
}
.ledger-transaction-table :deep(.n-data-table-th:last-child),
.ledger-transaction-table :deep(.n-data-table-td:last-child) { text-align: right; }
.ledger-transaction-table :deep(.ledger-transaction-time-column .n-data-table-th__title-wrapper),
.ledger-transaction-table :deep(.ledger-transaction-amount-column .n-data-table-th__title-wrapper) {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 5px;
}
.ledger-transaction-table :deep(.ledger-transaction-time-column .n-data-table-th__title-wrapper) { justify-content: flex-start; }
.ledger-transaction-table :deep(.ledger-transaction-amount-column .n-data-table-th__title-wrapper) { justify-content: flex-end; }
.ledger-transaction-table :deep(.ledger-transaction-time-column .n-data-table-th__title),
.ledger-transaction-table :deep(.ledger-transaction-amount-column .n-data-table-th__title) { flex: 0 1 auto; }
.ledger-transaction-table :deep(.ledger-transaction-time-column .n-data-table-sorter),
.ledger-transaction-table :deep(.ledger-transaction-amount-column .n-data-table-sorter) {
  flex: none;
  margin-left: 0;
  vertical-align: middle;
}
.ledger-transaction-table :deep(.n-data-table-tr:last-child .n-data-table-td) { border-bottom: 0; }
.ledger-transaction-table :deep(.ledger-transaction-row.is-statistics-excluded .n-data-table-td) { background: color-mix(in srgb, var(--bg-soft) 55%, transparent); }
.ledger-transaction-table :deep(.n-data-table-tr:hover .n-data-table-td) { background: color-mix(in srgb, var(--accent) 4%, transparent); }
.ledger-transaction-table :deep(.ledger-transaction-row:focus-visible .n-data-table-td) {
  background: color-mix(in srgb, var(--accent) 5%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--accent) 20%, transparent), inset 0 -1px 0 color-mix(in srgb, var(--accent) 20%, transparent);
}
.ledger-transaction-table :deep(.ledger-transaction-row:focus-visible) { outline: 1px solid color-mix(in srgb, var(--accent) 28%, transparent); outline-offset: -1px; }
.ledger-transaction-table :deep(.ledger-table-primary) { display: grid; gap: 3px; min-width: 0; }
.ledger-transaction-table :deep(.ledger-table-primary strong) { overflow: hidden; color: var(--text-h); font-size: .82rem; text-overflow: ellipsis; white-space: nowrap; }
.ledger-transaction-table :deep(.ledger-transaction-type) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ledger-transfer) 11%, transparent);
  color: var(--ledger-transfer);
  font-size: .72rem;
  font-weight: 650;
  white-space: nowrap;
}
.ledger-transaction-table :deep(.ledger-transaction-type.is-income) { background: color-mix(in srgb, var(--ledger-income) 12%, transparent); color: var(--ledger-income); }
.ledger-transaction-table :deep(.ledger-transaction-type.is-expense) { background: color-mix(in srgb, var(--ledger-expense) 12%, transparent); color: var(--ledger-expense); }
.ledger-transaction-table :deep(.ledger-transaction-type.is-repayment) { background: color-mix(in srgb, var(--ledger-repayment) 12%, transparent); color: var(--ledger-repayment); }
.ledger-transaction-table :deep(.ledger-transaction-category),
.ledger-transaction-table :deep(.ledger-transaction-account),
.ledger-transaction-table :deep(.ledger-transaction-note),
.ledger-transaction-table :deep(.ledger-transaction-date) {
  display: block;
  overflow: hidden;
  color: var(--text-muted);
  font-size: .75rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ledger-transaction-table :deep(.ledger-transaction-date) { text-align: left; font-variant-numeric: tabular-nums; }
.ledger-transaction-table :deep(.ledger-transaction-amount) { color: var(--text-h); font-size: .82rem; font-variant-numeric: tabular-nums; }
.ledger-transaction-table :deep(.ledger-transaction-amount.is-income) { color: var(--ledger-income); }
.ledger-transaction-table :deep(.ledger-transaction-amount.is-expense) { color: var(--ledger-expense); }
.ledger-transaction-table :deep(.ledger-transaction-amount.is-repayment) { color: var(--ledger-repayment); }
.ledger-transaction-table :deep(.ledger-transaction-amount.is-transfer) { color: var(--ledger-transfer); }
.ledger-transaction-table :deep(.ledger-transaction-row.is-statistics-excluded .ledger-table-primary strong),
.ledger-transaction-table :deep(.ledger-transaction-row.is-statistics-excluded .ledger-transaction-category),
.ledger-transaction-table :deep(.ledger-transaction-row.is-statistics-excluded .ledger-transaction-account),
.ledger-transaction-table :deep(.ledger-transaction-row.is-statistics-excluded .ledger-transaction-note),
.ledger-transaction-table :deep(.ledger-transaction-row.is-statistics-excluded .ledger-transaction-date) { color: var(--text-muted); }
.ledger-transaction-table :deep(.ledger-transaction-row.is-statistics-excluded .ledger-transaction-amount) { opacity: .58; }
.ledger-transaction-table th {
  padding: 13px 22px 11px;
  border-bottom: 1px solid var(--ledger-divider);
  color: var(--text-muted);
  font-size: .7rem;
  font-weight: 650;
}
.ledger-transaction-table th,
.ledger-transaction-table td { text-align: left; }
.ledger-transaction-table th:last-child,
.ledger-transaction-table td:last-child { text-align: right; }
.ledger-transaction-table td { padding: 12px 22px; border-bottom: 1px solid var(--ledger-divider); }
.ledger-transaction-table th:first-child,
.ledger-transaction-table td:first-child { width: 22%; }
.ledger-transaction-table th:nth-child(2),
.ledger-transaction-table td:nth-child(2) { width: 9%; }
.ledger-transaction-table th:nth-child(3),
.ledger-transaction-table td:nth-child(3) { width: 10%; }
.ledger-transaction-table th:nth-child(4),
.ledger-transaction-table td:nth-child(4) { width: 15%; }
.ledger-transaction-table th:nth-child(5),
.ledger-transaction-table td:nth-child(5) { width: 22%; }
.ledger-transaction-table th:nth-child(6),
.ledger-transaction-table td:nth-child(6) { width: 11%; }
.ledger-transaction-table th:nth-child(7),
.ledger-transaction-table td:nth-child(7) { width: 12%; }
.ledger-transaction-row:last-child td { border-bottom: 0; }
.ledger-transaction-row:hover td { background: color-mix(in srgb, var(--accent) 4%, transparent); }
.ledger-table-primary { gap: 3px; }
.ledger-table-primary strong { font-size: .82rem; }
.ledger-table-primary small,
.ledger-transaction-category,
.ledger-transaction-account,
.ledger-transaction-note,
.ledger-transaction-category,
.ledger-transaction-account { display: block; overflow: hidden; color: var(--text-muted); text-overflow: ellipsis; white-space: nowrap; }
.ledger-transaction-type {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ledger-transfer) 11%, transparent);
  color: var(--ledger-transfer);
  font-size: .72rem;
  font-weight: 650;
  white-space: nowrap;
}
.ledger-transaction-type.is-income { background: color-mix(in srgb, var(--ledger-income) 12%, transparent); color: var(--ledger-income); }
.ledger-transaction-type.is-expense { background: color-mix(in srgb, var(--ledger-expense) 12%, transparent); color: var(--ledger-expense); }
.ledger-transaction-type.is-repayment { background: color-mix(in srgb, var(--ledger-repayment) 12%, transparent); color: var(--ledger-repayment); }
.ledger-transaction-note { display: block; overflow: hidden; color: var(--text-muted); text-overflow: ellipsis; white-space: nowrap; }
.ledger-transaction-date { text-align: left; font-size: .73rem; }
.ledger-transaction-amount { font-size: .82rem; font-variant-numeric: tabular-nums; }
.ledger-transaction-amount.is-income { color: var(--ledger-income); }
.ledger-transaction-amount.is-expense { color: var(--ledger-expense); }
.ledger-transaction-amount.is-repayment { color: var(--ledger-repayment); }
.ledger-transaction-amount.is-transfer { color: var(--ledger-transfer); }
.ledger-transaction-pagination {
  justify-content: space-between;
  margin-top: auto;
  padding: 12px 22px;
  border-top: 1px solid var(--ledger-divider);
  background: color-mix(in srgb, var(--bg) 14%, transparent);
}
.ledger-pagination-meta { color: var(--text-muted); font-size: .74rem; }
.ledger-pagination-summary { display: inline-flex; align-items: baseline; gap: 6px; }
.ledger-pagination-summary-separator,
.ledger-statistics-excluded-count { color: var(--text-muted); }
.ledger-pagination-controls { display: flex; align-items: center; gap: 12px; }
.ledger-pagination-controls :deep(.n-pagination) { align-items: center; }
.ledger-table-skeleton { display: grid; min-width: 1000px; padding: 0 22px; }
.ledger-skeleton-row { display: grid; grid-template-columns: 21% 9% 9% 15% 20% 13% 13%; gap: 0; min-height: 46px; align-items: center; border-bottom: 1px solid var(--ledger-divider); }
.ledger-skeleton-row:last-child { border-bottom: 0; }
.ledger-skeleton-row i { display: block; width: calc(100% - 22px); height: 10px; border-radius: 999px; background: color-mix(in srgb, var(--border) 62%, transparent); animation: ledger-skeleton-pulse 1.4s ease-in-out infinite; }
.ledger-skeleton-row i:nth-child(2) { width: 52px; }
.ledger-skeleton-row i:nth-child(3) { width: 44px; }
.ledger-skeleton-row i:nth-child(6) { width: 66px; }
.ledger-skeleton-row i:nth-child(7) { justify-self: end; width: 76px; }
@keyframes ledger-skeleton-pulse { 0%, 100% { opacity: .45; } 50% { opacity: .9; } }

@media (max-width: 1050px) {
  .ledger-history-tools { grid-template-columns: minmax(280px, 1fr) auto; }
  .ledger-history-tools .ledger-type-switch { grid-column: 1; grid-row: 1; }
  .ledger-history-tools .ledger-history-summary { grid-column: 2; grid-row: 1; }
  .ledger-history-tools .ledger-search-row { grid-column: 1 / -1; grid-row: 2; }
  .ledger-history-tools .ledger-search-row { width: 100%; }
  .ledger-history-summary { width: auto; }
}

@media (min-width: 651px) {
  .ledger-transactions-page {
    display: flex;
    flex-direction: column;
    height: calc(100vh - var(--navbar-h, 52px));
    min-height: 0;
    overflow: hidden;
  }
  .ledger-transactions-page > * { flex-shrink: 0; }
  .ledger-transaction-history {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    height: 0;
    min-height: 0;
    box-sizing: border-box;
  }
  .ledger-transaction-history :deep(.n-card__content),
  .ledger-transaction-history :deep(.n-card-content) {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    height: 0;
    min-height: 0;
    overflow: hidden;
    overscroll-behavior: contain;
  }
  .ledger-transaction-history .ledger-history-heading,
  .ledger-transaction-history .ledger-history-tools,
  .ledger-transaction-history .ledger-inline-error,
  .ledger-transaction-history .ledger-transaction-pagination {
    flex: 0 0 auto;
  }
  .ledger-transaction-history .ledger-transaction-table,
  .ledger-transaction-history .ledger-table-skeleton,
  .ledger-transaction-history .ledger-transactions-empty,
  .ledger-transaction-history .ledger-transactions-inline-loading {
    min-height: 0;
    flex: 1 1 auto;
  }
  .ledger-transaction-history .ledger-transaction-table {
    flex: 1 1 0;
    height: 0;
    min-height: 0;
  }
  .ledger-transaction-history .ledger-transaction-table :deep(.n-data-table),
  .ledger-transaction-history .ledger-transaction-table :deep(.n-data-table-wrapper) {
    min-height: 0;
  }
  .ledger-transaction-pagination {
    box-sizing: border-box;
    flex-basis: 53px;
    height: 53px;
    position: relative;
    z-index: 1;
  }
}

@media (max-width: 720px) {
  .ledger-transactions-page { padding: 24px 16px 48px; }
  .ledger-transactions-header { grid-template-columns: 1fr; align-items: start; }
  .ledger-transactions-header-actions { display: grid; width: 100%; grid-template-columns: repeat(2, minmax(0, 1fr)); justify-self: stretch; }
  .ledger-transactions-header-actions > * { flex: none; }
  .ledger-header-date-range { display: none; width: 100%; grid-column: 1 / -1; }
  .ledger-header-date-range.is-visible { display: grid; }
  .ledger-transactions-header-actions .ledger-primary-button,
  .ledger-transactions-header-actions .ledger-secondary-button { width: 100%; }
  .ledger-filters { padding: 8px 16px; }
  .ledger-filter-select-grid { width: 100%; margin-left: 0; grid-template-columns: 1fr; }
  .ledger-filter-select-card { min-height: 42px; }
  .ledger-history-heading { align-items: flex-start; flex-direction: column; gap: 12px; padding: 18px 16px 15px; }
  .ledger-history-tools { grid-template-columns: 1fr; gap: 10px; margin: 0 16px; padding: 12px 0; }
  .ledger-history-tools .ledger-type-switch,
  .ledger-history-tools .ledger-search-row,
  .ledger-history-tools .ledger-history-summary { grid-column: 1; }
  .ledger-history-tools .ledger-type-switch { grid-row: 1; }
  .ledger-history-tools .ledger-search-row { grid-row: 2; }
  .ledger-history-tools .ledger-history-summary { grid-row: 3; }
  .ledger-history-summary { flex-wrap: wrap; white-space: normal; }
  .ledger-transaction-history :deep(.n-card__content) { overflow-x: hidden; }
  .ledger-transaction-table th,
  .ledger-transaction-table td { padding-right: 14px; padding-left: 14px; }
  .ledger-transaction-table { width: 100%; min-width: 0; }
  .ledger-transaction-table :deep(.n-data-table-wrapper) { min-width: 0; }
  .ledger-transaction-pagination { align-items: stretch; flex-direction: column; padding: 14px 16px; }
  .ledger-pagination-controls { justify-content: space-between; }
}
@media (min-width: 601px) and (max-width: 1199px) {
  .ledger-transaction-table :deep(.n-data-table-th),
  .ledger-transaction-table :deep(.n-data-table-td) { padding-right: 12px; padding-left: 12px; }
  .ledger-transaction-table :deep(.ledger-transaction-date) { white-space: nowrap; }
  .ledger-transaction-table :deep(.ledger-transaction-amount) { white-space: nowrap; }
}
@media (max-width: 600px) {
  :global(.ledger-phone-account-menu .ledger-account-select-balance) { min-width: 0; }
  .ledger-filters { padding: 4px 8px; }
  .ledger-filter-select-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .ledger-filter-select-card { padding-inline: 0; }
  .ledger-filter-icon { display: none; }
  .ledger-history-tools .ledger-search-row { gap: 8px; }
  .ledger-phone-sort { flex: none; align-self: stretch; width: 36px; height: auto; padding: 0; }
  .ledger-phone-transactions { min-width: 0; margin: 0; padding: 0; list-style: none; }
  .ledger-phone-transactions li + li { border-top: 1px solid var(--ledger-divider); }
  .ledger-phone-transaction {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: baseline;
    gap: 3px 10px;
    box-sizing: border-box;
    width: 100%;
    padding: 10px 16px;
    border: 0;
    background: transparent;
    color: var(--text-h);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .ledger-phone-transaction:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .ledger-phone-transaction.is-statistics-excluded { opacity: .58; }
  .ledger-phone-transaction-title,
  .ledger-phone-transaction-category,
  .ledger-phone-transaction-account { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ledger-phone-transaction-title { font-size: .85rem; }
  .ledger-phone-transaction-meta,
  .ledger-phone-transaction-time { color: var(--text-muted); font-size: .73rem; }
  .ledger-phone-transaction-meta { display: flex; align-items: baseline; gap: 4px; min-width: 0; }
  .ledger-phone-transaction-category {
    padding: 1px 5px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--text-muted) 12%, transparent);
    font-size: .66rem;
    font-weight: 650;
  }
  .ledger-phone-transaction-account { flex: 1 1 0; min-width: 0; }
  .ledger-phone-transaction-time,
  .ledger-phone-transaction .ledger-transaction-amount { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ledger-transaction-pagination {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(104px, 1fr);
    align-items: center;
    column-gap: 4px;
    padding: 10px 12px;
  }
  .ledger-pagination-summary { min-width: 0; flex-direction: column; align-items: flex-start; gap: 2px; }
  .ledger-pagination-summary-separator { display: none; }
  .ledger-mobile-pagination-size { width: 104px; justify-self: end; }
  .ledger-mobile-page-navigation { display: flex; align-items: center; justify-content: center; gap: 2px; }
  .ledger-mobile-page-navigation :deep(.n-button) { width: 28px; padding: 0; }
  .ledger-mobile-page-position { color: var(--text-h); font-size: .75rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ledger-table-skeleton { min-width: 0; }
}
</style>
