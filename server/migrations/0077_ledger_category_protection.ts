import type { Database } from 'better-sqlite3'
import { normalizeLedgerCategoryName } from '../../shared/ledgerNormalization.js'
import { LEDGER_CATEGORY_SUPPLEMENT_V76 } from '../../shared/ledgerProtocol.js'

export function protectLedgerSupplementCategories(db: Database): void {
  if (!db.inTransaction) throw new Error('ledger-category-protection-requires-transaction')
  // A same-name custom category is not a preset. Match the original icon as
  // well, and do not re-create or reactivate categories the user removed.
  const promote = db.prepare(`
    UPDATE ledger_categories SET is_default = 1, version = version + 1
    WHERE kind = ? AND normalized_name = ? AND icon = ?
      AND is_default = 0 AND archived_at IS NULL
  `)
  for (const entry of LEDGER_CATEGORY_SUPPLEMENT_V76) {
    promote.run(entry.kind, normalizeLedgerCategoryName(entry.name), entry.id)
  }
}
