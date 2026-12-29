import { createHash } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import type { Database } from 'better-sqlite3'
import type { LedgerBudget, LedgerBudgetCycle, LedgerBudgetCyclePreview, LedgerBudgetExpense, LedgerBudgetExpenseOverview, LedgerBudgetExpenseCategory, LedgerBudgetExpensesPage } from '../../shared/ledgerBudget.js'
import { LEDGER_BUDGET_EXPENSE_PAGE_SIZE, LEDGER_BUDGET_EXPENSE_REFRESH_LIMIT } from '../../shared/ledgerBudget.js'
import { LedgerError, ledgerValidationError } from './errors.js'
import { assertNonNegativeSafeInteger, checkedAddMinor, checkedSubMinor } from './money.js'
import { ledgerLocalDateForInstant } from './time.js'
import { createLedgerRepository } from './repository.js'
import { ledgerBudgetExpenseRange, projectLedgerBudgetExpenseSources } from './projections.js'
import { runLedgerWrite } from './writeTransaction.js'
import { naturalBudgetCycle, groupBudgetOverrides, type BudgetOverrideRow } from './budgetCycle.js'

type Amount = { amount_minor: number | null }
type DefaultAmount = Amount & { cycleStart: string }
type Date = Temporal.PlainDate

function parseDate(value: unknown): Date {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000')) {
    try { return Temporal.PlainDate.from(value) } catch { /* report the same validation error */ }
  }
  throw ledgerValidationError('invalid budget cycle date', { field: 'cycleStart' })
}

function parseStartDay(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 31) {
    throw ledgerValidationError('invalid budget start day', { field: 'startDay' })
  }
  return value
}

function displayCycle(cycle: ReturnType<typeof naturalBudgetCycle>): LedgerBudgetCycle {
  return { start: cycle.start.toString(), end: cycle.until.subtract({ days: 1 }).toString() }
}

export function projectBudgetAmounts(budgetMinor: number | null, spentMinor: number, daysRemaining: number | null, reading = false) {
  // A rebate may push an existing budget beyond the minor-unit range. Keep
  // the actual spend and budget editable, never send an imprecise difference.
  const overflow = reading && budgetMinor !== null && spentMinor < 0 && budgetMinor > Number.MAX_SAFE_INTEGER + spentMinor
  const remainingMinor = budgetMinor === null || overflow ? null : checkedSubMinor(budgetMinor, spentMinor)
  if (budgetMinor === null) {
    return { spentMinor, remainingMinor, usagePercent: null, progress: 0, daysRemaining, dailyAllowanceMinor: null }
  }
  const basis = budgetMinor === 0 ? null : BigInt(spentMinor) * 10000n / BigInt(budgetMinor)
  const absolute = basis === null ? 0n : basis < 0 ? -basis : basis
  const usagePercent = basis === null ? null : `${basis < 0 ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`
  const progress = basis === null ? (spentMinor > 0 ? 100 : 0) : basis <= 0 ? 0 : basis >= 10000 ? 100 : Number(basis) / 100
  return {
    spentMinor, remainingMinor, usagePercent, progress, daysRemaining,
    dailyAllowanceMinor: remainingMinor === null || daysRemaining === null || daysRemaining <= 0 ? null : Number(BigInt(Math.max(0, remainingMinor)) / BigInt(daysRemaining)),
  }
}

export function createLedgerBudgetService(db: Database, now = globalThis.Date.now) {
  const repository = createLedgerRepository(db)
  const readStartDay = () => (db.prepare('SELECT start_day FROM ledger_budget_cycle_config WHERE ledger_id = 1').pluck().get() as number | undefined) ?? 1
  const readOverrides = () => db.prepare("SELECT cycle_start AS cycleStart, amount_minor AS amountMinor FROM ledger_budget_amounts WHERE kind = 'cycle' ORDER BY cycle_start").all() as BudgetOverrideRow[]
  const overridesIn = (cycle: LedgerBudgetCycle) => db.prepare("SELECT cycle_start AS cycleStart, amount_minor AS amountMinor FROM ledger_budget_amounts WHERE kind = 'cycle' AND cycle_start BETWEEN ? AND ? ORDER BY cycle_start").all(cycle.start, cycle.end) as BudgetOverrideRow[]
  const token = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const defaultRecordAt = (end: string) => db.prepare(
    "SELECT cycle_start AS cycleStart, amount_minor FROM ledger_budget_amounts WHERE kind = 'default' AND cycle_start <= ? ORDER BY cycle_start DESC LIMIT 1",
  ).get(end) as DefaultAmount | undefined
  // After a boundary is moved backward, a previous default's effective key can
  // lie inside the new cycle. Retain every key and use the last applicable
  // setting, so an immediate cycle change never rolls the current amount back.
  const defaultAt = (end: string) => defaultRecordAt(end)?.amount_minor ?? null

  function snapshot(cycleValue: unknown, currentOnly: boolean, instant = now(),
    projectExpense: (cycle: LedgerBudgetCycle, timezone: string) => { spentMinor: number; excludedMinor: number } =
      (cycle, timezone) => projectLedgerBudgetExpenseSources(repository, ledgerBudgetExpenseRange(cycle.start, cycle.end, timezone), { omitRows: true }),
    writing = false,
  ): LedgerBudget | null {
    return repository.readSnapshot(() => {
      const settings = repository.getSettings()
      if (!settings) return null
      const today = Temporal.PlainDate.from(ledgerLocalDateForInstant(instant, settings.timezone))
      const startDay = readStartDay()
      const current = naturalBudgetCycle(today, startDay)
      const selected = cycleValue === undefined ? current : naturalBudgetCycle(parseDate(cycleValue), startDay)
      const cycle = displayCycle(selected)
      if (cycleValue !== undefined && cycle.start !== cycleValue) {
        throw new LedgerError('ledger-budget-cycle-changed', 409, 'The selected budget cycle has changed.')
      }
      const overrides = overridesIn(cycle)
      const override = overrides.length === 1 ? overrides[0] : undefined
      const overrideConflict = overrides.length > 1 ? { token: token(overrides), entries: overrides } : null
      const currentStart = current.start.toString()
      const currentDefaultMinor = defaultAt(displayCycle(current).end)
      const budgetMinor = overrideConflict ? null : override ? override.amountMinor : defaultAt(cycle.end)
      if (currentOnly && budgetMinor === null && !overrideConflict) return null
      const daysRemaining = cycle.start === currentStart ? today.until(current.until).days : null
      const { spentMinor, excludedMinor } = projectExpense(cycle, settings.timezone)
      const previous = selected.start.subtract({ days: 1 })
      return {
        cycle, currentStart, currency: settings.baseCurrency, source: override || overrideConflict ? 'cycle' : 'default', budgetMinor, currentDefaultMinor,
        previousStart: previous.year > 0 ? naturalBudgetCycle(previous, startDay).start.toString() : null,
        nextStart: selected.until.year <= 9999 ? selected.until.toString() : null,
        startDay, overrideConflict,
        unresolvedCycles: [...groupBudgetOverrides(readOverrides(), startDay)].flatMap(([start, group]) => group.length > 1 ? [displayCycle(naturalBudgetCycle(parseDate(start), startDay))] : []),
        ...(excludedMinor ? { excludedMinor, actualExpenseMinor: checkedAddMinor(spentMinor, excludedMinor) } : {}),
        ...projectBudgetAmounts(budgetMinor, spentMinor, daysRemaining, !writing),
      }
    })
  }

  function expenseSnapshot(summary: boolean, categoryId?: string) {
    let timezone = ''
    const hash = createHash('sha256')
    const totals = new Map<string, LedgerBudgetExpenseCategory>()
    let expenses: Array<Omit<LedgerBudgetExpense, 'date'> & { occurredAt: number }> = []
    const budget = snapshot(undefined, false, now(), (cycle, zone) => {
      timezone = zone
      const categories = new Map(repository.listCategories({ includeArchived: true }).map(category => [category.id, category]))
      const projected = projectLedgerBudgetExpenseSources(repository, ledgerBudgetExpenseRange(cycle.start, cycle.end, zone), {
        // Home's composition and details explain the budget's spent amount,
        // not the separate actual-expense total. Scope the same projection
        // before category totals, folding and pagination.
        omitRows: summary, categoryId, scope: 'budget-expense',
        visitContribution(row) {
          const category = categories.get(row.categoryId)
          if (!category) throw new Error('Budget expense references an unavailable category.')
          // Hash in-budget signed contributors before grouping or category filtering. Overview
          // and every detail filter recognize the same authoritative snapshot.
          hash.update(JSON.stringify([row.id, row.occurredAt, row.categoryId, row.payee, row.expenseMinor, category.name, category.icon]) + '\n')
          if (!summary) return
          const existing = totals.get(category.id)
          if (existing) existing.amountMinor = checkedAddMinor(existing.amountMinor, row.expenseMinor)
          else totals.set(category.id, { categoryId: category.id, name: category.name, amountMinor: row.expenseMinor, icon: category.icon })
        },
      })
      expenses = Array.from(projected.expenses.values(), ({ id, payee, categoryId, occurredAt, expenseMinor }) => {
        const category = categories.get(categoryId)!
        return { id, title: payee || category.name, category: category.name, icon: category.icon, occurredAt, expenseMinor }
      })
      return projected
    })
    if (!budget) return null
    const key = hash.update(JSON.stringify([budget.cycle, budget.currency, timezone, budget.excludedMinor])).digest('hex')
    return { budget, key, timezone, totals, expenses }
  }

  function readCurrentExpenseOverview(): LedgerBudgetExpenseOverview | null {
    const snapshot = expenseSnapshot(true)
    if (!snapshot) return null
    const categories = [...snapshot.totals.values()].sort((a, b) => a.amountMinor === b.amountMinor
      ? (a.categoryId < b.categoryId ? -1 : a.categoryId > b.categoryId ? 1 : 0)
      : a.amountMinor > b.amountMinor ? -1 : 1)
    return { budget: snapshot.budget, categories, snapshot: snapshot.key }
  }

  function readCurrentExpenses(cursor?: string, refreshSize?: string, categoryId?: string, expectedSnapshot?: string): LedgerBudgetExpensesPage | null {
    const parsed = cursor === undefined ? null : /^([a-f0-9]{64}):(\d{1,15})$/.exec(cursor)
    if (cursor !== undefined && !parsed) throw ledgerValidationError('invalid budget expenses cursor')
    if (categoryId !== undefined && !/^[\w-]{1,128}$/.test(categoryId)) throw ledgerValidationError('invalid budget expense category')
    if (expectedSnapshot !== undefined && !/^[a-f0-9]{64}$/.test(expectedSnapshot)) throw ledgerValidationError('invalid budget expense snapshot')
    const offset = parsed ? Number(parsed[2]) : 0
    const size = refreshSize === undefined ? LEDGER_BUDGET_EXPENSE_PAGE_SIZE : Number(refreshSize)
    if ((!Number.isInteger(size) || size < 1 || size > LEDGER_BUDGET_EXPENSE_REFRESH_LIMIT)
      || (cursor !== undefined && refreshSize !== undefined)) {
      throw ledgerValidationError('invalid budget expenses refresh size')
    }
    const projection = expenseSnapshot(false, categoryId)
    if (!projection) return null
    const { budget, key, timezone, expenses } = projection
    const cursorKey = categoryId === undefined ? key : createHash('sha256').update(JSON.stringify([key, categoryId])).digest('hex')
    if ((parsed && parsed[1] !== cursorKey) || (expectedSnapshot !== undefined && expectedSnapshot !== key)) {
      throw new LedgerError('ledger-budget-cycle-changed', 409, 'Budget expense records have changed.')
    }
    const next = offset + size
    const days = new Map<string, number>()
    const rows: LedgerBudgetExpense[] = []
    let totalMinor = 0
    // Aggregate the full filtered projection before slicing. It already folds
    // signed fees/credits into their original transaction and retains order.
    for (const [index, { occurredAt, ...row }] of expenses.entries()) {
      const date = ledgerLocalDateForInstant(occurredAt, timezone)
      totalMinor = checkedAddMinor(totalMinor, row.expenseMinor)
      days.set(date, checkedAddMinor(days.get(date) ?? 0, row.expenseMinor))
      if (index >= offset && index < next) rows.push({ ...row, date })
    }
    return {
      budget, rows, totalMinor, days: [...days].map(([date, amountMinor]) => ({ date, amountMinor })),
      snapshot: key, nextCursor: next < expenses.length ? `${cursorKey}:${next}` : null,
    }
  }

  function plan(today: Date, startDay: number) {
    const activeDay = readStartDay()
    const rows = readOverrides()
    const current = displayCycle(naturalBudgetCycle(today, startDay))
    const groups = groupBudgetOverrides(rows, startDay)
    const conflicts = new Map<string, LedgerBudgetCycle>()
    // Existing upgrade collisions must be resolved before a further reanchor.
    // Proposed collisions are presented as their currently navigable periods.
    for (const grouping of [groupBudgetOverrides(rows, activeDay), groups]) {
      for (const group of grouping.values()) if (group.length > 1) {
        for (const row of group) {
          const cycle = displayCycle(naturalBudgetCycle(parseDate(row.cycleStart), activeDay))
          conflicts.set(cycle.start, cycle)
        }
      }
    }
    const moved = [...groups].reduce((count, [target, group]) => count + group.filter(row => row.cycleStart !== target).length, 0)
    const preview: LedgerBudgetCyclePreview = {
      previewToken: token([activeDay, startDay, today.toString(), rows]),
      current, conflicts: [...conflicts.values()].sort((a, b) => a.start.localeCompare(b.start)), moved,
    }
    return { preview, groups }
  }

  function previewStartDay(startDay: number): LedgerBudgetCyclePreview {
    return repository.readSnapshot(() => {
      const settings = repository.getSettings()
      if (!settings) throw new LedgerError('ledger-not-found', 404, 'Ledger Settings not found')
      return plan(Temporal.PlainDate.from(ledgerLocalDateForInstant(now(), settings.timezone)), parseStartDay(startDay)).preview
    })
  }

  function change(value: unknown): LedgerBudget {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw ledgerValidationError('invalid budget action')
    const { kind, cycleStart, cycleEnd, amountMinor, startDay, previewToken, keep, conflictToken } = value as Record<string, unknown>
    if (kind !== 'default' && kind !== 'cycle' && kind !== 'inherit' && kind !== 'start-day' && kind !== 'resolve-conflict') throw ledgerValidationError('invalid budget action')
    if ((kind === 'default' || kind === 'cycle') && amountMinor !== null) assertNonNegativeSafeInteger(amountMinor, 'amountMinor')
    return runLedgerWrite(db, () => {
      const settings = repository.getSettings()
      if (!settings) throw new LedgerError('ledger-not-found', 404, 'Ledger Settings not found')
      const instant = now()
      const today = Temporal.PlainDate.from(ledgerLocalDateForInstant(instant, settings.timezone))
      if (kind === 'start-day') {
        const day = parseStartDay(startDay)
        const { preview, groups } = plan(today, day)
        if (preview.previewToken !== previewToken) {
          throw new LedgerError('ledger-budget-cycle-changed', 409, 'The current budget cycle has changed; review the preview again.')
        }
        if (preview.conflicts.length) {
          throw new LedgerError('ledger-budget-override-conflict', 409, 'Independent budgets would collide.')
        }
        // Move only independent amounts; defaults keep their effective keys.
        // Delete/reinsert atomically, avoiding transient primary-key collisions.
        if (day !== readStartDay()) {
          db.prepare("DELETE FROM ledger_budget_amounts WHERE kind = 'cycle'").run()
          const insert = db.prepare("INSERT INTO ledger_budget_amounts (cycle_start, kind, amount_minor) VALUES (?, 'cycle', ?)")
          for (const [target, group] of groups) insert.run(target, group[0]!.amountMinor)
          db.prepare('INSERT INTO ledger_budget_cycle_config (ledger_id, start_day) VALUES (1, ?) ON CONFLICT(ledger_id) DO UPDATE SET start_day = excluded.start_day').run(day)
        }
        return snapshot(undefined, false, instant, undefined, true)!
      }
      const day = readStartDay()
      const current = displayCycle(naturalBudgetCycle(today, day))
      const latestDefault = defaultRecordAt(current.end)
      // Explicitly replacing the current default updates its latest effective
      // key within the reclassified cycle, without rewriting older settings.
      const start = kind === 'default'
        ? latestDefault && latestDefault.cycleStart >= current.start ? latestDefault.cycleStart : current.start
        : parseDate(cycleStart).toString()
      if (kind !== 'default') {
        const cycle = displayCycle(naturalBudgetCycle(Temporal.PlainDate.from(start), day))
        if (cycle.start !== start || cycle.end !== cycleEnd) {
          throw new LedgerError('ledger-budget-cycle-changed', 409, 'The selected budget cycle has changed.')
        }
      }
      if (kind !== 'default') {
        const cycle = displayCycle(naturalBudgetCycle(parseDate(start), day))
        const entries = overridesIn(cycle)
        if (kind === 'resolve-conflict') {
          const retained = entries.find(row => row.cycleStart === keep)
          if (entries.length < 2 || token(entries) !== conflictToken || !retained) {
            throw new LedgerError('ledger-budget-cycle-changed', 409, 'Independent budget choices have changed.')
          }
          // An explicitly chosen entry survives; all colliding values remain
          // intact until that confirmed resolution arrives.
          db.prepare("DELETE FROM ledger_budget_amounts WHERE kind = 'cycle' AND cycle_start BETWEEN ? AND ?").run(cycle.start, cycle.end)
          db.prepare("INSERT INTO ledger_budget_amounts (cycle_start, kind, amount_minor) VALUES (?, 'cycle', ?)").run(start, retained.amountMinor)
          return snapshot(start, false, instant, undefined, true)!
        }
        if (entries.length > 1) throw new LedgerError('ledger-budget-override-conflict', 409, 'Resolve independent budget conflicts first.')
      }
      if (kind === 'inherit') {
        db.prepare("DELETE FROM ledger_budget_amounts WHERE kind = 'cycle' AND cycle_start = ?").run(start)
      } else {
        db.prepare(`INSERT INTO ledger_budget_amounts (cycle_start, kind, amount_minor) VALUES (?, ?, ?)
          ON CONFLICT(kind, cycle_start) DO UPDATE SET amount_minor = excluded.amount_minor`).run(start, kind, amountMinor)
      }
      return snapshot(kind === 'default' ? current.start : start, false, instant, undefined, true)!
    })
  }
  return { read: (cycleStart?: string) => snapshot(cycleStart, false), readCurrent: () => snapshot(undefined, true), readCurrentExpenses, readCurrentExpenseOverview, previewStartDay, change }
}
