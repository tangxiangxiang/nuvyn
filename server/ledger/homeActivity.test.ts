import { afterEach, beforeEach, expect, it } from 'vitest'
import { createLedgerTestDatabase } from '../__tests__/helpers/ledgerDb.js'
import { createLedgerRepository, readLedgerActivityYear, readLedgerHomeActivity } from './repository.js'
import { createLedgerService } from './service.js'
import { parseAccountCreateRequest, parseSettingsCreateRequest, parseTransactionCreateRequest } from './validation.js'

const now = Date.parse('2024-12-31T16:00:00.010Z')
let fixture: ReturnType<typeof createLedgerTestDatabase>

beforeEach(() => { fixture = createLedgerTestDatabase() })
afterEach(() => fixture.cleanup())

it('projects independent logical transactions by business date without counting internal companions or values', () => {
  const { db } = fixture
  const repo = createLedgerRepository(db)
  const service = createLedgerService(db, repo, { now: () => now })
  const read = (year = '2024', through = '2025-01-01') => readLedgerActivityYear(db, year, through, now)
  expect(read()).toEqual([])
  service.createSettings(parseSettingsCreateRequest({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }), 'activity-settings')
  const account = (name: string, type = 'bank', nature = 'asset') => {
    const result = service.createAccount(parseAccountCreateRequest({
      name, type, nature, openingBalanceMinor: type === 'loan' ? 100000 : 0,
      openingDate: '2023-01-01', currency: 'CNY',
    }), `activity-account-${name}`)
    return JSON.parse(result.responseBodyJson).id as string
  }
  const bank = account('Bank')
  const cash = account('Cash', 'wallet')
  const loan = account('Loan', 'loan', 'liability')
  const categories = {
    income: service.listCategories('income', false)[0]!.id,
    expense: service.listCategories('expense', false)[0]!.id,
  }
  const leap = '2024-02-29T08:00:00Z'
  const create = (key: string, fields: object, occurredAt = leap) => JSON.parse(service.createTransaction(
    parseTransactionCreateRequest({ occurredAt: Date.parse(occurredAt), note: 'Private note', ...fields }),
    key,
  ).responseBodyJson)
  const expense = create('activity-small', { type: 'expense', accountId: bank, categoryId: categories.expense, amountMinor: 1 })
  create('activity-large', { type: 'expense', accountId: bank, categoryId: categories.expense, amountMinor: 1000000 })
  create('activity-refund', { type: 'income', accountId: bank, categoryId: categories.income, amountMinor: 999 })
  create('activity-transfer', { type: 'transfer', fromAccountId: bank, toAccountId: cash, amountMinor: 100 })
  const repayment = create('activity-repayment', { type: 'transfer', transferKind: 'repayment', fromAccountId: bank, toAccountId: loan, amountMinor: 200, feeMinor: 3 })
  create('activity-rebate', { type: 'transfer', transferKind: 'repayment', fromAccountId: bank, toAccountId: loan, amountMinor: 200, feeMinor: -4 })
  const withdrawal = create('activity-withdrawal', { type: 'transfer', transferKind: 'withdrawal', fromAccountId: cash, toAccountId: bank, amountMinor: 101, feeMinor: 7 })
  expect(repo.listTransactionsByGroupId(repayment.groupId).map(row => row.type)).toContain('expense')
  expect(repo.listTransactionsByGroupId(withdrawal.groupId).map(row => row.type)).toContain('expense')
  service.adjustAccount(loan, {
    targetBalanceMinor: -15000,
    expectedCalculatedBalanceMinor: service.getAccount(loan).currentBalanceMinor,
    occurredAt: now, note: 'Not cashflow',
  }, 'activity-adjustment')
  create('activity-new-year', { type: 'income', accountId: bank, categoryId: categories.income, amountMinor: 1 }, '2024-12-31T16:00:00.000Z')
  create('activity-future', { type: 'expense', accountId: bank, categoryId: categories.expense, amountMinor: 1 }, '2024-12-31T16:00:00.011Z')

  const oldDate = '2024-02-29'
  const movedDate = '2024-12-31'
  expect(read()).toEqual([{ date: oldDate, ledger: 7 }])
  const items = [...readLedgerHomeActivity(db, oldDate, oldDate, now, true)].map(row => row.item)
  expect(items).toHaveLength(7)
  expect(new Set(items.map(item => item.id)).size).toBe(7)
  expect(items.map(item => [item.transferKind ?? item.type, item.amountMinor])).toEqual(expect.arrayContaining([
    ['income', 999], ['expense', -1], ['expense', -1000000], ['general', 100],
    ['repayment', 203], ['repayment', 196], ['withdrawal', 108],
  ]))
  expect(read('2025')).toEqual([{ date: '2025-01-01', ledger: 1 }])
  expect(read('2025', '2024-12-31')).toEqual([])

  const amountEdit = service.patchTransaction(expense.id, { expectedVersion: expense.version, amountMinor: 300 })
  expect(read()).toEqual([{ date: oldDate, ledger: 7 }])
  const moved = service.patchTransaction(expense.id, {
    expectedVersion: amountEdit.version, occurredAt: Date.parse('2024-12-31T15:59:59.999Z'),
  })
  const expected = [{ date: oldDate, ledger: 6 }, { date: movedDate, ledger: 1 }]
  expect(read()).toEqual(expected)
  service.excludeTransactionFromStatistics(moved.id)
  expect(read()).toEqual(expected.slice(0, 1))
  service.restoreTransactionToStatistics(moved.id)
  expect(read()).toEqual(expected)

  const deleted = service.deleteTransaction(moved.id, { expectedVersion: moved.version })
  expect(read()).toEqual(expected.slice(0, 1))
  service.restoreDeletedTransaction(deleted.id, { expectedVersion: deleted.version, batchId: service.listTransactionRecycleBin({ legacy: false, limit: 10, offset: 0 }).entries[0]!.batchId })
  expect(read()).toEqual(expected)
  // This is a live projection, not an event log; repeating the read cannot
  // create duplicates or modify the database.
  expect(read()).toEqual(expected)
})
