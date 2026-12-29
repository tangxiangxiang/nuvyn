import { transferCompanion } from './transferGroup.js'
import { randomUUID } from 'node:crypto'
import type { Database as DatabaseT } from 'better-sqlite3'
import {
  currencyExponentFor,
  normalizeLedgerCurrencyCode,
} from '../../shared/ledgerCurrency.js'
import { normalizeLedgerCategoryName } from '../../shared/ledgerNormalization.js'
import type {
  LedgerAccountCreateRequest,
  LedgerAccountDto,
  LedgerAccountIcon,
  LedgerAccountNature,
  LedgerAccountType,
  LedgerAdjustmentAppliedDto,
  LedgerAdjustmentEndpointRequest,
  LedgerAdjustmentTransactionDto,
  LedgerCategoryCreateRequest,
  LedgerCategoryDto,
  LedgerCategoryKind,
  LedgerSettingsCreateRequest,
  LedgerSettingsDto,
  LedgerTransactionCreateRequest,
  LedgerTransactionCleanupResult,
  LedgerTransactionDto,
  LedgerTransactionRecycleBinPage,
  LedgerTransactionRecycleBinQuery,
  LedgerTransactionStatisticsExclusionDto,
  LedgerTransferFeeMode,
  LedgerTransferKind,
} from '../../shared/ledgerProtocol.js'
import { ledgerTransactionContributesToStatistics } from '../../shared/ledgerAnalytics.js'
import { LEDGER_DEFAULT_ACCOUNT_ICONS, isBuiltinLedgerAccountIcon, isRemovableLedgerAccountIcon, isRetiredLedgerAccountIcon } from '../../shared/ledgerProtocol.js'
import {
  assertBalanceHistory,
  deriveCurrentBalance,
} from './balance.js'
import {
  isLedgerAccountTypeNature,
  type LedgerAccount,
  type LedgerCategory,
  type LedgerSettings,
  type AdjustmentTransaction,
  type ExpenseTransaction,
  type IncomeTransaction,
  type LedgerTransaction,
  type TransferTransaction,
} from './domain.js'
import { deductionTotal, isIncomeDeductions } from '../../shared/ledgerIncome.js'
import { LedgerError, ledgerValidationError } from './errors.js'
import {
  executeIdempotentLedgerCreate,
  ledgerAccountAdjustmentOperationScope,
  LEDGER_IDEMPOTENCY_OPERATION_SCOPES,
  type LedgerIdempotentResult,
  type LedgerReplayResult,
} from './idempotency.js'
import {
  assertPositiveMinor,
  assertSafeMinor,
  checkedAddMinor,
  checkedSubMinor,
} from './money.js'
import { createLedgerRepository, type LedgerRepository } from './repository.js'
import {
  parseAccountPatchRequest,
  parseCategoryPatchRequest,
  parseExpectedVersion,
  parseExpectedVersionCommand,
  parseSettingsPatchRequest,
  validateAccountIconUploads,
  parseTransactionRecoveryCommand,
  parseTransactionPatchRequest,
  type LedgerAccountPatchRequest,
  type LedgerCategoryPatchRequest,
  type LedgerSettingsPatchRequest,
  type LedgerTransactionPatchRequest,
} from './validation.js'
import { assertUtcMilliseconds, openingBoundaryMs, validateOccurredAt } from './time.js'
import { runLedgerWrite } from './writeTransaction.js'
import { seedDefaultLedgerCategories } from './defaultCategories.js'
import {
  assertTransactionDeletionMembers,
  createLedgerTransactionRecovery,
  LEDGER_TRANSACTION_RETENTION_MS,
  projectDeletedTransferBundle,
  purgeBlockedReason,
  remainingTransactionRetentionDays,
} from './transactionRecovery.js'

export interface LedgerServiceDependencies {
  readonly now?: () => number
  readonly createId?: () => string
}

export interface LedgerDeletedResponse {
  readonly deleted: true
  readonly id: string
}

export interface LedgerService {
  getSettings(): LedgerSettingsDto
  getSettingsOrNull(): LedgerSettingsDto | null
  createSettings(request: LedgerSettingsCreateRequest, idempotencyKey: string): LedgerReplayResult
  patchSettings(value: unknown): LedgerSettingsDto

  listAccounts(includeArchived: boolean): LedgerAccountDto[]
  getAccount(id: string): LedgerAccountDto
  createAccount(request: LedgerAccountCreateRequest, idempotencyKey: string): LedgerReplayResult
  patchAccount(id: string, value: unknown): LedgerAccountDto
  deleteAccount(id: string, value: unknown): LedgerDeletedResponse
  archiveAccount(id: string, value: unknown): LedgerAccountDto
  restoreAccount(id: string, value: unknown): LedgerAccountDto

  listCategories(
    kind: LedgerCategoryKind | undefined,
    includeArchived: boolean,
  ): LedgerCategoryDto[]
  createCategory(request: LedgerCategoryCreateRequest, idempotencyKey: string): LedgerReplayResult
  patchCategory(id: string, value: unknown): LedgerCategoryDto
  deleteCategory(id: string, value: unknown): LedgerDeletedResponse
  archiveCategory(id: string, value: unknown): LedgerCategoryDto
  restoreCategory(id: string, value: unknown): LedgerCategoryDto

  getTransaction(id: string): LedgerTransactionDto
  excludeTransactionFromStatistics(id: string): LedgerTransactionStatisticsExclusionDto
  restoreTransactionToStatistics(id: string): LedgerTransactionStatisticsExclusionDto
  createTransaction(
    request: LedgerTransactionCreateRequest,
    idempotencyKey: string,
  ): LedgerReplayResult
  patchTransaction(id: string, value: unknown): LedgerTransactionDto
  deleteTransaction(id: string, value: unknown): LedgerTransactionDto
  listTransactionRecycleBin(query: LedgerTransactionRecycleBinQuery): LedgerTransactionRecycleBinPage
  restoreDeletedTransaction(id: string, value: unknown): LedgerTransactionDto
  purgeDeletedTransaction(id: string, value: unknown): LedgerDeletedResponse
  clearTransactionRecycleBin(): LedgerTransactionCleanupResult
  purgeExpiredTransactions(): LedgerTransactionCleanupResult
  adjustAccount(
    id: string,
    request: LedgerAdjustmentEndpointRequest,
    idempotencyKey: string,
  ): LedgerReplayResult
}

type MutationRecord = Record<string, unknown>

function asMutationRecord(value: unknown): MutationRecord | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value as MutationRecord
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function notFound(entity: string): never {
  throw new LedgerError('ledger-not-found', 404, `${entity} was not found`)
}

function versionConflict(): never {
  throw new LedgerError('ledger-version-conflict', 409, 'Ledger resource version is stale')
}

function assertExpectedVersion(currentVersion: number, expectedVersion: number): void {
  if (currentVersion !== expectedVersion) versionConflict()
}

function nextVersion(currentVersion: number): number {
  if (currentVersion >= Number.MAX_SAFE_INTEGER) {
    throw ledgerValidationError('Ledger resource version cannot be incremented safely', {
      field: 'version',
    })
  }
  return currentVersion + 1
}

function generatedTimestamp(now: () => number): number {
  return assertUtcMilliseconds(now(), 'server timestamp')
}

function generatedId(createId: () => string): string {
  const id = createId()
  if (typeof id !== 'string' || id.length === 0) {
    throw ledgerValidationError('server-generated Ledger ID must be a non-empty string')
  }
  return id
}

function invalidAccountPair(type: LedgerAccountType, nature: LedgerAccountNature): never {
  throw new LedgerError(
    'ledger-invalid-account-pair',
    400,
    `Account type ${type} cannot use nature ${nature}`,
    { field: 'nature' },
  )
}

function assertAccountPair(type: LedgerAccountType, nature: LedgerAccountNature): void {
  if (!isLedgerAccountTypeNature(type, nature)) invalidAccountPair(type, nature)
}

function duplicateCategory(): never {
  throw new LedgerError(
    'ledger-duplicate-category',
    409,
    'A Ledger Category with the same kind and name already exists',
  )
}

function archivedAccount(): never {
  throw new LedgerError(
    'ledger-archived-account',
    409,
    'Archived Accounts must be restored before financial fields can be changed',
  )
}

function archivedCategory(): never {
  throw new LedgerError(
    'ledger-archived-category',
    409,
    'Archived Categories must be restored before they can be changed',
  )
}

function invalidTransactionPair(): never {
  throw ledgerValidationError('Transfer accounts must be distinct', { field: 'toAccountId' })
}

function categoryKindMismatch(): never {
  throw new LedgerError(
    'ledger-category-kind-mismatch',
    409,
    'Transaction type and Category kind must match',
    { field: 'categoryId' },
  )
}

function transactionTypeImmutable(): never {
  throw new LedgerError(
    'ledger-transaction-type-immutable',
    409,
    'Transaction type cannot be changed after creation',
    { field: 'type' },
  )
}

function transactionDeleted(): never {
  throw new LedgerError(
    'ledger-transaction-deleted',
    409,
    'Deleted Transactions are terminal and cannot be changed',
  )
}

function adjustmentImmutable(): never {
  throw new LedgerError(
    'ledger-adjustment-immutable',
    409,
    'Adjustment financial semantics cannot be changed; create a new Adjustment instead',
  )
}

function invalidTransactionPatchField(field: string): never {
  throw ledgerValidationError(`Field ${field} is not applicable to this Transaction type`, { field })
}

function transferPrincipalMinor(
  requestedAmountMinor: number,
  transferKind: LedgerTransferKind,
  feeMinor: number,
  feeMode: LedgerTransferFeeMode | undefined,
): number {
  if (transferKind === 'repayment') {
    assertPositiveMinor(checkedAddMinor(requestedAmountMinor, feeMinor), 'actual repayment debit')
  } else if (feeMode === 'deducted') {
    const received = checkedSubMinor(requestedAmountMinor, feeMinor)
    assertPositiveMinor(received, 'amountMinor after fee')
    return received
  } else if (feeMode === 'extra') {
    checkedAddMinor(requestedAmountMinor, feeMinor)
  }
  return requestedAmountMinor
}

function toSettingsDto(settings: LedgerSettings): LedgerSettingsDto {
  return {
    baseCurrency: settings.baseCurrency,
    currencyExponent: currencyExponentFor(settings.baseCurrency),
    timezone: settings.timezone,
    hasCreatedAccount: settings.hasCreatedAccount,
    version: settings.version,
    createdAt: settings.createdAt,
    updatedAt: settings.updatedAt,
    accountIcons: settings.accountIcons,
  }
}

function toCategoryDto(category: LedgerCategory): LedgerCategoryDto {
  return {
    id: category.id,
    kind: category.kind,
    name: category.name,
    normalizedName: category.normalizedName,
    ...(category.systemKey ? { systemKey: category.systemKey } : {}),
    ...(category.isDefault || category.systemKey ? { protected: true } : {}),
    ...(category.icon && category.icon !== 'wallet' ? { icon: category.icon } : {}),
    archivedAt: category.archivedAt,
    version: category.version,
    createdAt: category.createdAt,
    updatedAt: category.updatedAt,
  }
}

function incomeAmounts(
  input: Pick<LedgerTransactionPatchRequest, 'amountMinor' | 'grossAmountMinor' | 'deductions'>,
  current?: IncomeTransaction,
) {
  const { deductions, grossAmountMinor, amountMinor } = input
  if (deductions === undefined && grossAmountMinor === undefined) {
    const net = amountMinor ?? current?.amountMinor
    assertPositiveMinor(net)
    if (current?.deductions) checkedAddMinor(net, deductionTotal(current.deductions))
    return { amountMinor: net }
  }
  if (!isIncomeDeductions(deductions)) invalidTransactionPatchField('deductions')
  assertPositiveMinor(grossAmountMinor, 'grossAmountMinor')
  const net = checkedSubMinor(grossAmountMinor, deductionTotal(deductions))
  assertPositiveMinor(net, 'net income')
  if (amountMinor !== undefined && amountMinor !== net) {
    throw ledgerValidationError('Net income does not match gross income minus deductions', { field: 'amountMinor' })
  }
  return { amountMinor: net, deductions }
}

function toTransactionDto(
  transaction: LedgerTransaction,
  excludedFromStatistics = false,
): LedgerTransactionDto {
  const base = {
    id: transaction.id,
    ...(transaction.groupId ? { groupId: transaction.groupId } : {}),
    excludedFromStatistics,
    amountMinor: transaction.amountMinor,
    occurredAt: transaction.occurredAt,
    location: transaction.location,
    note: transaction.note,
    deletedAt: transaction.deletedAt,
    version: transaction.version,
    createdAt: transaction.createdAt,
    updatedAt: transaction.updatedAt,
  }

  switch (transaction.type) {
    case 'income':
      return {
        ...base,
        type: 'income',
        ...(transaction.deductions?.length ? { deductions: transaction.deductions } : {}),
        accountId: transaction.accountId,
        categoryId: transaction.categoryId,
        payee: transaction.payee,
      }
    case 'expense':
      return {
        ...base,
        type: 'expense',
        ...(transaction.excludedFromBudget ? { excludedFromBudget: true } : {}),
        accountId: transaction.accountId,
        categoryId: transaction.categoryId,
        payee: transaction.payee,
      }
    case 'transfer':
      return {
        ...base,
        type: 'transfer',
        transferKind: transaction.transferKind,
        ...(transaction.interestExcludedFromBudget ? { interestExcludedFromBudget: true } : {}),
        ...(transaction.feeMode ? { feeMode: transaction.feeMode as LedgerTransferFeeMode } : {}),
        fromAccountId: transaction.fromAccountId,
        toAccountId: transaction.toAccountId,
        payee: transaction.payee,
      }
    case 'adjustment':
      return {
        ...base,
        type: 'adjustment',
        accountId: transaction.accountId,
        adjustmentCalculatedBalanceMinor: transaction.adjustmentCalculatedBalanceMinor,
        adjustmentTargetBalanceMinor: transaction.adjustmentTargetBalanceMinor,
      }
  }
}

function toAdjustmentDto(transaction: AdjustmentTransaction): LedgerAdjustmentTransactionDto {
  const dto = toTransactionDto(transaction)
  if (dto.type !== 'adjustment') {
    throw new Error('Ledger Adjustment DTO conversion received a non-adjustment transaction')
  }
  return dto
}

export function createLedgerService(
  db: DatabaseT,
  repository: LedgerRepository = createLedgerRepository(db),
  dependencies: LedgerServiceDependencies = {},
): LedgerService {
  const now = dependencies.now ?? Date.now
  const transactionRecovery = createLedgerTransactionRecovery(db, repository)
  const createId = dependencies.createId ?? randomUUID

  function requireSettings(): LedgerSettings {
    const settings = repository.getSettings()
    if (settings === null) notFound('Ledger Settings')
    return settings
  }

  function getSettingsOrNull(): LedgerSettingsDto | null {
    const settings = repository.getSettings()
    return settings === null ? null : toSettingsDto(settings)
  }

  function toAccountDto(account: LedgerAccount): LedgerAccountDto {
    return {
      id: account.id,
      name: account.name,
      type: account.type,
      nature: account.nature,
      ...(account.icon && account.icon !== 'wallet' ? { icon: account.icon } : {}),
      openingBalanceMinor: account.openingBalanceMinor,
      openingDate: account.openingDate,
      currency: account.currency,
      currencyExponent: currencyExponentFor(account.currency),
      note: account.note,
      ...(account.cardNumber ? { cardNumber: account.cardNumber } : {}),
      archivedAt: account.archivedAt,
      version: account.version,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      currentBalanceMinor: deriveCurrentBalance(
        account,
        repository.listActiveTransactionsForAccount(account.id),
      ),
    }
  }

  function requireAccount(id: string): LedgerAccount {
    const account = repository.getAccount(id)
    if (account === null) notFound('Ledger Account')
    return account
  }

  function requireActiveAccount(id: string): LedgerAccount {
    const account = requireAccount(id)
    if (account.archivedAt !== null) archivedAccount()
    return account
  }

  function requireCategory(id: string): LedgerCategory {
    const category = repository.getCategory(id)
    if (category === null) notFound('Ledger Category')
    return category
  }

  function assertTransactionCurrency(
    settings: LedgerSettings,
    account: LedgerAccount,
  ): void {
    if (account.currency !== settings.baseCurrency) {
      throw new LedgerError(
        'ledger-currency-mismatch',
        409,
        'Transaction Account currency must match the Ledger base currency',
        { field: 'accountId' },
      )
    }
  }

  function assertTransactionTime(
    settings: LedgerSettings,
    accounts: readonly LedgerAccount[],
    occurredAt: number,
    nowMs: number,
  ): void {
    validateOccurredAt(occurredAt, nowMs)
    for (const account of accounts) {
      if (occurredAt < openingBoundaryMs(account.openingDate, settings.timezone)) {
        throw new LedgerError(
          'ledger-opening-date-conflict',
          409,
          'Transaction occurredAt cannot precede an Account opening boundary',
          { field: 'occurredAt', accountId: account.id },
        )
      }
    }
  }

  function assertCategoryForTransaction(
    category: LedgerCategory,
    type: 'income' | 'expense',
  ): void {
    if (category.kind !== type) categoryKindMismatch()
  }

  function requireSystemCategory(systemKey: 'interest' | 'fee'): LedgerCategory {
    const category = repository.findCategoryBySystemKey(systemKey)
    if (category === null || category.archivedAt !== null) {
      throw ledgerValidationError('Required Ledger system category is unavailable', {
        field: 'systemKey',
        systemKey,
      })
    }
    return category
  }

  function companionPayee(
    transferKind: LedgerTransferKind,
    fromAccountName: string,
    toAccountName: string,
    transferPayee: string,
  ): string {
    if (transferKind === 'repayment') return `${toAccountName}还款利息`
    if (transferKind === 'withdrawal') return `${fromAccountName}提现手续费`
    return transferPayee
  }

  function assertTransferKindAccounts(
    kind: LedgerTransferKind,
    fromAccount: LedgerAccount,
    toAccount: LedgerAccount,
  ): void {
    const valid = kind === 'general'
      || (kind === 'repayment' && fromAccount.nature === 'asset' && toAccount.nature === 'liability')
      || (kind === 'withdrawal' && fromAccount.nature === 'asset' && toAccount.nature === 'asset')
    if (!valid) {
      throw ledgerValidationError('Transfer kind does not match the selected Account natures', {
        field: 'transferKind',
        transferKind: kind,
        fromAccountNature: fromAccount.nature,
        toAccountNature: toAccount.nature,
      })
    }
  }

  function transactionAccountIds(transaction: LedgerTransaction): readonly string[] {
    switch (transaction.type) {
      case 'income':
      case 'expense':
      case 'adjustment':
        return [transaction.accountId]
      case 'transfer':
        return [transaction.fromAccountId, transaction.toAccountId]
    }
  }

  function transactionAccounts(transaction: LedgerTransaction): LedgerAccount[] {
    return transactionAccountIds(transaction).map(requireAccount)
  }

  function assertAccountHistories(accountIds: Iterable<string>): void {
    // Reuse the same effects and arithmetic as the current balance projection. Call
    // after writing the complete mutation, including any grouped companion.
    for (const id of new Set(accountIds)) {
      assertBalanceHistory(requireAccount(id), repository.iterateActiveTransactionsForAccount(id))
    }
  }

  function assertTransactionAccountsNotArchived(transaction: LedgerTransaction): void {
    if (transactionAccounts(transaction).some((account) => account.archivedAt !== null)) {
      archivedAccount()
    }
  }

  function assertArchivedPatchWhitelist(
    transaction: LedgerTransaction,
    rawRecord: MutationRecord | null,
  ): void {
    if (!transactionAccounts(transaction).some((account) => account.archivedAt !== null)) return
    if (rawRecord === null) archivedAccount()

    const allowed = new Set(['expectedVersion', 'note'])
    if (transaction.type === 'expense') allowed.add('excludedFromBudget')
    if (transaction.type === 'transfer' && transaction.transferKind === 'repayment') allowed.add('interestExcludedFromBudget')
    if (transaction.type !== 'adjustment') allowed.add('payee')
    if (transaction.type === 'expense' || transaction.type === 'adjustment') allowed.add('location')
    if (Object.keys(rawRecord).some((key) => !allowed.has(key))) archivedAccount()
  }

  function assertCandidateAccountsNotArchived(
    transaction: LedgerTransaction,
    rawRecord: MutationRecord | null,
  ): void {
    if (rawRecord === null) return
    const fields: readonly string[] = transaction.type === 'transfer'
      ? ['fromAccountId', 'toAccountId']
      : ['accountId']
    for (const field of fields) {
      if (!hasOwn(rawRecord, field) || typeof rawRecord[field] !== 'string') continue
      const candidate = repository.getAccount(rawRecord[field])
      if (candidate !== null && candidate.archivedAt !== null) archivedAccount()
    }
  }

  function assertPatchFields(
    transaction: LedgerTransaction,
    patch: LedgerTransactionPatchRequest,
  ): void {
    if (transaction.type !== 'expense' && patch.excludedFromBudget !== undefined) invalidTransactionPatchField('excludedFromBudget')
    if (transaction.type !== 'transfer' && patch.interestExcludedFromBudget !== undefined) invalidTransactionPatchField('interestExcludedFromBudget')
    if (transaction.type !== 'income' && patch.deductions !== undefined) invalidTransactionPatchField('deductions')
    const inapplicable = transaction.type === 'income' || transaction.type === 'expense'
      ? ['transferKind', 'fromAccountId', 'toAccountId', 'feeMinor', 'feeMode', 'adjustmentCalculatedBalanceMinor', 'adjustmentTargetBalanceMinor']
      : transaction.type === 'transfer'
        ? ['accountId', 'categoryId', 'adjustmentCalculatedBalanceMinor', 'adjustmentTargetBalanceMinor']
        : ['transferKind', 'amountMinor', 'accountId', 'fromAccountId', 'toAccountId', 'categoryId', 'occurredAt', 'payee',
          'feeMinor', 'feeMode', 'adjustmentCalculatedBalanceMinor', 'adjustmentTargetBalanceMinor']

    for (const field of inapplicable) {
      if (hasOwn(patch, field)) {
        if (transaction.type === 'adjustment') adjustmentImmutable()
        invalidTransactionPatchField(field)
      }
    }
  }

  function assertCandidateCategory(
    categoryId: string,
    type: 'income' | 'expense',
  ): LedgerCategory {
    const category = requireCategory(categoryId)
    if (category.archivedAt !== null) archivedCategory()
    assertCategoryForTransaction(category, type)
    return category
  }

  function checkSettingsLock(settings: LedgerSettings, value: unknown): void {
    if (!settings.hasCreatedAccount && !db.prepare('SELECT 1 FROM ledger_budget_amounts UNION ALL SELECT 1 FROM ledger_budget_cycle_config LIMIT 1').get()) return
    const record = asMutationRecord(value)
    if (record === null) return

    if (hasOwn(record, 'timezone') && record.timezone !== settings.timezone) {
      throw new LedgerError(
        'ledger-timezone-locked',
        409,
        'Ledger timezone is locked after the first Account or Budget is created',
        { field: 'timezone' },
      )
    }

    if (hasOwn(record, 'baseCurrency')) {
      let sameCurrency = false
      if (typeof record.baseCurrency === 'string') {
        try {
          sameCurrency = normalizeLedgerCurrencyCode(record.baseCurrency) === settings.baseCurrency
        } catch {
          sameCurrency = false
        }
      }
      if (!sameCurrency) {
        throw new LedgerError(
          'ledger-base-currency-locked',
          409,
          'Ledger base currency is locked after the first Account or Budget is created',
          { field: 'baseCurrency' },
        )
      }
    }
  }

  function patchSettings(value: unknown): LedgerSettingsDto {
    return runLedgerWrite(db, () => {
      const settings = requireSettings()
      checkSettingsLock(settings, value)

      // Compare the expected version before the full payload parser so a
      // valid stale command cannot be masked by an unrelated payload error.
      const rawRecord = asMutationRecord(value)
      if (rawRecord !== null) {
        const expectedVersion = parseExpectedVersion(rawRecord)
        assertExpectedVersion(settings.version, expectedVersion)
      }
      const patch = parseSettingsPatchRequest(value)
      assertExpectedVersion(settings.version, patch.expectedVersion)

      const accountIcons = patch.accountIcons && validateAccountIconUploads(patch.accountIcons, settings.accountIcons)
      if (accountIcons) {
        const previous = settings.accountIcons
        const active = new Set(accountIcons.availableIcons)
        const archived = new Set(accountIcons.archivedIcons ?? [])
        const previousActive = new Set(previous.availableIcons)
        const previousArchived = new Set(previous.archivedIcons ?? [])
        for (const id of active) {
          if (archived.has(id)) throw ledgerValidationError('Account icon cannot be active and archived', { field: 'accountIcons' })
        }
        for (const id of [...active, ...archived]) {
          if (isRetiredLedgerAccountIcon(id) && !previousActive.has(id) && !previousArchived.has(id)) {
            throw ledgerValidationError('Retired account icon is no longer available', { field: 'accountIcons' })
          }
        }
        for (const id of previousActive) {
          if (!active.has(id) && (LEDGER_DEFAULT_ACCOUNT_ICONS.includes(id)
            || (isRetiredLedgerAccountIcon(id) && !archived.has(id)))) {
            throw ledgerValidationError('Account icon cannot be removed from the active catalog', { field: 'accountIcons' })
          }
        }
        if ([...previousArchived].some(id => LEDGER_DEFAULT_ACCOUNT_ICONS.includes(id) && !active.has(id) && !archived.has(id))) {
          throw ledgerValidationError('Archived default account icons must be retained', { field: 'accountIcons' })
        }
        const removedIds = new Set<LedgerAccountIcon>([
          ...[...previousActive].filter(id => isRemovableLedgerAccountIcon(id) && !active.has(id)),
          ...[...previousArchived].filter(id => isRemovableLedgerAccountIcon(id) && !active.has(id) && !archived.has(id)),
          ...Object.keys(previous.customIcons).filter(id => !isBuiltinLedgerAccountIcon(id)
            && !Object.hasOwn(accountIcons.customIcons, id)) as LedgerAccountIcon[],
        ])
        if (removedIds.size && [
          ...repository.listAccounts({ includeArchived: true }),
          ...repository.listCategories({ includeArchived: true }),
        ].some(item => item.icon && removedIds.has(item.icon))) {
          throw ledgerValidationError('Account icon is still in use', { field: 'accountIcons' })
        }
      }

      const updated: LedgerSettings = {
        ...settings,
        ...(patch.baseCurrency === undefined ? {} : { baseCurrency: patch.baseCurrency }),
        ...(patch.timezone === undefined ? {} : { timezone: patch.timezone }),
        ...(accountIcons === undefined ? {} : { accountIcons }),
        version: nextVersion(settings.version),
        updatedAt: generatedTimestamp(now),
      }
      if (repository.updateSettings({ settings: updated, expectedVersion: settings.version }) !== 1) {
        versionConflict()
      }
      return toSettingsDto(updated)
    })
  }

  function createSettings(
    request: LedgerSettingsCreateRequest,
    idempotencyKey: string,
  ): LedgerReplayResult {
    return executeIdempotentLedgerCreate(db, repository, {
      operationScope: LEDGER_IDEMPOTENCY_OPERATION_SCOPES.settings,
      idempotencyKey,
      request,
      mutation: (): LedgerIdempotentResult => {
        if (repository.getSettings() !== null) {
          throw new LedgerError(
            'ledger-settings-already-initialized',
            409,
            'Ledger Settings are already initialized',
          )
        }
        const timestamp = generatedTimestamp(now)
        const settings: LedgerSettings = {
          baseCurrency: request.baseCurrency,
          timezone: request.timezone,
          hasCreatedAccount: false,
          version: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
          accountIcons: {
            defaultIcon: 'wallet',
            availableIcons: LEDGER_DEFAULT_ACCOUNT_ICONS,
            customIcons: {},
            customIconNames: {},
          },
        }
        repository.insertSettings(settings)
        seedDefaultLedgerCategories(repository, {
          now: () => generatedTimestamp(now),
          createId: () => generatedId(createId),
        })
        return {
          resultStatus: 'committed',
          responseStatus: 201,
          responseBody: toSettingsDto(settings),
          resultType: 'settings',
          resultId: 'ledger-settings',
        }
      },
    })
  }

  function listAccounts(includeArchived: boolean): LedgerAccountDto[] {
    requireSettings()
    return repository
      .listAccounts({ includeArchived })
      .map(toAccountDto)
  }

  function getAccount(id: string): LedgerAccountDto {
    requireSettings()
    const account = repository.getAccount(id)
    if (account === null) notFound('Ledger Account')
    return toAccountDto(account)
  }

  function assertAvailableRetiredIcon(settings: LedgerSettings, icon: LedgerAccountIcon | undefined): void {
    if (icon && isRetiredLedgerAccountIcon(icon) && !settings.accountIcons.availableIcons.includes(icon)) {
      throw ledgerValidationError('Retired account icon is no longer available', { field: 'icon' })
    }
  }

  function createAccount(
    request: LedgerAccountCreateRequest,
    idempotencyKey: string,
  ): LedgerReplayResult {
    return executeIdempotentLedgerCreate(db, repository, {
      operationScope: LEDGER_IDEMPOTENCY_OPERATION_SCOPES.accounts,
      idempotencyKey,
      request,
      mutation: (): LedgerIdempotentResult => {
        const settings = requireSettings()
        assertAvailableRetiredIcon(settings, request.icon)
        assertAccountPair(request.type, request.nature)
        if (request.currency !== settings.baseCurrency) {
          throw new LedgerError(
            'ledger-currency-mismatch',
            409,
            'Account currency must match the Ledger base currency',
            { field: 'currency' },
          )
        }

        const timestamp = generatedTimestamp(now)
        const account: LedgerAccount = {
          id: generatedId(createId),
          name: request.name,
          type: request.type,
          nature: request.nature,
          icon: request.icon ?? 'wallet',
          openingBalanceMinor: request.openingBalanceMinor,
          openingDate: request.openingDate,
          currency: request.currency,
          note: request.note,
          cardNumber: request.cardNumber ?? '',
          archivedAt: null,
          version: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        }
        repository.insertAccount(account)

        if (!settings.hasCreatedAccount) {
          const markedSettings: LedgerSettings = {
            ...settings,
            hasCreatedAccount: true,
          }
          if (repository.updateSettings({
            settings: markedSettings,
            expectedVersion: settings.version,
          }) !== 1) {
            versionConflict()
          }
        }

        return {
          resultStatus: 'committed',
          responseStatus: 201,
          responseBody: toAccountDto(account),
          resultType: 'account',
          resultId: account.id,
        }
      },
    })
  }

  function patchAccount(id: string, value: unknown): LedgerAccountDto {
    return runLedgerWrite(db, () => {
      const settings = requireSettings()
      const account = repository.getAccount(id)
      if (account === null) notFound('Ledger Account')

      const rawRecord = asMutationRecord(value)
      if (account.archivedAt !== null && rawRecord !== null) {
        const allowed = new Set(['expectedVersion', 'name', 'note'])
        if (Object.keys(rawRecord).some((key) => !allowed.has(key))) archivedAccount()
      }

      if (rawRecord !== null) {
        const expectedVersion = parseExpectedVersion(rawRecord)
        assertExpectedVersion(account.version, expectedVersion)
      }
      const patch = parseAccountPatchRequest(value)
      assertExpectedVersion(account.version, patch.expectedVersion)
      if (patch.icon !== account.icon) assertAvailableRetiredIcon(settings, patch.icon)

      const hasHistory = repository.hasAccountHistory(id)
      const financialFields: readonly (keyof LedgerAccountPatchRequest)[] = [
        'type',
        'nature',
        'openingBalanceMinor',
        'openingDate',
      ]
      if (hasHistory && financialFields.some((field) => hasOwn(patch, field))) {
        throw ledgerValidationError(
          'Account financial interpretation fields cannot be changed after transaction history exists',
        )
      }

      const type = patch.type ?? account.type
      const nature = patch.nature ?? account.nature
      assertAccountPair(type, nature)
      const updated: LedgerAccount = {
        ...account,
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.note === undefined ? {} : { note: patch.note }),
        ...(patch.cardNumber === undefined ? {} : { cardNumber: patch.cardNumber }),
        ...(patch.icon === undefined ? {} : { icon: patch.icon }),
        type,
        nature,
        ...(patch.openingBalanceMinor === undefined
          ? {}
          : { openingBalanceMinor: patch.openingBalanceMinor }),
        ...(patch.openingDate === undefined ? {} : { openingDate: patch.openingDate }),
        version: nextVersion(account.version),
        updatedAt: generatedTimestamp(now),
      }
      if (repository.updateAccount({ account: updated, expectedVersion: account.version }) !== 1) {
        versionConflict()
      }
      return toAccountDto(updated)
    })
  }

  function deleteAccount(id: string, value: unknown): LedgerDeletedResponse {
    return runLedgerWrite(db, () => {
      requireSettings()
      const account = repository.getAccount(id)
      if (account === null) notFound('Ledger Account')
      const expectedVersion = parseExpectedVersionCommand(value)
      assertExpectedVersion(account.version, expectedVersion)
      if (repository.hasAccountHistory(id)) {
        throw new LedgerError(
          'ledger-account-has-history',
          409,
          'Ledger Account cannot be physically deleted after transaction history exists',
        )
      }
      if (repository.deleteAccount(id) !== 1) versionConflict()
      return { deleted: true, id }
    })
  }

  function archiveAccount(id: string, value: unknown): LedgerAccountDto {
    return runLedgerWrite(db, () => {
      requireSettings()
      const account = repository.getAccount(id)
      if (account === null) notFound('Ledger Account')
      if (account.archivedAt !== null) archivedAccount()
      const expectedVersion = parseExpectedVersionCommand(value)
      assertExpectedVersion(account.version, expectedVersion)

      const currentBalanceMinor = deriveCurrentBalance(
        account,
        repository.listActiveTransactionsForAccount(id),
      )
      if (currentBalanceMinor !== 0) {
        throw new LedgerError(
          'ledger-account-nonzero-balance',
          409,
          'Ledger Account must have a zero current balance before archiving',
          { currentBalanceMinor },
        )
      }

      const timestamp = generatedTimestamp(now)
      const updated: LedgerAccount = {
        ...account,
        archivedAt: timestamp,
        version: nextVersion(account.version),
        updatedAt: timestamp,
      }
      if (repository.updateAccount({ account: updated, expectedVersion: account.version }) !== 1) {
        versionConflict()
      }
      return toAccountDto(updated)
    })
  }

  function restoreAccount(id: string, value: unknown): LedgerAccountDto {
    return runLedgerWrite(db, () => {
      requireSettings()
      const account = repository.getAccount(id)
      if (account === null) notFound('Ledger Account')
      const expectedVersion = parseExpectedVersionCommand(value)
      assertExpectedVersion(account.version, expectedVersion)
      if (account.archivedAt === null) return toAccountDto(account)

      const updated: LedgerAccount = {
        ...account,
        archivedAt: null,
        version: nextVersion(account.version),
        updatedAt: generatedTimestamp(now),
      }
      if (repository.updateAccount({ account: updated, expectedVersion: account.version }) !== 1) {
        versionConflict()
      }
      return toAccountDto(updated)
    })
  }

  function requireUserTransaction(id: string): LedgerTransaction {
    const transaction = repository.getTransaction(id)
    if (
      transaction === null
      || ((transaction.type === 'expense' || transaction.type === 'income')
        && transaction.groupId !== undefined)
    ) {
      notFound('Ledger Transaction')
    }
    return transaction
  }

  function requireStatisticsEligibleTransaction(id: string): LedgerTransaction {
    const transaction = repository.getTransaction(id)
    if (transaction === null) notFound('Ledger Transaction')
    if (transaction.deletedAt !== null) transactionDeleted()

    if ((transaction.type === 'expense' || transaction.type === 'income') && transaction.groupId !== undefined) {
      const group = repository.listTransactionsByGroupId(transaction.groupId)
      const parent = group.find((item): item is TransferTransaction => item.type === 'transfer'
        && item.groupId === transaction.groupId
        && (item.transferKind === 'repayment' || item.transferKind === 'withdrawal'))
      if (!parent || transferCompanion(parent, group, repository)?.id !== transaction.id) notFound('Ledger Transaction')
    }

    if (!ledgerTransactionContributesToStatistics(transaction)) {
      throw ledgerValidationError('Transaction does not contribute to Ledger statistics', {
        field: 'transactionId',
      })
    }
    return transaction
  }

  function getTransaction(id: string): LedgerTransactionDto {
    requireSettings()
    const transaction = requireUserTransaction(id)
    return toTransactionDto(transaction, repository.isTransactionExcludedFromStatistics(transaction.id))
  }

  function excludeTransactionFromStatistics(id: string): LedgerTransactionStatisticsExclusionDto {
    return runLedgerWrite(db, () => {
      requireSettings()
      const transaction = requireStatisticsEligibleTransaction(id)
      repository.excludeTransactionFromStatistics(transaction.id, generatedTimestamp(now))
      return {
        transactionId: transaction.id,
        excludedFromStatistics: true,
      }
    })
  }

  function restoreTransactionToStatistics(id: string): LedgerTransactionStatisticsExclusionDto {
    return runLedgerWrite(db, () => {
      requireSettings()
      const transaction = requireStatisticsEligibleTransaction(id)
      repository.restoreTransactionToStatistics(transaction.id)
      return {
        transactionId: transaction.id,
        excludedFromStatistics: false,
      }
    })
  }

  function createTransaction(
    request: LedgerTransactionCreateRequest,
    idempotencyKey: string,
  ): LedgerReplayResult {
    if (request.type === 'adjustment') {
      throw ledgerValidationError(
        'Adjustment creation must use the Account Adjustment endpoint',
        { field: 'type' },
      )
    }

    return executeIdempotentLedgerCreate(db, repository, {
      operationScope: LEDGER_IDEMPOTENCY_OPERATION_SCOPES.transactions,
      idempotencyKey,
      request,
      mutation: (): LedgerIdempotentResult => {
        const settings = requireSettings()
        const timestamp = generatedTimestamp(now)

        switch (request.type) {
          case 'income': {
            const account = requireActiveAccount(request.accountId)
            const category = assertCandidateCategory(request.categoryId, 'income')
            assertTransactionCurrency(settings, account)
            assertTransactionTime(settings, [account], request.occurredAt, timestamp)

            const transaction: IncomeTransaction = {
              id: generatedId(createId),
              type: 'income',
              ...incomeAmounts(request),
              accountId: account.id,
              categoryId: category.id,
              occurredAt: request.occurredAt,
              location: request.location ?? '',
              payee: request.payee,
              note: request.note,
              deletedAt: null,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            }
            repository.insertTransaction(transaction)
            assertAccountHistories([account.id])
            return {
              resultStatus: 'committed',
              responseStatus: 201,
              responseBody: toTransactionDto(transaction),
              resultType: 'transaction',
              resultId: transaction.id,
            }
          }

          case 'expense': {
            const account = requireActiveAccount(request.accountId)
            const category = assertCandidateCategory(request.categoryId, 'expense')
            assertTransactionCurrency(settings, account)
            assertTransactionTime(settings, [account], request.occurredAt, timestamp)

            const transaction: ExpenseTransaction = {
              id: generatedId(createId),
              type: 'expense',
              excludedFromBudget: request.excludedFromBudget,
              amountMinor: request.amountMinor,
              accountId: account.id,
              categoryId: category.id,
              occurredAt: request.occurredAt,
              location: request.location ?? '',
              payee: request.payee,
              note: request.note,
              deletedAt: null,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            }
            repository.insertTransaction(transaction)
            assertAccountHistories([account.id])
            return {
              resultStatus: 'committed',
              responseStatus: 201,
              responseBody: toTransactionDto(transaction),
              resultType: 'transaction',
              resultId: transaction.id,
            }
          }

          case 'transfer': {
            if (request.fromAccountId === request.toAccountId) invalidTransactionPair()
            const fromAccount = requireActiveAccount(request.fromAccountId)
            const toAccount = requireActiveAccount(request.toAccountId)
            const transferKind = request.transferKind ?? 'general'
            assertTransferKindAccounts(transferKind, fromAccount, toAccount)
            assertTransactionCurrency(settings, fromAccount)
            assertTransactionCurrency(settings, toAccount)
            assertTransactionTime(
              settings,
              [fromAccount, toAccount],
              request.occurredAt,
              timestamp,
            )

            const feeMinor = request.feeMinor ?? 0
            assertSafeMinor(feeMinor, 'feeMinor')
            if (feeMinor < 0 && transferKind !== 'repayment') {
              throw ledgerValidationError('Only repayment rebates may have a negative feeMinor', {
                field: 'feeMinor',
              })
            }
            if (feeMinor === 0 && request.feeMode !== undefined) {
              throw ledgerValidationError('feeMode requires a positive feeMinor', {
                field: 'feeMinor',
              })
            }
            if (feeMinor !== 0 && transferKind === 'general') {
              throw ledgerValidationError('A fee can only be attached to a repayment or withdrawal', {
                field: 'transferKind',
              })
            }
            const feeCategory = feeMinor !== 0
              ? requireSystemCategory(transferKind === 'repayment' ? 'interest' : 'fee')
              : null
            let feeMode: LedgerTransferFeeMode | undefined
            if (feeMinor !== 0 && transferKind === 'repayment') {
              if (request.feeMode !== undefined) {
                throw ledgerValidationError('Repayment fees do not support a feeMode', {
                  field: 'feeMode',
                })
              }
            } else if (feeMinor > 0 && transferKind === 'withdrawal') {
              feeMode = request.feeMode ?? 'extra'
            }
            if (request.interestExcludedFromBudget !== undefined && (transferKind !== 'repayment' || feeMinor <= 0)) {
              throw ledgerValidationError('Interest budget exclusion requires positive repayment interest', { field: 'interestExcludedFromBudget' })
            }
            const transferAmountMinor = transferPrincipalMinor(request.amountMinor, transferKind, feeMinor, feeMode)
            const groupId = feeMinor !== 0 ? generatedId(createId) : undefined

            const transaction: TransferTransaction = {
              id: generatedId(createId),
              type: 'transfer',
              transferKind,
              ...(request.interestExcludedFromBudget ? { interestExcludedFromBudget: true } : {}),
              ...(groupId ? { groupId } : {}),
              ...(feeMode ? { feeMode } : {}),
              amountMinor: transferAmountMinor,
              fromAccountId: fromAccount.id,
              toAccountId: toAccount.id,
              occurredAt: request.occurredAt,
              location: request.location ?? '',
              payee: request.payee,
              note: request.note,
              deletedAt: null,
              version: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            }
            repository.insertTransaction(transaction)
            if (feeMinor !== 0 && feeCategory && groupId) {
              const companionBase = {
                id: generatedId(createId),
                groupId,
                amountMinor: Math.abs(feeMinor),
                accountId: fromAccount.id,
                categoryId: feeCategory.id,
                occurredAt: request.occurredAt,
                location: request.location ?? '',
                payee: companionPayee(transferKind, fromAccount.name, toAccount.name, request.payee),
                note: request.note,
                deletedAt: null,
                version: 1,
                createdAt: timestamp,
                updatedAt: timestamp,
              }
              const fee: ExpenseTransaction | IncomeTransaction = feeMinor < 0
                ? { ...companionBase, type: 'income' }
                : { ...companionBase, type: 'expense' }
              repository.insertTransaction(fee)
            }
            assertAccountHistories([fromAccount.id, toAccount.id])
            return {
              resultStatus: 'committed',
              responseStatus: 201,
              responseBody: toTransactionDto(transaction),
              resultType: 'transaction',
              resultId: transaction.id,
            }
          }
        }
      },
    })
  }

  function patchTransaction(id: string, value: unknown): LedgerTransactionDto {
    return runLedgerWrite(db, () => {
      const settings = requireSettings()
      const transaction = requireUserTransaction(id)

      const rawRecord = asMutationRecord(value)
      if (transaction.deletedAt !== null) transactionDeleted()
      assertArchivedPatchWhitelist(transaction, rawRecord)
      assertCandidateAccountsNotArchived(transaction, rawRecord)

      if (rawRecord !== null) {
        const expectedVersion = parseExpectedVersion(rawRecord)
        assertExpectedVersion(transaction.version, expectedVersion)
      }

      const patch = parseTransactionPatchRequest(value, transaction.note)
      assertExpectedVersion(transaction.version, patch.expectedVersion)
      if (hasOwn(patch, 'type') && patch.type !== transaction.type) transactionTypeImmutable()
      if (transaction.type === 'adjustment' && hasOwn(patch, 'type')) adjustmentImmutable()
      assertPatchFields(transaction, patch)

      const timestamp = generatedTimestamp(now)

      switch (transaction.type) {
        case 'income': {
          const accountId = patch.accountId ?? transaction.accountId
          const categoryId = patch.categoryId ?? transaction.categoryId
          const account = hasOwn(patch, 'accountId')
            ? requireActiveAccount(accountId)
            : requireAccount(accountId)
          const category = hasOwn(patch, 'categoryId')
            ? assertCandidateCategory(categoryId, 'income')
            : requireCategory(categoryId)
          assertCategoryForTransaction(category, 'income')
          assertTransactionCurrency(settings, account)
          const occurredAt = patch.occurredAt ?? transaction.occurredAt
          assertTransactionTime(settings, [account], occurredAt, timestamp)

          const updated: IncomeTransaction = {
            ...transaction,
            ...incomeAmounts(patch, transaction),
            accountId: account.id,
            categoryId: category.id,
            occurredAt,
            location: patch.location ?? transaction.location,
            payee: patch.payee ?? transaction.payee,
            note: patch.note ?? transaction.note,
            version: nextVersion(transaction.version),
            updatedAt: timestamp,
          }
          if (repository.updateTransaction({
            transaction: updated,
            expectedVersion: transaction.version,
          }) !== 1) versionConflict()
          if (updated.amountMinor !== transaction.amountMinor || updated.accountId !== transaction.accountId || occurredAt !== transaction.occurredAt) {
            assertAccountHistories([transaction.accountId, updated.accountId])
          }
          return toTransactionDto(updated, repository.isTransactionExcludedFromStatistics(updated.id))
        }

        case 'expense': {
          const accountId = patch.accountId ?? transaction.accountId
          const categoryId = patch.categoryId ?? transaction.categoryId
          const account = hasOwn(patch, 'accountId')
            ? requireActiveAccount(accountId)
            : requireAccount(accountId)
          const category = hasOwn(patch, 'categoryId')
            ? assertCandidateCategory(categoryId, 'expense')
            : requireCategory(categoryId)
          assertCategoryForTransaction(category, 'expense')
          assertTransactionCurrency(settings, account)
          const occurredAt = patch.occurredAt ?? transaction.occurredAt
          assertTransactionTime(settings, [account], occurredAt, timestamp)

          if (patch.excludedFromBudget !== undefined && patch.excludedFromBudget === Boolean(transaction.excludedFromBudget)
            && account.id === transaction.accountId && category.id === transaction.categoryId && occurredAt === transaction.occurredAt
            && (patch.amountMinor ?? transaction.amountMinor) === transaction.amountMinor
            && (patch.location ?? transaction.location) === transaction.location
            && (patch.payee ?? transaction.payee) === transaction.payee && (patch.note ?? transaction.note) === transaction.note) {
            return toTransactionDto(transaction, repository.isTransactionExcludedFromStatistics(id))
          }
          const updated: ExpenseTransaction = {
            ...transaction,
            excludedFromBudget: patch.excludedFromBudget ?? transaction.excludedFromBudget,
            amountMinor: patch.amountMinor ?? transaction.amountMinor,
            accountId: account.id,
            categoryId: category.id,
            occurredAt,
            location: patch.location ?? transaction.location,
            payee: patch.payee ?? transaction.payee,
            note: patch.note ?? transaction.note,
            version: nextVersion(transaction.version),
            updatedAt: timestamp,
          }
          if (repository.updateTransaction({
            transaction: updated,
            expectedVersion: transaction.version,
          }) !== 1) versionConflict()
          if (updated.amountMinor !== transaction.amountMinor || updated.accountId !== transaction.accountId || occurredAt !== transaction.occurredAt) {
            assertAccountHistories([transaction.accountId, updated.accountId])
          }
          return toTransactionDto(updated, repository.isTransactionExcludedFromStatistics(updated.id))
        }

        case 'transfer': {
          const fromAccountId = patch.fromAccountId ?? transaction.fromAccountId
          const toAccountId = patch.toAccountId ?? transaction.toAccountId
          if (fromAccountId === toAccountId) invalidTransactionPair()
          const fromAccount = hasOwn(patch, 'fromAccountId')
            ? requireActiveAccount(fromAccountId)
            : requireAccount(fromAccountId)
          const toAccount = hasOwn(patch, 'toAccountId')
            ? requireActiveAccount(toAccountId)
            : requireAccount(toAccountId)
          const transferKind = patch.transferKind ?? transaction.transferKind
          assertTransferKindAccounts(transferKind, fromAccount, toAccount)
          assertTransactionCurrency(settings, fromAccount)
          assertTransactionCurrency(settings, toAccount)
          const occurredAt = patch.occurredAt ?? transaction.occurredAt
          assertTransactionTime(settings, [fromAccount, toAccount], occurredAt, timestamp)

          const groupTransactions = transaction.groupId
            ? repository.listTransactionsByGroupId(transaction.groupId, true)
            : []
          const existingCompanion = transferCompanion(transaction, groupTransactions, repository)
          if (transaction.groupId !== undefined && !existingCompanion) {
            throw ledgerValidationError('Inconsistent transfer group', { field: 'groupId' })
          }
          const existingFeeMinor = existingCompanion
            ? existingCompanion.type === 'income' ? -existingCompanion.amountMinor : existingCompanion.amountMinor
            : 0
          const hasFeePatch = hasOwn(patch, 'feeMinor')
            || hasOwn(patch, 'feeMode')
          if (hasOwn(patch, 'feeMinor')) {
            assertSafeMinor(patch.feeMinor, 'feeMinor')
          }
          if (
            hasFeePatch
            && !hasOwn(patch, 'feeMinor')
            && existingCompanion === undefined
          ) {
            throw ledgerValidationError(
              'feeMinor is required when adding a transfer companion adjustment',
              { field: 'feeMinor' },
            )
          }

          const feeMinor = hasOwn(patch, 'feeMinor')
            ? patch.feeMinor ?? 0
            : existingFeeMinor
          assertSafeMinor(feeMinor, 'feeMinor')
          if (feeMinor < 0 && transferKind !== 'repayment') {
            throw ledgerValidationError('Only repayment rebates may have a negative feeMinor', {
              field: 'feeMinor',
            })
          }
          if (
            feeMinor === 0
            && hasOwn(patch, 'feeMode')
          ) {
            throw ledgerValidationError('feeMode requires a positive feeMinor', {
              field: 'feeMinor',
            })
          }
          if (feeMinor !== 0 && transferKind === 'general') {
            throw ledgerValidationError('A fee can only be attached to a repayment or withdrawal', {
              field: 'transferKind',
            })
          }

          let feeCategory: LedgerCategory | null = null
          if (feeMinor !== 0) {
            feeCategory = requireSystemCategory(transferKind === 'repayment' ? 'interest' : 'fee')
          }

          let feeMode: LedgerTransferFeeMode | undefined
          if (feeMinor !== 0 && transferKind === 'repayment') {
            if (hasOwn(patch, 'feeMode')) {
              throw ledgerValidationError('Repayment fees do not support a feeMode', {
                field: 'feeMode',
              })
            }
          } else if (feeMinor > 0 && transferKind === 'withdrawal') {
            feeMode = patch.feeMode ?? transaction.feeMode ?? 'extra'
            if (feeMode !== 'extra' && feeMode !== 'deducted') {
              throw ledgerValidationError('feeMode must be extra or deducted', { field: 'feeMode' })
            }
          }

          if (patch.interestExcludedFromBudget !== undefined && (transferKind !== 'repayment' || feeMinor <= 0)) {
            throw ledgerValidationError('Interest budget exclusion requires positive repayment interest', { field: 'interestExcludedFromBudget' })
          }
          const interestExcludedFromBudget = transferKind === 'repayment' && feeMinor > 0
            && (patch.interestExcludedFromBudget ?? Boolean(transaction.interestExcludedFromBudget))

          // A budget-only edit changes the logical repayment's classification,
          // not the accounting companion or its version.
          if (patch.interestExcludedFromBudget !== undefined && rawRecord
            && Object.keys(rawRecord).every(key => key === 'expectedVersion' || key === 'interestExcludedFromBudget')) {
            if (interestExcludedFromBudget === Boolean(transaction.interestExcludedFromBudget)) {
              return toTransactionDto(transaction, repository.isTransactionExcludedFromStatistics(id))
            }
            const updated = { ...transaction, interestExcludedFromBudget,
              version: nextVersion(transaction.version), updatedAt: timestamp }
            if (repository.updateTransaction({ transaction: updated, expectedVersion: transaction.version }) !== 1) versionConflict()
            return toTransactionDto(updated, repository.isTransactionExcludedFromStatistics(id))
          }

          const requestedAmountMinor = hasOwn(patch, 'amountMinor')
            ? patch.amountMinor!
            : transaction.transferKind === 'withdrawal'
              && transaction.feeMode === 'deducted'
              && existingCompanion?.type === 'expense'
              ? checkedAddMinor(transaction.amountMinor, existingCompanion.amountMinor)
              : transaction.amountMinor
          const transferAmountMinor = transferPrincipalMinor(requestedAmountMinor, transferKind, feeMinor, feeMode)

          const nextGroupId = feeMinor !== 0
            ? transaction.groupId ?? generatedId(createId)
            : undefined
          const updated: TransferTransaction = {
            ...transaction,
            transferKind,
            interestExcludedFromBudget,
            groupId: nextGroupId,
            feeMode,
            amountMinor: transferAmountMinor,
            fromAccountId: fromAccount.id,
            toAccountId: toAccount.id,
            occurredAt,
            location: patch.location ?? transaction.location,
            payee: patch.payee ?? transaction.payee,
            note: patch.note ?? transaction.note,
            version: nextVersion(transaction.version),
            updatedAt: timestamp,
          }
          const companionIdentityChanged = transferKind !== transaction.transferKind
            || fromAccount.id !== transaction.fromAccountId
            || toAccount.id !== transaction.toAccountId
          if (repository.updateTransaction({
            transaction: updated,
            expectedVersion: transaction.version,
          }) !== 1) versionConflict()

          if (transaction.transferKind === 'repayment' && transferKind !== 'repayment') {
            repository.restoreTransactionToStatistics(transaction.id)
          }

          if (feeMinor !== 0 && feeCategory && nextGroupId) {
            const companionBase = {
              ...(existingCompanion ?? {
                id: generatedId(createId),
                deletedAt: null,
                version: 0,
                createdAt: timestamp,
              }),
              groupId: nextGroupId,
              amountMinor: Math.abs(feeMinor),
              accountId: fromAccount.id,
              categoryId: feeCategory.id,
              occurredAt,
              location: existingCompanion && patch.location === undefined ? existingCompanion.location : updated.location,
              payee: companionIdentityChanged || !existingCompanion
                ? companionPayee(transferKind, fromAccount.name, toAccount.name, updated.payee)
                : existingCompanion.payee,
              note: updated.note,
              deletedAt: null,
              version: existingCompanion ? nextVersion(existingCompanion.version) : 1,
              createdAt: existingCompanion?.createdAt ?? timestamp,
              updatedAt: timestamp,
            }
            const updatedFee: ExpenseTransaction | IncomeTransaction = feeMinor < 0
              ? { ...companionBase, type: 'income' }
              : { ...companionBase, type: 'expense' }
            if (existingCompanion) {
              if (repository.updateTransaction({
                transaction: updatedFee,
                expectedVersion: existingCompanion.version,
              }) !== 1) versionConflict()
            } else {
              repository.insertTransaction(updatedFee)
            }
          } else if (existingCompanion) {
            const deletedFee: ExpenseTransaction | IncomeTransaction = {
              ...existingCompanion,
              deletedAt: timestamp,
              version: nextVersion(existingCompanion.version),
              updatedAt: timestamp,
            }
            if (repository.softDeleteTransaction({
              id: existingCompanion.id,
              deletedAt: timestamp,
              version: deletedFee.version,
              updatedAt: timestamp,
              expectedVersion: existingCompanion.version,
            }) !== 1) versionConflict()
          }

          if (updated.amountMinor !== transaction.amountMinor || feeMinor !== existingFeeMinor
            || fromAccount.id !== transaction.fromAccountId || toAccount.id !== transaction.toAccountId
            || occurredAt !== transaction.occurredAt) {
            assertAccountHistories([
              ...transactionAccountIds(transaction),
              ...transactionAccountIds(updated),
              ...(existingCompanion ? [existingCompanion.accountId] : []),
            ])
          }
          return toTransactionDto(updated, repository.isTransactionExcludedFromStatistics(updated.id))
        }

        case 'adjustment': {
          const account = requireAccount(transaction.accountId)
          assertTransactionCurrency(settings, account)
          assertTransactionTime(settings, [account], transaction.occurredAt, timestamp)

          const updated: AdjustmentTransaction = {
            ...transaction,
            location: patch.location ?? transaction.location,
            note: patch.note ?? transaction.note,
            version: nextVersion(transaction.version),
            updatedAt: timestamp,
          }
          if (repository.updateTransaction({
            transaction: updated,
            expectedVersion: transaction.version,
          }) !== 1) versionConflict()
          return toTransactionDto(updated, repository.isTransactionExcludedFromStatistics(updated.id))
        }
      }
    })
  }

  function deleteTransaction(id: string, value: unknown): LedgerTransactionDto {
    return runLedgerWrite(db, () => {
      requireSettings()
      const transaction = requireUserTransaction(id)

      if (transaction.deletedAt !== null) {
        parseExpectedVersionCommand(value)
        return toTransactionDto(transaction, repository.isTransactionExcludedFromStatistics(transaction.id))
      }

      const members = transaction.groupId
        ? repository.listTransactionsByGroupId(transaction.groupId)
        : [transaction]
      for (const item of members) assertTransactionAccountsNotArchived(item)
      const expectedVersion = parseExpectedVersionCommand(value)
      assertExpectedVersion(transaction.version, expectedVersion)
      assertTransactionDeletionMembers(transaction, members, repository)
      const timestamp = generatedTimestamp(now)

      const deletedMembers = members.map((item) => {
        const deletedItem = {
          ...item,
          deletedAt: timestamp,
          version: nextVersion(item.version),
          updatedAt: timestamp,
        }
        if (repository.softDeleteTransaction({
          id: item.id,
          deletedAt: timestamp,
          version: deletedItem.version,
          updatedAt: timestamp,
          expectedVersion: item.version,
        }) !== 1) versionConflict()
        return deletedItem
      })
      const deleted = deletedMembers.find((member) => member.id === transaction.id)!
      transactionRecovery.recordDeletion(deleted, deletedMembers)
      assertAccountHistories(members.flatMap(transactionAccountIds))
      return toTransactionDto(deleted, repository.isTransactionExcludedFromStatistics(deleted.id))
    })
  }

  function listTransactionRecycleBin(query: LedgerTransactionRecycleBinQuery): LedgerTransactionRecycleBinPage {
    // Keep the page, count, and batch/member checks on the same read snapshot.
    return db.transaction(() => {
      const { baseCurrency: currency, timezone } = requireSettings()
      const timestamp = generatedTimestamp(now)
      const { targets, total, canClear } = transactionRecovery.list(query)
      const entries = targets.map((target) => {
        const { transaction, batchId, members } = target
        const dto = toTransactionDto(transaction, repository.isTransactionExcludedFromStatistics(transaction.id))
        const bundle = projectDeletedTransferBundle(target)
        return {
          transaction: {
            ...dto,
            ...(bundle !== undefined ? { bundle } : {}),
            deletedAt: transaction.deletedAt,
          },
          batchId,
          accountNames: transactionAccounts(transaction).map((account) => account.name),
          categoryName: transaction.type === 'income' || transaction.type === 'expense'
            ? requireCategory(transaction.categoryId).name : null,
          companionTombstone: transaction.groupId !== undefined
            && (transaction.type === 'income' || transaction.type === 'expense'),
          relatedCount: Math.max(members.length - 1, 0),
          remainingDays: remainingTransactionRetentionDays(target, timestamp),
          purgeBlockedReason: purgeBlockedReason(target),
        }
      })
      return { entries, total, canClear, currency, timezone }
    })()
  }

  function restoreDeletedTransaction(id: string, value: unknown): LedgerTransactionDto {
    return runLedgerWrite(db, () => {
      const settings = requireSettings()
      const command = parseTransactionRecoveryCommand(value)
      const target = transactionRecovery.requireTarget(id, command)
      if (target.batchId === null) {
        throw new LedgerError('ledger-transaction-recovery-blocked', 409, 'Historical deletions have no verifiable recovery batch', { reason: 'legacy-deletion' })
      }

      const timestamp = generatedTimestamp(now)
      if (remainingTransactionRetentionDays(target, timestamp) === 0) {
        throw new LedgerError('ledger-transaction-recovery-blocked', 409, 'The 30-day transaction recovery window has expired', { reason: 'recovery-window-expired' })
      }
      const affectedAccounts = new Map<string, LedgerAccount>()
      for (const member of target.members) {
        const accounts = transactionAccounts(member)
        for (const account of accounts) {
          if (account.archivedAt !== null) archivedAccount()
          assertTransactionCurrency(settings, account)
          affectedAccounts.set(account.id, account)
        }
        assertTransactionTime(settings, accounts, member.occurredAt, timestamp)
        if (member.type === 'transfer') {
          assertTransferKindAccounts(member.transferKind, requireAccount(member.fromAccountId), requireAccount(member.toAccountId))
        }
        if (member.type === 'income' || member.type === 'expense') {
          assertCandidateCategory(member.categoryId, member.type === 'income' && member.groupId ? 'expense' : member.type)
        }
        transactionRecovery.restoreMember(member, nextVersion(member.version), timestamp)
      }
      assertAccountHistories(affectedAccounts.keys())
      transactionRecovery.removeBatch(target.batchId)
      return getTransaction(id)
    })
  }

  function purgeDeletedTransaction(id: string, value: unknown): LedgerDeletedResponse {
    return runLedgerWrite(db, () => {
      requireSettings()
      const target = transactionRecovery.requireTarget(id, parseTransactionRecoveryCommand(value))
      transactionRecovery.purge(target)
      return { deleted: true, id }
    })
  }

  function clearTransactionRecycleBin(): LedgerTransactionCleanupResult {
    requireSettings()
    return transactionRecovery.cleanup(null)
  }

  function purgeExpiredTransactions(): LedgerTransactionCleanupResult {
    return transactionRecovery.cleanup(generatedTimestamp(now) - LEDGER_TRANSACTION_RETENTION_MS)
  }

  function adjustAccount(
    id: string,
    request: LedgerAdjustmentEndpointRequest,
    idempotencyKey: string,
  ): LedgerReplayResult {
    return executeIdempotentLedgerCreate(db, repository, {
      operationScope: ledgerAccountAdjustmentOperationScope(id),
      idempotencyKey,
      request,
      mutation: (): LedgerIdempotentResult => {
        const settings = requireSettings()
        const account = requireActiveAccount(id)
        assertTransactionCurrency(settings, account)
        const timestamp = generatedTimestamp(now)
        assertTransactionTime(settings, [account], request.occurredAt, timestamp)

        const actualCalculatedBalance = deriveCurrentBalance(
          account,
          repository.listActiveTransactionsForAccount(account.id),
        )
        if (actualCalculatedBalance !== request.expectedCalculatedBalanceMinor) {
          throw new LedgerError(
            'ledger-balance-conflict',
            409,
            'Adjustment expectedCalculatedBalanceMinor is stale',
            {
              expectedCalculatedBalanceMinor: request.expectedCalculatedBalanceMinor,
              actualCalculatedBalanceMinor: actualCalculatedBalance,
            },
          )
        }

        const delta = checkedSubMinor(request.targetBalanceMinor, actualCalculatedBalance)
        if (delta === 0) {
          return {
            resultStatus: 'no-op',
            responseStatus: 200,
            responseBody: {
              adjustment: null,
              account: toAccountDto(account),
              noOp: true,
            },
          }
        }

        const adjustment: AdjustmentTransaction = {
          id: generatedId(createId),
          type: 'adjustment',
          amountMinor: delta,
          accountId: account.id,
          adjustmentCalculatedBalanceMinor: actualCalculatedBalance,
          adjustmentTargetBalanceMinor: request.targetBalanceMinor,
          occurredAt: request.occurredAt,
          location: '',
          note: request.note,
          deletedAt: null,
          version: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        }
        repository.insertTransaction(adjustment)
        assertAccountHistories([account.id])

        const responseBody: LedgerAdjustmentAppliedDto = {
          adjustment: toAdjustmentDto(adjustment),
          account: toAccountDto(account),
          noOp: false,
        }
        return {
          resultStatus: 'committed',
          responseStatus: 201,
          responseBody,
          resultType: 'transaction',
          resultId: adjustment.id,
        }
      },
    })
  }

  function listCategories(
    kind: LedgerCategoryKind | undefined,
    includeArchived: boolean,
  ): LedgerCategoryDto[] {
    requireSettings()
    return repository
      .listCategories({ includeArchived })
      .filter((category) => kind === undefined || category.kind === kind)
      .map(toCategoryDto)
  }

  function createCategory(
    request: LedgerCategoryCreateRequest,
    idempotencyKey: string,
  ): LedgerReplayResult {
    return executeIdempotentLedgerCreate(db, repository, {
      operationScope: LEDGER_IDEMPOTENCY_OPERATION_SCOPES.categories,
      idempotencyKey,
      request,
      mutation: (): LedgerIdempotentResult => {
        assertAvailableRetiredIcon(requireSettings(), request.icon)
        const normalizedName = normalizeLedgerCategoryName(request.name)
        if (repository.findCategoryByIdentity(request.kind, normalizedName) !== null) {
          duplicateCategory()
        }
        const timestamp = generatedTimestamp(now)
        const category: LedgerCategory = {
          id: generatedId(createId),
          kind: request.kind,
          name: request.name,
          normalizedName,
          ...(request.icon && request.icon !== 'wallet' ? { icon: request.icon } : {}),
          isDefault: false,
          archivedAt: null,
          version: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        }
        repository.insertCategory(category)
        return {
          resultStatus: 'committed',
          responseStatus: 201,
          responseBody: toCategoryDto(category),
          resultType: 'category',
          resultId: category.id,
        }
      },
    })
  }

  function patchCategory(id: string, value: unknown): LedgerCategoryDto {
    return runLedgerWrite(db, () => {
      const settings = requireSettings()
      const category = repository.getCategory(id)
      if (category === null) notFound('Ledger Category')
      if (category.archivedAt !== null) archivedCategory()

      const rawRecord = asMutationRecord(value)
      if (rawRecord !== null) {
        const expectedVersion = parseExpectedVersion(rawRecord)
        assertExpectedVersion(category.version, expectedVersion)
      }
      const patch = parseCategoryPatchRequest(value)
      assertExpectedVersion(category.version, patch.expectedVersion)
      if (patch.icon !== category.icon) assertAvailableRetiredIcon(settings, patch.icon)

      if ((category.isDefault || category.systemKey) && (hasOwn(patch, 'name') || hasOwn(patch, 'kind'))) {
        throw ledgerValidationError('Default categories cannot be renamed or moved to another kind', {
          field: category.systemKey ? 'systemKey' : 'isDefault',
          ...(category.systemKey ? { systemKey: category.systemKey } : {}),
        })
      }

      const hasHistory = repository.hasCategoryHistory(id)
      if (hasHistory && hasOwn(patch, 'kind')) {
        throw ledgerValidationError('Category kind cannot be changed after transaction history exists', {
          field: 'kind',
        })
      }

      const kind = patch.kind ?? category.kind
      const name = patch.name ?? category.name
      const normalizedName = normalizeLedgerCategoryName(name)
      const existing = repository.findCategoryByIdentity(kind, normalizedName)
      if (existing !== null && existing.id !== category.id) duplicateCategory()

      const updated: LedgerCategory = {
        ...category,
        kind,
        name,
        normalizedName,
        ...(patch.icon === undefined ? {} : patch.icon === 'wallet' ? { icon: undefined } : { icon: patch.icon }),
        version: nextVersion(category.version),
        updatedAt: generatedTimestamp(now),
      }
      if (repository.updateCategory({ category: updated, expectedVersion: category.version }) !== 1) {
        versionConflict()
      }
      return toCategoryDto(updated)
    })
  }

  function deleteCategory(id: string, value: unknown): LedgerDeletedResponse {
    return runLedgerWrite(db, () => {
      requireSettings()
      const category = repository.getCategory(id)
      if (category === null) notFound('Ledger Category')
      if (category.isDefault || category.systemKey) {
        throw ledgerValidationError('Default categories cannot be deleted', {
          field: category.systemKey ? 'systemKey' : 'isDefault',
          ...(category.systemKey ? { systemKey: category.systemKey } : {}),
        })
      }
      const expectedVersion = parseExpectedVersionCommand(value)
      assertExpectedVersion(category.version, expectedVersion)
      if (repository.hasCategoryHistory(id)) {
        throw new LedgerError(
          'ledger-category-has-history',
          409,
          'Ledger Category cannot be physically deleted after transaction history exists',
        )
      }
      if (repository.deleteCategory(id) !== 1) versionConflict()
      return { deleted: true, id }
    })
  }

  function archiveCategory(id: string, value: unknown): LedgerCategoryDto {
    return runLedgerWrite(db, () => {
      requireSettings()
      const category = repository.getCategory(id)
      if (category === null) notFound('Ledger Category')
      if (category.isDefault || category.systemKey) {
        throw ledgerValidationError('Default categories cannot be moved to the recycle bin', {
          field: category.systemKey ? 'systemKey' : 'isDefault',
          ...(category.systemKey ? { systemKey: category.systemKey } : {}),
        })
      }
      if (category.archivedAt !== null) archivedCategory()
      const expectedVersion = parseExpectedVersionCommand(value)
      assertExpectedVersion(category.version, expectedVersion)
      if (repository.hasCategoryHistory(id)) {
        throw new LedgerError(
          'ledger-category-has-history',
          409,
          'Ledger Category cannot be moved to the recycle bin after transaction history exists',
        )
      }

      const timestamp = generatedTimestamp(now)
      const updated: LedgerCategory = {
        ...category,
        archivedAt: timestamp,
        version: nextVersion(category.version),
        updatedAt: timestamp,
      }
      if (repository.updateCategory({ category: updated, expectedVersion: category.version }) !== 1) {
        versionConflict()
      }
      return toCategoryDto(updated)
    })
  }

  function restoreCategory(id: string, value: unknown): LedgerCategoryDto {
    return runLedgerWrite(db, () => {
      requireSettings()
      const category = repository.getCategory(id)
      if (category === null) notFound('Ledger Category')
      const expectedVersion = parseExpectedVersionCommand(value)
      assertExpectedVersion(category.version, expectedVersion)
      if (category.archivedAt === null) return toCategoryDto(category)

      const updated: LedgerCategory = {
        ...category,
        archivedAt: null,
        version: nextVersion(category.version),
        updatedAt: generatedTimestamp(now),
      }
      if (repository.updateCategory({ category: updated, expectedVersion: category.version }) !== 1) {
        versionConflict()
      }
      return toCategoryDto(updated)
    })
  }

  return {
    getSettings(): LedgerSettingsDto {
      return toSettingsDto(requireSettings())
    },
    getSettingsOrNull,
    createSettings,
    patchSettings,
    listAccounts: includeArchived => repository.readSnapshot(() => listAccounts(includeArchived)),
    getAccount: id => repository.readSnapshot(() => getAccount(id)),
    createAccount,
    patchAccount,
    deleteAccount,
    archiveAccount,
    restoreAccount,
    listCategories,
    createCategory,
    patchCategory,
    deleteCategory,
    archiveCategory,
    restoreCategory,
    getTransaction: id => repository.readSnapshot(() => getTransaction(id)),
    excludeTransactionFromStatistics,
    restoreTransactionToStatistics,
    createTransaction,
    patchTransaction,
    deleteTransaction,
    listTransactionRecycleBin,
    restoreDeletedTransaction,
    purgeDeletedTransaction,
    clearTransactionRecycleBin,
    purgeExpiredTransactions,
    adjustAccount,
  }
}

export type {
  LedgerAccountPatchRequest,
  LedgerCategoryPatchRequest,
  LedgerSettingsPatchRequest,
}
