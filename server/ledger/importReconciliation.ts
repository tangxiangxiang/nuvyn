import type { Database } from 'better-sqlite3'
import { Temporal } from '@js-temporal/polyfill'
import { deductionTotal } from '../../shared/ledgerIncome.js'
import type { LedgerExchangeSnapshot } from '../../shared/ledgerExchange.js'
import type { LedgerImportCategoryTotal, LedgerImportReconciliation } from '../../shared/ledgerImport.js'
import { transactionEffectForAccount } from './balance.js'
import { naturalBudgetCycle } from './budgetCycle.js'
import { checkedAddMinor } from './money.js'
import { categorySlicesForTransactions, projectLedgerBudgetExpense, projectLedgerStatistics } from './projections.js'
import { createLedgerRepository, readLedgerActivityYear } from './repository.js'
import { ledgerLocalDateForInstant } from './time.js'

export function importPeriods(snapshot: LedgerExchangeSnapshot, ids: ReadonlySet<string>, now: number) {
  const { settings, budget, transactions } = snapshot.state
  // The timezone and every occurredAt are immutable financial facts. Use a
  // request-local memo of the authoritative conversion, keyed by actual
  // instant. The before/after projections use separate validated snapshots.
  const civilDates = new Map<number, string>()
  const dateForInstant = (instant: number) => {
    const cached = civilDates.get(instant)
    if (cached !== undefined) return cached
    const date = ledgerLocalDateForInstant(instant, settings.timezone)
    civilDates.set(instant, date)
    return date
  }
  const dates = new Set<string>()
  const years = new Set<string>()
  for (const row of transactions) {
    if (row.deletedAt !== null) continue
    const date = dateForInstant(row.occurredAt)
    years.add(date.slice(0, 4))
    if (ids.has(row.id)) dates.add(date)
  }
  const months = [...new Set([...dates].map(date => date.slice(0, 7)))].sort()
  const cycleFor = (date: string) => {
    const cycle = naturalBudgetCycle(Temporal.PlainDate.from(date), budget.startDay)
    return { start: cycle.start.toString(), end: cycle.until.subtract({ days: 1 }).toString() }
  }
  const byStart = new Map([...dates].map(date => {
    const cycle = cycleFor(date)
    return [cycle.start, cycle]
  }))
  const affectedCycles = [...byStart.keys()].sort()
  const current = cycleFor(dateForInstant(now))
  byStart.set(current.start, current)
  const cycles = [...byStart.values()].sort((a, b) => a.start.localeCompare(b.start))
  return { months, cycles, affectedCycles, years: [...years].sort(), timezone: settings.timezone, dateForInstant }
}

/** Aggregation only. All monetary contributions and business-date selection
 * use the authoritative Ledger projections/balance/time helpers. */
export function reconcileImport(db: Database, snapshot: LedgerExchangeSnapshot, periods: ReturnType<typeof importPeriods>, now: number) {
  const { state } = snapshot
  if (state.settings.timezone !== periods.timezone) throw new Error('Ledger import reconciliation timezone changed')
  const repository = createLedgerRepository(db)
  // Exchange contains every decoded atomic row in SQLite BINARY id order.
  // Preserve listActiveTransactions' DESC tie order for checked additions.
  const rows = state.transactions.filter(row => row.deletedAt === null).reverse()
    .sort((a, b) => b.occurredAt - a.occurredAt || b.createdAt - a.createdAt)
  const excluded = new Set(rows.filter(row => row.excludedFromStatistics).map(row => row.id))
  const categories = new Map(state.categories.map(row => [row.id, row]))
  const accounts = new Map(state.accounts.map(row => [row.id, row]))
  const projected = projectLedgerStatistics(rows, excluded, categories)
  const categoryTotals = new Map<string, LedgerImportCategoryTotal>(state.categories.map(row =>
    [row.id, { id: row.id, name: row.name, kind: row.kind, count: 0, recordCount: 0, amountMinor: 0 }]))
  for (const row of rows) {
    if (row.type !== 'income' && row.type !== 'expense') continue
    const category = categoryTotals.get(row.categoryId)!
    categoryTotals.set(row.categoryId, { ...category, recordCount: category.recordCount + 1 })
  }
  for (const row of projected.transactions) {
    if (row.type !== 'income' && row.type !== 'expense') continue
    const category = categoryTotals.get(row.categoryId)!
    categoryTotals.set(row.categoryId, { ...category, count: category.count + 1 })
  }
  const slices = categorySlicesForTransactions(projected.transactions, categories)
  for (const slice of [...slices.income, ...slices.expense]) {
    const category = categoryTotals.get(slice.categoryId)!
    categoryTotals.set(slice.categoryId, { ...category, amountMinor: slice.amountMinor })
  }
  const monthSet = new Set(periods.months)
  const monthRows = new Map<string, typeof rows>()
  const movements = new Map<string, { accountId: string; month: string; increaseMinor: number; decreaseMinor: number }>()
  let count = 0, amountMinor = 0, grossMinor = 0, netMinor = 0
  for (const row of rows) {
    if (row.type === 'income' && !row.groupId && row.deductions) {
      count += row.deductions.length
      const total = deductionTotal(row.deductions)
      amountMinor = checkedAddMinor(amountMinor, total)
      netMinor = checkedAddMinor(netMinor, row.amountMinor)
      grossMinor = checkedAddMinor(grossMinor, checkedAddMinor(row.amountMinor, total))
    }
    const month = periods.dateForInstant(row.occurredAt).slice(0, 7)
    if (monthSet.has(month)) {
      const items = monthRows.get(month) ?? []
      items.push(row)
      monthRows.set(month, items)
    }
    for (const id of row.type === 'transfer' ? [row.fromAccountId, row.toAccountId] : [row.accountId]) {
      const key = JSON.stringify([id, month])
      const movement = movements.get(key) ?? { accountId: id, month, increaseMinor: 0, decreaseMinor: 0 }
      const delta = transactionEffectForAccount(row, accounts.get(id)!)
      if (delta > 0) movement.increaseMinor = checkedAddMinor(movement.increaseMinor, delta)
      else movement.decreaseMinor = checkedAddMinor(movement.decreaseMinor, -delta)
      movements.set(key, movement)
    }
  }
  const totals = ({ incomeMinor, expenseMinor, repaymentMinor }: typeof projected.summary) => ({ incomeMinor, expenseMinor, repaymentMinor })
  const reconciliation: LedgerImportReconciliation = {
    accounts: state.accounts.map(row => ({ id: row.id, balanceMinor: row.currentBalanceMinor })),
    totals: totals(projected.summary),
    deductions: { count, amountMinor, grossMinor, netMinor },
    transactions: { atomic: rows.length, logical: rows.filter(row => !row.groupId || row.type === 'transfer').length, deleted: state.transactions.length - rows.length },
    months: periods.months.map(month => ({ month, ...totals(projectLedgerStatistics(monthRows.get(month) ?? [], excluded, categories).summary) })),
    accountMonths: [...movements.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, row]) => row),
    budgetCycles: periods.cycles.map(cycle => ({ ...cycle, spentMinor: projectLedgerBudgetExpense(repository, cycle.start, cycle.end, state.settings.timezone) })),
    activity: periods.years.flatMap(year => readLedgerActivityYear(db, year, periods.dateForInstant(now), now)),
    projectReferences: state.projectReferences.length,
    recoveryBatches: state.recovery.batches.length,
    archivedAccounts: state.accounts.filter(row => row.archivedAt !== null).length,
    archivedCategories: state.categories.filter(row => row.archivedAt !== null).length,
  }
  return { reconciliation, categoryTotals }
}
