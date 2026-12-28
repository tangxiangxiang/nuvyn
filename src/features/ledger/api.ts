import { LEDGER_EXCHANGE_FORMAT, LEDGER_EXCHANGE_VERSION, type LedgerExchangeSnapshot } from '../../../shared/ledgerExchange'
import { LEDGER_IMPORT_BACKUP_PATH, type LedgerImportApplyRequest, type LedgerImportApplyResult, type LedgerImportBackupProof, type LedgerImportPlan } from '../../../shared/ledgerImport'
import { validStoredIncome } from '../../../shared/ledgerIncome'
import type { LedgerBudget, LedgerBudgetChange, LedgerBudgetCyclePreview, LedgerBudgetExpenseOverview, LedgerBudgetExpensesPage } from '../../../shared/ledgerBudget'
import { LEDGER_BOOKKEEPING_INPUT_LIMIT, type LedgerBookkeepingDraft } from '../../../shared/ledgerBookkeeping'
import { ledgerVoiceFormats, type LedgerVoiceMime } from '../../../shared/ledgerVoice'
import { SPEECH_ASR_PATH, type SpeechSelection } from '../../../shared/speechProtocol'
import { Temporal } from '@js-temporal/polyfill'
import { authFetch } from '../../lib/auth-session'
import type { LedgerAnalysisExportDto } from '../../../shared/ledgerAnalysis'
import type {
  LedgerAccountBalanceTrendDto,
  LedgerAdjustmentCreateRequest,
  LedgerAdjustmentMutationDto,
  LedgerAccountBalanceTrendRange,
  LedgerAccountCreateRequest,
  LedgerAccountIcon,
  LedgerAccountDto,
  LedgerAccountNature,
  LedgerAccountTransactionsDto,
  LedgerAccountType,
  LedgerCategoryCreateRequest,
  LedgerCategoryDto,
  LedgerCategoryKind,
  LedgerExpenseCreateRequest,
  LedgerIncomeCreateRequest,
  LedgerOverviewDto,
  LedgerOverviewScope,
  LedgerFinanceCalendarDto,
  LedgerTrendPoint,
  LedgerWealthTrendDto,
  LedgerSettingsCreateRequest,
  LedgerSettingsDto,
  LedgerAccountIconConfig,
  LedgerTransactionDto,
  LedgerTransactionCleanupResult,
  LedgerTransactionPageDto,
  LedgerTransactionQuery,
  LedgerTransactionRecycleBinPage,
  LedgerTransactionRecycleBinQuery,
  LedgerTransactionRecoveryCommand,
  LedgerTransactionStatisticsExclusionDto,
  LedgerTransferKind,
  LedgerTransferFeeMode,
  LedgerTransferCreateRequest,
} from '../../../shared/ledgerProtocol'
import { currencyExponentFor } from '../../../shared/ledgerCurrency'
import { LedgerApiError, type LedgerErrorDetails } from './ledgerErrors'
import { parseLedgerRouteDate } from './periodNavigation'

export interface LedgerDeletedResponse {
  readonly deleted: true
  readonly id: string
}

export type LedgerAccountPatchInput = {
  readonly expectedVersion: number
  readonly name?: string
  readonly note?: string
  readonly cardNumber?: string
  readonly type?: LedgerAccountType
  readonly nature?: LedgerAccountNature
  readonly icon?: LedgerAccountIcon
  readonly openingBalanceMinor?: number
  readonly openingDate?: string
}

export type LedgerCategoryPatchInput = {
  readonly expectedVersion: number
  readonly kind?: LedgerCategoryKind
  readonly name?: string
  readonly icon?: LedgerAccountIcon
}

export type LedgerTransactionPatchInput = {
  readonly deductions?: LedgerIncomeCreateRequest['deductions']
  readonly grossAmountMinor?: number
  readonly expectedVersion: number
  readonly type?: 'income' | 'expense' | 'transfer' | 'adjustment'
  readonly transferKind?: LedgerTransferKind
  readonly amountMinor?: number
  readonly feeMinor?: number
  readonly feeMode?: LedgerTransferFeeMode
  readonly accountId?: string
  readonly fromAccountId?: string
  readonly toAccountId?: string
  readonly categoryId?: string
  readonly occurredAt?: number
  readonly location?: string
  readonly payee?: string
  readonly note?: string
  readonly adjustmentCalculatedBalanceMinor?: number
  readonly adjustmentTargetBalanceMinor?: number
}

type ResponseValidator<T> = (value: unknown) => T

interface RequestOptions {
  readonly createMutation?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function malformed(label: string): LedgerApiError {
  return new LedgerApiError(`Ledger returned an invalid ${label}.`, 200, 'ledger-malformed-response')
}

function objectResponse<T>(label: string): ResponseValidator<T> {
  return (value: unknown) => {
    if (!isRecord(value)) throw malformed(label)
    return value as T
  }
}

function arrayResponse<T>(label: string): ResponseValidator<T[]> {
  return (value: unknown) => {
    if (!Array.isArray(value)) throw malformed(label)
    return value as T[]
  }
}

function settingsResponse(value: unknown): LedgerSettingsDto {
  if (!isRecord(value)
    || typeof value.baseCurrency !== 'string'
    || typeof value.currencyExponent !== 'number'
    || typeof value.timezone !== 'string'
    || typeof value.hasCreatedAccount !== 'boolean'
    || !Number.isSafeInteger(value.version)
    || !Number.isSafeInteger(value.createdAt)
    || !Number.isSafeInteger(value.updatedAt)) {
    throw malformed('Settings response')
  }
  return value as unknown as LedgerSettingsDto
}

function settingsOrNullResponse(value: unknown): LedgerSettingsDto | null {
  return value === null ? null : settingsResponse(value)
}

function accountResponse(value: unknown): LedgerAccountDto {
  if (!isRecord(value)
    || typeof value.id !== 'string'
    || typeof value.name !== 'string'
    || (value.archivedAt !== null && typeof value.archivedAt !== 'number')
    || typeof value.currentBalanceMinor !== 'number') {
    throw malformed('Account response')
  }
  return value as unknown as LedgerAccountDto
}

function categoryResponse(value: unknown): LedgerCategoryDto {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string'
    || (value.systemKey !== undefined && value.systemKey !== 'interest' && value.systemKey !== 'fee')
    || (value.protected !== undefined && typeof value.protected !== 'boolean')
    || (value.icon !== undefined
      && (typeof value.icon !== 'string'
        || (!['wallet', 'credit_card', 'cash', 'building_bank', 'briefcase'].includes(value.icon)
          && !/^custom_[a-z0-9_]+$/.test(value.icon))))) {
    throw malformed('Category response')
  }
  return value as unknown as LedgerCategoryDto
}

function transactionResponse(value: unknown): LedgerTransactionDto {
  if (!isRecord(value)
    || typeof value.id !== 'string'
    || typeof value.type !== 'string'
    || (value.deductions !== undefined && (value.type !== 'income' || value.groupId !== undefined
      || !validStoredIncome(value.amountMinor, value.deductions)))
    || typeof value.excludedFromStatistics !== 'boolean') {
    throw malformed('Transaction response')
  }
  return value as unknown as LedgerTransactionDto
}

function transactionPageResponse(value: unknown): LedgerTransactionPageDto {
  if (!isRecord(value) || !Array.isArray(value.transactions) || !isRecord(value.page)) {
    throw malformed('Transaction list response')
  }
  value.transactions.forEach(transactionResponse)
  return value as unknown as LedgerTransactionPageDto
}

function transactionRecycleBinResponse(value: unknown): LedgerTransactionRecycleBinPage {
  if (!isRecord(value) || !Array.isArray(value.entries)
    || !Number.isSafeInteger(value.total) || typeof value.canClear !== 'boolean'
    || typeof value.currency !== 'string' || typeof value.timezone !== 'string') {
    throw malformed('Transaction recycle bin response')
  }
  for (const entry of value.entries) {
    if (!isRecord(entry) || (entry.batchId !== null && typeof entry.batchId !== 'string')
      || !Array.isArray(entry.accountNames) || (entry.categoryName !== null && typeof entry.categoryName !== 'string')
      || !Number.isSafeInteger(entry.remainingDays)
      || !isRecord(entry.transaction) || !Number.isSafeInteger(entry.transaction.deletedAt)
      || !Number.isSafeInteger(entry.transaction.version) || !Number.isSafeInteger(entry.transaction.amountMinor)
      || !Number.isSafeInteger(entry.transaction.occurredAt)) {
      throw malformed('Transaction recycle bin entry')
    }
    const bundle = entry.transaction.bundle
    if (bundle !== undefined && (entry.transaction.type !== 'transfer' || !isRecord(bundle)
      || !Number.isSafeInteger(bundle.chargeMinor) || !Number.isSafeInteger(bundle.totalMinor))) {
      throw malformed('Transaction recycle bin entry')
    }
    transactionResponse(entry.transaction)
  }
  return value as unknown as LedgerTransactionRecycleBinPage
}

function transactionCleanupResponse(value: unknown): LedgerTransactionCleanupResult {
  if (!isRecord(value) || !Number.isSafeInteger(value.purgedCount) || !Array.isArray(value.failures)
    || value.failures.some((failure) => !isRecord(failure)
      || typeof failure.transactionId !== 'string' || typeof failure.reason !== 'string')) {
    throw malformed('Transaction cleanup response')
  }
  return value as unknown as LedgerTransactionCleanupResult
}

function accountTransactionsResponse(value: unknown): LedgerAccountTransactionsDto {
  if (!isRecord(value)
    || !Array.isArray(value.transactions)
    || !Array.isArray(value.transactionBalances)
    || typeof value.hasHistory !== 'boolean'
    || !isRecord(value.page)) {
    throw malformed('Account transaction response')
  }
  value.transactions.forEach(transactionResponse)
  for (const entry of value.transactionBalances) {
    if (!isRecord(entry)
      || typeof entry.transactionId !== 'string'
      || typeof entry.balanceMinor !== 'number'
      || !Number.isSafeInteger(entry.balanceMinor)) {
      throw malformed('Account transaction response')
    }
  }
  return value as unknown as LedgerAccountTransactionsDto
}

function transactionStatisticsExclusionResponse(value: unknown): LedgerTransactionStatisticsExclusionDto {
  if (!isRecord(value)
    || typeof value.transactionId !== 'string'
    || typeof value.excludedFromStatistics !== 'boolean') {
    throw malformed('Transaction statistics exclusion response')
  }
  return value as unknown as LedgerTransactionStatisticsExclusionDto
}

function accountBalanceTrendResponse(value: unknown): LedgerAccountBalanceTrendDto {
  if (!isRecord(value)
    || (value.range !== 7 && value.range !== 30 && value.range !== 90 && value.range !== 365)
    || !Array.isArray(value.points)) {
    throw malformed('Account balance trend response')
  }
  for (const point of value.points) {
    if (!isRecord(point)
      || typeof point.date !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(point.date)
      || typeof point.timestamp !== 'number'
      || !Number.isSafeInteger(point.timestamp)
      || (point.balanceMinor !== null && !Number.isSafeInteger(point.balanceMinor))) {
      throw malformed('Account balance trend response')
    }
  }
  return value as unknown as LedgerAccountBalanceTrendDto
}

function wealthTrendResponse(value: unknown): LedgerWealthTrendDto {
  const invalid = () => malformed('Wealth trend response')
  if (!isRecord(value)
    || typeof value.currency !== 'string'
    || typeof value.timezone !== 'string'
    || !parseLedgerRouteDate(value.anchorDate)
    || !Array.isArray(value.points)) throw invalid()
  try {
    if (value.currencyExponent !== currencyExponentFor(value.currency)) throw invalid()
    new Intl.DateTimeFormat('zh-CN', { timeZone: value.timezone })
  } catch {
    throw invalid()
  }
  for (const point of value.points) {
    if (!isRecord(point)
      || typeof point.month !== 'string'
      || !parseLedgerRouteDate(`${point.month}-01`)
      || !Number.isSafeInteger(point.asOf)
      || typeof point.isPartial !== 'boolean'
      || typeof point.hasData !== 'boolean') throw invalid()
    const amounts = [point.assetTotalMinor, point.liabilityTotalMinor, point.netWorthMinor]
    if (point.hasData ? !amounts.every(Number.isSafeInteger) : !amounts.every((amount) => amount === null)) {
      throw invalid()
    }
  }
  return value as unknown as LedgerWealthTrendDto
}

function financeCalendarResponse(
  value: unknown,
  expected: { month: string; visibleStartDate: string; visibleEndDate: string },
): LedgerFinanceCalendarDto {
  if (!isRecord(value) || typeof value.month !== 'string' || !/^\d{4}-\d{2}$/.test(value.month)
    || value.month !== expected.month
    || value.visibleStartDate !== expected.visibleStartDate
    || value.visibleEndDate !== expected.visibleEndDate
    || typeof value.currency !== 'string' || typeof value.currencyExponent !== 'number'
    || value.currencyExponent !== currencyExponentFor(value.currency)
    || typeof value.timezone !== 'string'
    || !Number.isSafeInteger(value.incomeMinor) || !Number.isSafeInteger(value.expenseMinor)
    || !Number.isSafeInteger(value.repaymentMinor) || !Array.isArray(value.days)
    || value.days.length !== 42) {
    throw malformed('Finance calendar response')
  }
  const rangeEnd = Temporal.PlainDate.from(expected.visibleStartDate).add({ days: 41 }).toString()
  if (rangeEnd !== expected.visibleEndDate) throw malformed('Finance calendar range')
  let expectedDay = Temporal.PlainDate.from(expected.visibleStartDate)
  for (const day of value.days) {
    if (!isRecord(day) || day.date !== expectedDay.toString()
      || !Number.isSafeInteger(day.incomeMinor)
      || !Number.isSafeInteger(day.expenseMinor)
      || !Number.isSafeInteger(day.repaymentMinor)) {
      throw malformed('Finance calendar day')
    }
    expectedDay = expectedDay.add({ days: 1 })
  }
  return value as unknown as LedgerFinanceCalendarDto
}

function isOverviewScope(value: unknown): value is LedgerOverviewScope {
  return value === 'today'
    || value === 'week'
    || value === 'month'
    || value === 'year'
    || value === 'all'
}

function overviewResponse(value: unknown): LedgerOverviewDto {
  if (!isRecord(value) || !isRecord(value.context)) throw malformed('Overview response')
  const context = value.context
  if (parseLedgerRouteDate(context.anchorDate) === null
    || parseLedgerRouteDate(context.todayDate) === null
    || typeof context.isToday !== 'boolean'
    || !isOverviewScope(context.scope)) {
    throw malformed('Overview response')
  }
  return value as unknown as LedgerOverviewDto
}

function ledgerAnalysisExportResponse(value: unknown): LedgerAnalysisExportDto {
  if (!isRecord(value)
    || value.version !== 1
    || typeof value.exportedAt !== 'string'
    || !Number.isFinite(Date.parse(value.exportedAt))
    || typeof value.currency !== 'string'
    || typeof value.timezone !== 'string'
    || !Array.isArray(value.accounts)
    || !Array.isArray(value.transactions)) {
    throw malformed('Ledger analysis export')
  }
  for (const account of value.accounts) {
    if (!isRecord(account)
      || typeof account.id !== 'string'
      || typeof account.name !== 'string'
      || typeof account.currentBalanceMinor !== 'number'
      || !Number.isSafeInteger(account.currentBalanceMinor)) {
      throw malformed('Ledger analysis export')
    }
  }
  value.transactions.forEach(transactionResponse)
  return value as unknown as LedgerAnalysisExportDto
}

function errorDetails(value: unknown): LedgerErrorDetails | null {
  if (!isRecord(value)) return null
  return value as LedgerErrorDetails
}

async function parseErrorBody(response: Response): Promise<{ message: string; code: string; details: LedgerErrorDetails | null }> {
  try {
    const body: unknown = await response.json()
    if (isRecord(body)) {
      return {
        message: typeof body.error === 'string' ? body.error : `Ledger request failed (${response.status}).`,
        code: typeof body.code === 'string' ? body.code : `ledger-http-${response.status}`,
        details: errorDetails(body.details),
      }
    }
  } catch {
    // Keep the status-specific opaque fallback below.
  }
  return {
    message: `Ledger request failed (${response.status}).`,
    code: `ledger-http-${response.status}`,
    details: null,
  }
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  validate: ResponseValidator<T> = objectResponse<T>('response'),
  options: RequestOptions = {},
): Promise<T> {
  let response: Response
  try {
    response = await authFetch(path, init)
  } catch (error) {
    throw new LedgerApiError(
      error instanceof Error ? error.message : 'Ledger network request failed.',
      0,
      'ledger-network-error',
      null,
      true,
      options.createMutation === true,
    )
  }

  if (!response.ok) {
    const body = await parseErrorBody(response)
    // A gateway can lose the response after the server has committed.
    const replay = options.createMutation === true && body.code !== 'ledger-write-busy'
      && (response.status === 408 || response.status >= 500)
    throw new LedgerApiError(body.message, response.status, body.code, body.details, false, replay)
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new LedgerApiError(
      'Ledger returned an unreadable JSON response.',
      response.status,
      'ledger-malformed-response',
      null,
      false,
      options.createMutation === true,
    )
  }
  try {
    return validate(body)
  } catch (error) {
    if (error instanceof LedgerApiError && error.code === 'ledger-malformed-response') {
      throw new LedgerApiError(
        error.message,
        response.status,
        error.code,
        error.details,
        false,
        options.createMutation === true,
      )
    }
    throw error
  }
}

function jsonInit(
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  body: unknown,
  idempotencyKey?: string,
): RequestInit {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey)
  return { method, headers, body: JSON.stringify(body) }
}

function queryString(query: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value))
  }
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

export function transcribeLedgerBookkeeping(audio: Blob, mime: LedgerVoiceMime, signal: AbortSignal, selection: SpeechSelection): Promise<string> {
  const body = new FormData()
  body.append('file', audio, `recording.${ledgerVoiceFormats[mime]}`)
  return request(SPEECH_ASR_PATH, { method: 'POST', body, signal,
    headers: { 'X-Nuvyn-Speech-Profile': selection.id, 'X-Nuvyn-Speech-Version': String(selection.version) },
  }, value => {
    const text = isRecord(value) && typeof value.text === 'string' ? value.text.trim() : ''
    if (!text || text.length > LEDGER_BOOKKEEPING_INPUT_LIMIT) throw malformed('voice transcript')
    return text
  })
}

export function recognizeLedgerBookkeeping(text: string, signal: AbortSignal): Promise<LedgerBookkeepingDraft> {
  return request('/api/ledger/bookkeeping', { ...jsonInit('POST', { text }), signal })
}

export function createLedgerAdjustment(body: LedgerAdjustmentCreateRequest, key: string): Promise<LedgerAdjustmentMutationDto> {
  const { type: _type, accountId, ...payload } = body
  return request(`/api/ledger/accounts/${encodeURIComponent(accountId)}/adjust`, jsonInit('POST', payload, key), value => {
    const result = objectResponse<LedgerAdjustmentMutationDto>('adjustment')(value)
    accountResponse(result.account)
    if (result.noOp === true && result.adjustment === null) return result
    if (result.noOp === false && transactionResponse(result.adjustment).type === 'adjustment') return result
    throw new LedgerApiError('Malformed adjustment response', 0, 'ledger-malformed-response')
  }, { createMutation: true })
}

export function getLedgerSettings(signal?: AbortSignal): Promise<LedgerSettingsDto | null> {
  return request('/api/ledger/settings', { signal }, settingsOrNullResponse)
}

export function getLedgerAnalysisExport(): Promise<LedgerAnalysisExportDto> {
  return request('/api/ledger/analysis-export', {}, ledgerAnalysisExportResponse)
}

export function createLedgerSettings(
  body: LedgerSettingsCreateRequest,
  idempotencyKey: string,
): Promise<LedgerSettingsDto> {
  return request('/api/ledger/settings', jsonInit('POST', body, idempotencyKey), settingsResponse, { createMutation: true })
}

export function patchLedgerSettings(body: {
  readonly expectedVersion: number
  readonly baseCurrency?: string
  readonly timezone?: string
  readonly accountIcons?: LedgerAccountIconConfig
}): Promise<LedgerSettingsDto> {
  return request('/api/ledger/settings', jsonInit('PATCH', body), settingsResponse)
}

export function listLedgerAccounts(includeArchived = true): Promise<LedgerAccountDto[]> {
  return request(
    `/api/ledger/accounts${queryString({ includeArchived })}`,
    {},
    arrayResponse<LedgerAccountDto>('Account list response'),
  ).then((accounts) => accounts.map(accountResponse))
}

export function getLedgerAccount(id: string): Promise<LedgerAccountDto> {
  return request(`/api/ledger/accounts/${encodeURIComponent(id)}`, {}, accountResponse)
}

export function createLedgerAccount(
  body: LedgerAccountCreateRequest,
  idempotencyKey: string,
): Promise<LedgerAccountDto> {
  return request(`/api/ledger/accounts`, jsonInit('POST', body, idempotencyKey), accountResponse, { createMutation: true })
}

export function patchLedgerAccount(id: string, body: LedgerAccountPatchInput): Promise<LedgerAccountDto> {
  return request(`/api/ledger/accounts/${encodeURIComponent(id)}`, jsonInit('PATCH', body), accountResponse)
}

export function archiveLedgerAccount(id: string, expectedVersion: number): Promise<LedgerAccountDto> {
  return request(`/api/ledger/accounts/${encodeURIComponent(id)}/archive`, jsonInit('POST', { expectedVersion }), accountResponse)
}

export function restoreLedgerAccount(id: string, expectedVersion: number): Promise<LedgerAccountDto> {
  return request(`/api/ledger/accounts/${encodeURIComponent(id)}/restore`, jsonInit('POST', { expectedVersion }), accountResponse)
}

export function deleteLedgerAccount(id: string, expectedVersion: number): Promise<LedgerDeletedResponse> {
  return request(
    `/api/ledger/accounts/${encodeURIComponent(id)}`,
    jsonInit('DELETE', { expectedVersion }),
    objectResponse<LedgerDeletedResponse>('Account delete response'),
  )
}

export function listLedgerCategories(
  kind?: LedgerCategoryKind,
  includeArchived = true,
): Promise<LedgerCategoryDto[]> {
  return request(
    `/api/ledger/categories${queryString({ kind, includeArchived })}`,
    {},
    arrayResponse<LedgerCategoryDto>('Category list response'),
  ).then((categories) => categories.map(categoryResponse))
}

export function createLedgerCategory(body: LedgerCategoryCreateRequest, idempotencyKey: string): Promise<LedgerCategoryDto> {
  return request('/api/ledger/categories', jsonInit('POST', body, idempotencyKey), categoryResponse, { createMutation: true })
}

export function patchLedgerCategory(id: string, body: LedgerCategoryPatchInput): Promise<LedgerCategoryDto> {
  return request(`/api/ledger/categories/${encodeURIComponent(id)}`, jsonInit('PATCH', body), categoryResponse)
}

export function archiveLedgerCategory(id: string, expectedVersion: number): Promise<LedgerCategoryDto> {
  return request(`/api/ledger/categories/${encodeURIComponent(id)}/archive`, jsonInit('POST', { expectedVersion }), categoryResponse)
}

export function restoreLedgerCategory(id: string, expectedVersion: number): Promise<LedgerCategoryDto> {
  return request(`/api/ledger/categories/${encodeURIComponent(id)}/restore`, jsonInit('POST', { expectedVersion }), categoryResponse)
}

export function deleteLedgerCategory(id: string, expectedVersion: number): Promise<LedgerDeletedResponse> {
  return request(
    `/api/ledger/categories/${encodeURIComponent(id)}`,
    jsonInit('DELETE', { expectedVersion }),
    objectResponse<LedgerDeletedResponse>('Category delete response'),
  )
}

export function createLedgerTransaction(
  body: LedgerIncomeCreateRequest | LedgerExpenseCreateRequest | LedgerTransferCreateRequest,
  idempotencyKey: string,
): Promise<LedgerTransactionDto> {
  return request('/api/ledger/transactions', jsonInit('POST', body, idempotencyKey), transactionResponse, { createMutation: true })
}

export function getLedgerTransaction(id: string, signal?: AbortSignal): Promise<LedgerTransactionDto> {
  return request(`/api/ledger/transactions/${encodeURIComponent(id)}`, { signal }, transactionResponse)
}

export function setLedgerTransactionStatisticsExcluded(
  id: string,
  excluded: boolean,
): Promise<LedgerTransactionStatisticsExclusionDto> {
  return request(
    `/api/ledger/transactions/${encodeURIComponent(id)}/statistics-exclusion`,
    jsonInit(excluded ? 'PUT' : 'DELETE', {}),
    transactionStatisticsExclusionResponse,
  )
}

export function patchLedgerTransaction(id: string, body: LedgerTransactionPatchInput): Promise<LedgerTransactionDto> {
  return request(`/api/ledger/transactions/${encodeURIComponent(id)}`, jsonInit('PATCH', body), transactionResponse)
}

export function deleteLedgerTransaction(id: string, expectedVersion: number): Promise<LedgerTransactionDto> {
  return request(`/api/ledger/transactions/${encodeURIComponent(id)}`, jsonInit('DELETE', { expectedVersion }), transactionResponse)
}

export function listLedgerTransactionRecycleBin(
  query: LedgerTransactionRecycleBinQuery,
  signal?: AbortSignal,
): Promise<LedgerTransactionRecycleBinPage> {
  return request(`/api/ledger/transactions/recycle-bin${queryString({ ...query })}`, { signal }, transactionRecycleBinResponse)
}

export function restoreLedgerDeletedTransaction(id: string, body: LedgerTransactionRecoveryCommand): Promise<LedgerTransactionDto> {
  return request(`/api/ledger/transactions/${encodeURIComponent(id)}/restore`, jsonInit('POST', body), transactionResponse)
}

export function purgeLedgerDeletedTransaction(id: string, body: LedgerTransactionRecoveryCommand): Promise<LedgerDeletedResponse> {
  return request(
    `/api/ledger/transactions/${encodeURIComponent(id)}/permanent`,
    jsonInit('DELETE', body),
    objectResponse<LedgerDeletedResponse>('Permanent transaction delete response'),
  )
}

export function clearLedgerTransactionRecycleBin(): Promise<LedgerTransactionCleanupResult> {
  return request('/api/ledger/transactions/recycle-bin', { method: 'DELETE' }, transactionCleanupResponse)
}

export function listLedgerTransactions(query: LedgerTransactionQuery = {}, signal?: AbortSignal): Promise<LedgerTransactionPageDto> {
  return request(
    `/api/ledger/transactions${queryString({
      type: query.type,
      accountId: query.accountId,
      categoryId: query.categoryId,
      groupId: query.groupId,
      from: query.from,
      to: query.to,
      search: query.search,
      includeDeleted: query.includeDeleted,
      limit: query.limit,
      cursor: query.cursor,
      offset: query.offset,
      sortBy: query.sortBy,
      sortDirection: query.sortDirection,
    })}`,
    { signal },
    transactionPageResponse,
  )
}

export function getLedgerAccountTransactions(
  id: string,
  query: LedgerTransactionQuery = {},
): Promise<LedgerAccountTransactionsDto> {
  return request(
    `/api/ledger/accounts/${encodeURIComponent(id)}/transactions${queryString({
      type: query.type,
      accountId: undefined,
      categoryId: query.categoryId,
      groupId: query.groupId,
      from: query.from,
      to: query.to,
      search: query.search,
      includeDeleted: query.includeDeleted,
      limit: query.limit,
      cursor: query.cursor,
      sortBy: query.sortBy,
      sortDirection: query.sortDirection,
    })}`,
    {},
    accountTransactionsResponse,
  )
}

export function getLedgerAccountBalanceTrend(
  id: string,
  range: LedgerAccountBalanceTrendRange = 30,
): Promise<LedgerAccountBalanceTrendDto> {
  return request(
    `/api/ledger/accounts/${encodeURIComponent(id)}/balance-trend${queryString({ range })}`,
    {},
    accountBalanceTrendResponse,
  )
}

export function getLedgerOverview(input: {
  readonly scope: LedgerOverviewScope
  readonly anchorDate: string | undefined
}): Promise<LedgerOverviewDto> {
  return request(
    `/api/ledger/overview${queryString({ scope: input.scope, anchorDate: input.anchorDate })}`,
    {},
    overviewResponse,
  )
}

export function getLedgerWealthTrend(months = 12, anchorDate?: string): Promise<LedgerWealthTrendDto> {
  return request(`/api/ledger/wealth-trend${queryString({ months, anchorDate })}`, {}, wealthTrendResponse)
}

export function getLedgerFinanceCalendar(
  month: string,
  visibleStartDate: string,
  visibleEndDate: string,
  signal?: AbortSignal,
): Promise<LedgerFinanceCalendarDto> {
  const expected = { month, visibleStartDate, visibleEndDate }
  return request(
    `/api/ledger/finance-calendar${queryString({ month, from: visibleStartDate, to: visibleEndDate })}`,
    { signal },
    value => financeCalendarResponse(value, expected),
  )
}

export function getLedgerTrend(months = 12, anchorDate?: string): Promise<readonly LedgerTrendPoint[]> {
  return request(`/api/ledger/trend${queryString({ months, anchorDate })}`, {}, arrayResponse<LedgerTrendPoint>('Trend response'))
}


export function getLedgerBudget(cycleStart?: string, signal?: AbortSignal): Promise<LedgerBudget | null> {
  return request(`/api/ledger/budgets${queryString({ cycleStart })}`, { signal }, value =>
    value === null ? null : objectResponse<LedgerBudget>('budget')(value))
}

export function previewLedgerBudgetStartDay(startDay: number, signal?: AbortSignal): Promise<LedgerBudgetCyclePreview> {
  return request(`/api/ledger/budgets/cycle-preview${queryString({ startDay })}`, { signal }, objectResponse<LedgerBudgetCyclePreview>('budget cycle preview'))
}

export function getCurrentLedgerBudgetExpenseOverview(signal?: AbortSignal): Promise<LedgerBudgetExpenseOverview | null> {
  return request('/api/ledger/budgets/current/overview', { signal }, value =>
    value === null ? null : objectResponse<LedgerBudgetExpenseOverview>('budget expense overview')(value))
}

export function getCurrentLedgerBudgetExpenses(params: { cursor?: string; categoryId?: string; snapshot: string }, signal?: AbortSignal): Promise<LedgerBudgetExpensesPage | null> {
  return request(`/api/ledger/budgets/current/expenses${queryString(params)}`, { signal }, value =>
    value === null ? null : objectResponse<LedgerBudgetExpensesPage>('budget expenses')(value))
}

export function saveLedgerBudget(change: LedgerBudgetChange, signal?: AbortSignal): Promise<LedgerBudget> {
  return request('/api/ledger/budgets', { ...jsonInit('PUT', change), signal }, objectResponse<LedgerBudget>('budget'))
}


const exchangeHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const exchangeUuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)

export function getLedgerExchange(signal: AbortSignal): Promise<LedgerExchangeSnapshot> {
  return request('/api/ledger/exchange-export', { signal, cache: 'no-store' }, value => {
    if (!isRecord(value) || value.format !== LEDGER_EXCHANGE_FORMAT || value.version !== LEDGER_EXCHANGE_VERSION
      || !exchangeHash(value.fingerprint) || typeof value.exportedAt !== 'string' || !isRecord(value.state)
      || !exchangeHash(value.state.sourceLedgerId) || !isRecord(value.state.settings)
      || !Array.isArray(value.state.accounts) || !Array.isArray(value.state.categories) || !Array.isArray(value.state.transactions))
      throw malformed('exchange snapshot')
    return value as unknown as LedgerExchangeSnapshot
  })
}

export function previewLedgerChangeSet(file: File, signal: AbortSignal): Promise<LedgerImportPlan> {
  // Send original bytes. JSON.parse + stringify here would mask duplicate keys
  // or other lexical violations before the authoritative server parser.
  return request('/api/ledger/exchange-preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: file, signal, cache: 'no-store',
  }, value => {
    if (!isRecord(value) || value.format !== 'nuvyn-ledger-import-preview' || value.version !== 1
      || !isRecord(value.baseline) || !exchangeHash(value.baseline.fingerprint) || !exchangeHash(value.baseline.sourceLedgerId)
      || !exchangeHash(value.planFingerprint) || !exchangeHash(value.changeSetFingerprint)
      || typeof value.asOf !== 'string' || !Number.isFinite(Date.parse(value.asOf))
      || !isRecord(value.overview) || typeof value.overview.canContinue !== 'boolean'
      || !isRecord(value.reconciliation) || value.reconciliation.equal !== true || !isRecord(value.reconciliation.before)
      || !isRecord(value.reconciliation.after)
      || !['differences', 'mappings', 'noOps', 'warnings', 'categoryDifferences', 'affectedMonths', 'affectedBudgetCycles', 'executionOrder'].every(key => Array.isArray(value[key])))
      throw malformed('import preview')
    return value as unknown as LedgerImportPlan
  })
}

export function verifyLedgerImportBackup(file: File, ownerPassword: string, packagePassword: string, signal: AbortSignal): Promise<LedgerImportBackupProof> {
  return request(LEDGER_IMPORT_BACKUP_PATH, {
    method: 'POST', signal, body: file, cache: 'no-store',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Nuvyn-Backup-Saved': 'true',
      'X-Nuvyn-Package-Size': String(file.size), 'X-Nuvyn-Owner-Password': encodeURIComponent(ownerPassword),
      'X-Nuvyn-Package-Password': encodeURIComponent(packagePassword) },
  }, value => {
    if (!isRecord(value) || !exchangeUuid(value.backupId) || !exchangeHash(value.proof)
      || !Number.isSafeInteger(value.expiresAt) || Number(value.expiresAt) <= 0) throw malformed('backup proof')
    return value as unknown as LedgerImportBackupProof
  })
}

export function applyLedgerChangeSet(input: LedgerImportApplyRequest, key: string, signal: AbortSignal): Promise<LedgerImportApplyResult> {
  return request('/api/ledger/exchange-apply', { ...jsonInit('POST', input, key), signal, cache: 'no-store' }, value => {
    if (!isRecord(value) || value.status !== 'applied' || value.idempotencyKey !== key
      || value.originalFingerprint !== input.changeSet.baseline.fingerprint
      || value.planFingerprint !== input.confirmedPlanFingerprint || value.backupId !== input.backup.backupId
      || !exchangeHash(value.resultFingerprint) || value.reconciliationPassed !== true
      || typeof value.committedAt !== 'string' || !Number.isFinite(Date.parse(value.committedAt))
      || !isRecord(value.changed) || !['accounts', 'categories', 'logicalTransactions', 'atomicTransactions', 'mappings', 'noOps']
        .every(field => Number.isSafeInteger((value.changed as Record<string, unknown>)[field]) && Number((value.changed as Record<string, unknown>)[field]) >= 0))
      throw malformed('import receipt')
    return value as unknown as LedgerImportApplyResult
  }, { createMutation: true })
}
