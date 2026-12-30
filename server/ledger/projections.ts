/**
 * Live Ledger read projections.
 *
 * Repository methods own SQL filtering and ordering. This module owns the
 * read-model composition and all checked financial arithmetic, while the
 * natural-balance engine remains the only authority for account effects.
 */

import { transferCompanion } from './transferGroup.js'
import { Temporal } from '@js-temporal/polyfill'
import { toLedgerAnalysisTransaction } from '../../shared/ledgerAnalysis.js'
import type { LedgerAiAnalysisScope, LedgerAiAnalysisSnapshot } from '../../shared/ledgerAiAnalysis.js'
import { currencyExponentFor } from '../../shared/ledgerCurrency.js'
import type {
  LedgerAccountDto,
  LedgerAccountBalanceTrendDto,
  LedgerAccountBalanceTrendRange,
  LedgerAccountBalanceTrendPoint,
  LedgerAccountSummary,
  LedgerAccountTransactionsDto,
  LedgerCategoryKind,
  LedgerCategorySlice,
  LedgerCashflowSummary,
  LedgerFinanceCalendarDto,
  LedgerPageInfo,
  LedgerMovementSummary,
  LedgerOverviewContext,
  LedgerOverviewDto,
  LedgerOverviewScope,
  LedgerPeriodName,
  LedgerPeriodSummary,
  LedgerTransactionDto,
  LedgerTransactionPageDto,
  LedgerTransactionQuery,
  LedgerTransferBundleSummary,
  LedgerTrendPoint,
  LedgerWealthTrendDto,
  LedgerWealthTrendPoint,
} from '../../shared/ledgerProtocol.js'
import {
  ledgerCategoryShareBasisPoints,
  ledgerPositiveCategoryTotalMinor,
  ledgerTransactionContributesToStatistics,
} from '../../shared/ledgerAnalytics.js'
import {
  deriveCurrentBalance,
  transactionEffectForAccount,
} from './balance.js'
import {
  LedgerError,
  ledgerValidationError,
} from './errors.js'
import type {
  LedgerAccount,
  LedgerCategory,
  LedgerSettings,
  LedgerTransaction,
  TransferTransaction,
} from './domain.js'
import {
  checkedAddMinor,
  checkedSubMinor,
  checkedResult,
  checkedSumMinor,
} from './money.js'
import {
  calendarMonthRangesForLocalDate,
  calendarDayPointsForInstant,
  openingBoundaryMs,
  ledgerLocalDateForInstant,
  localDateRange,
  monthRange,
  parseLedgerLocalDate,
  periodRangesForLocalDate,
  assertUtcMilliseconds,
} from './time.js'
import {
  LEDGER_LIST_LIMIT_DEFAULT,
  LEDGER_LIST_LIMIT_MAX,
  parseLedgerTransactionCursor,
} from './validation.js'
import type {
  LedgerRepository,
  LedgerTransactionQueryOptions,
} from './repository.js'
import { isLogicalTransactionQuery } from './repository.js'
import { transactionAmountSearchMinor } from './transactionSearch.js'

const PERIOD_ORDER = ['today', 'week', 'month', 'year'] as const
const RECENT_TRANSACTION_LIMIT = 5

export function projectTransferBundle(
  transfer: TransferTransaction,
  members: readonly LedgerTransaction[],
): LedgerTransferBundleSummary | undefined {
  const chargeMinor = checkedSumMinor(
    members
      .filter((member) => member.type === 'expense' || member.type === 'income')
      .map((member) => member.type === 'income' ? -member.amountMinor : member.amountMinor),
  )
  if (chargeMinor === 0) return undefined
  return { chargeMinor, totalMinor: checkedAddMinor(transfer.amountMinor, chargeMinor) }
}

export interface LedgerOverviewInput {
  readonly scope: LedgerOverviewScope
  readonly anchorDate?: string
}

export interface LedgerProjectionDependencies {
  readonly now?: () => number
}

export interface LedgerProjections {
  listTransactions(query: LedgerTransactionQuery, options?: { includeSummary?: boolean }): LedgerTransactionPageDto
  getAccountTransactions(
    accountId: string,
    query: LedgerTransactionQuery,
  ): LedgerAccountTransactionsDto
  getAccountBalanceTrend(
    accountId: string,
    range: LedgerAccountBalanceTrendRange,
  ): LedgerAccountBalanceTrendDto
  getAnalysisSnapshot(scope: LedgerAiAnalysisScope): LedgerAiAnalysisSnapshot
  getOverview(input: LedgerOverviewInput): LedgerOverviewDto
  getFinanceCalendar(month: string, visibleStartDate: string, visibleEndDate: string): LedgerFinanceCalendarDto
  getWealthTrend(months: number, anchorDate?: string): LedgerWealthTrendDto
  getTrend(months: number, anchorDate?: string): readonly LedgerTrendPoint[]
}

interface AccountProjectionState {
  readonly account: LedgerAccount
  readonly transactions: readonly LedgerTransaction[]
  readonly currentBalanceMinor: number
}

interface ProjectedTransactionPage {
  readonly rows: readonly LedgerTransaction[]
  readonly page: LedgerPageInfo
  readonly excludedIds: ReadonlySet<string>
}

function notFound(entity: string): never {
  throw new LedgerError('ledger-not-found', 404, `${entity} was not found`)
}

function projectionInvariant(message: string): never {
  // Persistence/domain corruption is not a client validation failure. The
  // route error boundary maps this opaque internal failure to generic 500.
  throw new Error(`Ledger projection invariant violated: ${message}`)
}

export function transactionDto(
  transaction: LedgerTransaction,
  excludedFromStatistics: boolean,
): LedgerTransactionDto {
  const base = {
    id: transaction.id,
    ...(transaction.groupId ? { groupId: transaction.groupId } : {}),
    excludedFromStatistics,
    amountMinor: transaction.amountMinor,
    occurredAt: transaction.occurredAt,
    location: transaction.location,
    note: transaction.note,
    deletedAt: transaction.deletedAt,
    version: transaction.version,
    createdAt: transaction.createdAt,
    updatedAt: transaction.updatedAt,
  }

  switch (transaction.type) {
    case 'income':
      return {
        ...base,
        type: 'income',
        ...(transaction.deductions?.length ? { deductions: transaction.deductions } : {}),
        accountId: transaction.accountId,
        categoryId: transaction.categoryId,
        payee: transaction.payee,
      }
    case 'expense':
      return {
        ...base,
        type: 'expense',
        ...(transaction.excludedFromBudget ? { excludedFromBudget: true } : {}),
        accountId: transaction.accountId,
        categoryId: transaction.categoryId,
        payee: transaction.payee,
      }
    case 'transfer':
      return {
        ...base,
        type: 'transfer',
        transferKind: transaction.transferKind,
        ...(transaction.interestExcludedFromBudget ? { interestExcludedFromBudget: true } : {}),
        ...(transaction.feeMode ? { feeMode: transaction.feeMode } : {}),
        fromAccountId: transaction.fromAccountId,
        toAccountId: transaction.toAccountId,
        payee: transaction.payee,
      }
    case 'adjustment':
      return {
        ...base,
        type: 'adjustment',
        accountId: transaction.accountId,
        adjustmentCalculatedBalanceMinor: transaction.adjustmentCalculatedBalanceMinor,
        adjustmentTargetBalanceMinor: transaction.adjustmentTargetBalanceMinor,
      }
  }
}

function accountDto(
  account: LedgerAccount,
  currentBalanceMinor: number,
): LedgerAccountDto {
  return {
    id: account.id,
    name: account.name,
    type: account.type,
    nature: account.nature,
    ...(account.icon && account.icon !== 'wallet' ? { icon: account.icon } : {}),
    openingBalanceMinor: account.openingBalanceMinor,
    openingDate: account.openingDate,
    currency: account.currency,
    currencyExponent: currencyExponentFor(account.currency),
    note: account.note,
    ...(account.cardNumber ? { cardNumber: account.cardNumber } : {}),
    archivedAt: account.archivedAt,
    version: account.version,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    currentBalanceMinor,
  }
}

/** Current Ledger balances include every active entry, even future-dated ones. */
export function projectLedgerAccountOverview(
  states: readonly { account: LedgerAccount; currentBalanceMinor: number }[],
) {
  const assets = states.filter(({ account }) => account.nature === 'asset')
  const liabilities = states.filter(({ account }) => account.nature === 'liability')
  const assetTotalMinor = checkedSumMinor(assets.map(({ currentBalanceMinor }) => currentBalanceMinor))
  const liabilityTotalMinor = checkedSumMinor(liabilities.map(({ currentBalanceMinor }) => currentBalanceMinor))
  return {
    assetTotalMinor,
    liabilityTotalMinor,
    netWorthMinor: checkedSubMinor(assetTotalMinor, liabilityTotalMinor),
    assetAccountCount: assets.length,
    liabilityAccountCount: liabilities.length,
  }
}

function isWithinRange(value: number, range: { readonly startMs: number; readonly endMs: number }): boolean {
  return value >= range.startMs && value < range.endMs
}

function exclusiveInstant(instantMs: number): number {
  return assertUtcMilliseconds(instantMs + 1, 'projection now exclusive')
}

/** The expense contribution of one statistics-eligible transaction, excluding principal. */
export function ledgerExpenseContribution(transaction: LedgerTransaction): number | null {
  if (transaction.type === 'expense') return transaction.amountMinor
  if (transaction.type === 'income' && transaction.groupId !== undefined) return -transaction.amountMinor
  return null
}

function cashflowForTransactions(transactions: readonly LedgerTransaction[]): LedgerCashflowSummary {
  let incomeMinor = 0
  let expenseMinor = 0
  let repaymentMinor = 0

  for (const transaction of transactions) {
    const expense = ledgerExpenseContribution(transaction)
    if (expense !== null) {
      expenseMinor = checkedAddMinor(expenseMinor, expense)
    } else if (transaction.type === 'income') {
      incomeMinor = checkedAddMinor(incomeMinor, transaction.amountMinor)
    } else if (transaction.type === 'transfer' && transaction.transferKind === 'repayment') {
      repaymentMinor = checkedAddMinor(repaymentMinor, transaction.amountMinor)
    }
  }

  return {
    incomeMinor,
    expenseMinor,
    repaymentMinor,
    balanceMinor: checkedSubMinor(incomeMinor, expenseMinor),
  }
}

function statisticsTransactions(
  transactions: readonly LedgerTransaction[],
  excludedIds: ReadonlySet<string>,
): readonly LedgerTransaction[] {
  return transactions.filter((transaction) => !(
    excludedIds.has(transaction.id)
    && ledgerTransactionContributesToStatistics(transaction)
  ))
}

export function ledgerBudgetExpenseRange(start: string, end: string, timezone: string) {
  return { from: localDateRange(start, timezone).startMs, to: localDateRange(end, timezone).endMs }
}

type BudgetExpenseSource = {
  id: string
  occurredAt: number
  categoryId: string
  payee: string
  expenseMinor: number
  excludedFromBudget?: boolean
}

/** A fee or rebate contributes its signed amount, but opens its original transaction. */
export function projectLedgerBudgetExpenseSources(repository: LedgerRepository, range: { from: number; to: number }, options?: {
  omitRows?: boolean
  scope?: 'budget-expense' | 'budget-excluded'
  categoryId?: string
  visitContribution?: (row: BudgetExpenseSource) => void
}) {
  const expenses = new Map<string, BudgetExpenseSource>()
  let spentMinor = 0
  let excludedMinor = 0
  if (range.from === range.to) return { expenses, spentMinor, excludedMinor, excluded: new Set<string>() }
  const rows = repository.listActiveTransactionsInRange(range)
  const excluded = new Set(repository.listStatisticsExcludedTransactionIds(range))
  const parents = new Map<string, TransferTransaction>()
  for (const row of rows) {
    if (row.type === 'transfer' && row.groupId) parents.set(row.groupId, row)
  }
  for (const row of rows) {
    if ((row.type !== 'expense' && row.type !== 'income') || excluded.has(row.id)) continue
    const contribution = ledgerExpenseContribution(row)
    if (contribution === null) continue
    const parent = row.groupId ? parents.get(row.groupId) : undefined
    if (row.groupId && !parent) {
      throw new Error('Budget expense references an unavailable original transaction.')
    }
    const outside = row.type === 'expense' && (Boolean(row.excludedFromBudget)
      || (parent?.transferKind === 'repayment' && Boolean(parent.interestExcludedFromBudget)))
    if (outside) excludedMinor = checkedAddMinor(excludedMinor, contribution)
    else spentMinor = checkedAddMinor(spentMinor, contribution)
    if (options?.scope && (options.scope === 'budget-excluded') !== outside) continue
    const id = parent?.id ?? row.id
    const source = {
      id, occurredAt: row.occurredAt, categoryId: row.categoryId, payee: parent?.payee || row.payee,
      expenseMinor: contribution, ...(outside ? { excludedFromBudget: true } : {}),
    }
    options?.visitContribution?.(source)
    // Filter the contribution before folding the internal rows into their
    // original transaction; the original's own category may be unrelated.
    if (options?.omitRows || (options?.categoryId !== undefined && options.categoryId !== row.categoryId)) continue
    const existing = expenses.get(id)
    if (existing) existing.expenseMinor = checkedAddMinor(existing.expenseMinor, contribution)
    else expenses.set(id, source)
  }
  return { expenses, spentMinor, excludedMinor, excluded }
}

export function projectLedgerBudgetExpense(repository: LedgerRepository, start: string, end: string, timezone: string): number {
  const range = ledgerBudgetExpenseRange(start, end, timezone)
  return projectLedgerBudgetExpenseSources(repository, range, { omitRows: true }).spentMinor
}

export function categorySlicesForTransactions(
  transactions: readonly LedgerTransaction[],
  categories: ReadonlyMap<string, LedgerCategory>,
): { readonly income: readonly LedgerCategorySlice[]; readonly expense: readonly LedgerCategorySlice[] } {
  const groups: Record<LedgerCategoryKind, Map<string, number>> = {
    income: new Map(),
    expense: new Map(),
  }

  for (const transaction of transactions) {
    if (transaction.type !== 'income' && transaction.type !== 'expense') continue
    const categoryId = transaction.categoryId
    const category = categories.get(categoryId)
    if (category === undefined) {
      return projectionInvariant(`transaction ${transaction.id} references missing Category ${categoryId}`)
    }
    const isRepaymentRebate = transaction.type === 'income' && transaction.groupId !== undefined
    const categoryKind = isRepaymentRebate ? 'expense' : transaction.type
    if (category.kind !== categoryKind) {
      return projectionInvariant(`transaction ${transaction.id} has a mismatched Category kind`)
    }
    const amountMinor = isRepaymentRebate ? -transaction.amountMinor : transaction.amountMinor
    const previous = groups[categoryKind].get(categoryId) ?? 0
    groups[categoryKind].set(
      categoryId,
      checkedAddMinor(previous, amountMinor),
    )
  }

  const toSlices = (kind: LedgerCategoryKind): readonly LedgerCategorySlice[] => {
    const slices = Array.from(groups[kind], ([categoryId, amountMinor]) => {
      const category = categories.get(categoryId)
      if (category === undefined) {
        return projectionInvariant(`Category ${categoryId} disappeared while building breakdown`)
      }
      return {
        categoryId,
        name: category.name,
        kind: category.kind,
        amountMinor,
      }
    })

    slices.sort((left, right) => {
      if (left.amountMinor !== right.amountMinor) return left.amountMinor > right.amountMinor ? -1 : 1
      if (left.categoryId === right.categoryId) return 0
      return left.categoryId < right.categoryId ? -1 : 1
    })
    return slices
  }

  return {
    income: toSlices('income'),
    expense: toSlices('expense'),
  }
}

function transferChargesMinor(
  transactions: readonly LedgerTransaction[],
  categories: ReadonlyMap<string, LedgerCategory>,
): { repaymentInterestNetMinor: number; withdrawalFeeMinor: number } {
  const companions = transactions.filter((row) => row.groupId !== undefined)
  const expense = categorySlicesForTransactions(companions, categories).expense
  return {
    repaymentInterestNetMinor: expense.find(({ categoryId }) => categories.get(categoryId)?.systemKey === 'interest')?.amountMinor ?? 0,
    withdrawalFeeMinor: expense.find(({ categoryId }) => categories.get(categoryId)?.systemKey === 'fee')?.amountMinor ?? 0,
  }
}

export function projectLedgerStatistics(
  rows: readonly LedgerTransaction[],
  excludedIds: ReadonlySet<string>,
  categories: ReadonlyMap<string, LedgerCategory>,
) {
  const transactions = statisticsTransactions(rows, excludedIds)
  const cashflow = cashflowForTransactions(transactions)
  const { repaymentInterestNetMinor, withdrawalFeeMinor } = transferChargesMinor(transactions, categories)
  return {
    transactions,
    summary: {
      ...cashflow,
      balanceAfterRepaymentMinor: checkedSubMinor(cashflow.balanceMinor, cashflow.repaymentMinor),
      repaymentInterestNetMinor,
      repaymentOutflowMinor: checkedAddMinor(cashflow.repaymentMinor, repaymentInterestNetMinor),
      withdrawalFeeMinor,
    },
  }
}

function movementForAccount(
  account: LedgerAccount,
  transactions: readonly LedgerTransaction[],
  range: { readonly startMs: number; readonly endMs: number },
): LedgerMovementSummary {
  let balanceIncreaseMinor = 0
  let balanceDecreaseMinor = 0

  for (const transaction of transactions) {
    if (transaction.type === 'adjustment' || !isWithinRange(transaction.occurredAt, range)) continue
    const delta = transactionEffectForAccount(transaction, account)
    if (delta > 0) {
      balanceIncreaseMinor = checkedAddMinor(balanceIncreaseMinor, delta)
    } else if (delta < 0) {
      balanceDecreaseMinor = checkedAddMinor(
        balanceDecreaseMinor,
        checkedSubMinor(0, delta),
      )
    }
  }

  return { balanceIncreaseMinor, balanceDecreaseMinor }
}

function accountBalanceTrend(
  account: LedgerAccount,
  prefixBalanceMinor: number,
  transactions: readonly LedgerTransaction[],
  range: LedgerAccountBalanceTrendRange,
  calendarPoints: readonly { readonly date: string; readonly startMs: number }[],
  nowMs: number,
  timezone: string,
): LedgerAccountBalanceTrendDto {
  const sorted = [...transactions].sort(
    (left, right) => left.occurredAt - right.occurredAt
      || left.createdAt - right.createdAt
      || left.id.localeCompare(right.id),
  )
  let balance = BigInt(prefixBalanceMinor)
  let cursor = 0
  const points: LedgerAccountBalanceTrendPoint[] = []
  const nowExclusive = exclusiveInstant(nowMs)

  for (let index = 0; index < calendarPoints.length; index += 1) {
    const calendarPoint = calendarPoints[index]!
    const isToday = index === calendarPoints.length - 1
    const cutoff = isToday
      ? nowExclusive
      : localDateRange(calendarPoint.date, timezone).endMs
    while (cursor < sorted.length && sorted[cursor]!.occurredAt < cutoff) {
      balance += BigInt(transactionEffectForAccount(sorted[cursor]!, account))
      cursor += 1
    }
    points.push({
      date: calendarPoint.date,
      // Historical points are anchored at the next local day boundary. The
      // half-open cutoff above makes this the end-of-day balance without
      // manufacturing a 23:59:59.999 instant (which is not DST-safe).
      timestamp: isToday ? nowMs : cutoff,
      balanceMinor: calendarPoint.date < account.openingDate ? null : checkedResult(balance, 'daily balance'),
    })
  }

  return { range, points }
}

function periodSummary(
  period: LedgerPeriodName,
  range: { readonly startMs: number; readonly endMs: number },
  transactions: readonly LedgerTransaction[],
): LedgerPeriodSummary {
  const cashflow = cashflowForTransactions(
    transactions.filter((transaction) => isWithinRange(transaction.occurredAt, range)),
  )
  return {
    period,
    startAt: range.startMs,
    endAt: range.endMs,
    ...cashflow,
  }
}

function trendForRanges(
  ranges: readonly { readonly month: string; readonly startMs: number; readonly endMs: number }[],
  transactions: readonly LedgerTransaction[],
): readonly LedgerTrendPoint[] {
  return ranges.map((range) => {
    const monthTransactions = transactions.filter((transaction) => isWithinRange(transaction.occurredAt, range))
    return {
      month: range.month,
      startAt: range.startMs,
      endAt: range.endMs,
      ...cashflowForTransactions(monthTransactions),
    }
  })
}

function normalizeTransactionQuery(
  query: LedgerTransactionQuery,
  currency: string,
): LedgerTransactionQueryOptions {
  const limit = query.limit ?? LEDGER_LIST_LIMIT_DEFAULT
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LEDGER_LIST_LIMIT_MAX) {
    throw ledgerValidationError(
      `limit must be an integer from 1 to ${LEDGER_LIST_LIMIT_MAX}`,
      { field: 'limit' },
    )
  }

  return {
    type: (query.type === 'budget-expense' || query.type === 'budget-excluded') ? 'all' : query.type ?? 'all',
    accountId: query.accountId,
    categoryId: query.categoryId,
    groupId: query.groupId,
    from: query.from,
    to: query.to,
    search: query.search,
    searchAmountMinor: transactionAmountSearchMinor(query.search, currency),
    includeDeleted: query.includeDeleted ?? false,
    limit,
    offset: query.offset,
    cursor: query.cursor === undefined
      ? undefined
      : parseLedgerTransactionCursor(query.cursor),
    sortBy: query.sortBy,
    sortDirection: query.sortDirection,
  }
}

export function createLedgerProjections(
  repository: LedgerRepository,
  dependencies: LedgerProjectionDependencies = {},
): LedgerProjections {
  const now = dependencies.now ?? Date.now

  function requireSettings(): LedgerSettings {
    const settings = repository.getSettings()
    if (settings === null) notFound('Ledger Settings')
    return settings
  }

  function captureNow(): number {
    return assertUtcMilliseconds(now(), 'projection now')
  }

  function accountState(account: LedgerAccount): AccountProjectionState {
    const transactions = repository.listActiveTransactionsForAccount(account.id)
    return {
      account,
      transactions,
      currentBalanceMinor: deriveCurrentBalance(account, transactions),
    }
  }

  function transactionPage(
    query: LedgerTransactionQuery,
    currency: string,
    pageOptions: { readonly includeSummary?: boolean; readonly budgetRows?: string } = {},
  ): ProjectedTransactionPage {
    const queryOptions = { ...normalizeTransactionQuery(query, currency), budgetRows: pageOptions.budgetRows }
    const rows = repository.queryTransactions(queryOptions)
    const excludedIds = new Set(pageOptions.budgetRows === undefined ? repository.listStatisticsExcludedTransactionIds() : [])
    const summary = pageOptions.includeSummary === false
      ? null
      : repository.summarizeTransactions(queryOptions)
    const hasNextPage = rows.length > queryOptions.limit
    const returnedRows = hasNextPage ? rows.slice(0, queryOptions.limit) : rows
    const last = returnedRows[returnedRows.length - 1]
    const supportsCursor = queryOptions.sortBy !== 'amount'
      && queryOptions.sortDirection !== 'asc'
    return {
      rows: returnedRows,
      page: {
        ...(hasNextPage || query.cursor || query.offset ? { revision: repository.transactionRevision() } : {}),
        nextCursor: supportsCursor && hasNextPage && last !== undefined
          ? encodeCursor(last)
          : null,
        ...(summary ?? {}),
      },
      excludedIds,
    }
  }

  function transactionDtoWithBundle(
    transaction: LedgerTransaction,
    excludedIds: ReadonlySet<string>,
  ): LedgerTransactionDto {
    const dto = transactionDto(transaction, excludedIds.has(transaction.id))
    if (dto.type !== 'transfer' || transaction.type !== 'transfer' || transaction.groupId === undefined) return dto
    const members = repository.listTransactionsByGroupId(transaction.groupId)
    const charge = transferCompanion(transaction, members, repository)
    if (!charge) return projectionInvariant('inconsistent transfer group')
    const bundle = projectTransferBundle(transaction, members)
    if (bundle && excludedIds.has(charge.id)) return { ...dto, bundle: { ...bundle, chargeExcludedFromStatistics: true } }
    return bundle === undefined ? dto : { ...dto, bundle }
  }

  function encodeCursor(transaction: LedgerTransaction): string {
    const payload = JSON.stringify({
      v: 1,
      occurredAt: transaction.occurredAt,
      createdAt: transaction.createdAt,
      id: transaction.id,
    })
    return Buffer.from(payload, 'utf8').toString('base64url')
  }

  function listTransactions(query: LedgerTransactionQuery, options: { includeSummary?: boolean } = {}): LedgerTransactionPageDto {
    const settings = requireSettings()
    if (query.type === 'budget-expense' || query.type === 'budget-excluded') {
      const { from, to } = query
      if (from === undefined || to === undefined || from >= to || query.groupId !== undefined || query.includeDeleted) {
        throw ledgerValidationError('budget expenses require an active transaction date range')
      }
      const { expenses, excluded } = projectLedgerBudgetExpenseSources(repository, { from, to }, { scope: query.type })
      const budgetRows = JSON.stringify([...expenses.values()].map(row => [row.id, row.expenseMinor]))
      const page = transactionPage(query, settings.baseCurrency, { budgetRows })
      return {
        transactions: page.rows.map(row => ({
          ...transactionDto(row, excluded.has(row.id)), budgetExpenseMinor: expenses.get(row.id)!.expenseMinor,
        })),
        page: page.page,
      }
    }
    const page = transactionPage(query, settings.baseCurrency, options)
    return {
      transactions: page.rows.map(transaction => isLogicalTransactionQuery(query)
        ? transactionDtoWithBundle(transaction, page.excludedIds)
        : transactionDto(transaction, page.excludedIds.has(transaction.id))),
      page: page.page,
    }
  }

  function getAccountTransactions(
    accountId: string,
    query: LedgerTransactionQuery,
  ): LedgerAccountTransactionsDto {
    const settings = requireSettings()
    if (query.type === 'budget-expense' || query.type === 'budget-excluded') throw ledgerValidationError('budget expenses must use the transaction history')
    const account = repository.getAccount(accountId)
    if (account === null) notFound('Ledger Account')

    const nowMs = captureNow()
    const currentBalanceMinor = repository.getAccountBalanceBefore(account, exclusiveInstant(nowMs))
    const page = transactionPage({ ...query, accountId }, settings.baseCurrency, { includeSummary: false })
    const logical = isLogicalTransactionQuery(query)
    const balancesByPositionId = repository.getAccountBalancesAtPositions(account, page.rows, logical)
    const movementRange = monthRange(nowMs, settings.timezone)
    const movementTransactions = repository.listActiveTransactionsForAccountInRange(
      account.id,
      { from: movementRange.startMs, to: movementRange.endMs },
    )
    return {
      account: accountDto(account, currentBalanceMinor),
      hasHistory: repository.hasAccountHistory(account.id),
      movement: movementForAccount(
        account,
        movementTransactions,
        movementRange,
      ),
      transactionBalances: page.rows.map((transaction) => ({
        transactionId: transaction.id,
        balanceMinor: balancesByPositionId.get(transaction.id)
          ?? projectionInvariant(`missing balance for transaction ${transaction.id}`),
      })),
      transactions: page.rows.map((transaction) => logical
        ? transactionDtoWithBundle(transaction, page.excludedIds)
        : transactionDto(transaction, page.excludedIds.has(transaction.id))),
      page: page.page,
    }
  }

  function getAccountBalanceTrend(
    accountId: string,
    range: LedgerAccountBalanceTrendRange,
  ): LedgerAccountBalanceTrendDto {
    const settings = requireSettings()
    const account = repository.getAccount(accountId)
    if (account === null) notFound('Ledger Account')

    const nowMs = captureNow()
    const nowExclusive = exclusiveInstant(nowMs)
    // Retain every local day: sparse sampling can hide entire borrowing/repayment cycles.
    const calendarPoints = calendarDayPointsForInstant(
      range,
      range,
      nowMs,
      settings.timezone,
    )
    const firstPoint = calendarPoints[0]!
    const hasPrefix = account.openingDate < firstPoint.date
    const from = hasPrefix ? firstPoint.startMs : openingBoundaryMs(account.openingDate, settings.timezone)
    const trendTransactions = from < nowExclusive
      ? repository.listActiveTransactionsForAccountInRange(account.id, { from, to: nowExclusive })
      : []
    return accountBalanceTrend(
      account,
      hasPrefix ? repository.getAccountBalanceBefore(account, from) : account.openingBalanceMinor,
      trendTransactions,
      range,
      calendarPoints,
      nowMs,
      settings.timezone,
    )
  }

  function getOverview(input: LedgerOverviewInput): LedgerOverviewDto {
    const settings = requireSettings()
    const nowMs = captureNow()
    const todayDate = ledgerLocalDateForInstant(nowMs, settings.timezone)
    const resolvedAnchorDate = input.anchorDate === undefined
      ? todayDate
      : parseLedgerLocalDate(input.anchorDate, 'anchorDate')
    if (resolvedAnchorDate > todayDate) {
      throw new LedgerError(
        'ledger-validation-failed',
        400,
        'anchorDate cannot be in the future',
        { field: 'anchorDate' },
      )
    }

    const scope = input.scope
    const fixedPeriods = periodRangesForLocalDate(resolvedAnchorDate, settings.timezone)
    const trendRanges = calendarMonthRangesForLocalDate(12, resolvedAnchorDate, settings.timezone)
    const allAccounts = repository.listAccounts({ includeArchived: true })
    const accountStates = allAccounts.map(accountState)
    const activeAccounts = accountStates.filter((state) => state.account.archivedAt === null)
    const categories = new Map(
      repository.listCategories({ includeArchived: true }).map((category) => [category.id, category]),
    )

    const periodWindowStart = Math.min(
      trendRanges[0]!.startMs,
      ...Object.values(fixedPeriods).map((range) => range.startMs),
    )
    const periodWindowEnd = Math.max(
      trendRanges[trendRanges.length - 1]!.endMs,
      ...Object.values(fixedPeriods).map((range) => range.endMs),
    )
    const periodTransactions = repository.listActiveTransactionsInRange({
      from: periodWindowStart,
      to: periodWindowEnd,
    })
    const allTransactions = scope === 'all'
      ? repository.listActiveTransactionsInRange({ to: fixedPeriods.today.endMs })
      : null
    const excludedIds = new Set(repository.listStatisticsExcludedTransactionIds())

    const { assetTotalMinor, liabilityTotalMinor, netWorthMinor } = projectLedgerAccountOverview(accountStates)

    const scopedTransactions = scope === 'all'
      ? allTransactions!
      : periodTransactions.filter((transaction) => isWithinRange(
        transaction.occurredAt,
        fixedPeriods[scope],
      ))
    const analyticsPeriodTransactions = statisticsTransactions(periodTransactions, excludedIds)
    const analyticsScopedTransactions = statisticsTransactions(scopedTransactions, excludedIds)
    const month = monthRange(nowMs, settings.timezone)

    const accounts: readonly LedgerAccountSummary[] = activeAccounts.map((state) => ({
      ...accountDto(state.account, state.currentBalanceMinor),
      ...movementForAccount(state.account, state.transactions, month),
    }))

    return {
      context: {
        anchorDate: resolvedAnchorDate,
        todayDate,
        isToday: resolvedAnchorDate === todayDate,
        scope,
      } satisfies LedgerOverviewContext,
      currency: settings.baseCurrency,
      currencyExponent: currencyExponentFor(settings.baseCurrency),
      assetTotalMinor,
      liabilityTotalMinor,
      netWorthMinor,
      accounts,
      cashflow: cashflowForTransactions(analyticsScopedTransactions),
      categoryBreakdown: categorySlicesForTransactions(analyticsScopedTransactions, categories),
      periods: PERIOD_ORDER.map((period) => periodSummary(
        period,
        fixedPeriods[period],
        analyticsPeriodTransactions,
      )),
      trend: trendForRanges(trendRanges, analyticsPeriodTransactions),
      recentTransactions: repository
        .listRecentActiveTransactionsBefore(fixedPeriods.today.endMs, RECENT_TRANSACTION_LIMIT)
        .map((transaction) => transactionDtoWithBundle(transaction, excludedIds)),
    }
  }

  function getAnalysisSnapshot(scope: LedgerAiAnalysisScope): LedgerAiAnalysisSnapshot {
    const settings = requireSettings()
    const nowMs = captureNow()
    const startMs = localDateRange(scope.from, settings.timezone).startMs
    const endMs = localDateRange(scope.to, settings.timezone).endMs
    const maxRows = 10_000
    const rows = repository.listActiveTransactionsInRange({ from: startMs, to: endMs, limit: maxRows + 1 })
    if (rows.length > maxRows) {
      throw new LedgerError('ledger-validation-failed', 400, 'Ledger analysis range contains too many transactions')
    }

    const excludedIds = new Set(repository.listStatisticsExcludedTransactionIds({ from: startMs, to: endMs }))
    const categories = new Map(
      repository.listCategories({ includeArchived: true }).map((category) => [category.id, category]),
    )
    return projectLedgerAnalysis(settings, scope, rows, excludedIds, categories, nowMs)
  }

  function getTrend(months: number, anchorDate?: string): readonly LedgerTrendPoint[] {
    const settings = requireSettings()
    const nowMs = captureNow()
    const todayDate = ledgerLocalDateForInstant(nowMs, settings.timezone)
    const resolvedAnchorDate = anchorDate === undefined
      ? todayDate
      : parseLedgerLocalDate(anchorDate, 'anchorDate')
    if (resolvedAnchorDate > todayDate) {
      throw new LedgerError('ledger-validation-failed', 400, 'anchorDate cannot be in the future', { field: 'anchorDate' })
    }
    const excludedIds = new Set(repository.listStatisticsExcludedTransactionIds())
    return trendForRanges(
      calendarMonthRangesForLocalDate(months, resolvedAnchorDate, settings.timezone),
      statisticsTransactions(repository.listActiveTransactions(), excludedIds),
    )
  }

  function getFinanceCalendar(month: string, visibleStartDate: string, visibleEndDate: string): LedgerFinanceCalendarDto {
    if (!/^\d{4}-\d{2}$/.test(month)) {
      throw ledgerValidationError('month must use YYYY-MM', { field: 'month' })
    }
    const firstDate = Temporal.PlainDate.from(parseLedgerLocalDate(`${month}-01`, 'month'))
    const startDate = Temporal.PlainDate.from(parseLedgerLocalDate(visibleStartDate, 'from'))
    const endDate = Temporal.PlainDate.from(parseLedgerLocalDate(visibleEndDate, 'to'))
    const visibleDayCount = startDate.until(endDate).days + 1
    const lastMonthDate = firstDate.add({ months: 1 }).subtract({ days: 1 })
    if (visibleDayCount !== 42
      || Temporal.PlainDate.compare(startDate, firstDate) > 0
      || Temporal.PlainDate.compare(endDate, lastMonthDate) < 0) {
      throw ledgerValidationError('finance calendar range must contain 42 consecutive dates covering the month', { field: 'from' })
    }

    return repository.readSnapshot(() => {
      const settings = requireSettings()
      const range = {
        from: localDateRange(visibleStartDate, settings.timezone).startMs,
        to: localDateRange(visibleEndDate, settings.timezone).endMs,
      }
      const transactions = repository.listActiveTransactionsInRange(range)
      const excludedIds = new Set(repository.listStatisticsExcludedTransactionIds(range))
      const rowsByDate = new Map<string, LedgerTransaction[]>()

      for (const transaction of transactions) {
        const date = ledgerLocalDateForInstant(transaction.occurredAt, settings.timezone)
        const rows = rowsByDate.get(date) ?? []
        rows.push(transaction)
        rowsByDate.set(date, rows)
      }

      let incomeMinor = 0
      let expenseMinor = 0
      let repaymentMinor = 0
      const days = Array.from({ length: 42 }, (_, index) => {
        const date = startDate.add({ days: index }).toString()
        const summary = cashflowForTransactions(statisticsTransactions(rowsByDate.get(date) ?? [], excludedIds))
        if (date.startsWith(`${month}-`)) {
          incomeMinor = checkedAddMinor(incomeMinor, summary.incomeMinor)
          expenseMinor = checkedAddMinor(expenseMinor, summary.expenseMinor)
          repaymentMinor = checkedAddMinor(repaymentMinor, summary.repaymentMinor)
        }
        return { date, incomeMinor: summary.incomeMinor, expenseMinor: summary.expenseMinor, repaymentMinor: summary.repaymentMinor }
      })

      return {
        month,
        visibleStartDate,
        visibleEndDate,
        currency: settings.baseCurrency,
        currencyExponent: currencyExponentFor(settings.baseCurrency),
        timezone: settings.timezone,
        incomeMinor,
        expenseMinor,
        repaymentMinor,
        days,
      }
    })
  }

  function getWealthTrend(months: number, anchorDate?: string): LedgerWealthTrendDto {
    return repository.readSnapshot(() => {
      const nowMs = captureNow()
      return projectLedgerWealthTrend(
        requireSettings(), repository.listAccounts({ includeArchived: true }),
        (cutoff) => repository.iterateActiveTransactionsBefore(cutoff), nowMs, months, anchorDate,
      )
    })
  }

  return {
    listTransactions: (query, options) => repository.readSnapshot(() => listTransactions(query, options)),
    getAccountTransactions: (id, query) => repository.readSnapshot(() => getAccountTransactions(id, query)),
    getAccountBalanceTrend: (id, range) => repository.readSnapshot(() => getAccountBalanceTrend(id, range)),
    getOverview: input => repository.readSnapshot(() => getOverview(input)),
    getAnalysisSnapshot: scope => repository.readSnapshot(() => getAnalysisSnapshot(scope)),
    getTrend: (months, anchor) => repository.readSnapshot(() => getTrend(months, anchor)),
    getWealthTrend,
    getFinanceCalendar,
  }
}

/** Replay active accounting rows ordered by occurredAt, createdAt, then id. */
export function projectLedgerWealthTrend(
  settings: LedgerSettings,
  accountRows: Iterable<LedgerAccount>,
  transactionsBefore: (exclusiveEnd: number) => Iterable<LedgerTransaction>,
  nowMs: number,
  months: number,
  anchorDate?: string,
): LedgerWealthTrendDto {
  const { baseCurrency: currency, timezone } = settings
  const today = ledgerLocalDateForInstant(nowMs, timezone)
  const anchor = anchorDate === undefined ? today : parseLedgerLocalDate(anchorDate, 'anchorDate')
  if (anchor > today) {
    throw ledgerValidationError('anchorDate cannot be in the future', { field: 'anchorDate' })
  }
  const [year, month] = anchor.split('-')
  if (months > Number(year) * 12 + Number(month)) {
    throw ledgerValidationError('months extends beyond the supported YYYY-MM range', { field: 'months' })
  }
  const ranges = calendarMonthRangesForLocalDate(months, anchor, timezone)
  const end = anchor === today ? exclusiveInstant(nowMs) : localDateRange(anchor, timezone).endMs
  const accounts = new Map(Array.from(accountRows, (account) => [
    account.id,
    { account, effectMinor: 0n },
  ]))
  const points: LedgerWealthTrendPoint[] = []

  function appendPoint(): void {
    const range = ranges[points.length]!
    const cutoff = Math.min(range.endMs, end)
    const asOf = cutoff - 1
    const date = ledgerLocalDateForInstant(asOf, timezone)
    let hasData = false
    let assets = 0
    let liabilities = 0
    for (const { account, effectMinor } of accounts.values()) {
      if (account.openingDate > date) continue
      hasData = true
      const balance = checkedResult(BigInt(account.openingBalanceMinor) + effectMinor, 'monthly balance')
      if (account.nature === 'asset') assets = checkedAddMinor(assets, balance)
      else liabilities = checkedAddMinor(liabilities, balance)
    }
    points.push({
      month: range.month,
      asOf,
      isPartial: cutoff < range.endMs,
      hasData,
      assetTotalMinor: hasData ? assets : null,
      liabilityTotalMinor: hasData ? liabilities : null,
      netWorthMinor: hasData ? checkedSubMinor(assets, liabilities) : null,
    })
  }

  // Replay each active atomic row once, including rows before the window.
  if (accounts.size > 0) {
    for (const row of transactionsBefore(end)) {
      while (row.occurredAt >= ranges[points.length]!.endMs) appendPoint()
      const ids = row.type === 'transfer' ? [row.fromAccountId, row.toAccountId] : [row.accountId]
      for (const id of ids) {
        const state = accounts.get(id)
        if (state) {
          state.effectMinor += BigInt(transactionEffectForAccount(row, state.account))
        }
      }
    }
  }
  while (points.length < ranges.length) appendPoint()
  return { currency, currencyExponent: currencyExponentFor(currency), timezone, anchorDate: anchor, points }
}

/** Shared finance projection for database queries and the revisioned AI context. */
export function projectLedgerAnalysis(
  settings: LedgerSettings,
  scope: LedgerAiAnalysisScope,
  rows: readonly LedgerTransaction[],
  excludedIds: ReadonlySet<string>,
  categories: ReadonlyMap<string, LedgerCategory>,
  nowMs: number,
  displayLabel = (value: string) => value.slice(0, 80),
): LedgerAiAnalysisSnapshot {
  const startMs = localDateRange(scope.from, settings.timezone).startMs
  const endMs = localDateRange(scope.to, settings.timezone).endMs
  const { transactions, summary } = projectLedgerStatistics(rows, excludedIds, categories)
  const expense = categorySlicesForTransactions(transactions, categories).expense
  const positiveExpenseTotalMinor = ledgerPositiveCategoryTotalMinor(expense)
  const snapshot: LedgerAiAnalysisSnapshot = {
    version: 1,
    generatedAt: new Date(nowMs).toISOString(),
    currency: settings.baseCurrency,
    currencyExponent: currencyExponentFor(settings.baseCurrency),
    timezone: settings.timezone,
    scope,
    activeTransactionCount: rows.length,
    excludedFromStatisticsCount: rows.length - transactions.length,
    summary,
  }
  if (scope.kind === 'trend') {
    const first = Temporal.PlainYearMonth.from(scope.from.slice(0, 7))
    const last = Temporal.PlainYearMonth.from(scope.to.slice(0, 7))
    const months = first.until(last, { largestUnit: 'months' }).months + 1
    const ranges = calendarMonthRangesForLocalDate(months, scope.to, settings.timezone).map((range) => ({
      ...range,
      startMs: Math.max(startMs, range.startMs),
      endMs: Math.min(endMs, range.endMs),
    }))
    return {
      ...snapshot,
      trend: trendForRanges(ranges, transactions).map((point) => ({
        ...point,
        balanceAfterRepaymentMinor: checkedSubMinor(point.balanceMinor, point.repaymentMinor),
      })),
    }
  }
  if (scope.kind === 'repayment') {
    const actualCashflow = cashflowForTransactions(rows)
    const { repaymentInterestNetMinor: actualInterest } = transferChargesMinor(rows, categories)
    return {
      ...snapshot,
      summary: {
        ...snapshot.summary,
        actualRepaymentOutflowMinor: checkedAddMinor(actualCashflow.repaymentMinor, actualInterest),
      },
    }
  }

  const categoryNames = new Map([...categories].map(([id, { name }]) => [id, name]))
  const accountNames = new Map<string, string>()
  const ordinaryExpenses = transactions.filter((row) => row.type === 'expense').filter((row) => row.groupId === undefined)
  const largestExpenses = [...ordinaryExpenses]
    .sort((left, right) => right.amountMinor - left.amountMinor)
    .slice(0, scope.kind === 'spending' ? 12 : 5)
    .map((row) => toLedgerAnalysisTransaction(transactionDto(row, false), accountNames, categoryNames))
    .flatMap((row) => row.type === 'expense' ? [{
      occurredAt: row.occurredAt,
      category: row.categoryName == null ? null : displayLabel(row.categoryName),
      amountMinor: row.amountMinor,
      ...(scope.kind === 'spending' && row.payee ? { payee: displayLabel(row.payee) } : {}),
    }] : [])

  const repeated = new Map<string, { payee: string; category: string; count: number; totalMinor: number }>()
  if (scope.kind === 'spending') {
    for (const { payee, categoryId, amountMinor } of ordinaryExpenses) {
      if (!payee.trim()) continue
      const key = JSON.stringify([payee.trim().toLowerCase(), categoryId])
      const existing = repeated.get(key)
      repeated.set(key, {
        payee: displayLabel(payee),
        category: displayLabel(categoryNames.get(categoryId) ?? ''),
        count: (existing?.count ?? 0) + 1,
        totalMinor: checkedAddMinor(existing?.totalMinor ?? 0, amountMinor),
      })
    }
  }

  return {
    ...snapshot,
    expenseCategories: expense.slice(0, 30).map(({ name, amountMinor }) => {
      return {
        name: displayLabel(name),
        amountMinor,
        shareBasisPoints: ledgerCategoryShareBasisPoints(amountMinor, positiveExpenseTotalMinor),
      }
    }),
    omittedExpenseCategoryCount: Math.max(0, expense.length - 30),
    largestExpenses,
    ...(scope.kind === 'spending' ? {
      recurringExpenseExamples: [...repeated.values()].filter(({ count }) => count > 1)
        .sort((left, right) => right.totalMinor - left.totalMinor).slice(0, 8),
    } : {}),
  }
}
