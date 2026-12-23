import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type {
  LedgerAccountTransactionsDto,
  LedgerTransactionDto,
  LedgerTransactionQuery,
} from '../../../../shared/ledgerProtocol'
import { useAccountTransactionHistory } from '../useAccountTransactionHistory'

const account: LedgerAccountTransactionsDto['account'] = {
  id: 'a', name: 'Checking', type: 'bank', nature: 'asset', currency: 'CNY',
  currencyExponent: 2, openingDate: '2026-01-01', openingBalanceMinor: 100,
  currentBalanceMinor: 300, archivedAt: null, version: 1, createdAt: 0, updatedAt: 0, note: '',
}

function expense(id: string): LedgerTransactionDto {
  return {
    id, type: 'expense', amountMinor: 900, categoryId: 'food', accountId: 'a', excludedFromStatistics: false,
    occurredAt: 100, payee: '', note: '', createdAt: 100, updatedAt: 100, version: 1, deletedAt: null,
  }
}

function page(ids: string[], nextCursor: string | null, balances = [731, 0, -75]): LedgerAccountTransactionsDto {
  const transactions = ids.map(expense)
  return {
    account, hasHistory: true,
    movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 0 },
    transactions,
    transactionBalances: transactions.slice(0, balances.length).map(({ id }, i) => ({
      transactionId: id, balanceMinor: balances[i]!,
    })),
    page: { nextCursor },
  }
}

function deferredPage() {
  let resolve!: (page: LedgerAccountTransactionsDto) => void
  const promise = new Promise<LedgerAccountTransactionsDto>((accept) => { resolve = accept })
  return { promise, resolve }
}

function setup() {
  const selected = ref('a')
  const api = vi.fn<(id: string, query: LedgerTransactionQuery) => Promise<LedgerAccountTransactionsDto>>()
  const loading = ref(false)
  const history = useAccountTransactionHistory(selected, () => 'a', loading, api)
  async function reload() {
    const generation = history.beginLoad()
    const result = await history.fetchTransactionHistory(selected.value, generation)
    if (history.isCurrentLoad(generation)) history.acceptHistory(result)
  }
  return { selected, api, history, loading, reload }
}

describe('useAccountTransactionHistory', () => {
  it('preserves server sequence, cursor and balances without filling gaps or replacing the overlap', async () => {
    const { api, history, reload } = setup()
    api.mockResolvedValueOnce(page(['z', 'a', 'n', 't', 'c'], 'opaque next', [601, 0, -75, 199, 333]))
    await reload()
    api.mockRejectedValueOnce(new Error('offline'))
    await history.loadMoreTransactions()
    expect(history.nextTransactionCursor.value).toBe('opaque next')
    expect(history.loadingMoreTransactions.value).toBe(false)

    const pending = deferredPage()
    api.mockReturnValueOnce(pending.promise)
    const more = history.loadMoreTransactions()
    await history.loadMoreTransactions()
    expect(history.loadingMoreTransactions.value).toBe(true)
    pending.resolve(page(['c', 'q', 'b', 'r'], null, [9900, 178, -235]))
    await more
    expect(history.recentTransactions.value.map(({ id }) => id)).toEqual(['z', 'a', 'n', 't', 'c', 'q', 'b', 'r'])
    expect([...history.transactionBalanceMap.value]).toEqual([
      ['z', 601], ['a', 0], ['n', -75], ['t', 199], ['c', 333], ['q', 178], ['b', -235],
    ])
    expect(history.transactionBalanceMap.value.has('r')).toBe(false)
    expect(history.nextTransactionCursor.value).toBeNull()
    await history.loadMoreTransactions()
    expect(api.mock.calls).toEqual([
      ['a', { limit: 5 }], ['a', { limit: 10, cursor: 'opaque next' }], ['a', { limit: 10, cursor: 'opaque next' }],
    ])
  })

  it('replaces the expanded range instead of mixing revised balances', async () => {
    const { api, history, reload } = setup()
    const first = page(['new', '4', '3', '2', '1'], 'cursor', [300])
    const changed = page(['old'], null, [1000])
    const fresh = page(['new', 'old'], null, [1200, 1000])
    api.mockResolvedValueOnce({ ...first, page: { ...first.page, revision: 1 } })
      .mockResolvedValueOnce({ ...changed, page: { ...changed.page, revision: 2 } })
      .mockResolvedValueOnce({ ...fresh, page: { ...fresh.page, revision: 2 } })
    await reload()
    await history.loadMoreTransactions()
    expect(api).toHaveBeenLastCalledWith('a', { limit: 15 })
    expect([...history.transactionBalanceMap.value]).toEqual([['new', 1200], ['old', 1000]])
    expect(history.nextTransactionCursor.value).toBeNull()
  })

  it('invalidates an outstanding append when refreshing expanded history and on unload', async () => {
    const { api, history, loading, reload } = setup()
    api.mockResolvedValueOnce(page(['5', '4', '3', '2', '1'], 'page-2'))
    await reload()
    api.mockResolvedValueOnce(page(['0'], 'old-tail'))
    await history.loadMoreTransactions()
    const pending = deferredPage()
    api.mockReturnValueOnce(pending.promise)
    const more = history.loadMoreTransactions()
    api.mockResolvedValueOnce(page(['5', '4', '2', '1', '0', '-1'], 'fresh-tail', [96, 63, 51, 17, 0, -81]))
    await reload()
    pending.resolve(page(['obsolete'], null))
    await more
    expect(api.mock.lastCall).toEqual(['a', { limit: 6 }])
    expect(history.recentTransactions.value.map(({ id }) => id)).toEqual(['5', '4', '2', '1', '0', '-1'])
    expect(history.nextTransactionCursor.value).toBe('fresh-tail')
    expect(history.transactionBalanceMap.value.get('-1')).toBe(-81)

    loading.value = true
    await history.loadMoreTransactions()
    expect(api).toHaveBeenCalledTimes(4)
    loading.value = false
    const leaving = deferredPage()
    api.mockReturnValueOnce(leaving.promise)
    const late = history.loadMoreTransactions()
    history.invalidateLoads()
    leaving.resolve(page(['after-leave'], null))
    await late
    expect(history.recentTransactions.value.map(({ id }) => id)).toEqual(['5', '4', '2', '1', '0', '-1'])
    expect(history.nextTransactionCursor.value).toBe('fresh-tail')
  })

  it('preserves the 200-row cap and stops following a stale cursor after account change', async () => {
    const { api, history, selected, reload } = setup()
    const sequenceIds = (start: number, count: number) => Array.from({ length: count }, (_, i) => String(start + i))
    api.mockResolvedValueOnce(page(sequenceIds(0, 5), '5'))
    await reload()
    for (let start = 5; start < 205; start += 10) {
      api.mockResolvedValueOnce(page(sequenceIds(start, 10), String(start + 10)))
      await history.loadMoreTransactions()
    }
    api.mockResolvedValueOnce(page(sequenceIds(0, 200), '200'))
    api.mockResolvedValueOnce(page(sequenceIds(200, 5), '205'))
    await reload()
    expect(api.mock.calls.slice(-2)).toEqual([['a', { limit: 200 }], ['a', { limit: 5, cursor: '200' }]])
    expect(history.recentTransactions.value.map(({ id }) => id)).toEqual(sequenceIds(0, 205))

    const pending = deferredPage()
    api.mockReturnValueOnce(pending.promise)
    const old = reload()
    selected.value = 'b'
    history.resetPagination()
    api.mockResolvedValueOnce({ ...page(['b-1'], null), account: { ...account, id: 'b' } })
    await reload()
    pending.resolve(page(sequenceIds(0, 200), 'stale'))
    await old
    expect(api.mock.calls.slice(-2)).toEqual([['a', { limit: 200 }], ['b', { limit: 5 }]])
    expect(history.recentTransactions.value.map(({ id }) => id)).toEqual(['b-1'])
    expect(history.nextTransactionCursor.value).toBeNull()
  })
})
