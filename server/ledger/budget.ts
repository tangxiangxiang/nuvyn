import { Temporal } from '@js-temporal/polyfill'
import type { Database } from 'better-sqlite3'
import type { LedgerBudget } from '../../shared/ledgerBudget.js'
import { LedgerError, ledgerValidationError } from './errors.js'
import { assertNonNegativeSafeInteger, checkedSubMinor } from './money.js'
import { ledgerLocalDateForInstant } from './time.js'
import { parseLedgerCalendarMonth } from './validation.js'
import { createLedgerRepository } from './repository.js'
import { projectLedgerMonthExpense } from './projections.js'
import { runLedgerWrite } from './writeTransaction.js'

type Rule = { amount_minor: number | null }

function monthKey(value: unknown): string {
  const month = parseLedgerCalendarMonth(value)
  if (month.startsWith('0000')) throw ledgerValidationError('month is out of range', { field: 'month' })
  return month
}

export function projectBudgetAmounts(budgetMinor: number | null, spentMinor: number, daysRemaining: number | null) {
  const remainingMinor = budgetMinor === null ? null : checkedSubMinor(budgetMinor, spentMinor)
  if (budgetMinor === null || remainingMinor === null) {
    return { spentMinor, remainingMinor, usagePercent: null, progress: 0, daysRemaining, dailyAllowanceMinor: null }
  }
  const basis = budgetMinor === 0 ? null : BigInt(spentMinor) * 10000n / BigInt(budgetMinor)
  const absolute = basis === null ? 0n : basis < 0 ? -basis : basis
  const usagePercent = basis === null ? null : `${basis < 0 ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`
  const progress = basis === null ? (spentMinor > 0 ? 100 : 0) : basis <= 0 ? 0 : basis >= 10000 ? 100 : Number(basis) / 100
  return {
    spentMinor, remainingMinor, usagePercent, progress, daysRemaining,
    dailyAllowanceMinor: daysRemaining === null ? null : Number(BigInt(Math.max(0, remainingMinor)) / BigInt(daysRemaining)),
  }
}

export function createLedgerBudgetService(db: Database, now = Date.now) {
  const repository = createLedgerRepository(db)
  const defaultAt = (month: string) => (db.prepare(
    "SELECT amount_minor FROM ledger_monthly_budgets WHERE kind = 'default' AND month <= ? ORDER BY month DESC LIMIT 1",
  ).get(month) as Rule | undefined)?.amount_minor ?? null

  function snapshot(monthValue: unknown, currentOnly: boolean, instant = now()): LedgerBudget | null {
    return repository.readSnapshot(() => {
      const settings = repository.getSettings()
      if (!settings) return null
      const today = Temporal.PlainDate.from(ledgerLocalDateForInstant(instant, settings.timezone))
      const currentMonth = today.toPlainYearMonth().toString()
      const month = monthValue === undefined ? currentMonth : monthKey(monthValue)
      const override = db.prepare("SELECT amount_minor FROM ledger_monthly_budgets WHERE kind = 'month' AND month = ?").get(month) as Rule | undefined
      const currentDefaultMinor = defaultAt(currentMonth)
      const budgetMinor = override ? override.amount_minor : (month === currentMonth ? currentDefaultMinor : defaultAt(month))
      if (currentOnly && budgetMinor === null) return null
      const daysRemaining = month === currentMonth ? today.daysInMonth - today.day + 1 : null
      return {
        month, currentMonth, currency: settings.baseCurrency, source: override ? 'month' : 'default', budgetMinor, currentDefaultMinor,
        ...projectBudgetAmounts(budgetMinor, projectLedgerMonthExpense(repository, month, settings.timezone), daysRemaining),
      }
    })
  }

  function change(value: unknown): LedgerBudget {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw ledgerValidationError('invalid budget action')
    const { kind, month: inputMonth, amountMinor } = value as Record<string, unknown>
    if (kind !== 'default' && kind !== 'month' && kind !== 'inherit') throw ledgerValidationError('invalid budget action')
    if (kind !== 'inherit' && amountMinor !== null) assertNonNegativeSafeInteger(amountMinor, 'amountMinor')
    return runLedgerWrite(db, () => {
      const settings = repository.getSettings()
      if (!settings) throw new LedgerError('ledger-not-found', 404, 'Ledger Settings not found')
      const instant = now()
      const currentMonth = ledgerLocalDateForInstant(instant, settings.timezone).slice(0, 7)
      const month = kind === 'default' ? currentMonth : monthKey(inputMonth)
      if (kind === 'inherit') {
        db.prepare("DELETE FROM ledger_monthly_budgets WHERE kind = 'month' AND month = ?").run(month)
      } else {
        db.prepare(`INSERT INTO ledger_monthly_budgets (month, kind, amount_minor) VALUES (?, ?, ?)
          ON CONFLICT(kind, month) DO UPDATE SET amount_minor = excluded.amount_minor`).run(month, kind, amountMinor)
      }
      return snapshot(month, false, instant)!
    })
  }
  return { read: (month?: string) => snapshot(month, false), readCurrent: () => snapshot(undefined, true), change }
}
