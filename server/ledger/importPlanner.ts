import Database, { type Database as DatabaseT } from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { setImmediate as yieldEventLoop } from 'node:timers/promises'
import { ApiRequestError } from '../apiErrors.js'
import { readBoundedBody } from '../apiBody.js'
import { deductionTotal } from '../../shared/ledgerIncome.js'
import { normalizeLedgerCategoryName } from '../../shared/ledgerNormalization.js'
import type { LedgerExchangeChange, LedgerExchangeChangeSet, LedgerExchangeSnapshot, LedgerExchangeTransaction } from '../../shared/ledgerExchange.js'
import type { LedgerImportDifference, LedgerImportFieldValue, LedgerImportMapping, LedgerImportNoOp, LedgerImportPlan, LedgerImportRecordKind } from '../../shared/ledgerImport.js'
import { LedgerError, isLedgerError } from './errors.js'
import { assertLedgerExchangeFinancialFactsUnchanged, canonicalExchangeJson, createLedgerExchangeSnapshot, parseLedgerExchangeChangeSetJson } from './exchange.js'
import { exchangeLimit, LEDGER_IMPORT_LIMITS, parseExchangeChangeSet } from './exchangeValidation.js'
import { importPeriods, reconcileImport } from './importReconciliation.js'
import { checkedAddMinor } from './money.js'
import { createLedgerRepository } from './repository.js'
import { createLedgerService } from './service.js'
import { parseAccountPatchRequest, parseCategoryPatchRequest, parseTransactionPatchRequest } from './validation.js'

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const equal = (a: unknown, b: unknown) => a === b || canonicalExchangeJson(a) === canonicalExchangeJson(b)
const fingerprint = (format: string, value: unknown) => createHash('sha256').update(format + ':1\n').update(canonicalExchangeJson(value)).digest('hex')
type Row = Record<string, unknown>
function fail(code: ConstructorParameters<typeof LedgerError>[0], message: string, details?: ConstructorParameters<typeof LedgerError>[3]): never {
  throw new LedgerError(code, 409, message, details)
}
function invariant(condition: unknown): asserts condition {
  if (!condition) fail('ledger-exchange-invariant', 'Ledger exchange simulation changed unauthorized facts')
}
function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) fail('ledger-exchange-cancelled', 'Ledger exchange preview cancelled')
}

/** Bound raw bytes before decoding; fatal decoding rejects malformed UTF-8.
 * No Hono/body-parser buffering before this route's reader. */
export async function readLedgerImportChanges(request: Request): Promise<LedgerExchangeChangeSet> {
  let bytes: Uint8Array
  try {
    bytes = await readBoundedBody(request, LEDGER_IMPORT_LIMITS.bytes, 'ledger-exchange-limit', 'Ledger change set exceeds byte limit')
  } catch (error) {
    checkCancelled(request.signal)
    if (error instanceof ApiRequestError && error.status === 413) exchangeLimit('bytes')
    if (error instanceof ApiRequestError && error.status === 400) throw new LedgerError('ledger-validation-failed', 400, 'Invalid Ledger change set body')
    throw error
  }
  checkCancelled(request.signal)
  let json: string
  try { json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw new LedgerError('ledger-validation-failed', 400, 'Invalid UTF-8 Ledger change set') }
  return parseLedgerExchangeChangeSetJson(json)
}

type Target = LedgerExchangeSnapshot['state']['accounts'][number] | LedgerExchangeSnapshot['state']['categories'][number] | LedgerExchangeTransaction
type Operation = { kind: LedgerImportRecordKind; id: string; expectedVersion: number; patch: Row; expected: Row; source: 'direct' | 'mapping'; mappingField: boolean; target: Target }

function normalizeChanges(input: LedgerExchangeChangeSet) {
  return {
    ...input,
    changes: [...input.changes].map(row => row.kind === 'transaction' && row.fields.deductionNames
      ? { ...row, fields: { ...row.fields, deductionNames: [...row.fields.deductionNames].sort((a, b) => compare(a.id, b.id)) } } : row)
      .sort((a, b) => compare(a.kind, b.kind) || compare(a.id, b.id)),
    categoryMappings: [...input.categoryMappings].sort((a, b) => compare(a.fromCategoryId, b.fromCategoryId)),
  }
}
function prepareOperations(snapshot: LedgerExchangeSnapshot, input: LedgerExchangeChangeSet) {
  const { accounts, categories, transactions } = snapshot.state
  const accountById = new Map(accounts.map(row => [row.id, row]))
  const categoryById = new Map(categories.map(row => [row.id, row]))
  const transactionById = new Map(transactions.map(row => [row.id, row]))
  const additions = new Map<string, LedgerExchangeChange>(input.changes.filter(row => row.kind === 'transaction').map(row => [row.id, row]))
  const mapped = new Set<string>()
  const mappings: LedgerImportMapping[] = []
  for (const mapping of input.categoryMappings) {
    const from = categoryById.get(mapping.fromCategoryId)
    const to = categoryById.get(mapping.toCategoryId)
    // Protection belongs to category metadata and internal group rows, not
    // ordinary assignments. Even archived sources can be reorganized into an
    // active same-kind destination using the normal transaction PATCH rules.
    if (!from || !to || from.kind !== to.kind || to.archivedAt !== null) fail('ledger-exchange-mapping-conflict', 'Invalid category mapping', mapping)
    const ids: string[] = []
    let excludedDeleted = 0, excludedCompanions = 0
    for (const row of transactions) {
      if (!('categoryId' in row) || row.categoryId !== from.id) continue
      if (row.deletedAt !== null) { excludedDeleted++; continue }
      if (row.groupId) { excludedCompanions++; continue }
      const direct = additions.get(row.id)
      if (direct?.kind === 'transaction' && direct.fields.categoryId !== undefined) fail('ledger-exchange-mapping-conflict', 'Direct classification conflicts with category mapping', { id: row.id })
      additions.set(row.id, { kind: 'transaction', id: row.id, expectedVersion: direct?.expectedVersion ?? row.version,
        fields: { ...(direct?.kind === 'transaction' ? direct.fields : {}), categoryId: to.id } })
      mapped.add(row.id)
      ids.push(row.id)
      if (additions.size > LEDGER_IMPORT_LIMITS.expandedChanges) exchangeLimit('expandedChanges')
    }
    mappings.push({ ...mapping, transactionIds: ids.sort(compare), excludedDeleted, excludedCompanions })
  }
  const changes = [...input.changes.filter(row => row.kind !== 'transaction'), ...additions.values()]
  if (changes.length > LEDGER_IMPORT_LIMITS.expandedChanges) exchangeLimit('expandedChanges')
  changes.sort((a, b) => compare(a.kind, b.kind) || compare(a.id, b.id))
  const operations: Operation[] = changes.map(change => {
    const target = change.kind === 'account' ? accountById.get(change.id) : change.kind === 'category' ? categoryById.get(change.id) : transactionById.get(change.id)
    if (!target) throw new LedgerError('ledger-not-found', 404, 'Ledger change target not found', { kind: change.kind, id: change.id })
    if (target.version !== change.expectedVersion) fail('ledger-version-conflict', 'Ledger change target version differs', { id: change.id })
    const { expectedVersion } = change
    let patch: Row, expected: Row
    if (change.kind === 'account') {
      patch = parseAccountPatchRequest({ expectedVersion, name: change.name }) as unknown as Row
      expected = { name: patch.name }
    } else if (change.kind === 'category') {
      patch = parseCategoryPatchRequest({ expectedVersion, name: change.name }) as unknown as Row
      expected = { name: patch.name, normalizedName: normalizeLedgerCategoryName(patch.name as string) }
    } else {
      const row = target as LedgerExchangeTransaction
      if (row.deletedAt !== null) fail('ledger-transaction-deleted', 'Deleted transactions cannot be organized', { id: row.id })
      if (row.groupId && row.type !== 'transfer') fail('ledger-exchange-field-forbidden', 'Internal group companions cannot be organized independently', { id: row.id })
      const { deductionNames, ...fields } = change.fields
      if (fields.location !== undefined && (row.type === 'income' || row.type === 'transfer')
        || fields.payee !== undefined && row.type === 'adjustment'
        || fields.categoryId !== undefined && row.type !== 'income' && row.type !== 'expense') {
        fail('ledger-exchange-field-forbidden', 'Field is not applicable to this transaction type', { id: row.id })
      }
      let deductionPatch = {}
      if (deductionNames) {
        if (row.type !== 'income' || !row.deductions || deductionNames.some(item => !row.deductions!.some(old => old.id === item.id))) {
          fail('ledger-exchange-deduction-invalid', 'Deduction names must reference existing standalone income deductions', { id: row.id })
        }
        if (row.type !== 'income' || !row.deductions) throw new Error('unreachable')
        const names = new Map(deductionNames.map(item => [item.id, item.name]))
        deductionPatch = { grossAmountMinor: checkedAddMinor(row.amountMinor, deductionTotal(row.deductions)),
          deductions: row.deductions.map(item => ({ ...item, name: names.get(item.id) ?? item.name })) }
      }
      patch = parseTransactionPatchRequest({ expectedVersion, ...fields, ...deductionPatch }, row.note) as unknown as Row
      const { expectedVersion: _version, grossAmountMinor: _gross, ...mutable } = patch
      expected = mutable
    }
    return { kind: change.kind, id: change.id, expectedVersion, patch, expected,
      source: mapped.has(change.id) && !input.changes.some(row => row.kind === 'transaction' && row.id === change.id) ? 'mapping' : 'direct',
      mappingField: mapped.has(change.id), target }
  })
  // Topological order of moves into available names. No temporary names, no
  // implicit swaps; validate both final uniqueness and actual PATCH feasibility.
  const identity = (kind: string, name: string) => JSON.stringify([kind, name])
  const current = new Map(categories.map(row => [identity(row.kind, row.normalizedName), row.id]))
  const final = new Set<string>()
  const renames = operations.filter(op => op.kind === 'category')
  const byCategory = new Map(renames.map(op => [op.id, op]))
  for (const row of categories) {
    const name = byCategory.get(row.id)?.expected.normalizedName as string | undefined ?? row.normalizedName
    const key = identity(row.kind, name)
    if (final.has(key)) fail('ledger-duplicate-category', 'Final category names conflict')
    final.add(key)
  }
  const ordered: Operation[] = []
  const pending = [...renames]
  while (pending.length) {
    const at = pending.findIndex(op => {
      const row = categoryById.get(op.id)!
      const owner = current.get(identity(row.kind, op.expected.normalizedName as string))
      return owner === undefined || owner === op.id
    })
    if (at === -1) fail('ledger-duplicate-category', 'Category rename cycle has no legal execution order')
    const [op] = pending.splice(at, 1)
    const row = categoryById.get(op!.id)!
    current.delete(identity(row.kind, row.normalizedName))
    current.set(identity(row.kind, op!.expected.normalizedName as string), row.id)
    ordered.push(op!)
  }
  return { operations: [...operations.filter(op => op.kind === 'account'), ...ordered, ...operations.filter(op => op.kind === 'transaction')], mappings }
}

const tableFor = { account: 'ledger_accounts', category: 'ledger_categories', transaction: 'ledger_transactions' } as const
const rawColumns: Readonly<Record<string, string>> = {
  name: 'name', normalizedName: 'normalized_name', payee: 'payee', location: 'location', note: 'note',
  categoryId: 'category_id', deductions: 'income_deductions_json', version: 'version', updatedAt: 'updated_at',
}
/** Capture authority tables (including unexported columns). The in-memory
 * revision journal is expected to change; real journal never receives writes. */
function authority(db: DatabaseT) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND (name LIKE 'ledger_%' OR name IN ('projects','project_references','settings')) ORDER BY name").pluck().all() as string[]
  const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
  return new Map(tables.map(table => {
    const columns = db.prepare('PRAGMA table_info(' + quote(table) + ')').all() as { name: string; pk: number }[]
    const keys = columns.filter(column => column.pk).sort((a, b) => a.pk - b.pk).map(column => quote(column.name))
    return [table, db.prepare('SELECT * FROM ' + quote(table) + ' ORDER BY ' + (keys.join(', ') || 'rowid')).all() as Row[]]
  }))
}
function verifyRawChanges(before: ReturnType<typeof authority>, after: ReturnType<typeof authority>, allowed: Map<string, Map<string, Set<string>>>) {
  invariant(equal([...before.keys()], [...after.keys()]))
  for (const [table, rows] of before) {
    if (table === 'ledger_ai_changes') {
      const maxRevision = rows.at(-1)?.revision as number | undefined ?? 0
      const next = after.get(table)!
      const retained = next.filter(entry => Number(entry.revision) <= maxRevision)
      const appended = next.filter(entry => Number(entry.revision) > maxRevision)
      const removed = rows.length - retained.length
      invariant(removed >= 0 && removed <= (Number(next.at(-1)?.revision ?? maxRevision) - maxRevision))
      for (let i = 0; i < retained.length; i++) invariant(equal(rows[removed + i], retained[i]))
      for (const entry of appended) {
        invariant(entry.entity === 'account' || entry.entity === 'category' || entry.entity === 'transaction')
        invariant(allowed.get(tableFor[entry.entity])?.has(String(entry.entity_id)))
      }
      continue
    }
    const changed = after.get(table)!
    invariant(rows.length === changed.length)
    const permissions = allowed.get(table)
    for (let i = 0; i < rows.length; i++) {
      const a = rows[i]!, b = changed[i]!
      const fields = permissions?.get(String(a.id))
      invariant(equal(Object.keys(a), Object.keys(b)))
      for (const key of Object.keys(a)) if (!fields?.has(key)) invariant(equal(a[key], b[key]))
    }
  }
}

type PlanOptions = {
  now?: () => number; signal?: AbortSignal; afterSnapshot?: () => void
  /** Optional isolated benchmark observer; never exposed to a request. */
  observe?: (stage: string, elapsedMs: number) => void
}

type CompletedPlan = { plan: LedgerImportPlan; json: string }

function measured<T>(observe: PlanOptions['observe'], stage: string, operation: () => T): T {
  if (!observe) return operation()
  const start = performance.now()
  try { return operation() } finally { observe(stage, performance.now() - start) }
}

function* planSteps(db: DatabaseT, changeSet: LedgerExchangeChangeSet, options: PlanOptions): Generator<void, CompletedPlan> {
  checkCancelled(options.signal)
  const now = (options.now ?? Date.now)()
  const input = normalizeChanges(parseExchangeChangeSet(changeSet))
  // Capture source identity, live fingerprint and clone in ONE SQLite read
  // transaction. SQLite serialize includes committed WAL pages.
  let { before, bytes }: { before: LedgerExchangeSnapshot; bytes: Buffer | undefined } = db.transaction(() => {
    if (Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true })) > LEDGER_IMPORT_LIMITS.databaseBytes) exchangeLimit('databaseBytes')
    if (Number(db.prepare('SELECT count(*) FROM ledger_transactions').pluck().get()) > LEDGER_IMPORT_LIMITS.transactions) exchangeLimit('transactions')
    const before = measured(options.observe, 'snapshotRead', () => createLedgerExchangeSnapshot(db, { now: () => now }))
    if (before.state.sourceLedgerId !== input.baseline.sourceLedgerId) fail('ledger-exchange-source-mismatch', 'Ledger source identity differs')
    if (before.fingerprint !== input.baseline.fingerprint) fail('ledger-exchange-baseline-stale', 'Ledger changed; export again and generate a new change set')
    const bytes = measured(options.observe, 'databaseSerialize', () => db.serialize())
    if (bytes.byteLength > LEDGER_IMPORT_LIMITS.databaseBytes) exchangeLimit('databaseBytes')
    return { before, bytes }
  }).deferred()
  options.afterSnapshot?.()
  yield
  checkCancelled(options.signal)
  // SQLite deserialize cannot open a serialized WAL-mode DB as memory.
  // Change only the *private copy's* file-header read/write mode bytes to
  // rollback format per SQLite serialization rules. No source file touched.
  invariant(bytes)
  bytes[18] = 1
  bytes[19] = 1
  const simulation = measured(options.observe, 'cloneInitialize', () => new Database(bytes!))
  // better-sqlite3 deserializes into its own sqlite3_malloc64 buffer.
  // Do not retain the serialized source image through the remaining stages.
  bytes = undefined
  try {
    simulation.pragma('foreign_keys = ON')
    simulation.pragma('temp_store = MEMORY')
    invariant(measured(options.observe, 'cloneSnapshotRead', () => createLedgerExchangeSnapshot(simulation, { now: () => now })).fingerprint === before.fingerprint)
    const { operations, mappings } = measured(options.observe, 'prepareOperations', () => prepareOperations(before, input))
    const rawBefore = measured(options.observe, 'rawBefore', () => authority(simulation))
    const repository = createLedgerRepository(simulation)
    const service = createLedgerService(simulation, repository, { now: () => now, createId: () => fail('ledger-exchange-invariant', 'Simulation attempted to create a new identity') })
    const noOps: LedgerImportNoOp[] = []
    const keyFor = (kind: string, id: string) => JSON.stringify([kind, id])
    const effective = new Map(operations.filter(op => !Object.entries(op.expected).every(([field, value]) =>
      equal((op.target as unknown as Row)[field], value))).map(op => [keyFor(op.kind, op.id), op]))
    const affectedCategories = new Set(operations.filter(op => op.kind === 'category' && effective.has(keyFor(op.kind, op.id))).map(op => op.id))
    const groupParents = new Map(before.state.transactions.filter(row => row.type === 'transfer' && row.groupId).map(row => [row.groupId!, effective.get(keyFor('transaction', row.id))]))
    const periodIds = new Set(before.state.transactions.filter(row => row.deletedAt === null && (
      effective.has(keyFor('transaction', row.id)) || (row.groupId && groupParents.get(row.groupId))
      || ('categoryId' in row && affectedCategories.has(row.categoryId)))).map(row => row.id))
    const periods = measured(options.observe, 'periodSelection', () => importPeriods(before, periodIds, now))
    yield
    checkCancelled(options.signal)
    const oldProjection = measured(options.observe, 'reconcileBefore', () => reconcileImport(simulation, before, periods, now))
    yield
    checkCancelled(options.signal)
    const noop = Symbol('validated no-op')
    // Only the private database can stay in a transaction across checkpoints;
    // the live connection has no open transaction by this point.
    const serviceStart = options.observe ? performance.now() : 0
    simulation.exec('BEGIN IMMEDIATE')
    try {
      let completed = 0
      for (const op of operations) {
        checkCancelled(options.signal)
        const unchanged = !effective.has(keyFor(op.kind, op.id))
        const apply = () => op.kind === 'account' ? service.patchAccount(op.id, op.patch)
          : op.kind === 'category' ? service.patchCategory(op.id, op.patch) : service.patchTransaction(op.id, op.patch)
        try {
          if (unchanged) {
            // Validate even a no-op through the actual Service/archival rules.
            // Roll back its *private* savepoint so versions cannot advance.
            try { simulation.transaction(() => { apply(); throw noop })() } catch (error) { if (error !== noop) throw error }
            noOps.push({ kind: op.kind, id: op.id, expectedVersion: op.expectedVersion })
          } else {
            apply()
          }
        } catch (error) {
          if (isLedgerError(error)) throw new LedgerError(error.code, error.status, error.message, { ...error.details, kind: op.kind, id: op.id })
          throw error
        }
        if (++completed % 32 === 0) yield
      }
      simulation.exec('COMMIT')
    } finally {
      if (simulation.inTransaction) simulation.exec('ROLLBACK')
      options.observe?.('serviceSimulationWall', performance.now() - serviceStart)
    }
    yield
    checkCancelled(options.signal)
    const after = measured(options.observe, 'afterSnapshotRead', () => createLedgerExchangeSnapshot(simulation, { now: () => now }))
    try { measured(options.observe, 'financialInvariant', () => assertLedgerExchangeFinancialFactsUnchanged(before, after)) } catch { fail('ledger-exchange-invariant', 'Ledger financial facts changed') }
    const differenceStart = options.observe ? performance.now() : 0
    const differences: LedgerImportDifference[] = []
    let differenceBytes = 0
    const allowedRaw = new Map<string, Map<string, Set<string>>>()
    const affectedIds = new Set<string>()
    for (const kind of ['account', 'category', 'transaction'] as const) {
      const rows = kind === 'account' ? before.state.accounts : kind === 'category' ? before.state.categories : before.state.transactions
      const targets = kind === 'account' ? after.state.accounts : kind === 'category' ? after.state.categories : after.state.transactions
      invariant(rows.length === targets.length)
      const byId = new Map<string, Target>(targets.map(row => [row.id, row]))
      for (const row of rows) {
        const next = byId.get(row.id)
        invariant(next)
        const direct = effective.get(keyFor(kind, row.id))
        const companion = kind === 'transaction' && 'groupId' in row && row.groupId && row.type !== 'transfer' && row.deletedAt === null
          ? groupParents.get(row.groupId) : undefined
        const derived = companion && !direct
        const expected: Row = direct ? direct.expected : derived ? { note: companion.expected.note ?? (companion.target as LedgerExchangeTransaction).note } : {}
        const a = row as unknown as Row, b = next as unknown as Row
        const mutable = new Set(Object.keys(expected))
        if (direct || derived) {
          mutable.add('version'); mutable.add('updatedAt')
          invariant(next.version === row.version + 1 && next.updatedAt === now)
        }
        for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
          if (!mutable.has(field)) invariant(equal(a[field], b[field]))
          else if (Object.hasOwn(expected, field)) invariant(equal(expected[field], b[field]))
        }
        if (!direct && !derived) continue
        const source: LedgerImportDifference['source'] = derived ? 'derived' : direct!.source
        const fields = [...mutable].filter(field => field !== 'updatedAt' && !equal(a[field], b[field])).sort(compare).map(field => ({
          field, before: (a[field] ?? null) as LedgerImportFieldValue, after: (b[field] ?? null) as LedgerImportFieldValue,
          source: field === 'version' || field === 'normalizedName' ? 'derived' as const : field === 'categoryId' && direct?.mappingField ? 'mapping' as const : source,
        }))
        const difference: LedgerImportDifference = { kind, id: row.id, source, expectedVersion: row.version, nextVersion: next.version,
          identity: 'name' in row ? row.name : 'payee' in row ? row.payee : row.type,
          ...('occurredAt' in row ? { transactionType: row.type, occurredAt: row.occurredAt, amountMinor: row.amountMinor } : {}), fields }
        differenceBytes += Buffer.byteLength(JSON.stringify(difference))
        if (differenceBytes > LEDGER_IMPORT_LIMITS.previewBytes) exchangeLimit('previewBytes')
        differences.push(difference)
        if (kind === 'transaction') affectedIds.add(row.id)
        const table = tableFor[kind]
        const permission = allowedRaw.get(table) ?? new Map()
        permission.set(row.id, new Set([...mutable].map(field => rawColumns[field]).filter(Boolean)))
        allowedRaw.set(table, permission)
      }
    }
    options.observe?.('differenceBuild', performance.now() - differenceStart)
    measured(options.observe, 'rawVerify', () => verifyRawChanges(rawBefore, authority(simulation), allowedRaw))
    yield
    checkCancelled(options.signal)
    const nextProjection = measured(options.observe, 'reconcileAfter', () => reconcileImport(simulation, after, periods, now))
    invariant(equal(oldProjection.reconciliation, nextProjection.reconciliation))
    const reconciliation = { before: oldProjection.reconciliation, after: nextProjection.reconciliation, equal: true as const }
    const categoryDifferences = [...oldProjection.categoryTotals.values()].flatMap(row => {
      const target = nextProjection.categoryTotals.get(row.id)!
      return equal(row, target) ? [] : [{ id: row.id, before: row, after: target }]
    })
    yield
    checkCancelled(options.signal)
    // Reject changes committed by another connection during planning. Phase 3
    // must repeat the strict check within its actual write transaction.
    if (measured(options.observe, 'finalSnapshotRead', () => createLedgerExchangeSnapshot(db, { now: () => now })).fingerprint !== before.fingerprint) fail('ledger-exchange-baseline-stale', 'Ledger changed during preview; export again and regenerate the change set')
    const planStart = options.observe ? performance.now() : 0
    differences.sort((a, b) => compare(a.kind, b.kind) || compare(a.id, b.id))
    noOps.sort((a, b) => compare(a.kind, b.kind) || compare(a.id, b.id))
    const changeSetFingerprint = fingerprint('nuvyn-ledger-changeset', input)
    const executionOrder = operations.filter(op => effective.has(keyFor(op.kind, op.id))).map(({ kind, id, expectedVersion }) => ({ kind, id, expectedVersion }))
    const planFingerprint = fingerprint('nuvyn-ledger-import-plan', { baseline: input.baseline, changeSetFingerprint, differences, mappings, noOps, executionOrder, categoryDifferences, affectedMonths: periods.months, affectedBudgetCycles: periods.affectedCycles })
    const overview = {
      canContinue: differences.length > 0, accounts: differences.filter(row => row.kind === 'account').length,
      categories: differences.filter(row => row.kind === 'category').length,
      logicalTransactions: differences.filter(row => row.kind === 'transaction' && row.source !== 'derived').length,
      atomicTransactions: affectedIds.size, mappings: mappings.length, noOps: noOps.length, blockers: 0,
    }
    const plan: LedgerImportPlan = {
      format: 'nuvyn-ledger-import-preview', version: 1, baseline: input.baseline, changeSetFingerprint, planFingerprint,
      asOf: new Date(now).toISOString(), overview, differences, mappings, noOps, executionOrder, reconciliation, categoryDifferences, affectedMonths: periods.months,
      affectedBudgetCycles: periods.affectedCycles, warnings: differences.length ? [] : ['ledger-exchange-no-changes'],
    }
    options.observe?.('planBuild', performance.now() - planStart)
    const json = measured(options.observe, 'planSerialize', () => JSON.stringify(plan))
    if (Buffer.byteLength(json) > LEDGER_IMPORT_LIMITS.previewBytes) exchangeLimit('previewBytes')
    return { plan, json }
  } finally { simulation.close() }
}

/** Synchronous entry for isolated verification and the same deterministic core. */
export function createLedgerImportPlan(db: DatabaseT, changeSet: LedgerExchangeChangeSet, options: PlanOptions = {}): LedgerImportPlan {
  const steps = planSteps(db, changeSet, options)
  try {
    while (true) {
      const step = steps.next()
      if (step.done) return step.value.plan
    }
  } finally { steps.return(undefined as never) }
}

// Admission only; no stored plan, cache, queue, or background task. Owner
// requests may retry a busy preview. Avoid retaining several full DB clones.
let previewActive = false
export async function previewLedgerImport(db: DatabaseT, changeSet: LedgerExchangeChangeSet, signal: AbortSignal, options: Pick<PlanOptions, 'now' | 'observe'> = {}): Promise<CompletedPlan> {
  checkCancelled(signal)
  if (previewActive) throw new LedgerError('ledger-write-busy', 503, 'Another Ledger preview is running; please retry')
  previewActive = true
  const steps = planSteps(db, changeSet, { ...options, signal })
  try {
    while (true) {
      checkCancelled(signal)
      const step = measured(options.observe, 'syncStep', () => steps.next())
      if (step.done) return step.value
      await yieldEventLoop()
    }
  } finally {
    try { steps.return(undefined as never) } finally { previewActive = false }
  }
}
