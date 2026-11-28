import type { Database as DatabaseT } from 'better-sqlite3'
import type { LedgerAnalysisExportDto } from '../../shared/ledgerAnalysis.js'
import { toLedgerAnalysisTransaction } from '../../shared/ledgerAnalysis.js'
import { currencyExponentFor } from '../../shared/ledgerCurrency.js'
import { createLedgerRepository } from './repository.js'
import { deriveCurrentBalance } from './balance.js'
import { LedgerError } from './errors.js'
import type { LedgerTransaction } from './domain.js'
import { transactionDto } from './projections.js'

export interface LedgerAnalysisExportDependencies {
  readonly now?: () => number
  /** Test seam for exercising a second-connection write after the snapshot has started. */
  readonly afterCategoriesRead?: () => void
}

/** Build the export from one SQLite read snapshot; this path does not use AI or cached context. */
export function createLedgerAnalysisExportSnapshot(
  db: DatabaseT,
  dependencies: LedgerAnalysisExportDependencies = {},
): LedgerAnalysisExportDto {
  const readSnapshot = db.transaction(() => {
    const repository = createLedgerRepository(db)
    const settings = repository.getSettings()
    if (settings === null) {
      throw new LedgerError('ledger-not-found', 404, 'Ledger Settings was not found')
    }

    const accounts = repository.listAccounts({ includeArchived: true })
    const categories = repository.listCategories({ includeArchived: true })
    dependencies.afterCategoriesRead?.()
    const transactions = repository.listActiveTransactions()
    const excludedIds = new Set(repository.listStatisticsExcludedTransactionIds())

    const transactionsByAccount = new Map<string, LedgerTransaction[]>(
      accounts.map(({ id }) => [id, []]),
    )
    for (const transaction of transactions) {
      const accountIds = transaction.type === 'transfer'
        ? [transaction.fromAccountId, transaction.toAccountId]
        : [transaction.accountId]
      for (const accountId of new Set(accountIds)) {
        transactionsByAccount.get(accountId)?.push(transaction)
      }
    }

    const accountNames = new Map(accounts.map(({ id, name }) => [id, name]))
    const categoryNames = new Map(categories.map(({ id, name }) => [id, name]))

    return {
      version: 1 as const,
      exportedAt: new Date((dependencies.now ?? Date.now)()).toISOString(),
      currency: settings.baseCurrency,
      timezone: settings.timezone,
      accounts: accounts.map((account) => ({
        id: account.id,
        name: account.name,
        nature: account.nature,
        type: account.type,
        openingBalanceMinor: account.openingBalanceMinor,
        openingDate: account.openingDate,
        currentBalanceMinor: deriveCurrentBalance(account, transactionsByAccount.get(account.id) ?? []),
        currency: account.currency,
        currencyExponent: currencyExponentFor(account.currency),
        note: account.note,
        archivedAt: account.archivedAt,
      })),
      transactions: transactions.map((transaction) => toLedgerAnalysisTransaction(
        transactionDto(transaction, excludedIds.has(transaction.id)),
        accountNames,
        categoryNames,
      )),
    } satisfies LedgerAnalysisExportDto
  })

  return readSnapshot.deferred()
}
