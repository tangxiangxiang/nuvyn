import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import app from '../index.js'
import { __setDbForTesting, applyMigrations } from '../db.js'
import {
  closeAuthTestContext,
  createAuthenticatedTestContext,
  type AuthenticatedTestContext,
} from './helpers/auth.js'
import { calendarMonthRanges } from '../ledger/time.js'
import { createLedgerRepository } from '../ledger/repository.js'
import { DEFAULT_LEDGER_CATEGORIES } from '../ledger/defaultCategories.js'

const db = new Database(':memory:')
let auth: AuthenticatedTestContext

beforeAll(() => {
  applyMigrations(db)
  auth = createAuthenticatedTestContext({ db })
})

afterAll(() => {
  closeAuthTestContext(auth)
  db.close()
})

beforeEach(() => {
  db.exec(`
    DELETE FROM ledger_idempotency;
    DELETE FROM ledger_transactions;
    DELETE FROM ledger_categories;
    DELETE FROM ledger_accounts;
    DELETE FROM ledger_settings;
  `)
  __setDbForTesting(db)
})

async function request(
  path: string,
  options: {
    method?: string
    body?: unknown
    cookie?: string
    contentType?: string
    idempotencyKey?: string
  } = {},
): Promise<Response> {
  const headers = new Headers()
  if (options.cookie !== undefined) headers.set('Cookie', options.cookie)
  if (options.idempotencyKey !== undefined) headers.set('Idempotency-Key', options.idempotencyKey)
  const body = options.body === undefined ? undefined : JSON.stringify(options.body)
  if (body !== undefined) {
    headers.set('Content-Length', String(Buffer.byteLength(body)))
    if (options.contentType !== '') headers.set('Content-Type', options.contentType ?? 'application/json')
  }
  return app.fetch(new Request(`http://localhost${path}`, {
    method: options.method ?? 'GET',
    headers,
    body,
  }))
}

async function authenticated(
  path: string,
  options: Omit<Parameters<typeof request>[1], 'cookie'> = {},
): Promise<Response> {
  return request(path, { ...options, cookie: auth.cookie })
}

async function json(response: Response): Promise<any> {
  return response.json()
}

async function initialize(): Promise<any> {
  const response = await authenticated('/api/ledger/settings', {
    method: 'POST',
    body: { baseCurrency: 'CNY', timezone: 'Asia/Shanghai' },
    idempotencyKey: 'settings-init',
  })
  expect(response.status).toBe(201)
  return json(response)
}

function accountBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Cash account',
    type: 'bank',
    nature: 'asset',
    openingBalanceMinor: 0,
    openingDate: '2026-01-01',
    currency: 'CNY',
    ...overrides,
  }
}

function categoryBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: 'expense', name: 'Custom category', ...overrides }
}

it.each(['9007199254740990.6', '1.00000000000000001', '100000000000000001e-17'])(
  'rejects fractional minor units before JSON rounding (%s)', async token => {
    await initialize()
    const body = JSON.stringify(accountBody()).replace('"openingBalanceMinor":0', '"openingBalanceMinor":' + token)
    const response = await app.fetch(new Request('http://localhost/api/ledger/accounts', {
      method: 'POST', body, headers: { Cookie: auth.cookie, 'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(body)), 'Idempotency-Key': 'unsafe-literal' },
    }))
    expect(response.status).toBe(400)
    expect(await json(response)).toMatchObject({ code: 'ledger-validation-failed', details: { field: 'openingBalanceMinor' } })
    expect(db.prepare('SELECT COUNT(*) FROM ledger_accounts').pluck().get()).toBe(0)
  },
)

describe('Ledger API owner boundary and Settings', () => {
  it('rejects anonymous Ledger reads before domain work', async () => {
    const response = await request('/api/ledger/settings')
    expect(response.status).toBe(401)
    expect(await json(response)).toMatchObject({ code: 'auth-session-required' })
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('returns a nullable Settings bootstrap response before explicit initialization', async () => {
    const settings = await authenticated('/api/ledger/settings')
    const accounts = await authenticated('/api/ledger/accounts')
    const categories = await authenticated('/api/ledger/categories')
    expect(settings.status).toBe(200)
    expect(settings.headers.get('content-type')).toMatch(/application\/json/)
    expect(settings.headers.get('cache-control')).toBe('no-store')
    expect(accounts.status).toBe(404)
    expect(categories.status).toBe(404)
    expect(await json(settings)).toBeNull()
    expect(await json(accounts)).toMatchObject({ code: 'ledger-not-found' })
    expect(await json(categories)).toMatchObject({ code: 'ledger-not-found' })
  })

  it('initializes Settings with the default category catalog and replays the original snapshot', async () => {
    const first = await authenticated('/api/ledger/settings', {
      method: 'POST',
      body: { baseCurrency: 'CNY', timezone: 'Asia/Shanghai' },
      idempotencyKey: 'settings-replay',
    })
    const firstText = await first.text()
    expect(first.status).toBe(201)
    expect(first.headers.get('cache-control')).toBe('no-store')
    expect(first.headers.get('content-type')).toMatch(/application\/json/)
    expect(JSON.parse(firstText)).toMatchObject({ hasCreatedAccount: false })

    const initialized = await authenticated('/api/ledger/settings')
    expect(initialized.status).toBe(200)
    expect(await json(initialized)).toMatchObject({
      baseCurrency: 'CNY',
      currencyExponent: 2,
      timezone: 'Asia/Shanghai',
      hasCreatedAccount: false,
      version: 1,
    })

    const categories = await authenticated('/api/ledger/categories')
    expect(categories.status).toBe(200)
    expect(await json(categories)).toHaveLength(DEFAULT_LEDGER_CATEGORIES.length)

    const replay = await authenticated('/api/ledger/settings', {
      method: 'POST',
      body: { baseCurrency: 'CNY', timezone: 'Asia/Shanghai' },
      idempotencyKey: 'settings-replay',
    })
    expect(replay.status).toBe(201)
    expect(await replay.text()).toBe(firstText)
  })

  it('uses new categories in transaction edits, search, filters and ordinary income/expense stats', async () => {
    await initialize()
    const account = await json(await authenticated('/api/ledger/accounts', {
      method: 'POST', body: accountBody(), idempotencyKey: 'v3-categories-account',
    }))
    const categories = await json(await authenticated('/api/ledger/categories'))
    const interest = categories.find((category: any) => category.name === '利息收入')
    const dividends = categories.find((category: any) => category.name === '股息 / 分红')
    const fruit = categories.find((category: any) => category.name === '水果')
    const groceries = categories.find((category: any) => category.name === '食材')
    expect(interest.systemKey).toBeUndefined()
    const occurredAt = Date.now() - 1_000
    const income = await authenticated('/api/ledger/transactions', {
      method: 'POST', idempotencyKey: 'v3-categories-income',
      body: { type: 'income', amountMinor: 350, accountId: account.id, categoryId: interest.id, occurredAt },
    })
    expect(income.status).toBe(201)
    const { id: incomeId } = await json(income)
    const updateIncome = await authenticated(`/api/ledger/transactions/${incomeId}`, {
      method: 'PATCH', body: { expectedVersion: 1, categoryId: dividends.id },
    })
    expect(updateIncome.status).toBe(200)
    expect(await json(updateIncome)).toMatchObject({ categoryId: dividends.id })
    const dividendSearch = await json(await authenticated(`/api/ledger/transactions?search=${encodeURIComponent('分红')}`))
    expect(dividendSearch.transactions.map((transaction: any) => transaction.id)).toEqual([incomeId])
    const expense = await authenticated('/api/ledger/transactions', {
      method: 'POST', idempotencyKey: 'v3-categories-expense',
      body: { type: 'expense', amountMinor: 200, accountId: account.id, categoryId: fruit.id, occurredAt },
    })
    expect(expense.status).toBe(201)
    const { id } = await json(expense)
    const update = await authenticated(`/api/ledger/transactions/${id}`, {
      method: 'PATCH', body: { expectedVersion: 1, categoryId: groceries.id },
    })
    expect(update.status).toBe(200)
    expect(await json(update)).toMatchObject({ categoryId: groceries.id })
    for (const filter of [`categoryId=${groceries.id}`, `search=${encodeURIComponent('食材')}`]) {
      const list = await json(await authenticated(`/api/ledger/transactions?${filter}`))
      expect(list.transactions.map((transaction: any) => transaction.id)).toEqual([id])
    }
    const overview = await json(await authenticated('/api/ledger/overview?scope=all'))
    expect(overview.cashflow).toEqual({ incomeMinor: 350, expenseMinor: 200, repaymentMinor: 0, balanceMinor: 150 })
    expect(overview.categoryBreakdown.income).toMatchObject([{ categoryId: dividends.id, amountMinor: 350 }])
    expect(overview.categoryBreakdown.expense).toMatchObject([{ categoryId: groceries.id, amountMinor: 200 }])
  })

  it('uses Idempotency-Key replay and centralizes malformed JSON errors', async () => {
    const headers = new Headers({
      Cookie: auth.cookie,
      'Content-Type': 'application/json',
      'Content-Length': '9',
      'Idempotency-Key': 'settings-key',
    })
    const first = await app.fetch(new Request('http://localhost/api/ledger/settings', {
      method: 'POST',
      headers,
      body: JSON.stringify({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }),
    }))
    expect(first.status).toBe(201)
    const firstText = await first.text()

    const replay = await authenticated('/api/ledger/settings', {
      method: 'POST',
      body: { baseCurrency: 'CNY', timezone: 'Asia/Shanghai' },
      idempotencyKey: 'settings-key',
    })
    expect(replay.status).toBe(201)
    expect(await replay.text()).toBe(firstText)

    const malformed = await app.fetch(new Request('http://localhost/api/ledger/settings', {
      method: 'POST',
      headers: new Headers({
        Cookie: auth.cookie,
        'Content-Type': 'application/json',
        'Content-Length': '8',
        'Idempotency-Key': 'malformed',
      }),
      body: '{broken',
    }))
    expect(malformed.status).toBe(400)
    const malformedBody = await json(malformed)
    expect(malformedBody).toEqual(expect.objectContaining({
      code: 'ledger-validation-failed',
    }))
    expect(malformedBody).not.toHaveProperty('stack')
    expect(JSON.stringify(malformedBody)).not.toMatch(/SQL|database|\.sqlite/i)
  })

  it('maps an unexpected Ledger failure to an opaque no-store response', async () => {
    await initialize()
    const accountResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody(),
      idempotencyKey: 'internal-error-account',
    })
    const account = await json(accountResponse)
    const categoryResponse = await authenticated('/api/ledger/categories', {
      method: 'POST',
      body: { kind: 'expense', name: 'Internal error sentinel' },
      idempotencyKey: 'internal-error-category',
    })
    const category = await json(categoryResponse)
    const transactionResponse = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense',
        amountMinor: 1,
        accountId: account.id,
        categoryId: category.id,
        occurredAt: Date.now() - 1_000,
      },
      idempotencyKey: 'internal-error-transaction',
    })
    expect(transactionResponse.status).toBe(201)

    // Corrupt only the test DB's semantic Category relation. The read-side
    // invariant must fail closed without exposing persistence internals.
    db.prepare('UPDATE ledger_categories SET kind = ? WHERE id = ?').run('income', category.id)
    const response = await authenticated('/api/ledger/overview?scope=all')

    expect(response.status).toBe(500)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await json(response)
    expect(body).toEqual({ error: 'Ledger operation failed.', code: 'ledger-internal-error' })
    expect(JSON.stringify(body)).not.toMatch(/stack|SQL|database|\.sqlite|Idempotency-Key|Internal error sentinel/i)
  })

  it('patches Settings before the first Account and locks both fields afterwards', async () => {
    await initialize()
    const patched = await authenticated('/api/ledger/settings', {
      method: 'PATCH',
      body: { expectedVersion: 1, timezone: 'UTC', baseCurrency: 'USD' },
    })
    expect(patched.status).toBe(200)
    expect(await json(patched)).toMatchObject({ timezone: 'UTC', baseCurrency: 'USD', version: 2 })

    const account = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ currency: 'USD' }),
      idempotencyKey: 'account-freeze',
    })
    expect(account.status).toBe(201)
    expect((await json(await authenticated('/api/ledger/settings'))).hasCreatedAccount).toBe(true)

    const timezone = await authenticated('/api/ledger/settings', {
      method: 'PATCH',
      body: { expectedVersion: 1, timezone: 'Asia/Shanghai' },
    })
    const currency = await authenticated('/api/ledger/settings', {
      method: 'PATCH',
      body: { expectedVersion: 1, baseCurrency: 'CNY' },
    })
    expect(timezone.status).toBe(409)
    expect(currency.status).toBe(409)
    expect(await json(timezone)).toMatchObject({ code: 'ledger-timezone-locked' })
    expect(await json(currency)).toMatchObject({ code: 'ledger-base-currency-locked' })
  })
})

describe('Ledger Account API', () => {
  it('creates Accounts with currentBalanceMinor, allows duplicate names, and hides archived rows by default', async () => {
    await initialize()
    const first = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ openingBalanceMinor: 100, name: 'Same name' }),
      idempotencyKey: 'account-one',
    })
    expect(first.status).toBe(201)
    const firstBody = await json(first)
    expect(firstBody).toMatchObject({ currentBalanceMinor: 100, name: 'Same name', version: 1 })

    const second = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Same name' }),
      idempotencyKey: 'account-two',
    })
    expect(second.status).toBe(201)
    const secondBody = await json(second)
    expect(secondBody.id).not.toBe(firstBody.id)

    const list = await authenticated('/api/ledger/accounts')
    expect(await json(list)).toHaveLength(2)

    const nonzeroArchive = await authenticated(`/api/ledger/accounts/${firstBody.id}/archive`, {
      method: 'POST',
      body: { expectedVersion: 1 },
    })
    expect(nonzeroArchive.status).toBe(409)
    expect(await json(nonzeroArchive)).toMatchObject({ code: 'ledger-account-nonzero-balance' })

    const archive = await authenticated(`/api/ledger/accounts/${secondBody.id}/archive`, {
      method: 'POST',
      body: { expectedVersion: 1 },
    })
    expect(archive.status).toBe(200)
    const archived = await json(archive)
    expect(archived.currentBalanceMinor).toBe(0)

    expect(await json(await authenticated('/api/ledger/accounts'))).toHaveLength(1)
    expect(await json(await authenticated('/api/ledger/accounts?includeArchived=true'))).toHaveLength(2)

    const archivedPatch = await authenticated(`/api/ledger/accounts/${secondBody.id}`, {
      method: 'PATCH',
      body: { expectedVersion: archived.version, openingBalanceMinor: 1 },
    })
    expect(archivedPatch.status).toBe(409)
    expect(await json(archivedPatch)).toMatchObject({ code: 'ledger-archived-account' })

    const renamed = await authenticated(`/api/ledger/accounts/${secondBody.id}`, {
      method: 'PATCH',
      body: { expectedVersion: archived.version, name: 'Restorable account' },
    })
    expect(renamed.status).toBe(200)
    const renamedBody = await json(renamed)
    const restored = await authenticated(`/api/ledger/accounts/${secondBody.id}/restore`, {
      method: 'POST',
      body: { expectedVersion: renamedBody.version },
    })
    expect(restored.status).toBe(200)
    const restoredBody = await json(restored)
    expect(restoredBody).toMatchObject({ archivedAt: null, version: renamedBody.version + 1 })

    const noOpRestore = await authenticated(`/api/ledger/accounts/${secondBody.id}/restore`, {
      method: 'POST',
      body: { expectedVersion: restoredBody.version },
    })
    expect(noOpRestore.status).toBe(200)
    expect((await json(noOpRestore)).version).toBe(restoredBody.version)
  })

  it('returns canonical conflicts and physically deletes only no-history Accounts', async () => {
    await initialize()
    const account = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody(),
      idempotencyKey: 'account-delete',
    })
    const accountBodyResponse = await json(account)
    const stale = await authenticated(`/api/ledger/accounts/${accountBodyResponse.id}/archive`, {
      method: 'POST',
      body: { expectedVersion: 99 },
    })
    expect(stale.status).toBe(409)
    expect(await json(stale)).toMatchObject({ code: 'ledger-version-conflict' })

    const deleted = await authenticated(`/api/ledger/accounts/${accountBodyResponse.id}`, {
      method: 'DELETE',
      body: { expectedVersion: 1 },
    })
    expect(deleted.status).toBe(200)
    expect(await json(deleted)).toEqual({ deleted: true, id: accountBodyResponse.id })

    const missing = await authenticated(`/api/ledger/accounts/${accountBodyResponse.id}`)
    expect(missing.status).toBe(404)
    expect(await json(missing)).toMatchObject({ code: 'ledger-not-found' })

    const historyAccount = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'History account' }),
      idempotencyKey: 'account-delete-history',
    })
    expect(historyAccount.status).toBe(201)
    const historyAccountBody = await json(historyAccount)
    const categories = await authenticated('/api/ledger/categories?kind=expense')
    const expenseCategory = (await json(categories))[0]
    const historyTransaction = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense',
        amountMinor: 1,
        accountId: historyAccountBody.id,
        categoryId: expenseCategory.id,
        occurredAt: Date.now(),
      },
      idempotencyKey: 'account-delete-history-transaction',
    })
    expect(historyTransaction.status).toBe(201)
    const historyTransactionBody = await json(historyTransaction)
    const softDeleted = await authenticated(`/api/ledger/transactions/${historyTransactionBody.id}`, {
      method: 'DELETE',
      body: { expectedVersion: historyTransactionBody.version },
    })
    expect(softDeleted.status).toBe(200)

    const historyDelete = await authenticated(`/api/ledger/accounts/${historyAccountBody.id}`, {
      method: 'DELETE',
      body: { expectedVersion: historyAccountBody.version },
    })
    expect(historyDelete.status).toBe(409)
    expect(await json(historyDelete)).toMatchObject({ code: 'ledger-account-has-history' })
    expect((db.prepare('SELECT has_created_account FROM ledger_settings').get() as { has_created_account: number }).has_created_account)
      .toBe(1)
  })
})

describe('Ledger Category API', () => {
  it('enforces normalized identity, archive/restore, kind filter, and physical delete history', async () => {
    await initialize()
    const created = await authenticated('/api/ledger/categories', {
      method: 'POST',
      body: categoryBody({ name: '  Foo  ' }),
      idempotencyKey: 'category-foo',
    })
    expect(created.status).toBe(201)
    const category = await json(created)
    expect(category.normalizedName).toBe('foo')

    const duplicate = await authenticated('/api/ledger/categories', {
      method: 'POST',
      body: categoryBody({ name: 'FOO' }),
      idempotencyKey: 'category-duplicate',
    })
    expect(duplicate.status).toBe(409)
    expect(await json(duplicate)).toMatchObject({ code: 'ledger-duplicate-category' })

    const income = await authenticated('/api/ledger/categories', {
      method: 'POST',
      body: categoryBody({ kind: 'income', name: 'FOO' }),
      idempotencyKey: 'category-income',
    })
    expect(income.status).toBe(201)
    expect((await json(income)).kind).toBe('income')

    const archived = await authenticated(`/api/ledger/categories/${category.id}/archive`, {
      method: 'POST',
      body: { expectedVersion: 1 },
    })
    expect(archived.status).toBe(200)
    const archivedBody = await json(archived)

    const archivedDuplicate = await authenticated('/api/ledger/categories', {
      method: 'POST',
      body: categoryBody({ name: 'foo' }),
      idempotencyKey: 'category-archived-duplicate',
    })
    expect(archivedDuplicate.status).toBe(409)

    const archivedPatch = await authenticated(`/api/ledger/categories/${category.id}`, {
      method: 'PATCH',
      body: { expectedVersion: archivedBody.version, name: 'changed' },
    })
    expect(archivedPatch.status).toBe(409)
    expect(await json(archivedPatch)).toMatchObject({ code: 'ledger-archived-category' })

    const restored = await authenticated(`/api/ledger/categories/${category.id}/restore`, {
      method: 'POST',
      body: { expectedVersion: archivedBody.version },
    })
    expect(restored.status).toBe(200)
    expect((await json(restored)).version).toBe(3)

    const expenses = await authenticated('/api/ledger/categories?kind=expense')
    const incomes = await authenticated('/api/ledger/categories?kind=income')
    expect((await json(expenses)).every((item: any) => item.kind === 'expense')).toBe(true)
    expect((await json(incomes)).every((item: any) => item.kind === 'income')).toBe(true)

    const deleted = await authenticated(`/api/ledger/categories/${category.id}`, {
      method: 'DELETE',
      body: { expectedVersion: 3 },
    })
    expect(deleted.status).toBe(200)
  })

  it('creates an Adjustment through the dedicated Account endpoint', async () => {
    await initialize()
    const account = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody(),
      idempotencyKey: 'account-adjust-boundary',
    })
    const accountValue = await json(account)
    const response = await authenticated(`/api/ledger/accounts/${accountValue.id}/adjust`, {
      method: 'POST',
      body: {
        targetBalanceMinor: 1,
        expectedCalculatedBalanceMinor: 0,
        occurredAt: Date.now(),
      },
      idempotencyKey: 'account-adjust-boundary',
    })
    expect(response.status).toBe(201)
    expect(await json(response)).toMatchObject({
      noOp: false,
      adjustment: {
        type: 'adjustment',
        amountMinor: 1,
        accountId: accountValue.id,
      },
      account: { currentBalanceMinor: 1 },
    })
  })
})

describe('Ledger Transaction and Adjustment API', () => {
  it('creates, replays, reads, patches, and terminally deletes a Transaction', async () => {
    await initialize()
    const accountResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Transaction account' }),
      idempotencyKey: 'transaction-account',
    })
    const account = await json(accountResponse)
    const categories = await authenticated('/api/ledger/categories?kind=expense')
    const expenseCategory = (await json(categories))[0]
    const requestBody = {
      type: 'expense',
      amountMinor: 250,
      accountId: account.id,
      categoryId: expenseCategory.id,
      occurredAt: Date.now(),
      location: '上海市静安区',
      payee: 'Market',
      note: 'Initial purchase',
    }

    const first = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: requestBody,
      idempotencyKey: 'transaction-replay',
    })
    const firstText = await first.text()
    expect(first.status).toBe(201)
    expect(first.headers.get('cache-control')).toBe('no-store')

    const replay = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: requestBody,
      idempotencyKey: 'transaction-replay',
    })
    expect(replay.status).toBe(201)
    expect(await replay.text()).toBe(firstText)

    const created = JSON.parse(firstText)
    expect(created.location).toBe('上海市静安区')
    const point = await authenticated(`/api/ledger/transactions/${created.id}`)
    expect(point.status).toBe(200)
    expect(await json(point)).toEqual(created)

    const patched = await authenticated(`/api/ledger/transactions/${created.id}`, {
      method: 'PATCH',
      body: { expectedVersion: 1, amountMinor: 300, location: '上海市徐汇区', note: 'Updated purchase' },
    })
    expect(patched.status).toBe(200)
    expect(await json(patched)).toMatchObject({ amountMinor: 300, location: '上海市徐汇区', note: 'Updated purchase', version: 2 })

    const typeChange = await authenticated(`/api/ledger/transactions/${created.id}`, {
      method: 'PATCH',
      body: { expectedVersion: 2, type: 'income' },
    })
    expect(typeChange.status).toBe(409)
    expect(await json(typeChange)).toMatchObject({ code: 'ledger-transaction-type-immutable' })

    const deleted = await authenticated(`/api/ledger/transactions/${created.id}`, {
      method: 'DELETE',
      body: { expectedVersion: 2 },
    })
    const deletedText = await deleted.text()
    expect(deleted.status).toBe(200)
    expect(JSON.parse(deletedText)).toMatchObject({ id: created.id, version: 3 })
    expect(JSON.parse(deletedText).deletedAt).not.toBeNull()

    const deletedPatch = await authenticated(`/api/ledger/transactions/${created.id}`, {
      method: 'PATCH',
      body: { expectedVersion: 3, note: 'must not change' },
    })
    expect(deletedPatch.status).toBe(409)
    expect(await json(deletedPatch)).toMatchObject({ code: 'ledger-transaction-deleted' })

    const repeatedDelete = await authenticated(`/api/ledger/transactions/${created.id}`, {
      method: 'DELETE',
      body: { expectedVersion: 1 },
    })
    expect(repeatedDelete.status).toBe(200)
    expect(await repeatedDelete.text()).toBe(deletedText)

    const listBoundary = await authenticated('/api/ledger/transactions')
    expect(listBoundary.status).toBe(200)
    expect(await json(listBoundary)).toMatchObject({
      transactions: [],
      page: { nextCursor: null },
    })
  })

  it('sets transaction statistics exclusion without changing rows or transaction versions', async () => {
    await initialize()
    const asset = await json(await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Statistics asset' }),
      idempotencyKey: 'statistics-api-asset',
    }))
    const wallet = await json(await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Statistics wallet', type: 'wallet' }),
      idempotencyKey: 'statistics-api-wallet',
    }))
    const liability = await json(await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Statistics loan', type: 'loan', nature: 'liability' }),
      idempotencyKey: 'statistics-api-liability',
    }))
    const categories = await json(await authenticated('/api/ledger/categories'))
    const expenseCategory = categories.find((category: any) => category.kind === 'expense')
    const expense = await json(await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense', amountMinor: 500, accountId: asset.id, categoryId: expenseCategory.id,
        occurredAt: Date.now(), payee: '社保扣款',
      },
      idempotencyKey: 'statistics-api-expense',
    }))
    const general = await json(await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'transfer', amountMinor: 10, fromAccountId: asset.id, toAccountId: wallet.id,
        occurredAt: Date.now(),
      },
      idempotencyKey: 'statistics-api-general',
    }))
    const repayment = await json(await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'transfer', transferKind: 'repayment', amountMinor: 1_000,
        fromAccountId: asset.id, toAccountId: liability.id, occurredAt: Date.now(),
      },
      idempotencyKey: 'statistics-api-repayment',
    }))
    const before = await json(await authenticated(`/api/ledger/transactions/${expense.id}`))

    expect(await request(`/api/ledger/transactions/${expense.id}/statistics-exclusion`, {
      method: 'PUT', body: {},
    })).toMatchObject({ status: 401 })

    const excluded = await authenticated(`/api/ledger/transactions/${expense.id}/statistics-exclusion`, {
      method: 'PUT', body: {},
    })
    expect(excluded.status).toBe(200)
    expect(await json(excluded)).toEqual({ transactionId: expense.id, excludedFromStatistics: true })
    expect(await json(await authenticated(`/api/ledger/transactions/${expense.id}/statistics-exclusion`, {
      method: 'PUT', body: {},
    }))).toEqual({ transactionId: expense.id, excludedFromStatistics: true })

    const after = await json(await authenticated(`/api/ledger/transactions/${expense.id}`))
    expect(after).toMatchObject({
      id: expense.id,
      excludedFromStatistics: true,
      version: before.version,
      updatedAt: before.updatedAt,
    })

    const page = await json(await authenticated('/api/ledger/transactions?limit=1'))
    expect(page.transactions).toHaveLength(1)
    expect(page.page).toMatchObject({
      total: 3,
      expenseMinor: 0,
      repaymentMinor: 1_000,
      statisticsExcludedCount: 1,
    })
    expect(page.page.total).toBeGreaterThan(page.transactions.length)
    expect((await json(await authenticated('/api/ledger/transactions?search=社保'))).transactions)
      .toEqual([expect.objectContaining({ id: expense.id, excludedFromStatistics: true })])

    const restored = await authenticated(`/api/ledger/transactions/${expense.id}/statistics-exclusion`, {
      method: 'DELETE', body: {},
    })
    expect(restored.status).toBe(200)
    expect(await json(restored)).toEqual({ transactionId: expense.id, excludedFromStatistics: false })
    expect(await json(await authenticated(`/api/ledger/transactions/${expense.id}/statistics-exclusion`, {
      method: 'DELETE', body: {},
    }))).toEqual({ transactionId: expense.id, excludedFromStatistics: false })

    const ineligible = await authenticated(`/api/ledger/transactions/${general.id}/statistics-exclusion`, {
      method: 'PUT', body: {},
    })
    expect(ineligible.status).toBe(400)
    expect(await json(ineligible)).toMatchObject({ code: 'ledger-validation-failed' })

    const grouped = await json(await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'transfer', transferKind: 'repayment', amountMinor: 300, feeMinor: 20,
        fromAccountId: asset.id, toAccountId: liability.id, occurredAt: Date.now(),
      },
      idempotencyKey: 'statistics-api-grouped',
    }))
    const groupedRows = await json(await authenticated(`/api/ledger/transactions?groupId=${grouped.groupId}`))
    const companion = groupedRows.transactions.find((row: any) => row.type === 'expense')
    expect(companion).toBeDefined()
    expect(await json(await authenticated(`/api/ledger/transactions/${companion.id}/statistics-exclusion`, {
      method: 'PUT', body: {},
    }))).toEqual({ transactionId: companion.id, excludedFromStatistics: true })

    const deleted = await authenticated(`/api/ledger/transactions/${expense.id}`, {
      method: 'DELETE', body: { expectedVersion: before.version },
    })
    expect(deleted.status).toBe(200)
    const deletedToggle = await authenticated(`/api/ledger/transactions/${expense.id}/statistics-exclusion`, {
      method: 'PUT', body: {},
    })
    expect(deletedToggle.status).toBe(409)
    expect(await json(deletedToggle)).toMatchObject({ code: 'ledger-transaction-deleted' })
    expect(repayment.type).toBe('transfer')
  })

  it('uses one-row Transfer effects and exposes Adjustment no-op/conflict responses', async () => {
    await initialize()
    const assetResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Bank', openingBalanceMinor: 100 }),
      idempotencyKey: 'transfer-asset',
    })
    const liabilityResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({
        name: 'Card',
        type: 'credit_card',
        nature: 'liability',
      }),
      idempotencyKey: 'transfer-liability',
    })
    const asset = await json(assetResponse)
    const liability = await json(liabilityResponse)

    const transfer = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'transfer',
        amountMinor: 50,
        fromAccountId: asset.id,
        toAccountId: liability.id,
        occurredAt: Date.now(),
        note: 'Repayment',
      },
      idempotencyKey: 'transfer-api',
    })
    expect(transfer.status).toBe(201)
    expect(await json(transfer)).toMatchObject({
      type: 'transfer',
      fromAccountId: asset.id,
      toAccountId: liability.id,
    })

    expect(await json(await authenticated(`/api/ledger/accounts/${asset.id}`)))
      .toMatchObject({ currentBalanceMinor: 50 })
    expect(await json(await authenticated(`/api/ledger/accounts/${liability.id}`)))
      .toMatchObject({ currentBalanceMinor: -50 })

    const noOpOccurredAt = Date.now()
    const noOpRequest = {
      targetBalanceMinor: 50,
      expectedCalculatedBalanceMinor: 50,
      occurredAt: noOpOccurredAt,
      note: 'already reconciled',
    }
    const noOp = await authenticated(`/api/ledger/accounts/${asset.id}/adjust`, {
      method: 'POST',
      body: noOpRequest,
      idempotencyKey: 'adjustment-api-no-op',
    })
    const noOpText = await noOp.text()
    expect(noOp.status).toBe(200)
    expect(JSON.parse(noOpText)).toMatchObject({ adjustment: null, noOp: true })

    const applied = await authenticated(`/api/ledger/accounts/${liability.id}/adjust`, {
      method: 'POST',
      body: {
        targetBalanceMinor: -40,
        expectedCalculatedBalanceMinor: -50,
        occurredAt: Date.now(),
        note: 'card reconciliation',
      },
      idempotencyKey: 'adjustment-api-applied',
    })
    expect(applied.status).toBe(201)
    expect(await json(applied)).toMatchObject({
      noOp: false,
      adjustment: { type: 'adjustment', amountMinor: 10, accountId: liability.id },
      account: { currentBalanceMinor: -40 },
    })

    const stale = await authenticated(`/api/ledger/accounts/${liability.id}/adjust`, {
      method: 'POST',
      body: {
        targetBalanceMinor: -30,
        expectedCalculatedBalanceMinor: -50,
        occurredAt: Date.now(),
        note: 'stale attempt',
      },
      idempotencyKey: 'adjustment-api-stale',
    })
    expect(stale.status).toBe(409)
    expect(await json(stale)).toMatchObject({ code: 'ledger-balance-conflict' })

    const noOpReplay = await authenticated(`/api/ledger/accounts/${asset.id}/adjust`, {
      method: 'POST',
      body: noOpRequest,
      idempotencyKey: 'adjustment-api-no-op',
    })
    expect(noOpReplay.status).toBe(200)
    expect(await noOpReplay.text()).toBe(noOpText)
  })

  it('rejects generic Adjustment requests and preserves canonical cross-row errors', async () => {
    await initialize()
    const accountResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody(),
      idempotencyKey: 'transaction-validation-account',
    })
    const account = await json(accountResponse)
    const expenseCategories = await authenticated('/api/ledger/categories?kind=expense')
    const incomeCategories = await authenticated('/api/ledger/categories?kind=income')
    const expenseCategory = (await json(expenseCategories))[0]
    const incomeCategory = (await json(incomeCategories))[0]

    const genericAdjustment = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'adjustment',
        accountId: account.id,
        targetBalanceMinor: 1,
        expectedCalculatedBalanceMinor: 0,
        occurredAt: Date.now(),
      },
      idempotencyKey: 'generic-adjustment-api',
    })
    expect(genericAdjustment.status).toBe(400)
    expect(await json(genericAdjustment)).toMatchObject({ code: 'ledger-validation-failed' })

    const wrongKind = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense',
        amountMinor: 1,
        accountId: account.id,
        categoryId: incomeCategory.id,
        occurredAt: Date.now(),
      },
      idempotencyKey: 'wrong-category-kind-api',
    })
    expect(wrongKind.status).toBe(409)
    expect(await json(wrongKind)).toMatchObject({ code: 'ledger-category-kind-mismatch' })

    const missingTransactionKey = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense',
        amountMinor: 1,
        accountId: account.id,
        categoryId: expenseCategory.id,
        occurredAt: Date.now(),
      },
    })
    expect(missingTransactionKey.status).toBe(400)
    expect(await json(missingTransactionKey)).toMatchObject({ code: 'ledger-validation-failed' })

    const missingAdjustmentKey = await authenticated(`/api/ledger/accounts/${account.id}/adjust`, {
      method: 'POST',
      body: {
        targetBalanceMinor: 0,
        expectedCalculatedBalanceMinor: 0,
        occurredAt: Date.now(),
      },
    })
    expect(missingAdjustmentKey.status).toBe(400)
    expect(await json(missingAdjustmentKey)).toMatchObject({ code: 'ledger-validation-failed' })

    const valid = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense',
        amountMinor: 1,
        accountId: account.id,
        categoryId: expenseCategory.id,
        occurredAt: Date.now(),
      },
      idempotencyKey: 'valid-after-error-api',
    })
    expect(valid.status).toBe(201)
  })
})

describe('Ledger query and projection API', () => {
  it('serves filtered paged transaction lists and Account Detail projections', async () => {
    await initialize()
    const bankResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Projection bank', openingBalanceMinor: 100 }),
      idempotencyKey: 'projection-bank',
    })
    const cardResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Projection card', type: 'credit_card', nature: 'liability' }),
      idempotencyKey: 'projection-card',
    })
    const bank = await json(bankResponse)
    const card = await json(cardResponse)
    const categories = await json(await authenticated('/api/ledger/categories?includeArchived=true'))
    const expenseCategory = categories.find((candidate: any) => candidate.kind === 'expense')
    const incomeCategory = categories.find((candidate: any) => candidate.kind === 'income')
    const current = Date.now() - 1_000
    const old = Date.parse('2026-01-15T03:00:00.000Z')

    const expense = await json(await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense', amountMinor: 10, accountId: bank.id, categoryId: expenseCategory.id,
        occurredAt: current, payee: '100%', note: 'literal _ note',
      },
      idempotencyKey: 'projection-expense',
    }))
    const transfer = await json(await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'transfer', amountMinor: 20, fromAccountId: bank.id, toAccountId: card.id,
        occurredAt: current + 1, note: 'repayment',
      },
      idempotencyKey: 'projection-transfer',
    }))
    const income = await json(await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'income', amountMinor: 100, accountId: bank.id, categoryId: incomeCategory.id,
        occurredAt: old, payee: 'Old income',
      },
      idempotencyKey: 'projection-income',
    }))
    const adjustment = await json(await authenticated(`/api/ledger/accounts/${card.id}/adjust`, {
      method: 'POST',
      body: {
        targetBalanceMinor: -15,
        expectedCalculatedBalanceMinor: -20,
        occurredAt: current + 2,
        note: 'reconcile',
      },
      idempotencyKey: 'projection-adjustment',
    }))

    const firstPage = await authenticated('/api/ledger/transactions?limit=2')
    expect(firstPage.status).toBe(200)
    expect(firstPage.headers.get('cache-control')).toBe('no-store')
    const firstBody = await json(firstPage)
    expect(firstBody.transactions).toHaveLength(2)
    expect(firstBody.page).toMatchObject({
      nextCursor: expect.any(String),
      total: 4,
      incomeMinor: 100,
      expenseMinor: 10,
    })
    const secondPage = await authenticated(
      `/api/ledger/transactions?limit=2&cursor=${encodeURIComponent(firstBody.page.nextCursor)}`,
    )
    const secondBody = await json(secondPage)
    expect(secondPage.status).toBe(200)
    expect(new Set([
      ...firstBody.transactions.map((row: any) => row.id),
      ...secondBody.transactions.map((row: any) => row.id),
    ]).size).toBe(4)
    const offsetBody = await json(await authenticated('/api/ledger/transactions?limit=2&offset=2'))
    expect(offsetBody.transactions.map((row: any) => row.id))
      .toEqual(secondBody.transactions.map((row: any) => row.id))
    expect(offsetBody.page.total).toBe(4)

    const accountPage = await authenticated(`/api/ledger/accounts/${card.id}/transactions?limit=1`)
    expect(accountPage.status).toBe(200)
    expect(await json(accountPage)).toMatchObject({
      account: { id: card.id, currentBalanceMinor: -15 },
      hasHistory: true,
      movement: { balanceIncreaseMinor: 0, balanceDecreaseMinor: 20 },
      transactions: [expect.objectContaining({ id: adjustment.adjustment.id })],
      transactionBalances: [{ transactionId: adjustment.adjustment.id, balanceMinor: -15 }],
      page: { nextCursor: expect.any(String) },
    })

    const accountTrend = await authenticated(`/api/ledger/accounts/${bank.id}/balance-trend?range=7`)
    expect(accountTrend.status).toBe(200)
    const accountTrendBody = await json(accountTrend)
    expect(accountTrendBody).toMatchObject({
      range: 7,
      points: expect.arrayContaining([
        expect.objectContaining({ date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }),
      ]),
    })
    expect(accountTrendBody.points).toHaveLength(7)

    const invalidAccountTrend = await authenticated(`/api/ledger/accounts/${bank.id}/balance-trend?range=8`)
    expect(invalidAccountTrend.status).toBe(400)
    expect(await json(invalidAccountTrend)).toMatchObject({ code: 'ledger-validation-failed' })

    const accountFilter = await authenticated(`/api/ledger/transactions?accountId=${encodeURIComponent(card.id)}`)
    expect((await json(accountFilter)).transactions.map((row: any) => row.id)).toEqual([
      adjustment.adjustment.id,
      transfer.id,
    ])
    const categoryFilter = await authenticated(
      `/api/ledger/transactions?categoryId=${encodeURIComponent(expenseCategory.id)}`,
    )
    expect((await json(categoryFilter)).transactions.map((row: any) => row.id)).toEqual([expense.id])

    const literalSearch = await authenticated('/api/ledger/transactions?search=100%25')
    expect((await json(literalSearch)).transactions.map((row: any) => row.id)).toEqual([expense.id])
    const byId = await json(await authenticated(`/api/ledger/transactions?search=${encodeURIComponent(`  ${expense.id.toUpperCase()}  `)}`))
    expect(byId.transactions.map((row: { id: string }) => row.id)).toEqual([expense.id])
    expect(byId.page.total).toBe(1)
    const fragment = encodeURIComponent(transfer.id.slice(-12).toUpperCase())
    const byPartialId = await json(await authenticated(`/api/ledger/transactions?search=${fragment}`))
    expect(byPartialId.transactions.map((row: { id: string }) => row.id)).toEqual([transfer.id])
    const outOfScope = await json(await authenticated(`/api/ledger/transactions?search=${fragment}&type=income`))
    expect(outOfScope.transactions).toEqual([])
    const malformedCursor = await authenticated('/api/ledger/transactions?cursor=broken')
    expect(malformedCursor.status).toBe(400)
    expect(await json(malformedCursor)).toMatchObject({ code: 'ledger-validation-failed' })
    expect(income.type).toBe('income')
  })

  it('returns full grouped repayment analytics when any visible amount matches search', async () => {
    await initialize()
    const bank = await json(await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Grouped summary bank', openingBalanceMinor: 500_000 }),
      idempotencyKey: 'grouped-summary-api-bank',
    }))
    const loan = await json(await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Grouped summary loan', type: 'loan', nature: 'liability' }),
      idempotencyKey: 'grouped-summary-api-loan',
    }))
    const categories = await json(await authenticated('/api/ledger/categories'))
    const interestCategory = categories.find((item: any) => item.systemKey === 'interest')
    const repayment = await json(await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'transfer', transferKind: 'repayment', amountMinor: 150_000, feeMinor: 30_000,
        fromAccountId: bank.id, toAccountId: loan.id, occurredAt: Date.now(),
      },
      idempotencyKey: 'grouped-summary-api-repayment',
    }))

    const expectedSummary = {
      total: 1,
      incomeMinor: 0,
      expenseMinor: 30_000,
      repaymentMinor: 150_000,
      statisticsExcludedCount: 0,
    }
    const before = await json(await authenticated('/api/ledger/accounts'))
    for (const amount of ['1800.00', '1500.00', '300.00', '支出']) {
      const response = await authenticated(`/api/ledger/transactions?search=${encodeURIComponent(amount)}&limit=1`)
      expect(response.status).toBe(200)
      expect(await json(response)).toMatchObject({
        transactions: [expect.objectContaining({ id: repayment.id })],
        page: expectedSummary,
      })
    }

    const paged = await json(await authenticated(
      '/api/ledger/transactions?search=1500.00&limit=1&offset=1&sortBy=amount&sortDirection=asc',
    ))
    expect(paged.transactions).toEqual([])
    expect(paged.page).toMatchObject(expectedSummary)

    const destinationAccount = await json(await authenticated(
      `/api/ledger/transactions?search=1800.00&accountId=${encodeURIComponent(loan.id)}`,
    ))
    expect(destinationAccount).toMatchObject({
      transactions: [expect.objectContaining({ id: repayment.id })],
      page: expectedSummary,
    })

    const category = await json(await authenticated(
      `/api/ledger/transactions?search=1800.00&categoryId=${encodeURIComponent(interestCategory.id)}`,
    ))
    expect(category).toMatchObject({
      transactions: [expect.objectContaining({ id: repayment.id })],
      page: { total: 1, expenseMinor: 30_000, repaymentMinor: 0 },
    })

    const after = await json(await authenticated('/api/ledger/accounts'))
    expect(after).toEqual(before)
  })

  it('serves the analysis export as one owner-scoped DTO without account card numbers', async () => {
    await initialize()
    const accountResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Export account', openingBalanceMinor: 1_000, cardNumber: '6222000012345678' }),
      idempotencyKey: 'analysis-export-account',
    })
    expect(accountResponse.status).toBe(201)
    const account = await json(accountResponse)
    const categories = await json(await authenticated('/api/ledger/categories'))
    const expenseCategory = categories.find((candidate: any) => candidate.kind === 'expense')
    const transactionResponse = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense', amountMinor: 100, accountId: account.id,
        categoryId: expenseCategory.id, occurredAt: Date.now(), payee: 'Export expense',
      },
      idempotencyKey: 'analysis-export-expense',
    })
    expect(transactionResponse.status).toBe(201)
    const transaction = await json(transactionResponse)
    const excluded = await authenticated(`/api/ledger/transactions/${transaction.id}/statistics-exclusion`, {
      method: 'PUT', body: {},
    })
    expect(excluded.status).toBe(200)
    const deletedResponse = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense', amountMinor: 20, accountId: account.id,
        categoryId: expenseCategory.id, occurredAt: Date.now(), payee: 'Deleted expense',
      },
      idempotencyKey: 'analysis-export-deleted-expense',
    })
    const deletedTransaction = await json(deletedResponse)
    const deleted = await authenticated(`/api/ledger/transactions/${deletedTransaction.id}`, {
      method: 'DELETE', body: { expectedVersion: deletedTransaction.version },
    })
    expect(deleted.status).toBe(200)

    const response = await authenticated('/api/ledger/analysis-export')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const snapshot = await json(response)
    expect(Object.keys(snapshot)).toEqual(['version', 'exportedAt', 'currency', 'timezone', 'accounts', 'transactions'])
    expect(snapshot.accounts).toHaveLength(1)
    expect(snapshot.accounts[0]).toMatchObject({ id: account.id, currentBalanceMinor: 900 })
    expect(snapshot.accounts[0]).not.toHaveProperty('cardNumber')
    expect(snapshot.transactions).toEqual([
      expect.objectContaining({
        id: transaction.id, amountMinor: 100, excludedFromStatistics: true,
        categoryName: expenseCategory.name,
      }),
    ])
    expect(snapshot.transactions.find((row: any) => row.id === deletedTransaction.id)).toBeUndefined()
  })

  it('serves a separate owner-only read-only exchange snapshot with no-store', async () => {
    await initialize()
    expect((await request('/api/ledger/exchange-export')).status).toBe(401)
    expect((await authenticated('/api/ledger/exchange-export')).status).toBe(409)
    const pairing = { id: '11111111-1111-4111-8111-111111111111', origin: 'new-instance' }
    db.prepare("INSERT INTO settings(key,value) VALUES ('storage.pairing',?)").run(JSON.stringify(pairing))
    try {
      const response = await authenticated('/api/ledger/exchange-export')
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const snapshot = await json(response)
      expect(snapshot).toMatchObject({
        format: 'nuvyn-ledger-exchange', version: 1,
        state: { settings: { baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }, accounts: [], transactions: [] },
      })
      expect(snapshot.fingerprint).toMatch(/^[0-9a-f]{64}$/)
      expect((await authenticated('/api/ledger/exchange-export', { method: 'POST', body: {} })).status).toBe(404)
      expect((await json(await authenticated('/api/ledger/analysis-export'))).format).toBeUndefined()
      expect((await json(await authenticated('/api/ledger/exchange-export'))).fingerprint).toBe(snapshot.fingerprint)
    } finally {
      db.prepare("DELETE FROM settings WHERE key='storage.pairing'").run()
    }
  })

  it('previews owner-only exchange changes without mutation and returns a complete plan', async () => {
    await initialize()
    const path = '/api/ledger/exchange-preview'
    expect((await request(path, { method: 'POST', body: {} })).status).toBe(401)
    db.prepare("INSERT INTO settings(key,value) VALUES ('storage.pairing',?)").run(JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', origin: 'new-instance' }))
    try {
      const account = await json(await authenticated('/api/ledger/accounts', { method: 'POST', idempotencyKey: 'preview-account', body: accountBody() }))
      const categories = await json(await authenticated('/api/ledger/categories'))
      const category = categories.find((row: any) => row.kind === 'expense')
      const transaction = await json(await authenticated('/api/ledger/transactions', { method: 'POST', idempotencyKey: 'preview-expense',
        body: { type: 'expense', amountMinor: 123, accountId: account.id, categoryId: category.id, occurredAt: Date.now(), payee: '原始' } }))
      const snapshot = await json(await authenticated('/api/ledger/exchange-export'))
      const before = db.prepare('SELECT * FROM ledger_transactions').all()
      const journal = db.prepare('SELECT * FROM ledger_ai_changes ORDER BY revision').all()
      const proposal = { format: 'nuvyn-ledger-changeset', version: 1,
        baseline: { sourceLedgerId: snapshot.state.sourceLedgerId, fingerprint: snapshot.fingerprint },
        changes: [{ kind: 'transaction', id: transaction.id, expectedVersion: transaction.version, fields: { payee: '整理' } }],
        categoryMappings: [] }
      const crossSite = await app.fetch(new Request('http://localhost' + path, {
        method: 'POST', headers: { Cookie: auth.cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: JSON.stringify(proposal),
      }))
      expect(crossSite.status).toBe(403)
      // Force session maintenance to be due. A fresh session hides auth writes.
      db.prepare('UPDATE auth_sessions SET last_seen_at=0 WHERE id=?').run(auth.session.id)
      const changes = () => db.prepare('SELECT total_changes()').pluck().get()
      const beforePreview = changes()
      const response = await authenticated(path, { method: 'POST', body: proposal })
      expect(response.status).toBe(200)
      expect(changes()).toBe(beforePreview)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const plan = await json(response)
      expect(plan).toMatchObject({ overview: { canContinue: true, logicalTransactions: 1, atomicTransactions: 1 },
        differences: [expect.objectContaining({ id: transaction.id, expectedVersion: transaction.version })] })
      expect(plan.reconciliation.before).toEqual(plan.reconciliation.after)
      expect(plan).not.toHaveProperty('page')
      expect(response.headers.get('content-type')).toContain('application/json')
      expect(await json(await authenticated(path, { method: 'POST', body: { ...proposal, baseline: { ...proposal.baseline, fingerprint: '0'.repeat(64) } } }))).toMatchObject({ code: 'ledger-exchange-baseline-stale' })
      const oversized = await app.fetch(new Request('http://localhost' + path, {
        method: 'POST', headers: { Cookie: auth.cookie, 'Content-Type': 'application/json', 'Content-Length': String(2 * 1024 * 1024 + 1) }, body: '{}',
      }))
      expect(oversized.status).toBe(413)
      expect(await json(oversized)).toMatchObject({ code: 'ledger-exchange-limit' })
      expect(db.prepare('SELECT * FROM ledger_transactions').all()).toEqual(before)
      expect(db.prepare('SELECT * FROM ledger_ai_changes ORDER BY revision').all()).toEqual(journal)
      expect((await json(await authenticated('/api/ledger/exchange-export'))).fingerprint).toBe(snapshot.fingerprint)
      expect(changes()).toBe(beforePreview)
      expect((await authenticated('/api/ledger/exchange-apply', { method: 'POST', body: proposal })).status).toBe(400)
    } finally {
      db.prepare("DELETE FROM settings WHERE key='storage.pairing'").run()
    }
  })

  it('withholds the private preview when the owner session is revoked after snapshot capture', async () => {
    await initialize()
    db.prepare("INSERT INTO settings(key,value) VALUES ('storage.pairing',?)").run(JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', origin: 'new-instance' }))
    const serialize = db.serialize.bind(db)
    const capture = vi.spyOn(db, 'serialize').mockImplementationOnce(() => {
      const image = serialize()
      db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE id=?').run(Date.now(), auth.session.id)
      return image
    })
    try {
      const snapshot = await json(await authenticated('/api/ledger/exchange-export'))
      const response = await authenticated('/api/ledger/exchange-preview', { method: 'POST', body: {
        format: 'nuvyn-ledger-changeset', version: 1,
        baseline: { sourceLedgerId: snapshot.state.sourceLedgerId, fingerprint: snapshot.fingerprint },
        changes: [], categoryMappings: [],
      } })
      expect(capture).toHaveBeenCalledOnce()
      expect(response.status).toBe(409)
      expect(await json(response)).toMatchObject({ code: 'ledger-exchange-instance-changed' })
    } finally {
      capture.mockRestore()
      db.prepare('UPDATE auth_sessions SET revoked_at=NULL WHERE id=?').run(auth.session.id)
      db.prepare("DELETE FROM settings WHERE key='storage.pairing'").run()
    }
  })

  it('returns all 101 preview differences in a single response without server pagination', async () => {
    await initialize()
    db.prepare("INSERT INTO settings(key,value) VALUES ('storage.pairing',?)").run(JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', origin: 'new-instance' }))
    try {
      const account = await json(await authenticated('/api/ledger/accounts', { method: 'POST', idempotencyKey: 'preview-pages-account', body: accountBody() }))
      const categories = await json(await authenticated('/api/ledger/categories'))
      const category = categories.find((row: any) => row.kind === 'expense')
      const repository = createLedgerRepository(db)
      const instant = Date.now()
      db.transaction(() => {
        for (let i = 0; i < 101; i++) repository.insertTransaction({ id: 'page-fixture-' + String(i).padStart(3, '0'), type: 'expense',
          accountId: account.id, categoryId: category.id, amountMinor: 1, occurredAt: instant,
          deletedAt: null, createdAt: instant, updatedAt: instant, version: 1, note: '', location: '', payee: '原始' })
      })()
      const snapshot = await json(await authenticated('/api/ledger/exchange-export'))
      const proposal = { format: 'nuvyn-ledger-changeset', version: 1, baseline: { sourceLedgerId: snapshot.state.sourceLedgerId, fingerprint: snapshot.fingerprint },
        changes: snapshot.state.transactions.map((row: any) => ({ kind: 'transaction', id: row.id, expectedVersion: row.version, fields: { note: '整理' } })), categoryMappings: [] }
      const serialize = vi.spyOn(db, 'serialize')
      let complete: any
      try {
        complete = await json(await authenticated('/api/ledger/exchange-preview', { method: 'POST', body: proposal }))
        expect(serialize).toHaveBeenCalledTimes(1)
      } finally { serialize.mockRestore() }
      expect(complete).not.toHaveProperty('page')
      expect(complete.overview.logicalTransactions).toBe(101)
      expect(complete.differences).toHaveLength(101)
      expect(complete.differences.map((row: any) => row.id)).toEqual(snapshot.state.transactions.map((row: any) => row.id))
      expect(complete.executionOrder.map((row: any) => row.id)).toEqual(snapshot.state.transactions.map((row: any) => row.id))
      expect(complete.reconciliation.equal).toBe(true)
      expect((await json(await authenticated('/api/ledger/exchange-export'))).fingerprint).toBe(snapshot.fingerprint)
    } finally { db.prepare("DELETE FROM settings WHERE key='storage.pairing'").run() }
  })

  it('serves live Overview and custom calendar-month trend projections', async () => {
    await initialize()
    const accountResponse = await authenticated('/api/ledger/accounts', {
      method: 'POST',
      body: accountBody({ name: 'Overview account', openingBalanceMinor: 100 }),
      idempotencyKey: 'overview-account',
    })
    const account = await json(accountResponse)
    const categories = await json(await authenticated('/api/ledger/categories'))
    const expenseCategory = categories.find((candidate: any) => candidate.kind === 'expense')
    const incomeCategory = categories.find((candidate: any) => candidate.kind === 'income')
    const current = Date.now() - 1_000
    await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'income', amountMinor: 100, accountId: account.id, categoryId: incomeCategory.id,
        occurredAt: Date.parse('2026-01-15T03:00:00.000Z'),
      },
      idempotencyKey: 'overview-old-income',
    })
    const expense = await authenticated('/api/ledger/transactions', {
      method: 'POST',
      body: {
        type: 'expense', amountMinor: 25, accountId: account.id, categoryId: expenseCategory.id,
        occurredAt: current,
      },
      idempotencyKey: 'overview-current-expense',
    })
    expect(expense.status).toBe(201)

    const all = await json(await authenticated('/api/ledger/overview?scope=all'))
    const today = await json(await authenticated('/api/ledger/overview?scope=today'))
    const historical = await json(await authenticated('/api/ledger/overview?scope=month&anchorDate=2026-08-20'))
    expect(all).toMatchObject({
      currency: 'CNY',
      currencyExponent: 2,
      assetTotalMinor: 175,
      liabilityTotalMinor: 0,
      netWorthMinor: 175,
      cashflow: { incomeMinor: 100, expenseMinor: 25, repaymentMinor: 0, balanceMinor: 75 },
    })
    expect(today.cashflow).toEqual({ incomeMinor: 0, expenseMinor: 25, repaymentMinor: 0, balanceMinor: -25 })
    expect(historical.context).toMatchObject({
      anchorDate: '2026-08-20',
      scope: 'month',
      isToday: false,
    })
    expect(historical.cashflow).toEqual({ incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0, balanceMinor: 0 })
    for (const key of [
      'currency', 'currencyExponent', 'assetTotalMinor', 'liabilityTotalMinor', 'netWorthMinor',
      'accounts', 'periods', 'trend', 'recentTransactions',
    ]) {
      expect(today[key]).toEqual(all[key])
    }
    expect(all.periods.map((period: any) => period.period)).toEqual(['today', 'week', 'month', 'year'])
    expect(all.recentTransactions).toHaveLength(2)

    const invalidAnchor = await authenticated('/api/ledger/overview?scope=month&anchorDate=2026-02-30')
    expect(invalidAnchor.status).toBe(400)
    expect(await json(invalidAnchor)).toMatchObject({
      code: 'ledger-validation-failed',
      details: { field: 'anchorDate' },
    })
    const futureAnchor = await authenticated('/api/ledger/overview?scope=month&anchorDate=2999-01-01')
    expect(futureAnchor.status).toBe(400)
    expect(await json(futureAnchor)).toMatchObject({
      code: 'ledger-validation-failed',
      details: { field: 'anchorDate' },
    })

    const trend = await authenticated('/api/ledger/trend?months=3')
    expect(trend.status).toBe(200)
    expect((await json(trend)).map((point: any) => point.month)).toEqual(
      calendarMonthRanges(3, current, 'Asia/Shanghai').map((range) => range.month),
    )
    const invalidMonths = await authenticated('/api/ledger/trend?months=0')
    expect(invalidMonths.status).toBe(400)
    expect(await json(invalidMonths)).toMatchObject({ code: 'ledger-validation-failed' })
  })
  it('exposes an owner-only, validated and uncached wealth projection', async () => {
    expect((await request('/api/ledger/wealth-trend')).status).toBe(401)
    expect((await authenticated('/api/ledger/wealth-trend')).status).toBe(404)
    await initialize()
    for (const query of ['months=0', 'months=1.5', 'anchorDate=2024-02-30', 'anchorDate=2999-01-01']) {
      expect((await authenticated(`/api/ledger/wealth-trend?${query}`)).status).toBe(400)
    }
    const response = await authenticated('/api/ledger/wealth-trend?months=1&anchorDate=2024-02-29')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await json(response)).toEqual({
      currency: 'CNY', currencyExponent: 2, timezone: 'Asia/Shanghai', anchorDate: '2024-02-29',
      points: [{
        month: '2024-02', asOf: Date.parse('2024-03-01T00:00:00+08:00') - 1, isPartial: false,
        hasData: false, assetTotalMinor: null, liabilityTotalMinor: null, netWorthMinor: null,
      }],
    })
  })

  it('exposes an owner-only, validated and uncached finance calendar projection', async () => {
    const calendarQuery = 'month=2026-09&from=2026-08-31&to=2026-10-11'
    expect((await request(`/api/ledger/finance-calendar?${calendarQuery}`)).status).toBe(401)
    expect((await authenticated(`/api/ledger/finance-calendar?${calendarQuery}`)).status).toBe(404)
    await initialize()

    for (const month of ['', '2026-9', '2026-13', '2026-02-30']) {
      expect((await authenticated(`/api/ledger/finance-calendar?month=${month}&from=2026-08-31&to=2026-10-11`)).status).toBe(400)
    }
    for (const query of [
      'month=2026-09',
      'month=2026-09&from=2026-08-31&to=not-a-date',
      'month=2026-09&from=2026-08-31&to=2026-10-10',
      'month=2026-09&from=2026-09-02&to=2026-10-13',
    ]) {
      expect((await authenticated(`/api/ledger/finance-calendar?${query}`)).status).toBe(400)
    }

    const response = await authenticated(`/api/ledger/finance-calendar?${calendarQuery}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const result = await json(response)
    expect(result).toMatchObject({
      month: '2026-09', visibleStartDate: '2026-08-31', visibleEndDate: '2026-10-11',
      currency: 'CNY', currencyExponent: 2, timezone: 'Asia/Shanghai',
      incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0,
    })
    expect(result.days).toHaveLength(42)
    expect(result.days[0]).toEqual({ date: '2026-08-31', incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0 })
    expect(result.days[1]).toEqual({ date: '2026-09-01', incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0 })
    expect(result.days.at(-1)).toEqual({ date: '2026-10-11', incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0 })
  })

})
