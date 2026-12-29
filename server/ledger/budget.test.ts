import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations, LATEST_SCHEMA_VERSION } from '../db.js'
import { checkDatabase } from '../migration/database.js'
import Database from 'better-sqlite3'
import { Temporal } from '@js-temporal/polyfill'
import { naturalBudgetCycle } from './budgetCycle.js'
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
  it('separates discretionary budget exclusions from actual spend through edits and recovery', () => {
    const { db, ledger, repo } = fixture(92)
    expect(checkDatabase(db, 92)).toBe(92)
    applyMigrations(db)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    const now = Date.parse('2025-02-25T12:34:56.123Z')
    const budget = createLedgerBudgetService(db, () => now)
    budget.change({ kind: 'default', amountMinor: 300000 })
    ledger.createAccount(parseAccountCreateRequest({ name: 'Bank', type: 'bank', nature: 'asset',
      openingBalanceMinor: 0, openingDate: '2024-01-01', currency: 'CNY' }), 'bank')
    const accountId = ledger.listAccounts(false)[0]!.id
    const categoryId = ledger.listCategories('expense', false)[0]!.id
    const phoneCategoryId = ledger.listCategories('expense', false)[1]!.id
    const create = (amountMinor: number, key: string, selectedCategoryId = categoryId) => JSON.parse(ledger.createTransaction(parseTransactionCreateRequest({
      type: 'expense', accountId, categoryId: selectedCategoryId, amountMinor, occurredAt: now, payee: key,
    }), key).responseBodyJson)
    const daily = create(180000, 'daily')
    const phone = create(400000, 'phone', phoneCategoryId)
    const accounts = ledger.listAccounts(false)
    expect(budget.readCurrent()).toMatchObject({ spentMinor: 580000, remainingMinor: -280000 })
    const toggle = (id: string, expectedVersion: number, excludedFromBudget: boolean) =>
      ledger.patchTransaction(id, { expectedVersion, excludedFromBudget })
    const beforeExclusion = budget.readCurrentExpenseOverview()!
    const updated = toggle(phone.id, 1, true)
    expect(updated).toMatchObject({ version: 2, excludedFromBudget: true, amountMinor: 400000, occurredAt: now })
    expect(toggle(phone.id, 2, true)).toEqual(updated)
    expect(() => toggle(phone.id, 1, false)).toThrow()
    expect(ledger.listAccounts(false)).toEqual(accounts)
    const current = budget.readCurrent()
    expect(current).toMatchObject({ spentMinor: 180000, excludedMinor: 400000, actualExpenseMinor: 580000,
      remainingMinor: 120000, usagePercent: '60.00' })
    const overview = budget.readCurrentExpenseOverview()!
    expect(overview.budget).toEqual(current)
    expect(overview.categories).toMatchObject([{ categoryId, amountMinor: 180000 }])
    expect(overview.snapshot).not.toBe(beforeExclusion.snapshot)
    expect(() => budget.readCurrentExpenses(undefined, undefined, undefined, beforeExclusion.snapshot)).toThrow('Budget expense records have changed')
    const detail = budget.readCurrentExpenses(undefined, undefined, undefined, overview.snapshot)!
    expect(detail.totalMinor).toBe(180000)
    expect(detail.rows.map(row => row.id)).toEqual([daily.id])
    expect(detail.days.map(day => day.amountMinor)).toEqual([180000])
    expect(budget.readCurrentExpenses(undefined, undefined, categoryId, overview.snapshot)?.rows.map(row => row.id)).toEqual([daily.id])
    expect(budget.readCurrentExpenses(undefined, undefined, phoneCategoryId, overview.snapshot)).toMatchObject({ rows: [], totalMinor: 0, days: [] })
    const range = ledgerBudgetExpenseRange('2025-02-01', '2025-02-28', 'Asia/Shanghai')
    for (const [type, id] of [['budget-excluded', phone.id], ['budget-expense', daily.id]]) {
      const result = createLedgerProjections(repo).listTransactions(parseTransactionQuery({
        type, from: String(range.from), to: String(range.to),
      }))
      expect(result.transactions.map(row => row.id)).toEqual([id])
    }
    toggle(daily.id, 1, true)
    expect(budget.readCurrent()).toMatchObject({ spentMinor: 0, excludedMinor: 580000 })
    expect(budget.readCurrentExpenseOverview()!.categories).toEqual([])
    expect(budget.readCurrentExpenses()).toMatchObject({ rows: [], totalMinor: 0, days: [], nextCursor: null })
    ledger.excludeTransactionFromStatistics(daily.id)
    expect(budget.readCurrent()).toMatchObject({ spentMinor: 0, excludedMinor: 400000, actualExpenseMinor: 400000 })
    ledger.restoreTransactionToStatistics(daily.id)
    toggle(daily.id, 2, false)
    expect(budget.readCurrentExpenseOverview()!.categories.map(row => row.amountMinor)).toEqual([180000])
    expect(budget.readCurrentExpenses()?.rows.map(row => row.id)).toEqual([daily.id])
    const preview = budget.previewStartDay(20)
    budget.change({ kind: 'start-day', startDay: 20, previewToken: preview.previewToken })
    budget.change({ kind: 'default', amountMinor: 320000 })
    expect(budget.readCurrent()).toMatchObject({ excludedMinor: 400000, remainingMinor: 140000 })
    const moved = ledger.patchTransaction(phone.id, { expectedVersion: 2, occurredAt: Date.parse('2025-02-18T10:00Z') })
    expect(budget.readCurrent()?.excludedMinor).toBeUndefined()
    expect(budget.read('2025-01-20')?.excludedMinor).toBe(400000)
    ledger.deleteTransaction(phone.id, { expectedVersion: moved.version })
    expect(budget.read('2025-01-20')?.excludedMinor).toBeUndefined()
    const deleted = ledger.listTransactionRecycleBin({ legacy: false, limit: 20, offset: 0 }).entries[0]!
    ledger.restoreDeletedTransaction(phone.id, { batchId: deleted.batchId, expectedVersion: deleted.transaction.version })
    expect(budget.read('2025-01-20')?.excludedMinor).toBe(400000)
  })

  it('excludes positive repayment interest without changing actual cash flow or the companion', () => {
    const now = Date.parse('2026-12-25T12:00:00Z')
    const { db, ledger, repo } = fixture(undefined, 'Asia/Shanghai', () => now)
    const budget = createLedgerBudgetService(db, () => now)
    budget.change({ kind: 'default', amountMinor: 300000 })
    for (const [name, type, nature, openingBalanceMinor] of [
      ['Bank', 'bank', 'asset', 1000000], ['Loan', 'loan', 'liability', 500000],
    ] as const) {
      ledger.createAccount(parseAccountCreateRequest({ name, type, nature, openingBalanceMinor,
        openingDate: '2026-01-01', currency: 'CNY' }), name)
    }
    const accounts = ledger.listAccounts(false)
    const bank = accounts.find(row => row.nature === 'asset')!
    const loan = accounts.find(row => row.nature === 'liability')!
    const request = { type: 'transfer', transferKind: 'repayment', fromAccountId: bank.id,
      toAccountId: loan.id, amountMinor: 10000, feeMinor: 2000, occurredAt: now }
    const create = (key: string, fields: Record<string, unknown> = {}) =>
      JSON.parse(ledger.createTransaction(parseTransactionCreateRequest({ ...request, ...fields }), key).responseBodyJson)
    const regular = create('regular')
    const excluded = create('excluded', { interestExcludedFromBudget: true })
    expect(create('excluded', { interestExcludedFromBudget: true })).toEqual(excluded)
    const rebate = create('rebate', { feeMinor: -300 })
    const balances = ledger.listAccounts(false)
    const companion = repo.listTransactionsByGroupId(excluded.groupId).find(row => row.type === 'expense')!
    expect(budget.readCurrent()).toMatchObject({ spentMinor: 1700, excludedMinor: 2000, actualExpenseMinor: 3700 })
    const overview = budget.readCurrentExpenseOverview()!
    expect(overview.categories.map(row => row.amountMinor)).toEqual([1700])
    expect(budget.readCurrentExpenses()?.rows.map(row => row.id)).toEqual(expect.arrayContaining([regular.id, rebate.id]))
    expect(budget.readCurrentExpenses()?.rows.map(row => row.id)).not.toContain(excluded.id)
    const range = ledgerBudgetExpenseRange('2026-12-01', '2026-12-31', 'Asia/Shanghai')
    const history = () => createLedgerProjections(repo).listTransactions(parseTransactionQuery({
      type: 'budget-excluded', from: String(range.from), to: String(range.to),
    }))
    expect(history().transactions).toMatchObject([{ id: excluded.id, interestExcludedFromBudget: true, budgetExpenseMinor: 2000 }])
    expect(() => create('zero', { feeMinor: 0, interestExcludedFromBudget: true })).toThrow()
    expect(() => create('negative', { feeMinor: -1, interestExcludedFromBudget: true })).toThrow()
    expect(() => ledger.patchTransaction(rebate.id, { expectedVersion: 1, interestExcludedFromBudget: true })).toThrow()
    expect(() => ledger.patchTransaction(companion.id, { expectedVersion: 1, interestExcludedFromBudget: true })).toThrow()
    const restored = ledger.patchTransaction(excluded.id, { expectedVersion: 1, interestExcludedFromBudget: false })
    expect(restored.version).toBe(2)
    expect(repo.listTransactionsByGroupId(excluded.groupId).find(row => row.id === companion.id)).toEqual(companion)
    expect(ledger.listAccounts(false)).toEqual(balances)
    expect(budget.readCurrent()).toMatchObject({ spentMinor: 3700 })
    expect(history().transactions).toEqual([])
    expect(() => ledger.patchTransaction(excluded.id, { expectedVersion: 1, interestExcludedFromBudget: true })).toThrow()
    const toggled = ledger.patchTransaction(excluded.id, { expectedVersion: 2, interestExcludedFromBudget: true })
    expect(ledger.patchTransaction(excluded.id, { expectedVersion: toggled.version, interestExcludedFromBudget: true })).toEqual(toggled)
    ledger.deleteTransaction(excluded.id, { expectedVersion: toggled.version })
    expect(history().transactions).toEqual([])
    const deleted = ledger.listTransactionRecycleBin({ legacy: false, limit: 20, offset: 0 }).entries[0]!
    expect(ledger.restoreDeletedTransaction(excluded.id, { batchId: deleted.batchId, expectedVersion: deleted.transaction.version })).toBeDefined()
    expect(history().transactions).toMatchObject([{ id: excluded.id, interestExcludedFromBudget: true, budgetExpenseMinor: 2000 }])
    expect(ledger.listAccounts(false)).toEqual(balances)
    const updated = ledger.patchTransaction(excluded.id, { expectedVersion: ledger.getTransaction(excluded.id).version, feeMinor: -100 })
    expect(updated).not.toHaveProperty('interestExcludedFromBudget')
    expect(budget.readCurrent()?.spentMinor).toBe(1600)
    expect(history().transactions).toEqual([])
  })

  it('upgrades v80 without altering settings or synthesizing budgets', () => {
    const { db, repo } = fixture(80)
    const settings = repo.getSettings()
    expect(checkDatabase(db, 80)).toBe(80)
    applyMigrations(db)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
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
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    const service = createLedgerBudgetService(db, () => Date.parse('2026-12-21T00:00Z'))
    expect(service.read('2026-10-01')).toMatchObject({ startDay: 1, overrideConflict: null, budgetMinor: 30000 })
    expect(service.read('2026-11-01')).toMatchObject({ source: 'cycle', budgetMinor: null })
    expect(service.readCurrent()).toMatchObject({ source: 'cycle', budgetMinor: 0, currentDefaultMinor: 40000 })
    expect(service.read('2027-01-01')).toMatchObject({ budgetMinor: 40000 })
  })

  it('reclassifies every period immediately, remaps overrides and retains default history', () => {
    const { db } = fixture()
    let instant = Date.parse('2026-11-21T00:00Z')
    const service = createLedgerBudgetService(db, () => instant)
    const set = (startDay: number) => service.change({ kind: 'start-day', startDay, previewToken: service.previewStartDay(startDay).previewToken })
    service.change({ kind: 'default', amountMinor: 9000 })
    service.change({ kind: 'cycle', cycleStart: '2026-11-01', cycleEnd: '2026-11-30', amountMinor: 12000 })
    instant = Date.parse('2026-12-22T00:00Z')
    service.change({ kind: 'default', amountMinor: 10000 })
    const defaults = db.prepare("SELECT * FROM ledger_budget_amounts WHERE kind = 'default'").all()
    expect(service.previewStartDay(20)).toMatchObject({
      current: { start: '2026-12-20', end: '2027-01-19' }, conflicts: [], moved: 1,
    })
    expect(set(20)).toMatchObject({ startDay: 20, cycle: { start: '2026-12-20', end: '2027-01-19' }, budgetMinor: 10000 })
    expect(service.read('2026-11-20')).toMatchObject({ cycle: { end: '2026-12-19' }, nextStart: '2026-12-20', budgetMinor: 10000 })
    expect(service.read('2026-10-20')).toMatchObject({ cycle: { end: '2026-11-19' }, budgetMinor: 12000, source: 'cycle' })
    expect(() => service.read('2026-12-01')).toThrow()
    expect(set(25)).toMatchObject({ cycle: { start: '2026-11-25', end: '2026-12-24' }, budgetMinor: 10000 })
    expect(service.read('2026-09-25')).toMatchObject({ budgetMinor: 12000, source: 'cycle' })
    expect(db.prepare("SELECT * FROM ledger_budget_amounts WHERE kind = 'default'").all()).toEqual(defaults)
    expect(service.change({ kind: 'default', amountMinor: 11000 })).toMatchObject({ cycle: { start: '2026-11-25' }, budgetMinor: 11000 })
    expect(db.prepare("SELECT count(*) FROM ledger_budget_amounts WHERE kind = 'default'").pluck().get()).toBe(2)
    expect(set(1)).toMatchObject({ cycle: { start: '2026-12-01', end: '2026-12-31' }, budgetMinor: 11000 })
    expect(service.read('2026-09-01')).toMatchObject({ budgetMinor: 12000, source: 'cycle' })
    expect(db.prepare('SELECT start_day FROM ledger_budget_cycle_config').pluck().all()).toEqual([1])
    const stale = service.previewStartDay(22)
    service.change({ kind: 'cycle', cycleStart: '2026-12-01', cycleEnd: '2026-12-31', amountMinor: 0 })
    expect(() => service.change({ kind: 'start-day', startDay: 22, previewToken: stale.previewToken }))
      .toThrow(expect.objectContaining({ code: 'ledger-budget-cycle-changed' }))
  })

  it.each([10, 15, 25, 29, 30, 31])('keeps day %i across short months and leap years', startDay => {
    const { db } = fixture()
    const service = createLedgerBudgetService(db, () => Date.parse('2026-12-21T00:00Z'))
    const previewToken = service.previewStartDay(startDay).previewToken
    service.change({ kind: 'start-day', startDay, previewToken })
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

  it('partitions every day into contiguous periods for all 31 anchors across leap years', () => {
    const first = Temporal.PlainDate.from('2026-01-01')
    const final = Temporal.PlainDate.from('2029-01-01')
    const compare = Temporal.PlainDate.compare
    for (let day = 1; day <= 31; day++) {
      let cycle = naturalBudgetCycle(first, day)
      expect(compare(first, cycle.start) >= 0 && compare(first, cycle.until) < 0).toBe(true)
      while (compare(cycle.start, final) < 0) {
        const last = cycle.until.subtract({ days: 1 })
        expect(naturalBudgetCycle(last, day).start.equals(cycle.start)).toBe(true)
        const next = naturalBudgetCycle(cycle.until, day)
        expect(next.start.equals(cycle.until)).toBe(true)
        expect(compare(next.until, next.start) > 0).toBe(true)
        // The two adjacent half-open ranges share one endpoint and therefore
        // cover every civil day exactly once without scanning each record.
        cycle = next
      }
    }
  })

  it('upgrades v89 rule history and preserves every colliding independent override until explicit resolution', () => {
    const { db } = fixture(89)
    db.exec(`INSERT INTO ledger_budget_cycle_rules (effective_on,start_day) VALUES
      ('2026-09-01', 1), ('2026-11-20', 20), ('2026-12-01', 1), ('2026-12-20', 20), ('2027-01-20', 25);
      INSERT INTO ledger_budget_amounts (cycle_start,kind,amount_minor) VALUES
      ('2026-11-01','default',30000), ('2026-12-01','default',40000),
      ('2026-10-01','cycle',12000), ('2026-11-20','cycle',0), ('2026-12-01','cycle',NULL)`)
    const oldDefaults = db.prepare("SELECT * FROM ledger_budget_amounts WHERE kind = 'default'").all()
    expect(checkDatabase(db, 89)).toBe(89)
    const time = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-22T00:00Z'))
    try { applyMigrations(db); applyMigrations(db) } finally { time.mockRestore() }
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    expect(db.prepare('SELECT start_day FROM ledger_budget_cycle_config').pluck().all()).toEqual([20])
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'ledger_budget_cycle_rules'").get()).toBeUndefined()
    expect(db.prepare("SELECT * FROM ledger_budget_amounts WHERE kind = 'default'").all()).toEqual(oldDefaults)
    const service = createLedgerBudgetService(db, () => Date.parse('2026-12-22T00:00Z'))
    expect(service.read('2026-09-20')).toMatchObject({ source: 'cycle', budgetMinor: 12000 })
    expect(service.readCurrent()).toMatchObject({ cycle: { start: '2026-12-20', end: '2027-01-19' }, budgetMinor: 40000 })
    const conflict = service.read('2026-11-20')!
    expect(conflict).toMatchObject({ source: 'cycle', budgetMinor: null, overrideConflict: { entries: [
      { cycleStart: '2026-11-20', amountMinor: 0 }, { cycleStart: '2026-12-01', amountMinor: null },
    ] }, unresolvedCycles: [{ start: '2026-11-20', end: '2026-12-19' }] })
    expect(() => service.change({ kind: 'inherit', cycleStart: conflict.cycle.start, cycleEnd: conflict.cycle.end }))
      .toThrow(expect.objectContaining({ code: 'ledger-budget-override-conflict' }))
    expect(() => service.change({ kind: 'resolve-conflict', cycleStart: conflict.cycle.start, cycleEnd: conflict.cycle.end, keep: '2026-11-20', conflictToken: 'stale' }))
      .toThrow(expect.objectContaining({ code: 'ledger-budget-cycle-changed' }))
    expect(service.change({ kind: 'resolve-conflict', cycleStart: conflict.cycle.start, cycleEnd: conflict.cycle.end, keep: '2026-11-20', conflictToken: conflict.overrideConflict!.token }))
      .toMatchObject({ budgetMinor: 0, overrideConflict: null, unresolvedCycles: [] })
  })

  it('rejects new collisions atomically, including explicit zero and unset', () => {
    const { db } = fixture()
    const service = createLedgerBudgetService(db, () => Date.parse('2026-12-22T00:00Z'))
    const set = (startDay: number) => service.change({ kind: 'start-day', startDay, previewToken: service.previewStartDay(startDay).previewToken })
    // Short-month boundaries can map two distinct old starts to one new period.
    set(30)
    service.change({ kind: 'cycle', cycleStart: '2027-02-28', cycleEnd: '2027-03-29', amountMinor: 0 })
    service.change({ kind: 'cycle', cycleStart: '2027-03-30', cycleEnd: '2027-04-29', amountMinor: null })
    const before = db.prepare('SELECT * FROM ledger_budget_amounts ORDER BY cycle_start').all()
    expect(service.previewStartDay(31).conflicts).toEqual([{ start: '2027-02-28', end: '2027-03-29' }, { start: '2027-03-30', end: '2027-04-29' }])
    expect(() => set(31)).toThrow(expect.objectContaining({ code: 'ledger-budget-override-conflict' }))
    expect(db.prepare('SELECT * FROM ledger_budget_amounts ORDER BY cycle_start').all()).toEqual(before)
    expect(db.prepare('SELECT start_day FROM ledger_budget_cycle_config').pluck().all()).toEqual([30])
  })

  it('uses Ledger local midnight and civil remaining days across daylight saving time', () => {
    const { db, ledger } = fixture(undefined, 'America/New_York', () => Date.parse('2027-03-16T00:00Z'))
    let instant = Date.parse('2027-02-18T00:00Z')
    const budget = createLedgerBudgetService(db, () => instant)
    budget.change({ kind: 'default', amountMinor: 50000 })
    db.prepare('INSERT INTO ledger_budget_cycle_config (ledger_id,start_day) VALUES (1,15)').run()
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

  it('repartitions real transactions exactly once and invalidates old expense snapshots', () => {
    const { db, ledger } = fixture(undefined, 'Asia/Shanghai', () => Date.parse('2027-01-21T00:00Z'))
    const now = Date.parse('2026-12-22T08:00Z')
    const service = createLedgerBudgetService(db, () => now)
    ledger.createAccount(parseAccountCreateRequest({
      name: 'Boundary', type: 'bank', nature: 'asset', openingDate: '2026-01-01', openingBalanceMinor: 0, currency: 'CNY',
    }), 'boundary-account')
    const accountId = ledger.listAccounts(false)[0]!.id
    const categoryId = ledger.listCategories('expense', false)[0]!.id
    for (const [amountMinor, time] of [[101, '2026-12-19T15:59:59Z'], [202, '2026-12-19T16:00:00Z'], [303, '2027-01-19T15:59:59Z'], [404, '2027-01-19T16:00:00Z']] as const) {
      ledger.createTransaction(parseTransactionCreateRequest({
        type: 'expense', amountMinor, accountId, categoryId, occurredAt: Date.parse(time), note: '', payee: '',
      }), 'boundary-' + amountMinor)
    }
    service.change({ kind: 'default', amountMinor: 20000 })
    const old = service.readCurrentExpenseOverview()!
    const rawTransactions = db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all()
    const rawAccounts = db.prepare('SELECT * FROM ledger_accounts ORDER BY id').all()
    expect(old.budget.spentMinor).toBe(303)
    const preview = service.previewStartDay(20)
    const result = service.change({ kind: 'start-day', startDay: 20, previewToken: preview.previewToken })
    expect(result).toMatchObject({ cycle: { start: '2026-12-20', end: '2027-01-19' }, spentMinor: 505, remainingMinor: 19495 })
    const previous = service.read(result.previousStart!)!
    const next = service.read(result.nextStart!)!
    expect([previous.spentMinor, result.spentMinor, next.spentMinor]).toEqual([101, 505, 404])
    expect(previous.nextStart).toBe(result.cycle.start)
    expect(next.previousStart).toBe(result.cycle.start)
    expect(() => service.readCurrentExpenses(undefined, undefined, undefined, old.snapshot)).toThrow('Budget expense records have changed')
    const overview = service.readCurrentExpenseOverview()!
    expect(overview.categories.reduce((sum, value) => sum + value.amountMinor, 0)).toBe(result.spentMinor)
    expect(service.readCurrentExpenses(undefined, undefined, undefined, overview.snapshot)?.totalMinor).toBe(505)
    expect(db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all()).toEqual(rawTransactions)
    expect(db.prepare('SELECT * FROM ledger_accounts ORDER BY id').all()).toEqual(rawAccounts)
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
  it('pages the exact globally anchored cycle spend without a budget, including signed charges once per parent', () => {
    const { db, repo, ledger } = fixture(undefined, 'Asia/Shanghai', () => Date.parse('2027-01-15T08:00Z'))
    let now = Date.parse('2026-12-21T08:00Z')
    const service = createLedgerBudgetService(db, () => now)
    db.prepare('INSERT INTO ledger_budget_cycle_config (ledger_id,start_day) VALUES (1,15)').run()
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
      cycle: { start: '2026-12-15', end: '2027-01-14' }, budgetMinor: null, spentMinor: 3060,
    })
    expect(first.rows).toHaveLength(25)
    expect(first.totalMinor).toBe(3060)
    expect(first.days).toEqual([{ date: '2027-01-07', amountMinor: 2860 }, { date: '2027-01-06', amountMinor: 100 }, { date: '2026-12-31', amountMinor: 100 }])
    // The first page ends mid-day; neither subtotal is a sum of visible rows.
    expect(first.rows.every(row => row.date === '2027-01-07')).toBe(true)
    expect(first.nextCursor).not.toBeNull()
    const last = service.readCurrentExpenses(first.nextCursor!)!
    expect(last.nextCursor).toBeNull()
    expect(last.totalMinor).toBe(first.totalMinor)
    expect(last.days).toEqual(first.days)
    const all = [...first.rows, ...last.rows]
    expect(all).toHaveLength(30)
    expect(new Set(all.map(row => row.id)).size).toBe(30)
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
    expect(overview.categories.find(row => row.categoryId === interestCategory.id)?.icon).toBe(interestCategory.icon)
    expect(overview.categories.map(({ categoryId, amountMinor }) => [categoryId, amountMinor]))
      .toEqual([[categoryId, 2700], [interestCategory.id, 300], [feeCategory.id, 60]])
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
    expect(categoryPage.totalMinor).toBe(2700)
    expect(categoryPage.days).toEqual([{ date: '2027-01-07', amountMinor: 2500 }, { date: '2027-01-06', amountMinor: 100 }, { date: '2026-12-31', amountMinor: 100 }])
    expect(categoryLast.days).toEqual(categoryPage.days)
    expect(new Set([...categoryPage.rows, ...categoryLast.rows].map(row => row.id)).size).toBe(27)

    const period = ledgerBudgetExpenseRange(first.budget.cycle.start, first.budget.cycle.end, 'Asia/Shanghai')
    const projections = createLedgerProjections(repo)
    const query = parseTransactionQuery({ type: 'budget-expense', from: String(period.from), to: String(period.to), limit: '25' })
    const history = projections.listTransactions(query)
    expect(history.page).toMatchObject({ total: 30, expenseMinor: 3060, incomeMinor: 0, repaymentMinor: 0, statisticsExcludedCount: 0 })
    expect(history.page.nextCursor).not.toBeNull()
    const remaining = projections.listTransactions({ ...query, cursor: history.page.nextCursor! })
    const actual = new Map([...history.transactions, ...remaining.transactions].map(row => [row.id, row.budgetExpenseMinor]))
    expect(actual).toEqual(new Map(all.map(row => [row.id, row.expenseMinor])))
    expect(actual.get(withdrawal.id)).toBe(60)
    expect(actual.has(income.id)).toBe(false)
    expect(projections.listTransactions({ ...query, sortBy: 'amount', sortDirection: 'desc' }).transactions[0]?.id).toBe(interest.id)
    expect(service.readCurrentExpenses(undefined, '50')!.rows).toHaveLength(30)
    expect(() => service.readCurrentExpenses(undefined, '101')).toThrow('invalid budget expenses refresh size')

    // Excluding only principal does not change the fee's presence or parent ID.
    ledger.excludeTransactionFromStatistics(interest.id)
    expect(service.readCurrentExpenses()!.snapshot).toBe(first.snapshot)
    const fee = repo.listTransactionsByGroupId(interest.groupId).find(item => item.type === 'expense')!
    ledger.excludeTransactionFromStatistics(fee.id)
    expect(() => service.readCurrentExpenses(first.nextCursor!)).toThrow('Budget expense records have changed')
    expect(service.readCurrentExpenses()!.budget.spentMinor).toBe(2560)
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
