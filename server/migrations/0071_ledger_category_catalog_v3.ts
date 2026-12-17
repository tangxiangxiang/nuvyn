import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { normalizeLedgerCategoryName } from '../../shared/ledgerNormalization.js'
import { LEDGER_BUILTIN_CATEGORY_ICONS_V3 } from '../../shared/ledgerProtocol.js'

const CUSTOM_DEFAULT_ORDER = 1000

interface CategoryRow {
  id: string
  normalized_name: string
  icon: string | null
  is_default: 0 | 1
  sort_order: number
  archived_at: number | null
}

// Match the same visible name even when spaces around the slash differ.
// Do not guess synonyms or change the persisted identity contract.
function catalogIdentity(name: string): string {
  return normalizeLedgerCategoryName(name).replace(/\s*[/／]\s*/gu, '/')
}

/** Data-only upgrade. The runner commits catalog changes and version 71 together. */
export function migrateLedgerCategoryCatalogV3(db: Database): void {
  if (!db.inTransaction) throw new Error('ledger-category-catalog-migration-requires-transaction')
  if (!db.prepare('SELECT 1 FROM ledger_settings WHERE singleton_id = 1').get()) return

  const select = db.prepare(`
    SELECT id, normalized_name, icon, is_default, sort_order, archived_at
    FROM ledger_categories WHERE kind = ?
  `)
  const move = db.prepare(`
    UPDATE ledger_categories SET sort_order = ?, version = version + 1, updated_at = ? WHERE id = ?
  `)
  const insert = db.prepare(`
    INSERT INTO ledger_categories
      (id, kind, name, normalized_name, icon, is_default, sort_order, version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, 1, ?, ?)
  `)
  const now = Date.now()

  for (const kind of ['income', 'expense'] as const) {
    const catalog = LEDGER_BUILTIN_CATEGORY_ICONS_V3.filter(entry => entry.kind === kind)
    const legacy = catalog.filter(entry => !('introducedIn' in entry))
      .map((entry, index) => ({ ...entry, previousOrder: index + 1 }))
    const rows = select.all(kind) as CategoryRow[]
    const oldEntry = (row: CategoryRow) => legacy.find(entry => catalogIdentity(entry.name) === catalogIdentity(row.normalized_name))
      ?? legacy.find(entry => entry.id === row.icon)

    // A changed or unrecognizable rank is not safe to overwrite. Preserve
    // the whole direction in that case and append the new defaults in V3 order.
    const canonicalOrder = rows.every(row => row.is_default
      ? oldEntry(row)?.previousOrder === row.sort_order
      : row.sort_order === CUSTOM_DEFAULT_ORDER)
    if (canonicalOrder) {
      for (const row of rows) {
        if (!row.is_default || row.archived_at !== null) continue
        const entry = oldEntry(row)
        if (entry && row.sort_order !== entry.sortOrder) move.run(entry.sortOrder, now, row.id)
      }
    }

    let tail = rows.reduce((max, row) => row.is_default || row.sort_order !== CUSTOM_DEFAULT_ORDER
      ? Math.max(max, row.sort_order) : max, 0)
    const occupied = new Set(rows.map(row => catalogIdentity(row.normalized_name)))
    for (const entry of catalog) {
      if (!('introducedIn' in entry) || occupied.has(catalogIdentity(entry.name))) continue
      const order = canonicalOrder ? entry.sortOrder : (tail = Math.min(Number.MAX_SAFE_INTEGER, tail + 1))
      insert.run(randomUUID(), kind, entry.name, normalizeLedgerCategoryName(entry.name), entry.id, order, now, now)
    }
  }
}
