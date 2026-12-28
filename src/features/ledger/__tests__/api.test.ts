// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authFetch } from '../../../lib/auth-session'
import {
  applyLedgerChangeSet,
  createLedgerTransaction,
  getLedgerAccountBalanceTrend,
  getLedgerAccountTransactions,
  getLedgerAnalysisExport,
  getLedgerFinanceCalendar,
  getLedgerOverview,
  getLedgerWealthTrend,
  getLedgerSettings,
  listLedgerTransactions,
  setLedgerTransactionStatisticsExcluded,
} from '../api'
import { LedgerApiError } from '../ledgerErrors'

vi.mock('../../../lib/auth-session', () => ({
  authFetch: vi.fn(),
}))

const mockedAuthFetch = vi.mocked(authFetch)

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function rawResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const expensePayload = {
  type: 'expense' as const,
  amountMinor: 3800,
  accountId: 'account-1',
  categoryId: 'category-1',
  occurredAt: 1_700_000_000_000,
  payee: '',
  note: '',
}

describe('Ledger frontend API boundary', () => {
  beforeEach(() => mockedAuthFetch.mockReset())

  it('requires a committed 201 receipt with coherent fields before resolving Apply', async () => {
    const baseline = { fingerprint: 'a'.repeat(64), sourceLedgerId: 'b'.repeat(64) }
    const input = {
      changeSet: { format: 'nuvyn-ledger-changeset', version: 1, baseline, categoryMappings: [],
        changes: [{ kind: 'account', id: 'a', expectedVersion: 1, name: 'New' }] },
      confirmed: true, confirmedChangeSetFingerprint: 'c'.repeat(64), confirmedPlanFingerprint: 'd'.repeat(64),
      asOf: '2026-01-01T00:00:00.000Z', backup: { backupId: '12345678-1234-4234-8234-123456789012',
        proof: 'e'.repeat(64), expiresAt: Date.parse('2026-01-01T00:10:00.000Z') },
    } as const
    const receipt = {
      status: 'applied', idempotencyKey: 'key', originalFingerprint: baseline.fingerprint,
      resultFingerprint: 'f'.repeat(64), planFingerprint: input.confirmedPlanFingerprint,
      backupId: input.backup.backupId, reconciliationPassed: true, committedAt: '2026-01-01T00:00:01.000Z',
      changed: { accounts: 1, categories: 0, logicalTransactions: 0, atomicTransactions: 0, mappings: 0, noOps: 0 },
    }
    const send = () => applyLedgerChangeSet(input, 'key', new AbortController().signal)
    for (const invalid of [response(receipt, 202), response({ ...receipt, error: 'failed' }, 201),
      response({ ...receipt, resultFingerprint: baseline.fingerprint }, 201),
      response({ ...receipt, committedAt: '2025-01-01' }, 201),
      response({ ...receipt, changed: { ...receipt.changed, accounts: 0 } }, 201),
      response({ ...receipt, idempotencyKey: 'other' }, 201)]) {
      mockedAuthFetch.mockResolvedValueOnce(invalid)
      await expect(send()).rejects.toMatchObject({ code: 'ledger-malformed-response', requiresIdempotentReplay: true })
    }
    mockedAuthFetch.mockResolvedValueOnce(response(receipt, 201))
    await expect(send()).resolves.toEqual(receipt)
  })

  it('builds the canonical read path and validates Settings lifecycle projection', async () => {
    mockedAuthFetch.mockResolvedValue(response({
      baseCurrency: 'CNY',
      currencyExponent: 2,
      timezone: 'Asia/Shanghai',
      hasCreatedAccount: false,
      version: 1,
      createdAt: 1,
      updatedAt: 1,
    }))

    await expect(getLedgerSettings()).resolves.toMatchObject({ hasCreatedAccount: false })
    expect(mockedAuthFetch).toHaveBeenCalledWith('/api/ledger/settings', {})
  })

  it('accepts only null or a valid Settings object for the nullable bootstrap response', async () => {
    mockedAuthFetch.mockResolvedValue(response(null))
    await expect(getLedgerSettings()).resolves.toBeNull()

    for (const body of [
      [],
      '',
      123,
      {},
      { baseCurrency: 'CNY', timezone: 'Asia/Shanghai' },
    ]) {
      mockedAuthFetch.mockResolvedValueOnce(response(body))
      await expect(getLedgerSettings()).rejects.toMatchObject({ code: 'ledger-malformed-response' })
    }
  })

  it('requests and validates the single server-side analysis export snapshot', async () => {
    const snapshot = {
      version: 1,
      exportedAt: '2026-11-29T04:00:00.000Z',
      currency: 'CNY',
      timezone: 'Asia/Shanghai',
      accounts: [{ id: 'account-1', name: '银行', currentBalanceMinor: 100 }],
      transactions: [{ id: 'transfer-1', type: 'transfer', excludedFromStatistics: false }],
    }
    mockedAuthFetch.mockResolvedValue(response(snapshot))

    await expect(getLedgerAnalysisExport()).resolves.toEqual(snapshot)
    expect(mockedAuthFetch).toHaveBeenCalledWith('/api/ledger/analysis-export', {})

    mockedAuthFetch.mockResolvedValue(response({ ...snapshot, version: 2 }))
    await expect(getLedgerAnalysisExport()).rejects.toMatchObject({ code: 'ledger-malformed-response' })
  })

  it('requests and validates exactly the 42 finance calendar dates visible in the shared grid', async () => {
    const days = Array.from({ length: 42 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 7, 31 + index)).toISOString().slice(0, 10)
      return { date, incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0 }
    })
    const payload = {
      month: '2026-09', visibleStartDate: '2026-08-31', visibleEndDate: '2026-10-11',
      currency: 'CNY', currencyExponent: 2, timezone: 'Asia/Shanghai',
      incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0, days,
    }
    mockedAuthFetch.mockResolvedValue(response(payload))

    await expect(getLedgerFinanceCalendar('2026-09', '2026-08-31', '2026-10-11')).resolves.toMatchObject(payload)
    expect(mockedAuthFetch).toHaveBeenCalledWith(
      '/api/ledger/finance-calendar?month=2026-09&from=2026-08-31&to=2026-10-11',
      {},
    )

    mockedAuthFetch.mockResolvedValue(response({ ...payload, days: days.slice(1) }))
    await expect(getLedgerFinanceCalendar('2026-09', '2026-08-31', '2026-10-11'))
      .rejects.toMatchObject({ code: 'ledger-malformed-response' })
  })

  it('encodes query parameters and sends a stable idempotency key', async () => {
    mockedAuthFetch.mockResolvedValue(response({ id: 'tx-1', type: 'expense', excludedFromStatistics: false }))
    await createLedgerTransaction({
      type: 'expense',
      amountMinor: 3800,
      accountId: 'account 1',
      categoryId: 'category-1',
      occurredAt: 1_700_000_000_000,
      payee: '',
      note: '',
    }, 'key-a')
    const [, init] = mockedAuthFetch.mock.calls[0]!
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('key-a')

    mockedAuthFetch.mockResolvedValue(response({ transactions: [], page: { nextCursor: null } }))
    await listLedgerTransactions({
      type: 'expense',
      accountId: 'account 1',
      limit: 10,
      offset: 20,
      sortBy: 'amount',
      sortDirection: 'desc',
    })
    expect(mockedAuthFetch.mock.calls.at(-1)?.[0]).toContain('type=expense')
    expect(mockedAuthFetch.mock.calls.at(-1)?.[0]).toContain('accountId=account+1')
    expect(mockedAuthFetch.mock.calls.at(-1)?.[0]).toContain('offset=20')
    expect(mockedAuthFetch.mock.calls.at(-1)?.[0]).toContain('sortBy=amount')
    expect(mockedAuthFetch.mock.calls.at(-1)?.[0]).toContain('sortDirection=desc')
  })

  it('uses idempotent PUT/DELETE set-state requests for statistics exclusion', async () => {
    mockedAuthFetch.mockResolvedValue(response({
      transactionId: 'tx-1',
      excludedFromStatistics: true,
    }))
    await expect(setLedgerTransactionStatisticsExcluded('tx-1', true)).resolves.toEqual({
      transactionId: 'tx-1',
      excludedFromStatistics: true,
    })
    expect(mockedAuthFetch).toHaveBeenLastCalledWith(
      '/api/ledger/transactions/tx-1/statistics-exclusion',
      expect.objectContaining({ method: 'PUT', body: '{}' }),
    )

    mockedAuthFetch.mockResolvedValue(response({
      transactionId: 'tx-1',
      excludedFromStatistics: false,
    }))
    await expect(setLedgerTransactionStatisticsExcluded('tx-1', false)).resolves.toEqual({
      transactionId: 'tx-1',
      excludedFromStatistics: false,
    })
    expect(mockedAuthFetch).toHaveBeenLastCalledWith(
      '/api/ledger/transactions/tx-1/statistics-exclusion',
      expect.objectContaining({ method: 'DELETE', body: '{}' }),
    )
  })

  it('requests and validates the account balance trend projection', async () => {
    const points = [
      { date: '2026-09-04', timestamp: 1_700_000_000_000, balanceMinor: null },
      { date: '2026-09-05', timestamp: 1_700_086_400_000, balanceMinor: 0 },
      { date: '2026-09-06', timestamp: 1_700_172_800_000, balanceMinor: -12_300 },
    ]
    mockedAuthFetch.mockResolvedValue(response({
      range: 7,
      points,
    }))

    await expect(getLedgerAccountBalanceTrend('account 1', 7)).resolves.toEqual({ range: 7, points })
    expect(mockedAuthFetch).toHaveBeenCalledWith(
      '/api/ledger/accounts/account%201/balance-trend?range=7',
      {},
    )

    mockedAuthFetch.mockResolvedValue(response({ range: 7, points: [{ date: 'not-a-date' }] }))
    await expect(getLedgerAccountBalanceTrend('account-1', 7)).rejects.toMatchObject({
      code: 'ledger-malformed-response',
    })
    for (const balanceMinor of [undefined, '0', 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      mockedAuthFetch.mockResolvedValue(response({ range: 7, points: [{ ...points[0], balanceMinor }] }))
      await expect(getLedgerAccountBalanceTrend('account-1', 7)).rejects.toMatchObject({
        code: 'ledger-malformed-response',
      })
    }
  })

  it('validates server-projected running balances for Account Detail', async () => {
    mockedAuthFetch.mockResolvedValue(response({
      account: {},
      hasHistory: true,
      movement: {},
      transactions: [],
      transactionBalances: [{ transactionId: 'tx-1', balanceMinor: 12_300 }],
      page: { nextCursor: null },
    }))

    await expect(getLedgerAccountTransactions('account 1', { limit: 5 })).resolves.toMatchObject({
      transactionBalances: [{ transactionId: 'tx-1', balanceMinor: 12_300 }],
    })
    expect(mockedAuthFetch).toHaveBeenCalledWith(
      '/api/ledger/accounts/account%201/transactions?limit=5',
      {},
    )

    mockedAuthFetch.mockResolvedValue(response({
      account: {},
      hasHistory: true,
      movement: {},
      transactions: [],
      transactionBalances: [{ transactionId: 'tx-1', balanceMinor: 12.3 }],
      page: { nextCursor: null },
    }))
    await expect(getLedgerAccountTransactions('account-1')).rejects.toMatchObject({
      code: 'ledger-malformed-response',
    })
  })

  it.each([408, 502, 503, 504])('preserves idempotent replay after an opaque HTTP %i', async status => {
    mockedAuthFetch.mockResolvedValue(rawResponse('gateway error', status))
    await expect(createLedgerTransaction(expensePayload, 'lost-response')).rejects.toMatchObject({
      status, requiresIdempotentReplay: true,
    })
  })

  it('normalizes auth, 503, and malformed responses without treating 503 as uncertain', async () => {
    mockedAuthFetch.mockResolvedValue(response({ error: 'expired', code: 'auth-session-required' }, 401))
    await expect(getLedgerSettings()).rejects.toMatchObject({ code: 'auth-session-required', kind: 'auth' })

    mockedAuthFetch.mockResolvedValue(response({ error: 'busy', code: 'ledger-write-busy' }, 503))
    const busy = await getLedgerSettings().catch((error: unknown) => error)
    expect(busy).toBeInstanceOf(LedgerApiError)
    expect(busy).toMatchObject({
      code: 'ledger-write-busy',
      kind: 'temporary',
      transportOutcomeUnknown: false,
      requiresIdempotentReplay: false,
    })

    mockedAuthFetch.mockResolvedValue(response({ hasCreatedAccount: false }))
    await expect(getLedgerSettings()).rejects.toMatchObject({ code: 'ledger-malformed-response' })

    mockedAuthFetch.mockResolvedValue(response('', 404))
    await expect(getLedgerSettings()).rejects.toMatchObject({ status: 404, code: 'ledger-http-404' })
  })

  it('always serializes scope and omits only anchorDate for canonical today', async () => {
    mockedAuthFetch.mockResolvedValue(response({
      context: {
        anchorDate: '2026-09-05',
        todayDate: '2026-09-05',
        isToday: true,
        scope: 'month',
      },
    }))

    await getLedgerOverview({ scope: 'month', anchorDate: undefined })
    const todayUrl = new URL(String(mockedAuthFetch.mock.calls.at(-1)?.[0]), 'http://localhost')
    expect(todayUrl.pathname).toBe('/api/ledger/overview')
    expect(todayUrl.searchParams.get('scope')).toBe('month')
    expect(todayUrl.searchParams.has('anchorDate')).toBe(false)

    mockedAuthFetch.mockResolvedValue(response({
      context: {
        anchorDate: '2026-08-20',
        todayDate: '2026-09-05',
        isToday: false,
        scope: 'month',
      },
    }))
    await getLedgerOverview({ scope: 'month', anchorDate: '2026-08-20' })
    const historicalUrl = new URL(String(mockedAuthFetch.mock.calls.at(-1)?.[0]), 'http://localhost')
    expect(historicalUrl.searchParams.get('scope')).toBe('month')
    expect(historicalUrl.searchParams.get('anchorDate')).toBe('2026-08-20')
  })

  it('fails closed when Overview context is missing or malformed', async () => {
    for (const context of [
      undefined,
      { anchorDate: '2026-09-05', todayDate: '2026-09-05', isToday: true },
      { anchorDate: '2026-09-05', todayDate: '2026-09-05', isToday: 'true', scope: 'month' },
      { anchorDate: '2026-09-05', todayDate: '2026-09-05', isToday: true, scope: 'quarter' },
    ]) {
      mockedAuthFetch.mockResolvedValueOnce(response({ context }))
      await expect(getLedgerOverview({ scope: 'month', anchorDate: undefined }))
        .rejects.toMatchObject({ code: 'ledger-malformed-response' })
    }
  })

  it('retains replay classification when a successful create body is unreadable or malformed', async () => {
    mockedAuthFetch.mockResolvedValueOnce(rawResponse('{broken', 201))
    const unreadable = await createLedgerTransaction(expensePayload, 'key-success-body-lost').catch((error: unknown) => error)
    expect(unreadable).toBeInstanceOf(LedgerApiError)
    expect(unreadable).toMatchObject({
      status: 201,
      code: 'ledger-malformed-response',
      transportOutcomeUnknown: false,
      requiresIdempotentReplay: true,
    })

    mockedAuthFetch.mockResolvedValueOnce(response({ id: 'missing-required-transaction-fields' }, 201))
    const malformed = await createLedgerTransaction(expensePayload, 'key-success-body-malformed').catch((error: unknown) => error)
    expect(malformed).toBeInstanceOf(LedgerApiError)
    expect(malformed).toMatchObject({
      status: 201,
      code: 'ledger-malformed-response',
      transportOutcomeUnknown: false,
      requiresIdempotentReplay: true,
    })
  })
})

it('validates wealth trend amounts and distinguishes null history from zero', async () => {
  const point = {
    month: '2026-08', asOf: 1, isPartial: false, hasData: true,
    assetTotalMinor: 0, liabilityTotalMinor: 10, netWorthMinor: -10,
  }
  const body = { anchorDate: '2026-08-31', timezone: 'Asia/Shanghai', currency: 'CNY', currencyExponent: 2 }
  mockedAuthFetch.mockResolvedValueOnce(response({ ...body, points: [point] }))
  await expect(getLedgerWealthTrend(1, body.anchorDate)).resolves.toMatchObject({ points: [point] })
  expect(mockedAuthFetch).toHaveBeenLastCalledWith(
    '/api/ledger/wealth-trend?months=1&anchorDate=2026-08-31',
    expect.anything(),
  )
  for (const invalid of [
    { ...point, netWorthMinor: Number.MAX_SAFE_INTEGER + 1 },
    { ...point, assetTotalMinor: null },
    { ...point, hasData: false },
    { ...point, month: '2026-13' },
  ]) {
    mockedAuthFetch.mockResolvedValueOnce(response({ ...body, points: [invalid] }))
    await expect(getLedgerWealthTrend(1)).rejects.toMatchObject({ code: 'ledger-malformed-response' })
  }
})
