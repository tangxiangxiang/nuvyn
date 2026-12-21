import { afterEach, describe, expect, it } from 'vitest'
import { applyMigrations } from '../db.js'
import { checkDatabase } from '../migration/database.js'
import { createLedgerTestDatabase } from '../__tests__/helpers/ledgerDb.js'
import { createLedgerBudgetService, projectBudgetAmounts } from './budget.js'
import { createLedgerRepository } from './repository.js'
import { createLedgerService } from './service.js'
import { parseAccountCreateRequest, parseSettingsCreateRequest, parseTransactionCreateRequest } from './validation.js'

const cleanups: (() => void)[] = []
afterEach(() => { for (const close of cleanups.splice(0)) close() })

function fixture(version?: number) {
  const holder = createLedgerTestDatabase(version)
  cleanups.push(holder.cleanup)
  const { db } = holder
  const repo = createLedgerRepository(db)
  const ledger = createLedgerService(db, repo)
  const settings = parseSettingsCreateRequest({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' })
  ledger.createSettings(settings, 'test-budget-settings')
  return { db, repo, ledger }
}

describe('monthly budgets', () => {
  it('upgrades v80 without altering settings or synthesizing budgets', () => {
    const { db, repo } = fixture(80)
    const settings = repo.getSettings()
    expect(checkDatabase(db, 80)).toBe(80)
    applyMigrations(db)
    expect(checkDatabase(db)).toBe(81)
    expect(repo.getSettings()).toEqual(settings)
    expect(createLedgerBudgetService(db).readCurrent()).toBeNull()
    expect(() => db.exec("INSERT INTO ledger_monthly_budgets (month,kind,amount_minor) VALUES ('2026-13','default',3)")).toThrow()
  })

  it('keeps old defaults across months and years, distinguishes zero, opt-out and inheritance', () => {
    const { db } = fixture()
    let instant = Date.parse('2024-12-31T15:59:00Z')
    const service = createLedgerBudgetService(db, () => instant)
    expect(service.readCurrent()).toBeNull()
    expect(service.change({ kind:'default', amountMinor: 300000 })).toMatchObject({ month:'2024-12', daysRemaining:1, dailyAllowanceMinor:300000 })
    instant = Date.parse('2024-12-31T16:00:00Z')
    expect(service.readCurrent()).toMatchObject({ month:'2025-01', daysRemaining:31, budgetMinor:300000 })
    service.change({ kind:'default', amountMinor:280000 })
    expect(service.read('2024-12')).toMatchObject({ budgetMinor:300000, daysRemaining:null, dailyAllowanceMinor:null })
    expect(service.change({ kind:'month', month:'2025-01', amountMinor:0 })).toMatchObject({ source:'month', budgetMinor:0 })
    expect(service.readCurrent()).toMatchObject({ budgetMinor:0, usagePercent:null })
    service.change({ kind:'month', month:'2025-01', amountMinor:null })
    expect(service.readCurrent()).toBeNull()
    expect(service.change({ kind:'inherit', month:'2025-01' })).toMatchObject({ source:'default', budgetMinor:280000 })
    expect(() => service.change({ kind:'default', amountMinor:-1 })).toThrow()
    expect(() => service.change({ kind:'default', amountMinor:2.5 })).toThrow()
    expect(() => service.change({ kind:'default', amountMinor:Number.MAX_SAFE_INTEGER + 1 })).toThrow()
    expect(() => service.read('2025-02-01')).toThrow()
  })

  it('derives precise usage, capped progress and conservative daily allowance', () => {
    expect(projectBudgetAmounts(300000, 186000, 11)).toMatchObject({
      remainingMinor:114000, usagePercent:'62.00', progress:62, dailyAllowanceMinor:10363,
    })
    expect(projectBudgetAmounts(101, 101, 1)).toMatchObject({ remainingMinor:0, usagePercent:'100.00', progress:100, dailyAllowanceMinor:0 })
    expect(projectBudgetAmounts(100, 251, 1)).toMatchObject({ remainingMinor:-151, usagePercent:'251.00', progress:100, dailyAllowanceMinor:0 })
    expect(projectBudgetAmounts(0, 1, 1)).toMatchObject({ remainingMinor:-1, usagePercent:null, progress:100 })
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
    expect(budget.change({ kind:'default', amountMinor:500 })).toMatchObject({ month:'2024-02', spentMinor:101, daysRemaining:1 })
    expect(budget.read('2024-03')).toMatchObject({ spentMinor:202, dailyAllowanceMinor:null })
    expect(repo.getTransaction(expense.id)).not.toBeNull()
    ledger.excludeTransactionFromStatistics(expense.id)
    expect(budget.readCurrent()).toMatchObject({ spentMinor:0, remainingMinor:500 })
    ledger.restoreTransactionToStatistics(expense.id)
    const moved = ledger.patchTransaction(expense.id, {
      expectedVersion: expense.version, occurredAt: Date.parse('2024-02-29T16:10:00Z'), amountMinor: 121,
    })
    expect(budget.readCurrent()).toMatchObject({ spentMinor:0, remainingMinor:500 })
    expect(budget.read('2024-03')).toMatchObject({ spentMinor:323 })
    ledger.deleteTransaction(moved.id, { expectedVersion: moved.version })
    expect(budget.read('2024-03')).toMatchObject({ spentMinor:202 })
  })
})
