import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { applyMigrations } from '../db.js'
import { createLedgerTestDatabase, type LedgerTestDatabase } from '../__tests__/helpers/ledgerDb.js'
import { createLedgerRepository, readLedgerActivityYear } from './repository.js'
import { createLedgerProjections, projectLedgerBudgetExpense } from './projections.js'
import { createLedgerService } from './service.js'
import { parseAccountCreateRequest, parseCategoryCreateRequest, parseSettingsCreateRequest, parseTransactionCreateRequest } from './validation.js'
import {
  assertLedgerExchangeBaseline, assertLedgerExchangeFinancialFactsUnchanged, canonicalExchangeJson, createLedgerExchangeSnapshot,
  ledgerExchangeFingerprint, parseLedgerExchangeChangeSetJson, parseLedgerExchangeSnapshotJson, serializeLedgerExchange,
  verifyLedgerExchangeSnapshot,
} from './exchange.js'
import { LEDGER_IMPORT_LIMITS, parseExchangeChangeSet } from './exchangeValidation.js'
import type { LedgerAccountDto, LedgerCategoryDto, LedgerTransactionDto } from '../../shared/ledgerProtocol.js'
import { createLedgerImportPlan, previewLedgerImport, readLedgerImportChanges, ledgerImportAuthorityDigest } from './importPlanner.js'
import type { LedgerExchangeSnapshot, LedgerExchangeChangeSet } from '../../shared/ledgerExchange.js'
import { applyLedgerImport, issueLedgerBackupProof, LEDGER_APPLY_BYTES, LEDGER_IMPORT_CONFIRMATION_MS, parseLedgerImportApply, readLedgerApply, type ApplyOptions } from './importApply.js'
import { LedgerError } from './errors.js'

const NOW = Date.parse('2026-12-25T01:00:00.000Z')
const PAIR = '11111111-1111-4111-8111-111111111111'
const databases: LedgerTestDatabase[] = []
let migratedTemplate: Buffer
beforeAll(() => {
  const db = new Database(':memory:')
  try {
    db.pragma('foreign_keys = ON')
    applyMigrations(db)
    migratedTemplate = db.serialize()
  } finally { db.close() }
})
function fixture(pair = PAIR) {
  const database = createLedgerTestDatabase(migratedTemplate)
  databases.push(database)
  database.db.prepare("INSERT INTO settings(key, value) VALUES ('storage.pairing', ?)").run(JSON.stringify({ id: pair, origin: 'new-instance' }))
  const repository = createLedgerRepository(database.db)
  let n = 0
  const service = createLedgerService(database.db, repository, {
    now: () => NOW,
    createId: () => 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(++n).padStart(12, '0'),
  })
  service.createSettings(parseSettingsCreateRequest({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }), 'settings')
  const account = (key: string, overrides: Record<string, unknown> = {}) =>
    JSON.parse(service.createAccount(parseAccountCreateRequest({
      name: key, type: 'bank', nature: 'asset', currency: 'CNY', openingDate: '2026-01-01',
      openingBalanceMinor: 0, ...overrides,
    }), key).responseBodyJson) as LedgerAccountDto
  const category = (key: string, kind = 'expense') =>
    JSON.parse(service.createCategory(parseCategoryCreateRequest({ name: key, kind }), key).responseBodyJson) as LedgerCategoryDto
  const transaction = (key: string, fields: Record<string, unknown>) =>
    JSON.parse(service.createTransaction(parseTransactionCreateRequest({ occurredAt: NOW, ...fields }), key).responseBodyJson) as LedgerTransactionDto
  const read = (now = NOW) => createLedgerExchangeSnapshot(database.db, { now: () => now })
  return { database, repository, service, account, category, transaction, read }
}
afterEach(() => { for (const database of databases.splice(0)) database.cleanup() })

function populated() {
  const f = fixture()
  return f.database.db.transaction(() => {
    const bank = f.account('示例工资卡', { openingBalanceMinor: 100000, cardNumber: 'synthetic-card-number' })
    const loan = f.account('示例贷款', { type: 'loan', nature: 'liability', openingBalanceMinor: 50000 })
    const cash = f.account('示例钱包', { type: 'wallet' })
    const food = f.category('餐饮示例')
    const salary = f.category('工资示例', 'income')
    const income = f.transaction('salary', { type: 'income', accountId: bank.id, categoryId: salary.id,
      amountMinor: 80000, grossAmountMinor: 100000, deductions: [{ id: 'tax', name: '税费', amountMinor: 20000 }],
      payee: '示例公司 & "\\', note: '' })
    const expense = f.transaction('expense', { type: 'expense', accountId: bank.id, categoryId: food.id,
      amountMinor: 1234, payee: '午餐', location: '深圳', note: '备注\n第二行' })
    const excluded = f.transaction('excluded', { type: 'expense', accountId: bank.id, categoryId: food.id, amountMinor: 50 })
    f.service.excludeTransactionFromStatistics(excluded.id)
    const transfer = f.transaction('transfer', { type: 'transfer', transferKind: 'general', fromAccountId: bank.id, toAccountId: cash.id, amountMinor: 500 })
    const repayment = f.transaction('repayment', { type: 'transfer', transferKind: 'repayment', fromAccountId: bank.id, toAccountId: loan.id, amountMinor: 10000, feeMinor: 321 })
    const rebate = f.transaction('rebate', { type: 'transfer', transferKind: 'repayment', fromAccountId: bank.id, toAccountId: loan.id, amountMinor: 3000, feeMinor: -20 })
    const withdrawal = f.transaction('withdrawal', { type: 'transfer', transferKind: 'withdrawal', fromAccountId: bank.id, toAccountId: cash.id, amountMinor: 1000, feeMinor: 8, feeMode: 'deducted' })
    const deleted = f.transaction('deleted', { type: 'expense', accountId: bank.id, categoryId: food.id, amountMinor: 900 })
    f.service.deleteTransaction(deleted.id, { expectedVersion: deleted.version })
    f.database.db.prepare('UPDATE ledger_accounts SET archived_at=? WHERE id=?').run(NOW, cash.id)
    f.database.db.prepare('INSERT INTO ledger_budget_cycle_config(ledger_id,start_day) VALUES (1,20)').run()
    f.database.db.prepare("INSERT INTO ledger_budget_amounts(cycle_start,kind,amount_minor) VALUES ('2026-12-20','default',300000)").run()
    const projectId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    f.database.db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES (?,?,?,?)').run(projectId, '私有项目名（不导出）', NOW, NOW)
    f.database.db.prepare("INSERT INTO project_references(project_id,kind,target_id,created_at) VALUES (?,'ledger',?,?)").run(projectId, expense.id, NOW)
    const currentBalance = f.read().state.accounts.find(row => row.id === bank.id)!.currentBalanceMinor
    f.service.adjustAccount(bank.id, { expectedCalculatedBalanceMinor: currentBalance, targetBalanceMinor: currentBalance + 100, occurredAt: NOW, note: '调整' }, 'adjust')
    return { ...f, bank, loan, cash, food, salary, income, expense, excluded, transfer, repayment, rebate, withdrawal, deleted, projectId }
  }).immediate()
}
function rehash(snapshot: LedgerExchangeSnapshot): LedgerExchangeSnapshot {
  return { ...snapshot, fingerprint: ledgerExchangeFingerprint(snapshot.state) }
}

describe('Ledger exchange protocol v1', () => {
  it('exports real atomic facts, checks, budget, deleted rows, protected categories and stable project IDs', () => {
    const f = populated()
    const result = f.read()
    const state = result.state
    const json = serializeLedgerExchange(result)
    expect(parseLedgerExchangeSnapshotJson(json)).toEqual(result)
    expect(json).not.toContain('synthetic-card-number')
    expect(json).not.toContain('私有项目名')
    expect(json).not.toContain(PAIR)
    expect(state.transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: f.income.id, type: 'income', amountMinor: 80000, deductions: [{ id: 'tax', name: '税费', amountMinor: 20000 }] }),
      expect.objectContaining({ id: f.expense.id, location: '深圳', note: '备注\n第二行' }),
      expect.objectContaining({ id: f.rebate.id, type: 'transfer', amountMinor: 3000 }),
      expect.objectContaining({ groupId: f.rebate.groupId, type: 'income', amountMinor: 20 }),
      expect.objectContaining({ id: f.withdrawal.id, type: 'transfer', feeMode: 'deducted', amountMinor: 992 }),
      expect.objectContaining({ id: f.deleted.id, deletedAt: NOW }),
      expect.objectContaining({ id: f.excluded.id, excludedFromStatistics: true }),
      expect.objectContaining({ type: 'adjustment', amountMinor: 100 }),
    ]))
    expect(state.accounts.find(row => row.id === f.cash.id)?.archivedAt).toBe(NOW)
    expect(state.categories.find(row => row.id === f.food.id)).toMatchObject({ protected: false })
    expect(state.categories.find(row => row.systemKey === 'interest')).toMatchObject({ protected: true })
    expect(state.budget).toEqual({ startDay: 20, amounts: [{ cycleStart: '2026-12-20', kind: 'default', amountMinor: 300000 }] })
    expect(state.recovery.batches).toEqual([expect.objectContaining({ rootTransactionId: f.deleted.id, memberCount: 1 })])
    expect(state.projectReferences).toEqual([{ projectId: f.projectId, transactionId: f.expense.id, createdAt: NOW }])
    expect(state.checks).toEqual({ incomeMinor: 80000, expenseMinor: 1543, repaymentMinor: 13000 })
    expect(state.accounts.every(row => row.currentBalanceMinor === f.service.getAccount(row.id).currentBalanceMinor)).toBe(true)
  })

  it('fingerprints independently of export time and rejects changes, including those outside the AI journal', () => {
    const f = populated()
    const original = f.read()
    expect(f.read(NOW + 1).fingerprint).toBe(original.fingerprint)
    expect(ledgerExchangeFingerprint(JSON.parse(JSON.stringify(original.state)))).toBe(original.fingerprint)
    const reference = { sourceLedgerId: original.state.sourceLedgerId, fingerprint: original.fingerprint }
    assertLedgerExchangeBaseline(f.read(), reference)
    f.service.patchTransaction(f.income.id, { expectedVersion: f.income.version,
      grossAmountMinor: 100000, deductions: [{ id: 'tax', name: '新名称', amountMinor: 20000 }] })
    expect(() => assertLedgerExchangeBaseline(f.read(), reference)).toThrow('baseline')
    const renamed = f.read()
    assertLedgerExchangeFinancialFactsUnchanged(original, renamed)
    f.database.db.prepare("UPDATE ledger_budget_amounts SET amount_minor=300001").run()
    expect(f.read().fingerprint).not.toBe(renamed.fingerprint)
    f.database.db.prepare("DELETE FROM project_references WHERE kind='ledger'").run()
    expect(() => assertLedgerExchangeFinancialFactsUnchanged(renamed, f.read())).toThrow('facts changed')
    const other = fixture('22222222-2222-4222-8222-222222222222').read()
    expect(other.state.sourceLedgerId).not.toBe(original.state.sourceLedgerId)
    expect(() => assertLedgerExchangeBaseline(other, reference)).toThrow('baseline')
  })

  it('keeps facts stable across real organizational service patches, including grouped companion propagation', () => {
    const f = populated()
    const newCategory = f.category('整理后分类')
    const before = f.read()
    const projections = createLedgerProjections(f.repository, { now: () => NOW })
    const readings = () => {
      const month = projections.getOverview({ scope: 'month' })
      return {
        cashflow: month.cashflow,
        accounts: month.accounts.map(({ id, currentBalanceMinor, balanceIncreaseMinor, balanceDecreaseMinor }) =>
          ({ id, currentBalanceMinor, balanceIncreaseMinor, balanceDecreaseMinor })).sort((a, b) => a.id.localeCompare(b.id)),
        budgetSpent: projectLedgerBudgetExpense(f.repository, '2026-12-20', '2027-01-19', 'Asia/Shanghai'),
        activity: readLedgerActivityYear(f.database.db, '2026', '2026-12-25', NOW),
      }
    }
    const originalReadings = readings()
    f.service.patchAccount(f.bank.id, { expectedVersion: before.state.accounts.find(row => row.id === f.bank.id)!.version, name: '整理后账户' })
    f.service.patchCategory(f.food.id, { expectedVersion: f.food.version, name: '新分类名称' })
    f.service.patchTransaction(f.expense.id, { expectedVersion: f.expense.version, categoryId: newCategory.id, payee: '整理后对象' })
    f.service.patchTransaction(f.repayment.id, { expectedVersion: f.repayment.version, note: '还款备注' })
    const after = f.read()
    expect(after.fingerprint).not.toBe(before.fingerprint)
    assertLedgerExchangeFinancialFactsUnchanged(before, after)
    expect(readings()).toEqual(originalReadings)
    f.transaction('new-entry', { type: 'expense', accountId: f.bank.id, categoryId: newCategory.id, amountMinor: 1 })
    expect(() => assertLedgerExchangeBaseline(f.read(), { sourceLedgerId: after.state.sourceLedgerId, fingerprint: after.fingerprint })).toThrow('baseline')
    expect(() => assertLedgerExchangeFinancialFactsUnchanged(after, f.read())).toThrow('facts changed')
  })

  it('reads one SQLite snapshot even when a second connection changes category, transaction and budget', () => {
    const f = populated()
    const prior = f.read()
    const writer = f.database.openConnection()
    const read = createLedgerExchangeSnapshot(f.database.db, {
      now: () => NOW + 500,
      afterCategoriesRead: () => writer.transaction(() => {
        writer.prepare('UPDATE ledger_categories SET name=?,normalized_name=?,version=version+1 WHERE id=?').run('新餐饮', '新餐饮', f.food.id)
        writer.prepare('UPDATE ledger_transactions SET note=?,version=version+1 WHERE id=?').run('并发备注', f.expense.id)
        writer.prepare('UPDATE ledger_budget_amounts SET amount_minor=400000').run()
      }).immediate(),
    })
    expect(read.fingerprint).toBe(prior.fingerprint)
    expect(read.state).toEqual(prior.state)
    expect(f.read().fingerprint).not.toBe(prior.fingerprint)
  })

  it('refuses unenrolled or incomplete lineage and does not mutate the store', () => {
    const f = fixture()
    f.database.db.prepare("DELETE FROM settings WHERE key='storage.pairing'").run()
    expect(() => f.read()).toThrow('enrolled storage identity')
    expect(f.database.db.prepare("SELECT key FROM settings WHERE key LIKE 'storage.pairing%'").all()).toEqual([])
    f.database.db.prepare("INSERT INTO settings VALUES ('storage.pairing.pending', '{}')").run()
    expect(() => f.read()).toThrow('storage-pairing-unverified')
  })

  it('rejects unsupported schemas, unknown fields, unsafe numeric tokens, dangling references and forged checks', () => {
    const f = populated()
    const original = f.read()
    expect(() => verifyLedgerExchangeSnapshot({ ...original, version: 2 })).toThrow()
    expect(() => verifyLedgerExchangeSnapshot({ ...original, extra: true })).toThrow()
    expect(() => verifyLedgerExchangeSnapshot({ ...original, fingerprint: '0'.repeat(64) })).toThrow('fingerprint')
    const json = serializeLedgerExchange(original)
    expect(() => parseLedgerExchangeSnapshotJson(json.replace('"amountMinor": 1234', '"amountMinor": 1234.00000000000000001'))).toThrow()
    const tampered = structuredClone(original) as any
    tampered.state.transactions.find((row: any) => row.id === f.expense.id).accountId = 'missing'
    expect(() => verifyLedgerExchangeSnapshot(rehash(tampered))).toThrow()
    const fakeBalance = structuredClone(original) as any
    fakeBalance.state.accounts[0].currentBalanceMinor++
    expect(() => verifyLedgerExchangeSnapshot(rehash(fakeBalance))).toThrow('accounting checks')
    const changedFacts = structuredClone(original) as any
    changedFacts.state.transactions.find((row: any) => row.id === f.expense.id).amountMinor++
    expect(() => assertLedgerExchangeFinancialFactsUnchanged(original, changedFacts)).toThrow('facts changed')
  })

  it('uses exact safe integer minor values, and supports a zero-transaction initialized Ledger', () => {
    const f = fixture()
    expect(f.read().state.transactions).toEqual([])
    const max = f.account('精度示例', { openingBalanceMinor: Number.MAX_SAFE_INTEGER })
    const expenseCategory = f.category('精度支出')
    f.transaction('one-minor', { type: 'expense', accountId: max.id, categoryId: expenseCategory.id, amountMinor: 1 })
    const snapshot = parseLedgerExchangeSnapshotJson(serializeLedgerExchange(f.read()))
    expect(snapshot.state.accounts[0]?.currentBalanceMinor).toBe(Number.MAX_SAFE_INTEGER - 1)
  })

  it('validates the shipped synthetic baseline and matching AI proposal examples', () => {
    const example = (name: string) => readFileSync(new URL('../../docs/architecture/examples/' + name, import.meta.url), 'utf8')
    const snapshot = parseLedgerExchangeSnapshotJson(example('ledger-exchange-v1.json'))
    const proposal = parseLedgerExchangeChangeSetJson(example('ledger-changeset-v1.json'))
    assertLedgerExchangeBaseline(snapshot, proposal.baseline)
    expect(proposal.changes.every(change => {
      const rows = change.kind === 'account' ? snapshot.state.accounts : change.kind === 'category' ? snapshot.state.categories : snapshot.state.transactions
      return rows.some(row => row.id === change.id && row.version === change.expectedVersion)
    })).toBe(true)
  })

  it('detects offsetting per-row amount changes even if global totals and balances are unchanged', () => {
    const f = populated()
    const other = f.transaction('second-expense', { type: 'expense', accountId: f.bank.id, categoryId: f.food.id, amountMinor: 500 })
    const before = f.read()
    const changed = structuredClone(before) as any
    changed.state.transactions.find((row: any) => row.id === f.expense.id).amountMinor++
    changed.state.transactions.find((row: any) => row.id === other.id).amountMinor--
    const after = verifyLedgerExchangeSnapshot(rehash(changed))
    expect(after.state.checks).toEqual(before.state.checks)
    expect(after.state.accounts).toEqual(before.state.accounts)
    expect(() => assertLedgerExchangeFinancialFactsUnchanged(before, after)).toThrow('facts changed')
  })

  it('accepts only organizational proposals, explicit unambiguous mappings and versions', () => {
    const f = populated()
    const snapshot = f.read()
    const proposal = {
      format: 'nuvyn-ledger-changeset', version: 1,
      baseline: { sourceLedgerId: snapshot.state.sourceLedgerId, fingerprint: snapshot.fingerprint },
      changes: [{ kind: 'transaction', id: f.income.id, expectedVersion: 1, fields: { payee: '工资来源', deductionNames: [{ id: 'tax', name: '个税' }] } }],
      categoryMappings: [{ fromCategoryId: 'a', toCategoryId: 'b' }],
    }
    expect(parseLedgerExchangeChangeSetJson(JSON.stringify(proposal))).toEqual(proposal)
    for (const field of ['amountMinor', 'occurredAt', 'accountId', 'deletedAt', 'excludedFromStatistics', 'groupId', 'deductions']) {
      expect(() => parseExchangeChangeSet({ ...proposal, changes: [{ ...proposal.changes[0], fields: { [field]: 1 } }] })).toThrow()
    }
    expect(() => parseExchangeChangeSet({ ...proposal, changes: [...proposal.changes, ...proposal.changes] })).toThrow()
    expect(() => parseExchangeChangeSet({ ...proposal, categoryMappings: [{ fromCategoryId: 'a', toCategoryId: 'b' }, { fromCategoryId: 'b', toCategoryId: 'c' }] })).toThrow()
    expect(() => parseExchangeChangeSet({ ...proposal, version: 2 })).toThrow()
  })
})

describe('Ledger import planner', () => {
  const proposal = (f: ReturnType<typeof populated>, changes: LedgerExchangeChangeSet['changes'] = [], categoryMappings: LedgerExchangeChangeSet['categoryMappings'] = []): LedgerExchangeChangeSet => {
    const snapshot = f.read()
    return { format: 'nuvyn-ledger-changeset', version: 1,
      baseline: { sourceLedgerId: snapshot.state.sourceLedgerId, fingerprint: snapshot.fingerprint }, changes, categoryMappings }
  }
  const raw = (f: ReturnType<typeof populated>) => f.database.db.serialize()
  const plan = (f: ReturnType<typeof populated>, input: LedgerExchangeChangeSet) => createLedgerImportPlan(f.database.db, input, { now: () => NOW })
  const edit = (row: LedgerTransactionDto, fields: Extract<LedgerExchangeChangeSet['changes'][number], { kind: 'transaction' }>['fields']) =>
    ({ kind: 'transaction', id: row.id, expectedVersion: row.version, fields } as const)

  it('previews the shipped examples through the real service without writing source data', () => {
    const f = populated()
    const file = (name: string) => readFileSync(new URL('../../docs/architecture/examples/' + name, import.meta.url), 'utf8')
    const baseline = parseLedgerExchangeSnapshotJson(file('ledger-exchange-v1.json'))
    // Service-generated deletion batch IDs are random; align the isolated
    // fixture with the already published synthetic example, not production.
    const fixedBatch = baseline.state.recovery.batches[0]!.id
    f.database.db.transaction(() => {
      f.database.db.pragma('defer_foreign_keys = ON')
      f.database.db.prepare('UPDATE ledger_transaction_deletion_batches SET id=?').run(fixedBatch)
      f.database.db.prepare('UPDATE ledger_transaction_deletion_members SET batch_id=?').run(fixedBatch)
    })()
    expect(f.read()).toEqual(baseline)
    const input = parseLedgerExchangeChangeSetJson(file('ledger-changeset-v1.json'))
    const before = raw(f)
    const result = plan(f, input)
    expect(result.overview).toMatchObject({ canContinue: true, accounts: 1, logicalTransactions: 2, atomicTransactions: 2, blockers: 0 })
    expect(result.reconciliation.before).toEqual(result.reconciliation.after)
    expect(result.differences.find(row => row.id === f.income.id)?.fields).toContainEqual(expect.objectContaining({ field: 'deductions' }))
    expect(raw(f).equals(before)).toBe(true)
    expect(plan(f, input)).toEqual(result)
    expect(createLedgerImportPlan(f.database.db, input, { now: () => NOW + 86400000 }).planFingerprint).not.toBe(result.planFingerprint)
    expect(JSON.parse(file('ledger-import-preview-v1.json'))).toEqual(result)
  })

  it('expands mappings, preserves excluded and deleted facts, and shows real companion propagation', () => {
    const f = populated()
    const target = f.category('新分类')
    const other = f.category('旧分类')
    const added = f.transaction('other-expense', { type: 'expense', accountId: f.bank.id, categoryId: other.id, amountMinor: 123, occurredAt: NOW - 35 * 86400000 })
    const before = raw(f)
    const input = proposal(f, [edit(f.repayment, { note: '还款备注' }), edit(f.rebate, { payee: '还款对象' }),
      edit(f.withdrawal, { note: '提现备注' }), edit(f.expense, { note: '统一备注' }),
      { kind: 'category', id: f.food.id, expectedVersion: f.food.version, name: '旧餐饮改名' }],
      [{ fromCategoryId: f.food.id, toCategoryId: target.id }, { fromCategoryId: other.id, toCategoryId: target.id }])
    const result = plan(f, input)
    expect(result.mappings.flatMap(mapping => mapping.transactionIds)).toEqual(expect.arrayContaining([f.expense.id, f.excluded.id, added.id]))
    expect(result.mappings.find(mapping => mapping.fromCategoryId === f.food.id)?.excludedDeleted).toBe(1)
    expect(result.differences.filter(row => row.source === 'derived')).toHaveLength(3)
    expect(result.differences.find(row => row.id === f.expense.id)?.fields).toContainEqual(expect.objectContaining({ field: 'categoryId', source: 'mapping', after: target.id }))
    expect(result.categoryDifferences.find(row => row.id === target.id)?.after.amountMinor).toBe(1234 + 123)
    expect(result.reconciliation.before).toEqual(result.reconciliation.after)
    expect(result.affectedMonths).toEqual(['2026-11', '2026-12'])
    expect(raw(f).equals(before)).toBe(true)
    expect(plan(f, { ...input, changes: [...input.changes].reverse(), categoryMappings: [...input.categoryMappings].reverse() }).planFingerprint).toBe(result.planFingerprint)
  })

  it('does not advance versions on validated no-ops', () => {
    const f = populated()
    const before = raw(f)
    const empty = plan(f, proposal(f, [edit(f.expense, { payee: '午餐' })]))
    expect(empty.overview).toMatchObject({ canContinue: false, noOps: 1, atomicTransactions: 0 })
    expect(raw(f).equals(before)).toBe(true)
    // Archived wallet on the transfer side: payee/note are legal but not location.
    expect(plan(f, proposal(f, [edit(f.transfer, { payee: '划转', note: '备注' })])).overview.logicalTransactions).toBe(1)
    expect(raw(f).equals(before)).toBe(true)
  })

  it.each(['income-location', 'transfer-location', 'transfer-category', 'deleted', 'deduction', 'version', 'companion'] as const)('rejects %s atomically even with another valid operation', kind => {
    const f = populated()
    const cases = {
      'income-location': edit(f.income, { location: '禁止' }),
      'transfer-location': edit(f.transfer, { location: '禁止' }),
      'transfer-category': edit(f.transfer, { categoryId: f.food.id }),
      deleted: edit(f.deleted, { note: '禁止' }),
      deduction: edit(f.income, { deductionNames: [{ id: 'missing', name: '不存在' }] }),
      version: { kind: 'transaction', id: f.expense.id, expectedVersion: 999, fields: { note: '过期' } } as const,
      companion: { kind: 'transaction', id: f.read().state.transactions.find(row => row.groupId === f.repayment.groupId && row.type !== 'transfer')!.id, expectedVersion: 1, fields: { note: '禁止' } } as const,
    }
    const before = raw(f)
    expect(() => plan(f, proposal(f, [edit(f.rebate, { note: '合法' }), cases[kind]]))).toThrow()
    expect(raw(f).equals(before)).toBe(true)
  })

  it('rejects stale source/ledger changes and changes committed by another WAL connection during preview', () => {
    const f = populated()
    const input = proposal(f, [edit(f.expense, { note: '整理' })])
    expect(() => plan(f, { ...input, baseline: { ...input.baseline, sourceLedgerId: '0'.repeat(64) } })).toThrow(/source identity/)
    const writer = f.database.openConnection()
    expect(() => createLedgerImportPlan(f.database.db, input, { now: () => NOW, afterSnapshot: () => {
      createLedgerService(writer, undefined, { now: () => NOW }).patchTransaction(f.expense.id, { expectedVersion: f.expense.version, note: '并发写入' })
    } })).toThrow(/changed during preview/)
    expect(f.service.getTransaction(f.expense.id).note).toBe('并发写入')
    expect(() => plan(f, input)).toThrow(/export again/)
  })

  it('orders legal category rename chains; rejects swaps, duplicate names, mapping conflicts and protected sources', () => {
    const f = populated()
    const a = f.category('甲')
    const b = f.category('乙')
    const c = f.category('丙')
    const rename = (row: LedgerCategoryDto, name: string) => ({ kind: 'category', id: row.id, expectedVersion: row.version, name } as const)
    expect(plan(f, proposal(f, [rename(a, '乙'), rename(b, '丁')])).overview.categories).toBe(2)
    expect(() => plan(f, proposal(f, [rename(a, '乙'), rename(b, '甲')]))).toThrow(/cycle/)
    expect(() => plan(f, proposal(f, [rename(a, '丙')]))).toThrow(/conflict/)
    expect(() => plan(f, proposal(f, [edit(f.expense, { categoryId: c.id })], [{ fromCategoryId: f.food.id, toCategoryId: c.id }]))).toThrow(/conflicts/)
    const protectedCategory = f.read().state.categories.find(row => row.systemKey === 'interest')!
    expect(plan(f, proposal(f, [], [{ fromCategoryId: protectedCategory.id, toCategoryId: c.id }])).mappings[0]).toMatchObject({ excludedCompanions: 2, transactionIds: [] })
  })

  it('rejects archived financial fields and invalid deduction changes, but permits text edits', () => {
    const f = populated()
    const income = f.transaction('archived-income', { type: 'income', accountId: f.bank.id, categoryId: f.salary.id, amountMinor: 100, grossAmountMinor: 101, deductions: [{ id: 'tax', name: '税', amountMinor: 1 }] })
    const bankBalance = f.service.getAccount(f.bank.id).currentBalanceMinor
    f.service.adjustAccount(f.bank.id, { expectedCalculatedBalanceMinor: bankBalance, targetBalanceMinor: 0, occurredAt: NOW, note: '归档准备' }, 'archive-adjust')
    f.service.archiveAccount(f.bank.id, { expectedVersion: f.bank.version })
    const target = f.category('可用类别')
    expect(plan(f, proposal(f, [edit(income, { payee: '收入来源' }), edit(f.expense, { location: '惠州' })])).overview.logicalTransactions).toBe(2)
    expect(() => plan(f, proposal(f, [edit(income, { deductionNames: [{ id: 'tax', name: '新名称' }] })]))).toThrow(/archived/i)
    expect(() => plan(f, proposal(f, [], [{ fromCategoryId: f.food.id, toCategoryId: target.id }]))).toThrow(/archived/i)
  })

  it('rejects duplicate escaped keys, unsafe integers, dangerous keys, truncation, excessive depth and unsupported versions', () => {
    const f = populated()
    const json = JSON.stringify(proposal(f))
    for (const source of [
      json.replace('"version":1', '"version":1,"ver\\u0073ion":1'),
      json.replace('"version":1', '"version":1.00000000000000001'),
      json.replace('"version":1', '"version":9007199254740993'),
      json.replace('"version":1', '"version":1,"__proto__":{}'),
      json.replace('"version":1', '"version":1,"unknown":true'),
      json.slice(0, -1), json + 'x', '['.repeat(17) + '0' + ']'.repeat(17),
    ]) expect(() => parseLedgerExchangeChangeSetJson(source)).toThrow()
    expect(() => parseLedgerExchangeChangeSetJson(json.replace('"version":1', '"version":2'))).toThrow(/Unsupported/)
    expect(() => parseLedgerExchangeChangeSetJson(JSON.stringify({ ...proposal(f), changes: Array(1001).fill({}) }))).toThrow(/limit/)
    expect(() => parseLedgerExchangeChangeSetJson(JSON.stringify({ ...proposal(f), categoryMappings: Array(101).fill({}) }))).toThrow(/limit/)
  })

  it('limits streamed bodies, rejects malformed UTF-8, and releases a cancelled request', async () => {
    const f = populated()
    const before = raw(f)
    const valid = JSON.stringify(proposal(f))
    expect(await readLedgerImportChanges(new Request('http://localhost', { method: 'POST', body: valid }))).toEqual(proposal(f))
    await expect(readLedgerImportChanges(new Request('http://localhost', { method: 'POST', body: Uint8Array.from([0xc0, 0x80]) }))).rejects.toThrow(/UTF-8/)
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) }, cancel() { cancelled = true } })
    await expect(readLedgerImportChanges(new Request('http://localhost', { method: 'POST', body: stream, duplex: 'half' } as RequestInit))).rejects.toThrow(/limit/)
    expect(cancelled).toBe(true)
    const abort = new AbortController()
    abort.abort()
    await expect(readLedgerImportChanges(new Request('http://localhost', { method: 'POST', body: valid, signal: abort.signal }))).rejects.toThrow(/cancelled/)
    expect(raw(f).equals(before)).toBe(true)
  })
  it.each(['transaction-added', 'transaction-deleted', 'category', 'budget', 'project', 'deductions'] as const)('rejects stale global baseline after %s change', kind => {
    const f = populated()
    const input = proposal(f, [edit(f.expense, { note: '整理' })])
    switch (kind) {
      case 'transaction-added': f.transaction('new', { type: 'expense', accountId: f.bank.id, categoryId: f.food.id, amountMinor: 1 }); break
      case 'transaction-deleted': f.service.deleteTransaction(f.expense.id, { expectedVersion: f.expense.version }); break
      case 'category': f.service.patchCategory(f.food.id, { expectedVersion: f.food.version, name: '已改名' }); break
      case 'budget': f.database.db.prepare('UPDATE ledger_budget_amounts SET amount_minor=1').run(); break
      case 'project': f.database.db.prepare("DELETE FROM project_references WHERE kind='ledger'").run(); break
      case 'deductions': f.service.patchTransaction(f.income.id, { expectedVersion: f.income.version, grossAmountMinor: 100000, deductions: [{ id: 'tax', name: '已变更', amountMinor: 20000 }] }); break
    }
    const before = raw(f)
    expect(() => plan(f, input)).toThrow(/export again/)
    expect(raw(f).equals(before)).toBe(true)
  })

  it('protects unexported fields even when a simulated SQL trigger changes them', () => {
    const f = populated()
    f.database.db.exec("CREATE TRIGGER fixture_hidden_change AFTER UPDATE OF name ON ledger_accounts BEGIN UPDATE ledger_accounts SET card_number='unexpected' WHERE id=NEW.id; END")
    const before = raw(f)
    expect(() => plan(f, proposal(f, [{ kind: 'account', id: f.bank.id, expectedVersion: f.bank.version, name: '重命名' }]))).toThrow(/unauthorized facts/)
    expect(raw(f).equals(before)).toBe(true)
  })

  it('releases the private simulation and admission slot on cancellation or an internal failure', async () => {
    const f = populated()
    const input = proposal(f, [edit(f.expense, { note: '整理' })])
    const before = raw(f)
    const abort = new AbortController()
    const pending = previewLedgerImport(f.database.db, input, abort.signal)
    const rejected = expect(pending).rejects.toThrow(/cancelled/)
    await expect(previewLedgerImport(f.database.db, input, new AbortController().signal)).rejects.toThrow(/Another Ledger preview/)
    await new Promise<void>(resolve => setImmediate(resolve))
    abort.abort()
    await rejected
    expect(raw(f).equals(before)).toBe(true)
    expect((await previewLedgerImport(f.database.db, input, new AbortController().signal)).plan.overview.canContinue).toBe(true)

    f.database.db.exec("CREATE TRIGGER fixture_simulation_failure BEFORE UPDATE OF note ON ledger_transactions BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
    const failing = raw(f)
    await expect(previewLedgerImport(f.database.db, input, new AbortController().signal)).rejects.toThrow(/fixture failure/)
    expect(raw(f).equals(failing)).toBe(true)
    f.database.db.exec('DROP TRIGGER fixture_simulation_failure')
    expect((await previewLedgerImport(f.database.db, input, new AbortController().signal)).plan.overview.canContinue).toBe(true)
  })

  it('rejects expanded category maps beyond the executable record bound', () => {
    const f = populated()
    const source = f.repository.getTransaction(f.expense.id)!
    if (source.type !== 'expense') throw new Error('expected expense')
    const target = f.category('目标')
    f.database.db.transaction(() => {
      for (let i = 0; i < 1000; i++) f.repository.insertTransaction({ ...source, id: 'preview-limit-' + i })
    })()
    const before = raw(f)
    expect(() => plan(f, proposal(f, [], [{ fromCategoryId: f.food.id, toCategoryId: target.id }]))).toThrow(/limit/)
    expect(raw(f).equals(before)).toBe(true)
  })

  it('blocks a concurrent addition committed after the immutable snapshot', () => {
    const f = populated()
    const input = proposal(f, [edit(f.expense, { note: '整理' })])
    const writer = f.database.openConnection()
    expect(() => createLedgerImportPlan(f.database.db, input, { now: () => NOW, afterSnapshot: () => {
      createLedgerService(writer, undefined, { now: () => NOW }).createTransaction(parseTransactionCreateRequest({
        type: 'expense', accountId: f.bank.id, categoryId: f.food.id, occurredAt: NOW, amountMinor: 1,
      }), 'concurrent-new')
    } })).toThrow(/changed during preview/)
    expect(f.service.getTransaction(f.expense.id).note).toBe('备注\n第二行')
    expect(f.read().state.transactions.length).toBe(13)
  })

  it('preserves historical long notes, permits adjustment text, and rejects protected fields', () => {
    const f = populated()
    f.database.db.prepare('UPDATE ledger_transactions SET note=? WHERE id=?').run('甲'.repeat(2100), f.expense.id)
    const adjustment = f.read().state.transactions.find(row => row.type === 'adjustment')!
    const before = raw(f)
    const legal = proposal(f, [edit(f.expense, { note: '乙'.repeat(2099) }),
      { kind: 'transaction', id: adjustment.id, expectedVersion: adjustment.version, fields: { note: '调整原因', location: '惠州' } }])
    expect(plan(f, legal).overview.logicalTransactions).toBe(2)
    expect(() => plan(f, proposal(f, [edit(f.expense, { note: '丙'.repeat(2101) })]))).toThrow(/note/)
    expect(() => parseLedgerExchangeChangeSetJson(JSON.stringify({ ...proposal(f), changes: [{ kind: 'transaction', id: f.expense.id, expectedVersion: 1, fields: { amountMinor: 1 } }] }))).toThrow(/unauthorized/)
    expect(raw(f).equals(before)).toBe(true)
  })

  it('cancels during batched service simulation without writing or leaving a live transaction', async () => {
    const f = populated()
    const source = f.repository.getTransaction(f.expense.id)!
    if (source.type !== 'expense') throw new Error('expected expense')
    const pendingChanges: LedgerExchangeChangeSet['changes'][number][] = []
    f.database.db.transaction(() => {
      for (let i = 0; i < 40; i++) {
        const id = 'preview-cancel-' + i
        f.repository.insertTransaction({ ...source, id })
        pendingChanges.push({ kind: 'transaction', id, expectedVersion: 1, fields: { note: '整理' } })
      }
    })()
    const before = raw(f)
    const abort = new AbortController()
    let afterProjection = false
    let checkpointsAfterProjection = 0
    const pending = previewLedgerImport(f.database.db, proposal(f, pendingChanges), abort.signal, {
      observe(stage) {
        if (stage === 'reconcileBefore') afterProjection = true
        // First observed step finishes the before-reconciliation checkpoint.
        // The second actually executes 32 service calls inside the private transaction.
        if (stage === 'syncStep' && afterProjection && ++checkpointsAfterProjection === 2) abort.abort()
      },
    })
    await expect(pending).rejects.toThrow(/cancelled/)
    expect(checkpointsAfterProjection).toBe(2)
    expect(f.database.db.inTransaction).toBe(false)
    expect(raw(f).equals(before)).toBe(true)
  })


  it('checks the serialized page count before cloning and releases admission after capacity rejection', async () => {
    const f = populated()
    const db = f.database.db
    const input = proposal(f, [edit(f.expense, { note: '整理' })])
    const before = raw(f)
    const actualPragma = db.pragma.bind(db)
    const actualPageSize = Number(actualPragma('page_size', { simple: true }))
    const pragma = vi.spyOn(db, 'pragma').mockImplementation((source, options) =>
      source === 'page_count' ? Math.floor(LEDGER_IMPORT_LIMITS.databaseBytes / actualPageSize) + 1 : actualPragma(source, options))
    const serialize = vi.spyOn(db, 'serialize')
    try {
      await expect(previewLedgerImport(db, input, new AbortController().signal)).rejects.toMatchObject({
        code: 'ledger-exchange-limit', status: 413, details: { field: 'databaseBytes' },
      })
      expect(serialize).not.toHaveBeenCalled()
    } finally {
      serialize.mockRestore()
      pragma.mockRestore()
    }
    const complete = await previewLedgerImport(db, input, new AbortController().signal)
    expect(JSON.parse(complete.json)).toEqual(complete.plan)
    expect(complete.plan.overview.canContinue).toBe(true)
    expect(raw(f).equals(before)).toBe(true)
  })

  it.each([
    { bytesBelowLimit: 16 * 1024, rejected: false },
    { bytesBelowLimit: 1000, rejected: true },
  ])('checks complete UTF-8 response bytes, including its envelope ($bytesBelowLimit bytes reserved)', async ({ bytesBelowLimit, rejected }) => {
    const f = populated()
    // A historical note may exceed today's editing limit; this is deliberately
    // adversarial synthetic content. Chinese bytes are 3x its UTF-16 length.
    const note = '旧'.repeat(Math.floor((LEDGER_IMPORT_LIMITS.previewBytes - bytesBelowLimit) / 3))
    f.database.db.prepare('UPDATE ledger_transactions SET note=? WHERE id=?').run(note, f.expense.id)
    const input = proposal(f, [edit(f.expense, { note: '整理' })])
    const before = raw(f)
    let serialized = false
    const pending = previewLedgerImport(f.database.db, input, new AbortController().signal, {
      now: () => NOW, observe(stage) { if (stage === 'planSerialize') serialized = true },
    })
    if (rejected) {
      await expect(pending).rejects.toMatchObject({
        code: 'ledger-exchange-limit', status: 413, details: { field: 'previewBytes' },
      })
    } else {
      const result = await pending
      expect(result.plan.differences).toHaveLength(1)
      expect(result.plan.differences[0]?.fields.find(field => field.field === 'note')?.before).toBe(note)
      expect(Buffer.byteLength(result.json)).toBeLessThanOrEqual(LEDGER_IMPORT_LIMITS.previewBytes)
      expect(Buffer.byteLength(result.json)).toBeGreaterThan(LEDGER_IMPORT_LIMITS.previewBytes - 16 * 1024)
      expect(result.json.length).toBeLessThan(Buffer.byteLength(result.json))
    }
    // Neither case is merely a per-row calculation; the complete JSON
    // envelope was checked, then returned unchanged or rejected in full.
    expect(serialized).toBe(true)
    expect(raw(f).equals(before)).toBe(true)
  })

})

describe('Ledger transactional apply', () => {
  const owner = { user: 7, session: 9, generation: 'test-instance' }
  const backupId = '12345678-1234-4234-8234-123456789012'
  const signal = new AbortController().signal
  function verifyCopy(db: Database.Database, saved: Buffer, now: number) {
    const bytes = Buffer.from(saved)
    bytes[18] = 1
    bytes[19] = 1
    const copy = new Database(bytes)
    try { return issueLedgerBackupProof(db, copy, owner, backupId, now) }
    finally { copy.close() }
  }
  const edit = (row: LedgerTransactionDto, fields: Extract<LedgerExchangeChangeSet['changes'][number], {kind: 'transaction'}>['fields']) =>
    ({ kind: 'transaction', id: row.id, expectedVersion: row.version, fields } as const)
  function setup(customize?: (f: ReturnType<typeof populated>) => Pick<LedgerExchangeChangeSet, 'changes' | 'categoryMappings'>) {
    const f = populated()
    const custom = customize?.(f)
    const snapshot = f.read()
    const changeSet: LedgerExchangeChangeSet = {
      format: 'nuvyn-ledger-changeset', version: 1,
      baseline: { sourceLedgerId: snapshot.state.sourceLedgerId, fingerprint: snapshot.fingerprint },
      changes: [{ kind: 'account', id: f.bank.id, expectedVersion: f.bank.version, name: '新工资卡' },
        edit(f.expense, { payee: '新交易对象' }), edit(f.income, { deductionNames: [{ id: 'tax', name: '所得税' }] }),
        edit(f.repayment, { note: '整理还款' })],
      categoryMappings: [], ...custom,
    }
    const plan = createLedgerImportPlan(f.database.db, changeSet, { now: () => NOW })
    const saved = f.database.db.serialize()
    const backup = verifyCopy(f.database.db, saved, NOW)
    const request = { changeSet, confirmed: true as const, confirmedChangeSetFingerprint: plan.changeSetFingerprint,
      confirmedPlanFingerprint: plan.planFingerprint, asOf: plan.asOf, backup }
    const options = { owner, signal, checkInstance: () => {}, now: () => NOW + 1000 }
    const apply = (value = request, key = 'apply-1', extra: Partial<ApplyOptions> = {}) =>
      applyLedgerImport(f.database.db, value, key, { ...options, ...extra })
    return { f, snapshot, request, plan, apply, options, saved }
  }

  it('binds a budget-only edit to the plan and backup while preserving all other projections', async () => {
    const { f, snapshot, request, apply, saved } = setup()
    const activity = () => readLedgerActivityYear(f.database.db, '2026', '2026-12-25', NOW)
    const originalActivity = activity()
    const change = { excludedFromBudget: true, expectedVersion: f.expense.version }
    for (const row of [f.income, f.transfer, f.repayment, f.withdrawal]) {
      expect(() => f.service.patchTransaction(row.id, { ...change, expectedVersion: row.version })).toThrow()
    }
    f.service.patchTransaction(f.expense.id, change)
    f.service.patchTransaction(f.repayment.id, { expectedVersion: f.repayment.version, interestExcludedFromBudget: true })
    const after = parseLedgerExchangeSnapshotJson(serializeLedgerExchange(f.read()))
    expect(after.fingerprint).not.toBe(snapshot.fingerprint)
    expect(after.state.transactions.find(row => row.id === f.expense.id)).toMatchObject({ excludedFromBudget: true })
    expect(after.state.transactions.find(row => row.id === f.repayment.id)).toMatchObject({ interestExcludedFromBudget: true })
    expect(after.state.accounts).toEqual(snapshot.state.accounts)
    expect(after.state.projectReferences).toEqual(snapshot.state.projectReferences)
    expect(after.state.checks).toEqual(snapshot.state.checks)
    expect(activity()).toEqual(originalActivity)
    expect(() => assertLedgerExchangeFinancialFactsUnchanged(snapshot, after)).toThrow()
    expect(() => verifyCopy(f.database.db, saved, NOW)).toThrow()
    await expect(apply()).rejects.toMatchObject({ code: 'ledger-exchange-baseline-stale' })
    expect(() => parseExchangeChangeSet({ ...request.changeSet, changes: [
      { kind: 'transaction', id: f.expense.id, expectedVersion: 2, fields: { excludedFromBudget: false } },
    ] })).toThrow()
  })

  it('keeps budget exclusion through a category mapping and repeated Apply', async () => {
    const { f, apply, plan, request } = setup(f => {
      f.service.patchTransaction(f.expense.id, { expectedVersion: f.expense.version, excludedFromBudget: true })
      return { changes: [], categoryMappings: [{ fromCategoryId: f.food.id, toCategoryId: f.category('新支出分类').id }] }
    })
    expect(plan.reconciliation.before.budgetCycles[0]?.spentMinor).toBe(321 - 20 + 8)
    expect(plan.reconciliation.after.budgetCycles).toEqual(plan.reconciliation.before.budgetCycles)
    const result = await apply()
    expect(await apply()).toEqual(result)
    expect(f.service.getTransaction(f.expense.id)).toMatchObject({
      excludedFromBudget: true, categoryId: request.changeSet.categoryMappings[0]!.toCategoryId,
    })
  })

  it('preserves repayment interest exclusion through verified backup, proposal and replay', async () => {
    const { f, apply, plan, request } = setup(f => {
      f.service.patchTransaction(f.repayment.id, { expectedVersion: f.repayment.version, interestExcludedFromBudget: true })
      return { changes: [{ kind: 'transaction', id: f.repayment.id, expectedVersion: f.repayment.version + 1,
        fields: { note: '还款备注' } }], categoryMappings: [] }
    })
    const before = parseLedgerExchangeSnapshotJson(serializeLedgerExchange(f.read()))
    expect(before.state.transactions.find(row => row.id === f.repayment.id)).toMatchObject({ interestExcludedFromBudget: true })
    expect(plan.reconciliation.before.budgetCycles[0]?.spentMinor).toBe(1234 - 20 + 8)
    expect(plan.reconciliation.after.budgetCycles).toEqual(plan.reconciliation.before.budgetCycles)
    expect(() => parseExchangeChangeSet({ ...request.changeSet, changes: [
      { kind: 'transaction', id: f.repayment.id, expectedVersion: f.repayment.version + 1, fields: { interestExcludedFromBudget: false } },
    ] })).toThrow()
    const result = await apply()
    expect(await apply()).toEqual(result)
    const after = f.read()
    expect(after.state.transactions.find(row => row.id === f.repayment.id)).toMatchObject({ interestExcludedFromBudget: true, note: '还款备注' })
    expect(after.state.accounts).toEqual(before.state.accounts)
    expect(after.state.checks).toEqual(before.state.checks)
    expect(after.state.projectReferences).toEqual(before.state.projectReferences)
    expect(() => assertLedgerExchangeFinancialFactsUnchanged(before, after)).not.toThrow()
  })

  it('regenerates the shipped synthetic apply response', async () => {
    const f = populated()
    const file = (name: string) => readFileSync(new URL('../../docs/architecture/examples/' + name, import.meta.url), 'utf8')
    const baseline = parseLedgerExchangeSnapshotJson(file('ledger-exchange-v1.json'))
    const fixedBatch = baseline.state.recovery.batches[0]!.id
    f.database.db.transaction(() => {
      f.database.db.pragma('defer_foreign_keys = ON')
      f.database.db.prepare('UPDATE ledger_transaction_deletion_batches SET id=?').run(fixedBatch)
      f.database.db.prepare('UPDATE ledger_transaction_deletion_members SET batch_id=?').run(fixedBatch)
    })()
    expect(f.read()).toEqual(baseline)
    const changeSet = parseLedgerExchangeChangeSetJson(file('ledger-changeset-v1.json'))
    const plan = createLedgerImportPlan(f.database.db, changeSet, { now: () => NOW })
    const backup = verifyCopy(f.database.db, f.database.db.serialize(), NOW)
    const result = await applyLedgerImport(f.database.db, { changeSet, confirmed: true,
      confirmedPlanFingerprint: plan.planFingerprint, confirmedChangeSetFingerprint: plan.changeSetFingerprint, asOf: plan.asOf, backup },
      'example-apply', { owner, signal, checkInstance() {}, now: () => NOW + 1000 })
    expect(result).toEqual(JSON.parse(file('ledger-import-apply-v1.json')))
  })

  it('commits exactly the confirmed semantic changes once, preserves facts, and replays after expiry', async () => {
    const { f, snapshot, request, plan, apply } = setup()
    const result = await apply()
    expect(result.changed).toMatchObject({ accounts: 1, logicalTransactions: 3, atomicTransactions: 4 })
    expect(result.planFingerprint).toBe(plan.planFingerprint)
    const after = f.read()
    expect(after.fingerprint).toBe(result.resultFingerprint)
    expect(() => assertLedgerExchangeFinancialFactsUnchanged(snapshot, after)).not.toThrow()
    expect(after.state.accounts.find(row => row.id === f.bank.id)).toMatchObject({ name: '新工资卡', version: f.bank.version + 1, updatedAt: NOW + 1000 })
    expect(after.state.transactions.find(row => row.id === f.income.id)).toMatchObject({ deductions: [{ id: 'tax', name: '所得税', amountMinor: 20000 }] })
    const raw = f.database.db.serialize()
    expect(await apply(request, 'apply-1', { now: () => NOW + 86400000 })).toEqual(result)
    expect(f.database.db.serialize().equals(raw)).toBe(true)
    await expect(apply({ ...request, confirmedPlanFingerprint: '0'.repeat(64) })).rejects.toMatchObject({ code: 'ledger-idempotency-conflict' })
    await expect(apply(request, 'different-key')).rejects.toMatchObject({ code: 'ledger-exchange-baseline-stale' })
    expect(f.database.db.serialize().equals(raw)).toBe(true)
  })

  it.each([
    ['TTL', NOW, LEDGER_IMPORT_CONFIRMATION_MS],
    ['budget rollover', Date.parse('2027-01-19T15:59:00Z'), 120_000],
  ] as const)('requires fresh confirmation after %s and reuses the unexpired proof', async (_, start, advance) => {
    const { f, request, apply, saved } = setup()
    const db = f.database.db
    const now = () => start + advance
    const previous = createLedgerImportPlan(db, request.changeSet, { now: () => start })
    const backup = verifyCopy(db, saved, start + 60_000)
    const old = { ...request, backup, asOf: previous.asOf, confirmedPlanFingerprint: previous.planFingerprint }
    await expect(apply(old, 'old', { now })).rejects.toMatchObject({ code: 'ledger-exchange-preview-expired' })
    const { plan } = await previewLedgerImport(db, request.changeSet, signal, { now })
    expect(plan.changeSetFingerprint).toBe(previous.changeSetFingerprint)
    expect(plan.planFingerprint).not.toBe(previous.planFingerprint)
    const refreshed = { ...old, asOf: plan.asOf }
    await expect(apply(refreshed, 'unconfirmed', { now })).rejects.toMatchObject({ code: 'ledger-exchange-confirmation-mismatch' })
    expect(db.serialize().equals(saved)).toBe(true)
    const confirmed = { ...refreshed, confirmedPlanFingerprint: plan.planFingerprint }
    const result = await apply(confirmed, 'refreshed', { now })
    expect(result.backupId).toBe(backupId)
    expect(await apply(confirmed, 'refreshed', { now: () => now() + 86400000 })).toEqual(result)
  })

  it('allows a saved backup to be verified again after proof expiration', async () => {
    const { f, request, apply, saved } = setup()
    const now = () => request.backup.expiresAt
    const plan = createLedgerImportPlan(f.database.db, request.changeSet, { now })
    const current = { ...request, asOf: plan.asOf, confirmedPlanFingerprint: plan.planFingerprint }
    await expect(apply(current, 'expired', { now })).rejects.toMatchObject({ code: 'ledger-exchange-backup-stale' })
    const backup = verifyCopy(f.database.db, saved, now())
    expect(backup.proof).not.toBe(request.backup.proof)
    expect((await apply({ ...current, backup }, 'renewed', { now })).status).toBe('applied')
  })

  it('rejects raw-only drift between simulation and live write and on re-verification', async () => {
    const { f, snapshot, request, apply, saved } = setup()
    const writer = f.database.openConnection()
    await expect(apply(request, 'hidden', { async checkBeforeWrite() {
      writer.prepare('UPDATE ledger_accounts SET card_number=? WHERE id=?').run('changed', f.bank.id)
    } })).rejects.toMatchObject({ code: 'ledger-exchange-backup-stale' })
    expect(f.read()).toEqual(snapshot)
    expect(() => verifyCopy(f.database.db, saved, NOW)).toThrow(/does not match/)
    expect(f.database.db.inTransaction).toBe(false)
  })

  it.each([
    ['preview', 'ledger-exchange-preview-expired'], ['proof', 'ledger-exchange-backup-stale'],
    ['session', 'ledger-exchange-instance-changed'],
  ])('rolls back both writes and receipt if %s expires during receipt verification', async (kind, code) => {
    const { f, request, apply, saved } = setup()
    const asOf = kind === 'proof' ? NOW + 30_000 : NOW
    const plan = createLedgerImportPlan(f.database.db, request.changeSet, { now: () => asOf })
    const confirmed = { ...request, asOf: plan.asOf, confirmedPlanFingerprint: plan.planFingerprint,
      backup: kind === 'preview' ? verifyCopy(f.database.db, saved, NOW + 30_000) : request.backup }
    let verified = false
    await expect(apply(confirmed, 'last-check', {
      observe(stage) { if (stage === 'receiptCompare') verified = true },
      now: () => verified && kind !== 'session' ? NOW + LEDGER_IMPORT_CONFIRMATION_MS : NOW + 60_000,
      checkInstance() { if (verified && kind === 'session') throw new LedgerError('ledger-exchange-instance-changed', 409, 'revoked') },
    })).rejects.toMatchObject({ code })
    expect(verified).toBe(true)
    expect(f.database.db.serialize().equals(saved)).toBe(true)
    expect((await apply(request, 'last-check')).status).toBe('applied')
  })

  it.each([
    ['equivalent deduction JSON', `AFTER UPDATE OF income_deductions_json ON ledger_transactions
      WHEN substr(NEW.income_deductions_json,1,1)='[' BEGIN
        UPDATE ledger_transactions SET income_deductions_json=' '||NEW.income_deductions_json WHERE id=NEW.id; END`],
    ['receipt side effect', `AFTER INSERT ON ledger_idempotency BEGIN UPDATE ledger_accounts SET card_number='unexpected'; END`],
    ['sequence drift', `AFTER INSERT ON ledger_idempotency BEGIN UPDATE sqlite_sequence SET seq=seq+1 WHERE name='ledger_ai_changes'; END`],
  ])('detects %s without a main-schema change', async (_, trigger) => {
    const { f, apply, saved } = setup()
    f.database.db.exec('CREATE TEMP TRIGGER fault ' + trigger)
    await expect(apply()).rejects.toMatchObject({ code: 'ledger-exchange-invariant' })
    expect(f.database.db.serialize().equals(saved)).toBe(true)
  })

  it('resolves a failure immediately after COMMIT from the durable receipt', async () => {
    const { f, request, apply } = setup()
    let interrupted = false
    const receipt = await apply(request, 'lost', {
      observe(stage) {
        if (stage === 'writeCommit') { interrupted = true; throw new Error('post-commit interruption') }
      },
    })
    expect(interrupted).toBe(true)
    expect(receipt.resultFingerprint).toBe(f.read().fingerprint)
    expect(await apply(request, 'lost')).toEqual(receipt)
  })

  it('refuses a well-shaped receipt that does not describe the confirmed plan', async () => {
    const { f, apply } = setup()
    await apply()
    f.database.db.prepare("UPDATE ledger_idempotency SET response_body_json=json_set(response_body_json,'$.planFingerprint',?) WHERE idempotency_key='apply-1'")
      .run('0'.repeat(64))
    const digest = ledgerImportAuthorityDigest(f.database.db)
    await expect(apply()).rejects.toMatchObject({ code: 'ledger-exchange-invariant' })
    expect(ledgerImportAuthorityDigest(f.database.db)).toBe(digest)
  })

  it('closes every private clone before the final read, releases admission and skips work for replay', async () => {
    const { f, request, apply, saved } = setup()
    const close = vi.spyOn(Database.prototype, 'close')
    try {
      for (let i = 0; i < 3; i++) {
        const abort = new AbortController()
        await expect(apply(request, 'retry', { signal: abort.signal,
          observe(stage) { if (stage === 'rawBefore') abort.abort() },
        })).rejects.toMatchObject({ code: 'ledger-exchange-cancelled' })
        await expect(apply({ ...request, confirmedPlanFingerprint: '0'.repeat(64) }, 'retry'))
          .rejects.toMatchObject({ code: 'ledger-exchange-confirmation-mismatch' })
        expect(close).toHaveBeenCalledTimes(2 * (i + 1))
        expect(f.database.db.inTransaction).toBe(false)
        expect(f.database.db.serialize().equals(saved)).toBe(true)
      }
      const stages: string[] = []
      const observe = (stage: string) => {
        stages.push(stage)
        if (stage === 'finalSnapshotRead') expect(close).toHaveBeenCalledTimes(7)
      }
      const result = await apply(request, 'retry', { observe })
      expect(stages.filter(s => ['snapshotRead', 'rawBefore', 'writeSnapshotRead', 'proofHmac', 'receiptCompare'].includes(s)))
        .toEqual(['snapshotRead', 'rawBefore', 'writeSnapshotRead', 'rawBefore', 'proofHmac', 'receiptCompare'])
      stages.length = 0
      expect(await apply(request, 'retry', { observe })).toEqual(result)
      expect(stages).toEqual([])
      for (const clone of close.mock.contexts) expect(clone).toMatchObject({ open: false })
    } finally { close.mockRestore() }
  })

  it('applies category renames, mappings, archived account text and no-op together', async () => {
    const { f, snapshot, apply } = setup(f => {
      const target = f.category('目标分类')
      const another = f.category('另一来源')
      f.transaction('another-expense', { type: 'expense', accountId: f.bank.id, categoryId: another.id, amountMinor: 123 })
      return { changes: [
        { kind: 'category', id: target.id, expectedVersion: target.version, name: '重命名分类' },
        edit(f.transfer, { payee: '归档账户转账' }),
        edit(f.income, { payee: f.income.type === 'income' ? f.income.payee : '' }),
        edit(f.expense, { location: '新地点', note: '新备注' }),
      ], categoryMappings: [{ fromCategoryId: f.food.id, toCategoryId: target.id }, { fromCategoryId: another.id, toCategoryId: target.id }] }
    })
    const result = await apply()
    expect(result.changed).toMatchObject({ categories: 1, mappings: 2, noOps: 1, logicalTransactions: 4 })
    const after = f.read()
    expect(after.state.transactions.find(row => row.id === f.income.id)).toEqual(snapshot.state.transactions.find(row => row.id === f.income.id))
    expect(after.state.transactions.find(row => row.id === f.deleted.id)).toEqual(snapshot.state.transactions.find(row => row.id === f.deleted.id))
    expect(() => assertLedgerExchangeFinancialFactsUnchanged(snapshot, after)).not.toThrow()
  })

  it.each([
    ['bad plan', 'ledger-exchange-confirmation-mismatch'], ['bad changes', 'ledger-exchange-confirmation-mismatch'],
    ['different owner', 'ledger-exchange-backup-stale'], ['expired preview', 'ledger-exchange-preview-expired'],
    ['future preview', 'ledger-exchange-preview-expired'], ['bad backup', 'ledger-exchange-backup-stale'],
    ['expired backup', 'ledger-exchange-backup-stale'], ['new hidden card number', 'ledger-exchange-backup-stale'],
    ['changed schema', 'ledger-exchange-backup-stale'], ['changed budget', 'ledger-exchange-baseline-stale'],
    ['changed project link', 'ledger-exchange-baseline-stale'], ['different source', 'ledger-exchange-source-mismatch'],
  ] as const)('rejects %s without modifying Ledger', async (kind, code) => {
    const { f, request, apply, options } = setup()
    const input = structuredClone(request)
    const extra: Partial<ApplyOptions> = {}
    if (kind === 'bad plan') input.confirmedPlanFingerprint = '0'.repeat(64)
    if (kind === 'bad changes') input.confirmedChangeSetFingerprint = '0'.repeat(64)
    if (kind === 'different owner') extra.owner = { ...options.owner, session: 10 }
    if (kind === 'expired preview') extra.now = () => NOW + 900001
    if (kind === 'future preview') input.asOf = new Date(NOW + 5000).toISOString()
    if (kind === 'bad backup') input.backup = { ...input.backup, proof: '0'.repeat(64) }
    if (kind === 'expired backup') input.backup = { ...input.backup, expiresAt: NOW }
    if (kind === 'new hidden card number') f.database.db.prepare('UPDATE ledger_accounts SET card_number=? WHERE id=?').run('new-private-card', f.bank.id)
    if (kind === 'changed schema') f.database.db.exec('CREATE TRIGGER schema_drift AFTER UPDATE ON ledger_accounts BEGIN SELECT 1; END')
    if (kind === 'changed budget') f.database.db.exec('UPDATE ledger_budget_amounts SET amount_minor=amount_minor+1')
    if (kind === 'changed project link') f.database.db.exec("DELETE FROM project_references WHERE kind='ledger'")
    if (kind === 'different source') input.changeSet = { ...input.changeSet, baseline: { ...input.changeSet.baseline, sourceLedgerId: '0'.repeat(64) } }
    const before = f.database.db.serialize()
    await expect(apply(input, 'apply-1', extra)).rejects.toMatchObject({ code })
    expect(f.database.db.serialize().equals(before)).toBe(true)
  })

  it.each([
    ['blocked update', "CREATE TRIGGER fault BEFORE UPDATE ON ledger_transactions BEGIN SELECT RAISE(ABORT,'fixture failure'); END"],
    ['hidden field', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions BEGIN UPDATE ledger_accounts SET card_number='bad' WHERE id=NEW.account_id; END"],
    ['journal', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions BEGIN INSERT INTO ledger_ai_changes(entity,entity_id) VALUES('transaction',NEW.id); END"],
    ['receipt', "CREATE TRIGGER fault BEFORE INSERT ON ledger_idempotency WHEN NEW.operation_scope='POST:/api/ledger/exchange-apply' BEGIN SELECT RAISE(ABORT,'fixture receipt failure'); END"],
    ['first write', "CREATE TRIGGER fault BEFORE UPDATE ON ledger_accounts BEGIN SELECT RAISE(ABORT,'fixture first failure'); END"],
    ['amount', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions BEGIN UPDATE ledger_transactions SET amount_minor=amount_minor+1 WHERE id=NEW.id; END"],
    ['offsetting amounts', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions WHEN NEW.type='expense' BEGIN UPDATE ledger_transactions SET amount_minor=amount_minor+1 WHERE id=NEW.id; UPDATE ledger_transactions SET amount_minor=amount_minor-1 WHERE id=(SELECT id FROM ledger_transactions WHERE type='expense' AND id<>NEW.id AND deleted_at IS NULL AND group_id IS NULL LIMIT 1); END"],
    ['business date', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions BEGIN UPDATE ledger_transactions SET occurred_at=occurred_at-86400000 WHERE id=NEW.id; END"],
    ['account link', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions WHEN NEW.type='expense' BEGIN UPDATE ledger_transactions SET account_id=(SELECT id FROM ledger_accounts WHERE id<>NEW.account_id AND archived_at IS NULL LIMIT 1) WHERE id=NEW.id; END"],
    ['extra version', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions BEGIN UPDATE ledger_transactions SET version=version+1 WHERE id=NEW.id; END"],
    ['project links', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions BEGIN DELETE FROM project_references WHERE kind='ledger'; END"],
    ['recovery batch', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions BEGIN UPDATE ledger_transaction_deletion_batches SET deleted_at=deleted_at+1; END"],
    ['deduction amount', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions WHEN NEW.income_deductions_json IS NOT NULL BEGIN UPDATE ledger_transactions SET income_deductions_json=json_set(income_deductions_json,'$[0].amountMinor',1) WHERE id=NEW.id; END"],
    ['companion', "CREATE TRIGGER fault AFTER UPDATE ON ledger_transactions WHEN NEW.type='transfer' BEGIN UPDATE ledger_transactions SET payee='unauthorized' WHERE group_id=NEW.group_id AND type<>'transfer'; END"],
  ])('rolls back live changes and receipts after simulated %s failure', async (_name, sql) => {
    const { f, request, apply } = setup()
    const digest = ledgerImportAuthorityDigest(f.database.db)
    let installed = false, executed = false
    await expect(apply(request, 'apply-1', { observe: stage => {
      if (stage === 'rawBefore' && f.database.db.inTransaction && !installed) {
        installed = true
        f.database.db.exec(sql)
      }
      if (stage === 'serviceSimulationWall' && f.database.db.inTransaction && installed) executed = true
    } })).rejects.toBeInstanceOf(Error)
    expect(installed).toBe(true)
    expect(executed).toBe(true)
    expect(ledgerImportAuthorityDigest(f.database.db)).toBe(digest)
    f.database.db.exec('DROP TRIGGER IF EXISTS fault')
    expect((await apply()).status).toBe('applied')
  })

  it('rejects a concurrent writer between preview and the IMMEDIATE transaction', async () => {
    const { f, request, apply } = setup()
    const another = f.database.openConnection()
    let newFingerprint = ''
    await expect(apply(request, 'apply-1', { observe: stage => {
      if (stage === 'finalSnapshotRead' && !newFingerprint) {
        createLedgerService(another, undefined, { now: () => NOW + 1000 }).patchTransaction(f.expense.id, { expectedVersion: f.expense.version, note: 'other writer' })
        newFingerprint = createLedgerExchangeSnapshot(another).fingerprint
      }
    } })).rejects.toMatchObject({ code: 'ledger-exchange-baseline-stale' })
    expect(f.read().fingerprint).toBe(newFingerprint)
    expect(f.database.db.prepare("SELECT COUNT(*) FROM ledger_idempotency WHERE operation_scope='POST:/api/ledger/exchange-apply'").pluck().get()).toBe(0)
  })

  it('rejects simultaneous apply and preview admission; a successful retry replays', async () => {
    const { f, request, apply } = setup()
    const pending = apply()
    await expect(apply(request, 'concurrent')).rejects.toMatchObject({ code: 'ledger-write-busy' })
    await expect(previewLedgerImport(f.database.db, request.changeSet, signal)).rejects.toMatchObject({ code: 'ledger-write-busy' })
    const result = await pending
    expect(await apply()).toEqual(result)
  })

  it('rejects a no-op confirmation without a receipt, version or revision change', async () => {
    const { f, request, apply } = setup()
    const changeSet: LedgerExchangeChangeSet = { ...request.changeSet, changes: [
      { kind: 'account', id: f.bank.id, expectedVersion: f.bank.version, name: f.bank.name },
    ] }
    const plan = createLedgerImportPlan(f.database.db, changeSet, { now: () => NOW })
    const before = ledgerImportAuthorityDigest(f.database.db)
    await expect(apply({ ...request, changeSet, confirmedChangeSetFingerprint: plan.changeSetFingerprint,
      confirmedPlanFingerprint: plan.planFingerprint })).rejects.toMatchObject({ code: 'ledger-exchange-no-changes' })
    expect(ledgerImportAuthorityDigest(f.database.db)).toBe(before)
  })

  it('rejects a preview across midnight even within the freshness window', async () => {
    const { f, request, apply } = setup()
    const asOf = Date.parse('2026-12-25T15:59:00.000Z')
    const plan = createLedgerImportPlan(f.database.db, request.changeSet, { now: () => asOf })
    const before = ledgerImportAuthorityDigest(f.database.db)
    await expect(apply({ ...request, asOf: plan.asOf, confirmedPlanFingerprint: plan.planFingerprint },
      'midnight', { now: () => asOf + 120000 })).rejects.toMatchObject({ code: 'ledger-exchange-preview-expired' })
    expect(ledgerImportAuthorityDigest(f.database.db)).toBe(before)
  })

  it('rejects instance replacement before the real write transaction', async () => {
    const { f, request, apply } = setup()
    const before = ledgerImportAuthorityDigest(f.database.db)
    let changed = false
    await expect(apply(request, 'instance-changed', { observe: stage => { if (stage === 'finalSnapshotRead') changed = true },
      checkInstance: () => { if (changed) throw new Error('instance replaced') } })).rejects.toThrow('instance replaced')
    expect(ledgerImportAuthorityDigest(f.database.db)).toBe(before)
  })

  it.each(['before-commit', 'after-commit'] as const)('recovers from abrupt child-process exit %s', async crash => {
    const { f, request, options } = setup()
    const initial = ledgerImportAuthorityDigest(f.database.db)
    const requestPath = path.join(path.dirname(f.database.path), 'synthetic-apply-request.json')
    const script = `
      import Database from 'better-sqlite3';
      import { writeFileSync } from 'node:fs';
      import { applyLedgerImport, issueLedgerBackupProof } from ${JSON.stringify(new URL('./importApply.ts', import.meta.url).href)};
      const db=new Database(${JSON.stringify(f.database.path)});
      db.pragma('foreign_keys=ON');
      const bytes=db.serialize();bytes[18]=1;bytes[19]=1;
      const copy=new Database(bytes);
      const owner=${JSON.stringify(owner)};
      const backup=issueLedgerBackupProof(db,copy,owner,${JSON.stringify(backupId)},${NOW});
      copy.close();
      const request={...${JSON.stringify(request)},backup};
      writeFileSync(${JSON.stringify(requestPath)},JSON.stringify(request),{mode:0o600});
      await applyLedgerImport(db,request,'crash-key',{owner,signal:new AbortController().signal,checkInstance(){},now:()=>${NOW+1000},
        observe(stage){if(${JSON.stringify(crash)}==='before-commit' && stage==='serviceSimulationWall' && db.inTransaction)process.exit(73)}});
      process.exit(74);
    `
    let status: number | undefined
    try { execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script], { stdio: 'pipe' }) }
    catch (error) { status = (error as { status?: number }).status }
    expect(status).toBe(crash === 'before-commit' ? 73 : 74)
    const originalRequest = parseLedgerImportApply(JSON.parse(readFileSync(requestPath, 'utf8')))
    if (crash === 'before-commit') {
      expect(ledgerImportAuthorityDigest(f.database.db)).toBe(initial)
      expect(f.database.db.prepare("SELECT count(*) FROM ledger_idempotency WHERE operation_scope='POST:/api/ledger/exchange-apply'").pluck().get()).toBe(0)
      // The lost child key cannot authenticate a new write; the same saved
      // baseline may be reverified by the current process.
      expect((await applyLedgerImport(f.database.db, request, 'crash-key', options)).status).toBe('applied')
    } else {
      const committed = f.read().fingerprint
      const result = await applyLedgerImport(f.database.db, originalRequest, 'crash-key', options)
      expect(result.resultFingerprint).toBe(committed)
      expect(f.read().fingerprint).toBe(committed)
      expect(f.database.db.prepare("SELECT count(*) FROM ledger_idempotency WHERE operation_scope='POST:/api/ledger/exchange-apply'").pluck().get()).toBe(1)
    }
  })

  function bodyRequest(body: RequestInit['body'], length?: number) {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    if (length !== undefined) headers.set('Content-Length', String(length))
    return new Request('http://localhost', { method: 'POST', body, headers, duplex: 'half' } as RequestInit)
  }

  it('previews and applies a full 2 MiB change set with UTF-8, escapes, deductions and 100 mappings', async () => {
    const f = fixture()
    const db = f.database.db
    const account = f.account('测试')
    const target = f.category('目标')
    const sources = Array.from({ length: 100 }, (_, i) => f.category('来源' + i))
    const income = f.category('收入', 'income')
    db.transaction(() => {
      for (let i = 0; i < 1000; i++) f.repository.insertTransaction({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-' + String(i).padStart(12, '0'),
        ...(i === 0 ? { type: 'income' as const, categoryId: income.id, deductions: [{ id: 'tax', name: '税', amountMinor: 100 }] }
          : { type: 'expense' as const, categoryId: sources[i % 100].id }),
        accountId: account.id, amountMinor: 250, occurredAt: NOW, location: '', payee: '', note: '',
        version: 1, deletedAt: null, createdAt: NOW, updatedAt: NOW,
      })
    })()
    const before = f.read()
    const changes = before.state.transactions.map(row => ({
      kind: 'transaction' as const, id: row.id, expectedVersion: row.version,
      fields: { note: '行\n"\\', ...(row.type === 'income' ? { deductionNames: [{ id: 'tax', name: '个税' }] } : {}) },
    }))
    const proposal: LedgerExchangeChangeSet = {
      format: 'nuvyn-ledger-changeset', version: 1, changes,
      baseline: { sourceLedgerId: before.state.sourceLedgerId, fingerprint: before.fingerprint },
      categoryMappings: sources.map(row => ({ fromCategoryId: row.id, toCategoryId: target.id })),
    }
    const limit = LEDGER_IMPORT_LIMITS.bytes
    let remaining = limit - Buffer.byteLength(JSON.stringify(proposal))
    for (const [i, row] of changes.entries()) {
      const bytes = Math.floor(remaining / (changes.length - i))
      row.fields.note += '中'.repeat(Math.floor(bytes / 3)) + 'X'.repeat(bytes % 3)
      remaining -= bytes
    }
    const source = JSON.stringify(proposal)
    expect(Buffer.byteLength(source)).toBe(2 * 1024 * 1024)
    expect(Buffer.byteLength(canonicalExchangeJson(proposal))).toBe(limit)
    const changeSet = await readLedgerImportChanges(bodyRequest(source, limit))
    const now = () => NOW
    const saved = db.serialize()
    const { plan } = await previewLedgerImport(db, changeSet, signal, { now })
    expect(plan.reconciliation.equal).toBe(true)
    expect(db.serialize().equals(saved)).toBe(true)
    const backup = verifyCopy(db, saved, NOW)
    const input = { changeSet, confirmed: true, confirmedChangeSetFingerprint: plan.changeSetFingerprint,
      confirmedPlanFingerprint: plan.planFingerprint, asOf: plan.asOf, backup }
    const body = JSON.stringify(input)
    expect(Buffer.byteLength(body)).toBe(limit + 420)
    expect(LEDGER_APPLY_BYTES).toBe(limit + 423)
    const tooLarge = { code: 'ledger-exchange-limit', status: 413, details: { field: 'bytes' } }
    await expect(readLedgerImportChanges(bodyRequest(source + ' '))).rejects.toMatchObject(tooLarge)
    // Fits the outer limit. Only whitespace *inside* the change set puts it over.
    await expect(readLedgerApply(bodyRequest(body.replace('"changeSet":{', '"changeSet":{ ')))).rejects.toMatchObject(tooLarge)
    const max = JSON.stringify({ ...input, backup: { ...backup, expiresAt: Number.MAX_SAFE_INTEGER } })
    expect(Buffer.byteLength(max)).toBe(LEDGER_APPLY_BYTES)
    expect((await readLedgerApply(bodyRequest(max))).backup.expiresAt).toBe(Number.MAX_SAFE_INTEGER)
    const accepted = await readLedgerApply(bodyRequest(body + ' \r\n', LEDGER_APPLY_BYTES))
    const result = await applyLedgerImport(db, accepted, 'capacity', { owner, signal, now, checkInstance() {} })
    expect(result.changed).toMatchObject({ logicalTransactions: 1000, mappings: 100 })
    expect(result.reconciliationPassed).toBe(true)
    assertLedgerExchangeFinancialFactsUnchanged(before, f.read())
    const oversized = JSON.parse(source.replace('中', '中X'))
    expect(() => parseLedgerImportApply({ ...input, changeSet: oversized })).toThrow(/limit/)
  })

  it('rejects overlong headers and actual streamed overflow and cancels the reader', async () => {
    const tooLarge = { status: 413, code: 'ledger-exchange-limit' }
    await expect(readLedgerApply(bodyRequest('{}', LEDGER_APPLY_BYTES + 1))).rejects.toMatchObject(tooLarge)
    const cancel = vi.fn()
    const chunks = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array(LEDGER_APPLY_BYTES)); c.enqueue(new Uint8Array(1)) }, cancel,
    })
    await expect(readLedgerApply(bodyRequest(chunks, 2))).rejects.toMatchObject(tooLarge)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('enforces envelope field limits, depth, safe keys, UTF-8 and exact integer grammar', async () => {
    const { request } = setup()
    const text = JSON.stringify(request)
    for (const bad of [
      text.replace(request.backup.proof, request.backup.proof + 'a'),
      text.replace(backupId, backupId + '0'),
      text.replace(request.confirmedPlanFingerprint, request.confirmedPlanFingerprint + '0'),
      text.replace(request.asOf, request.asOf + 'Z'),
      text.replace(String(request.backup.expiresAt), '9007199254740992'),
      text.replace('"version":1', '"version":1.0'),
      text.replace('"confirmed":', '"conf\\u0069rmed":true,"confirmed":'),
      text.replace('"backup":{', '"backup":{"__proto__":0,'),
      new Uint8Array([0xc3, 0x28]),
    ]) await expect(readLedgerApply(bodyRequest(bad))).rejects.toMatchObject({ status: 400 })
    await expect(readLedgerApply(bodyRequest('['.repeat(18) + ']'.repeat(18)))).rejects.toMatchObject({ status: 413, details: { field: 'depth' } })
  })

  it('rejects more than 10,000 retained transactions in both live preflight and backup verification', async () => {
    const { f, request, apply, saved } = setup()
    const db = f.database.db
    const original = f.repository.getTransaction(f.expense.id)!
    const count = f.read().state.transactions.length
    db.transaction(() => {
      for (let i = count; i <= LEDGER_IMPORT_LIMITS.transactions; i++)
        f.repository.insertTransaction({ ...original, id: 'retained-' + i })
    })()
    const limit = { status: 413, details: { field: 'transactions' } }
    await expect(apply(request)).rejects.toMatchObject(limit)
    expect(() => verifyCopy(db, saved, NOW)).toThrow(expect.objectContaining(limit))
    expect(() => verifyCopy(db, db.serialize(), NOW)).toThrow(expect.objectContaining(limit))
    expect(db.inTransaction).toBe(false)
  })

  it('rejects unknown and duplicate request fields before execution', async () => {
    const { request } = setup()
    expect(() => parseLedgerImportApply({ ...request, executionOrder: [] })).toThrow()
    const json = JSON.stringify(request).replace('"confirmed":true', '"confirmed":false,"confirmed":true')
    await expect(readLedgerApply(new Request('https://example.invalid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json }))).rejects.toThrow()
  })
})
