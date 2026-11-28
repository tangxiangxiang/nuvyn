import { afterEach, describe, expect, it } from 'vitest'
import type { LedgerAnalysisExportDto } from '../../shared/ledgerAnalysis.js'
import type { LedgerAccountDto, LedgerCategoryDto, LedgerSettingsCreateRequest, LedgerTransactionDto } from '../../shared/ledgerProtocol.js'
import { createLedgerTestDatabase, type LedgerTestDatabase } from '../__tests__/helpers/ledgerDb.js'
import { createLedgerRepository } from './repository.js'
import { createLedgerService, type LedgerService } from './service.js'
import { createLedgerAnalysisExportSnapshot } from './analysisExport.js'
import { parseAccountCreateRequest, parseCategoryCreateRequest, parseSettingsCreateRequest, parseTransactionCreateRequest } from './validation.js'

const databases: LedgerTestDatabase[] = []
const NOW = Date.parse('2026-11-29T04:00:00.000Z')

interface Fixture {
  readonly database: LedgerTestDatabase
  readonly repository: ReturnType<typeof createLedgerRepository>
  readonly service: LedgerService
}

function fixture(): Fixture {
  const database = createLedgerTestDatabase()
  databases.push(database)
  const repository = createLedgerRepository(database.db)
  let nextId = 0
  const service = createLedgerService(database.db, repository, {
    createId: () => `analysis-export-${++nextId}`,
    now: () => NOW,
  })
  const settings: LedgerSettingsCreateRequest = parseSettingsCreateRequest({
    baseCurrency: 'CNY',
    timezone: 'Asia/Shanghai',
  })
  service.createSettings(settings, 'export-settings')
  return { database, repository, service }
}

function account(service: LedgerService, key: string, overrides: Record<string, unknown> = {}): LedgerAccountDto {
  const result = service.createAccount(parseAccountCreateRequest({
    name: key,
    type: 'bank',
    nature: 'asset',
    openingBalanceMinor: 0,
    openingDate: '2026-01-01',
    currency: 'CNY',
    ...overrides,
  }), `create-${key}`)
  return JSON.parse(result.responseBodyJson) as LedgerAccountDto
}

function category(service: LedgerService, key: string, name: string): LedgerCategoryDto {
  const result = service.createCategory(parseCategoryCreateRequest({ kind: 'expense', name }), key)
  return JSON.parse(result.responseBodyJson) as LedgerCategoryDto
}

function transaction(
  service: LedgerService,
  key: string,
  body: Record<string, unknown>,
): LedgerTransactionDto {
  const result = service.createTransaction(parseTransactionCreateRequest({ occurredAt: NOW, ...body }), key)
  return JSON.parse(result.responseBodyJson) as LedgerTransactionDto
}

function balanceFromExport(accountDto: LedgerAnalysisExportDto['accounts'][number], rows: readonly LedgerAnalysisExportDto['transactions'][number][]): number {
  let balance = accountDto.openingBalanceMinor
  for (const row of rows) {
    if (row.type === 'income' || row.type === 'expense') {
      if (row.accountId !== accountDto.id) continue
      const delta = row.type === 'income' ? row.amountMinor : -row.amountMinor
      balance += accountDto.nature === 'asset' ? delta : -delta
    } else if (row.type === 'transfer') {
      if (row.fromAccountId === accountDto.id) {
        balance += accountDto.nature === 'asset' ? -row.amountMinor : row.amountMinor
      } else if (row.toAccountId === accountDto.id) {
        balance += accountDto.nature === 'asset' ? row.amountMinor : -row.amountMinor
      }
    } else if (row.accountId === accountDto.id) {
      balance += row.amountMinor
    }
  }
  return balance
}

afterEach(() => {
  for (const database of databases.splice(0)) database.cleanup()
})

describe('Ledger analysis export snapshot', () => {
  it('exports the established JSON contract from active atomic rows and current natural balances', () => {
    const test = fixture()
    const bank = account(test.service, '日常账户', { openingBalanceMinor: 100_000, cardNumber: '6222000012345678' })
    const loan = account(test.service, '贷款账户', { type: 'loan', nature: 'liability', openingBalanceMinor: 50_000 })
    const wallet = account(test.service, '备用钱包', { type: 'wallet' })
    const incomeCategory = test.repository.listCategories({ includeArchived: true }).find(({ kind }) => kind === 'income')!
    const expenseCategory = category(test.service, 'export-food', '导出餐饮')
    const interestCategory = test.repository.listCategories({ includeArchived: true }).find(({ systemKey }) => systemKey === 'interest')!

    transaction(test.service, 'export-income', {
      type: 'income', amountMinor: 10_000, accountId: bank.id, categoryId: incomeCategory.id,
    })
    const excluded = transaction(test.service, 'export-excluded', {
      type: 'expense', amountMinor: 1_000, accountId: bank.id, categoryId: expenseCategory.id,
    })
    test.service.excludeTransactionFromStatistics(excluded.id)
    const repayment = transaction(test.service, 'export-repayment', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 30_000, feeMinor: 200,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const rebate = transaction(test.service, 'export-rebate', {
      type: 'transfer', transferKind: 'repayment', amountMinor: 1_000, feeMinor: -1,
      fromAccountId: bank.id, toAccountId: loan.id,
    })
    const withdrawal = transaction(test.service, 'export-withdrawal', {
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 5_000, feeMinor: 50, feeMode: 'extra',
      fromAccountId: bank.id, toAccountId: wallet.id,
    })
    const deductedWithdrawal = transaction(test.service, 'export-deducted-withdrawal', {
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 5_000, feeMinor: 50, feeMode: 'deducted',
      fromAccountId: bank.id, toAccountId: wallet.id,
    })
    const deleted = transaction(test.service, 'export-deleted', {
      type: 'expense', amountMinor: 8_000, accountId: bank.id, categoryId: expenseCategory.id,
    })
    test.service.deleteTransaction(deleted.id, { expectedVersion: deleted.version })
    test.database.db.prepare('UPDATE ledger_accounts SET archived_at = ? WHERE id = ?').run(NOW, wallet.id)

    const result = createLedgerAnalysisExportSnapshot(test.database.db, { now: () => NOW })

    expect(Object.keys(result)).toEqual(['version', 'exportedAt', 'currency', 'timezone', 'accounts', 'transactions'])
    expect(result).toMatchObject({ version: 1, exportedAt: new Date(NOW).toISOString(), currency: 'CNY', timezone: 'Asia/Shanghai' })
    expect(new Set(result.accounts.map(({ id }) => id))).toEqual(new Set([bank.id, loan.id, wallet.id]))
    expect(result.accounts.find(({ id }) => id === wallet.id)?.archivedAt).toBe(NOW)
    expect(result.accounts.find(({ id }) => id === bank.id)).not.toHaveProperty('cardNumber')
    expect(result.accounts.find(({ id }) => id === bank.id)).not.toHaveProperty('icon')
    expect(result.transactions.map(({ id }) => id)).toContain(repayment.id)
    expect(result.transactions.map(({ id }) => id)).toContain(rebate.id)
    expect(result.transactions.map(({ id }) => id)).toContain(withdrawal.id)
    expect(result.transactions.map(({ id }) => id)).toContain(deductedWithdrawal.id)
    expect(result.transactions.map(({ id }) => id)).not.toContain(deleted.id)
    expect(result.transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: excluded.id, type: 'expense', excludedFromStatistics: true }),
      expect.objectContaining({ id: repayment.id, type: 'transfer', amountMinor: 30_000, transferKind: 'repayment' }),
      expect.objectContaining({ id: withdrawal.id, type: 'transfer', amountMinor: 5_000, fromAccountName: bank.name, toAccountName: wallet.name }),
      expect.objectContaining({ id: deductedWithdrawal.id, type: 'transfer', amountMinor: 4_950, feeMode: 'deducted' }),
      expect.objectContaining({ type: 'expense', amountMinor: -1, categoryName: interestCategory.name, groupId: rebate.groupId }),
    ]))
    expect(result.transactions.every((row) => !('bundle' in row))).toBe(true)
    expect(result.accounts.every((item) => balanceFromExport(item, result.transactions) === item.currentBalanceMinor)).toBe(true)
  })

  it('returns a coherent prior read view when another connection writes during the export', () => {
    const test = fixture()
    const bank = account(test.service, '并发账户')
    const expenseCategory = category(test.service, 'export-concurrent-category', '旧分类')
    const beforeWrite = transaction(test.service, 'export-before-write', {
      type: 'expense', amountMinor: 10, accountId: bank.id, categoryId: expenseCategory.id,
    })
    const writerDb = test.database.openConnection()
    const writer = createLedgerService(writerDb, createLedgerRepository(writerDb), {
      createId: () => 'analysis-export-concurrent-write',
      now: () => NOW + 1,
    })

    let concurrentWriteId: string | undefined
    const snapshot = createLedgerAnalysisExportSnapshot(test.database.db, {
      now: () => NOW,
      afterCategoriesRead: () => {
        writerDb.prepare('UPDATE ledger_categories SET name = ?, normalized_name = ? WHERE id = ?')
          .run('新分类', '新分类', expenseCategory.id)
        const written = transaction(writer, 'export-after-write', {
          type: 'expense', amountMinor: 20, accountId: bank.id, categoryId: expenseCategory.id,
          occurredAt: NOW + 1,
        })
        concurrentWriteId = written.id
      },
    })

    expect(snapshot.transactions.map(({ id }) => id)).toEqual([beforeWrite.id])
    expect(snapshot.transactions.map(({ id }) => id)).not.toContain(concurrentWriteId)
    expect(snapshot.transactions[0]?.categoryName).toBe('旧分类')
    expect(snapshot.accounts.find(({ id }) => id === bank.id)?.currentBalanceMinor).toBe(-10)
    expect(test.repository.listActiveTransactions()).toHaveLength(2)
  })
})
