import { createHash } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { currencyExponentFor } from '../../shared/ledgerCurrency.js'
import {
  LEDGER_EXCHANGE_FORMAT, LEDGER_EXCHANGE_VERSION,
  type LedgerExchangeState, type LedgerExchangeSnapshot, type LedgerExchangeBudget,
  type LedgerExchangeRecoveryBatch, type LedgerExchangeRecoveryMember,
  type LedgerExchangeAccount,
} from '../../shared/ledgerExchange.js'
import { readDatabasePairingIdentity } from '../migration/pairing.js'
import { deriveCurrentBalance } from './balance.js'
import { ledgerTransactionFromRow, type LedgerTransaction } from './domain.js'
import { LedgerError } from './errors.js'
import { projectLedgerStatistics, transactionDto } from './projections.js'
import { createLedgerRepository } from './repository.js'
import { parseExchangeSnapshot, parseExchangeChangeSet, parseExchangeJson, LEDGER_IMPORT_LIMITS, exchangeLimit } from './exchangeValidation.js'

/** Canonical UTF-8 JSON: object keys sorted by JS code-unit order, array order
 * preserved (exports explicitly order collections; deductions have semantic order). */
export function canonicalExchangeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalExchangeJson).join(',') + ']'
  const record = value as Record<string, unknown>
  return '{' + Object.keys(record).filter(key => record[key] !== undefined).sort()
    .map(key => JSON.stringify(key) + ':' + canonicalExchangeJson(record[key])).join(',') + '}'
}

export function ledgerExchangeFingerprint(state: LedgerExchangeState): string {
  return createHash('sha256').update(LEDGER_EXCHANGE_FORMAT + ':1\n').update(canonicalExchangeJson(state), 'utf8').digest('hex')
}

function byId<T extends { readonly id: string }>(rows: T[]): T[] {
  return rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function accountBalances(accounts: readonly Pick<LedgerExchangeAccount, 'id' | 'nature' | 'openingBalanceMinor'>[], active: readonly LedgerTransaction[]) {
  const byAccount = new Map<string, LedgerTransaction[]>(accounts.map(account => [account.id, []]))
  for (const row of active) {
    for (const id of row.type === 'transfer' ? [row.fromAccountId, row.toAccountId] : [row.accountId]) {
      byAccount.get(id)?.push(row)
    }
  }
  return new Map(accounts.map(account => [account.id, deriveCurrentBalance(account, byAccount.get(account.id) ?? [])]))
}

export function createLedgerExchangeSnapshot(db: Database, dependencies: {
  readonly now?: () => number
  readonly afterCategoriesRead?: () => void
} = {}): LedgerExchangeSnapshot {
  return db.transaction(() => {
    const repository = createLedgerRepository(db)
    const settings = repository.getSettings()
    if (!settings) throw new LedgerError('ledger-not-found', 404, 'Ledger Settings was not found')
    const pairing = readDatabasePairingIdentity(db)
    if (!pairing) throw new LedgerError('ledger-validation-failed', 409, 'Ledger exchange requires an enrolled storage identity')
    // The paired storage lineage is portable across a verified instance restore.
    // Never export the raw pairing JSON, physical paths or authentication IDs.
    const sourceLedgerId = createHash('sha256').update('nuvyn-ledger-source:1\n' + pairing.id).digest('hex')
    const revision = repository.transactionRevision()
    const accounts = byId(repository.listAccounts({ includeArchived: true }))
    const categories = byId(repository.listCategories({ includeArchived: true }))
    dependencies.afterCategoriesRead?.()
    // Read every atomic accounting row, including recycling tombstones. The
    // existing row decoder owns persistence/domain validation.
    const rows = db.prepare('SELECT * FROM ledger_transactions ORDER BY id COLLATE BINARY').all().map(ledgerTransactionFromRow)
    const active = rows.filter(row => row.deletedAt === null)
    const excluded = new Set(repository.listStatisticsExcludedTransactionIds())
    const balances = accountBalances(accounts, active)
    const { accountIcons: _icons, ...settingsFields } = settings
    const summary = projectLedgerStatistics(active, excluded, new Map(categories.map(row => [row.id, row]))).summary
    const state: LedgerExchangeState = {
      sourceLedgerId, revision,
      settings: { ...settingsFields, currencyExponent: currencyExponentFor(settings.baseCurrency) },
      accounts: accounts.map(({ icon: _icon, cardNumber: _cardNumber, ...account }) => ({
        ...account, currencyExponent: currencyExponentFor(account.currency),
        currentBalanceMinor: balances.get(account.id)!,
      })),
      categories: categories.map(({ icon: _icon, isDefault, sortOrder, ...category }) => ({
        ...category, isDefault: Boolean(isDefault), sortOrder: sortOrder ?? 1000, protected: Boolean(isDefault || category.systemKey),
      })),
      transactions: rows.map(row => transactionDto(row, excluded.has(row.id))),
      budget: {
        startDay: db.prepare('SELECT start_day FROM ledger_budget_cycle_config WHERE ledger_id = 1').pluck().get() as number | undefined ?? 1,
        amounts: db.prepare('SELECT cycle_start AS cycleStart, kind, amount_minor AS amountMinor FROM ledger_budget_amounts ORDER BY kind, cycle_start').all() as LedgerExchangeBudget['amounts'],
      },
      recovery: {
        batches: db.prepare('SELECT id, root_transaction_id AS rootTransactionId, deleted_at AS deletedAt, member_count AS memberCount FROM ledger_transaction_deletion_batches ORDER BY id').all() as LedgerExchangeRecoveryBatch[],
        members: db.prepare('SELECT transaction_id AS transactionId, batch_id AS batchId, deleted_version AS deletedVersion FROM ledger_transaction_deletion_members ORDER BY transaction_id').all() as LedgerExchangeRecoveryMember[],
      },
      projectReferences: db.prepare("SELECT project_id AS projectId, target_id AS transactionId, created_at AS createdAt FROM project_references WHERE kind = 'ledger' ORDER BY project_id, target_id").all() as LedgerExchangeState['projectReferences'],
      checks: {
        incomeMinor: summary.incomeMinor, expenseMinor: summary.expenseMinor, repaymentMinor: summary.repaymentMinor,
      },
    }
    const snapshot: LedgerExchangeSnapshot = {
      format: LEDGER_EXCHANGE_FORMAT, version: LEDGER_EXCHANGE_VERSION,
      exportedAt: new Date((dependencies.now ?? Date.now)()).toISOString(),
      fingerprint: ledgerExchangeFingerprint(state),
      state,
    }
    // Check the actual public shape, including references, before returning it.
    return parseExchangeSnapshot(snapshot)
  }).deferred()
}

export function serializeLedgerExchange(snapshot: LedgerExchangeSnapshot): string {
  return JSON.stringify(verifyLedgerExchangeSnapshot(snapshot), null, 2) + '\n'
}

/** Verifies content consistency, NOT authenticity. Live baseline comparison
 * is required; SHA-256 is intentionally not a signature or authorization. */
export function verifyLedgerExchangeSnapshot(value: unknown): LedgerExchangeSnapshot {
  const snapshot = parseExchangeSnapshot(value)
  if (ledgerExchangeFingerprint(snapshot.state) !== snapshot.fingerprint) {
    throw new LedgerError('ledger-validation-failed', 400, 'Ledger exchange fingerprint mismatch')
  }
  const { state } = snapshot
  const active = state.transactions.filter(row => row.deletedAt === null)
  const balances = accountBalances(state.accounts, active)
  const totals = projectLedgerStatistics(active,
    new Set(active.filter(row => row.excludedFromStatistics).map(row => row.id)),
    new Map(state.categories.map(row => [row.id, row]))).summary
  if (state.accounts.some(row => balances.get(row.id) !== row.currentBalanceMinor)
    || state.checks.incomeMinor !== totals.incomeMinor || state.checks.expenseMinor !== totals.expenseMinor
    || state.checks.repaymentMinor !== totals.repaymentMinor) {
    throw new LedgerError('ledger-validation-failed', 400, 'Ledger exchange accounting checks mismatch')
  }
  return snapshot
}

/** Exact immutable facts are stronger than comparing totals: no amount, time,
 * direction, group, stable identity, archive/trash or project link can cancel
 * out another changed record. This is a necessary postcondition, not a
 * substitute for validating the authorized field-level diff and versions. */
export function assertLedgerExchangeFinancialFactsUnchanged(before: LedgerExchangeSnapshot, after: LedgerExchangeSnapshot): void {
  const facts = (state: LedgerExchangeState) => {
    const { revision: _revision, accounts, categories, transactions, ...immutable } = state
    return {
      ...immutable,
      accounts: accounts.map(({ name: _name, version: _version, updatedAt: _updated, ...row }) => row),
      categories: categories.map(({ name, normalizedName, version: _version, updatedAt: _updated, ...row }) =>
        row.protected || row.archivedAt !== null ? { ...row, name, normalizedName } : row),
      transactions: transactions.map(row => {
        // Deleted records are entirely read-only. Hidden group members cannot
        // be edited directly; the existing parent patch propagates note/location
        // and advances its companion version without changing accounting facts.
        if (row.deletedAt !== null) return row
        const { note: _note, location: _location, version: _version, updatedAt: _updated, ...rest } = row
        if (rest.groupId && rest.type !== 'transfer') return rest
        if (rest.type === 'income') {
          const { payee: _payee, categoryId: _category, deductions, ...income } = rest
          return { ...income, ...(deductions ? { deductions: deductions.map(({ name: _name, ...item }) => item) } : {}) }
        }
        if (rest.type === 'expense') {
          const { payee: _payee, categoryId: _category, ...expense } = rest
          return expense
        }
        if (rest.type === 'transfer') {
          const { payee: _payee, ...transfer } = rest
          return transfer
        }
        return rest
      }),
    }
  }
  if (canonicalExchangeJson(facts(before.state)) !== canonicalExchangeJson(facts(after.state))) {
    throw new LedgerError('ledger-validation-failed', 409, 'Ledger exchange financial facts changed')
  }
}

export function parseLedgerExchangeSnapshotJson(json: string): LedgerExchangeSnapshot {
  return verifyLedgerExchangeSnapshot(parseExchangeJson(json))
}

export function parseLedgerExchangeChangeSetJson(json: string) {
  if (Buffer.byteLength(json, 'utf8') > LEDGER_IMPORT_LIMITS.bytes) exchangeLimit('bytes')
  return parseExchangeChangeSet(parseExchangeJson(json))
}

/** Never rely on the export timestamp or on a proposal's own assertions. */
export function assertLedgerExchangeBaseline(
  current: LedgerExchangeSnapshot, expected: { readonly sourceLedgerId: string; readonly fingerprint: string },
): void {
  if (current.state.sourceLedgerId !== expected.sourceLedgerId || current.fingerprint !== expected.fingerprint) {
    throw new LedgerError('ledger-version-conflict', 409, 'Ledger exchange baseline no longer matches')
  }
}
