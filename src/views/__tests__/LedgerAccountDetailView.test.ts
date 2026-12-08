// @vitest-environment jsdom
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  LedgerAccountDto,
  LedgerAccountTransactionBalance,
  LedgerOverviewDto,
  LedgerSettingsDto,
  LedgerTransactionDto,
} from '../../../shared/ledgerProtocol'
import { LedgerApiError } from '../../features/ledger/ledgerErrors'
import { resetLedgerStoreForTesting } from '../../features/ledger/ledgerStore'
import LedgerAccountDetailView from '../LedgerAccountDetailView.vue'
import LedgerTransactionDetailSheet from '../../components/ledger/LedgerTransactionDetailSheet.vue'

const api = vi.hoisted(() => ({
  getLedgerSettings: vi.fn(),
  listLedgerAccounts: vi.fn(),
  listLedgerCategories: vi.fn(),
  getLedgerOverview: vi.fn(),
  listLedgerTransactions: vi.fn(),
  getLedgerAccount: vi.fn(),
  getLedgerAccountBalanceTrend: vi.fn(),
  getLedgerAccountTransactions: vi.fn(),
  getLedgerTransaction: vi.fn(),
  patchLedgerAccount: vi.fn(),
  archiveLedgerAccount: vi.fn(),
  restoreLedgerAccount: vi.fn(),
  deleteLedgerAccount: vi.fn(),
  patchLedgerTransaction: vi.fn(),
  deleteLedgerTransaction: vi.fn(),
}))
const confirm = vi.hoisted(() => vi.fn())
const echarts = vi.hoisted(() => ({
  setOption: vi.fn(),
  init: vi.fn((element: HTMLElement) => ({
    getDom: () => element,
    setOption: echarts.setOption,
    resize: vi.fn(),
    dispose: vi.fn(),
  })),
}))

vi.mock('../../features/ledger/api', () => api)
vi.mock('../../composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
vi.mock('echarts/core', () => ({ init: echarts.init, use: vi.fn() }))

const settings: LedgerSettingsDto = {
  baseCurrency: 'CNY',
  currencyExponent: 2,
  timezone: 'Asia/Shanghai',
  hasCreatedAccount: true,
  version: 2,
  createdAt: 1,
  updatedAt: 2,
}

function account(overrides: Partial<LedgerAccountDto> = {}): LedgerAccountDto {
  return {
    id: 'bank-1',
    name: '招商银行',
    type: 'bank',
    nature: 'asset',
    openingBalanceMinor: 1_000_000,
    openingDate: '2026-01-01',
    currency: 'CNY',
    currencyExponent: 2,
    note: '',
    archivedAt: null,
    version: 3,
    createdAt: 1,
    updatedAt: 2,
    currentBalanceMinor: 1_000_000,
    ...overrides,
  }
}

const overview = (): LedgerOverviewDto => ({
  context: { anchorDate: '2026-09-05', todayDate: '2026-09-05', isToday: true, scope: 'month' },
  currency: 'CNY',
  currencyExponent: 2,
  assetTotalMinor: 1_000_000,
  liabilityTotalMinor: 0,
  netWorthMinor: 1_000_000,
  accounts: [],
  cashflow: { incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0, balanceMinor: 0 },
  categoryBreakdown: { income: [], expense: [] },
  periods: [],
  trend: [],
  recentTransactions: [],
})

const wrappers: VueWrapper[] = []
const bodyWrapper = () => new DOMWrapper(document.body)

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/ledger', name: 'ledger', component: { template: '<div />' } },
      { path: '/ledger/accounts/:id', name: 'ledger-account', component: LedgerAccountDetailView },
      { path: '/ledger/accounts', name: 'ledger-accounts', component: { template: '<div />' } },
      { path: '/ledger/transactions', name: 'ledger-transactions', component: { template: '<div />' } },
    ],
  })
}

function setup(
  nextAccount: LedgerAccountDto,
  history: unknown[] = [],
  transactionBalances: readonly LedgerAccountTransactionBalance[] = [],
  authoritativeHasHistory = history.length > 0,
): void {
  api.getLedgerSettings.mockResolvedValue(settings)
  api.getLedgerAccount.mockResolvedValue(nextAccount)
  api.getLedgerAccountTransactions.mockResolvedValue({
    account: nextAccount,
    hasHistory: authoritativeHasHistory,
    movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 0 },
    transactions: history,
    transactionBalances,
    page: { nextCursor: null },
  })
  api.getLedgerAccountBalanceTrend.mockResolvedValue({ range: 30, points: [] })
  api.listLedgerAccounts.mockResolvedValue([nextAccount])
  api.listLedgerCategories.mockResolvedValue([])
  api.getLedgerOverview.mockResolvedValue(overview())
  api.listLedgerTransactions.mockResolvedValue({ transactions: [], page: { nextCursor: null } })
}

function expenseTransaction(overrides: Partial<Extract<LedgerTransactionDto, { type: 'expense' }>> = {}): Extract<LedgerTransactionDto, { type: 'expense' }> {
  return {
    id: 'recent-expense',
    type: 'expense',
    excludedFromStatistics: false,
    amountMinor: 5_000,
    accountId: 'bank-1',
    categoryId: 'food',
    occurredAt: 3,
    payee: '午餐',
    note: '',
    deletedAt: null,
    version: 1,
    createdAt: 3,
    updatedAt: 3,
    ...overrides,
  }
}

describe('Ledger account detail lifecycle', () => {
  beforeEach(() => {
    sessionStorage.clear()
    resetLedgerStoreForTesting()
    vi.clearAllMocks()
    confirm.mockResolvedValue(true)
  })

  afterEach(() => {
    for (const wrapper of wrappers.splice(0)) wrapper.unmount()
    document.body.querySelectorAll('.ledger-detail-sheet').forEach((element) => element.remove())
  })

  describe('recent transaction pagination', () => {
    const original = account()
    const history = Array.from({ length: 17 }, (_, index) => expenseTransaction({
      id: `history-${index}`, occurredAt: 100 - index,
    }))
    const more = '.ledger-recent-more'

    function page(transactions: readonly LedgerTransactionDto[], nextCursor: string | null, balanceMinor = 12_300) {
      return {
        account: original,
        hasHistory: true,
        movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 0 },
        transactions,
        transactionBalances: transactions.map(({ id }) => ({ transactionId: id, balanceMinor })),
        page: { nextCursor },
      }
    }

    function deferredPage() {
      let resolve!: (value: ReturnType<typeof page>) => void
      const promise = new Promise<ReturnType<typeof page>>((resolvePage) => { resolve = resolvePage })
      return { promise, resolve }
    }

    async function open() {
      const router = createTestRouter()
      await router.push('/ledger/accounts/bank-1')
      const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [router] } })
      wrappers.push(wrapper)
      await flushPromises()
      return { wrapper, router }
    }

    it.each([0, 1, 2, 3, 4, 5])('hides the trigger with %i transactions', async (count) => {
      setup(original, history.slice(0, count))
      const { wrapper } = await open()
      expect(wrapper.findAll('.ledger-recent-row')).toHaveLength(count)
      expect(wrapper.find(more).exists()).toBe(false)
      expect(api.getLedgerAccountTransactions).toHaveBeenCalledWith(original.id, { limit: 5 })
    })

    it('retries the same cursor, prevents concurrent clicks, and appends ordered rows with authoritative balances', async () => {
      setup(original)
      api.getLedgerAccountTransactions.mockResolvedValueOnce(page(history.slice(0, 5), 'second'))
      const { wrapper, router } = await open()
      const firstRow = wrapper.get('.ledger-recent-row').element
      api.getLedgerAccountTransactions.mockRejectedValueOnce(new Error('network failure'))
      await wrapper.get(more).trigger('click')
      await flushPromises()
      expect(wrapper.findAll('.ledger-recent-row')).toHaveLength(5)
      expect(wrapper.get(more).attributes('disabled')).toBeUndefined()

      const nextPage = deferredPage()
      api.getLedgerAccountTransactions.mockReturnValueOnce(nextPage.promise)
      const button = wrapper.get(more)
      const click = button.trigger('click')
      await button.trigger('click')
      await click
      expect(button.attributes('disabled')).toBeDefined()
      expect(api.getLedgerAccountTransactions).toHaveBeenCalledTimes(3)
      expect(wrapper.find('[data-testid="ledger-account-loading"]').exists()).toBe(false)
      const second = page([...history.slice(4, 15)], 'last', 0)
      nextPage.resolve({ ...second, transactionBalances: second.transactionBalances.slice(0, -1) })
      await flushPromises()
      expect(wrapper.findAll('.ledger-recent-row')).toHaveLength(15)
      expect(wrapper.get('.ledger-recent-row').element).toBe(firstRow)

      api.getLedgerAccountTransactions.mockResolvedValueOnce(page(history.slice(15), null, -157))
      await wrapper.get(more).trigger('click')
      await flushPromises()
      const rows = wrapper.findAll('.ledger-recent-row')
      expect(rows.map((row) => row.attributes('data-testid'))).toEqual(history.map(({ id }) => `ledger-account-recent-transaction-row-${id}`))
      expect([4, 5, 14, 16].map((index) => rows[index]!.get('.ledger-transaction-balance').text()))
        .toEqual(['¥123', '¥0', '—', '-¥1.57'])
      expect(api.getLedgerAccountTransactions.mock.calls).toEqual([
        [original.id, { limit: 5 }],
        [original.id, { limit: 10, cursor: 'second' }],
        [original.id, { limit: 10, cursor: 'second' }],
        [original.id, { limit: 10, cursor: 'last' }],
      ])
      expect(api.getLedgerAccountBalanceTrend).toHaveBeenCalledTimes(1)
      expect(wrapper.find(more).exists()).toBe(false)
      expect(router.currentRoute.value.fullPath).toBe('/ledger/accounts/bank-1')
    })

    it.each(['updated', 'deleted'] as const)('refreshes all expanded rows and balances after a transaction is %s', async (event) => {
      setup(original)
      api.getLedgerAccountTransactions
        .mockResolvedValueOnce(page(history.slice(0, 5), 'second'))
        .mockResolvedValueOnce(page(history.slice(5, 15), 'last'))
      const { wrapper } = await open()
      await wrapper.get(more).trigger('click')
      await flushPromises()
      const originalTransaction = history[12]!
      const updated = { ...originalTransaction, payee: '修改后的交易' }
      const refreshed = event === 'updated'
        ? history.slice(0, 15).map((transaction) => transaction.id === updated.id ? updated : transaction)
        : history.filter((transaction) => transaction.id !== updated.id).slice(0, 15)
      api.getLedgerAccountTransactions.mockResolvedValueOnce(page(refreshed, 'new-cursor', 45_600))
      await wrapper.get(`[data-testid="ledger-account-recent-transaction-row-${updated.id}"]`).trigger('click')
      const detail = wrapper.findComponent(LedgerTransactionDetailSheet)
      if (event === 'updated') detail.vm.$emit('updated', updated)
      else detail.vm.$emit('deleted', originalTransaction)
      await flushPromises()

      expect(api.getLedgerAccountTransactions).toHaveBeenLastCalledWith(original.id, { limit: 15 })
      expect(wrapper.findAll('.ledger-transaction-balance').map((balance) => balance.text())).toEqual(Array(15).fill('¥456'))
      expect(wrapper.text().includes('修改后的交易')).toBe(event === 'updated')
      expect(wrapper.find(`[data-testid="ledger-account-recent-transaction-row-${updated.id}"]`).exists()).toBe(event === 'updated')
    })

    it('resets pagination and ignores a pending response after switching accounts', async () => {
      setup(original)
      const nextPage = deferredPage()
      const otherAccount = account({ id: 'bank-2', name: '其他账户' })
      api.getLedgerAccountTransactions
        .mockResolvedValueOnce(page(history.slice(0, 5), 'second'))
        .mockReturnValueOnce(nextPage.promise)
        .mockResolvedValueOnce({ ...page([], null), account: otherAccount })
      const { wrapper, router } = await open()
      await wrapper.get(more).trigger('click')
      await router.push('/ledger/accounts/bank-2')
      await flushPromises()
      nextPage.resolve(page(history.slice(5, 15), 'last'))
      await flushPromises()

      expect(api.getLedgerAccountTransactions).toHaveBeenLastCalledWith(otherAccount.id, { limit: 5 })
      expect(wrapper.get('h1').text()).toBe(otherAccount.name)
      expect(wrapper.findAll('.ledger-recent-row')).toHaveLength(0)
      expect(wrapper.find(more).exists()).toBe(false)
    })
  })

  describe('balance trend request authority', () => {
    const owner = account()
    const other = account({ id: 'bank-2', name: '第二个账户' })
    const recent = expenseTransaction()
    const stale = [100, 50]
    const fresh = [null, -500, 413]
    const error = '[data-testid="ledger-balance-trend-error"]'
    const plot = '[data-testid="ledger-balance-trend-chart"]'
    const loadingPanel = '[data-testid="ledger-account-loading"]'

    function trend(range: number, values: (number | null)[]) {
      return { range, points: values.map((balanceMinor, i) => ({
        date: `2026-11-0${i + 1}`, timestamp: i + 1, balanceMinor,
      })) }
    }

    function accountPage(next = owner, row = recent, running = 15_725) {
      return {
        account: next, hasHistory: true, movement: { balanceIncreaseMinor: 412, balanceDecreaseMinor: 55 },
        transactions: [row], transactionBalances: [{ transactionId: row.id, balanceMinor: running }],
        page: { nextCursor: null },
      }
    }

    function deferred<T>() {
      let resolve!: (value: T) => void
      let reject!: (cause: Error) => void
      const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail })
      return { promise, resolve, reject }
    }

    const pendingTrend = () => deferred<ReturnType<typeof trend>>()
    const pendingPage = () => deferred<ReturnType<typeof accountPage>>()
    const data = () => echarts.setOption.mock.lastCall?.[0].series[0].data

    beforeEach(() => {
      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
      const oldAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
      Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: () => ({
        cancel: vi.fn(), addEventListener: vi.fn(),
      }) })
      return () => {
        vi.restoreAllMocks()
        if (oldAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', oldAnimate)
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate')
      }
    })

    async function open() {
      setup(owner)
      api.getLedgerAccountTransactions.mockResolvedValue(accountPage())
      api.getLedgerAccountBalanceTrend.mockResolvedValue(trend(30, [555]))
      const router = createTestRouter()
      await router.push('/ledger/accounts/bank-1')
      const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [router] } })
      wrappers.push(wrapper)
      await flushPromises()
      expect(data()).toEqual([555])
      return { wrapper, router }
    }

    function rangeSelect(wrapper: VueWrapper) {
      const select = wrapper.findAllComponents({ name: 'Select' }).find(w => w.attributes('aria-label') === '趋势时间范围')
      if (!select) throw new Error('Expected range control in the account detail')
      return select
    }

    function choose(wrapper: VueWrapper, range: number) {
      rangeSelect(wrapper).vm.$emit('update:value', range)
    }

    async function inspect(wrapper: VueWrapper) {
      await wrapper.get('.ledger-recent-row').trigger('click')
      return wrapper.getComponent(LedgerTransactionDetailSheet)
    }

    it.each(['older success', 'older failure', 'current failure'] as const)(
      'does not let a pre-edit range request publish over the refresh (%s)',
      async (outcome) => {
        const { wrapper } = await open()
        const detail = await inspect(wrapper)
        const old = pendingTrend()
        const current = pendingTrend()
        api.getLedgerAccountBalanceTrend.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
        choose(wrapper, 90)
        await flushPromises()
        const edited = { ...recent, payee: '已编辑' }
        api.getLedgerAccountTransactions.mockResolvedValueOnce(accountPage(owner, edited, 413))
        detail.vm.$emit('updated', edited)
        if (outcome === 'current failure') current.reject(new Error('new request failed'))
        else current.resolve(trend(90, fresh))
        await flushPromises()
        expect(wrapper.get('.ledger-recent-row').text()).toContain('已编辑')
        expect(wrapper.get('.ledger-transaction-balance').text()).toBe('¥4.13')
        expect(wrapper.find(error).exists()).toBe(outcome === 'current failure')
        if (outcome !== 'current failure') expect(data()).toEqual(fresh)
        const updates = echarts.setOption.mock.calls.length

        if (outcome === 'older failure') old.reject(new Error('obsolete request failed'))
        else old.resolve(trend(90, stale))
        await flushPromises()
        if (outcome !== 'current failure') expect(data()).toEqual(fresh)
        expect(echarts.setOption).toHaveBeenCalledTimes(updates)
        expect(wrapper.find(error).exists()).toBe(outcome === 'current failure')
        expect(api.getLedgerAccountBalanceTrend.mock.calls).toEqual([
          [owner.id, 30], [owner.id, 90], [owner.id, 90],
        ])
        expect(api.getLedgerAccountTransactions.mock.calls).toEqual([[owner.id, { limit: 5 }], [owner.id, { limit: 5 }]])
      },
    )

    it.each([true, false])('keeps current range and refreshed history when the old full trend passed the HTTP boundary (%s)', async (fullTrendFirst) => {
      const { wrapper } = await open()
      const detail = await inspect(wrapper)
      const select = rangeSelect(wrapper)
      const fullTrend = pendingTrend()
      const range = pendingTrend()
      const history = pendingPage()
      api.getLedgerAccountBalanceTrend.mockReturnValueOnce(fullTrend.promise).mockReturnValueOnce(range.promise)
      api.getLedgerAccountTransactions.mockReturnValueOnce(history.promise)
      const edited = { ...recent, payee: '刷新后的行' }
      detail.vm.$emit('updated', edited)
      // The control can emit in the same operation, before Vue removes the loading panel's siblings.
      select.vm.$emit('update:value', 90)
      expect(api.getLedgerAccountBalanceTrend.mock.calls).toEqual([[owner.id, 30], [owner.id, 30]])
      await flushPromises()
      expect(wrapper.find(loadingPanel).exists()).toBe(true)
      if (fullTrendFirst) {
        fullTrend.resolve(trend(30, stale))
        await flushPromises()
        expect(wrapper.find(loadingPanel).exists()).toBe(true)
      }
      range.resolve(trend(90, fresh))
      await flushPromises()
      expect(wrapper.find(loadingPanel).exists()).toBe(true)
      history.resolve(accountPage(owner, edited, 413))
      await flushPromises()
      expect(wrapper.find(loadingPanel).exists()).toBe(false)
      expect(wrapper.get('.ledger-recent-row').text()).toContain('刷新后的行')
      expect(wrapper.get('.ledger-transaction-balance').text()).toBe('¥4.13')
      expect(wrapper.find(plot).exists()).toBe(true)
      expect(data()).toEqual(fresh)
      if (!fullTrendFirst) {
        fullTrend.resolve(trend(30, stale))
        await flushPromises()
        expect(data()).toEqual(fresh)
      }
      expect(api.getLedgerAccountBalanceTrend.mock.calls).toEqual([[owner.id, 30], [owner.id, 30], [owner.id, 90]])
      expect(api.getLedgerAccountTransactions).toHaveBeenCalledTimes(2)
    })

    it('keeps the latest range rejection after a deletion when the old combined request finishes later', async () => {
      const { wrapper } = await open()
      const detail = await inspect(wrapper)
      const select = rangeSelect(wrapper)
      const fullTrend = pendingTrend()
      const range = pendingTrend()
      api.getLedgerAccountBalanceTrend.mockReturnValueOnce(fullTrend.promise).mockReturnValueOnce(range.promise)
      const empty = { ...accountPage(), transactions: [], transactionBalances: [] }
      api.getLedgerAccountTransactions.mockResolvedValueOnce(empty)
      detail.vm.$emit('deleted', recent)
      select.vm.$emit('update:value', 7)
      await flushPromises()
      range.reject(new Error('current range failed'))
      await flushPromises()
      fullTrend.resolve(trend(30, stale))
      await flushPromises()
      expect(wrapper.find(error).exists()).toBe(true)
      expect(wrapper.findAll('.ledger-recent-row')).toHaveLength(0)
      expect(api.getLedgerAccountBalanceTrend.mock.calls).toEqual([[owner.id, 30], [owner.id, 30], [owner.id, 7]])
      expect(api.getLedgerAccountTransactions).toHaveBeenCalledTimes(2)
    })

    it.each([7, 30])('publishes only the final range (%i) when 7 → 90 → final responses arrive in reverse order', async (final) => {
      const { wrapper } = await open()
      const first = pendingTrend(), second = pendingTrend(), newest = pendingTrend()
      api.getLedgerAccountBalanceTrend
        .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(newest.promise)
      for (const range of [7, 90, final]) {
        choose(wrapper, range)
        await flushPromises()
      }
      newest.resolve(trend(final, fresh))
      await flushPromises()
      expect(data()).toEqual(fresh)
      second.reject(new Error('stale intermediate range'))
      first.resolve(trend(7, []))
      await flushPromises()
      expect(data()).toEqual(fresh)
      expect(wrapper.find(error).exists()).toBe(false)
      expect(api.getLedgerAccountBalanceTrend.mock.calls).toEqual([[owner.id, 30], [owner.id, 7], [owner.id, 90], [owner.id, final]])
      expect(api.getLedgerAccountTransactions).toHaveBeenCalledTimes(1)
    })

    it.each([false, true])('rejects an old trend across an account switch (return to original: %s)', async (goBack) => {
      const { wrapper, router } = await open()
      const late = pendingTrend()
      api.getLedgerAccountBalanceTrend.mockReturnValueOnce(late.promise)
      choose(wrapper, 90)
      await flushPromises()
      api.getLedgerAccountTransactions.mockResolvedValueOnce(accountPage(other))
      api.getLedgerAccountBalanceTrend.mockResolvedValueOnce(trend(90, [222]))
      await router.push('/ledger/accounts/bank-2')
      await flushPromises()
      expect(data()).toEqual([222])
      if (goBack) {
        api.getLedgerAccountBalanceTrend.mockResolvedValueOnce(trend(90, fresh))
        await router.push('/ledger/accounts/bank-1')
        await flushPromises()
        expect(data()).toEqual(fresh)
      }
      late.resolve(trend(90, stale))
      await flushPromises()
      expect(data()).toEqual(goBack ? fresh : [222])
      expect(wrapper.get('h1').text()).toBe(goBack ? owner.name : other.name)
    })

    it('does not clear the active account loading panel or publish an old error when another full refresh starts', async () => {
      const { wrapper, router } = await open()
      const detail = await inspect(wrapper)
      const old = pendingTrend(), newest = pendingTrend()
      const oldHistory = pendingPage(), newHistory = pendingPage()
      api.getLedgerAccountBalanceTrend.mockReturnValueOnce(old.promise).mockReturnValueOnce(newest.promise)
      api.getLedgerAccountTransactions.mockReturnValueOnce(oldHistory.promise).mockReturnValueOnce(newHistory.promise)
      detail.vm.$emit('updated', recent)
      await router.push('/ledger/accounts/bank-2')
      await flushPromises()
      old.reject(new Error('old account request failed'))
      oldHistory.resolve(accountPage())
      await flushPromises()
      expect(wrapper.find(loadingPanel).exists()).toBe(true)
      expect(wrapper.find(error).exists()).toBe(false)
      newest.resolve(trend(30, fresh))
      newHistory.resolve(accountPage(other))
      await flushPromises()
      expect(wrapper.find(loadingPanel).exists()).toBe(false)
      expect(wrapper.get('h1').text()).toBe(other.name)
      expect(wrapper.find(error).exists()).toBe(false)
      expect(data()).toEqual(fresh)
      expect(api.getLedgerAccountBalanceTrend.mock.calls).toEqual([[owner.id, 30], [owner.id, 30], [other.id, 30]])
    })

    it('does not recreate a chart or poll after unmount and re-entry', async () => {
      const { wrapper } = await open()
      const prior = pendingTrend()
      api.getLedgerAccountBalanceTrend.mockReturnValueOnce(prior.promise)
      choose(wrapper, 90)
      await flushPromises()
      const oldChart = echarts.init.mock.results[0]!.value
      wrappers.splice(wrappers.indexOf(wrapper), 1)
      wrapper.unmount()
      expect(oldChart.dispose).toHaveBeenCalledOnce()
      const reopened = await open()
      const updates = echarts.setOption.mock.calls.length
      prior.resolve(trend(90, stale))
      await flushPromises()
      expect(echarts.setOption).toHaveBeenCalledTimes(updates)
      expect(echarts.init).toHaveBeenCalledTimes(2)
      expect(data()).toEqual([555])
      expect(reopened.wrapper.find(error).exists()).toBe(false)
      expect(api.getLedgerAccountBalanceTrend.mock.calls).toEqual([[owner.id, 30], [owner.id, 90], [owner.id, 30]])
    })
  })

  it('allows financial interpretation edits only before account history exists', async () => {
    const original = account()
    setup(original)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    expect(api.getLedgerAccount).not.toHaveBeenCalled()
    await wrapper.findAll('button').find((button) => button.text() === '编辑账户')!.trigger('click')
    expect(bodyWrapper().findAll('.n-base-selection').length).toBeGreaterThan(0)
    await bodyWrapper().get('input[name="name"]').setValue('招商银行主账户')
    api.patchLedgerAccount.mockResolvedValue(account({ name: '招商银行主账户', version: 4 }))
    api.getLedgerAccount.mockResolvedValue(account({ name: '招商银行主账户', version: 4 }))
    await bodyWrapper().get('[data-testid="ledger-account-edit-form"]').trigger('submit')
    await flushPromises()

    expect(api.patchLedgerAccount).toHaveBeenCalledWith('bank-1', expect.objectContaining({
      expectedVersion: 3,
      name: '招商银行主账户',
      openingBalanceMinor: 1_000_000,
    }))
  })

  it('keeps account detail available when the initial balance trend fails', async () => {
    const original = account({ currentBalanceMinor: 123_000 })
    setup(original, [expenseTransaction()])
    api.getLedgerAccountBalanceTrend.mockRejectedValueOnce(new Error('trend unavailable'))
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('#ledger-account-detail-title').text()).toContain('招商银行')
    await vi.waitFor(() => {
      expect(wrapper.get('[data-testid="ledger-account-movement"]').text()).toContain('¥1,230')
    }, { timeout: 2500 })
    expect(wrapper.get('.ledger-recent-transactions').text()).toContain('午餐')
    expect(wrapper.get('#ledger-account-info-title').text()).toContain('账户信息')
    expect(wrapper.text()).not.toContain('账户详情无法加载')
    expect(wrapper.get('[data-testid="ledger-balance-trend-error"]').text()).toContain('余额趋势暂时无法加载')

    api.getLedgerAccountBalanceTrend.mockResolvedValueOnce({ range: 30, points: [] })
    await wrapper.get('[data-testid="ledger-balance-trend-error"] button').trigger('click')
    await flushPromises()

    expect(api.getLedgerAccountBalanceTrend).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="ledger-balance-trend-error"]').exists()).toBe(false)
  })

  it.each([
    { balances: [null, null, null], showSymbol: false },
    { balances: [null, null, 0], showSymbol: true },
    { balances: [null, -500, 0], showSymbol: false },
  ])('displays balance trend values $balances without filling gaps', async ({ balances, showSymbol }) => {
    setup(account())
    api.getLedgerAccountBalanceTrend.mockResolvedValue({
      range: 30,
      points: balances.map((balanceMinor, index) => ({
        date: `2026-09-0${index + 1}`, timestamp: index + 1, balanceMinor,
      })),
    })
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400)
    const animate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: () => ({ cancel: vi.fn(), addEventListener: vi.fn() }),
    })
    try {
      const router = createTestRouter()
      await router.push('/ledger/accounts/bank-1')
      const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [router] } })
      wrappers.push(wrapper)
      await flushPromises()

      if (balances.every((balance) => balance === null)) {
        expect(wrapper.get('.ledger-trend-empty').text()).toBe('所选范围内暂无余额数据。')
        expect(echarts.init).not.toHaveBeenCalled()
        return
      }
      const [option] = echarts.setOption.mock.lastCall!
      expect(option.series[0]).toMatchObject({ data: balances, showSymbol, smooth: false, connectNulls: false })
      expect(option.tooltip.formatter([{ dataIndex: 0 }])).toBe('')
      expect(option.tooltip.formatter([{ dataIndex: 2 }])).toContain('¥0')
      if (balances[1] !== null) expect(option.tooltip.formatter([{ dataIndex: 1 }])).toContain('-¥5')
    } finally {
      width.mockRestore()
      if (animate) Object.defineProperty(HTMLElement.prototype, 'animate', animate)
      else Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    }
  })

  it('submits the default wallet icon when resetting a custom account icon', async () => {
    const original = account({ icon: 'custom_builtin_cmb' })
    setup(original)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.findAll('button').find((button) => button.text() === '编辑账户')!.trigger('click')
    await flushPromises()
    await bodyWrapper().get('[aria-label="选择账户图标"]').trigger('click')
    await flushPromises()
    const walletOption = bodyWrapper().findAll('.ledger-icon-picker-option').find((button) => button.text() === '钱包')
    expect(walletOption).toBeDefined()
    await walletOption!.trigger('click')
    api.patchLedgerAccount.mockResolvedValue(account({ icon: 'wallet', version: 4 }))

    await bodyWrapper().get('[data-testid="ledger-account-edit-form"]').trigger('submit')
    await flushPromises()

    expect(api.patchLedgerAccount).toHaveBeenCalledWith('bank-1', expect.objectContaining({
      expectedVersion: 3,
      icon: 'wallet',
    }))
  })

  it('keeps the balance trend mounted while the edit modal opens and closes', async () => {
    const original = account()
    setup(original)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    const chart = wrapper.get('[data-testid="ledger-balance-trend-chart"]')
    await wrapper.findAll('button').find((button) => button.text() === '编辑账户')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="ledger-balance-trend-chart"]').element).toBe(chart.element)

    await bodyWrapper().findAll('button').find((button) => button.text() === '取消')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="ledger-balance-trend-chart"]').element).toBe(chart.element)
  })

  it.each([
    { source: 'list', label: '返回列表', href: '/ledger/accounts' },
    { source: 'overview', label: '返回总览', href: '/ledger' },
  ])('uses the $source entry point for the account detail back link', async ({ source, label, href }) => {
    const original = account()
    setup(original)
    const nextRouter = createTestRouter()
    await nextRouter.push({ name: 'ledger-account', params: { id: 'bank-1' }, query: { from: source } })
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    const backLink = wrapper.get('.ledger-detail-header-actions a')
    expect(backLink.text()).toBe(label)
    expect(backLink.attributes('href')).toBe(href)
  })

  it('closes the edit modal when clicking the mask', async () => {
    const original = account()
    setup(original)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.findAll('button').find((button) => button.text() === '编辑账户')!.trigger('click')
    await flushPromises()
    expect(bodyWrapper().findAll('[data-testid="ledger-account-edit-form"]')).toHaveLength(1)

    const mask = bodyWrapper().get('.n-modal-mask')
    await mask.trigger('mousedown')
    await mask.trigger('mouseup')
    await flushPromises()
    expect(bodyWrapper().findAll('[data-testid="ledger-account-edit-form"]')).toHaveLength(0)
    expect(wrapper.findAll('[data-testid="ledger-balance-trend-chart"]')).toHaveLength(1)
  })

  it('sends only name and note when history makes financial fields read-only', async () => {
    const original = account()
    setup(original, [{ id: 'transaction-1', type: 'expense' }])
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.findAll('button').find((button) => button.text() === '编辑账户')!.trigger('click')
    expect(bodyWrapper().findAllComponents({ name: 'NSelect' }).length).toBe(0)
    expect(bodyWrapper().text()).not.toContain('账户已有历史记录')
    await bodyWrapper().get('input[name="name"]').setValue('历史账户')
    api.patchLedgerAccount.mockResolvedValue(account({ name: '历史账户', version: 4 }))
    await bodyWrapper().get('[data-testid="ledger-account-edit-form"]').trigger('submit')
    await flushPromises()

    expect(api.patchLedgerAccount).toHaveBeenCalledWith('bank-1', {
      expectedVersion: 3,
      icon: 'wallet',
      name: '历史账户',
      note: '',
    })
  })

  it('requires zero balance before archiving and sends expectedVersion', async () => {
    const original = account({ currentBalanceMinor: 0 })
    setup(original)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await (wrapper.vm as unknown as { archive: () => Promise<void> }).archive()
    api.archiveLedgerAccount.mockResolvedValue(account({ currentBalanceMinor: 0, archivedAt: 20, version: 4 }))
    api.listLedgerAccounts.mockResolvedValue([account({ currentBalanceMinor: 0, archivedAt: 20, version: 4 })])
    await flushPromises()

    expect(api.archiveLedgerAccount).toHaveBeenCalledWith('bank-1', 3)
  })

  it('offers permanent delete for an archived account with no authoritative history', async () => {
    const original = account({ archivedAt: 20, currentBalanceMinor: 0 })
    setup(original, [], [], false)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="ledger-account-permanent-delete"]').text()).toBe('删除账户')
    api.deleteLedgerAccount.mockResolvedValue({ deleted: true, id: original.id })
    await wrapper.get('[data-testid="ledger-account-permanent-delete"]').trigger('click')
    await flushPromises()

    expect(confirm).toHaveBeenCalledWith(
      '永久删除“招商银行”？',
      '此操作无法撤销。该账户没有历史交易，删除后将从账本中永久移除。',
      { confirmLabel: '永久删除', cancelLabel: '取消', destructive: true },
    )
    expect(api.deleteLedgerAccount).toHaveBeenCalledWith('bank-1', 3)
    expect(nextRouter.currentRoute.value.name).toBe('ledger-accounts')
  })

  it('does not offer permanent delete for an active account without history', async () => {
    const original = account({ currentBalanceMinor: 0 })
    setup(original, [], [], false)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.find('[data-testid="ledger-account-permanent-delete"]').exists()).toBe(false)
    expect(wrapper.findAll('button').some((button) => button.text() === '归档账户')).toBe(true)
  })

  it('does not delete when permanent-delete confirmation is cancelled', async () => {
    const original = account({ archivedAt: 20, currentBalanceMinor: 0 })
    setup(original, [], [], false)
    confirm.mockResolvedValue(false)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get('[data-testid="ledger-account-permanent-delete"]').trigger('click')
    await flushPromises()

    expect(api.deleteLedgerAccount).not.toHaveBeenCalled()
    expect(nextRouter.currentRoute.value.name).toBe('ledger-account')
  })

  it('does not offer permanent delete when the authoritative history flag is true', async () => {
    const original = account({ currentBalanceMinor: 0 })
    setup(original, [], [], true)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.find('[data-testid="ledger-account-permanent-delete"]').exists()).toBe(false)
    expect(wrapper.findAll('button').some((button) => button.text() === '归档账户')).toBe(true)
  })

  it('also hides permanent delete for an archived account with authoritative history', async () => {
    const original = account({ archivedAt: 20, currentBalanceMinor: 0 })
    setup(original, [], [], true)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.find('[data-testid="ledger-account-permanent-delete"]').exists()).toBe(false)
    expect(wrapper.findAll('button').some((button) => button.text() === '编辑账户')).toBe(false)
    expect(wrapper.findAll('button').some((button) => button.text() === '恢复账户')).toBe(true)
  })

  it('keeps the account detail route and surfaces delete conflicts', async () => {
    const original = account({ archivedAt: 20, currentBalanceMinor: 0 })
    setup(original, [], [], false)
    api.deleteLedgerAccount.mockRejectedValue(new LedgerApiError('version conflict', 409, 'ledger-version-conflict'))
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get('[data-testid="ledger-account-permanent-delete"]').trigger('click')
    await flushPromises()

    expect(nextRouter.currentRoute.value.name).toBe('ledger-account')
    expect(api.getLedgerAccountTransactions).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[role="alert"]').text()).toContain('这项数据已被更新')
  })

  it('reloads authoritative history after a concurrent delete conflict', async () => {
    const original = account({ archivedAt: 20, currentBalanceMinor: 0 })
    setup(original, [], [], false)
    api.getLedgerAccountTransactions
      .mockResolvedValueOnce({
        account: original,
        hasHistory: false,
        movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 0 },
        transactions: [],
        transactionBalances: [],
        page: { nextCursor: null },
      })
      .mockResolvedValueOnce({
        account: original,
        hasHistory: true,
        movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 0 },
        transactions: [],
        transactionBalances: [],
        page: { nextCursor: null },
      })
    api.deleteLedgerAccount.mockRejectedValue(new LedgerApiError('history conflict', 409, 'ledger-account-has-history'))
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get('[data-testid="ledger-account-permanent-delete"]').trigger('click')
    await flushPromises()

    expect(api.deleteLedgerAccount).toHaveBeenCalledWith('bank-1', 3)
    expect(api.getLedgerAccountTransactions).toHaveBeenCalledTimes(2)
    expect(nextRouter.currentRoute.value.name).toBe('ledger-account')
    expect(wrapper.find('[data-testid="ledger-account-permanent-delete"]').exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('有历史记录的账户不能被永久删除。')
  })

  it('keeps the conflict visible and offers reload when history refresh fails', async () => {
    const original = account({ archivedAt: 20, currentBalanceMinor: 0 })
    setup(original, [], [], false)
    api.deleteLedgerAccount.mockRejectedValue(new LedgerApiError('history conflict', 409, 'ledger-account-has-history'))
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()
    api.getLedgerAccountTransactions.mockRejectedValueOnce(new LedgerApiError('reload unavailable', 503, 'ledger-network-error'))

    await wrapper.get('[data-testid="ledger-account-permanent-delete"]').trigger('click')
    await flushPromises()

    expect(nextRouter.currentRoute.value.name).toBe('ledger-account')
    expect(wrapper.get('[data-testid="ledger-account-error"]').text()).toContain('有历史记录的账户不能被永久删除。')
    expect(wrapper.get('[data-testid="ledger-account-error"]').text()).toContain('重新加载')
    expect((wrapper.vm as unknown as { deleting: boolean }).deleting).toBe(false)
  })

  it('renders the server movement projection with asset language', async () => {
    const original = account()
    setup(original)
    api.getLedgerAccountTransactions.mockResolvedValue({
      account: original,
      hasHistory: false,
      movement: { balanceIncreaseMinor: 50_000, balanceDecreaseMinor: 12_000 },
      transactions: [],
      transactionBalances: [],
      page: { nextCursor: null },
    })
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    const movement = wrapper.get('[data-testid="ledger-account-movement"]')
    expect(movement.text()).toContain('流入')
    expect(movement.text()).toContain('流出')
    await vi.waitFor(() => {
      expect(movement.text()).toContain('¥500')
      expect(movement.text()).toContain('¥120')
    }, { timeout: 2500 })
    expect(api.getLedgerAccountTransactions).toHaveBeenCalledWith('bank-1', { limit: 5 })
  })

  it('displays a logical repayment with its outgoing charge and final running balance', async () => {
    const original = account({ currentBalanceMinor: 470_000 })
    const repayment: LedgerTransactionDto = {
      id: 'repayment-1',
      type: 'transfer',
      excludedFromStatistics: false,
      transferKind: 'repayment',
      amountMinor: 500_000,
      bundle: { chargeMinor: 30_000, totalMinor: 530_000 },
      groupId: 'repayment-group',
      fromAccountId: 'bank-1',
      toAccountId: 'loan-1',
      payee: '',
      note: '',
      occurredAt: 3,
      deletedAt: null,
      version: 1,
      createdAt: 3,
      updatedAt: 3,
    }
    setup(original, [repayment], [
      { transactionId: 'repayment-1', balanceMinor: 470_000 },
    ])
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    const rows = wrapper.findAll('.ledger-recent-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.get('strong').text()).toBe('-¥5,300')
    expect(rows[0]!.get('.ledger-transaction-balance').text()).toBe('¥4,700')
    expect(rows[0]!.get('.ledger-transaction-badge').classes()).toContain('is-repayment')
    expect(rows[0]!.get('strong').classes()).toContain('is-repayment')
    expect(rows[0]!.get('.ledger-transaction-badge').classes()).not.toContain('is-transfer')
  })

  it('renders server-provided running balances for recent transactions', async () => {
    const original = account({ openingBalanceMinor: 100_000, currentBalanceMinor: 106_000 })
    const latest: Extract<LedgerTransactionDto, { type: 'expense' }> = {
      id: 'recent-latest',
      type: 'expense',
      excludedFromStatistics: false,
      amountMinor: 2_000,
      accountId: 'bank-1',
      categoryId: 'category-1',
      payee: '最新支出',
      note: '',
      occurredAt: 3,
      deletedAt: null,
      version: 1,
      createdAt: 3,
      updatedAt: 3,
    }
    const middle: Extract<LedgerTransactionDto, { type: 'expense' }> = {
      ...latest,
      id: 'recent-middle',
      payee: '较早支出',
      occurredAt: 2,
      createdAt: 2,
      updatedAt: 2,
    }
    const oldest: Extract<LedgerTransactionDto, { type: 'income' }> = {
      ...latest,
      id: 'recent-oldest',
      type: 'income',
      amountMinor: 10_000,
      payee: '较早收入',
      occurredAt: 1,
      createdAt: 1,
      updatedAt: 1,
    }
    setup(original, [latest, middle, oldest], [
      { transactionId: latest.id, balanceMinor: 106_000 },
      { transactionId: middle.id, balanceMinor: 108_000 },
      { transactionId: oldest.id, balanceMinor: 110_000 },
    ])
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    const balances = wrapper.findAll('.ledger-recent-row').map((row) => row.find('.ledger-transaction-balance').text())
    expect(balances).toEqual(['¥1,060', '¥1,080', '¥1,100'])
  })

  it('uses only the transfer amount for an incoming account when a fee is bundled', async () => {
    const original = account({ id: 'bank-2', currentBalanceMinor: 200_000 })
    const withdrawal: LedgerTransactionDto = {
      id: 'withdrawal-1',
      type: 'transfer',
      excludedFromStatistics: false,
      transferKind: 'withdrawal',
      amountMinor: 200_000,
      bundle: { chargeMinor: 5_000, totalMinor: 205_000 },
      groupId: 'withdrawal-group',
      fromAccountId: 'wallet-1',
      toAccountId: 'bank-2',
      payee: '',
      note: '',
      occurredAt: 3,
      deletedAt: null,
      version: 1,
      createdAt: 3,
      updatedAt: 3,
    }
    setup(original, [withdrawal], [{ transactionId: withdrawal.id, balanceMinor: 200_000 }])
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-2')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    const row = wrapper.get('.ledger-recent-row')
    expect(row.text()).toContain('+¥2,000')
    expect(row.text()).toContain('¥2,000')
  })

  it('uses liability movement language instead of cashflow language', async () => {
    const liability = account({
      type: 'credit_card',
      nature: 'liability',
      currentBalanceMinor: 200_000,
    })
    setup(liability)
    api.getLedgerAccountTransactions.mockResolvedValue({
      account: liability,
      hasHistory: false,
      movement: { balanceIncreaseMinor: 80_000, balanceDecreaseMinor: 30_000 },
      transactions: [],
      transactionBalances: [],
      page: { nextCursor: null },
    })
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    const movement = wrapper.get('[data-testid="ledger-account-movement"]')
    expect(movement.text()).toContain('新增负债')
    expect(movement.text()).toContain('减少负债')
    expect(movement.text()).not.toContain('流入')
    expect(movement.text()).not.toContain('流出')

    const metrics = movement.findAll('.ledger-metric-item')
    expect(metrics[0]?.classes()).toContain('is-balance')
    expect(metrics[1]?.find('.ledger-metric-icon').classes()).toContain('is-expense')
    expect(metrics[1]?.find('strong').classes()).toContain('is-expense')
    expect(metrics[2]?.find('.ledger-metric-icon').classes()).toContain('is-income')
    expect(metrics[2]?.find('strong').classes()).toContain('is-income')
    expect(metrics[3]?.classes()).toContain('is-net')
    expect(metrics[3]?.find('strong').classes()).not.toContain('is-expense')
    expect(metrics[3]?.find('strong').classes()).not.toContain('is-income')
  })

  it.each(['click', 'Enter', 'Space'] as const)('opens the shared transaction detail with %s from account recent transactions', async (activation) => {
    const original = account()
    const recent = expenseTransaction()
    setup(original, [recent], [], true)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    const row = wrapper.get(`[data-testid="ledger-account-recent-transaction-row-${recent.id}"]`)
    if (activation === 'click') await row.trigger('click')
    else await row.trigger('keydown', { key: activation === 'Space' ? ' ' : activation })
    await flushPromises()

    const detail = wrapper.findComponent(LedgerTransactionDetailSheet)
    expect(detail.props('open')).toBe(true)
    expect(detail.props('transaction')).toEqual(recent)
    expect(bodyWrapper().find('[data-testid="ledger-transaction-detail-sheet"]').exists()).toBe(true)
  })

  it('reloads the authoritative account projection after a transaction update', async () => {
    const original = account({ currentBalanceMinor: 995_000 })
    const recent = expenseTransaction()
    const updated = expenseTransaction({ amountMinor: 7_000, version: 2, updatedAt: 4 })
    setup(original, [recent], [{ transactionId: recent.id, balanceMinor: 995_000 }], true)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get(`[data-testid="ledger-account-recent-transaction-row-${recent.id}"]`).trigger('click')
    const detail = wrapper.findComponent(LedgerTransactionDetailSheet)
    api.getLedgerAccountTransactions.mockResolvedValueOnce({
      account: original,
      hasHistory: true,
      movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 7_000 },
      transactions: [updated],
      transactionBalances: [{ transactionId: updated.id, balanceMinor: 993_000 }],
      page: { nextCursor: null },
    })
    api.getLedgerAccountBalanceTrend.mockResolvedValueOnce({ range: 30, points: [] })

    detail.vm.$emit('updated', updated)
    await flushPromises()

    expect(api.getLedgerAccountTransactions).toHaveBeenCalledTimes(2)
    expect(api.getLedgerAccountBalanceTrend).toHaveBeenCalledTimes(2)
    expect(wrapper.get(`[data-testid="ledger-account-recent-transaction-row-${updated.id}"]`).text()).toContain('-¥70')
    await vi.waitFor(() => {
      expect(wrapper.get('[data-testid="ledger-account-movement"]').text()).toContain('-¥70')
    }, { timeout: 2500 })
  })

  it('removes a transaction that moves to another account after authoritative reload', async () => {
    const original = account()
    const recent = expenseTransaction()
    const moved = expenseTransaction({ accountId: 'other-account', version: 2 })
    setup(original, [recent], [], true)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get(`[data-testid="ledger-account-recent-transaction-row-${recent.id}"]`).trigger('click')
    const detail = wrapper.findComponent(LedgerTransactionDetailSheet)
    api.getLedgerAccountTransactions.mockResolvedValueOnce({
      account: original,
      hasHistory: true,
      movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 0 },
      transactions: [],
      transactionBalances: [],
      page: { nextCursor: null },
    })
    api.getLedgerAccountBalanceTrend.mockResolvedValueOnce({ range: 30, points: [] })

    detail.vm.$emit('updated', moved)
    await flushPromises()

    expect(wrapper.find(`[data-testid="ledger-account-recent-transaction-row-${recent.id}"]`).exists()).toBe(false)
  })

  it('keeps hasHistory true after deleting the last visible transaction', async () => {
    const original = account({ archivedAt: 20, currentBalanceMinor: 0 })
    const recent = expenseTransaction()
    setup(original, [recent], [], true)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get(`[data-testid="ledger-account-recent-transaction-row-${recent.id}"]`).trigger('click')
    const detail = wrapper.findComponent(LedgerTransactionDetailSheet)
    api.getLedgerAccountTransactions.mockResolvedValueOnce({
      account: original,
      hasHistory: true,
      movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 0 },
      transactions: [],
      transactionBalances: [],
      page: { nextCursor: null },
    })
    api.getLedgerAccountBalanceTrend.mockResolvedValueOnce({ range: 30, points: [] })

    detail.vm.$emit('deleted', recent)
    await flushPromises()

    expect(wrapper.find(`[data-testid="ledger-account-recent-transaction-row-${recent.id}"]`).exists()).toBe(false)
    expect(wrapper.find('[data-testid="ledger-account-permanent-delete"]').exists()).toBe(false)
  })

  it('refreshes account lifecycle controls after restoring an associated account', async () => {
    const archived = account({ archivedAt: 20, currentBalanceMinor: 0 })
    const restored = account({ archivedAt: null, currentBalanceMinor: 0, version: 4 })
    const recent = expenseTransaction({ accountId: archived.id })
    setup(archived, [recent], [], true)
    const nextRouter = createTestRouter()
    await nextRouter.push('/ledger/accounts/bank-1')
    await nextRouter.isReady()
    const wrapper = mount(LedgerAccountDetailView, { global: { plugins: [nextRouter] } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get(`[data-testid="ledger-account-recent-transaction-row-${recent.id}"]`).trigger('click')
    const detail = wrapper.findComponent(LedgerTransactionDetailSheet)
    api.getLedgerAccountTransactions.mockResolvedValueOnce({
      account: restored,
      hasHistory: true,
      movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 0 },
      transactions: [recent],
      transactionBalances: [],
      page: { nextCursor: null },
    })
    api.getLedgerAccountBalanceTrend.mockResolvedValueOnce({ range: 30, points: [] })

    detail.vm.$emit('updated', recent)
    await flushPromises()

    expect(wrapper.findAll('button').some((button) => button.text() === '编辑账户')).toBe(true)
    expect(wrapper.findAll('button').some((button) => button.text() === '恢复账户')).toBe(false)
  })
})
