import type { Database } from 'better-sqlite3'
import { groupBudgetOverrides, type BudgetOverrideRow } from '../ledger/budgetCycle.js'
import { ledgerLocalDateForInstant } from '../ledger/time.js'

/** Keep the active rule at migration time; a future legacy schedule is no
 * longer meaningful. All default history is untouched. Colliding independent
 * amounts retain their original keys so the owner can resolve them explicitly. */
export function migrateLedgerBudgetCycleConfig(db: Database, now = Date.now()) {
  db.exec(`CREATE TABLE ledger_budget_cycle_config (
    ledger_id INTEGER PRIMARY KEY CHECK (ledger_id = 1) REFERENCES ledger_settings(singleton_id),
    start_day INTEGER NOT NULL CHECK (typeof(start_day) = 'integer' AND start_day BETWEEN 1 AND 31)
  ) WITHOUT ROWID`)
  const settings = db.prepare('SELECT timezone FROM ledger_settings WHERE singleton_id = 1').get() as { timezone: string } | undefined
  if (settings) {
    const today = ledgerLocalDateForInstant(now, settings.timezone)
    const rule = db.prepare('SELECT start_day FROM ledger_budget_cycle_rules WHERE effective_on <= ? ORDER BY effective_on DESC LIMIT 1').pluck().get(today) as number | undefined
    const day = rule ?? 1
    if (rule !== undefined) db.prepare('INSERT INTO ledger_budget_cycle_config (ledger_id, start_day) VALUES (1, ?)').run(day)
    const rows = db.prepare("SELECT cycle_start AS cycleStart, amount_minor AS amountMinor FROM ledger_budget_amounts WHERE kind = 'cycle' ORDER BY cycle_start").all() as BudgetOverrideRow[]
    const groups = groupBudgetOverrides(rows, day)
    db.prepare("DELETE FROM ledger_budget_amounts WHERE kind = 'cycle'").run()
    const insert = db.prepare("INSERT INTO ledger_budget_amounts (cycle_start, kind, amount_minor) VALUES (?, 'cycle', ?)")
    for (const [target, group] of groups) {
      if (group.length === 1) insert.run(target, group[0]!.amountMinor)
      else for (const row of group) insert.run(row.cycleStart, row.amountMinor)
    }
  }
  db.exec('DROP TABLE ledger_budget_cycle_rules')
}
