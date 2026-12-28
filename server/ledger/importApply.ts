import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import type { LedgerImportApplyRequest, LedgerImportApplyResult, LedgerImportBackupProof, LedgerImportPlan } from '../../shared/ledgerImport.js'
import { canonicalExchangeJson } from './exchange.js'
import { LEDGER_IMPORT_LIMITS, exchangeLimit, parseExchangeChangeSet, parseExchangeJson } from './exchangeValidation.js'
import { ApiRequestError } from '../apiErrors.js'
import { readBoundedBody } from '../apiBody.js'
import { LedgerError, isLedgerError, ledgerValidationError } from './errors.js'
import { boundedImportSnapshot, executeLedgerImportInTransaction, insertVerifiedImportReceipt, ledgerImportAuthorityDigest, measured, normalizeChanges, runAdmittedLedgerPreview, withLedgerImportAdmission, type PlanOptions } from './importPlanner.js'
import { createLedgerRepository } from './repository.js'
import { parseIdempotencyKey } from './validation.js'
import { ledgerLocalDateForInstant } from './time.js'
import { runLedgerWrite } from './writeTransaction.js'
import { stableSerializeLedgerJson } from './idempotency.js'

export const LEDGER_IMPORT_CONFIRMATION_MS = 15 * 60_000
// Compact JSON enclosing one unchanged proposal. Hex, UUID and canonical
// ISO fields are fixed-width ASCII. Positive safe milliseconds use <=16 digits.
export const LEDGER_APPLY_BYTES = LEDGER_IMPORT_LIMITS.bytes + Buffer.byteLength(JSON.stringify({
  changeSet: null, confirmed: true, confirmedChangeSetFingerprint: '0'.repeat(64), confirmedPlanFingerprint: '0'.repeat(64),
  asOf: new Date(0).toISOString(), backup: { backupId: '0'.repeat(36), expiresAt: Number.MAX_SAFE_INTEGER, proof: '0'.repeat(64) },
})) - 'null'.length
const scope = 'POST:/api/ledger/exchange-apply'
const proofKey = randomBytes(32)
const hash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
const sha = (domain: string, value: unknown) => createHash('sha256').update(domain + '\n').update(canonicalExchangeJson(value)).digest('hex')
export type ImportOwnerScope = { user: number; session: number; generation: string }
function fail(code: ConstructorParameters<typeof LedgerError>[0], message: string): never { throw new LedgerError(code, 409, message) }
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw ledgerValidationError('Invalid Ledger apply fields')
  return value as Record<string, unknown>
}

export function parseLedgerImportApply(value: unknown): LedgerImportApplyRequest {
  const row = object(value, ['changeSet', 'confirmed', 'confirmedChangeSetFingerprint', 'confirmedPlanFingerprint', 'asOf', 'backup'])
  const backup = object(row.backup, ['backupId', 'expiresAt', 'proof'])
  if (row.confirmed !== true || !hash(row.confirmedChangeSetFingerprint) || !hash(row.confirmedPlanFingerprint)
    || typeof row.asOf !== 'string' || row.asOf.length !== 24 || !Number.isFinite(Date.parse(row.asOf))
    || new Date(row.asOf).toISOString() !== row.asOf || !uuid(backup.backupId) || !Number.isSafeInteger(backup.expiresAt)
    || Number(backup.expiresAt) <= 0 || !hash(backup.proof)) throw ledgerValidationError('Invalid Ledger apply confirmation')
  const changeSet = parseExchangeChangeSet(row.changeSet)
  if (Buffer.byteLength(JSON.stringify(changeSet)) > LEDGER_IMPORT_LIMITS.bytes) exchangeLimit('bytes')
  return { confirmed: true, confirmedChangeSetFingerprint: row.confirmedChangeSetFingerprint, confirmedPlanFingerprint: row.confirmedPlanFingerprint,
    asOf: row.asOf, changeSet: normalizeChanges(changeSet),
    backup: { backupId: backup.backupId, expiresAt: backup.expiresAt as number, proof: backup.proof } }
}

export async function readLedgerApply(request: Request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) throw ledgerValidationError('Expected JSON')
  let bytes: Uint8Array
  try { bytes = await readBoundedBody(request, LEDGER_APPLY_BYTES, 'ledger-exchange-limit', 'Ledger apply exceeds byte limit') }
  catch (error) {
    if (request.signal.aborted) fail('ledger-exchange-cancelled', 'Ledger exchange cancelled')
    if (error instanceof ApiRequestError && error.status === 413) exchangeLimit('bytes')
    throw ledgerValidationError('Invalid Ledger apply body')
  }
  try {
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return parseLedgerImportApply(parseExchangeJson(json, { changeSetBytes: LEDGER_IMPORT_LIMITS.bytes }))
  }
  catch (error) { if (isLedgerError(error)) throw error; throw ledgerValidationError('Invalid Ledger apply body') }
}

/** Called only after full authenticated package validation and comparing the
 * candidate's raw authority with a live consistent read. HMAC binds those
 * facts without sending the sensitive raw digest or retaining any plan. */
function signBackup(owner: ImportOwnerScope, backupId: string, expiresAt: number, baseline: string, rawDigest: string) {
  return createHmac('sha256', proofKey).update(canonicalExchangeJson(['ledger-import-backup-v1', owner, backupId, expiresAt, baseline, rawDigest])).digest('hex')
}
export function issueLedgerBackupProof(db: Database, candidate: Database, owner: ImportOwnerScope, backupId: string, now = Date.now()): LedgerImportBackupProof {
  if (!uuid(backupId)) throw ledgerValidationError('Invalid backup identity')
  const capture = (connection: Database) => connection.transaction(() => {
    const { fingerprint } = boundedImportSnapshot(connection, now)
    return { fingerprint, digest: ledgerImportAuthorityDigest(connection) }
  }).deferred()
  const saved = capture(candidate)
  const live = capture(db)
  if (live.fingerprint !== saved.fingerprint || live.digest !== saved.digest)
    fail('ledger-exchange-backup-stale', 'Verified backup does not match the current Ledger; save a fresh instance backup')
  const expiresAt = now + LEDGER_IMPORT_CONFIRMATION_MS
  return { backupId, expiresAt, proof: signBackup(owner, backupId, expiresAt, live.fingerprint, live.digest) }
}
function validateBackupTime(backup: LedgerImportBackupProof, now: number) {
  if (backup.expiresAt <= now || backup.expiresAt > now + LEDGER_IMPORT_CONFIRMATION_MS)
    fail('ledger-exchange-backup-stale', 'Backup proof expired; verify the saved backup again')
}
function validateBackup(rawDigest: string, input: LedgerImportApplyRequest, owner: ImportOwnerScope, now: number) {
  const { backup } = input
  validateBackupTime(backup, now)
  const expected = signBackup(owner, backup.backupId, backup.expiresAt, input.changeSet.baseline.fingerprint, rawDigest)
  if (!timingSafeEqual(Buffer.from(backup.proof, 'hex'), Buffer.from(expected, 'hex')))
    fail('ledger-exchange-backup-stale', 'Backup proof does not match this session and current Ledger')
}
function validateTime(asOf: number, now: number, timezone: string) {
  if (asOf > now || now - asOf >= LEDGER_IMPORT_CONFIRMATION_MS
    || ledgerLocalDateForInstant(asOf, timezone) !== ledgerLocalDateForInstant(now, timezone))
    fail('ledger-exchange-preview-expired', 'Ledger preview is no longer current; preview again')
}
function verifyPlan(input: LedgerImportApplyRequest, plan: LedgerImportPlan) {
  if (input.confirmedChangeSetFingerprint !== plan.changeSetFingerprint || input.confirmedPlanFingerprint !== plan.planFingerprint)
    fail('ledger-exchange-confirmation-mismatch', 'Confirmed Ledger plan differs; preview again')
  if (!plan.overview.canContinue) fail('ledger-exchange-no-changes', 'No Ledger changes to apply')
}

/** Read and validate the original receipt before any expensive work. */
function replay(db: Database, key: string, requestFingerprint: string, input: LedgerImportApplyRequest): LedgerImportApplyResult | undefined {
  const saved = createLedgerRepository(db).getIdempotencyRecord(scope, key)
  if (!saved) return
  if (saved.requestFingerprint !== requestFingerprint) fail('ledger-idempotency-conflict', 'Idempotency-Key was already used for a different request')
  if (Buffer.byteLength(saved.responseBodyJson) > 4096) fail('ledger-exchange-invariant', 'Invalid stored Ledger apply receipt')
  let result: LedgerImportApplyResult
  try {
    const decoded = object(parseExchangeJson(saved.responseBodyJson), ['status', 'idempotencyKey', 'originalFingerprint', 'resultFingerprint',
      'planFingerprint', 'changed', 'reconciliationPassed', 'backupId', 'committedAt'])
    const counts = object(decoded.changed, ['accounts', 'categories', 'logicalTransactions', 'atomicTransactions', 'mappings', 'noOps'])
    if (Object.values(counts).some(value => !Number.isSafeInteger(value) || Number(value) < 0)
      || typeof decoded.committedAt !== 'string' || !Number.isFinite(Date.parse(decoded.committedAt))
      || new Date(decoded.committedAt).toISOString() !== decoded.committedAt || !uuid(decoded.backupId))
      throw new Error('invalid receipt')
    result = decoded as unknown as LedgerImportApplyResult
  } catch { fail('ledger-exchange-invariant', 'Invalid stored Ledger apply receipt') }
  if (saved.resultStatus !== 'committed' || saved.responseStatus !== 201 || result.status !== 'applied' || result.idempotencyKey !== key
    || saved.resultType !== 'ledger-exchange-apply' || saved.resultId !== result.backupId || !hash(result.originalFingerprint)
    || !hash(result.resultFingerprint) || result.planFingerprint !== input.confirmedPlanFingerprint || result.reconciliationPassed !== true
    || result.originalFingerprint !== input.changeSet.baseline.fingerprint || result.backupId !== input.backup.backupId
    || Date.parse(result.committedAt) !== saved.createdAt)
    fail('ledger-exchange-invariant', 'Invalid stored Ledger apply receipt')
  return result
}

export type ApplyOptions = {
  owner: ImportOwnerScope
  signal: AbortSignal
  checkInstance: () => void
  checkBeforeWrite?: () => Promise<void>
  now?: () => number
  observe?: PlanOptions['observe']
}

export async function applyLedgerImport(db: Database, value: LedgerImportApplyRequest, idempotencyKey: string, options: ApplyOptions) {
  const input = parseLedgerImportApply(value)
  const key = parseIdempotencyKey(idempotencyKey)
  const requestFingerprint = sha('nuvyn-ledger-import-apply-v1', input)
  const now = options.now ?? Date.now
  const check = () => {
    if (options.signal.aborted) fail('ledger-exchange-cancelled', 'Ledger exchange cancelled')
    options.checkInstance()
  }
  check()
  const prior = replay(db, key, requestFingerprint, input)
  if (prior) return prior
  return withLedgerImportAdmission(async () => {
    const asOf = Date.parse(input.asOf)
    check()
    const { observe } = options
    // Bind the proof to the same deferred snapshot that is serialized for
    // simulation. The write transaction takes its own independent capture.
    verifyPlan(input, (await runAdmittedLedgerPreview(db, input.changeSet, options.signal, {
      now: () => asOf, observe,
      beforeSerialize(snapshot) {
        const time = now()
        validateTime(asOf, time, snapshot.state.settings.timezone)
        const digest = measured(observe, 'preflightAuthorityDigest', () => ledgerImportAuthorityDigest(db))
        validateBackup(digest, input, options.owner, time)
      },
    })).plan)
    await options.checkBeforeWrite?.()
    check()
    if (db.inTransaction) fail('ledger-write-busy', 'Ledger write transaction is already active')
    const start = performance.now()
    let commitStart = 0
    try {
      const committed = runLedgerWrite(db, () => {
        // No await, yield, cancellation or file/network operation after this.
        observe?.('writeBegin', performance.now() - start)
        options.checkInstance()
        const prior = replay(db, key, requestFingerprint, input)
        if (prior) return prior
        const writeTime = now()
        let timezone = ''
        const result = executeLedgerImportInTransaction(db, input.changeSet, asOf, writeTime, (snapshot, rawDigest) => {
          timezone = snapshot.state.settings.timezone
          validateTime(asOf, writeTime, timezone)
          measured(observe, 'proofHmac', () => validateBackup(rawDigest, input, options.owner, writeTime))
        }, observe)
        verifyPlan(input, result.plan)
        const commitTime = now()
        validateTime(asOf, commitTime, timezone)
        const { canContinue: _canContinue, blockers: _blockers, ...changed } = result.plan.overview
        const response: LedgerImportApplyResult = {
          status: 'applied', idempotencyKey: key, originalFingerprint: input.changeSet.baseline.fingerprint,
          resultFingerprint: result.resultFingerprint, planFingerprint: result.plan.planFingerprint, changed,
          reconciliationPassed: true, backupId: input.backup.backupId, committedAt: new Date(commitTime).toISOString(),
        }
        insertVerifiedImportReceipt(db, { operationScope: scope, idempotencyKey: key, requestFingerprint,
          responseStatus: 201, responseBodyJson: stableSerializeLedgerJson(response), resultStatus: 'committed',
          resultType: 'ledger-exchange-apply', resultId: response.backupId, createdAt: commitTime }, result.rawAfter, observe)
        // The receipt check itself can cross a deadline. The authenticated
        // proof is unchanged, so recheck its lifetime, not the post-write digest.
        options.checkInstance()
        const finalTime = now()
        validateTime(asOf, finalTime, timezone)
        validateBackupTime(input.backup, finalTime)
        if (observe) commitStart = performance.now()
        return response
      })
      if (commitStart) observe?.('writeCommit', performance.now() - commitStart)
      return committed
    } catch (error) {
      if (isLedgerError(error)) throw error
      fail('ledger-exchange-apply-failed', 'Ledger import failed; no changes were committed')
    } finally { options.observe?.('writeTransactionWall', performance.now() - start) }
  })
}
