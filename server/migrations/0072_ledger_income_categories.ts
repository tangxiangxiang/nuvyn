import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { normalizeLedgerCategoryName } from '../../shared/ledgerNormalization.js'
import { LEDGER_BUILTIN_CATEGORY_ICONS_V3, LEDGER_INCOME_ADDITIONS_V72, LEDGER_INCOME_ORDER_V72 } from '../../shared/ledgerProtocol.js'

const priorIncome = LEDGER_BUILTIN_CATEGORY_ICONS_V3.filter(entry => entry.kind === 'income')
const unorderedCustomRank = 1000

interface IncomeRow {
  id: string
  normalized_name: string
  icon: string | null
  is_default: 0 | 1
  sort_order: number
  archived_at: number | null
}

function catalogIdentity(value: string): string {
  return normalizeLedgerCategoryName(value).replace(/\s*[/／]\s*/gu, '/')
}

export function migrateLedgerIncomeCategories(db: Database): void {
  if (!db.inTransaction) throw new Error('ledger-income-category-migration-requires-transaction')
  if (!db.prepare('SELECT 1 FROM ledger_settings WHERE singleton_id = 1').get()) return

  const rows = db.prepare(`
    SELECT id, normalized_name, icon, is_default, sort_order, archived_at
    FROM ledger_categories WHERE kind = 'income'
  `).all() as IncomeRow[]
  const priorRank = (row: IncomeRow) => priorIncome.find(entry => catalogIdentity(entry.name) === catalogIdentity(row.normalized_name))?.sortOrder
    ?? priorIncome.find(entry => entry.id === row.icon)?.sortOrder
  const canonicalOrder = rows.every(row => row.is_default
    ? priorRank(row) === row.sort_order
    : row.sort_order === unorderedCustomRank)
  const now = Date.now()

  if (canonicalOrder) {
    const move = db.prepare('UPDATE ledger_categories SET sort_order = ?, version = version + 1, updated_at = ? WHERE id = ?')
    for (const row of rows) {
      if (!row.is_default || row.archived_at !== null) continue
      const rank = priorRank(row)
      if (rank !== undefined && LEDGER_INCOME_ORDER_V72[rank] !== row.sort_order) {
        move.run(LEDGER_INCOME_ORDER_V72[rank], now, row.id)
      }
    }
  }

  // Keep all existing ordering when it is customized or cannot be verified.
  let tail = rows.reduce((max, row) => row.is_default || row.sort_order !== unorderedCustomRank
    ? Math.max(max, row.sort_order) : max, 0)
  const occupied = new Set(rows.map(row => catalogIdentity(row.normalized_name)))
  const insert = db.prepare(`
    INSERT INTO ledger_categories
      (id, kind, name, normalized_name, icon, is_default, sort_order, version, created_at, updated_at)
    VALUES (?, 'income', ?, ?, ?, 1, ?, 1, ?, ?)
  `)
  for (const entry of LEDGER_INCOME_ADDITIONS_V72) {
    if (occupied.has(catalogIdentity(entry.name))) continue
    const rank = canonicalOrder ? entry.sortOrder : (tail = Math.min(Number.MAX_SAFE_INTEGER, tail + 1))
    insert.run(randomUUID(), entry.name, normalizeLedgerCategoryName(entry.name), entry.id, rank, now, now)
  }
}
