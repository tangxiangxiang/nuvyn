import { normalizeLedgerCategoryName } from '../../shared/ledgerNormalization.js'
import { LEDGER_BUILTIN_CATEGORY_ICONS_V3, type LedgerCategoryKind } from '../../shared/ledgerProtocol.js'
import type { LedgerCategory } from './domain.js'
import type { LedgerRepository } from './repository.js'

/** The exact ordered V3 catalog created with the first Ledger Settings row. */
export const DEFAULT_LEDGER_CATEGORIES_V3: readonly { kind: LedgerCategoryKind; name: string; icon: NonNullable<LedgerCategory['icon']>; sortOrder: number; systemKey?: LedgerCategory['systemKey'] }[] = LEDGER_BUILTIN_CATEGORY_ICONS_V3
  .map(entry => ({
    kind: entry.kind, name: entry.name, icon: entry.id, sortOrder: entry.sortOrder,
    ...('systemKey' in entry ? { systemKey: entry.systemKey } : {}),
  }))

export interface LedgerCategorySeedDependencies {
  readonly now: () => number
  readonly createId: () => string
}

/**
 * Seed the catalog inside the caller's write transaction. Existing identities
 * are deliberately untouched, including archived identities.
 */
export function seedDefaultLedgerCategories(
  repository: LedgerRepository,
  dependencies: LedgerCategorySeedDependencies,
): void {
  for (const entry of DEFAULT_LEDGER_CATEGORIES_V3) {
    const normalizedName = normalizeLedgerCategoryName(entry.name)
    if (repository.findCategoryByIdentity(entry.kind, normalizedName) !== null) continue

    const timestamp = dependencies.now()
    const category: LedgerCategory = {
      id: dependencies.createId(),
      kind: entry.kind,
      name: entry.name,
      normalizedName,
      ...(entry.systemKey ? { systemKey: entry.systemKey } : {}),
      isDefault: true,
      icon: entry.icon,
      sortOrder: entry.sortOrder,
      archivedAt: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    repository.insertCategory(category)
  }
}
