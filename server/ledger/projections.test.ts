import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  LedgerAccountDto,
  LedgerCategoryDto,
  LedgerSettingsCreateRequest,
  LedgerTransactionDto,
  LedgerTransactionQuery,
} from '../../shared/ledgerProtocol.js'
import type { LedgerTransaction } from './domain.js'
import { checkDatabase } from '../migration/database.js'
import { createLedgerAnalysisExportSnapshot } from './analysisExport.js'
import { createLedgerRepository, readLedgerActivityYear, readLedgerHomeActivity, type LedgerRepository } from './repository.js'
import { createLedgerProjections, projectLedgerBudgetExpense, type LedgerProjections } from './projections.js'
import { createLedgerService, type LedgerService } from './service.js'
import { LedgerError } from './errors.js'
import {
  parseAccountCreateRequest,
  parseCategoryCreateRequest,
  parseSettingsCreateRequest,
  parseTransactionCreateRequest,
  parseTransactionQuery,
} from './validation.js'
import {
  createLedgerTestDatabase,
  type LedgerTestDatabase,
} from '../__tests__/helpers/ledgerDb.js'

const databases: LedgerTestDatabase[] = []
const TEST_NOW = Date.parse('2026-09-02T04:00:00.000Z')

interface ProjectionFixture {
  readonly database: LedgerTestDatabase
  readonly repository: LedgerRepository
  readonly service: LedgerService
  readonly projections: LedgerProjections
  readonly clock: { value: number }
}

function freshFixture(
  timezone = 'Asia/Shanghai',
  now = TEST_NOW,
  baseCurrency = 'CNY',
): ProjectionFixture {
  const database = createLedgerTestDatabase()
  databases.push(database)
  const repository = createLedgerRepository(database.db)
  const clock = { value: now }
  let nextId = 0
  const createId = () => `projection-test-${String(++nextId).padStart(4, '0')}`
  const service = createLedgerService(database.db, repository, {
    createId,
    now: () => clock.value,
  })
  const projections = createLedgerProjections(repository, { now: () => clock.value })
  const settings: LedgerSettingsCreateRequest = parseSettingsCreateRequest({
    baseCurrency,
    timezone,
  })
  service.createSettings(settings, 'projection-settings')
  return { database, repository, service, projections, clock }
}

afterEach(() => {
  for (const database of databases.splice(0)) database.cleanup()
})

function account(
  fixture: ProjectionFixture,
  key: string,
  overrides: Record<string, unknown> = {},
): LedgerAccountDto {
  const settings = fixture.repository.getSettings()
  const result = fixture.service.createAccount(parseAccountCreateRequest({
    name: 'Projection account',
    type: 'bank',
    nature: 'asset',
    openingBalanceMinor: 0,
    openingDate: '2026-01-01',
    currency: settings?.baseCurrency ?? 'CNY',
    ...overrides,
  }), key)
  expect(result.responseStatus).toBe(201)
  return JSON.parse(result.responseBodyJson) as LedgerAccountDto
}

function category(
  fixture: ProjectionFixture,
  key: string,
  overrides: Record<string, unknown> = {},
): LedgerCategoryDto {
  const result = fixture.service.createCategory(parseCategoryCreateRequest({
    kind: 'expense',
    name: `Projection category ${key}`,
    ...overrides,
  }), key)
  expect(result.responseStatus).toBe(201)
  return JSON.parse(result.responseBodyJson) as LedgerCategoryDto
}

function transaction(
  fixture: ProjectionFixture,
  key: string,
  value: Record<string, unknown>,
): LedgerTransactionDto {
  const result = fixture.service.createTransaction(parseTransactionCreateRequest({
    occurredAt: TEST_NOW,
    ...value,
  }), key)
  expect(result.responseStatus).toBe(201)
  return JSON.parse(result.responseBodyJson) as LedgerTransactionDto
}

function adjustment(
  fixture: ProjectionFixture,
  key: string,
  accountId: string,
  targetBalanceMinor: number,
  expectedCalculatedBalanceMinor: number,
): LedgerTransactionDto | null {
  const result = fixture.service.adjustAccount(accountId, {
    targetBalanceMinor,
    expectedCalculatedBalanceMinor,
    occurredAt: TEST_NOW,
    note: 'projection adjustment',
  }, key)
  const body = JSON.parse(result.responseBodyJson) as {
    adjustment: LedgerTransactionDto | null
  }
  return body.adjustment
}

function query(overrides: Record<string, unknown> = {}): LedgerTransactionQuery {
  return parseTransactionQuery(overrides)
}

function firstCategory(
  fixture: ProjectionFixture,
  kind: 'income' | 'expense',
): LedgerCategoryDto {
  const found = fixture.repository.listCategories({ includeArchived: true })
    .find((candidate) => candidate.kind === kind)
  if (!found) throw new Error(`missing seeded ${kind} category`)
  return {
    ...found,
    archivedAt: found.archivedAt,
    version: found.version,
    createdAt: found.createdAt,
    updatedAt: found.updatedAt,
  }
}

function expectLedgerCode(callback: () => unknown, code: LedgerError['code']): void {
  try {
    callback()
  } catch (error) {
    expect(error).toBeInstanceOf(LedgerError)
    expect((error as LedgerError).code).toBe(code)
    return
  }
  throw new Error(`Expected LedgerError ${code}`)
}

function insertValidTransaction(
  repository: LedgerRepository,
  transactionValue: LedgerTransaction,
): void {
  repository.insertTransaction(transactionValue)
}

describe('Ledger transaction query projections', () => {
  it('applies active/type/account/category/date filters and includes Adjustment in type=all', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'account-a')
    const other = account(fixture, 'account-b', { name: 'Other account' })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')

    const income = transaction(fixture, 'income', {
      type: 'income', amountMinor: 100, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 3_000, payee: 'Salary',
    })
    const expense = transaction(fixture, 'expense', {
      type: 'expense', amountMinor: 25, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 2_000, payee: 'Coffee',
    })
    const transfer = transaction(fixture, 'transfer', {
      type: 'transfer', amountMinor: 10, fromAccountId: asset.id, toAccountId: other.id,
      occurredAt: TEST_NOW - 1_000,
    })
    const adjustmentRow = adjustment(fixture, 'adjustment', asset.id, 66, 65)
    expect(adjustmentRow).not.toBeNull()

    const all = fixture.projections.listTransactions(query())
    expect(all.transactions.map((row) => row.id)).toEqual([
      adjustmentRow!.id,
      transfer.id,
      expense.id,
      income.id,
    ])
    expect(all.transactions.map((row) => row.type)).toEqual([
      'adjustment', 'transfer', 'expense', 'income',
    ])
    expect(all.page).toMatchObject({
      total: 4,
      incomeMinor: 100,
      expenseMinor: 25,
    })

    expect(fixture.projections.listTransactions(query({ type: 'income' })).transactions)
      .toEqual([income])
    expect(fixture.projections.listTransactions(query({ type: 'expense' })).transactions)
      .toEqual([expense])
    expect(fixture.projections.listTransactions(query({ type: 'transfer' })).transactions)
      .toEqual([transfer])
    expect(fixture.projections.listTransactions(query({ accountId: other.id }))
      .transactions.map((row) => row.id)).toEqual([transfer.id])
    expect(fixture.projections.listTransactions(query({ categoryId: expenseCategory.id }))
      .transactions.map((row) => row.id)).toEqual([expense.id])
    expect(fixture.projections.listTransactions(query({
      from: String(TEST_NOW - 2_000),
      to: String(TEST_NOW + 1),
    })).transactions.map((row) => row.id)).toEqual([
      adjustmentRow!.id, transfer.id, expense.id,
    ])
  })

  it('uses literal search matching and excludes deleted rows by default', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'search-account')
    const expenseCategory = category(fixture, 'search-category', { name: '搜索分类' })
    const percent = transaction(fixture, 'percent', {
      type: 'expense', amountMinor: 1, accountId: asset.id, categoryId: expenseCategory.id,
      payee: '100%', occurredAt: TEST_NOW - 3_000,
    })
    const underscore = transaction(fixture, 'underscore', {
      type: 'expense', amountMinor: 1, accountId: asset.id, categoryId: expenseCategory.id,
      payee: 'a_b', occurredAt: TEST_NOW - 2_000,
    })
    const slash = transaction(fixture, 'slash', {
      type: 'expense', amountMinor: 1, accountId: asset.id, categoryId: expenseCategory.id,
      note: 'c\\d', occurredAt: TEST_NOW - 1_000,
    })

    expect(fixture.projections.listTransactions(query({ search: ' 100% ' })).transactions)
      .toEqual([percent])
    expect(fixture.projections.listTransactions(query({ search: 'a_b' })).transactions)
      .toEqual([underscore])
    expect(fixture.projections.listTransactions(query({ search: 'c\\d' })).transactions)
      .toEqual([slash])
    expect(fixture.projections.listTransactions(query({ search: 'Projection account' })).transactions)
      .toEqual([slash, underscore, percent])
    expect(fixture.projections.listTransactions(query({ search: '搜索分类' })).transactions)
      .toEqual([slash, underscore, percent])
    expect(fixture.projections.listTransactions(query({ search: '   ' })).transactions)
      .toHaveLength(3)

    fixture.service.deleteTransaction(percent.id, { expectedVersion: 1 })
    expect(fixture.projections.listTransactions(query({ search: '100%' })).transactions)
      .toHaveLength(0)
    expect(fixture.projections.listTransactions(query({ search: '100%', includeDeleted: 'true' })).transactions)
      .toHaveLength(1)
  })

  it('searches transfers by source and destination account names', () => {
    const fixture = freshFixture()
    const source = account(fixture, 'transfer-search-source', { name: '微信零钱' })
    const destination = account(fixture, 'transfer-search-destination', { name: '招商银行储蓄卡' })
    const transfer = transaction(fixture, 'transfer-search', {
      type: 'transfer', amountMinor: 100, fromAccountId: source.id, toAccountId: destination.id,
    })

    expect(fixture.projections.listTransactions(query({ search: '微信' })).transactions)
      .toEqual([transfer])
    expect(fixture.projections.listTransactions(query({ search: '招商' })).transactions)
      .toEqual([transfer])
  })

  it('searches by transaction type presentation labels without conflating transfer subtypes', () => {
    const fixture = freshFixture()
    const incomeAccount = account(fixture, 'type-search-income', { name: 'Type search income' })
    const expenseAccount = account(fixture, 'type-search-expense', { name: 'Type search expense' })
    const bank = account(fixture, 'type-search-bank', { name: 'Type search bank' })
    const wallet = account(fixture, 'type-search-wallet', { name: 'Type search wallet', type: 'wallet' })
    const loan = account(fixture, 'type-search-loan', {
      name: 'Type search loan', type: 'loan', nature: 'liability',
    })
    const adjustmentAccount = account(fixture, 'type-search-adjustment', { name: 'Type search adjustment' })
    const incomeCategory = firstCategory(fixture, 'income')
    const expenseCategory = firstCategory(fixture, 'expense')

    const income = transaction(fixture, 'type-search-income-row', {
      type: 'income', amountMinor: 100, accountId: incomeAccount.id, categoryId: incomeCategory.id,
    })
    const expense = transaction(fixture, 'type-search-expense-row', {
      type: 'expense', amountMinor: 200, accountId: expenseAccount.id, categoryId: expenseCategory.id,
    })
    const generalTransfer = transaction(fixture, 'type-search-general-transfer', {
      type: 'transfer', transferKind: 'general', amountMinor: 300,
      fromAccountId: bank.id, toAccountId: wallet.id,
    })
    const repayment = transaction(fixture, 'type-search-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 400,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const withdrawal = transaction(fixture, 'type-search-withdrawal', {
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 500,
      fromAccountId: bank.id, toAccountId: wallet.id,
    })
    const adjustmentRow = adjustment(fixture, 'type-search-adjustment-row', adjustmentAccount.id, 600, 0)
    expect(adjustmentRow).not.toBeNull()

    const idsForSearch = (search: string) => fixture.projections
      .listTransactions(query({ search })).transactions.map((row) => row.id)

    expect(idsForSearch('收入')).toEqual([income.id])
    expect(idsForSearch('支出')).toEqual([expense.id])
    expect(idsForSearch('还款')).toEqual([repayment.id])
    expect(idsForSearch('提现')).toEqual([withdrawal.id])
    expect(idsForSearch('转账')).toEqual([generalTransfer.id])
    expect(idsForSearch('余额调整')).toEqual([adjustmentRow!.id])
    expect(idsForSearch('还')).toEqual([repayment.id])
    expect(idsForSearch('余额')).toEqual([adjustmentRow!.id])
  })

  it('combines type presentation search with text matches in summary and pagination', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'type-search-summary-bank', { name: 'Type search summary bank' })
    const loan = account(fixture, 'type-search-summary-loan', {
      name: '房贷', type: 'loan', nature: 'liability',
    })
    const incomeCategory = firstCategory(fixture, 'income')
    const repayment = transaction(fixture, 'type-search-summary-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 10_000, feeMinor: 500,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const interest = fixture.repository.listTransactionsByGroupId(repayment.groupId!)
      .find((row) => row.type === 'expense')!
    expect(interest.payee).toBe('房贷还款利息')
    const unrelatedIncome = transaction(fixture, 'type-search-summary-income', {
      type: 'income', amountMinor: 20_000, accountId: bank.id, categoryId: incomeCategory.id,
      payee: 'Salary',
    })

    const page = fixture.projections.listTransactions(query({ search: '还款', limit: '1' }))
    expect(page.transactions).toHaveLength(1)
    expect(page.page).toMatchObject({
      total: 1,
      incomeMinor: 0,
      expenseMinor: 500,
      repaymentMinor: 10_000,
    })

    const allRows = fixture.projections.listTransactions(query({ search: '还款', limit: '10' }))
    expect(allRows.transactions.map((row) => row.id)).toEqual([repayment.id])
    expect(allRows.transactions[0]).toMatchObject({ bundle: { chargeMinor: 500, totalMinor: 10_500 } })
    expect(allRows.transactions.map((row) => row.id)).not.toContain(unrelatedIncome.id)
    expect(interest.groupId).toBe(repayment.groupId)
  })

  it('searches exact amount magnitudes without numeric substring matches', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'amount-search-asset')
    const other = account(fixture, 'amount-search-other')
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')

    const expense38 = transaction(fixture, 'amount-search-expense-38', {
      type: 'expense', amountMinor: 3_800, accountId: asset.id, categoryId: expenseCategory.id,
      payee: 'Exact expense',
    })
    const income38 = transaction(fixture, 'amount-search-income-38', {
      type: 'income', amountMinor: 3_800, accountId: asset.id, categoryId: incomeCategory.id,
      payee: 'Exact income',
    })
    transaction(fixture, 'amount-search-expense-138', {
      type: 'expense', amountMinor: 13_800, accountId: asset.id, categoryId: expenseCategory.id,
      payee: 'Larger expense one',
    })
    transaction(fixture, 'amount-search-expense-380', {
      type: 'expense', amountMinor: 38_000, accountId: asset.id, categoryId: expenseCategory.id,
      payee: 'Larger expense two',
    })
    transaction(fixture, 'amount-search-expense-3800', {
      type: 'expense', amountMinor: 380_000, accountId: asset.id, categoryId: expenseCategory.id,
      payee: 'Larger expense three',
    })
    const transfer1245 = transaction(fixture, 'amount-search-transfer-1245', {
      type: 'transfer', transferKind: 'general', amountMinor: 124_584,
      fromAccountId: asset.id, toAccountId: other.id,
      payee: 'Exact transfer',
    })

    const idsForSearch = (search: string) => fixture.projections
      .listTransactions(query({ search })).transactions.map((row) => row.id)
    const exact38 = new Set([expense38.id, income38.id])

    expect(new Set(idsForSearch('38'))).toEqual(exact38)
    expect(new Set(idsForSearch('38.0'))).toEqual(exact38)
    expect(new Set(idsForSearch('38.00'))).toEqual(exact38)
    expect(new Set(idsForSearch('+38'))).toEqual(exact38)
    expect(new Set(idsForSearch('-38'))).toEqual(exact38)
    expect(idsForSearch('1,245.84')).toEqual([transfer1245.id])
  })

  it('summarizes every accounting row when search matches a grouped repayment member or displayed total', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'grouped-search-repayment-bank', { openingBalanceMinor: 500_000 })
    const loan = account(fixture, 'grouped-search-repayment-loan', {
      name: 'Grouped search loan', type: 'loan', nature: 'liability',
    })
    const repayment = transaction(fixture, 'grouped-search-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 150_000, feeMinor: 30_000,
      fromAccountId: bank.id, toAccountId: loan.id, note: 'Shared grouped repayment note',
    })
    const interestCategory = fixture.service.listCategories('expense', false)
      .find((item) => item.systemKey === 'interest')!
    const interest = fixture.repository.listTransactionsByGroupId(repayment.groupId!)
      .find((row) => row.type === 'expense')!

    for (const search of ['1800.00', '1500.00', '300.00', 'Grouped search loan', 'Shared grouped repayment note', '支出']) {
      const page = fixture.projections.listTransactions(query({ search, limit: '1' }))
      expect(page.transactions.map((row) => row.id)).toEqual([repayment.id])
      expect(page.page).toMatchObject({
        total: 1,
        incomeMinor: 0,
        expenseMinor: 30_000,
        repaymentMinor: 150_000,
        statisticsExcludedCount: 0,
      })
    }

    const paged = fixture.projections.listTransactions(query({
      search: '1500.00', limit: '1', offset: '1', sortBy: 'amount', sortDirection: 'asc',
    }))
    expect(paged.transactions).toEqual([])
    expect(paged.page).toMatchObject({
      total: 1,
      expenseMinor: 30_000,
      repaymentMinor: 150_000,
    })

    const scoped = [
      { query: { accountId: bank.id }, expected: { total: 1, expenseMinor: 30_000, repaymentMinor: 150_000 } },
      { query: { accountId: loan.id }, expected: { total: 1, expenseMinor: 30_000, repaymentMinor: 150_000 } },
      { query: { accountId: loan.id, categoryId: interestCategory.id }, expected: { total: 1, expenseMinor: 30_000, repaymentMinor: 0 } },
      { query: { accountId: loan.id, type: 'transfer' }, expected: { total: 1, expenseMinor: 0, repaymentMinor: 150_000 } },
      { query: { categoryId: interestCategory.id }, expected: { total: 1, expenseMinor: 30_000, repaymentMinor: 0 } },
      { query: { type: 'transfer' }, expected: { total: 1, expenseMinor: 0, repaymentMinor: 150_000 } },
      { query: { type: 'expense' }, expected: { total: 1, expenseMinor: 30_000, repaymentMinor: 150_000 } },
      { query: { from: String(TEST_NOW + 1) }, expected: { total: 0, expenseMinor: 0, repaymentMinor: 0 } },
    ] as const
    for (const item of scoped) {
      const result = fixture.projections.listTransactions(query({ search: '1800.00', ...item.query }))
      expect(result.page).toMatchObject(item.expected)
    }

    const internalGroup = fixture.projections.listTransactions(query({
      groupId: repayment.groupId,
      search: 'Shared grouped repayment note',
    }))
    expect(internalGroup.transactions.map((row) => row.type).sort()).toEqual(['expense', 'transfer'])
    expect(internalGroup.page).toMatchObject({
      total: 2,
      expenseMinor: 30_000,
      repaymentMinor: 150_000,
    })

    fixture.service.excludeTransactionFromStatistics(interest.id)
    const excludedCompanion = fixture.projections.listTransactions(query({ search: '1800.00' }))
    expect(excludedCompanion.transactions.map((row) => row.id)).toEqual([repayment.id])
    expect(excludedCompanion.transactions[0]).toMatchObject({ excludedFromStatistics: false, bundle: { chargeExcludedFromStatistics: true } })
    expect(excludedCompanion.page).toMatchObject({
      total: 1,
      expenseMinor: 0,
      repaymentMinor: 150_000,
      statisticsExcludedCount: 0,
    })

    fixture.service.excludeTransactionFromStatistics(repayment.id)
    const excludedParent = fixture.projections.listTransactions(query({ search: '1800.00' }))
    expect(excludedParent.page).toMatchObject({
      total: 1,
      expenseMinor: 0,
      repaymentMinor: 0,
      statisticsExcludedCount: 1,
    })

    const overviewBeforeSearch = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    for (const search of ['1800.00', '1500.00', '300.00']) {
      fixture.projections.listTransactions(query({ search }))
    }
    const overviewAfterSearch = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(overviewAfterSearch.accounts).toEqual(overviewBeforeSearch.accounts)
  })

  it('includes matched repayment charges once when filtering the destination account', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'account-summary-bank', { openingBalanceMinor: 500_000 })
    const loan = account(fixture, 'account-summary-loan', { name: 'Target loan', type: 'loan', nature: 'liability' })
    const otherLoan = account(fixture, 'account-summary-other-loan', { name: 'Other loan', type: 'loan', nature: 'liability' })
    const makeRepayment = (key: string, toAccountId: string, amountMinor: number, feeMinor: number) =>
      transaction(fixture, key, {
        type: 'transfer', transferKind: 'repayment', amountMinor, feeMinor,
        fromAccountId: bank.id, toAccountId, payee: key,
      })

    const interest = makeRepayment('Account repayment interest', loan.id, 150_000, 30_000)
    const rebate = makeRepayment('Account repayment rebate', loan.id, 50_000, -2_000)
    const principal = makeRepayment('Account repayment principal', loan.id, 20_000, 0)
    makeRepayment('Unrelated repayment', otherLoan.id, 70_000, 10_000)
    transaction(fixture, 'unrelated-ordinary-expense', {
      type: 'expense', amountMinor: 500, accountId: bank.id, categoryId: firstCategory(fixture, 'expense').id,
    })

    const filter = { accountId: loan.id }
    const expected = { total: 3, incomeMinor: 0, expenseMinor: 28_000, repaymentMinor: 220_000, statisticsExcludedCount: 0 }
    const first = fixture.projections.listTransactions(query({ ...filter, limit: '1' }))
    expect(first.transactions).toHaveLength(1)
    expect(first.page).toMatchObject(expected)
    const all = fixture.projections.listTransactions(query(filter))
    expect(new Set(all.transactions.map(row => row.id))).toEqual(new Set([interest.id, rebate.id, principal.id]))
    expect(all.page).toMatchObject(expected)
    expect(fixture.projections.listTransactions(query({ ...filter, search: 'repayment' })).page).toMatchObject(expected)
    expect(fixture.projections.listTransactions(query({ ...filter, search: 'rebate' })).page)
      .toMatchObject({ total: 1, expenseMinor: -2_000, repaymentMinor: 50_000 })

    // Internal accounting queries still filter atomic rows, not whole visible groups.
    expect(fixture.projections.listTransactions(query({ ...filter, groupId: interest.groupId })).page)
      .toMatchObject({ total: 1, expenseMinor: 0, repaymentMinor: 150_000 })
    expect(fixture.projections.listTransactions(query({ ...filter, includeDeleted: 'true' })).page)
      .toMatchObject({ total: 3, expenseMinor: 0, repaymentMinor: 220_000 })

    const charge = fixture.repository.listTransactionsByGroupId(interest.groupId!).find(row => row.type === 'expense')!
    fixture.service.excludeTransactionFromStatistics(charge.id)
    expect(fixture.projections.listTransactions(query(filter)).page)
      .toMatchObject({ total: 3, expenseMinor: -2_000, repaymentMinor: 220_000, statisticsExcludedCount: 0 })
    fixture.service.excludeTransactionFromStatistics(rebate.id)
    expect(fixture.projections.listTransactions(query(filter)).page)
      .toMatchObject({ total: 3, expenseMinor: -2_000, repaymentMinor: 170_000, statisticsExcludedCount: 1 })
  })

  it('keeps grouped repayment rebates signed when any grouped amount matches', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'grouped-search-rebate-bank')
    const loan = account(fixture, 'grouped-search-rebate-loan', {
      name: 'Rebate loan', type: 'loan', nature: 'liability',
    })
    const repayment = transaction(fixture, 'grouped-search-rebate', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 180_000, feeMinor: -1,
      fromAccountId: bank.id, toAccountId: loan.id,
    })

    for (const search of ['1800', '1799.99', '0.01', '-0.01']) {
      const result = fixture.projections.listTransactions(query({ search }))
      expect(result.transactions.map((row) => row.id)).toEqual([repayment.id])
      expect(result.page).toMatchObject({
        total: 1,
        incomeMinor: 0,
        expenseMinor: -1,
        repaymentMinor: 180_000,
        statisticsExcludedCount: 0,
      })
    }
    const income = fixture.projections.listTransactions(query({ search: '收入' }))
    expect(income.transactions).toEqual([])
    expect.soft(income.page).toEqual({
      nextCursor: null,
      total: 0,
      incomeMinor: 0,
      expenseMinor: 0,
      repaymentMinor: 0,
      statisticsExcludedCount: 0,
    })

    const expense = fixture.projections.listTransactions(query({ search: '支出' }))
    expect.soft(expense.transactions.map((row) => row.id)).toEqual([repayment.id])
    expect(expense.page).toEqual({
      nextCursor: null,
      total: 1,
      incomeMinor: 0,
      expenseMinor: -1,
      repaymentMinor: 180_000,
      statisticsExcludedCount: 0,
    })
  })

  it('preserves ordinary income, literal text matches, and exclusion rules for repayment rebates', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'rebate-types-bank')
    const loan = account(fixture, 'rebate-types-loan', {
      name: 'Rebate loan', type: 'loan', nature: 'liability',
    })
    const income = transaction(fixture, 'rebate-types-income', {
      type: 'income', amountMinor: 900, accountId: bank.id, categoryId: firstCategory(fixture, 'income').id,
    })
    const rebate = transaction(fixture, 'rebate-types-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 180_000, feeMinor: -1,
      fromAccountId: bank.id, toAccountId: loan.id, note: '收入核对',
    })
    const companion = fixture.repository.listTransactionsByGroupId(rebate.groupId!)
      .find((row) => row.type === 'income')!

    const expectPage = (
      filter: Record<string, unknown>,
      ids: string[],
      incomeMinor: number,
      expenseMinor: number,
      repaymentMinor: number,
      statisticsExcludedCount = 0,
    ) => {
      const result = fixture.projections.listTransactions(query(filter))
      expect(result.transactions.map((row) => row.id).sort()).toEqual([...ids].sort())
      expect(result.page).toEqual({
        nextCursor: null, total: ids.length, incomeMinor, expenseMinor, repaymentMinor, statisticsExcludedCount,
      })
    }

    expectPage({ search: '收入', type: 'income' }, [income.id], 900, 0, 0)
    expectPage({ search: '支出', type: 'income' }, [], 0, 0, 0)
    expectPage({ search: '支出', type: 'expense' }, [rebate.id], 0, -1, 180_000)
    expectPage({ search: '收入' }, [income.id, rebate.id], 900, -1, 180_000)
    fixture.service.excludeTransactionFromStatistics(companion.id)
    expectPage({ search: '支出' }, [rebate.id], 0, 0, 180_000)
    fixture.service.excludeTransactionFromStatistics(rebate.id)
    expectPage({ search: '支出' }, [rebate.id], 0, 0, 0, 1)
  })

  it.each([
    { feeMinor: 30_000, displayed: '2100.00', charge: '300.00' },
    { feeMinor: -1, displayed: '1799.99', charge: '0.01' },
  ])('keeps atomic repayment search and summary aligned for a $feeMinor charge', ({ feeMinor, displayed, charge }) => {
    const fixture = freshFixture()
    const bank = account(fixture, 'atomic-search-bank')
    const loan = account(fixture, 'atomic-search-loan', {
      name: 'Atomic loan', type: 'loan', nature: 'liability',
    })
    const repayment = transaction(fixture, 'atomic-search-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 180_000, feeMinor,
      fromAccountId: bank.id, toAccountId: loan.id, payee: 'External reference',
    })
    const groupId = repayment.groupId!
    const companion = fixture.repository.listTransactionsByGroupId(groupId)
      .find((row) => row.type === 'expense' || row.type === 'income')!
    const deletedScope = { includeDeleted: 'true' }
    const expectPage = (
      filter: Record<string, unknown>,
      ids: string[],
      expenseMinor: number,
      repaymentMinor: number,
      total = ids.length,
    ) => {
      const result = fixture.projections.listTransactions(query(filter))
      expect(result.transactions.map((row) => row.id).sort()).toEqual([...ids].sort())
      expect.soft(result.page).toMatchObject({
        total, incomeMinor: 0, expenseMinor, repaymentMinor, statisticsExcludedCount: 0,
      })
      return result
    }

    expectPage({ groupId }, [repayment.id, companion.id], feeMinor, 180_000)
    for (const search of ['1800.00', displayed, 'External reference']) {
      expectPage({ groupId, search }, [repayment.id], 0, 180_000)
    }
    for (const scope of [{ groupId }, deletedScope]) {
      expectPage({ ...scope, search: charge }, [repayment.id, companion.id], feeMinor, 180_000)
    }
    expectPage({ ...deletedScope, search: displayed }, [repayment.id], 0, 180_000)
    expectPage({ ...deletedScope, search: 'External reference' }, [repayment.id], 0, 180_000)

    const firstPage = expectPage({ groupId, search: charge, limit: '1' }, [companion.id], feeMinor, 180_000, 2)
    expect(firstPage.page.nextCursor).not.toBeNull()
    const lastPage = expectPage(
      { groupId, search: charge, limit: '1', cursor: firstPage.page.nextCursor },
      [repayment.id], feeMinor, 180_000, 2,
    )
    expect(lastPage.page.nextCursor).toBeNull()

    fixture.service.deleteTransaction(repayment.id, { expectedVersion: repayment.version })
    expectPage({ groupId }, [], 0, 0)
    const deleted = expectPage({ groupId, ...deletedScope }, [repayment.id, companion.id], feeMinor, 180_000)
    expect(deleted.transactions.map((row) => row.deletedAt)).toEqual([TEST_NOW, TEST_NOW])
    for (const search of ['1800.00', 'External reference']) {
      expectPage({ ...deletedScope, search }, [repayment.id], 0, 180_000)
    }
    for (const search of [charge, companion.payee]) {
      expectPage({ ...deletedScope, search }, [companion.id], feeMinor, 0)
    }
    expectPage({ ...deletedScope, search: displayed }, [], 0, 0)
  })

  it('counts multiple grouped repayments once each and keeps zero-fee repayments atomic', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'grouped-search-multiple-bank')
    const loan = account(fixture, 'grouped-search-multiple-loan', {
      name: 'Multiple repayment loan', type: 'loan', nature: 'liability',
    })
    const first = transaction(fixture, 'grouped-search-multiple-first', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 150_000, feeMinor: 30_000,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const second = transaction(fixture, 'grouped-search-multiple-second', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 150_000, feeMinor: 30_000,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const ungrouped = transaction(fixture, 'grouped-search-zero-fee', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 20_000,
      fromAccountId: bank.id, toAccountId: loan.id,
    })

    const groupedMatches = fixture.projections.listTransactions(query({ search: '300.00' }))
    expect(new Set(groupedMatches.transactions.map((row) => row.id))).toEqual(new Set([first.id, second.id]))
    expect(groupedMatches.page).toMatchObject({
      total: 2,
      expenseMinor: 60_000,
      repaymentMinor: 300_000,
      statisticsExcludedCount: 0,
    })

    const noFeeMatch = fixture.projections.listTransactions(query({ search: '200.00' }))
    expect(noFeeMatch.transactions.map((row) => row.id)).toEqual([ungrouped.id])
    expect(noFeeMatch.page).toMatchObject({
      total: 1,
      expenseMinor: 0,
      repaymentMinor: 20_000,
      statisticsExcludedCount: 0,
    })
  })

  it('matches grouped withdrawals by displayed amount, principal, and fee in both fee modes', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'grouped-search-withdrawal-bank')
    const wallet = account(fixture, 'grouped-search-withdrawal-wallet')
    const extra = transaction(fixture, 'grouped-search-withdrawal-extra', {
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 10_000, feeMinor: 100, feeMode: 'extra',
      fromAccountId: bank.id, toAccountId: wallet.id,
    })
    const deducted = transaction(fixture, 'grouped-search-withdrawal-deducted', {
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 10_000, feeMinor: 100, feeMode: 'deducted',
      fromAccountId: bank.id, toAccountId: wallet.id,
    })

    const expectSummary = (search: string, ids: string[], expenseMinor: number) => {
      const result = fixture.projections.listTransactions(query({ search }))
      expect(new Set(result.transactions.map((row) => row.id))).toEqual(new Set(ids))
      expect(result.page).toMatchObject({
        total: ids.length,
        incomeMinor: 0,
        expenseMinor,
        repaymentMinor: 0,
        statisticsExcludedCount: 0,
      })
    }

    expectSummary('101.00', [extra.id], 100)
    expectSummary('100.00', [extra.id, deducted.id], 200)
    expectSummary('99.00', [deducted.id], 100)
    expectSummary('1.00', [extra.id, deducted.id], 200)

    for (const accountId of [bank.id, wallet.id]) {
      const result = fixture.projections.listTransactions(query({ accountId, search: '1.00' }))
      expect(new Set(result.transactions.map(row => row.id))).toEqual(new Set([extra.id, deducted.id]))
      expect(result.page).toMatchObject({ total: 2, incomeMinor: 0, expenseMinor: 200, repaymentMinor: 0 })
    }

    const feeCategory = fixture.service.listCategories('expense', false)
      .find((item) => item.systemKey === 'fee')!
    const categoryResult = fixture.projections.listTransactions(query({
      categoryId: feeCategory.id,
      search: '101.00',
    }))
    expect(categoryResult.transactions.map((row) => row.id)).toEqual([extra.id])
    expect(categoryResult.page).toMatchObject({
      total: 1,
      expenseMinor: 100,
      repaymentMinor: 0,
    })
  })

  it('keeps category-filtered analytics limited to accounting rows in that category', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'grouped-search-category-bank')
    const loan = account(fixture, 'grouped-search-category-loan', {
      name: 'Category loan', type: 'loan', nature: 'liability',
    })
    const interestCategory = fixture.service.listCategories('expense', false)
      .find((item) => item.systemKey === 'interest')!
    const repayment = transaction(fixture, 'grouped-search-category-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 150_000, feeMinor: 30_000,
      fromAccountId: bank.id, toAccountId: loan.id,
    })

    const result = fixture.projections.listTransactions(query({
      categoryId: interestCategory.id,
      search: '1800.00',
    }))
    expect(result.transactions.map((row) => row.id)).toEqual([repayment.id])
    expect(result.page).toMatchObject({
      total: 1,
      incomeMinor: 0,
      expenseMinor: 30_000,
      repaymentMinor: 0,
      statisticsExcludedCount: 0,
    })
  })

  it('searches signed Adjustment amounts by exact magnitude', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'adjustment-amount-search-asset', { openingBalanceMinor: 10_000 })
    const increased = adjustment(fixture, 'adjustment-amount-search-increase', asset.id, 13_800, 10_000)
    const decreased = adjustment(fixture, 'adjustment-amount-search-decrease', asset.id, 10_000, 13_800)

    expect(increased?.amountMinor).toBe(3_800)
    expect(decreased?.amountMinor).toBe(-3_800)
    const idsForSearch = (search: string) => fixture.projections
      .listTransactions(query({ search })).transactions.map((row) => row.id)

    for (const search of ['38', '38.00', '+38', '-38']) {
      expect(new Set(idsForSearch(search))).toEqual(new Set([increased!.id, decreased!.id]))
    }
    expect(idsForSearch('138')).toEqual([])
    expect(idsForSearch('3800')).toEqual([])
  })

  it('combines exact amount matching with the existing fuzzy text OR search', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'amount-search-text-asset')
    const expenseCategory = firstCategory(fixture, 'expense')
    const exactAmount = transaction(fixture, 'amount-search-text-exact', {
      type: 'expense', amountMinor: 3_800, accountId: asset.id, categoryId: expenseCategory.id,
      payee: 'Ordinary merchant',
    })
    const fuzzyText = transaction(fixture, 'amount-search-text-fuzzy', {
      type: 'expense', amountMinor: 5_000, accountId: asset.id, categoryId: expenseCategory.id,
      payee: '38号便利店',
    })

    expect(new Set(fixture.projections.listTransactions(query({ search: '38' })).transactions.map((row) => row.id)))
      .toEqual(new Set([exactAmount.id, fuzzyText.id]))
  })

  it('keeps exact amount search summaries independent from pagination', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'amount-search-summary-bank')
    const loan = account(fixture, 'amount-search-summary-loan', {
      name: 'Summary loan', type: 'loan', nature: 'liability',
    })
    const incomeCategory = firstCategory(fixture, 'income')
    const expenseCategory = firstCategory(fixture, 'expense')

    const income = transaction(fixture, 'amount-search-summary-income', {
      type: 'income', amountMinor: 3_800, accountId: bank.id, categoryId: incomeCategory.id,
    })
    const expense = transaction(fixture, 'amount-search-summary-expense', {
      type: 'expense', amountMinor: 3_800, accountId: bank.id, categoryId: expenseCategory.id,
    })
    const repayment = transaction(fixture, 'amount-search-summary-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 3_800,
      fromAccountId: bank.id, toAccountId: loan.id,
    })

    const page = fixture.projections.listTransactions(query({ search: '38', limit: '1' }))
    expect(page.transactions).toHaveLength(1)
    expect(page.page).toMatchObject({
      total: 3,
      incomeMinor: 3_800,
      expenseMinor: 3_800,
      repaymentMinor: 3_800,
    })

    const allRows = fixture.projections.listTransactions(query({ search: '38', limit: '10' }))
    expect(new Set(allRows.transactions.map((row) => row.id)))
      .toEqual(new Set([income.id, expense.id, repayment.id]))
  })

  it('keeps excluded rows and account truth while removing them from analytics', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'statistics-exclusion-projection-asset', { openingBalanceMinor: 10_000 })
    const liability = account(fixture, 'statistics-exclusion-projection-liability', {
      name: 'Projection loan', type: 'loan', nature: 'liability', openingBalanceMinor: 0,
    })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')
    const income = transaction(fixture, 'statistics-exclusion-income', {
      type: 'income', amountMinor: 100, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 5_000,
    })
    const includedExpense = transaction(fixture, 'statistics-exclusion-included-expense', {
      type: 'expense', amountMinor: 40, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 4_000,
    })
    const excludedExpense = transaction(fixture, 'statistics-exclusion-excluded-expense', {
      type: 'expense', amountMinor: 20, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 3_000, payee: '社保扣款',
    })
    const includedRepayment = transaction(fixture, 'statistics-exclusion-included-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 50,
      fromAccountId: asset.id, toAccountId: liability.id, occurredAt: TEST_NOW - 2_000,
    })
    const excludedRepayment = transaction(fixture, 'statistics-exclusion-excluded-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 60,
      fromAccountId: asset.id, toAccountId: liability.id, occurredAt: TEST_NOW - 1_000,
    })

    const beforeOverview = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    const beforeDetail = fixture.projections.getAccountTransactions(asset.id, query({ limit: '50' }))
    const beforeBalanceTrend = fixture.projections.getAccountBalanceTrend(asset.id, 7)
    fixture.service.excludeTransactionFromStatistics(excludedExpense.id)
    fixture.service.excludeTransactionFromStatistics(excludedRepayment.id)

    const page = fixture.projections.listTransactions(query({ limit: '1' }))
    expect(page.transactions).toHaveLength(1)
    expect(page.page).toMatchObject({
      total: 5,
      incomeMinor: 100,
      expenseMinor: 40,
      repaymentMinor: 50,
      statisticsExcludedCount: 2,
    })
    const allRows = fixture.projections.listTransactions(query({ limit: '50' }))
    expect(new Set(allRows.transactions.map((row) => row.id))).toEqual(new Set([
      income.id,
      includedExpense.id,
      excludedExpense.id,
      includedRepayment.id,
      excludedRepayment.id,
    ]))
    expect(allRows.transactions.find((row) => row.id === excludedExpense.id))
      .toMatchObject({ excludedFromStatistics: true })

    const afterOverview = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(afterOverview.assetTotalMinor).toBe(beforeOverview.assetTotalMinor)
    expect(afterOverview.liabilityTotalMinor).toBe(beforeOverview.liabilityTotalMinor)
    expect(afterOverview.netWorthMinor).toBe(beforeOverview.netWorthMinor)
    expect(afterOverview.accounts).toEqual(beforeOverview.accounts)
    expect(afterOverview.cashflow).toEqual({
      incomeMinor: 100,
      expenseMinor: 40,
      repaymentMinor: 50,
      balanceMinor: 60,
    })
    expect(afterOverview.categoryBreakdown.expense).toEqual(expect.arrayContaining([
      expect.objectContaining({ categoryId: expenseCategory.id, amountMinor: 40 }),
    ]))
    expect(afterOverview.periods.find((period) => period.period === 'month')).toMatchObject({
      incomeMinor: 100,
      expenseMinor: 40,
      repaymentMinor: 50,
      balanceMinor: 60,
    })
    expect(afterOverview.trend.at(-1)).toMatchObject({
      incomeMinor: 100,
      expenseMinor: 40,
      repaymentMinor: 50,
    })
    expect(afterOverview.recentTransactions.map((row) => row.id)).toContain(excludedExpense.id)
    expect(afterOverview.recentTransactions.find((row) => row.id === excludedRepayment.id))
      .toMatchObject({ excludedFromStatistics: true })
    expect(fixture.projections.getTrend(12)).toEqual(afterOverview.trend)

    const afterDetail = fixture.projections.getAccountTransactions(asset.id, query({ limit: '50' }))
    expect(afterDetail.movement).toEqual(beforeDetail.movement)
    expect(afterDetail.transactionBalances).toEqual(beforeDetail.transactionBalances)
    expect(afterDetail.transactions.map((row) => row.id)).toEqual(beforeDetail.transactions.map((row) => row.id))
    expect(fixture.projections.getAccountBalanceTrend(asset.id, 7)).toEqual(beforeBalanceTrend)
  })

  it('uses the Ledger base currency exponent and fails soft for invalid amount syntax', () => {
    const jpyFixture = freshFixture('Asia/Shanghai', TEST_NOW, 'JPY')
    const jpyAsset = account(jpyFixture, 'amount-search-jpy-asset')
    const jpy38 = transaction(jpyFixture, 'amount-search-jpy-38', {
      type: 'expense', amountMinor: 38, accountId: jpyAsset.id,
      categoryId: firstCategory(jpyFixture, 'expense').id,
      payee: 'JPY exact expense',
    })
    transaction(jpyFixture, 'amount-search-jpy-3800', {
      type: 'expense', amountMinor: 3_800, accountId: jpyAsset.id,
      categoryId: firstCategory(jpyFixture, 'expense').id,
      payee: 'JPY larger expense',
    })

    expect(jpyFixture.projections.listTransactions(query({ search: '38' })).transactions)
      .toEqual([jpy38])
    expect(jpyFixture.projections.listTransactions(query({ search: '38.00' })).transactions)
      .toHaveLength(0)

    const cnyFixture = freshFixture()
    const cnyAsset = account(cnyFixture, 'amount-search-invalid-asset')
    const expenseCategory = firstCategory(cnyFixture, 'expense')
    transaction(cnyFixture, 'amount-search-invalid-row', {
      type: 'expense', amountMinor: 5_000, accountId: cnyAsset.id,
      categoryId: expenseCategory.id,
      payee: 'Invalid amount fixture',
    })
    const invalidSyntaxes = ['1,2', '1e3', '38.123', '999999999999999999999999999']
    for (const search of invalidSyntaxes) {
      expect(cnyFixture.projections.listTransactions(query({ search })).transactions)
        .toHaveLength(0)
    }
  })

  it('keeps the three-field keyset order continuous across pages', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'cursor-account')
    const expenseCategory = firstCategory(fixture, 'expense')
    const rows: LedgerTransaction[] = [
      {
        id: 'cursor-a', type: 'expense', amountMinor: 1, accountId: asset.id,
        categoryId: expenseCategory.id, occurredAt: TEST_NOW, payee: '', note: '',
        deletedAt: null, version: 1, createdAt: TEST_NOW, updatedAt: TEST_NOW,
      },
      {
        id: 'cursor-b', type: 'expense', amountMinor: 2, accountId: asset.id,
        categoryId: expenseCategory.id, occurredAt: TEST_NOW, payee: '', note: '',
        deletedAt: null, version: 1, createdAt: TEST_NOW, updatedAt: TEST_NOW,
      },
      {
        id: 'cursor-c', type: 'expense', amountMinor: 3, accountId: asset.id,
        categoryId: expenseCategory.id, occurredAt: TEST_NOW, payee: '', note: '',
        deletedAt: null, version: 1, createdAt: TEST_NOW, updatedAt: TEST_NOW,
      },
    ]
    rows.forEach((row) => insertValidTransaction(fixture.repository, row))

    const full = fixture.projections.listTransactions(query({ limit: '200' }))
    expect(full.transactions.map((row) => row.id)).toEqual(['cursor-c', 'cursor-b', 'cursor-a'])

    const pageIds: string[] = []
    let cursor: string | undefined
    for (;;) {
      const page = fixture.projections.listTransactions(query({
        limit: '1',
        ...(cursor === undefined ? {} : { cursor }),
      }))
      pageIds.push(...page.transactions.map((row) => row.id))
      if (page.page.nextCursor === null) break
      cursor = page.page.nextCursor
    }
    expect(pageIds).toEqual(full.transactions.map((row) => row.id))
    expect(new Set(pageIds).size).toBe(pageIds.length)

    const offsetPage = fixture.projections.listTransactions(query({ limit: '1', offset: '1' }))
    expect(offsetPage.transactions.map((row) => row.id)).toEqual(['cursor-b'])
    expect(offsetPage.page).toMatchObject({ total: 3, incomeMinor: 0, expenseMinor: 6 })

    expectLedgerCode(
      () => fixture.projections.listTransactions(query({ cursor: 'not-a-cursor' })),
      'ledger-validation-failed',
    )
  })

  it('sorts the full transaction result by signed amount before applying the offset', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'amount-sort-account')
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')
    const smallIncome = transaction(fixture, 'amount-sort-small-income', {
      type: 'income', amountMinor: 100, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 3_000, payee: 'small income',
    })
    const expense = transaction(fixture, 'amount-sort-expense', {
      type: 'expense', amountMinor: 500, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 2_000, payee: 'expense',
    })
    const largeIncome = transaction(fixture, 'amount-sort-large-income', {
      type: 'income', amountMinor: 1_000, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 1_000, payee: 'large income',
    })

    const descending = fixture.projections.listTransactions(query({
      sortBy: 'amount', sortDirection: 'desc', limit: '2', offset: '0',
    }))
    expect(descending.transactions.map((row) => row.id)).toEqual([largeIncome.id, smallIncome.id])

    const ascending = fixture.projections.listTransactions(query({
      sortBy: 'amount', sortDirection: 'asc', limit: '2', offset: '0',
    }))
    expect(ascending.transactions.map((row) => row.id)).toEqual([expense.id, smallIncome.id])
    expect(descending.page.nextCursor).toBeNull()
    expect(ascending.page.nextCursor).toBeNull()
  })

  it('sorts and searches grouped transfers by their exact displayed amounts', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'grouped-amount-bank')
    const loan = account(fixture, 'grouped-amount-loan', {
      name: 'Grouped amount loan', type: 'loan', nature: 'liability',
    })
    const wallet = account(fixture, 'grouped-amount-wallet', { name: 'Grouped amount wallet', type: 'wallet' })
    const interest = transaction(fixture, 'grouped-amount-interest', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 1_500, feeMinor: 300,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const noCharge = transaction(fixture, 'grouped-amount-no-charge', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 1_700,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const rebate = transaction(fixture, 'grouped-amount-rebate', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 1_800, feeMinor: -1,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const ordinary = transaction(fixture, 'grouped-amount-ordinary', {
      type: 'transfer', transferKind: 'general', amountMinor: 1_200,
      fromAccountId: bank.id, toAccountId: wallet.id,
    })
    const extraWithdrawal = transaction(fixture, 'grouped-amount-extra-withdrawal', {
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 1_000, feeMinor: 100, feeMode: 'extra',
      fromAccountId: bank.id, toAccountId: wallet.id,
    })
    const deductedWithdrawal = transaction(fixture, 'grouped-amount-deducted-withdrawal', {
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 1_000, feeMinor: 100, feeMode: 'deducted',
      fromAccountId: bank.id, toAccountId: wallet.id,
    })

    const page = (offset: number) => fixture.projections.listTransactions(query({
      type: 'transfer', sortBy: 'amount', sortDirection: 'desc', limit: '2', offset: String(offset),
    }))
    expect(page(0).transactions.map(({ id }) => id)).toEqual([interest.id, rebate.id])
    expect(page(2).transactions.map(({ id }) => id)).toEqual([noCharge.id, ordinary.id])
    expect(page(4).transactions.map(({ id }) => id)).toEqual([extraWithdrawal.id, deductedWithdrawal.id])
    expect(page(4).page.total).toBe(6)

    const matchingIds = (search: string) => fixture.projections
      .listTransactions(query({ search, limit: '50' })).transactions.map(({ id }) => id)
    expect(matchingIds('18.00').filter((id) => id === interest.id)).toHaveLength(1)
    expect(matchingIds('17.99').filter((id) => id === rebate.id)).toHaveLength(1)
    expect(matchingIds('3.00').filter((id) => id === interest.id)).toHaveLength(1)
    expect(matchingIds('0.01').filter((id) => id === rebate.id)).toHaveLength(1)
    expect(matchingIds('-0.01').filter((id) => id === rebate.id)).toHaveLength(1)
    expect(matchingIds('11.00').filter((id) => id === extraWithdrawal.id)).toHaveLength(1)
    expect(matchingIds('10.00').filter((id) => id === deductedWithdrawal.id)).toHaveLength(1)
    expect(ordinary.amountMinor).toBe(1_200)
  })
})

describe('Ledger Account Detail projections', () => {
  it('keeps offset and cursor page balances anchored to complete account history', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'paged-balance', { openingBalanceMinor: 1_000 })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')
    const oldest = transaction(fixture, 'paged-income', {
      type: 'income', amountMinor: 200, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 3_000,
    })
    const middle = transaction(fixture, 'paged-expense-middle', {
      type: 'expense', amountMinor: 50, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 2_000,
    })
    transaction(fixture, 'paged-expense-latest', {
      type: 'expense', amountMinor: 100, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 1_000,
    })

    const firstPage = fixture.projections.getAccountTransactions(asset.id, query({ limit: '1' }))
    const cursorPage = fixture.projections.getAccountTransactions(asset.id, query({
      limit: '1', cursor: firstPage.page.nextCursor!,
    }))
    const offsetPage = fixture.projections.getAccountTransactions(asset.id, query({ limit: '1', offset: '1' }))
    const thirdPage = fixture.projections.getAccountTransactions(asset.id, query({ limit: '1', offset: '2' }))

    expect(cursorPage.transactionBalances).toEqual([{ transactionId: middle.id, balanceMinor: 1_150 }])
    expect(offsetPage.transactionBalances).toEqual([{ transactionId: middle.id, balanceMinor: 1_150 }])
    expect(thirdPage.transactionBalances).toEqual([{ transactionId: oldest.id, balanceMinor: 1_200 }])
  })

  it('includes hidden transactions in every filtered row balance', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'filtered-balance', { openingBalanceMinor: 1_000 })
    const food = category(fixture, 'food', { name: 'Food' })
    const transport = category(fixture, 'transport', { name: 'Transport' })
    const incomeCategory = firstCategory(fixture, 'income')
    const olderExpense = transaction(fixture, 'filtered-older-expense', {
      type: 'expense', amountMinor: 50, accountId: asset.id, categoryId: food.id,
      occurredAt: TEST_NOW - 3_000, payee: 'Apple Store',
    })
    transaction(fixture, 'filtered-hidden-income', {
      type: 'income', amountMinor: 200, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 2_000, payee: 'Salary',
    })
    const latestExpense = transaction(fixture, 'filtered-latest-expense', {
      type: 'expense', amountMinor: 20, accountId: asset.id, categoryId: transport.id,
      occurredAt: TEST_NOW - 1_000, payee: 'Apple Store',
    })

    const expected = [
      { transactionId: latestExpense.id, balanceMinor: 1_130 },
      { transactionId: olderExpense.id, balanceMinor: 950 },
    ]
    expect(fixture.projections.getAccountTransactions(asset.id, query({ type: 'expense' })).transactionBalances)
      .toEqual(expected)
    expect(fixture.projections.getAccountTransactions(asset.id, query({ search: 'Apple' })).transactionBalances)
      .toEqual(expected)
    expect(fixture.projections.getAccountTransactions(asset.id, query({ categoryId: food.id })).transactionBalances)
      .toEqual([expected[1]])
    expect(fixture.projections.getAccountTransactions(asset.id, query({
      type: 'expense', from: String(TEST_NOW - 4_000), to: String(TEST_NOW),
    })).transactionBalances).toEqual(expected)
  })

  it('uses createdAt and id tie breakers for every returned balance', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'tie-balance', { openingBalanceMinor: 1_000 })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')
    const rows: LedgerTransaction[] = [
      {
        id: 'tie-a', type: 'income', amountMinor: 100, accountId: asset.id,
        categoryId: incomeCategory.id, occurredAt: TEST_NOW, payee: '', note: '',
        deletedAt: null, version: 1, createdAt: TEST_NOW, updatedAt: TEST_NOW,
      },
      {
        id: 'tie-b', type: 'expense', amountMinor: 20, accountId: asset.id,
        categoryId: expenseCategory.id, occurredAt: TEST_NOW, payee: '', note: '',
        deletedAt: null, version: 1, createdAt: TEST_NOW, updatedAt: TEST_NOW,
      },
      {
        id: 'tie-c', type: 'income', amountMinor: 50, accountId: asset.id,
        categoryId: incomeCategory.id, occurredAt: TEST_NOW, payee: '', note: '',
        deletedAt: null, version: 1, createdAt: TEST_NOW, updatedAt: TEST_NOW,
      },
    ]
    rows.forEach((row) => insertValidTransaction(fixture.repository, row))

    const detail = fixture.projections.getAccountTransactions(asset.id, query())
    expect(detail.transactionBalances).toEqual([
      { transactionId: 'tie-c', balanceMinor: 1_130 },
      { transactionId: 'tie-b', balanceMinor: 1_080 },
      { transactionId: 'tie-a', balanceMinor: 1_100 },
    ])
  })

  it('projects Ledger-local balance trend points and page running balances', () => {
    const now = Date.parse('2024-03-11T12:00:00.000Z')
    const fixture = freshFixture('America/Los_Angeles', now)
    const asset = account(fixture, 'trend-asset', {
      openingBalanceMinor: 1_000,
      openingDate: '2024-01-01',
    })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')
    const expense = transaction(fixture, 'trend-expense', {
      type: 'expense', amountMinor: 100, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2024-03-09T16:00:00.000Z'),
    })
    const income = transaction(fixture, 'trend-income', {
      type: 'income', amountMinor: 250, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2024-03-10T19:00:00.000Z'),
    })

    const detail = fixture.projections.getAccountTransactions(asset.id, query({ limit: '1' }))
    expect(detail.transactions.map((row) => row.id)).toEqual([income.id])
    expect(detail.transactionBalances).toEqual([{ transactionId: income.id, balanceMinor: 1_150 }])

    expect(fixture.projections.getAccountBalanceTrend(asset.id, 7)).toEqual({
      range: 7,
      points: [
        { date: '2024-03-05', timestamp: Date.parse('2024-03-06T08:00:00.000Z'), balanceMinor: 1_000 },
        { date: '2024-03-06', timestamp: Date.parse('2024-03-07T08:00:00.000Z'), balanceMinor: 1_000 },
        { date: '2024-03-07', timestamp: Date.parse('2024-03-08T08:00:00.000Z'), balanceMinor: 1_000 },
        { date: '2024-03-08', timestamp: Date.parse('2024-03-09T08:00:00.000Z'), balanceMinor: 1_000 },
        { date: '2024-03-09', timestamp: Date.parse('2024-03-10T08:00:00.000Z'), balanceMinor: 900 },
        { date: '2024-03-10', timestamp: Date.parse('2024-03-11T07:00:00.000Z'), balanceMinor: 1_150 },
        { date: '2024-03-11', timestamp: now, balanceMinor: 1_150 },
      ],
    })
  })

  it('uses Ledger-local day-end balances for historical trend points', () => {
    const now = Date.parse('2026-09-12T12:00:00.000Z')
    const fixture = freshFixture('Asia/Shanghai', now)
    const asset = account(fixture, 'day-end-asset', {
      openingBalanceMinor: 1_000,
      openingDate: '2026-01-01',
    })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')

    transaction(fixture, 'day-end-noon', {
      type: 'expense', amountMinor: 100, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2026-09-10T12:00:00.000+08:00'),
    })
    transaction(fixture, 'day-end-last-minute', {
      type: 'expense', amountMinor: 50, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2026-09-10T23:59:00.000+08:00'),
    })
    transaction(fixture, 'day-start-midnight', {
      type: 'income', amountMinor: 25, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2026-09-11T00:00:00.000+08:00'),
    })

    const trend = fixture.projections.getAccountBalanceTrend(asset.id, 7)
    const balances = new Map(trend.points.map((point) => [point.date, point]))
    expect(balances.get('2026-09-09')?.balanceMinor).toBe(1_000)
    expect(balances.get('2026-09-10')?.balanceMinor).toBe(850)
    expect(balances.get('2026-09-11')?.balanceMinor).toBe(875)
    expect(balances.get('2026-09-12')?.balanceMinor).toBe(875)
    expect(balances.get('2026-09-10')?.timestamp).toBe(
      Date.parse('2026-09-11T00:00:00.000+08:00'),
    )
    expect(balances.get('2026-09-11')?.timestamp).toBe(
      Date.parse('2026-09-12T00:00:00.000+08:00'),
    )
    const detail = fixture.projections.getAccountTransactions(asset.id, query({ limit: '5' }))
    expect(balances.get('2026-09-12')?.balanceMinor).toBe(detail.account.currentBalanceMinor)
  })

  it('keeps trend dates and day-end balances correct across Los Angeles DST', () => {
    const now = Date.parse('2026-03-10T18:00:00.000Z')
    const fixture = freshFixture('America/Los_Angeles', now)
    const asset = account(fixture, 'dst-trend-asset', {
      openingBalanceMinor: 1_000,
      openingDate: '2026-03-08',
    })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')

    transaction(fixture, 'dst-expense', {
      type: 'expense', amountMinor: 100, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2026-03-08T12:00:00.000-08:00'),
    })
    transaction(fixture, 'dst-income', {
      type: 'income', amountMinor: 50, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2026-03-09T12:00:00.000-07:00'),
    })

    const trend = fixture.projections.getAccountBalanceTrend(asset.id, 7)
    expect(trend.points.map((point) => point.date)).toEqual([
      '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07',
      '2026-03-08', '2026-03-09', '2026-03-10',
    ])
    const balances = new Map(trend.points.map((point) => [point.date, point]))
    expect(balances.get('2026-03-07')?.balanceMinor).toBeNull()
    expect(balances.get('2026-03-08')?.balanceMinor).toBe(900)
    expect(balances.get('2026-03-09')?.balanceMinor).toBe(950)
    expect(balances.get('2026-03-10')?.balanceMinor).toBe(950)
    expect(balances.get('2026-03-08')?.timestamp).toBe(
      Date.parse('2026-03-09T00:00:00.000-07:00'),
    )
  })

  it.each([7, 30, 90, 365] as const)('uses the represented local date at each %s-day sample', (range) => {
    const now = Date.parse('2024-03-01T00:30:00+08:00')
    const fixture = freshFixture('Asia/Shanghai', now)
    const openingDates = ['2023-01-01', '2024-02-24', '2024-02-27', '2024-02-29', '2024-03-01', '2024-03-02']
    for (const [index, openingDate] of openingDates.entries()) {
      const openingBalanceMinor = index === 2 ? -100 : index === 3 ? 0 : 100
      const target = account(fixture, `trend-boundary-${index}`, {
        name: `Trend account ${index}`, openingDate, openingBalanceMinor,
        ...(index === 2 ? { type: 'loan', nature: 'liability' } : {}),
      })
      const trend = fixture.projections.getAccountBalanceTrend(target.id, range)
      expect(trend.points).toHaveLength(range)
      expect(trend.points[0]?.date).toBe({ 7: '2024-02-24', 30: '2024-02-01', 90: '2023-12-03', 365: '2023-03-03' }[range])
      expect(trend.points.at(-1)).toMatchObject({ date: '2024-03-01', timestamp: now })
      for (const point of trend.points) {
        expect(point.balanceMinor, `opening ${openingDate}, sample ${point.date}`).toBe(
          point.date < openingDate ? null : openingBalanceMinor,
        )
      }
    }
  })

  it.each([90, 365] as const)('preserves short-lived liability balances in the %s-day trend', (range) => {
    const now = Date.parse('2026-12-30T09:00:00+08:00')
    const fixture = freshFixture('Asia/Shanghai', now)
    const liability = account(fixture, 'short-lived-liability', {
      name: 'Short-lived liability', type: 'other', nature: 'liability',
      openingDate: '2026-10-15', openingBalanceMinor: 0,
    })
    const asset = account(fixture, 'short-lived-payment-source', { openingBalanceMinor: 10_000 })
    const expenseCategory = firstCategory(fixture, 'expense')
    for (const [date, amountMinor] of [['2026-11-15', 2_500], ['2026-11-16', 3_500]] as const) {
      transaction(fixture, `short-lived-expense-${date}`, {
        type: 'expense', accountId: liability.id, categoryId: expenseCategory.id, amountMinor,
        occurredAt: Date.parse(`${date}T12:00:00+08:00`),
      })
    }
    transaction(fixture, 'short-lived-repayment', {
      type: 'transfer', transferKind: 'repayment', fromAccountId: asset.id, toAccountId: liability.id,
      amountMinor: 6_000, occurredAt: Date.parse('2026-11-17T12:00:00+08:00'),
    })
    const trend = fixture.projections.getAccountBalanceTrend(liability.id, range)
    expect(trend.points).toHaveLength(range)
    const balances = new Map(trend.points.map((point) => [point.date, point.balanceMinor]))
    expect(balances.get('2026-10-14')).toBeNull()
    expect(balances.get('2026-11-14')).toBe(0)
    expect(balances.get('2026-11-15')).toBe(2_500)
    expect(balances.get('2026-11-16')).toBe(6_000)
    expect(balances.get('2026-11-17')).toBe(0)
    expect(trend.points.at(-1)).toMatchObject({ timestamp: now, balanceMinor: 0 })
  })

  it('shows the opening-day balance, actual zero and archived history using the wealth cutoff semantics', () => {
    const now = Date.parse('2024-03-01T00:30:00+08:00')
    const fixture = freshFixture('Asia/Shanghai', now)
    const openingDate = '2024-02-28'
    const asset = account(fixture, 'trend-history', { openingDate, openingBalanceMinor: 200 })
    const categoryId = firstCategory(fixture, 'expense').id
    const debit = transaction(fixture, 'opening-day-debit', {
      type: 'expense', accountId: asset.id, categoryId, amountMinor: 50,
      occurredAt: Date.parse('2024-02-28T00:00:00+08:00'),
    })
    fixture.service.excludeTransactionFromStatistics(debit.id)
    const leapDay = transaction(fixture, 'leap-day-debit', {
      type: 'expense', accountId: asset.id, categoryId, amountMinor: 150,
      occurredAt: Date.parse('2024-02-29T23:59:59.999+08:00'),
    })
    const balances = () => fixture.projections.getAccountBalanceTrend(asset.id, 7)
      .points.slice(-4).map((point) => point.balanceMinor)
    expect(balances()).toEqual([null, 150, 0, 0])
    expect(fixture.projections.getWealthTrend(2).points.map((point) => point.netWorthMinor)).toEqual([0, 0])
    fixture.service.deleteTransaction(leapDay.id, { expectedVersion: leapDay.version })
    expect(balances()).toEqual([null, 150, 150, 150])
    const entry = fixture.service.listTransactionRecycleBin({ legacy: false, limit: 10, offset: 0 }).entries[0]!
    const restored = fixture.service.restoreDeletedTransaction(leapDay.id, {
      expectedVersion: entry.transaction.version, batchId: entry.batchId,
    })
    fixture.service.patchTransaction(leapDay.id, {
      expectedVersion: restored.version, occurredAt: Date.parse('2024-02-28T12:00:00+08:00'),
    })
    expect(balances()).toEqual([null, 0, 0, 0])
    // Create at a later instant, then move the read clock back to exercise today's cutoff.
    fixture.clock.value = now + 1
    const later = transaction(fixture, 'later-today', {
      type: 'expense', accountId: asset.id, categoryId, amountMinor: 10, occurredAt: now + 1,
    })
    fixture.clock.value = now
    expect(balances()).toEqual([null, 0, 0, 0])
    expect(fixture.service.getAccount(asset.id).currentBalanceMinor).toBe(-10)
    fixture.clock.value = now + 1
    expect(balances()).toEqual([null, 0, 0, -10])
    expect(fixture.projections.getWealthTrend(1).points[0]?.netWorthMinor).toBe(-10)
    fixture.service.deleteTransaction(later.id, { expectedVersion: later.version })
    fixture.service.archiveAccount(asset.id, { expectedVersion: asset.version })
    expect(balances()).toEqual([null, 0, 0, 0])
  })

  it('uses bounded account queries instead of replaying full account history', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'bounded-account')
    const fullHistorySpy = vi.spyOn(fixture.repository, 'listActiveTransactionsForAccount')
    const rangeSpy = vi.spyOn(fixture.repository, 'listActiveTransactionsForAccountInRange')
    const balanceBeforeSpy = vi.spyOn(fixture.repository, 'getAccountBalanceBefore')
    const balancesAtPositionsSpy = vi.spyOn(fixture.repository, 'getAccountBalancesAtPositions')
    const querySpy = vi.spyOn(fixture.repository, 'queryTransactions')
    const summarySpy = vi.spyOn(fixture.repository, 'summarizeTransactions')

    fixture.projections.getAccountTransactions(asset.id, query({ limit: '5' }))
    fixture.projections.getAccountBalanceTrend(asset.id, 30)

    expect(fullHistorySpy).not.toHaveBeenCalled()
    expect(summarySpy).not.toHaveBeenCalled()
    expect(querySpy).toHaveBeenCalledWith(expect.objectContaining({
      accountId: asset.id,
      limit: 5,
    }))
    expect(rangeSpy).toHaveBeenCalledTimes(2)
    expect(balanceBeforeSpy).toHaveBeenCalledTimes(2)
    expect(balancesAtPositionsSpy).toHaveBeenCalledTimes(1)
    expect(rangeSpy.mock.calls[1]?.[1]).toEqual(expect.objectContaining({
      from: expect.any(Number),
      to: expect.any(Number),
    }))
  })

  it('projects authoritative history even when all visible rows are soft-deleted', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'authoritative-history')
    const expenseCategory = firstCategory(fixture, 'expense')
    const deleted = transaction(fixture, 'authoritative-history-expense', {
      type: 'expense',
      amountMinor: 10,
      accountId: asset.id,
      categoryId: expenseCategory.id,
    })
    fixture.service.deleteTransaction(deleted.id, { expectedVersion: 1 })

    const detail = fixture.projections.getAccountTransactions(asset.id, query({ limit: '1' }))

    expect(detail.transactions).toEqual([])
    expect(detail.hasHistory).toBe(true)
  })

  it('positions a late fee or rebate with the original principal across equal-time pages', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'source')
    const loan = account(fixture, 'loan', { name: 'Loan', type: 'loan', nature: 'liability' })
    const parent = transaction(fixture, 'principal', {
      type: 'transfer', transferKind: 'repayment', fromAccountId: bank.id, toAccountId: loan.id, amountMinor: 10000,
    })
    fixture.clock.value += 1000
    const expense = transaction(fixture, 'next-expense', {
      type: 'expense', accountId: bank.id, amountMinor: 500, categoryId: firstCategory(fixture, 'expense').id,
    })
    let version = 1
    let revision = fixture.repository.transactionRevision()
    for (const feeMinor of [100, -50, 0]) {
      fixture.clock.value += 1000
      fixture.service.patchTransaction(parent.id, { expectedVersion: version++, feeMinor })
      const first = fixture.projections.getAccountTransactions(bank.id, query({ limit: '1' }))
      const second = fixture.projections.getAccountTransactions(bank.id, query({ cursor: first.page.nextCursor }))
      expect(first.page.revision).toBeGreaterThan(revision)
      revision = first.page.revision!
      expect(second.page.revision).toBe(revision)
      expect(first.transactionBalances).toEqual([{ transactionId: expense.id, balanceMinor: -10500 - feeMinor }])
      expect(second.transactionBalances).toEqual([{ transactionId: parent.id, balanceMinor: -10000 - feeMinor }])
      expect(fixture.projections.getAccountTransactions(loan.id, query()).transactionBalances)
        .toEqual([{ transactionId: parent.id, balanceMinor: -10000 }])
      if (feeMinor) {
        const atomic = fixture.projections.getAccountTransactions(bank.id, query({ includeDeleted: 'true' }))
        expect(atomic.transactionBalances.map(entry => entry.balanceMinor)).toEqual([-10500 - feeMinor, -10500, -10000])
      }
    }
  })

  it('pins overview, page summary and account balances across independent WAL commits', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'source')
    const other = account(fixture, 'other', { name: 'Other' })
    const connection = fixture.database.openConnection()
    const writer = createLedgerService(connection, createLedgerRepository(connection), { now: () => TEST_NOW })
    const transfer = parseTransactionCreateRequest({
      type: 'transfer', transferKind: 'general', fromAccountId: bank.id, toAccountId: other.id,
      amountMinor: 2000, occurredAt: TEST_NOW,
    })
    const repo = fixture.repository
    const read = repo.listActiveTransactionsForAccount.bind(repo)
    vi.spyOn(repo, 'listActiveTransactionsForAccount').mockImplementationOnce(id => {
      const rows = read(id)
      writer.createTransaction(transfer, 'concurrent-overview')
      return rows
    })
    expect(fixture.projections.getOverview({ scope: 'all' }).netWorthMinor).toBe(0)
    const select = repo.queryTransactions.bind(repo)
    const spy = vi.spyOn(repo, 'queryTransactions')
    for (const key of ['page', 'account']) {
      spy.mockImplementationOnce(options => {
        const rows = select(options)
        writer.createTransaction(transfer, 'concurrent-' + key)
        return rows
      })
      if (key === 'page') {
        const page = fixture.projections.listTransactions(query({ limit: '1' }))
        expect(page.transactions).toHaveLength(1)
        expect(page.page.total).toBe(1)
        expect(page.page.nextCursor).toBeNull()
      } else {
        const page = fixture.projections.getAccountTransactions(bank.id, query({ limit: '1' }))
        expect(page.account.currentBalanceMinor).toBe(-4000)
        expect(page.transactionBalances[0]!.balanceMinor).toBe(-4000)
        expect(page.movement.balanceDecreaseMinor).toBe(4000)
        expect(page.page.revision).toBeLessThan(repo.transactionRevision())
      }
    }
    expect(fixture.projections.getAccountTransactions(bank.id, query()).account.currentBalanceMinor).toBe(-6000)
  })

  it('uses grouped balances for logical account rows and individual balances for atomic queries', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'grouped-source', { openingBalanceMinor: 200_000 })
    const liability = account(fixture, 'grouped-destination', {
      name: 'Loan', type: 'loan', nature: 'liability', openingBalanceMinor: 150_000,
    })
    const parent = transaction(fixture, 'grouped-transaction', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 150_000, feeMinor: 30_000,
      fromAccountId: asset.id, toAccountId: liability.id,
    })
    for (const { id, balanceMinor } of [{ id: asset.id, balanceMinor: 20_000 }, { id: liability.id, balanceMinor: 0 }]) {
      const logical = fixture.projections.getAccountTransactions(id, query())
      expect(logical.transactions).toEqual([expect.objectContaining({
        id: parent.id, amountMinor: 150_000, bundle: { chargeMinor: 30_000, totalMinor: 180_000 },
      })])
      expect(logical.transactionBalances).toEqual([{ transactionId: parent.id, balanceMinor }])
    }
    for (const options of [{ groupId: parent.groupId! }, { includeDeleted: 'true' }]) {
      const atomic = fixture.projections.getAccountTransactions(asset.id, query(options))
      const [companion, transfer] = atomic.transactions
      expect(atomic.transactions).toHaveLength(2)
      expect(companion).toMatchObject({ type: 'expense', amountMinor: 30_000 })
      expect(transfer).toMatchObject({ id: parent.id, amountMinor: 150_000 })
      expect(transfer).not.toHaveProperty('bundle')
      expect(atomic.transactionBalances).toEqual([
        { transactionId: companion!.id, balanceMinor: 20_000 },
        { transactionId: parent.id, balanceMinor: 50_000 },
      ])
    }
  })

  it('reverse-projects recent balances for asset and liability accounts', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'recent-balance-asset', { openingBalanceMinor: 1_000 })
    const card = account(fixture, 'recent-balance-card', {
      name: 'Recent balance card', type: 'credit_card', nature: 'liability', openingBalanceMinor: 200,
    })
    const destination = account(fixture, 'recent-balance-destination', { name: 'Recent balance destination' })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')

    const assetIncome = transaction(fixture, 'recent-balance-asset-income', {
      type: 'income', amountMinor: 100, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 5_000,
    })
    const assetExpense = transaction(fixture, 'recent-balance-asset-expense', {
      type: 'expense', amountMinor: 40, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 4_000,
    })
    const assetTransfer = transaction(fixture, 'recent-balance-asset-transfer', {
      type: 'transfer', amountMinor: 30, fromAccountId: asset.id, toAccountId: destination.id,
      occurredAt: TEST_NOW - 3_000,
    })
    const assetAdjustment = adjustment(fixture, 'recent-balance-asset-adjustment', asset.id, 1_050, 1_030)
    expect(assetAdjustment).not.toBeNull()

    const cardExpense = transaction(fixture, 'recent-balance-card-expense', {
      type: 'expense', amountMinor: 50, accountId: card.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 5_000,
    })
    const cardIncome = transaction(fixture, 'recent-balance-card-income', {
      type: 'income', amountMinor: 20, accountId: card.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 4_000,
    })
    const cardTransfer = transaction(fixture, 'recent-balance-card-transfer', {
      type: 'transfer', amountMinor: 30, fromAccountId: card.id, toAccountId: destination.id,
      occurredAt: TEST_NOW - 3_000,
    })

    const assetDetail = fixture.projections.getAccountTransactions(asset.id, query({ limit: '5' }))
    expect(assetDetail.account.currentBalanceMinor).toBe(1_050)
    expect(new Map(assetDetail.transactionBalances.map((entry) => [entry.transactionId, entry.balanceMinor]))).toEqual(new Map([
      [assetAdjustment!.id, 1_050],
      [assetTransfer.id, 1_030],
      [assetExpense.id, 1_060],
      [assetIncome.id, 1_100],
    ]))

    const cardDetail = fixture.projections.getAccountTransactions(card.id, query({ limit: '5' }))
    expect(cardDetail.account.currentBalanceMinor).toBe(260)
    expect(new Map(cardDetail.transactionBalances.map((entry) => [entry.transactionId, entry.balanceMinor]))).toEqual(new Map([
      [cardTransfer.id, 260],
      [cardIncome.id, 230],
      [cardExpense.id, 250],
    ]))
  })

  it('computes complete current-month movement independently of page limit', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'movement-asset')
    const other = account(fixture, 'movement-other', { name: 'Movement other' })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')

    transaction(fixture, 'movement-income', {
      type: 'income', amountMinor: 100, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 5_000,
    })
    transaction(fixture, 'movement-expense', {
      type: 'expense', amountMinor: 20, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 4_000,
    })
    transaction(fixture, 'movement-transfer', {
      type: 'transfer', amountMinor: 30, fromAccountId: asset.id, toAccountId: other.id,
      occurredAt: TEST_NOW - 3_000,
    })
    transaction(fixture, 'outside-month', {
      type: 'expense', amountMinor: 999, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2026-08-31T15:59:59.999Z'),
    })
    const deleted = transaction(fixture, 'movement-deleted', {
      type: 'expense', amountMinor: 500, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 1_000,
    })
    fixture.service.deleteTransaction(deleted.id, { expectedVersion: 1 })
    adjustment(fixture, 'movement-adjustment', asset.id, -929, -949)

    const detail = fixture.projections.getAccountTransactions(asset.id, query({ limit: '1' }))
    expect(detail.transactions).toHaveLength(1)
    expect(detail.transactions[0]?.type).toBe('adjustment')
    expect(detail.account.currentBalanceMinor).toBe(-929)
    expect(detail.movement).toEqual({ balanceIncreaseMinor: 100, balanceDecreaseMinor: 50 })
  })

  it('uses natural-balance wording-neutral movement fields for liabilities', () => {
    const fixture = freshFixture()
    const card = account(fixture, 'movement-card', {
      name: 'Card', type: 'credit_card', nature: 'liability',
    })
    const otherCard = account(fixture, 'movement-card-other', {
      name: 'Other card', type: 'credit_card', nature: 'liability',
    })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')

    transaction(fixture, 'liability-expense', {
      type: 'expense', amountMinor: 20, accountId: card.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 4_000,
    })
    transaction(fixture, 'liability-income', {
      type: 'income', amountMinor: 10, accountId: card.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 3_000,
    })
    transaction(fixture, 'liability-outgoing', {
      type: 'transfer', amountMinor: 30, fromAccountId: card.id, toAccountId: otherCard.id,
      occurredAt: TEST_NOW - 2_000,
    })
    transaction(fixture, 'liability-incoming', {
      type: 'transfer', amountMinor: 5, fromAccountId: otherCard.id, toAccountId: card.id,
      occurredAt: TEST_NOW - 1_000,
    })

    expect(fixture.projections.getAccountTransactions(card.id, query()).movement).toEqual({
      balanceIncreaseMinor: 50,
      balanceDecreaseMinor: 15,
    })
  })
})

describe('Ledger Overview and trend projections', () => {
  it('derives current balances, checked totals, net worth, and excludes Transfer from cashflow', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'overview-bank', { openingBalanceMinor: 1_000 })
    const card = account(fixture, 'overview-card', {
      name: 'Credit card', type: 'credit_card', nature: 'liability', openingBalanceMinor: 200,
    })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')
    transaction(fixture, 'overview-income', {
      type: 'income', amountMinor: 100, accountId: bank.id, categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 5_000,
    })
    transaction(fixture, 'overview-bank-expense', {
      type: 'expense', amountMinor: 40, accountId: bank.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 4_000,
    })
    transaction(fixture, 'overview-card-expense', {
      type: 'expense', amountMinor: 50, accountId: card.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 3_000,
    })
    transaction(fixture, 'overview-repayment', {
      type: 'transfer', amountMinor: 30, fromAccountId: bank.id, toAccountId: card.id,
      occurredAt: TEST_NOW - 2_000,
    })

    const overview = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(overview.currency).toBe('CNY')
    expect(overview.currencyExponent).toBe(2)
    expect(overview.assetTotalMinor).toBe(1_030)
    expect(overview.liabilityTotalMinor).toBe(220)
    expect(overview.netWorthMinor).toBe(810)
    expect(overview.cashflow).toEqual({ incomeMinor: 100, expenseMinor: 90, repaymentMinor: 0, balanceMinor: 10 })
    expect(overview.categoryBreakdown.expense).toEqual(expect.arrayContaining([
      expect.objectContaining({ categoryId: expenseCategory.id, amountMinor: 90 }),
    ]))
    expect(overview.periods.map((period) => period.period)).toEqual(['today', 'week', 'month', 'year'])
    expect(overview.recentTransactions).toHaveLength(4)
  })

  it('keeps scope-independent fields fixed while periodizing only cashflow and categories', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'scope-account')
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')
    transaction(fixture, 'scope-current-expense', {
      type: 'expense', amountMinor: 10, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 1_000,
    })
    transaction(fixture, 'scope-old-income', {
      type: 'income', amountMinor: 100, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2026-01-15T00:00:00.000Z'),
    })

    const today = fixture.projections.getOverview({ scope: 'today', anchorDate: undefined })
    const month = fixture.projections.getOverview({ scope: 'month', anchorDate: undefined })
    const all = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    for (const candidate of [today, month]) {
      expect(candidate.assetTotalMinor).toBe(all.assetTotalMinor)
      expect(candidate.liabilityTotalMinor).toBe(all.liabilityTotalMinor)
      expect(candidate.netWorthMinor).toBe(all.netWorthMinor)
      expect(candidate.accounts).toEqual(all.accounts)
      expect(candidate.periods).toEqual(all.periods)
      expect(candidate.trend).toEqual(all.trend)
      expect(candidate.recentTransactions).toEqual(all.recentTransactions)
    }
    expect(today.cashflow).toEqual({ incomeMinor: 0, expenseMinor: 10, repaymentMinor: 0, balanceMinor: -10 })
    expect(month.cashflow).toEqual(today.cashflow)
    expect(all.cashflow).toEqual({ incomeMinor: 100, expenseMinor: 10, repaymentMinor: 0, balanceMinor: 90 })
  })

  it('anchors complete natural periods while keeping the Current Snapshot on NOW semantics', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'anchored-account', { openingBalanceMinor: 1_000 })
    const expenseCategory = firstCategory(fixture, 'expense')
    const incomeCategory = firstCategory(fixture, 'income')
    const atShanghaiNoon = (date: string): number => Date.parse(`${date}T12:00:00+08:00`)

    transaction(fixture, 'anchored-aug-start', {
      type: 'expense', amountMinor: 10, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: atShanghaiNoon('2026-08-01'),
    })
    transaction(fixture, 'anchored-aug-anchor', {
      type: 'expense', amountMinor: 5, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: atShanghaiNoon('2026-08-20'),
    })
    transaction(fixture, 'anchored-aug-after-anchor', {
      type: 'expense', amountMinor: 40, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: atShanghaiNoon('2026-08-25'),
    })
    transaction(fixture, 'anchored-september', {
      type: 'expense', amountMinor: 50, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: atShanghaiNoon('2026-09-01'),
    })
    transaction(fixture, 'anchored-income', {
      type: 'income', amountMinor: 100, accountId: asset.id, categoryId: incomeCategory.id,
      occurredAt: atShanghaiNoon('2026-08-21'),
    })

    const overview = fixture.projections.getOverview({
      scope: 'month',
      anchorDate: '2026-08-20',
    })
    expect(overview.context).toEqual({
      anchorDate: '2026-08-20',
      todayDate: '2026-09-02',
      isToday: false,
      scope: 'month',
    })
    expect(overview.cashflow).toEqual({ incomeMinor: 100, expenseMinor: 55, repaymentMinor: 0, balanceMinor: 45 })
    expect(overview.categoryBreakdown.expense).toEqual(expect.arrayContaining([
      expect.objectContaining({ categoryId: expenseCategory.id, amountMinor: 55 }),
    ]))
    expect(overview.periods.find((period) => period.period === 'today')).toMatchObject({
      incomeMinor: 0, expenseMinor: 5, balanceMinor: -5,
    })
    expect(overview.periods.find((period) => period.period === 'week')).toMatchObject({
      incomeMinor: 100, expenseMinor: 5, balanceMinor: 95,
    })
    expect(overview.periods.find((period) => period.period === 'month')).toMatchObject({
      incomeMinor: 100, expenseMinor: 55, balanceMinor: 45,
    })
    expect(overview.periods.find((period) => period.period === 'year')).toMatchObject({
      incomeMinor: 100, expenseMinor: 105, balanceMinor: -5,
    })
    expect(overview.trend.at(-1)).toMatchObject({ month: '2026-08', incomeMinor: 100, expenseMinor: 55 })

    // The September transaction remains part of the current balance even
    // though it is outside the historical August period analysis.
    expect(overview.assetTotalMinor).toBe(995)
    expect(overview.accounts[0]?.currentBalanceMinor).toBe(995)
    expect(overview.recentTransactions.every((row) => row.occurredAt < atShanghaiNoon('2026-08-21'))).toBe(true)

    const all = fixture.projections.getOverview({
      scope: 'all',
      anchorDate: '2026-08-20',
    })
    expect(all.cashflow).toEqual({ incomeMinor: 0, expenseMinor: 15, repaymentMinor: 0, balanceMinor: -15 })
    expect(all.context.scope).toBe('all')
  })

  it('returns an independent five-row Recent Transactions cutoff with canonical ordering', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'anchored-recent-account')
    const expenseCategory = firstCategory(fixture, 'expense')
    const atShanghaiNoon = (date: string): number => Date.parse(`${date}T12:00:00+08:00`)

    const ids: string[] = []
    for (let index = 0; index < 6; index += 1) {
      const row = transaction(fixture, `anchored-recent-${index}`, {
        type: 'expense', amountMinor: index + 1, accountId: asset.id, categoryId: expenseCategory.id,
        occurredAt: atShanghaiNoon(`2026-08-${String(14 + index).padStart(2, '0')}`),
      })
      ids.push(row.id)
    }
    const afterAnchor = transaction(fixture, 'anchored-recent-after', {
      type: 'expense', amountMinor: 99, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: atShanghaiNoon('2026-08-21'),
    })
    const deleted = fixture.repository.getTransaction(ids[0]!)!
    fixture.service.deleteTransaction(deleted.id, { expectedVersion: deleted.version })

    const overview = fixture.projections.getOverview({
      scope: 'today',
      anchorDate: '2026-08-20',
    })
    expect(overview.recentTransactions).toHaveLength(5)
    expect(overview.recentTransactions.map((row) => row.id)).toEqual(ids.slice(1).reverse())
    expect(overview.recentTransactions.map((row) => row.id)).not.toContain(afterAnchor.id)
    expect(overview.recentTransactions.every((row) => row.deletedAt === null)).toBe(true)
  })

  it('keeps archived Category identity and current name in historical breakdowns', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'archived-category-account')
    const archivedCategory = category(fixture, 'archived-category')
    transaction(fixture, 'archived-category-expense', {
      type: 'expense', amountMinor: 12, accountId: asset.id, categoryId: archivedCategory.id,
      occurredAt: TEST_NOW - 1_000,
    })
    // Simulate a legacy archived row so projections continue to cover
    // historical data even though the service now rejects archiving a used
    // category.
    fixture.database.db.prepare(`
      UPDATE ledger_categories
      SET archived_at = ?, version = 2, updated_at = ?
      WHERE id = ?
    `).run(TEST_NOW, TEST_NOW, archivedCategory.id)

    const overview = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(overview.categoryBreakdown.expense).toEqual(expect.arrayContaining([
      expect.objectContaining({
        categoryId: archivedCategory.id,
        name: archivedCategory.name,
        amountMinor: 12,
      }),
    ]))
  })

  it('updates live projections after Adjustment and soft delete without adding cashflow', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'live-account')
    const expenseCategory = firstCategory(fixture, 'expense')
    const expense = transaction(fixture, 'live-expense', {
      type: 'expense', amountMinor: 25, accountId: asset.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 1_000,
    })
    const before = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    const adjustmentRow = adjustment(fixture, 'live-adjustment', asset.id, 10, -25)
    expect(adjustmentRow).not.toBeNull()
    const adjusted = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(adjusted.accounts[0].currentBalanceMinor).toBe(10)
    expect(adjusted.cashflow).toEqual(before.cashflow)
    expect(adjusted.categoryBreakdown).toEqual(before.categoryBreakdown)
    expect(adjusted.trend).toEqual(before.trend)

    fixture.service.deleteTransaction(expense.id, { expectedVersion: 1 })
    const deleted = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(deleted.accounts[0].currentBalanceMinor).toBe(35)
    expect(deleted.cashflow).toEqual({ incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0, balanceMinor: 0 })
    expect(deleted.recentTransactions.map((row) => row.id)).toEqual([adjustmentRow!.id])
  })

  it('preserves Transfer net worth and separates credit-card repayment from expense', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'net-worth-bank', { openingBalanceMinor: 100 })
    const card = account(fixture, 'net-worth-card', {
      name: 'Net worth card', type: 'credit_card', nature: 'liability', openingBalanceMinor: 100,
    })
    const expenseCategory = firstCategory(fixture, 'expense')
    const before = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    transaction(fixture, 'card-expense', {
      type: 'expense', amountMinor: 20, accountId: card.id, categoryId: expenseCategory.id,
      occurredAt: TEST_NOW - 2_000,
    })
    const afterExpense = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(afterExpense.netWorthMinor).toBe(before.netWorthMinor - 20)
    const beforeTransfer = afterExpense.netWorthMinor
    transaction(fixture, 'card-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 30, fromAccountId: bank.id, toAccountId: card.id,
      occurredAt: TEST_NOW - 1_000,
    })
    const afterTransfer = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(afterTransfer.netWorthMinor).toBe(beforeTransfer)
    expect(afterTransfer.cashflow).toEqual({ incomeMinor: 0, expenseMinor: 20, repaymentMinor: 30, balanceMinor: -20 })
  })

  it('projects a grouped transfer as one row while retaining the charge in expense totals', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'grouped-bank', { openingBalanceMinor: 10_000 })
    const loan = account(fixture, 'grouped-loan', {
      type: 'loan',
      nature: 'liability',
    })
    const feeCategory = fixture.service.listCategories('expense', false).find((item) => item.systemKey === 'interest')!
    const repayment = transaction(fixture, 'grouped-repayment', {
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 5_000,
      feeMinor: 300,
      fromAccountId: bank.id,
      toAccountId: loan.id,
    })
    const legacyRepaymentFee = fixture.repository.listTransactionsByGroupId(repayment.groupId!).find((item) => item.type === 'expense')!
    expect(legacyRepaymentFee.payee).toBe(`${loan.name}还款利息`)

    const overview = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(overview.cashflow).toEqual({ incomeMinor: 0, expenseMinor: 300, repaymentMinor: 5_000, balanceMinor: -300 })
    expect(overview.trend.at(-1)).toMatchObject({
      month: '2026-09',
      incomeMinor: 0,
      expenseMinor: 300,
      repaymentMinor: 5_000,
      balanceMinor: -300,
    })

    const page = fixture.projections.listTransactions(query())
    expect(page.transactions).toHaveLength(1)
    expect(page.transactions.find((row) => row.id === repayment.id)).toMatchObject({
      id: repayment.id,
      type: 'transfer',
      amountMinor: 5_000,
      groupId: repayment.groupId,
      bundle: { chargeMinor: 300, totalMinor: 5_300 },
    })
    expect(page.page).toMatchObject({ total: 1, incomeMinor: 0, expenseMinor: 300, repaymentMinor: 5_000 })

    const grouped = fixture.projections.listTransactions(query({ groupId: repayment.groupId }))
    expect(grouped.transactions.map((row) => row.type).sort()).toEqual(['expense', 'transfer'])
    expect(grouped.page.total).toBe(2)

    const feeRows = fixture.projections.listTransactions(query({ categoryId: feeCategory.id }))
    expect(feeRows.transactions).toHaveLength(1)
    expect(feeRows.transactions[0]).toMatchObject({
      type: 'transfer',
      amountMinor: 5_000,
      groupId: repayment.groupId,
      bundle: { chargeMinor: 300, totalMinor: 5_300 },
    })
    expect(feeRows.page.total).toBe(1)

    const expenseRows = fixture.projections.listTransactions(query({ type: 'expense' }))
    expect(expenseRows.transactions).toHaveLength(1)
    expect(expenseRows.transactions[0]).toMatchObject({
      type: 'transfer',
      amountMinor: 5_000,
      groupId: repayment.groupId,
      bundle: { chargeMinor: 300, totalMinor: 5_300 },
    })
    expect(expenseRows.page.total).toBe(1)
    expect(expenseRows.page).toMatchObject({ expenseMinor: 300, repaymentMinor: 5_000 })

    const accountRows = fixture.projections.listTransactions(query({ accountId: bank.id }))
    expect(accountRows.transactions.map((row) => row.id)).toEqual(expect.arrayContaining([repayment.id]))
    expect(accountRows.transactions).toHaveLength(1)
    expect(accountRows.page.total).toBe(1)

    const bankDetail = fixture.projections.getAccountTransactions(bank.id, query({ limit: '5' }))
    expect(bankDetail.account.currentBalanceMinor).toBe(4_700)
    const bankDetailBalances = new Map(
      bankDetail.transactionBalances.map((entry) => [entry.transactionId, entry.balanceMinor]),
    )
    expect(bankDetail.transactions.map((row) => row.id)).toEqual([repayment.id])
    expect(bankDetailBalances.get(repayment.id)).toBe(4_700)

    const withdrawalDestination = account(fixture, 'grouped-wallet', { type: 'wallet' })
    const withdrawal = transaction(fixture, 'grouped-withdrawal', {
      // Keep the withdrawal on the same fixture while giving it a valid asset destination.
      // The grouped query must still expose both accounting rows.
      type: 'transfer',
      transferKind: 'withdrawal',
      amountMinor: 2_000,
      feeMinor: 50,
      fromAccountId: bank.id,
      toAccountId: withdrawalDestination.id,
    })
    const legacyWithdrawalFee = fixture.repository.listTransactionsByGroupId(withdrawal.groupId!).find((item) => item.type === 'expense')!
    expect(legacyWithdrawalFee.payee).toBe(`${bank.name}提现手续费`)
    const withdrawalGroup = fixture.projections.listTransactions(query({ groupId: withdrawal.groupId }))
    expect(withdrawalGroup.transactions.map((row) => row.type).sort()).toEqual(['expense', 'transfer'])
    expect(withdrawalGroup.page.total).toBe(2)
    const withdrawalFeeCategory = fixture.service.listCategories('expense', false).find((item) => item.systemKey === 'fee')!
    const withdrawalFeeRows = fixture.projections.listTransactions(query({ categoryId: withdrawalFeeCategory.id }))
    expect(withdrawalFeeRows.transactions).toHaveLength(1)
    expect(withdrawalFeeRows.transactions[0]).toMatchObject({
      type: 'transfer',
      amountMinor: 2_000,
      groupId: withdrawal.groupId,
      bundle: { chargeMinor: 50, totalMinor: 2_050 },
    })
    expect(withdrawalFeeRows.page.total).toBe(1)
    expect(fixture.projections.listTransactions(query({ search: '提现手续费' })).transactions.map((row) => row.id))
      .toEqual([withdrawal.id])
  })

  it('projects repayment rebates as negative expense while keeping income filters clean', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'rebate-projection-bank', { openingBalanceMinor: 500_000 })
    const loan = account(fixture, 'rebate-projection-loan', { type: 'loan', nature: 'liability' })
    const repayment = transaction(fixture, 'rebate-projection-transfer', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 180_000, feeMinor: -1,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const companion = fixture.repository.listTransactionsByGroupId(repayment.groupId!)
      .find((row) => row.type === 'income')!

    expect(fixture.service.getAccount(bank.id).currentBalanceMinor).toBe(320_001)
    expect(fixture.service.getAccount(loan.id).currentBalanceMinor).toBe(-180_000)
    expect(fixture.projections.listTransactions(query()).transactions).toEqual([
      expect.objectContaining({
        id: repayment.id,
        bundle: { chargeMinor: -1, totalMinor: 179_999 },
      }),
    ])
    expect(fixture.projections.listTransactions(query({ type: 'income' })).transactions).toEqual([])
    expect(fixture.projections.listTransactions(query({ groupId: repayment.groupId })).transactions)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ id: repayment.id, type: 'transfer', amountMinor: 180_000 }),
        expect.objectContaining({ id: companion.id, type: 'income', amountMinor: 1 }),
      ]))
    expect(fixture.projections.getOverview({ scope: 'all', anchorDate: undefined }).cashflow)
      .toEqual({ incomeMinor: 0, expenseMinor: -1, repaymentMinor: 180_000, balanceMinor: 1 })
  })

  it('returns fixed recent five active records and calendar-month trend points', () => {
    const fixture = freshFixture()
    const asset = account(fixture, 'recent-account')
    const expenseCategory = firstCategory(fixture, 'expense')
    for (let index = 0; index < 6; index += 1) {
      transaction(fixture, `recent-${index}`, {
        type: 'expense', amountMinor: index + 1, accountId: asset.id, categoryId: expenseCategory.id,
        occurredAt: TEST_NOW - (index + 1) * 1_000,
      })
      fixture.clock.value += 1
    }
    const newest = fixture.repository.listActiveTransactions()[0]
    fixture.service.deleteTransaction(newest.id, { expectedVersion: 1 })
    adjustment(fixture, 'recent-adjustment', asset.id, -22, -20)

    const overview = fixture.projections.getOverview({ scope: 'all', anchorDate: undefined })
    expect(overview.recentTransactions).toHaveLength(5)
    expect(overview.recentTransactions.every((row) => row.deletedAt === null)).toBe(true)
    expect(overview.recentTransactions.some((row) => row.type === 'adjustment')).toBe(true)
    expect(overview.trend.map((point) => point.month)).toEqual([
      '2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03',
      '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09',
    ])
    expect(fixture.projections.getTrend(3).map((point) => point.month)).toEqual([
      '2026-07', '2026-08', '2026-09',
    ])
  })

  it('rejects an unsafe aggregate even when every persisted amount is safe', () => {
    const fixture = freshFixture()
    const first = account(fixture, 'overflow-first')
    const second = account(fixture, 'overflow-second', { name: 'Overflow second' })
    const incomeCategory = firstCategory(fixture, 'income')
    const amountMinor = 5_000_000_000_000_000
    const base = {
      type: 'income' as const,
      categoryId: incomeCategory.id,
      occurredAt: TEST_NOW - 1_000,
      payee: '',
      note: '',
      deletedAt: null,
      version: 1,
      createdAt: TEST_NOW,
      updatedAt: TEST_NOW,
    }
    insertValidTransaction(fixture.repository, {
      ...base,
      id: 'overflow-first-transaction',
      amountMinor,
      accountId: first.id,
    })
    insertValidTransaction(fixture.repository, {
      ...base,
      id: 'overflow-second-transaction',
      amountMinor,
      accountId: second.id,
    })

    expectLedgerCode(
      () => fixture.projections.getOverview({ scope: 'all', anchorDate: undefined }),
      'ledger-money-overflow',
    )
  })

  it('rejects uninitialized reads and malformed trend counts', () => {
    const database = createLedgerTestDatabase()
    databases.push(database)
    const repository = createLedgerRepository(database.db)
    const projections = createLedgerProjections(repository, { now: () => TEST_NOW })
    expectLedgerCode(() => projections.getOverview({ scope: 'all', anchorDate: undefined }), 'ledger-not-found')
    expectLedgerCode(() => projections.getTrend(0), 'ledger-not-found')

    const fixture = freshFixture()
    expectLedgerCode(() => parseTransactionQuery({ from: String(TEST_NOW), to: String(TEST_NOW) }), 'ledger-validation-failed')
    expectLedgerCode(() => fixture.projections.getTrend(0), 'ledger-validation-failed')
  })
})

describe('Ledger AI analysis snapshot', () => {
  it('matches the authoritative month projection and minimizes expense detail', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'ai-bank', { openingBalanceMinor: 1_000_000 })
    const wallet = account(fixture, 'ai-wallet', { name: 'Wallet' })
    const loan = account(fixture, 'ai-loan', { name: 'Loan', type: 'loan', nature: 'liability' })
    const income = firstCategory(fixture, 'income')
    const food = category(fixture, 'ai-food')
    const spend = (key: string, amountMinor: number) => transaction(fixture, key, {
      type: 'expense', accountId: bank.id, categoryId: food.id, amountMinor, payee: 'Coffee',
      note: 'PRIVATE_TRANSACTION_NOTE',
    })
    transaction(fixture, 'ai-income', {
      type: 'income', accountId: bank.id, categoryId: income.id, amountMinor: 900_000_000_001,
    })
    spend('ai-food-1', 10_000)
    spend('ai-food-2', 250)
    const excluded = spend('ai-excluded', 200_000)
    fixture.service.excludeTransactionFromStatistics(excluded.id)
    const removed = spend('ai-removed', 90_000)
    fixture.service.deleteTransaction(removed.id, { expectedVersion: removed.version })
    transaction(fixture, 'ai-transfer', {
      type: 'transfer', transferKind: 'general', fromAccountId: bank.id, toAccountId: wallet.id, amountMinor: 500,
    })
    for (const [key, amountMinor, feeMinor] of [['interest', 180_000, 20], ['rebate', 1000, -1]] as const) {
      transaction(fixture, 'ai-' + key, {
        type: 'transfer', transferKind: 'repayment', fromAccountId: bank.id, toAccountId: loan.id,
        amountMinor, feeMinor,
      })
    }
    for (const feeMode of ['extra', 'deducted'] as const) {
      transaction(fixture, 'ai-' + feeMode, {
        type: 'transfer', transferKind: 'withdrawal', fromAccountId: bank.id, toAccountId: wallet.id,
        amountMinor: 300, feeMinor: 3, feeMode,
      })
    }
    fixture.database.db.prepare('UPDATE ledger_accounts SET archived_at = ? WHERE id = ?').run(TEST_NOW, bank.id)
    fixture.database.db.prepare('UPDATE ledger_categories SET archived_at = ? WHERE id = ?').run(TEST_NOW, food.id)
    const period = { from: '2026-09-01', to: '2026-09-30' }
    const snapshot = fixture.projections.getAnalysisSnapshot({ kind: 'spending', ...period })
    expect(snapshot.summary).toMatchObject(fixture.projections.getOverview({ scope: 'month' }).cashflow)
    expect(snapshot.summary).toEqual({
      incomeMinor: 900_000_000_001, expenseMinor: 10_275, repaymentMinor: 181_000,
      balanceMinor: 899_999_989_726, balanceAfterRepaymentMinor: 899_999_808_726,
      repaymentInterestNetMinor: 19, repaymentOutflowMinor: 181_019, withdrawalFeeMinor: 6,
    })
    expect(snapshot.excludedFromStatisticsCount).toBe(1)
    expect(snapshot.largestExpenses?.map(({ amountMinor }) => amountMinor)).toEqual([10_000, 250])
    expect(snapshot.recurringExpenseExamples).toEqual([
      { payee: 'Coffee', category: food.name, totalMinor: 10_250, count: 2 },
    ])
    expect(snapshot.expenseCategories?.[0]).toEqual({ name: food.name, amountMinor: 10_250, shareBasisPoints: 9975 })
    expect(JSON.stringify(snapshot)).not.toMatch(/PRIVATE_TRANSACTION_NOTE|Projection account|projection-test-/)
    expect(snapshot).not.toHaveProperty('accounts')

    const repayment = fixture.projections.getAnalysisSnapshot({ kind: 'repayment', ...period })
    expect(repayment.summary.actualRepaymentOutflowMinor).toBe(181_019)
    expect(repayment).not.toHaveProperty('largestExpenses')
  })

  it('shares AI expense categories across positive net classes only', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'ai-category-share-bank')
    const loan = account(fixture, 'ai-category-share-loan', {
      name: 'AI category share loan', type: 'loan', nature: 'liability',
    })
    const food = category(fixture, 'ai-category-share-food')
    const transport = category(fixture, 'ai-category-share-transport')
    const interest = fixture.repository.listCategories({ includeArchived: true }).find(({ systemKey }) => systemKey === 'interest')!

    transaction(fixture, 'ai-category-share-food', {
      type: 'expense', amountMinor: 10_000, accountId: bank.id, categoryId: food.id,
    })
    transaction(fixture, 'ai-category-share-transport', {
      type: 'expense', amountMinor: 10_000, accountId: bank.id, categoryId: transport.id,
    })
    transaction(fixture, 'ai-category-share-rebate', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 10_000, feeMinor: -5_000,
      fromAccountId: bank.id, toAccountId: loan.id,
    })

    const snapshot = fixture.projections.getAnalysisSnapshot({
      kind: 'spending', from: '2026-09-01', to: '2026-09-30',
    })
    const categories = new Map(snapshot.expenseCategories?.map((item) => [item.name, item]))

    expect(snapshot.summary.expenseMinor).toBe(15_000)
    expect(categories.get(food.name)).toMatchObject({ amountMinor: 10_000, shareBasisPoints: 5_000 })
    expect(categories.get(transport.name)).toMatchObject({ amountMinor: 10_000, shareBasisPoints: 5_000 })
    expect(categories.get(interest.name)).toMatchObject({ amountMinor: -5_000, shareBasisPoints: null })
  })

  it('uses six Ledger-local months across the year boundary and clips partial endpoints', () => {
    const fixture = freshFixture('Asia/Shanghai', Date.parse('2027-01-10T00:00:00Z'))
    const bank = account(fixture, 'ai-tz-bank')
    const categoryId = firstCategory(fixture, 'income').id
    for (const [time, amountMinor] of [
      ['2026-12-31T15:59:59.999Z', 9],
      ['2026-12-31T16:00:00.000Z', 11],
      ['2027-01-02T16:00:00.000Z', 200],
    ] as const) {
      transaction(fixture, time, { type: 'income', accountId: bank.id, categoryId, occurredAt: Date.parse(time), amountMinor })
    }
    const result = fixture.projections.getAnalysisSnapshot({ kind: 'trend', from: '2026-08-01', to: '2027-01-02' })
    expect(result.trend?.map(({ month, incomeMinor }) => [month, incomeMinor])).toEqual([
      ['2026-08', 0], ['2026-09', 0], ['2026-10', 0], ['2026-11', 0], ['2026-12', 9], ['2027-01', 11],
    ])
    expect(result.summary.incomeMinor).toBe(20)
    const empty = fixture.projections.getAnalysisSnapshot({ kind: 'cashflow', from: '2026-08-01', to: '2026-08-01' })
    expect(empty).toMatchObject({ activeTransactionCount: 0, expenseCategories: [], largestExpenses: [] })
  })

  it('rejects overflowing result sets instead of aggregating a partial period', () => {
    const fixture = freshFixture()
    const query = vi.spyOn(fixture.repository, 'listActiveTransactionsInRange').mockReturnValue(Array(10_001))
    expect(() => fixture.projections.getAnalysisSnapshot({ kind: 'cashflow', from: '2026-09-01', to: '2026-09-30' }))
      .toThrow('too many transactions')
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ limit: 10_001 }))
  })
})

describe('Ledger wealth trend', () => {
  it('separates absent history from zero and uses inclusive Ledger-local cutoffs', () => {
    const now = Date.parse('2024-03-01T03:00:00Z')
    const fixture = freshFixture('Asia/Shanghai', now)
    const bank = account(fixture, 'wealth-boundary-bank', { openingDate: '2024-01-15' })
    const income = firstCategory(fixture, 'income')
    const credit = (key: string, occurredAt: number) => transaction(fixture, key, {
      type: 'income', accountId: bank.id, categoryId: income.id, amountMinor: 100, occurredAt,
    })
    const february = Date.parse('2024-02-01T00:00:00+08:00')
    const march = Date.parse('2024-03-01T00:00:00+08:00')
    credit('feb-start', february)
    credit('feb-leap-end', march - 1)
    credit('mar-start', march)
    credit('at-now', now)
    credit('after-now', now + 1)
    account(fixture, 'wealth-future-account', { openingDate: '2024-03-02', openingBalanceMinor: 500 })

    const trend = fixture.projections.getWealthTrend(4)
    expect(trend).toMatchObject({ timezone: 'Asia/Shanghai', currency: 'CNY', currencyExponent: 2, anchorDate: '2024-03-01' })
    expect(trend.points.map(({ month, asOf, isPartial, hasData, assetTotalMinor, liabilityTotalMinor, netWorthMinor }) =>
      [month, asOf, isPartial, hasData, assetTotalMinor, liabilityTotalMinor, netWorthMinor])).toEqual([
      ['2023-12', Date.parse('2024-01-01T00:00:00+08:00') - 1, false, false, null, null, null],
      ['2024-01', february - 1, false, true, 0, 0, 0],
      ['2024-02', march - 1, false, true, 200, 0, 200],
      ['2024-03', now, true, true, 400, 0, 400],
    ])
    expect(fixture.projections.getWealthTrend(1, '2024-02-15').points[0]).toMatchObject({
      asOf: Date.parse('2024-02-16T00:00:00+08:00') - 1, isPartial: true, netWorthMinor: 100,
    })
    expect(fixture.projections.getOverview({ scope: 'all' }).netWorthMinor).toBe(1000)
    expectLedgerCode(() => fixture.projections.getWealthTrend(1, '2024-03-02'), 'ledger-validation-failed')
    expectLedgerCode(() => fixture.projections.getWealthTrend(2, '0000-01-01'), 'ledger-validation-failed')
  })

  it.each(['UTC', 'America/New_York'])('observes calendar month cutoffs in %s', (timezone) => {
    const fixture = freshFixture(timezone, Date.parse('2024-05-15T12:00:00Z'))
    const points = fixture.projections.getWealthTrend(12, '2024-04-30').points
    const aprilStart = timezone === 'UTC' ? '2024-04-01T00:00:00Z' : '2024-04-01T04:00:00Z'
    const marchStart = timezone === 'UTC' ? '2024-03-01T00:00:00Z' : '2024-03-01T05:00:00Z'
    expect(points).toHaveLength(12)
    expect(points[0]?.month).toBe('2023-05')
    expect(points.at(-3)).toMatchObject({ month: '2024-02', asOf: Date.parse(marchStart) - 1 })
    expect(points.at(-2)).toMatchObject({ month: '2024-03', asOf: Date.parse(aprilStart) - 1 })
    expect(points.at(-1)).toMatchObject({ month: '2024-04', isPartial: false, hasData: false })
    expect(fixture.projections.getWealthTrend(12, '2023-12-31').points.map(({ month }) => month))
      .toEqual(Array.from({ length: 12 }, (_, i) => `2023-${String(i + 1).padStart(2, '0')}`))
  })

  it('replays original account effects, excludes deleted rows and recomputes past balances after edits', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'wealth-bank', { openingBalanceMinor: 500, openingDate: '2025-01-01' })
    const cash = account(fixture, 'wealth-cash', { name: 'Cash', type: 'cash', openingBalanceMinor: -50 })
    const loan = account(fixture, 'wealth-loan', { name: 'Loan', type: 'loan', nature: 'liability', openingBalanceMinor: 600 })
    const debt = account(fixture, 'wealth-debt', { name: 'Debt', type: 'credit_card', nature: 'liability' })
    const income = firstCategory(fixture, 'income').id
    const expense = firstCategory(fixture, 'expense').id
    const trend = () => fixture.projections.getWealthTrend(12)
    const last = () => trend().points.at(-1)!
    expect(last()).toMatchObject({ assetTotalMinor: 450, liabilityTotalMinor: 600, netWorthMinor: -150 })
    const salary = transaction(fixture, 'wealth-pay', {
      type: 'income', accountId: bank.id, categoryId: income, amountMinor: 400,
      occurredAt: Date.parse('2026-08-15T00:00:00Z'),
    })
    expect(last().netWorthMinor).toBe(250)
    const spend = (key: string, accountId: string) => transaction(fixture, key, {
      type: 'expense', accountId, categoryId: expense, amountMinor: 100,
    })
    fixture.service.excludeTransactionFromStatistics(spend('wealth-spend', bank.id).id)
    expect(last().netWorthMinor).toBe(150)
    spend('wealth-credit-spend', debt.id)
    expect(last().netWorthMinor).toBe(50)
    transaction(fixture, 'wealth-refund', { type: 'income', accountId: debt.id, categoryId: income, amountMinor: 120 })
    expect(last().netWorthMinor).toBe(170)
    expect(last().liabilityTotalMinor).toBe(580)
    for (const [from, to] of [[bank, cash], [loan, bank], [loan, debt], [cash, loan]] as const) {
      transaction(fixture, `wealth-transfer-${from.id}-${to.id}`, {
        type: 'transfer', amountMinor: 100, fromAccountId: from.id, toAccountId: to.id,
      })
      expect(last().netWorthMinor).toBe(170)
    }
    for (const [feeMinor, netWorthMinor] of [[0, 170], [10, 160], [-1, 161]] as const) {
      transaction(fixture, `wealth-repay-${feeMinor}`, {
        type: 'transfer', transferKind: 'repayment', amountMinor: 100, feeMinor,
        fromAccountId: bank.id, toAccountId: loan.id,
      })
      expect(last().netWorthMinor).toBe(netWorthMinor)
    }
    for (const [feeMode, netWorthMinor] of [['extra', 159], ['deducted', 157]] as const) {
      transaction(fixture, `wealth-withdraw-${feeMode}`, {
        type: 'transfer', transferKind: 'withdrawal', amountMinor: 100, feeMinor: 2,
        fromAccountId: bank.id, toAccountId: cash.id, feeMode,
      })
      expect(last().netWorthMinor).toBe(netWorthMinor)
    }
    const accounts = fixture.repository.listAccounts({ includeArchived: true })
    const currentCash = fixture.repository.getAccountBalanceBefore(accounts.find(({ id }) => id === cash.id)!, TEST_NOW + 1)
    adjustment(fixture, 'wealth-adjust', cash.id, currentCash + 50, currentCash)
    expect(last().netWorthMinor).toBe(207)
    const beforeEdits = trend()
    for (const point of beforeEdits.points) {
      const [assets, liabilities] = ['asset', 'liability'].map((nature) => accounts
        .filter((account) => account.nature === nature && account.openingDate.slice(0, 7) <= point.month)
        .reduce((sum, account) => sum + fixture.repository.getAccountBalanceBefore(account, point.asOf + 1), 0))
      expect(point).toMatchObject({ assetTotalMinor: assets, liabilityTotalMinor: liabilities, netWorthMinor: assets! - liabilities! })
    }
    expect(last().netWorthMinor).toBe(fixture.projections.getOverview({ scope: 'all' }).netWorthMinor)
    fixture.service.patchTransaction(salary.id, { expectedVersion: 1, amountMinor: 450 })
    expect(trend().points.at(-2)?.netWorthMinor).toBe(beforeEdits.points.at(-2)!.netWorthMinor! + 50)
    fixture.service.deleteTransaction(salary.id, { expectedVersion: 2 })
    expect(last().netWorthMinor).toBe(-193)
  })

  it('includes archived account history, including across a restore', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'wealth-archived', { openingBalanceMinor: 100 })
    const withdrawal = transaction(fixture, 'wealth-cleared', {
      type: 'expense', accountId: bank.id, categoryId: firstCategory(fixture, 'expense').id, amountMinor: 100,
    })
    expect(withdrawal.id).toBeTruthy()
    fixture.service.archiveAccount(bank.id, { expectedVersion: 1 })
    const archived = fixture.projections.getWealthTrend(3)
    expect(archived.points.map(({ netWorthMinor }) => netWorthMinor)).toEqual([100, 100, 0])
    fixture.service.restoreAccount(bank.id, { expectedVersion: 2 })
    expect(fixture.projections.getWealthTrend(3)).toEqual(archived)
  })

  it('reads accounts and transactions from the same snapshot during a concurrent write', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'wealth-snapshot-bank', { openingBalanceMinor: 100 })
    const connection = fixture.database.openConnection()
    const second = createLedgerRepository(connection)
    const service = createLedgerService(connection, second, { now: () => TEST_NOW })
    const categoryId = firstCategory(fixture, 'income').id
    const read = fixture.repository.listAccounts.bind(fixture.repository)
    vi.spyOn(fixture.repository, 'listAccounts').mockImplementationOnce((options) => {
      const accounts = read(options)
      service.createTransaction(parseTransactionCreateRequest({
        type: 'income', accountId: bank.id, categoryId, occurredAt: TEST_NOW, amountMinor: 50,
      }), 'snapshot-new-income')
      return accounts
    })
    expect(fixture.projections.getWealthTrend(1).points[0]?.netWorthMinor).toBe(100)
    expect(fixture.projections.getWealthTrend(1).points[0]?.netWorthMinor).toBe(150)
  })

  it('rejects unsafe aggregation without truncation', () => {
    const fixture = freshFixture()
    account(fixture, 'wealth-big-bank', { openingBalanceMinor: Number.MAX_SAFE_INTEGER })
    account(fixture, 'wealth-big-cash', { name: 'Cash', openingBalanceMinor: 1 })
    expectLedgerCode(() => fixture.projections.getWealthTrend(1), 'ledger-money-overflow')
  })

  it('streams a multiyear ledger once, without per-account or per-month transaction queries', () => {
    const fixture = freshFixture()
    const bank = account(fixture, 'wealth-scale-bank', { openingDate: '2020-01-01' })
    const seed = transaction(fixture, 'wealth-scale-seed', {
      type: 'income', accountId: bank.id, categoryId: firstCategory(fixture, 'income').id,
      occurredAt: Date.parse('2020-01-01T00:00:00Z'), amountMinor: 1,
    })
    const original = fixture.repository.getTransaction(seed.id)!
    const totalRows = 24_000
    fixture.database.db.transaction(() => {
      for (let index = 1; index < totalRows; index += 1) {
        fixture.repository.insertTransaction({
          ...original,
          id: `wealth-scale-${index}`,
          occurredAt: original.occurredAt + index * 8_000_000,
        })
      }
    })()
    const prepare = vi.spyOn(fixture.database.db, 'prepare')
    const iterate = vi.spyOn(fixture.repository, 'iterateActiveTransactionsBefore')
    const start = performance.now()
    const trend = fixture.projections.getWealthTrend(12)
    console.info(`Ledger wealth trend: ${totalRows} rows, 12 points, ${(performance.now() - start).toFixed(1)} ms`)
    expect(trend.points).toHaveLength(12)
    expect(trend.points[0]!.netWorthMinor).toBeGreaterThan(15_000)
    expect(trend.points.at(-1)?.netWorthMinor).toBe(totalRows)
    expect(iterate).toHaveBeenCalledTimes(1)
    expect(prepare).toHaveBeenCalledTimes(1)
    const sql = prepare.mock.calls[0]![0]
    prepare.mockRestore()
    const plan = fixture.database.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all({ to: TEST_NOW + 1 })
    expect(plan).toEqual(expect.arrayContaining([
      expect.objectContaining({ detail: expect.stringContaining('idx_ledger_transactions_active_order') }),
    ]))
  })
})

describe('Ledger Finance Calendar projection', () => {
  it('groups visible-range cash flow by Ledger-local date and scopes totals to the selected month', () => {
    const fixture = freshFixture('Asia/Shanghai', Date.parse('2026-11-15T04:00:00.000Z'))
    const bank = account(fixture, 'finance-calendar-bank', { openingDate: '2026-08-01' })
    const loan = account(fixture, 'finance-calendar-loan', {
      name: 'Finance calendar loan', type: 'loan', nature: 'liability', openingDate: '2026-09-01',
    })
    const incomeCategory = firstCategory(fixture, 'income')
    const expenseCategory = firstCategory(fixture, 'expense')

    transaction(fixture, 'finance-calendar-income', {
      type: 'income', amountMinor: 1_000, accountId: bank.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2026-08-31T16:00:00.000Z'),
    })
    transaction(fixture, 'finance-calendar-visible-previous-month-income', {
      type: 'income', amountMinor: 700, accountId: bank.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2026-08-31T15:30:00.000Z'),
    })
    transaction(fixture, 'finance-calendar-visible-next-month-expense', {
      type: 'expense', amountMinor: 500, accountId: bank.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2026-10-01T15:30:00.000Z'),
    })
    const excludedExpense = transaction(fixture, 'finance-calendar-excluded-expense', {
      type: 'expense', amountMinor: 300, accountId: bank.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2026-09-01T15:59:59.999Z'),
    })
    fixture.service.excludeTransactionFromStatistics(excludedExpense.id)

    transaction(fixture, 'finance-calendar-repayment-positive-interest', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 5_000, feeMinor: 200,
      fromAccountId: bank.id, toAccountId: loan.id,
      occurredAt: Date.parse('2026-09-01T16:00:00.000Z'),
    })
    transaction(fixture, 'finance-calendar-repayment-rebate', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 10_000, feeMinor: -1,
      fromAccountId: bank.id, toAccountId: loan.id,
      occurredAt: Date.parse('2026-09-01T16:00:00.000Z'),
    })
    const deletedIncome = transaction(fixture, 'finance-calendar-deleted-income', {
      type: 'income', amountMinor: 999, accountId: bank.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2026-09-02T02:00:00.000Z'),
    })
    fixture.service.deleteTransaction(deletedIncome.id, { expectedVersion: deletedIncome.version })

    const rowsSpy = vi.spyOn(fixture.repository, 'listActiveTransactionsInRange')
    const exclusionsSpy = vi.spyOn(fixture.repository, 'listStatisticsExcludedTransactionIds')
    const result = fixture.projections.getFinanceCalendar('2026-09', '2026-08-31', '2026-10-11')

    expect(rowsSpy).toHaveBeenCalledTimes(1)
    expect(exclusionsSpy).toHaveBeenCalledTimes(1)
    expect(rowsSpy).toHaveBeenCalledWith({
      from: Date.parse('2026-08-30T16:00:00.000Z'),
      to: Date.parse('2026-10-11T16:00:00.000Z'),
    })
    expect(result).toMatchObject({
      month: '2026-09', visibleStartDate: '2026-08-31', visibleEndDate: '2026-10-11',
      currency: 'CNY', currencyExponent: 2, timezone: 'Asia/Shanghai',
      incomeMinor: 1_000, expenseMinor: 199, repaymentMinor: 15_000,
    })
    expect(result.days).toHaveLength(42)
    expect(result.days[0]).toEqual({ date: '2026-08-31', incomeMinor: 700, expenseMinor: 0, repaymentMinor: 0 })
    expect(result.days[1]).toEqual({ date: '2026-09-01', incomeMinor: 1_000, expenseMinor: 0, repaymentMinor: 0 })
    expect(result.days[2]).toEqual({ date: '2026-09-02', incomeMinor: 0, expenseMinor: 199, repaymentMinor: 15_000 })
    expect(result.days[3]).toEqual({ date: '2026-09-03', incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0 })
    expect(result.days[31]).toEqual({ date: '2026-10-01', incomeMinor: 0, expenseMinor: 500, repaymentMinor: 0 })
    expect(result.days.at(-1)).toEqual({ date: '2026-10-11', incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0 })
  })

  it('rejects malformed months and visible ranges before querying the repository', () => {
    const fixture = freshFixture()
    const rowsSpy = vi.spyOn(fixture.repository, 'listActiveTransactionsInRange')
    expectLedgerCode(() => fixture.projections.getFinanceCalendar('2026-13', '2026-12-28', '2027-02-07'), 'ledger-validation-failed')
    expectLedgerCode(() => fixture.projections.getFinanceCalendar('2026-09', '2026-08-31', '2026-10-10'), 'ledger-validation-failed')
    expect(rowsSpy).not.toHaveBeenCalled()
  })

  it('uses Ledger-local visible-day boundaries across leap day and a daylight-saving transition', () => {
    const fixture = freshFixture('America/Los_Angeles', TEST_NOW)
    const bank = account(fixture, 'finance-calendar-leap-bank', { openingDate: '2024-01-01' })
    const incomeCategory = firstCategory(fixture, 'income')
    const expenseCategory = firstCategory(fixture, 'expense')
    transaction(fixture, 'finance-calendar-leap-grid-start', {
      type: 'income', amountMinor: 1_100, accountId: bank.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2024-01-29T08:00:00.000Z'),
    })
    transaction(fixture, 'finance-calendar-leap-day', {
      type: 'income', amountMinor: 2_900, accountId: bank.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2024-02-29T20:00:00.000Z'),
    })
    transaction(fixture, 'finance-calendar-dst-grid-end', {
      type: 'expense', amountMinor: 1_200, accountId: bank.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2024-03-11T06:59:59.999Z'),
    })

    const result = fixture.projections.getFinanceCalendar('2024-02', '2024-01-29', '2024-03-10')
    expect(result.days).toHaveLength(42)
    expect(result.days[0]).toMatchObject({ date: '2024-01-29', incomeMinor: 1_100 })
    expect(result.days[31]).toMatchObject({ date: '2024-02-29', incomeMinor: 2_900 })
    expect(result.days.at(-1)).toMatchObject({ date: '2024-03-10', expenseMinor: 1_200 })
    expect(result).toMatchObject({ incomeMinor: 2_900, expenseMinor: 0, repaymentMinor: 0 })
  })

  it('keeps a cross-year visible range while limiting monthly totals to the selected month', () => {
    const fixture = freshFixture('Asia/Tokyo', Date.parse('2026-02-15T04:00:00.000Z'))
    const bank = account(fixture, 'finance-calendar-year-boundary-bank', { openingDate: '2025-12-01' })
    const incomeCategory = firstCategory(fixture, 'income')
    const expenseCategory = firstCategory(fixture, 'expense')
    transaction(fixture, 'finance-calendar-year-boundary-before', {
      type: 'income', amountMinor: 100, accountId: bank.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2025-12-28T15:00:00.000Z'),
    })
    transaction(fixture, 'finance-calendar-year-boundary-month', {
      type: 'income', amountMinor: 200, accountId: bank.id, categoryId: incomeCategory.id,
      occurredAt: Date.parse('2026-01-31T14:00:00.000Z'),
    })
    transaction(fixture, 'finance-calendar-year-boundary-after', {
      type: 'expense', amountMinor: 300, accountId: bank.id, categoryId: expenseCategory.id,
      occurredAt: Date.parse('2026-02-08T14:59:59.999Z'),
    })

    const result = fixture.projections.getFinanceCalendar('2026-01', '2025-12-29', '2026-02-08')
    expect(result.days).toHaveLength(42)
    expect(result.days[0]).toMatchObject({ date: '2025-12-29', incomeMinor: 100 })
    expect(result.days.at(-1)).toMatchObject({ date: '2026-02-08', expenseMinor: 300 })
    expect(result).toMatchObject({ incomeMinor: 200, expenseMinor: 0, repaymentMinor: 0 })
  })
})

describe('income deductions', () => {
  const deductions = [
    { id: 'tax', name: '个人所得税', amountMinor: 6982 },
    { id: 'insurance', name: '社保', amountMinor: 109375 },
    { id: 'fund', name: '公积金', amountMinor: 53600 },
    { id: 'room', name: '宿舍', amountMinor: 3000 },
  ]

  function salary(fixture: ProjectionFixture, openingBalanceMinor = 0) {
    return {
      type: 'income', accountId: account(fixture, 'salary-card', { openingBalanceMinor }).id,
      categoryId: firstCategory(fixture, 'income').id, occurredAt: TEST_NOW,
      amountMinor: 822760, grossAmountMinor: 995717, deductions,
    }
  }

  it('books one net cashflow across account, budget, calendar, Activity, search and analysis export', () => {
    const fixture = freshFixture()
    const { database: { db }, service, repository, projections } = fixture
    const input = salary(fixture)
    const pay = transaction(fixture, 'pay', input)
    expect(pay).toMatchObject({ type: 'income', amountMinor: 822760, deductions })
    expect(transaction(fixture, 'pay', input)).toEqual(pay)
    expect(service.getAccount(input.accountId).currentBalanceMinor).toBe(822760)
    expect(projections.getAccountTransactions(input.accountId, query())).toMatchObject({
      transactionBalances: [{ transactionId: pay.id, balanceMinor: 822760 }],
      movement: { balanceIncreaseMinor: 822760, balanceDecreaseMinor: 0 },
    })
    const overview = projections.getOverview({ scope: 'all' })
    expect(overview.cashflow).toEqual({ incomeMinor: 822760, expenseMinor: 0, repaymentMinor: 0, balanceMinor: 822760 })
    expect(overview.categoryBreakdown.expense).toEqual([])
    const analysis = projections.getAnalysisSnapshot({ kind: 'spending', from: '2026-09-01', to: '2026-09-30' })
    expect(analysis.summary).toMatchObject(overview.cashflow)
    expect(analysis.activeTransactionCount).toBe(1)
    expect(analysis.largestExpenses).toEqual([])
    expect(JSON.stringify(analysis)).not.toContain('个人所得税')
    expect(overview.recentTransactions).toEqual([pay])
    expect(projectLedgerBudgetExpense(repository, '2026-09-01', '2026-09-30', 'Asia/Shanghai')).toBe(0)
    expect(projections.listTransactions(query({ type: 'budget-expense', from: String(TEST_NOW - 10), to: String(TEST_NOW + 10) })).transactions).toEqual([])
    expect(projections.getFinanceCalendar('2026-09', '2026-08-31', '2026-10-11')).toMatchObject({ incomeMinor: 822760, expenseMinor: 0 })
    const date = '2026-09-02'
    expect(readLedgerActivityYear(db, '2026', date, TEST_NOW)).toEqual([{ date, ledger: 1 }])
    expect([...readLedgerHomeActivity(db, date, date, TEST_NOW, true)]).toMatchObject([{ item: { id: pay.id, amountMinor: 822760 } }])
    for (const search of ['社保', '1,093.75', '9957.17', '8227.60']) {
      const result = projections.listTransactions(query({ search }))
      expect(result.transactions).toEqual([pay])
      expect(result.page).toMatchObject({ total: 1, incomeMinor: 822760, expenseMinor: 0 })
    }
    expect(createLedgerAnalysisExportSnapshot(db).transactions).toMatchObject([pay])
    expect(checkDatabase(db)).toBeGreaterThanOrEqual(85)
  })

  it('retains ordered IDs across edits and recovery, clears all items explicitly, and purges with the parent', () => {
    const fixture = freshFixture()
    const { service, repository } = fixture
    const input = salary(fixture)
    const pay = transaction(fixture, 'ordinary', { type: 'income', amountMinor: 500, accountId: input.accountId, categoryId: input.categoryId })
    expect(pay).not.toHaveProperty('deductions')
    const first = service.patchTransaction(pay.id, { expectedVersion: pay.version, grossAmountMinor: 7000, deductions: [deductions[0]] })
    expect(first).toMatchObject({ amountMinor: 18, deductions: [deductions[0]] })
    const items = [deductions[2], { ...deductions[0], name: '税', amountMinor: 1 }]
    const next = service.patchTransaction(pay.id, { expectedVersion: first.version, grossAmountMinor: 60000, deductions: items })
    const noted = service.patchTransaction(pay.id, { expectedVersion: next.version, note: 'bonus' })
    expect(noted).toMatchObject({ amountMinor: 6399, deductions: items })
    expect(() => service.patchTransaction(pay.id, { expectedVersion: noted.version, type: 'expense' })).toThrow()
    const remove = (version: number) => {
      const deleted = service.deleteTransaction(pay.id, { expectedVersion: version })
      expect(service.getAccount(input.accountId).currentBalanceMinor).toBe(0)
      const entry = service.listTransactionRecycleBin({ legacy: false, offset: 0, limit: 5 }).entries[0]!
      expect(entry.transaction).toMatchObject({ amountMinor: 6399, deductions: items })
      return { expectedVersion: deleted.version, batchId: entry.batchId }
    }
    const restored = service.restoreDeletedTransaction(pay.id, remove(noted.version))
    expect(restored).toMatchObject({ amountMinor: 6399, deductions: items })
    expect(service.getAccount(input.accountId).currentBalanceMinor).toBe(6399)
    const cleared = service.patchTransaction(pay.id, { expectedVersion: restored.version, grossAmountMinor: 60000, deductions: [] })
    expect(service.getTransaction(pay.id)).not.toHaveProperty('deductions')
    expect(service.getAccount(input.accountId).currentBalanceMinor).toBe(60000)
    const final = service.patchTransaction(pay.id, { expectedVersion: cleared.version, grossAmountMinor: 60000, deductions: items })
    service.purgeDeletedTransaction(pay.id, remove(final.version))
    expect(repository.getTransaction(pay.id)).toBeNull()
  })

  it('rejects invalid or inconsistent composition, including zero net, without changing saved data', () => {
    const fixture = freshFixture()
    const input = salary(fixture)
    const pay = transaction(fixture, 'pay', input)
    for (const override of [
      { grossAmountMinor: 172957 }, { grossAmountMinor: 172956 }, { amountMinor: 995717 },
      { grossAmountMinor: Number.MAX_SAFE_INTEGER + 1 }, { deductions: [deductions[0], deductions[0]] },
      ...[{ name: ' ' }, { id: '' }, { extra: true }, { amountMinor: 0 }, { amountMinor: -1 }, { amountMinor: 1.5 },
        { amountMinor: Number.MAX_SAFE_INTEGER + 1 }].map(fields => ({ deductions: [{ ...deductions[0], ...fields }] })),
    ]) {
      expect(() => transaction(fixture, 'invalid', { ...input, ...override })).toThrow()
      expect(() => fixture.service.patchTransaction(pay.id, { expectedVersion: pay.version, ...input, ...override })).toThrow()
    }
    expect(() => parseTransactionCreateRequest({ ...input, type: 'expense' })).toThrow()
    expect(fixture.service.getTransaction(pay.id)).toEqual(pay)
    expect(fixture.repository.listActiveTransactions()).toHaveLength(1)
    fixture.database.db.prepare('UPDATE ledger_transactions SET income_deductions_json = ?').run('[{}]')
    expect(() => checkDatabase(fixture.database.db)).toThrow()
    expect(() => fixture.service.getTransaction(pay.id)).toThrow()
  })

  it('rolls back the whole create and edit when the resulting account balance overflows', () => {
    const fixture = freshFixture()
    const input = salary(fixture, Number.MAX_SAFE_INTEGER - 10)
    expect(() => transaction(fixture, 'retry', input)).toThrow()
    expect(fixture.repository.listActiveTransactions()).toEqual([])
    const pay = transaction(fixture, 'retry', { ...input, grossAmountMinor: 172958, amountMinor: 1 })
    expect(() => fixture.service.patchTransaction(pay.id, {
      expectedVersion: pay.version, grossAmountMinor: 995717, deductions: [deductions[1]],
    })).toThrow()
    expect(fixture.service.getTransaction(pay.id)).toEqual(pay)
    expect(fixture.service.getAccount(input.accountId).currentBalanceMinor).toBe(Number.MAX_SAFE_INTEGER - 9)
  })
})
