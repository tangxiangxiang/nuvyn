import { computed, ref, type Ref } from 'vue'
import type {
  LedgerAccountTransactionBalance,
  LedgerAccountTransactionsDto,
  LedgerTransactionDto,
  LedgerTransactionQuery,
} from '../../../shared/ledgerProtocol'

export function useAccountTransactionHistory(
  accountId: Readonly<Ref<string>>,
  loadedAccountId: () => string | undefined,
  loading: Readonly<Ref<boolean>>,
  getAccountTransactions: (id: string, query: LedgerTransactionQuery) => Promise<LedgerAccountTransactionsDto>,
) {
  const recentTransactions = ref<readonly LedgerTransactionDto[]>([])
  const recentTransactionBalances = ref<readonly LedgerAccountTransactionBalance[]>([])
  const nextTransactionCursor = ref<string | null>(null)
  const loadingMoreTransactions = ref(false)
  const initialTransactionLimit = 5
  const moreTransactionLimit = 10
  const accountTransactionPageLimit = 200
  let expandedTransactionLimit = initialTransactionLimit
  let loadSequence = 0
  let revision: number | undefined

  const transactionBalanceMap = computed(() => new Map(
    recentTransactionBalances.value.map((entry) => [entry.transactionId, entry.balanceMinor]),
  ))

  // The page shares this generation with its coordinated account and trend reload.
  function beginLoad(): number {
    const sequence = ++loadSequence
    loadingMoreTransactions.value = false
    return sequence
  }

  function isCurrentLoad(sequence: number): boolean {
    return sequence === loadSequence
  }

  function invalidateLoads(): void {
    loadSequence += 1
  }

  function resetPagination(): void {
    expandedTransactionLimit = initialTransactionLimit
    revision = undefined
    nextTransactionCursor.value = null
  }

  async function fetchTransactionHistory(id: string, sequence: number, limit = expandedTransactionLimit) {
    // Restart once if the ledger changed while reading a multi-page expansion.
    const result = await readRange(id, sequence, limit) ?? await readRange(id, sequence, limit)
    if (!result) throw new Error('Ledger changed during pagination')
    return result
  }

  async function readRange(id: string, sequence: number, limit: number) {
    const firstPage = await getAccountTransactions(id, { limit: Math.min(limit, accountTransactionPageLimit) })
    const transactions = [...firstPage.transactions]
    const transactionBalances = [...firstPage.transactionBalances]
    let nextCursor = firstPage.page.nextCursor
    while (nextCursor && transactions.length < limit && sequence === loadSequence && id === accountId.value) {
      const page = await getAccountTransactions(id, {
        limit: Math.min(limit - transactions.length, accountTransactionPageLimit),
        cursor: nextCursor,
      })
      if (sequence !== loadSequence || id !== accountId.value) throw new Error('Superseded history request')
      if (page.page.revision !== firstPage.page.revision) return null
      transactions.push(...page.transactions)
      transactionBalances.push(...page.transactionBalances)
      nextCursor = page.page.nextCursor
    }
    return { ...firstPage, transactions, transactionBalances, nextCursor }
  }

  function acceptHistory(history: Awaited<ReturnType<typeof fetchTransactionHistory>>): void {
    revision = history.page.revision
    recentTransactions.value = history.transactions
    recentTransactionBalances.value = history.transactionBalances
    nextTransactionCursor.value = history.nextCursor
  }

  async function loadMoreTransactions() {
    const cursor = nextTransactionCursor.value
    const id = accountId.value
    if (!cursor || loading.value || loadingMoreTransactions.value || loadedAccountId() !== id) return
    const sequence = loadSequence
    loadingMoreTransactions.value = true
    try {
      const page = await getAccountTransactions(id, { limit: moreTransactionLimit, cursor })
      if (sequence !== loadSequence || id !== accountId.value) return

      if (page.page.revision !== revision) {
        const history = await fetchTransactionHistory(id, sequence, expandedTransactionLimit + moreTransactionLimit)
        if (sequence !== loadSequence || id !== accountId.value) return
        acceptHistory(history)
        expandedTransactionLimit = Math.max(initialTransactionLimit, history.transactions.length)
        return history
      }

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

  return {
    recentTransactions: recentTransactions as Readonly<Ref<readonly LedgerTransactionDto[]>>,
    nextTransactionCursor: nextTransactionCursor as Readonly<Ref<string | null>>,
    loadingMoreTransactions: loadingMoreTransactions as Readonly<Ref<boolean>>,
    initialTransactionLimit, transactionBalanceMap,
    beginLoad, isCurrentLoad, invalidateLoads, resetPagination,
    fetchTransactionHistory, acceptHistory, loadMoreTransactions,
  }
}
