import {
  LEDGER_CHANGESET_FORMAT, LEDGER_EXCHANGE_FORMAT, LEDGER_EXCHANGE_VERSION,
  type LedgerExchangeChangeSet, type LedgerExchangeSnapshot,
} from '../../shared/ledgerExchange.js'
import { currencyExponentFor, isSupportedLedgerCurrency, normalizeLedgerCurrencyCode } from '../../shared/ledgerCurrency.js'
import { deductionNameLimit, isIncomeDeductions, validStoredIncome } from '../../shared/ledgerIncome.js'
import { normalizeLedgerCategoryName } from '../../shared/ledgerNormalization.js'
import { isLedgerAccountTypeNature } from './domain.js'
import { LedgerError, ledgerValidationError } from './errors.js'
import { checkedSubMinor } from './money.js'
import { assertIanaTimeZoneId, assertOpeningDate, assertUtcMilliseconds } from './time.js'
import {
  LEDGER_ACCOUNT_TYPES, LEDGER_ACCOUNT_NATURES, LEDGER_CATEGORY_KINDS, LEDGER_TRANSFER_KINDS,
  LEDGER_NAME_MAX_LENGTH, LEDGER_PAYEE_MAX_LENGTH, LEDGER_LOCATION_MAX_LENGTH,
} from './validation.js'
import { transferCompanion } from './transferGroup.js'
import { ledgerTransactionContributesToStatistics } from '../../shared/ledgerAnalytics.js'

type Fields = Record<string, unknown>
type Check = (value: unknown) => boolean
function invalid(field: string): never {
  throw ledgerValidationError('Invalid Ledger exchange document', { field })
}
function assert(ok: unknown, field: string): asserts ok {
  if (!ok) invalid(field)
}
function record(value: unknown, required: Record<string, Check>, optional: Record<string, Check> = {}, proposalFields = false): Fields {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), 'object')
  assert(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null, 'object prototype')
  const row = value as Fields
  for (const key of Object.keys(row)) {
    if (Object.hasOwn(required, key) || Object.hasOwn(optional, key)) continue
    if (proposalFields) throw new LedgerError('ledger-exchange-field-forbidden', 400, 'Unsupported or unauthorized Ledger change field')
    invalid('unexpected field')
  }
  for (const [key, check] of Object.entries(required)) assert(Object.hasOwn(row, key) && check(row[key]), key)
  for (const [key, check] of Object.entries(optional)) if (Object.hasOwn(row, key)) assert(check(row[key]), key)
  return row
}

const text: Check = value => typeof value === 'string'
const id: Check = value => typeof value === 'string' && value.trim().length > 0
const changeId: Check = value => id(value) && (value as string).length <= 128 && (value as string).trim() === value
const hash: Check = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const integer: Check = value => typeof value === 'number' && Number.isSafeInteger(value)
const positive: Check = value => integer(value) && (value as number) > 0
const nonnegative: Check = value => integer(value) && (value as number) >= 0
const bool: Check = value => typeof value === 'boolean'
const array: Check = Array.isArray
const object: Check = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const equal = (expected: unknown): Check => value => value === expected
const oneOf = (values: readonly unknown[]): Check => value => values.includes(value)
const nullable = (check: Check): Check => value => value === null || check(value)
const maxText = (limit: number): Check => value => typeof value === 'string' && value.length <= limit
const name = (limit: number): Check => value => typeof value === 'string' && value.length <= limit && value.length > 0 && value.trim() === value
const time: Check = value => { try { assertUtcMilliseconds(value); return true } catch { return false } }
const date: Check = value => { try { assertOpeningDate(value); return true } catch { return false } }
const currency: Check = value => isSupportedLedgerCurrency(value) && normalizeLedgerCurrencyCode(value) === value
const versioned = { id, version: positive, createdAt: time, updatedAt: time }
const baseline = { sourceLedgerId: hash, fingerprint: hash }

function unique(values: readonly unknown[], field: string): void {
  assert(new Set(values).size === values.length, field)
}

export const LEDGER_IMPORT_LIMITS = {
  bytes: 2 * 1024 * 1024, depth: 16, changes: 1000, mappings: 100,
  expandedChanges: 1000, transactions: 10000, databaseBytes: 128 * 1024 * 1024,
  previewBytes: 8 * 1024 * 1024,
} as const

export function exchangeLimit(field: string): never {
  throw new LedgerError('ledger-exchange-limit', 413, 'Ledger exchange resource limit exceeded', { field })
}

/** A bounded lexical pass before the single native decoder. Decode keys with
 * the native string grammar, so escaped equivalents are duplicates as well.
 * No object is constructed by the scanner; reject unsafe keys at every depth. */
export function parseExchangeJson(json: string, options?: { changeSetBytes: number }): unknown {
  let at = 0
  const white = () => { while (at < json.length && /[ \t\r\n]/.test(json[at]!)) at++ }
  const stringToken = () => {
    const start = at++
    while (at < json.length) {
      const char = json[at++]
      if (char === '"') {
        try { return JSON.parse(json.slice(start, at)) as string } catch { return invalid('JSON string') }
      }
      if (char === '\\') at++
    }
    return invalid('JSON string')
  }
  const value = (depth: number): void => {
    if (depth > LEDGER_IMPORT_LIMITS.depth) exchangeLimit('depth')
    white()
    const c = json[at]
    if (c === '{' || c === '[') {
      at++
      const close = c === '{' ? '}' : ']'
      const keys = new Set<string>()
      white()
      if (json[at] === close) { at++; return }
      while (true) {
        white()
        let limit: number | undefined
        if (c === '{') {
          assert(json[at] === '"', 'JSON key')
          const key = stringToken()
          if (depth === 0 && key === 'changeSet') limit = options?.changeSetBytes
          assert(!keys.has(key), 'duplicate JSON key')
          assert(!['__proto__', 'constructor', 'prototype'].includes(key), 'unsafe JSON key')
          keys.add(key)
          white()
          assert(json[at++] === ':', 'JSON colon')
        }
        if (limit !== undefined) white()
        const start = at
        value(depth + 1)
        // Count the actual nested JSON token, including its internal whitespace
        // and escapes. Envelope headroom cannot enlarge the proposal.
        if (limit !== undefined && Buffer.byteLength(json.slice(start, at)) > limit) exchangeLimit('bytes')
        white()
        if (json[at] === close) { at++; return }
        assert(json[at++] === ',', 'JSON separator')
      }
    }
    if (c === '"') { stringToken(); return }
    for (const literal of ['true', 'false', 'null']) {
      if (json.startsWith(literal, at)) { at += literal.length; return }
    }
    const start = at
    while (at < json.length && /[0-9eE+.-]/.test(json[at]!)) at++
    const token = json.slice(start, at)
    assert(/^(?:0|-?[1-9][0-9]*)$/.test(token) && Number.isSafeInteger(Number(token)), 'integer token')
  }
  value(0)
  white()
  assert(at === json.length, 'JSON trailing content')
  try { return JSON.parse(json) } catch { return invalid('JSON') }
}

export function parseExchangeSnapshot(value: unknown): LedgerExchangeSnapshot {
  const root = record(value, {
    format: equal(LEDGER_EXCHANGE_FORMAT), version: equal(LEDGER_EXCHANGE_VERSION),
    exportedAt: value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value,
    fingerprint: hash, state: object,
  })
  const s = record(root.state, {
    sourceLedgerId: hash, revision: nonnegative, settings: object,
    accounts: array, categories: array, transactions: array, budget: object,
    recovery: object, projectReferences: array, checks: object,
  })
  const settings = record(s.settings, {
    baseCurrency: currency, currencyExponent: nonnegative, timezone: text,
    hasCreatedAccount: bool, version: positive, createdAt: time, updatedAt: time,
  })
  assertIanaTimeZoneId(settings.timezone)
  assert(settings.currencyExponent === currencyExponentFor(settings.baseCurrency), 'currencyExponent')
  for (const item of s.accounts as unknown[]) {
    const row = record(item, {
      ...versioned, name: id, type: oneOf(LEDGER_ACCOUNT_TYPES), nature: oneOf(LEDGER_ACCOUNT_NATURES),
      openingBalanceMinor: integer, openingDate: date, currency, currencyExponent: nonnegative,
      note: text, archivedAt: nullable(time), currentBalanceMinor: integer,
    })
    assert(isLedgerAccountTypeNature(row.type, row.nature), 'account type and nature')
    assert(row.currency === settings.baseCurrency && row.currencyExponent === currencyExponentFor(row.currency), 'account currency')
  }
  for (const item of s.categories as unknown[]) {
    const row = record(item, {
      ...versioned, name: id, normalizedName: id, kind: oneOf(LEDGER_CATEGORY_KINDS),
      isDefault: bool, protected: bool, sortOrder: nonnegative, archivedAt: nullable(time),
    }, { systemKey: oneOf(['interest', 'fee']) })
    assert(row.normalizedName === normalizeLedgerCategoryName(row.name as string)
      && row.protected === Boolean(row.isDefault || row.systemKey)
      && (!row.systemKey || row.kind === 'expense'), 'category')
  }
  for (const item of s.transactions as unknown[]) {
    assert(object(item), 'transaction')
    const type = (item as Fields).type
    const common = { ...versioned, type: equal(type), amountMinor: positive, occurredAt: time,
      note: text, deletedAt: nullable(time), excludedFromStatistics: bool }
    const optional = { groupId: id, location: text }
    if (type === 'income' || type === 'expense') {
      const row = record(item, { ...common, accountId: id, categoryId: id, payee: text },
        type === 'income' ? { ...optional, deductions: array } : { ...optional, excludedFromBudget: bool })
      if (row.excludedFromBudget !== undefined) assert(!row.groupId, 'budget exclusion')
      if (row.deductions !== undefined) assert(!row.groupId && validStoredIncome(row.amountMinor, row.deductions), 'deductions')
    } else if (type === 'transfer') {
      const row = record(item, { ...common, fromAccountId: id, toAccountId: id, payee: text, transferKind: oneOf(LEDGER_TRANSFER_KINDS) },
        { ...optional, feeMode: oneOf(['extra', 'deducted']), interestExcludedFromBudget: bool })
      if (row.interestExcludedFromBudget !== undefined) assert(row.transferKind === 'repayment' && row.groupId, 'interest budget exclusion')
      assert(row.fromAccountId !== row.toAccountId && (!row.feeMode || row.transferKind === 'withdrawal' && row.groupId), 'transfer')
    } else if (type === 'adjustment') {
      const row = record(item, { ...common, amountMinor: integer, accountId: id,
        adjustmentCalculatedBalanceMinor: integer, adjustmentTargetBalanceMinor: integer }, { location: text })
      assert(row.amountMinor !== 0 && row.amountMinor === checkedSubMinor(row.adjustmentTargetBalanceMinor as number, row.adjustmentCalculatedBalanceMinor as number), 'adjustment')
    } else invalid('transaction type')
  }
  const budget = record(s.budget, { startDay: value => positive(value) && (value as number) <= 31, amounts: array })
  for (const item of budget.amounts as unknown[]) record(item, { cycleStart: date, kind: oneOf(['default', 'cycle']), amountMinor: nullable(nonnegative) })
  const recovery = record(s.recovery, { batches: array, members: array })
  for (const item of recovery.batches as unknown[]) record(item, { id, rootTransactionId: id, deletedAt: time, memberCount: oneOf([1, 2]) })
  for (const item of recovery.members as unknown[]) record(item, { transactionId: id, batchId: id, deletedVersion: positive })
  for (const item of s.projectReferences as unknown[]) record(item, { projectId: id, transactionId: id, createdAt: time })
  record(s.checks, { incomeMinor: nonnegative, expenseMinor: integer, repaymentMinor: nonnegative })

  const snapshot = value as LedgerExchangeSnapshot
  const state = snapshot.state
  const accounts = new Map(state.accounts.map(row => [row.id, row]))
  const categories = new Map(state.categories.map(row => [row.id, row]))
  const transactions = new Map(state.transactions.map(row => [row.id, row]))
  const batches = new Map(state.recovery.batches.map(row => [row.id, row]))
  assert(accounts.size === state.accounts.length && categories.size === state.categories.length
    && transactions.size === state.transactions.length && batches.size === state.recovery.batches.length, 'duplicate identity')
  unique(state.categories.map(row => JSON.stringify([row.kind, row.normalizedName])), 'category identity')
  unique(state.categories.filter(row => row.systemKey).map(row => row.systemKey), 'system category')
  unique(state.budget.amounts.map(row => JSON.stringify([row.kind, row.cycleStart])), 'budget identity')
  unique(state.recovery.members.map(row => row.transactionId), 'recovery member')
  unique(state.recovery.batches.map(row => row.rootTransactionId), 'recovery root')
  unique(state.projectReferences.map(row => JSON.stringify([row.projectId, row.transactionId])), 'project reference')
  const groups = new Map<string, typeof state.transactions[number][]>()
  for (const row of state.transactions) {
    if (row.type === 'transfer') assert(accounts.has(row.fromAccountId) && accounts.has(row.toAccountId), 'transfer accounts')
    else assert(accounts.has(row.accountId), 'transaction account')
    if (row.type === 'income' || row.type === 'expense') assert(categories.get(row.categoryId)?.kind === (row.type === 'income' && row.groupId ? 'expense' : row.type), 'transaction category')
    assert(!row.excludedFromStatistics || ledgerTransactionContributesToStatistics(row), 'statistics exclusion')
    if (row.groupId && row.deletedAt === null) {
      const members = groups.get(row.groupId) ?? []
      members.push(row)
      groups.set(row.groupId, members)
    }
  }
  const lookup = { findCategoryBySystemKey: (key: 'interest' | 'fee') => state.categories.find(row => row.systemKey === key) }
  for (const members of groups.values()) {
    const parent = members.find(row => row.type === 'transfer')
    assert(parent?.type === 'transfer' && transferCompanion(parent, members, lookup), 'active transfer group')
  }
  // Historical detached deleted companion rows may legally lack a parent.
  for (const batch of state.recovery.batches) assert(transactions.get(batch.rootTransactionId)?.deletedAt === batch.deletedAt, 'recovery batch root')
  for (const member of state.recovery.members) assert(batches.has(member.batchId) && transactions.has(member.transactionId), 'recovery member reference')
  for (const ref of state.projectReferences) assert(transactions.has(ref.transactionId), 'project transaction reference')
  return snapshot
}

export function parseExchangeChangeSet(value: unknown): LedgerExchangeChangeSet {
  if (object(value) && (value as Fields).format === LEDGER_CHANGESET_FORMAT
    && (value as Fields).version !== LEDGER_EXCHANGE_VERSION) {
    throw new LedgerError('ledger-exchange-unsupported-version', 400, 'Unsupported Ledger exchange protocol version')
  }
  const root = record(value, {
    format: equal(LEDGER_CHANGESET_FORMAT), version: equal(LEDGER_EXCHANGE_VERSION),
    baseline: object, changes: array, categoryMappings: array,
  })
  if ((root.changes as unknown[]).length > LEDGER_IMPORT_LIMITS.changes) exchangeLimit('changes')
  if ((root.categoryMappings as unknown[]).length > LEDGER_IMPORT_LIMITS.mappings) exchangeLimit('categoryMappings')
  record(root.baseline, baseline)
  for (const item of root.changes as unknown[]) {
    assert(object(item), 'change')
    const kind = (item as Fields).kind
    if (kind === 'account' || kind === 'category') {
      record(item, { kind: equal(kind), id: changeId, expectedVersion: positive, name: name(LEDGER_NAME_MAX_LENGTH) }, {}, true)
    } else if (kind === 'transaction') {
      const row = record(item, { kind: equal(kind), id: changeId, expectedVersion: positive, fields: object })
      const fields = record(row.fields, {}, {
        payee: maxText(LEDGER_PAYEE_MAX_LENGTH), location: maxText(LEDGER_LOCATION_MAX_LENGTH),
        note: text, categoryId: changeId, deductionNames: array,
      }, true)
      assert(Object.keys(fields).length > 0, 'empty transaction change')
      if (fields.deductionNames !== undefined) {
        const names = fields.deductionNames as unknown[]
        assert(names.length > 0, 'empty deduction names')
        const entries = names.map(item => record(item, { id, name: name(deductionNameLimit) }))
        assert(isIncomeDeductions(entries.map(item => ({ ...item, amountMinor: 1 }))), 'deduction name identity')
      }
    } else invalid('change kind')
  }
  for (const item of root.categoryMappings as unknown[]) {
    const row = record(item, { fromCategoryId: changeId, toCategoryId: changeId })
    if (row.fromCategoryId === row.toCategoryId) throw new LedgerError('ledger-exchange-mapping-conflict', 409, 'Category cannot map to itself')
  }
  const changeSet = value as LedgerExchangeChangeSet
  unique(changeSet.changes.map(row => JSON.stringify([row.kind, row.id])), 'duplicate change')
  const sources = new Set(changeSet.categoryMappings.map(row => row.fromCategoryId))
  if (sources.size !== changeSet.categoryMappings.length || changeSet.categoryMappings.some(row => sources.has(row.toCategoryId))) {
    throw new LedgerError('ledger-exchange-mapping-conflict', 409, 'Duplicate source or chained/cyclic category mapping')
  }
  return changeSet
}
