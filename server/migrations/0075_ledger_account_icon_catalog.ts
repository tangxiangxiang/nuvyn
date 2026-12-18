import type { Database } from 'better-sqlite3'
import {
  LEDGER_BUILTIN_ACCOUNT_ICONS,
  LEDGER_DEFAULT_ACCOUNT_ICONS_V75,
  type LedgerAccountIcon,
} from '../../shared/ledgerProtocol.js'
import { ledgerSettingsFromRow } from '../ledger/domain.js'

const defaults = new Set(LEDGER_DEFAULT_ACCOUNT_ICONS_V75)
const retired = new Set<LedgerAccountIcon>(
  LEDGER_BUILTIN_ACCOUNT_ICONS.map(({ id }) => id).filter(id => !defaults.has(id)),
)

export function migrateLedgerAccountIconCatalog(db: Database): void {
  if (!db.inTransaction) throw new Error('ledger-account-icon-migration-requires-transaction')
  const row = db.prepare('SELECT * FROM ledger_settings WHERE singleton_id = 1').get() as {
    account_icon_available_json: string
    account_icon_names_json: string
  } | undefined
  if (!row) return
  let stored: unknown
  try { stored = JSON.parse(row.account_icon_available_json) }
  catch { return }
  if (!Array.isArray(stored) || !stored.every(id => typeof id === 'string')) return
  const { accountIcons } = ledgerSettingsFromRow(row)
  const references = db.prepare(`
    SELECT icon FROM ledger_accounts WHERE icon IS NOT NULL
    UNION SELECT icon FROM ledger_categories WHERE icon IS NOT NULL
  `).pluck().all() as LedgerAccountIcon[]
  const retain = new Set<LedgerAccountIcon>([
    accountIcons.defaultIcon, ...references, ...Object.keys(accountIcons.customIcons) as LedgerAccountIcon[],
  ])
  const archived = new Set(accountIcons.archivedIcons)
  const available = (stored as LedgerAccountIcon[]).filter(id => !retired.has(id) || retain.has(id))
  const registered = new Set(available)
  for (const id of retain) {
    if (retired.has(id) && !archived.has(id) && !registered.has(id)) available.push(id)
  }
  // A short pre-v75 list already receives current defaults on read. Do not
  // rewrite that row (or its optimistic version) just to materialize them.
  const availableChanged = available.length !== stored.length || available.some((id, i) => id !== stored[i])
  const names = { ...accountIcons.customIconNames }
  const namesChanged = names.custom_builtin_baitiao === '白条' || names.custom_builtin_securities === '证券'
  if (!availableChanged && !namesChanged) return
  // Old copies of these two canonical labels should not shadow the new labels.
  if (names.custom_builtin_baitiao === '白条') delete names.custom_builtin_baitiao
  if (names.custom_builtin_securities === '证券') delete names.custom_builtin_securities
  // Preserve every SVG, archive entry and account/category reference verbatim.
  db.prepare(`
    UPDATE ledger_settings SET account_icon_available_json = ?, account_icon_names_json = ?, version = version + 1
    WHERE singleton_id = 1
  `).run(availableChanged ? JSON.stringify(available) : row.account_icon_available_json,
    namesChanged ? JSON.stringify(names) : row.account_icon_names_json)
}
