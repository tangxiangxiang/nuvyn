import { ledgerTransactionContributesToStatistics } from '../../shared/ledgerAnalytics.js'
import type { LedgerTransferKind } from '../../shared/ledgerProtocol.js'
import type { LedgerFinanceDetailsQuery } from '../../shared/ledgerAiAnalysis.js'
import type { LedgerAiContext } from './aiContext.js'
import { transactionEffectForAccount } from './balance.js'
import type { LedgerAccount, LedgerTransaction, TransferTransaction } from './domain.js'
import type { FinanceTextPolicy } from './financeText.js'
import { checkedAddMinor, checkedNetSumMinor, checkedSubMinor } from './money.js'
import { projectLedgerStatistics, projectTransferBundle } from './projections.js'
import { localDateRange } from './time.js'
import { transactionAmountSearchMinor, transactionSearchType, transactionSearchTypes } from './transactionSearch.js'

const DEFAULT_PAGE_SIZE = 16
// Leave space for coverage, totals and the agent envelope under its 12 kB cap.
const MAX_PAGE_ROWS_BYTES = 9_000
const MAX_NOTE_BYTES = 7_000
export const foldLedgerFinanceSearch = (value: string) => value.replace(/[A-Z]/g, (char) => char.toLowerCase())

type TextField = 'payee' | 'note' | 'location' | 'accountName' | 'fromAccountName' | 'toAccountName' | 'categoryName'
type SearchEvidence = {
  field: TextField | 'type' | 'amount'
  source: 'transaction' | 'companion'
  match?: { value: string; index: number }
}

type LogicalTransaction = {
  row: LedgerTransaction
  companions: LedgerTransaction[]
}

function accountIds(row: LedgerTransaction): readonly string[] {
  return row.type === 'transfer' ? [row.fromAccountId, row.toAccountId] : [row.accountId]
}

function categoryId(row: LedgerTransaction): string | undefined {
  return row.type === 'income' || row.type === 'expense' ? row.categoryId : undefined
}

function naturalBalanceDelta({ row, companions }: LogicalTransaction, account: LedgerAccount): number {
  return checkedNetSumMinor([row, ...companions].map((member) => transactionEffectForAccount(member, account)))
}

function movement(matches: readonly LogicalTransaction[], account: LedgerAccount) {
  let inflowMinor = 0
  let outflowMinor = 0
  const effects: number[] = []
  for (const match of matches) {
    const delta = naturalBalanceDelta(match, account)
    effects.push(delta)
    if (match.row.type === 'adjustment') continue
    // Net each logical transaction first, so a repayment rebate reduces the debit.
    const flow = account.nature === 'asset' ? delta : -delta
    if (flow > 0) inflowMinor = checkedAddMinor(inflowMinor, flow)
    if (flow < 0) outflowMinor = checkedAddMinor(outflowMinor, -flow)
  }
  return { accountId: account.id, inflowMinor, outflowMinor, naturalBalanceDeltaMinor: checkedNetSumMinor(effects) }
}

export function createFinanceDetails(context: LedgerAiContext, text: FinanceTextPolicy) {
  const { accounts, categories, transactions, excluded, settings } = context
  const accountName = (id: string) => accounts.get(id)?.name ?? ''
  const categoryName = (id: string) => categories.get(id)?.name ?? ''
  let logicalRows: LogicalTransaction[] | undefined

  function indexTransactions(): LogicalTransaction[] {
    const groups = new Map<string, LedgerTransaction[]>()
    const rows: LedgerTransaction[] = []
    for (const row of transactions.values()) {
      if (row.deletedAt !== null) continue
      if (row.groupId !== undefined && (row.type === 'income' || row.type === 'expense')) {
        const members = groups.get(row.groupId) ?? []
        members.push(row)
        groups.set(row.groupId, members)
      } else {
        rows.push(row)
      }
    }
    rows.sort((a, b) => b.occurredAt - a.occurredAt || b.createdAt - a.createdAt
      || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    return rows.map((row) => ({
      row,
      companions: row.type === 'transfer' && row.groupId !== undefined ? groups.get(row.groupId) ?? [] : [],
    }))
  }

  function searchableFields(row: LedgerTransaction): [TextField, string][] {
    const fields: [TextField, string][] = [['note', row.note], ['location', row.location ?? '']]
    if (row.type !== 'adjustment') fields.push(['payee', row.payee])
    if (row.type === 'transfer') {
      fields.push(['fromAccountName', accountName(row.fromAccountId)], ['toAccountName', accountName(row.toAccountId)])
    } else {
      fields.push(['accountName', accountName(row.accountId)])
      if (row.type !== 'adjustment') fields.push(['categoryName', categoryName(row.categoryId)])
    }
    return fields
  }

  function transferAmounts(row: TransferTransaction, companions: LedgerTransaction[]) {
    const bundle = projectTransferBundle(row, companions)
    return { fromMinor: bundle?.totalMinor ?? row.amountMinor, toMinor: row.amountMinor, chargeMinor: bundle?.chargeMinor ?? 0 }
  }

  type Match = LogicalTransaction & { evidence: SearchEvidence[] }

  function select(query: Omit<LedgerFinanceDetailsQuery, 'kind' | 'offset' | 'limit' | 'includeNote'>) {
    const from = query.from ? localDateRange(query.from, settings.timezone).startMs : -Infinity
    const to = query.to ? localDateRange(query.to, settings.timezone).endMs : Infinity
    const needle = query.search ?? ''
    const types = transactionSearchTypes(needle)
    const amount = transactionAmountSearchMinor(query.search, settings.baseCurrency)
    const inRange = (row: LedgerTransaction) => row.occurredAt >= from && row.occurredAt < to
    const inAccount = (row: LedgerTransaction) => query.accountId === undefined || accountIds(row).includes(query.accountId)
    const matchesType = (row: LedgerTransaction, hasCharges: boolean) => query.type === undefined
      || (query.type === 'expense'
        ? transactionSearchType(row) === 'expense' || (row.type === 'transfer' && hasCharges)
        : row.type === query.type && (row.type !== 'income' || row.groupId === undefined))
    const inCategory = (row: LedgerTransaction) => query.categoryId === undefined || categoryId(row) === query.categoryId

    function matchSearch(logical: LogicalTransaction): SearchEvidence[] {
      const evidence = new Map<string, SearchEvidence>()
      for (const row of [logical.row, ...logical.companions]) {
        const source = row === logical.row ? 'transaction' : 'companion'
        for (const [field, value] of searchableFields(row)) {
          const index = foldLedgerFinanceSearch(value).indexOf(needle)
          if (index === -1) continue
          const key = field + ':' + source
          if (!evidence.has(key)) evidence.set(key, { field, source, match: { value, index } })
        }
        if (types.includes(transactionSearchType(row))) evidence.set('type:' + source, { field: 'type', source })
        if (amount !== undefined && Math.abs(row.amountMinor) === amount) {
          evidence.set('amount:' + source, { field: 'amount', source })
        }
      }
      if (amount !== undefined && logical.row.type === 'transfer' && logical.companions.length
        && transferAmounts(logical.row, logical.companions).fromMinor === amount) {
        evidence.set('amount:transaction', { field: 'amount', source: 'transaction' })
      }
      return [...evidence.values()]
    }

    const matched: Match[] = []
    const statisticalRows: LedgerTransaction[] = []
    let statisticsExcludedCount = 0
    const actualTransferTotals = {
      general: { count: 0, fromMinor: 0, toMinor: 0, chargeMinor: 0 },
      repayment: { count: 0, fromMinor: 0, toMinor: 0, chargeMinor: 0 },
      withdrawal: { count: 0, fromMinor: 0, toMinor: 0, chargeMinor: 0 },
    } satisfies Record<LedgerTransferKind, { count: number; fromMinor: number; toMinor: number; chargeMinor: number }>
    const account = query.accountId === undefined ? undefined : accounts.get(query.accountId)

    for (const logical of logicalRows ??= indexTransactions()) {
      const { row, companions } = logical
      if (!inRange(row) || !inAccount(row)) continue
      if (query.transferKind !== undefined && (row.type !== 'transfer' || row.transferKind !== query.transferKind)) continue
      const hasCharges = companions.length > 0
      if (!matchesType(row, hasCharges)) continue
      if (!inCategory(row) && !companions.some(inCategory)) continue

      const evidence = needle ? matchSearch(logical) : []
      if (needle && evidence.length === 0) continue
      matched.push({ ...logical, evidence })

      // A logical match makes all its members eligible. Explicit filters still
      // restrict statistical contributions, as in the Transactions table.
      const members = [row, ...companions]
      const contributions = members.filter((member) =>
        inRange(member) && inAccount(member) && matchesType(member, hasCharges) && inCategory(member))
      statisticalRows.push(...contributions)
      if (contributions.includes(row) && excluded.has(row.id) && ledgerTransactionContributesToStatistics(row)) {
        statisticsExcludedCount++
      }

      if (row.type === 'transfer') {
        const totals = actualTransferTotals[row.transferKind]
        const amounts = transferAmounts(row, companions)
        totals.count++
        totals.fromMinor = checkedAddMinor(totals.fromMinor, amounts.fromMinor)
        totals.toMinor = checkedAddMinor(totals.toMinor, amounts.toMinor)
        totals.chargeMinor = checkedAddMinor(totals.chargeMinor, amounts.chargeMinor)
      }
    }

    const { summary } = projectLedgerStatistics(statisticalRows, excluded, categories)
    return {
      matched,
      summary: { ...summary, statisticsExcludedCount },
      actualTransferTotals,
      ...(account ? { accountMovement: movement(matched, account) } : {}),
    }
  }

  function detail(logical: Match, query: LedgerFinanceDetailsQuery, account?: LedgerAccount) {
    const { row, companions, evidence } = logical
    const matchEvidence = evidence.map(({ field, source, match }) => {
      if (!match || !text.canDisclose(match.value)) return { field, source }
      const { value, index } = match
      const start = Math.max(0, index - 24)
      const end = Math.min(value.length, index + (query.search?.length ?? 0) + 24, start + 128)
      return {
        field, source,
        text: (start ? '…' : '') + value.slice(start, end) + (end < value.length ? '…' : ''),
      }
    })
    const noteMatch = evidence.find(({ field }) => field === 'note')
    const noteValue = noteMatch?.match?.value ?? row.note
    let note: string | undefined
    let noteOmitted: 'sensitive' | 'too_large' | undefined
    if (query.includeNote && noteValue) {
      if (!text.canDisclose(noteValue)) noteOmitted = 'sensitive'
      else if (Buffer.byteLength(JSON.stringify(noteValue)) > MAX_NOTE_BYTES) noteOmitted = 'too_large'
      else note = noteValue
    }
    const common = {
      id: row.id,
      occurredAt: row.occurredAt,
      amountMinor: row.amountMinor,
      excludedFromStatistics: excluded.has(row.id),
      ...(row.type !== 'adjustment' && row.payee ? { payee: text.label(row.payee) } : {}),
      ...(note === undefined ? {} : { note, ...(noteMatch?.source === 'companion' ? { noteSource: 'companion' } : {}) }),
      ...(noteOmitted ? { noteOmitted } : {}),
      ...(evidence.length ? {
        matchedFields: [...new Set(evidence.map(({ field }) => field))],
        matchEvidence,
      } : {}),
      ...(account ? {
        accountNaturalBalanceDeltaMinor: naturalBalanceDelta(logical, account),
      } : {}),
    }
    if (row.type === 'transfer') {
      return {
        ...common,
        type: row.type,
        transferKind: row.transferKind,
        ...(row.feeMode ? { feeMode: row.feeMode } : {}),
        fromAccountId: row.fromAccountId,
        fromAccountName: text.label(accountName(row.fromAccountId)),
        toAccountId: row.toAccountId,
        toAccountName: text.label(accountName(row.toAccountId)),
        actual: transferAmounts(row, companions),
        charges: companions.flatMap((companion) => {
          if (companion.type !== 'income' && companion.type !== 'expense') return []
          return [{
            categoryId: companion.categoryId,
            categoryName: text.label(categoryName(companion.categoryId)),
            amountMinor: companion.type === 'income' ? checkedSubMinor(0, companion.amountMinor) : companion.amountMinor,
            excludedFromStatistics: excluded.has(companion.id),
          }]
        }),
      }
    }
    return {
      ...common,
      type: row.type,
      accountId: row.accountId,
      accountName: text.label(accountName(row.accountId)),
      ...(row.type === 'adjustment' ? {} : { categoryId: row.categoryId, categoryName: text.label(categoryName(row.categoryId)) }),
    }
  }

  let selection: { key: string; result: ReturnType<typeof select> } | undefined

  return (query: LedgerFinanceDetailsQuery, delivery?: { maxRows: number; maxBytes: number }) => {
    const { offset, limit, includeNote: _includeNote, kind: _kind, ...filters } = query
    const pageSize = Math.min(limit ?? DEFAULT_PAGE_SIZE, delivery?.maxRows ?? DEFAULT_PAGE_SIZE)
    const byteBudget = delivery ? Math.max(0, delivery.maxBytes - 2_000) : MAX_PAGE_ROWS_BYTES
    const key = JSON.stringify(filters)
    if (selection?.key !== key) selection = { key, result: select(filters) }
    const { matched, ...totals } = selection.result
    const account = query.accountId === undefined ? undefined : accounts.get(query.accountId)
    const page: ReturnType<typeof detail>[] = []
    let bytes = 0
    for (const match of matched.slice(offset, offset + pageSize)) {
      let entry = detail(match, query, account)
      let size = Buffer.byteLength(JSON.stringify(entry)) + 1
      if (size > byteBudget && entry.note !== undefined) {
        const { note: _note, noteSource: _noteSource, ...rest } = entry
        entry = { ...rest, noteOmitted: 'too_large' }
        size = Buffer.byteLength(JSON.stringify(entry)) + 1
      }
      if (bytes + size > byteBudget) {
        break
      }
      bytes += size
      page.push(entry)
    }
    const nextOffset = offset + page.length < matched.length ? offset + page.length : null
    return {
      ...totals,
      from: query.from ?? null,
      to: query.to ?? null,
      count: matched.length,
      matchedCount: matched.length,
      nextOffset,
      coverage: {
        searchedAll: true as const,
        matchedCount: matched.length,
        returnedCount: page.length,
        detailsComplete: offset === 0 && nextOffset === null,
        nextOffset,
      },
      transactions: page,
    }
  }
}
