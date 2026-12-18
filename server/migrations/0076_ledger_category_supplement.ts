import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { normalizeLedgerCategoryName } from '../../shared/ledgerNormalization.js'
import {
  LEDGER_BUILTIN_CATEGORY_ICONS_V72,
  LEDGER_BUILTIN_CATEGORY_ICONS_V76,
  LEDGER_CATEGORY_SUPPLEMENT_V76,
  type LedgerAccountIcon,
  type LedgerCategoryKind,
} from '../../shared/ledgerProtocol.js'

const aliases = {
  custom_builtin_category_income_housing_fund_contribution: ['住房公积金缴存', '公积金入账', '住房公积金入账', '公积金缴纳'],
  custom_builtin_category_expense_housing_fund: ['住房公积金', '公积金缴纳', '住房公积金缴纳', '公积金缴存', '公积金代扣', '代扣公积金'],
  custom_builtin_category_expense_social_insurance: ['社会保险', '社保缴纳', '社会保险费', '社保缴费', '社保代扣', '代扣社保', '五险'],
} as const

interface CategoryRow {
  id: string
  kind: LedgerCategoryKind
  normalized_name: string
  icon: LedgerAccountIcon | null
  is_default: 0 | 1
  sort_order: number
  archived_at: number | null
}

function identity(name: string): string {
  return normalizeLedgerCategoryName(name).replace(/\s*[/／]\s*/gu, '/')
}

export function migrateLedgerCategorySupplement(db: Database): void {
  if (!db.inTransaction) throw new Error('ledger-category-supplement-requires-transaction')
  if (!db.prepare('SELECT 1 FROM ledger_settings WHERE singleton_id = 1').get()) return
  const rows = db.prepare('SELECT id, kind, normalized_name, icon, is_default, sort_order, archived_at FROM ledger_categories').all() as CategoryRow[]
  const now = Date.now()
  const move = db.prepare('UPDATE ledger_categories SET sort_order = ?, version = version + 1, updated_at = ? WHERE id = ?')
  const insert = db.prepare(`
    INSERT INTO ledger_categories (id, kind, name, normalized_name, icon, is_default, sort_order, version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?, ?)
  `)
  for (const kind of ['income', 'expense'] as const) {
    const current = rows.filter(row => row.kind === kind)
    const prior = LEDGER_BUILTIN_CATEGORY_ICONS_V72.filter(entry => entry.kind === kind)
    const identify = (row: CategoryRow) => prior.find(entry => identity(entry.name) === identity(row.normalized_name))
      ?? prior.find(entry => entry.id === row.icon)
    // Only move existing rows when their default ordering can be verified.
    // Archived rows are never moved; their presence keeps existing ranks intact.
    const canonical = current.every(row => row.archived_at === null && (row.is_default
      ? identify(row)?.sortOrder === row.sort_order : row.sort_order === 1000))
    if (canonical) {
      for (const row of current) {
        if (!row.is_default) continue
        const id = identify(row)?.id
        const rank = LEDGER_BUILTIN_CATEGORY_ICONS_V76.find(entry => entry.id === id)?.sortOrder
        if (rank !== undefined && rank !== row.sort_order) move.run(rank, now, row.id)
      }
    }
    let tail = current.reduce((max, row) => Math.max(max, row.sort_order), 0)
    const occupied = new Set(current.map(row => identity(row.normalized_name)))
    for (const entry of LEDGER_CATEGORY_SUPPLEMENT_V76) {
      if (entry.kind !== kind || [entry.name, ...aliases[entry.id]].some(name => occupied.has(identity(name)))) continue
      const rank = canonical ? entry.sortOrder : (tail = Math.min(Number.MAX_SAFE_INTEGER, tail + 1))
      insert.run(randomUUID(), kind, entry.name, normalizeLedgerCategoryName(entry.name), entry.id, rank, now, now)
    }
  }
}
