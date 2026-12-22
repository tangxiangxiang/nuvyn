import { afterEach, describe, expect, it } from 'vitest'
import { applyMigrations } from '../db.js'
import { checkDatabase } from '../migration/database.js'
import Database from 'better-sqlite3'
import { createLedgerBudgetService, projectBudgetAmounts } from './budget.js'
import { createLedgerProjections, ledgerBudgetExpenseRange } from './projections.js'
import { createLedgerRepository } from './repository.js'
import { createLedgerService } from './service.js'
import { parseAccountCreateRequest, parseCategoryCreateRequest, parseSettingsCreateRequest, parseTransactionCreateRequest, parseTransactionQuery } from './validation.js'

const cleanups: (() => void)[] = []
afterEach(() => { for (const close of cleanups.splice(0)) close() })

function fixture(version?: number, timezone = 'Asia/Shanghai', now?: () => number) {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  cleanups.push(() => db.close())
  applyMigrations(db, version)
  const repo = createLedgerRepository(db)
  const ledger = createLedgerService(db, repo, { now })
  const settings = parseSettingsCreateRequest({ baseCurrency: 'CNY', timezone })
  ledger.createSettings(settings, 'test-budget-settings')
  return { db, repo, ledger }
}

describe('budget cycles', () => {
  it('upgrades v80 without altering settings or synthesizing budgets', () => {
    const { db, repo } = fixture(80)
    const settings = repo.getSettings()
    expect(checkDatabase(db, 80)).toBe(80)
    applyMigrations(db)
    expect(checkDatabase(db)).toBe(82)
    expect(repo.getSettings()).toEqual(settings)
    expect(createLedgerBudgetService(db).readCurrent()).toBeNull()
    expect(() => db.exec("INSERT INTO ledger_budget_amounts (cycle_start,kind,amount_minor) VALUES ('2026-02-30','default',3)")).toThrow()
  })

  it('keeps old defaults across months and years, distinguishes zero, opt-out and inheritance', () => {
    const { db } = fixture()
    let instant = Date.parse('2024-12-31T15:59:00Z')
    const service = createLedgerBudgetService(db, () => instant)
    expect(service.readCurrent()).toBeNull()
    expect(service.change({ kind:'default', amountMinor: 300000 })).toMatchObject({ cycle:{ start:'2024-12-01' }, daysRemaining:1, dailyAllowanceMinor:300000 })
    instant = Date.parse('2024-12-31T16:00:00Z')
    expect(service.readCurrent()).toMatchObject({ cycle:{ start:'2025-01-01' }, daysRemaining:31, budgetMinor:300000 })
    service.change({ kind:'default', amountMinor:280000 })
    expect(service.read('2024-12-01')).toMatchObject({ budgetMinor:300000, daysRemaining:null, dailyAllowanceMinor:null })
    expect(service.change({ kind:'cycle', cycleStart:'2025-01-01', cycleEnd:'2025-01-31', amountMinor:0 })).toMatchObject({ source:'cycle', budgetMinor:0 })
    expect(service.readCurrent()).toMatchObject({ budgetMinor:0, usagePercent:null })
    service.change({ kind:'cycle', cycleStart:'2025-01-01', cycleEnd:'2025-01-31', amountMinor:null })
    expect(service.readCurrent()).toBeNull()
    expect(service.change({ kind:'inherit', cycleStart:'2025-01-01', cycleEnd:'2025-01-31' })).toMatchObject({ source:'default', budgetMinor:280000 })
    expect(() => service.change({ kind:'default', amountMinor:-1 })).toThrow()
    expect(() => service.change({ kind:'default', amountMinor:2.5 })).toThrow()
    expect(() => service.change({ kind:'default', amountMinor:Number.MAX_SAFE_INTEGER + 1 })).toThrow()
    expect(() => service.read('2025-02-02')).toThrow()
  })

  it('migrates existing amount history and blank/zero overrides without rewriting their meaning', () => {
    const { db } = fixture(81)
    expect(checkDatabase(db, 81)).toBe(81)
    db.exec(`INSERT INTO ledger_monthly_budgets (month, kind, amount_minor) VALUES
      ('2026-10', 'default', 30000), ('2026-11', 'default', 40000), ('2026-11', 'month', NULL), ('2026-12', 'month', 0)`)
    applyMigrations(db)
    expect(checkDatabase(db)).toBe(82)
    const service = createLedgerBudgetService(db, () => Date.parse('2026-12-21T00:00Z'))
    expect(service.read('2026-10-01')).toMatchObject({ startDay: 1, pending: null, budgetMinor: 30000 })
    expect(service.read('2026-11-01')).toMatchObject({ source: 'cycle', budgetMinor: null })
    expect(service.readCurrent()).toMatchObject({ source: 'cycle', budgetMinor: 0, currentDefaultMinor: 40000 })
    expect(service.read('2027-01-01')).toMatchObject({ budgetMinor: 40000 })
  })

  it('keeps current and past periods; replaces and cancels a pending change without multiple rules', () => {
    const { db } = fixture()
    let instant = Date.parse('2026-12-21T00:00Z')
    const service = createLedgerBudgetService(db, () => instant)
    const set = (startDay: number) => service.change({ kind: 'start-day', startDay, effectiveOn: service.previewStartDay(startDay).effectiveOn })
    service.change({ kind: 'default', amountMinor: 10000 })
    expect(service.previewStartDay(15)).toEqual({
      effectiveOn: '2027-01-01', regularStart: '2027-01-15', next: { start: '2027-01-01', end: '2027-01-14' },
      transition: { start: '2027-01-01', end: '2027-01-14' }, conflicts: [],
    })
    expect(set(15)).toMatchObject({ startDay: 1, pending: { startDay: 15 }, cycle: { start: '2026-12-01', end: '2026-12-31' } })
    expect(set(25)).toMatchObject({ pending: { startDay: 25 } })
    expect(db.prepare('SELECT count(*) FROM ledger_budget_cycle_rules').pluck().get()).toBe(1)
    expect(set(1).pending).toBeNull()
    set(15)
    instant = Date.parse('2026-12-31T16:00:00Z')
    expect(service.readCurrent()).toMatchObject({
      startDay: 15, pending: null, cycle: { start: '2027-01-01', end: '2027-01-14' }, budgetMinor: 10000, daysRemaining: 14,
    })
    service.change({ kind: 'default', amountMinor: 20000 })
    expect(service.read('2026-12-01')).toMatchObject({ budgetMinor: 10000, nextStart: '2027-01-01' })
    expect(service.read('2027-01-15')).toMatchObject({ budgetMinor: 20000, previousStart: '2027-01-01', nextStart: '2027-02-15' })
    expect(() => service.change({ kind: 'start-day', startDay: 10, effectiveOn: '2027-01-01' }))
      .toThrow(expect.objectContaining({ code: 'ledger-budget-cycle-changed' }))
  })

  it.each([10, 15, 25, 29, 30, 31])('keeps day %i across short months and leap years', startDay => {
    const { db } = fixture()
    const service = createLedgerBudgetService(db, () => Date.parse('2026-12-21T00:00Z'))
    const effectiveOn = service.previewStartDay(startDay).effectiveOn
    service.change({ kind: 'start-day', startDay, effectiveOn })
    for (const year of [2027, 2028]) {
      const febStart = `${year}-02-${String(Math.min(year === 2028 ? 29 : 28, startDay)).padStart(2, '0')}`
      const marStart = `${year}-03-${String(startDay).padStart(2, '0')}`
      const feb = service.read(febStart)!
      const mar = service.read(marStart)!
      expect(feb.nextStart).toBe(marStart)
      expect(mar.previousStart).toBe(febStart)
      expect(mar.cycle.start).toBe(marStart)
    }
  })

  it('skips a transition when the next boundary is already the new anchor', () => {
    const { db } = fixture()
    let instant = Date.parse('2026-12-21T00:00Z')
    const budget = createLedgerBudgetService(db, () => instant)
    budget.change({ kind: 'start-day', startDay: 31, effectiveOn: '2027-01-01' })
    instant = Date.parse('2027-02-10T00:00Z')
    expect(budget.previewStartDay(28)).toEqual({
      effectiveOn: '2027-02-28', regularStart: '2027-02-28', next: { start: '2027-02-28', end: '2027-03-27' }, transition: null, conflicts: [],
    })
  })

  it('rejects conflicting future overrides on schedule changes and cancellation, including explicit zero and unset', () => {
    const { db } = fixture()
    const service = createLedgerBudgetService(db, () => Date.parse('2026-12-21T00:00Z'))
    const set = (startDay: number) => service.change({ kind: 'start-day', startDay, effectiveOn: '2027-01-01' })
    const legacy = { cycleStart: '2027-01-01', cycleEnd: '2027-01-31' }
    service.change({ kind: 'cycle', ...legacy, amountMinor: 0 })
    expect(service.previewStartDay(15).conflicts).toEqual([{ start: legacy.cycleStart, end: legacy.cycleEnd }])
    expect(() => set(15)).toThrow(expect.objectContaining({ code: 'ledger-budget-override-conflict' }))
    service.change({ kind: 'inherit', ...legacy })
    set(15)
    expect(() => service.change({ kind: 'cycle', ...legacy, amountMinor: 0 }))
      .toThrow(expect.objectContaining({ code: 'ledger-budget-cycle-changed' }))
    service.change({ kind: 'cycle', cycleStart: '2027-01-15', cycleEnd: '2027-02-14', amountMinor: null })
    expect(() => set(1)).toThrow(expect.objectContaining({ code: 'ledger-budget-override-conflict' }))
    expect(service.read('2027-01-15')).toMatchObject({ source: 'cycle', budgetMinor: null })
  })

  it('uses Ledger local midnight and civil remaining days across daylight saving time', () => {
    const { db, ledger } = fixture(undefined, 'America/New_York', () => Date.parse('2027-03-16T00:00Z'))
    let instant = Date.parse('2027-02-18T00:00Z')
    const budget = createLedgerBudgetService(db, () => instant)
    budget.change({ kind: 'default', amountMinor: 50000 })
    budget.change({ kind: 'start-day', startDay: 15, effectiveOn: '2027-03-01' })
    ledger.createAccount(parseAccountCreateRequest({
      name: 'DST', type: 'bank', nature: 'asset', openingDate: '2027-01-01', openingBalanceMinor: 0, currency: 'CNY',
    }), 'dst-account')
    const accountId = ledger.listAccounts(false)[0]!.id
    const categoryId = ledger.listCategories('expense', false)[0]!.id
    for (const [amountMinor, time] of [[101, '2027-03-15T03:59:59Z'], [202, '2027-03-15T04:00:00Z']] as const) {
      ledger.createTransaction(parseTransactionCreateRequest({
        type: 'expense', amountMinor, accountId, categoryId, occurredAt: Date.parse(time), note: '', payee: '',
      }), `dst-${amountMinor}`)
    }
    instant = Date.parse('2027-03-15T03:59:59Z')
    expect(budget.readCurrent()).toMatchObject({ cycle: { end: '2027-03-14' }, spentMinor: 101, daysRemaining: 1 })
    instant = Date.parse('2027-03-15T04:00:00Z')
    expect(budget.readCurrent()).toMatchObject({ cycle: { start: '2027-03-15', end: '2027-04-14' }, spentMinor: 202, daysRemaining: 31 })
  })

  it('derives precise usage, capped progress and conservative daily allowance', () => {
    expect(projectBudgetAmounts(300000, 186000, 11)).toMatchObject({
      remainingMinor:114000, usagePercent:'62.00', progress:62, dailyAllowanceMinor:10363,
    })
    expect(projectBudgetAmounts(101, 101, 1)).toMatchObject({ remainingMinor:0, usagePercent:'100.00', progress:100, dailyAllowanceMinor:0 })
    expect(projectBudgetAmounts(100, 251, 1)).toMatchObject({ remainingMinor:-151, usagePercent:'251.00', progress:100, dailyAllowanceMinor:0 })
    expect(projectBudgetAmounts(0, 1, 1)).toMatchObject({ remainingMinor:-1, usagePercent:null, progress:100 })
    expect(projectBudgetAmounts(100, 50, 0)).toMatchObject({ dailyAllowanceMinor:null })
    expect(projectBudgetAmounts(100, -10, 2)).toMatchObject({ remainingMinor:110, usagePercent:'-10.00', progress:0, dailyAllowanceMinor:55 })
    expect(() => projectBudgetAmounts(Number.MAX_SAFE_INTEGER, -1, 1)).toThrow()
    expect(projectBudgetAmounts(1, Number.MAX_SAFE_INTEGER, null)).toMatchObject({ usagePercent:'900719925474099100.00' })
  })

  it('matches canonical spend across edits, exclusions and deletions at a leap month boundary', () => {
    const { db, repo, ledger } = fixture()
    ledger.createAccount(parseAccountCreateRequest({ name:'Test', type:'bank', nature:'asset', openingBalanceMinor:0, openingDate:'2024-01-01', currency:'CNY' }), 'budget-account')
    const accountId = ledger.listAccounts(false)[0]!.id
    const categoryId = ledger.listCategories('expense', false)[0]!.id
    const incomeCategory = ledger.listCategories('income', false)[0]!.id
    const make = (type: 'income' | 'expense', amountMinor: number, time: string, key: string) =>
      JSON.parse(ledger.createTransaction(parseTransactionCreateRequest({
        type, amountMinor, occurredAt:Date.parse(time), accountId,
        categoryId: type === 'expense' ? categoryId : incomeCategory, note:'', payee:'',
      }), key).responseBodyJson)
    const expense = make('expense', 101, '2024-02-29T15:59:00Z', 'budget-expense')
    make('expense', 202, '2024-02-29T16:00:00Z', 'budget-next-month')
    make('income', 1000, '2024-02-29T15:00:00Z', 'budget-income')
    const budget = createLedgerBudgetService(db, () => Date.parse('2024-02-29T15:59:59Z'))
    expect(budget.change({ kind:'default', amountMinor:500 })).toMatchObject({ cycle:{ start:'2024-02-01' }, spentMinor:101, daysRemaining:1 })
    expect(budget.read('2024-03-01')).toMatchObject({ spentMinor:202, dailyAllowanceMinor:null })
    expect(repo.getTransaction(expense.id)).not.toBeNull()
    ledger.excludeTransactionFromStatistics(expense.id)
    expect(budget.readCurrent()).toMatchObject({ spentMinor:0, remainingMinor:500 })
    ledger.restoreTransactionToStatistics(expense.id)
    const moved = ledger.patchTransaction(expense.id, {
      expectedVersion: expense.version, occurredAt: Date.parse('2024-02-29T16:10:00Z'), amountMinor: 121,
    })
    expect(budget.readCurrent()).toMatchObject({ spentMinor:0, remainingMinor:500 })
    expect(budget.read('2024-03-01')).toMatchObject({ spentMinor:323 })
    ledger.deleteTransaction(moved.id, { expectedVersion: moved.version })
    expect(budget.read('2024-03-01')).toMatchObject({ spentMinor:202 })
    const deleted = ledger.listTransactionRecycleBin({ legacy: false, limit: 20, offset: 0 }).entries[0]!
    ledger.restoreDeletedTransaction(moved.id, { batchId: deleted.batchId, expectedVersion: deleted.transaction.version })
    expect(budget.read('2024-03-01')).toMatchObject({ spentMinor:323 })
  })
  it('pages the exact transition-cycle spend without a budget, including signed charges once per parent', () => {
    const { db, repo, ledger } = fixture(undefined, 'Asia/Shanghai', () => Date.parse('2027-01-15T08:00Z'))
    let now = Date.parse('2026-12-21T08:00Z')
    const service = createLedgerBudgetService(db, () => now)
    const preview = service.previewStartDay(15)
    service.change({ kind: 'start-day', startDay: 15, effectiveOn: preview.effectiveOn })
    now = Date.parse('2027-01-07T08:00Z')
    const account = (name: string, type: 'bank' | 'loan' | 'wallet', nature: 'asset' | 'liability') => {
      ledger.createAccount(parseAccountCreateRequest({
        name, type, nature, openingBalanceMinor: 0, openingDate: '2024-01-01', currency: 'CNY',
      }), name)
      return ledger.listAccounts(false).find(row => row.name === name)!.id
    }
    const accountId = account('Test bank', 'bank', 'asset')
    const loanId = account('Test loan', 'loan', 'liability')
    const categoryId = ledger.listCategories('expense', false)[0]!.id
    const create = (input: Record<string, unknown>, key: string) =>
      JSON.parse(ledger.createTransaction(parseTransactionCreateRequest({
        note: '', payee: key, ...input,
      }), key).responseBodyJson)
    const transfer = (feeMinor: number) => create({
      type: 'transfer', transferKind: 'repayment', amountMinor: 18000, feeMinor,
      fromAccountId: accountId, toAccountId: loanId, occurredAt: now,
    }, `repayment-${feeMinor}`)
    const interest = transfer(500)
    const rebate = transfer(-200)
    const principal = transfer(0)
    const walletId = account('Test wallet', 'wallet', 'asset')
    const withdrawal = create({
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 9000, feeMinor: 60,
      fromAccountId: accountId, toAccountId: walletId, occurredAt: now,
    }, 'withdrawal-fee')
    const income = create({
      type: 'income', accountId, categoryId: ledger.listCategories('income', false)[0]!.id,
      amountMinor: 3100, occurredAt: now,
    }, 'unrelated-income')

    const expense = (index: number, occurredAt: number) => create({
      type: 'expense', accountId, categoryId, amountMinor: 100, occurredAt,
    }, `expense-${index}`)
    const expenses = Array.from({ length: 27 }, (_, i) => expense(i, now - i * 1000 - (i === 26 ? 86400000 : 0)))
    expense(90, Date.parse('2026-12-31T15:59:59Z'))
    expense(91, Date.parse('2027-01-14T16:00:00Z'))
    ledger.excludeTransactionFromStatistics(expenses[0].id)
    expect(service.readCurrent()).toBeNull()
    const first = service.readCurrentExpenses()!
    expect(first.budget).toMatchObject({
      cycle: { start: '2027-01-01', end: '2027-01-14' }, budgetMinor: null, spentMinor: 2960,
    })
    expect(first.rows).toHaveLength(25)
    expect(first.totalMinor).toBe(2960)
    expect(first.days).toEqual([{ date: '2027-01-07', amountMinor: 2860 }, { date: '2027-01-06', amountMinor: 100 }])
    // The first page ends mid-day; neither subtotal is a sum of visible rows.
    expect(first.rows.every(row => row.date === '2027-01-07')).toBe(true)
    expect(first.nextCursor).not.toBeNull()
    const last = service.readCurrentExpenses(first.nextCursor!)!
    expect(last.nextCursor).toBeNull()
    expect(last.totalMinor).toBe(first.totalMinor)
    expect(last.days).toEqual(first.days)
    const all = [...first.rows, ...last.rows]
    expect(all).toHaveLength(29)
    expect(new Set(all.map(row => row.id)).size).toBe(29)
    expect(all.find(row => row.id === interest.id)?.expenseMinor).toBe(500)
    expect(all.find(row => row.id === rebate.id)?.expenseMinor).toBe(-200)
    expect(all.some(row => row.id === principal.id || row.id === expenses[0].id)).toBe(false)
    expect(all.reduce((sum, row) => sum + row.expenseMinor, 0)).toBe(first.budget.spentMinor)

    const overview = service.readCurrentExpenseOverview()!
    const interestCategory = ledger.listCategories('expense', false).find(row => row.systemKey === 'interest')!
    const feeCategory = ledger.listCategories('expense', false).find(row => row.systemKey === 'fee')!
    expect(overview.budget).toEqual(first.budget)
    expect(overview.snapshot).toBe(first.snapshot)
    expect(overview).not.toHaveProperty('rows')
    expect(overview.categories.map(({ categoryId, amountMinor }) => [categoryId, amountMinor]))
      .toEqual([[categoryId, 2600], [interestCategory.id, 300], [feeCategory.id, 60]])
    const selected = service.readCurrentExpenses(undefined, undefined, interestCategory.id, overview.snapshot)!
    expect(selected.totalMinor).toBe(300)
    expect(selected.days).toEqual([{ date: '2027-01-07', amountMinor: 300 }])
    expect(new Map(selected.rows.map(row => [row.id, row.expenseMinor])))
      .toEqual(new Map([[interest.id, 500], [rebate.id, -200]]))
    expect(service.readCurrentExpenses(undefined, undefined, feeCategory.id, overview.snapshot)?.rows.map(row => row.id))
      .toEqual([withdrawal.id])
    expect(() => service.readCurrentExpenses(first.nextCursor!, undefined, categoryId, overview.snapshot))
      .toThrow('Budget expense records have changed')
    const categoryPage = service.readCurrentExpenses(undefined, undefined, categoryId, overview.snapshot)!
    const categoryLast = service.readCurrentExpenses(categoryPage.nextCursor!, undefined, categoryId, overview.snapshot)!
    expect(categoryPage.totalMinor).toBe(2600)
    expect(categoryPage.days).toEqual([{ date: '2027-01-07', amountMinor: 2500 }, { date: '2027-01-06', amountMinor: 100 }])
    expect(categoryLast.days).toEqual(categoryPage.days)
    expect(new Set([...categoryPage.rows, ...categoryLast.rows].map(row => row.id)).size).toBe(26)

    const period = ledgerBudgetExpenseRange(first.budget.cycle.start, first.budget.cycle.end, 'Asia/Shanghai')
    const projections = createLedgerProjections(repo)
    const query = parseTransactionQuery({ type: 'budget-expense', from: String(period.from), to: String(period.to), limit: '25' })
    const history = projections.listTransactions(query)
    expect(history.page).toMatchObject({ total: 29, expenseMinor: 2960, incomeMinor: 0, repaymentMinor: 0, statisticsExcludedCount: 0 })
    expect(history.page.nextCursor).not.toBeNull()
    const remaining = projections.listTransactions({ ...query, cursor: history.page.nextCursor! })
    const actual = new Map([...history.transactions, ...remaining.transactions].map(row => [row.id, row.budgetExpenseMinor]))
    expect(actual).toEqual(new Map(all.map(row => [row.id, row.expenseMinor])))
    expect(actual.get(withdrawal.id)).toBe(60)
    expect(actual.has(income.id)).toBe(false)
    expect(projections.listTransactions({ ...query, sortBy: 'amount', sortDirection: 'desc' }).transactions[0]?.id).toBe(interest.id)
    expect(service.readCurrentExpenses(undefined, '50')!.rows).toHaveLength(29)
    expect(() => service.readCurrentExpenses(undefined, '101')).toThrow('invalid budget expenses refresh size')

    // Excluding only principal does not change the fee's presence or parent ID.
    ledger.excludeTransactionFromStatistics(interest.id)
    expect(service.readCurrentExpenses()!.snapshot).toBe(first.snapshot)
    const fee = repo.listTransactionsByGroupId(interest.groupId).find(item => item.type === 'expense')!
    ledger.excludeTransactionFromStatistics(fee.id)
    expect(() => service.readCurrentExpenses(first.nextCursor!)).toThrow('Budget expense records have changed')
    expect(service.readCurrentExpenses()!.budget.spentMinor).toBe(2460)
    expect(() => service.readCurrentExpenses(undefined, undefined, interestCategory.id, overview.snapshot))
      .toThrow('Budget expense records have changed')
    expect(service.readCurrentExpenseOverview()!.categories.at(-1))
      .toMatchObject({ categoryId: interestCategory.id, amountMinor: -200 })
    const negative = service.readCurrentExpenses(undefined, undefined, interestCategory.id)!
    expect(negative.totalMinor).toBe(-200)
    expect(negative.days).toEqual([{ date: '2027-01-07', amountMinor: -200 }])
    now = Date.parse('2027-01-14T16:00:00Z')
    expect(service.readCurrentExpenses()!.budget.cycle).toEqual({ start: '2027-01-15', end: '2027-02-14' })
    expect(service.readCurrentExpenses()!.rows).toHaveLength(1)
    expect(() => service.readCurrentExpenses(first.nextCursor!)).toThrow('Budget expense records have changed')
  })

  it('retains archived categories and sorts tied net amounts by stable ID', () => {
    const now = Date.parse('2027-02-05T06:00Z')
    const { db, repo, ledger } = fixture(undefined, 'Asia/Shanghai', () => now)
    const service = createLedgerBudgetService(db, () => now)
    expect(service.readCurrentExpenseOverview()).toMatchObject({ budget: { spentMinor: 0 }, categories: [] })
    const account = JSON.parse(ledger.createAccount(parseAccountCreateRequest({
      name: 'Cash', type: 'cash', nature: 'asset', openingBalanceMinor: 0, openingDate: '2024-01-01', currency: 'CNY',
    }), 'test-overview-account').responseBodyJson)
    const categories = ['Test A', 'Test B'].map(name => JSON.parse(
      ledger.createCategory(parseCategoryCreateRequest({ kind: 'expense', name }), name).responseBodyJson,
    ))
    for (const category of categories) {
      ledger.createTransaction(parseTransactionCreateRequest({
        accountId: account.id, categoryId: category.id, amountMinor: 75, occurredAt: now,
        type: 'expense', note: '', payee: '',
      }), 'overview-' + category.id)
    }
    // A grandfathered record may be archived, even though current writes
    // reject archiving a category with existing transaction history.
    const legacy = repo.getCategory(categories[0].id)!
    expect(repo.updateCategory({ category: { ...legacy, archivedAt: now, version: legacy.version + 1 },
      expectedVersion: legacy.version })).toBe(1)
    const overview = service.readCurrentExpenseOverview()!
    expect(overview.categories.map(row => row.categoryId)).toEqual(categories.map(row => row.id).sort())
    expect(overview.categories.map(row => row.amountMinor)).toEqual([75, 75])
    expect(overview.budget.spentMinor).toBe(150)
    expect(service.readCurrentExpenses(undefined, undefined, categories[0].id, overview.snapshot)?.rows[0]?.category)
      .toBe('Test A')
  })

})
