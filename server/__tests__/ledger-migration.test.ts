import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { applyMigrations, LATEST_SCHEMA_VERSION } from '../db.js'
import { LEDGER_BUILTIN_CATEGORY_ICONS_V3, LEDGER_BUILTIN_CATEGORY_ICONS_V72 } from '../../shared/ledgerProtocol.js'
import { checkDatabase } from '../migration/database.js'
import { createLedgerService } from '../ledger/service.js'

const DEFAULT_LEDGER_CATEGORIES_V2 = (['income', 'expense'] as const).flatMap(kind => LEDGER_BUILTIN_CATEGORY_ICONS_V3
  .filter(entry => entry.kind === kind && !('introducedIn' in entry))
  .map((entry, i) => ({ kind, name: entry.name, icon: entry.id, sortOrder: i + 1, systemKey: 'systemKey' in entry ? entry.systemKey : undefined })))

const databases: Database.Database[] = []

function freshDb(): Database.Database {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  databases.push(db)
  return db
}

function insertAccount(db: Database.Database, id: string, nature = 'asset'): void {
  db.prepare(`
    INSERT INTO ledger_accounts (
      id, name, type, nature, opening_balance_minor, opening_date, currency,
      note, archived_at, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)
  `).run(id, `Account ${id}`, nature === 'asset' ? 'bank' : 'loan', nature, 0, '2026-01-01', 'CNY', '', 1_000, 1_000)
}

function insertCategory(db: Database.Database, id: string, kind = 'expense'): void {
  db.prepare(`
    INSERT INTO ledger_categories (
      id, kind, name, normalized_name, archived_at, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, NULL, 1, ?, ?)
  `).run(id, kind, `Category ${id}`, `category ${id}`, 1_000, 1_000)
}

function insertIncome(
  db: Database.Database,
  id: string,
  accountId: string,
  categoryId: string,
  overrides: Record<string, unknown> = {},
): void {
  const values = {
    type: 'income',
    amountMinor: 100,
    groupId: null,
    accountId,
    fromAccountId: null,
    toAccountId: null,
    categoryId,
    occurredAt: 2_000,
    payee: '',
    note: '',
    calculated: null,
    target: null,
    deletedAt: null,
    version: 1,
    createdAt: 2_000,
    updatedAt: 2_000,
    ...overrides,
  }
  db.prepare(`
    INSERT INTO ledger_transactions (
      id, type, group_id, amount_minor, account_id, from_account_id, to_account_id,
      category_id, occurred_at, payee, note,
      adjustment_calculated_balance_minor, adjustment_target_balance_minor,
      deleted_at, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    values.type,
    values.groupId,
    values.amountMinor,
    values.accountId,
    values.fromAccountId,
    values.toAccountId,
    values.categoryId,
    values.occurredAt,
    values.payee,
    values.note,
    values.calculated,
    values.target,
    values.deletedAt,
    values.version,
    values.createdAt,
    values.updatedAt,
  )
}

function insertGroupedIncome(
  db: Database.Database,
  id: string,
  groupId: string,
  accountId: string,
  categoryId: string,
): void {
  insertIncome(db, id, accountId, categoryId, { groupId, amountMinor: 1 })
}

function insertTransfer(
  db: Database.Database,
  id: string,
  fromAccountId: string,
  toAccountId: string,
  overrides: Record<string, unknown> = {},
): void {
  const values = {
    amountMinor: 100,
    transferKind: 'general',
    groupId: null,
    categoryId: null,
    payee: '',
    ...overrides,
  }
  db.prepare(`
    INSERT INTO ledger_transactions (
      id, type, transfer_kind, group_id, amount_minor, account_id, from_account_id, to_account_id,
      category_id, occurred_at, payee, note,
      adjustment_calculated_balance_minor, adjustment_target_balance_minor,
      deleted_at, version, created_at, updated_at
    ) VALUES (?, 'transfer', ?, ?, ?, NULL, ?, ?, ?, 2_000, ?, '', NULL, NULL, NULL, 1, 2_000, 2_000)
  `).run(id, values.transferKind, values.groupId, values.amountMinor, fromAccountId, toAccountId, values.categoryId, values.payee)
}

function insertGroupedExpense(
  db: Database.Database,
  id: string,
  groupId: string,
  accountId: string,
  categoryId: string,
  payee = '',
  version = 1,
): void {
  db.prepare(`
    INSERT INTO ledger_transactions (
      id, type, group_id, amount_minor, account_id, from_account_id, to_account_id,
      category_id, occurred_at, payee, note,
      adjustment_calculated_balance_minor, adjustment_target_balance_minor,
      deleted_at, version, created_at, updated_at
    ) VALUES (?, 'expense', ?, 100, ?, NULL, NULL, ?, 2_000, ?, '', NULL, NULL, NULL, ?, 2_000, 2_000)
  `).run(id, groupId, accountId, categoryId, payee, version)
}

function insertAdjustment(
  db: Database.Database,
  id: string,
  accountId: string,
  calculated: number,
  target: number,
  overrides: Record<string, unknown> = {},
): void {
  const values = {
    amountMinor: target - calculated,
    payee: '',
    ...overrides,
  }
  db.prepare(`
    INSERT INTO ledger_transactions (
      id, type, amount_minor, account_id, from_account_id, to_account_id,
      category_id, occurred_at, payee, note,
      adjustment_calculated_balance_minor, adjustment_target_balance_minor,
      deleted_at, version, created_at, updated_at
    ) VALUES (?, 'adjustment', ?, ?, NULL, NULL, NULL, 2_000, ?, '', ?, ?, NULL, 1, 2_000, 2_000)
  `).run(id, values.amountMinor, accountId, values.payee, calculated, target)
}

afterEach(() => {
  for (const db of databases.splice(0)) {
    if (db.open) db.close()
  }
})

it('upgrades v16 without generating or replacing bank card numbers', () => {
  const db = freshDb()
  applyMigrations(db, 16)
  insertAccount(db, 'empty')
  insertAccount(db, 'existing')
  db.prepare("UPDATE ledger_accounts SET card_number = '6222123456789012' WHERE id = 'existing'").run()
  applyMigrations(db)
  expect(db.prepare('SELECT card_number FROM ledger_accounts ORDER BY id').pluck().all()).toEqual(['', '6222123456789012'])
})

describe('Ledger 0013 foundation migration', () => {
  it('creates the five schema-only Ledger tables and records the latest version', () => {
    const db = freshDb()
    applyMigrations(db)

    expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(LATEST_SCHEMA_VERSION)
    const tables = (db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).all() as Array<{ name: string }>).map((row) => row.name)
    expect(tables).toEqual(expect.arrayContaining([
      'ledger_settings',
      'ledger_accounts',
      'ledger_categories',
      'ledger_transactions',
      'ledger_idempotency',
      'ledger_transaction_statistics_exclusions',
      'ledger_ai_changes',
    ]))
    expect(db.prepare('SELECT COUNT(*) AS count FROM ledger_settings').get()).toEqual({ count: 0 })
    expect(db.prepare('SELECT COUNT(*) AS count FROM ledger_categories').get()).toEqual({ count: 0 })
    expect((db.prepare("PRAGMA table_info('ledger_transactions')").all() as Array<{ name: string }>).map((column) => column.name)).toContain('location')
    expect((db.prepare("PRAGMA table_info('ledger_transactions')").all() as Array<{ name: string }>).map((column) => column.name)).toContain('transfer_kind')
    expect((db.prepare("PRAGMA table_info('ledger_categories')").all() as Array<{ name: string }>).map((column) => column.name)).toContain('is_default')
    expect((db.prepare("PRAGMA table_info('ledger_categories')").all() as Array<{ name: string }>).map((column) => column.name)).toContain('sort_order')
    expect(tables.some((name) => /ledger_(monthly|balance|summary|cache)/.test(name))).toBe(false)
  })

  it('upgrades v51 repayment bundles to v52 without changing existing data and permits linked rebates', () => {
    const db = freshDb()
    applyMigrations(db, 51)
    insertAccount(db, 'rebate-source')
    insertAccount(db, 'rebate-liability', 'liability')
    insertCategory(db, 'rebate-interest-category')
    insertCategory(db, 'rebate-income-category', 'income')
    insertTransfer(db, 'legacy-repayment', 'rebate-source', 'rebate-liability', {
      transferKind: 'repayment',
      groupId: 'legacy-repayment-group',
      amountMinor: 180_000,
    })
    insertGroupedExpense(
      db,
      'legacy-repayment-interest',
      'legacy-repayment-group',
      'rebate-source',
      'rebate-interest-category',
    )
    const before = db.prepare(`
      SELECT id, type, group_id, amount_minor, account_id, from_account_id,
             to_account_id, category_id, payee, note, deleted_at, version,
             created_at, updated_at
      FROM ledger_transactions
      ORDER BY id
    `).all()

    applyMigrations(db)

    expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version)
      .toBe(LATEST_SCHEMA_VERSION)
    expect(db.prepare(`
      SELECT id, type, group_id, amount_minor, account_id, from_account_id,
             to_account_id, category_id, payee, note, deleted_at, version,
             created_at, updated_at
      FROM ledger_transactions
      ORDER BY id
    `).all()).toEqual(before)

    insertGroupedIncome(
      db,
      'repayment-rebate',
      'legacy-repayment-group',
      'rebate-source',
      'rebate-income-category',
    )
    expect(() => insertGroupedIncome(
      db,
      'orphan-rebate',
      'missing-repayment-group',
      'rebate-source',
      'rebate-income-category',
    )).toThrow(/invalid ledger transaction group fields/)

    const transactionsBeforeRepeat = db.prepare(`
      SELECT id, type, group_id, amount_minor, account_id, category_id
      FROM ledger_transactions
      ORDER BY id
    `).all()
    applyMigrations(db)
    expect(db.prepare(`
      SELECT id, type, group_id, amount_minor, account_id, category_id
      FROM ledger_transactions
      ORDER BY id
    `).all()).toEqual(transactionsBeforeRepeat)
    expect(db.pragma('foreign_key_check')).toEqual([])
  })

  it('upgrades a schema through version 12 and is idempotent on repeat application', () => {
    const db = freshDb()
    applyMigrations(db, 12)

    applyMigrations(db)
    const firstTableCount = (db.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'",
    ).get() as { count: number }).count
    applyMigrations(db)

    expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(LATEST_SCHEMA_VERSION)
    expect((db.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'",
    ).get() as { count: number }).count).toBe(firstTableCount)
  })

  it('adds the statistics sidecar without changing existing transactions or weakening its FK', () => {
    const db = freshDb()
    applyMigrations(db, 34)
    insertAccount(db, 'statistics-migration-account')
    insertCategory(db, 'statistics-migration-category')
    insertIncome(
      db,
      'statistics-migration-transaction',
      'statistics-migration-account',
      'statistics-migration-category',
      { amountMinor: 321, payee: 'preserve me' },
    )
    const before = db.prepare(`
      SELECT id, type, amount_minor, account_id, category_id, payee,
             occurred_at, note, deleted_at, version, created_at, updated_at
      FROM ledger_transactions
      WHERE id = 'statistics-migration-transaction'
    `).get()

    applyMigrations(db)

    expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(LATEST_SCHEMA_VERSION)
    expect(db.prepare(`
      SELECT id, type, amount_minor, account_id, category_id, payee,
             occurred_at, note, deleted_at, version, created_at, updated_at
      FROM ledger_transactions
      WHERE id = 'statistics-migration-transaction'
    `).get()).toEqual(before)
    expect(db.prepare('SELECT COUNT(*) AS count FROM ledger_transaction_statistics_exclusions').get())
      .toEqual({ count: 0 })
    expect(() => db.prepare(`
      INSERT INTO ledger_transaction_statistics_exclusions (transaction_id, excluded_at)
      VALUES ('missing-transaction', 4_000)
    `).run()).toThrow()
  })

  it('restores legacy archived categories that already have transaction history', () => {
    const db = freshDb()
    applyMigrations(db, 24)
    insertAccount(db, 'legacy-category-account')
    insertCategory(db, 'legacy-used-category')
    insertCategory(db, 'legacy-unused-category')
    db.prepare(`
      UPDATE ledger_categories
      SET archived_at = 3_000
      WHERE id IN ('legacy-used-category', 'legacy-unused-category')
    `).run()
    insertIncome(db, 'legacy-category-transaction', 'legacy-category-account', 'legacy-used-category')

    applyMigrations(db)

    expect(db.prepare(`
      SELECT archived_at AS archivedAt, version, updated_at AS updatedAt
      FROM ledger_categories
      WHERE id = 'legacy-used-category'
    `).get()).toEqual({ archivedAt: null, version: 2, updatedAt: 3_000 })
    expect(db.prepare(`
      SELECT archived_at AS archivedAt, version
      FROM ledger_categories
      WHERE id = 'legacy-unused-category'
    `).get()).toEqual({ archivedAt: 3_000, version: 1 })
  })

  it('removes the legacy transfer payee restriction while preserving existing rows', () => {
    const db = freshDb()
    applyMigrations(db, 27)
    insertAccount(db, 'payee-from')
    insertAccount(db, 'payee-to')
    insertTransfer(db, 'legacy-transfer', 'payee-from', 'payee-to')

    applyMigrations(db)

    expect(db.prepare('SELECT payee FROM ledger_transactions WHERE id = ?').get('legacy-transfer')).toEqual({ payee: '' })
    expect(() => insertTransfer(db, 'transfer-with-payee', 'payee-from', 'payee-to', {
      payee: '招商银行还款',
    })).not.toThrow()
    expect(db.prepare('SELECT payee FROM ledger_transactions WHERE id = ?').get('transfer-with-payee')).toEqual({ payee: '招商银行还款' })
  })

  it('backfills known legacy grouped payees and preserves transaction snapshots', () => {
    const db = freshDb()
    applyMigrations(db, 28)
    insertAccount(db, 'withdrawal-source')
    insertAccount(db, 'withdrawal-destination')
    insertAccount(db, 'repayment-source')
    insertAccount(db, 'repayment-destination', 'liability')
    insertAccount(db, 'preserved-repayment-destination', 'liability')
    insertCategory(db, 'legacy-charge-category')
    db.prepare(`
      UPDATE ledger_accounts
      SET name = CASE id
        WHEN 'withdrawal-source' THEN '微信钱包'
        WHEN 'withdrawal-destination' THEN '招商银行储蓄卡'
        WHEN 'repayment-source' THEN '招商银行储蓄卡'
        WHEN 'repayment-destination' THEN '花呗'
        WHEN 'preserved-repayment-destination' THEN '花呗账单'
      END
      WHERE id IN ('withdrawal-source', 'withdrawal-destination', 'repayment-source', 'repayment-destination', 'preserved-repayment-destination')
    `).run()
    insertTransfer(db, 'legacy-withdrawal', 'withdrawal-source', 'withdrawal-destination', {
      transferKind: 'withdrawal',
      groupId: 'legacy-withdrawal-group',
    })
    insertGroupedExpense(db, 'legacy-withdrawal-fee', 'legacy-withdrawal-group', 'withdrawal-source', 'legacy-charge-category')
    insertTransfer(db, 'legacy-repayment', 'repayment-source', 'repayment-destination', {
      transferKind: 'repayment',
      groupId: 'legacy-repayment-group',
    })
    insertGroupedExpense(
      db,
      'legacy-repayment-interest',
      'legacy-repayment-group',
      'repayment-source',
      'legacy-charge-category',
      '花呗',
    )
    insertTransfer(db, 'preserved-withdrawal', 'withdrawal-source', 'withdrawal-destination', {
      transferKind: 'withdrawal',
      groupId: 'preserved-withdrawal-group',
    })
    insertGroupedExpense(
      db,
      'preserved-withdrawal-fee',
      'preserved-withdrawal-group',
      'withdrawal-source',
      'legacy-charge-category',
      '微信零钱提现手续费',
      7,
    )
    insertTransfer(db, 'preserved-repayment', 'repayment-source', 'repayment-destination', {
      transferKind: 'repayment',
      groupId: 'preserved-repayment-group',
    })
    insertGroupedExpense(
      db,
      'preserved-repayment-interest',
      'preserved-repayment-group',
      'repayment-source',
      'legacy-charge-category',
      '历史花呗还款利息',
      8,
    )
    insertTransfer(db, 'renamed-repayment', 'repayment-source', 'preserved-repayment-destination', {
      transferKind: 'repayment',
      groupId: 'renamed-repayment-group',
    })
    insertGroupedExpense(
      db,
      'renamed-repayment-interest',
      'renamed-repayment-group',
      'repayment-source',
      'legacy-charge-category',
      '花呗还款利息',
      9,
    )

    applyMigrations(db)

    expect(db.prepare('SELECT payee, version FROM ledger_transactions WHERE id = ?').get('legacy-withdrawal-fee')).toEqual({
      payee: '微信钱包提现手续费',
      version: 2,
    })
    expect(db.prepare('SELECT payee, version FROM ledger_transactions WHERE id = ?').get('legacy-repayment-interest')).toEqual({
      payee: '花呗还款利息',
      version: 2,
    })
    expect(db.prepare('SELECT payee, version FROM ledger_transactions WHERE id = ?').get('preserved-withdrawal-fee')).toEqual({
      payee: '微信零钱提现手续费',
      version: 7,
    })
    expect(db.prepare('SELECT payee, version FROM ledger_transactions WHERE id = ?').get('preserved-repayment-interest')).toEqual({
      payee: '历史花呗还款利息',
      version: 8,
    })
    expect(db.prepare('SELECT payee, version FROM ledger_transactions WHERE id = ?').get('renamed-repayment-interest')).toEqual({
      payee: '花呗还款利息',
      version: 9,
    })
    expect(db.prepare('SELECT name FROM ledger_accounts WHERE id = ?').get('preserved-repayment-destination')).toEqual({
      name: '花呗账单',
    })
  })

  it('keeps Account names non-unique and Category identity unique without parent/current-balance columns', () => {
    const db = freshDb()
    applyMigrations(db)
    insertAccount(db, 'same-name-a')
    insertAccount(db, 'same-name-b')
    expect(() => db.prepare(`
      INSERT INTO ledger_accounts (
        id, name, type, nature, opening_balance_minor, opening_date, currency,
        note, version, created_at, updated_at
      ) VALUES ('same-name-c', 'Account same-name-a', 'cash', 'asset', 0, '2026-01-01', 'CNY', '', 1, 1, 1)
    `).run()).not.toThrow()

    insertCategory(db, 'category-a')
    expect(() => db.prepare(`
      INSERT INTO ledger_categories (id, kind, name, normalized_name, version, created_at, updated_at)
      VALUES ('category-b', 'expense', 'Different display', 'category category-a', 1, 1, 1)
    `).run()).toThrow()

    const accountColumns = (db.prepare('PRAGMA table_info(ledger_accounts)').all() as Array<{ name: string }>)
      .map((column) => column.name)
    const categoryColumns = (db.prepare('PRAGMA table_info(ledger_categories)').all() as Array<{ name: string }>)
      .map((column) => column.name)
    expect(accountColumns).not.toContain('current_balance_minor')
    expect(categoryColumns).not.toContain('parent_id')
  })

  it('creates the accepted indexes and enables foreign keys for the test connection', () => {
    const db = freshDb()
    applyMigrations(db)
    const indexes = (db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_ledger_%' ORDER BY name",
    ).all() as Array<{ name: string }>).map((row) => row.name)
    expect(indexes).toEqual(expect.arrayContaining([
      'idx_ledger_accounts_archived_updated',
      'idx_ledger_categories_kind_archived_name',
      'idx_ledger_transactions_active_order',
      'idx_ledger_transactions_account',
      'idx_ledger_transactions_from_account',
      'idx_ledger_transactions_to_account',
      'idx_ledger_transactions_category',
    ]))
    expect((db.pragma('foreign_keys') as Array<{ foreign_keys: number }>)[0]?.foreign_keys).toBe(1)
  })

  it('enforces singleton, idempotency identity, and row-local transaction shapes', () => {
    const db = freshDb()
    applyMigrations(db)
    expect(() => db.prepare(`
      INSERT INTO ledger_settings (
        singleton_id, base_currency, timezone, created_at, updated_at
      ) VALUES (2, 'CNY', 'Asia/Shanghai', 1, 1)
    `).run()).toThrow()

    db.prepare(`
      INSERT INTO ledger_idempotency (
        operation_scope, idempotency_key, request_fingerprint, response_status,
        response_body_json, result_status, result_type, result_id, created_at
      ) VALUES ('POST:/api/ledger/transactions', 'retry-1', ?, 201, '{}', 'committed', 'transaction', 'tx-1', 1)
    `).run('a'.repeat(64))
    expect(() => db.prepare(`
      INSERT INTO ledger_idempotency (
        operation_scope, idempotency_key, request_fingerprint, response_status,
        response_body_json, result_status, created_at
      ) VALUES ('POST:/api/ledger/transactions', 'retry-1', ?, 201, '{}', 'committed', 2)
    `).run('b'.repeat(64))).toThrow()

    insertAccount(db, 'account-a')
    insertAccount(db, 'account-b')
    insertCategory(db, 'expense-a')
    insertCategory(db, 'income-a', 'income')

    expect(() => insertIncome(db, 'bad-missing-account', 'missing-account', 'expense-a')).toThrow()
    expect(() => insertIncome(db, 'bad-missing-category', 'account-a', 'missing-category')).toThrow()
    expect(() => insertIncome(db, 'bad-transfer-fields', 'account-a', 'expense-a', {
      fromAccountId: 'account-b',
    })).toThrow()
    expect(() => insertTransfer(db, 'bad-same-account', 'account-a', 'account-a')).toThrow()
    expect(() => insertTransfer(db, 'bad-transfer-category', 'account-a', 'account-b', {
      categoryId: 'expense-a',
    })).toThrow()
    expect(() => insertTransfer(db, 'bad-transfer-amount', 'account-a', 'account-b', {
      amountMinor: 0,
    })).toThrow()
    expect(() => insertTransfer(db, 'bad-transfer-kind-missing', 'account-a', 'account-b', {
      transferKind: null,
    })).toThrow()
    expect(() => insertTransfer(db, 'bad-transfer-kind-unknown', 'account-a', 'account-b', {
      transferKind: 'cash-out',
    })).toThrow()
    expect(() => insertAdjustment(db, 'bad-zero-adjustment', 'account-a', 100, 100, {
      amountMinor: 0,
    })).toThrow()
    expect(() => insertAdjustment(db, 'valid-adjustment-shape', 'account-a', 100, 200, {
      amountMinor: 100,
    })).not.toThrow()
    expect(() => db.prepare(`
      INSERT INTO ledger_transactions (
        id, type, amount_minor, account_id, occurred_at, payee, note,
        adjustment_calculated_balance_minor, adjustment_target_balance_minor,
        version, created_at, updated_at
      ) VALUES ('bad-adjustment-missing-values', 'adjustment', 100, 'account-a', 2000, '', '', NULL, 200, 1, 2000, 2000)
    `).run()).toThrow()
    expect(() => insertAdjustment(db, 'bad-adjustment-delta', 'account-a', 100, 200, {
      amountMinor: 99,
    })).toThrow()
    expect(() => insertIncome(db, 'bad-type', 'account-a', 'expense-a', {
      type: 'not-a-transaction',
    })).toThrow()
  })

  it('enforces RESTRICT for both active and soft-deleted transaction history', () => {
    const db = freshDb()
    applyMigrations(db)
    insertAccount(db, 'account-history')
    insertCategory(db, 'category-history')
    insertIncome(db, 'history-row', 'account-history', 'category-history')

    expect(() => db.prepare('DELETE FROM ledger_accounts WHERE id = ?').run('account-history')).toThrow()
    expect(() => db.prepare('DELETE FROM ledger_categories WHERE id = ?').run('category-history')).toThrow()

    db.prepare('UPDATE ledger_transactions SET deleted_at = ? WHERE id = ?').run(3_000, 'history-row')
    expect(() => db.prepare('DELETE FROM ledger_accounts WHERE id = ?').run('account-history')).toThrow()
    expect(() => db.prepare('DELETE FROM ledger_categories WHERE id = ?').run('category-history')).toThrow()
  })

  it('repairs migrated system category icons to the fresh-seed canonical values', () => {
    const db = freshDb()
    applyMigrations(db, 23)
    const systemCategories = DEFAULT_LEDGER_CATEGORIES_V2.filter((category) => category.systemKey !== undefined)
    const insert = db.prepare(`
      INSERT INTO ledger_categories (
        id, kind, name, normalized_name, system_key, icon, archived_at, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'wallet', NULL, 1, 1, 1)
    `)
    for (const category of systemCategories) {
      insert.run(`legacy-${category.systemKey}`, category.kind, category.name, category.name, category.systemKey)
    }

    db.prepare('UPDATE schema_version SET version = 22').run()
    applyMigrations(db, 23)

    const actual = db.prepare(`
      SELECT system_key, icon
      FROM ledger_categories
      WHERE system_key IN ('interest', 'fee')
      ORDER BY system_key
    `).all()
    const expected = systemCategories
      .map((category) => ({ system_key: category.systemKey, icon: category.icon }))
      .sort((left, right) => left.system_key!.localeCompare(right.system_key!))
    expect(actual).toEqual(expected)
    expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(23)

    applyMigrations(db)
    expect(db.prepare(`
      SELECT system_key, icon
      FROM ledger_categories
      WHERE system_key IN ('interest', 'fee')
      ORDER BY system_key
    `).all()).toEqual(expected)
  })

  it('migrates the default category catalog while preserving renamed identities', () => {
    const db = freshDb()
    applyMigrations(db, 26)
    db.prepare(`
      INSERT INTO ledger_settings (singleton_id, base_currency, timezone, created_at, updated_at)
      VALUES (1, 'CNY', 'Asia/Shanghai', 1, 1)
    `).run()

    const insert = db.prepare(`
      INSERT INTO ledger_categories (
        id, kind, name, normalized_name, system_key, icon, is_default,
        archived_at, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'wallet', 1, NULL, 3, 1, 1)
    `)
    for (const category of DEFAULT_LEDGER_CATEGORIES_V2) {
      if (category.name === '通讯' || category.name === '订阅' || category.name === '保险') continue
      const legacyName = category.name === '红包 / 礼金'
        ? '红包'
        : category.name === '人情往来' ? '人情' : category.name
      insert.run(
        `legacy-${category.kind}-${category.sortOrder}`,
        category.kind,
        legacyName,
        legacyName,
        category.systemKey ?? null,
      )
    }

    applyMigrations(db, 27)

    expect(db.prepare(`
      SELECT id, name, normalized_name AS normalizedName, icon, is_default AS isDefault, sort_order AS sortOrder
      FROM ledger_categories
      WHERE id IN ('legacy-income-5', 'legacy-expense-12')
      ORDER BY kind
    `).all()).toEqual([
      { id: 'legacy-expense-12', name: '人情往来', normalizedName: '人情往来', icon: 'custom_builtin_category_expense_gift', isDefault: 1, sortOrder: 12 },
      { id: 'legacy-income-5', name: '红包 / 礼金', normalizedName: '红包 / 礼金', icon: 'custom_builtin_category_income_red_packet', isDefault: 1, sortOrder: 5 },
    ])

    const catalog = db.prepare(`
      SELECT kind, name, icon, sort_order AS sortOrder, is_default AS isDefault
      FROM ledger_categories
      WHERE is_default = 1
      ORDER BY kind, sort_order
    `).all()
    expect(catalog).toHaveLength(DEFAULT_LEDGER_CATEGORIES_V2.length)
    expect(catalog).toEqual(DEFAULT_LEDGER_CATEGORIES_V2
      .map(({ kind, name, icon, sortOrder }) => ({ kind, name, icon, sortOrder, isDefault: 1 }))
      .sort((left, right) => left.kind.localeCompare(right.kind) || left.sortOrder - right.sortOrder))

    applyMigrations(db, 27)
    expect((db.prepare('SELECT COUNT(*) AS count FROM ledger_categories').get() as { count: number }).count).toBe(DEFAULT_LEDGER_CATEGORIES_V2.length)
  })
})

function legacyLedger() {
  const db = freshDb()
  applyMigrations(db, 70)
  db.prepare(`
    INSERT INTO ledger_settings (singleton_id, base_currency, timezone, created_at, updated_at)
    VALUES (1, 'CNY', 'UTC', 1, 1)
  `).run()
  const insert = db.prepare(`
    INSERT INTO ledger_categories (id, kind, name, normalized_name, system_key, icon,
      is_default, sort_order, archived_at, version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, NULL, 1, 1, 1)
  `)
  for (const entry of DEFAULT_LEDGER_CATEGORIES_V2) {
    insert.run(entry.icon, entry.kind, entry.name, entry.name, entry.systemKey ?? null, entry.icon, entry.sortOrder)
  }
  return db
}

describe('Ledger default category V3 data upgrade', () => {
  it('upgrades an unchanged V2 catalog in V3 order and preserves IDs, custom icons and transaction links', () => {
    const db = legacyLedger()
    const categoryId = 'custom_builtin_category_income_red_packet'
    db.prepare("UPDATE ledger_categories SET icon = 'custom_user_gift' WHERE id = ?").run(categoryId)
    insertAccount(db, 'existing-account')
    insertIncome(db, 'historical-income', 'existing-account', categoryId)
    const transaction = db.prepare("SELECT * FROM ledger_transactions WHERE id = 'historical-income'").get()
    expect(checkDatabase(db, 70)).toBe(70)
    applyMigrations(db, 71)
    expect(checkDatabase(db, 71)).toBe(71)
    const service = createLedgerService(db)
    for (const kind of ['income', 'expense'] as const) {
      const categories = service.listCategories(kind, true)
      expect(categories.map(x => x.name)).toEqual(LEDGER_BUILTIN_CATEGORY_ICONS_V3.filter(x => x.kind === kind).map(x => x.name))
      for (const old of DEFAULT_LEDGER_CATEGORIES_V2.filter(x => x.kind === kind)) {
        expect(categories.find(x => x.name === old.name)?.id).toBe(old.icon)
      }
    }
    const catalog = service.listCategories(undefined, true)
    expect(catalog).toHaveLength(44)
    expect(catalog.find(x => x.id === categoryId)?.icon).toBe('custom_user_gift')
    expect(catalog.find(x => x.name === '利息收入')).toMatchObject({ kind: 'income', protected: true })
    expect(catalog.find(x => x.name === '利息收入')?.systemKey).toBeUndefined()
    expect(db.prepare("SELECT * FROM ledger_transactions WHERE id = 'historical-income'").get()).toEqual(transaction)
    applyMigrations(db, 71)
    expect(service.listCategories(undefined, true)).toEqual(catalog)
  })

  it('keeps customized or archived same-name rows byte-for-byte and preserves custom rankings', () => {
    const db = legacyLedger()
    db.exec(`
      UPDATE ledger_categories SET name = '自家工资', normalized_name = '自家工资', icon = 'custom_mine', sort_order = 36
      WHERE id = 'custom_builtin_category_income_salary';
      UPDATE ledger_categories SET archived_at = 17 WHERE id = 'custom_builtin_category_expense_entertainment';
      INSERT INTO ledger_categories (id, kind, name, normalized_name, icon, is_default, sort_order, archived_at, version, created_at, updated_at)
      VALUES ('mine-fruit', 'expense', '水果', '水果', 'wallet', 0, 1000, NULL, 2, 3, 4),
        ('old-snacks', 'expense', '零食/饮料', '零食/饮料', 'custom_old', 0, 1000, 5, 6, 7, 8),
        ('expense-interest-income-name', 'expense', '利息收入', '利息收入', 'wallet', 0, 1000, NULL, 1, 1, 1);
    `)
    const unchanged = db.prepare(`
      SELECT * FROM ledger_categories WHERE id IN ('mine-fruit', 'old-snacks',
        'custom_builtin_category_income_salary', 'custom_builtin_category_expense_entertainment')
      ORDER BY id
    `)
    const before = unchanged.all()
    applyMigrations(db, 71)
    expect(unchanged.all()).toEqual(before)
    const service = createLedgerService(db)
    expect(service.listCategories('income', true).map(x => x.name)).toEqual([
      '奖金', '兼职', '投资收益', '红包 / 礼金', '退款', '其他', '自家工资',
      '利息收入', '报销', '补贴', '租金收入', '闲置出售', '赔偿 / 理赔',
    ])
    expect(service.listCategories('expense', true).filter(x => ['水果', '零食/饮料', '零食 / 饮料'].includes(x.name))
      .map(x => x.id)).toEqual(['mine-fruit', 'old-snacks'])
    expect(service.listCategories('income', true).some(x => x.name === '利息收入')).toBe(true)
  })

  it('does not initialize Ledger during upgrade when Settings have not been created', () => {
    const db = freshDb()
    applyMigrations(db, 70)
    applyMigrations(db, 71)
    expect(db.prepare('SELECT count(*) FROM ledger_categories').pluck().get()).toBe(0)
    expect(db.prepare('SELECT count(*) FROM ledger_settings').pluck().get()).toBe(0)
  })
  it.each([70, 71])('upgrades v%i to 51 entries without changing a historical transaction', oldVersion => {
    const db = legacyLedger()
    applyMigrations(db, oldVersion)
    const categoryId = 'custom_builtin_category_income_red_packet'
    db.prepare("UPDATE ledger_categories SET icon = 'custom_user_gift' WHERE id = ?").run(categoryId)
    insertAccount(db, 'existing-account')
    insertIncome(db, 'historical-income', 'existing-account', categoryId)
    const transaction = db.prepare("SELECT * FROM ledger_transactions WHERE id = 'historical-income'")
    const before = transaction.get()
    const existing = (db.prepare('SELECT id FROM ledger_categories').pluck().all() as string[])
    applyMigrations(db, 72)
    const service = createLedgerService(db)
    for (const kind of ['income', 'expense'] as const) {
      expect(service.listCategories(kind, true).map(x => x.name))
        .toEqual(LEDGER_BUILTIN_CATEGORY_ICONS_V72.filter(x => x.kind === kind).map(x => x.name))
    }
    const catalog = service.listCategories(undefined, true)
    expect(checkDatabase(db, 72)).toBe(72)
    expect(catalog).toHaveLength(51)
    expect(catalog.map(x => x.id)).toEqual(expect.arrayContaining(existing))
    expect(catalog.find(x => x.id === categoryId)?.icon).toBe('custom_user_gift')
    expect(transaction.get()).toEqual(before)
    applyMigrations(db, 72)
    expect(service.listCategories(undefined, true)).toEqual(catalog)
  })

  it('adds only missing v72 identities and preserves custom order, archived rows and prior deletions', () => {
    const db = legacyLedger()
    applyMigrations(db, 71)
    db.exec(`
      UPDATE ledger_categories SET name='工资收入', normalized_name='工资收入', icon='custom_my_salary', sort_order=42
        WHERE id='custom_builtin_category_income_salary';
      DELETE FROM ledger_categories WHERE kind='income' AND name='闲置出售';
      INSERT INTO ledger_categories (id, kind, name, normalized_name, icon, is_default, sort_order, archived_at, version, created_at, updated_at)
      VALUES ('my-dividends','income','股息／分红','股息／分红','wallet',0,1000,50,3,1,2),
        ('my-business','income','经营收入','经营收入','custom_business',0,39,NULL,4,1,2),
        ('expense-prize','expense','中奖','中奖','wallet',0,1000,NULL,1,1,1);
    `)
    const unchanged = db.prepare("SELECT * FROM ledger_categories WHERE kind='expense' OR id IN ('my-dividends','my-business','custom_builtin_category_income_salary') ORDER BY id")
    const before = unchanged.all()
    applyMigrations(db, 72)
    expect(unchanged.all()).toEqual(before)
    expect(db.prepare("SELECT name FROM ledger_categories WHERE kind='income' AND sort_order BETWEEN 43 AND 47 ORDER BY sort_order").pluck().all())
      .toEqual(['家庭支持', '公积金提取', '养老金', '返现', '中奖'])
    expect(db.prepare("SELECT id FROM ledger_categories WHERE kind='income' AND name='闲置出售'").get()).toBeUndefined()
    db.exec("DELETE FROM ledger_categories WHERE kind='income' AND name='返现'")
    applyMigrations(db, 72)
    expect(db.prepare("SELECT id FROM ledger_categories WHERE kind='income' AND name='返现'").get()).toBeUndefined()
  })

})

describe('Ledger v76 category supplement', () => {
  it('puts new categories beside their peers without replacing IDs or old transaction references', () => {
    const db = legacyLedger()
    applyMigrations(db, 75)
    const service = createLedgerService(db)
    const clothing = service.listCategories('expense', true).find(category => category.name === '服饰')!
    insertAccount(db, 'previous-account')
    insertIncome(db, 'previous-transaction', 'previous-account', 'custom_builtin_category_income_salary')
    const transactions = db.prepare('SELECT * FROM ledger_transactions').all()
    applyMigrations(db, 76)
    expect(checkDatabase(db, 76)).toBe(76)
    expect(service.listCategories('income', true).map(category => category.name)).toHaveLength(21)
    const income = service.listCategories('income', true).map(category => category.name)
    expect(income.slice(income.indexOf('公积金缴存'), income.indexOf('公积金缴存') + 2)).toEqual(['公积金缴存', '公积金提取'])
    const expense = service.listCategories('expense', true)
    expect(expense).toHaveLength(33)
    expect(expense.slice(7, 10).map(category => category.name)).toEqual(['购物', '服饰', '数码'])
    expect(expense.slice(-3).map(category => category.name)).toEqual(['公积金', '社保', '其他'])
    expect(expense[8]?.id).toBe(clothing.id)
    expect(db.prepare('SELECT * FROM ledger_transactions').all()).toEqual(transactions)
  })

  it('preserves user order, archived synonyms and prior deletions, and does not re-seed on startup', () => {
    const db = legacyLedger()
    applyMigrations(db, 75)
    db.exec(`
      UPDATE ledger_categories SET sort_order = 500, icon = 'custom_clothing'
        WHERE kind='expense' AND name='服饰';
      UPDATE ledger_categories SET sort_order = 700, icon = 'custom_salary'
        WHERE kind='income' AND name='工资';
      DELETE FROM ledger_categories WHERE kind='income' AND name='闲置出售';
      INSERT INTO ledger_categories (id,kind,name,normalized_name,icon,is_default,sort_order,archived_at,version,created_at,updated_at)
        VALUES ('user-social','expense','社会保险','社会保险','custom_social',0,501,7,2,1,2);
    `)
    const old = db.prepare('SELECT * FROM ledger_categories ORDER BY id').all()
    applyMigrations(db, 76)
    expect(db.prepare('SELECT * FROM ledger_categories ORDER BY id').all()).toEqual(expect.arrayContaining(old))
    const service = createLedgerService(db)
    expect(service.listCategories('expense', true).filter(category => /社保|社会保险/.test(category.name)).map(category => category.id)).toEqual(['user-social'])
    const fund = service.listCategories('expense', true).find(category => category.name === '公积金')!
    expect(db.prepare('SELECT sort_order FROM ledger_categories WHERE id = ?').pluck().get(fund.id)).toBe(502)
    service.deleteCategory(fund.id, { expectedVersion: fund.version })
    applyMigrations(db)
    expect(service.listCategories('expense', true).some(category => category.name === '公积金')).toBe(false)
    expect(service.listCategories('income', true).some(category => category.name === '闲置出售')).toBe(false)
  })
})

describe('Ledger v77 category protection', () => {
  it('protects unchanged active presets without restoring deleted or archived categories or touching custom categories', () => {
    const db = legacyLedger()
    applyMigrations(db, 76)
    const ledger = createLedgerService(db)
    const contribution = ledger.listCategories('income', true).find(row => row.name === '公积金缴存')!
    const fund = ledger.listCategories('expense', true).find(row => row.name === '公积金')!
    const social = ledger.listCategories('expense', true).find(row => row.name === '社保')!
    const archived = ledger.archiveCategory(fund.id, { expectedVersion: fund.version })
    ledger.deleteCategory(social.id, { expectedVersion: social.version })
    db.prepare(`INSERT INTO ledger_categories
      (id,kind,name,normalized_name,icon,is_default,sort_order,version,created_at,updated_at)
      VALUES ('user-social','expense','社保','社保','custom_own_social',0,1000,1,1,1)`).run()
    insertAccount(db, 'fund-account')
    insertIncome(db, 'fund-income', 'fund-account', contribution.id)
    const transactions = db.prepare('SELECT * FROM ledger_transactions').all()
    const custom = ledger.listCategories('expense', true).find(row => row.id === 'user-social')!
    expect(contribution.protected).toBeUndefined()
    expect(custom.protected).toBeUndefined()
    applyMigrations(db, 77)
    const all = ledger.listCategories(undefined, true)
    expect(checkDatabase(db, 77)).toBe(77)
    expect(all.find(row => row.id === contribution.id)).toEqual({ ...contribution, protected: true, version: contribution.version + 1 })
    expect(all.find(row => row.id === fund.id)).toEqual(archived)
    expect(all.find(row => row.id === social.id)).toBeUndefined()
    expect(all.find(row => row.id === 'user-social')).toEqual(custom)
    expect(db.prepare('SELECT * FROM ledger_transactions').all()).toEqual(transactions)
    applyMigrations(db)
    expect(ledger.listCategories(undefined, true)).toEqual(all)
  })
})

describe('Ledger transaction recycle bin migration', () => {
  it('preserves pre-batch soft deletes during v58 upgrade and permits only their verified purge', () => {
    const db = freshDb()
    applyMigrations(db, 58)
    const occurredAt = Date.UTC(2026, 0, 1)
    const before = createLedgerService(db, undefined, { now: () => occurredAt })
    before.createSettings({ baseCurrency: 'CNY', timezone: 'UTC' }, 'recovery-settings')
    insertAccount(db, 'legacy-account')
    insertCategory(db, 'legacy-category', 'income')
    insertIncome(db, 'legacy-active', 'legacy-account', 'legacy-category', { occurredAt })
    insertIncome(db, 'legacy-deleted', 'legacy-account', 'legacy-category', {
      occurredAt, deletedAt: occurredAt, version: 7,
    })
    db.prepare('INSERT INTO ledger_transaction_statistics_exclusions VALUES (?, ?)').run('legacy-deleted', occurredAt)

    applyMigrations(db)
    const service = createLedgerService(db, undefined, { now: () => occurredAt })
    expect(db.prepare('SELECT version FROM schema_version').pluck().get()).toBe(LATEST_SCHEMA_VERSION)
    expect(service.listTransactionRecycleBin({ legacy: false, limit: 20, offset: 0 }).entries).toEqual([])
    expect(service.listTransactionRecycleBin({ legacy: true, limit: 20, offset: 0 }).entries).toMatchObject([{
      batchId: null, transaction: { id: 'legacy-deleted', version: 7, excludedFromStatistics: true },
    }])
    const command = { batchId: null, expectedVersion: 7 }
    expect(() => service.restoreDeletedTransaction('legacy-deleted', command)).toThrow(/no verifiable recovery batch/)
    expect(service.purgeDeletedTransaction('legacy-deleted', command)).toEqual({ id: 'legacy-deleted', deleted: true })
    expect(service.getTransaction('legacy-active')).toMatchObject({ deletedAt: null, version: 1 })
    expect(db.prepare('SELECT COUNT(*) FROM ledger_transaction_statistics_exclusions').pluck().get()).toBe(0)
    expect(db.pragma('foreign_key_check')).toEqual([])
  })
})


describe('Ledger location restoration after withdrawn v86', () => {
  it.each([85, 86])('upgrades canonical v%i without changing historical rows or financial data', (version) => {
    const db = freshDb()
    applyMigrations(db, 85)
    const occurredAt = Date.UTC(2026, 0, 1)
    const service = createLedgerService(db, undefined, { now: () => occurredAt })
    service.createSettings({ baseCurrency: 'CNY', timezone: 'UTC' }, 'location-settings')
    insertAccount(db, 'location-account')
    insertCategory(db, 'location-category', 'income')
    insertIncome(db, 'location-active', 'location-account', 'location-category', { occurredAt, note: '原备注' })
    insertIncome(db, 'location-deleted', 'location-account', 'location-category', { occurredAt, deletedAt: occurredAt, version: 7 })
    const deductions = JSON.stringify([{ id: 'tax', name: '个税', amountMinor: 100 }])
    db.prepare("UPDATE ledger_transactions SET location = ?, income_deductions_json = ? WHERE id = 'location-active'").run('深圳', deductions)
    db.prepare("UPDATE ledger_transactions SET location = ? WHERE id = 'location-deleted'").run('历史地点')
    db.prepare('INSERT INTO ledger_transaction_statistics_exclusions VALUES (?, ?)').run('location-deleted', occurredAt)
    if (version === 86) db.transaction(() => {
      db.exec(readFileSync(new URL('../migrations/0086_remove_ledger_transaction_location.sql', import.meta.url), 'utf8'))
      db.exec('UPDATE schema_version SET version = 86')
    })()
    expect(checkDatabase(db, version)).toBe(version)
    // Compare every persisted field other than the intentionally restored column.
    const rowsWithoutLocation = () => (db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all() as Record<string, unknown>[])
      .map(({ location: _location, ...row }) => row)
    const before = rowsWithoutLocation()
    const beforeChanges = db.prepare('SELECT * FROM ledger_ai_changes ORDER BY rowid').all()
    const exclusions = db.prepare('SELECT * FROM ledger_transaction_statistics_exclusions').all()
    applyMigrations(db)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    expect(rowsWithoutLocation()).toEqual(before.map(row => ({ ...row, excluded_from_budget: 0, interest_excluded_from_budget: 0 })))
    expect(db.prepare('SELECT * FROM ledger_ai_changes ORDER BY rowid').all()).toEqual(beforeChanges)
    expect(db.prepare('SELECT * FROM ledger_transaction_statistics_exclusions').all()).toEqual(exclusions)
    expect(db.prepare('SELECT location FROM ledger_transactions ORDER BY id').pluck().all()).toEqual(version === 85 ? ['深圳', '历史地点'] : ['', ''])
    const migrated = createLedgerService(db, undefined, { now: () => occurredAt })
    const result = migrated.createTransaction({
      type: 'income', accountId: 'location-account', categoryId: 'location-category', occurredAt,
      amountMinor: 800, grossAmountMinor: 1000, deductions: [{ id: 'tax', name: '个税', amountMinor: 200 }],
      payee: 'Fixture', note: '', location: '',
    }, 'location-income')
    expect(result.responseStatus).toBe(201)
    expect(JSON.parse(result.responseBodyJson)).toMatchObject({ amountMinor: 800, deductions: [{ id: 'tax', name: '个税', amountMinor: 200 }] })
    applyMigrations(db)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    expect(db.pragma('foreign_key_check')).toEqual([])
  })

  it('refuses unexpected predecessor schema drift without advancing the version', () => {
    const db = freshDb()
    applyMigrations(db, 85)
    db.exec('CREATE VIEW unrecognized_location_schema AS SELECT id FROM ledger_transactions')
    expect(() => applyMigrations(db)).toThrow('Unrecognized Ledger location migration predecessor')
    expect(db.prepare('SELECT version FROM schema_version').pluck().get()).toBe(85)
    expect(db.prepare('PRAGMA table_info(ledger_transactions)').all()).toContainEqual(expect.objectContaining({ name: 'location' }))
  })
})


it('upgrades v93 repayment and expense rows without altering any historical amount or existing exclusion', () => {
  const db = freshDb()
  applyMigrations(db, 93)
  createLedgerService(db).createSettings({ baseCurrency: 'CNY', timezone: 'UTC' }, 'interest-migration-settings')
  insertAccount(db, 'bank')
  insertAccount(db, 'loan', 'liability')
  const interest = db.prepare("SELECT id FROM ledger_categories WHERE system_key = 'interest'").pluck().get() as string
  insertTransfer(db, 'repayment', 'bank', 'loan', { transferKind: 'repayment', groupId: 'repayment-group' })
  insertGroupedExpense(db, 'interest', 'repayment-group', 'bank', interest)
  insertIncome(db, 'expense', 'bank', interest, { type: 'expense' })
  db.exec("UPDATE ledger_transactions SET excluded_from_budget = 1 WHERE id = 'expense'")
  const rows = () => db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all()
  const before = rows()
  expect(checkDatabase(db, 93)).toBe(93)
  applyMigrations(db)
  expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  expect(rows()).toEqual(before.map(row => ({ ...row as object, interest_excluded_from_budget: 0 })))
  expect(() => db.exec("UPDATE ledger_transactions SET interest_excluded_from_budget = 1 WHERE id = 'expense'")).toThrow()
  expect(() => db.exec("UPDATE ledger_transactions SET interest_excluded_from_budget = 1 WHERE id = 'interest'")).toThrow()
  db.exec("UPDATE ledger_transactions SET interest_excluded_from_budget = 1 WHERE id = 'repayment'")
  expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
})
