import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { createBootstrapState } from '../auth/bootstrap.js'
import { findSessionById, findSessionByRawToken } from '../auth/session.js'
import type { AuthService } from '../auth/service.js'
import type { DevResetCredentials } from '../devSupervisorLifecycle.js'
import { readExistingNuvynVaultId } from '../history/git.js'
import { captureDurableFile, removeCreatedDurableFile } from '../durableCreateOnlyFile.js'
import { readCanonicalEnv } from '../env.js'
import { servingMasterKeySource } from '../storageLayout.js'
import { acquireInstanceWriterOwnership, assertActiveVaultWriterOwnership, type VaultWriterOwnership } from '../vaultWriterOwnership.js'
import { applyPreparedReset, checkBrowserRestorePaths } from './cutover.js'
import { cutoverJournalExists, publishRestoreRecord, readRestoreRecord, syncRestoreDirectory } from './cutoverJournal.js'
import { recoverConfiguredCutover } from './cutoverRuntime.js'
import { checkDatabase, DB_NAME } from './database.js'
import { captureDevResetCheckpoint, verifyDevResetCheckpointSeal } from './devResetCheckpoint.js'
import { requireMigration } from './errors.js'
import { privateDevelopmentDirectory as privateDirectory, separateDevelopmentRoots, supportedDevelopmentReset } from './devResetFilesystem.js'
import { inspectStoragePairing } from './pairing.js'
import { prepareResetCandidate, requireResetSetupToken, verifyResetCandidate } from './resetCandidate.js'
import { resetSetupProof } from './resetConfirmation.js'
import { captureResetSourceProof } from './resetSourceProof.js'
import { instanceWriteBarrier } from './barrier.js'
import {
  deleteWindowsResetRecord, initializeWindowsResetState, publishWindowsResetRecord, readWindowsResetRecord,
  readWindowsResetSelection, selectWindowsResetGeneration, syncWindowsResetFiles, verifyWindowsResetDirectory,
  windowsResetMasterKeyFingerprint,
} from './devResetWindows.js'

export const DEV_RESET_ROOT = 'NUVYN_DEV_RESET_ROOT'
export const DEV_RESET_SETUP = 'NUVYN_DEV_RESET_SETUP_TOKEN'
export const DEV_RESET_NONCE = 'NUVYN_DEV_SUPERVISOR_NONCE'
const INTENT = 'development-reset-intent.json'
const PREPARED = 'development-reset-checkpoint.json'
const ARMED = 'development-reset-armed.json'
const BROWSER_KEY = 'development-reset-browser-key'
const FIRST_BOOT = 'development-reset-first-boot'
export const DEV_RESET_HANDOFF_COOKIE = 'nuvyn_dev_reset'
export const DEV_RESET_HANDOFF_MAX_AGE = 24 * 60 * 60
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/
const ttl = 15 * 60_000

type Roots = { vault: string; data: string }
export type DevelopmentResetProfile = { root: string; project: string; roots: Roots; control: string; work: string; env: NodeJS.ProcessEnv }
type Intent = { version: 1; id: string; project: string; root: string; supervisor: string; expiresAt: number;
  owner: number; session: number; sourceProof: string; setupProof: string; previousPairing: string; previousHistory: string; handoff?: 'browser' }
type Prepared = { id: string; sourceProof: string; checkpoint: { seal: string; database: string; pairing: string; history: string }; candidateSeal: string; nextPairing: string; nextHistory: string; nextMasterKey?: string }

function windowsFixture(root: string, env: NodeJS.ProcessEnv) {
  return process.platform === 'win32' && env.NUVYN_DEV_RESET_WINDOWS_TEST === '1' && path.basename(root) === 'profile'
    && /^nuvyn-supervisor-smoke-[A-Za-z0-9]+$/.test(path.basename(path.dirname(root)))
}

const readControl = (p: DevelopmentResetProfile, name: string, limit: number) =>
  process.platform === 'win32' ? readWindowsResetRecord(p.control, name, limit) : readRestoreRecord(p.control, name, limit)
const publishControl = (p: DevelopmentResetProfile, name: string, value: string) =>
  process.platform === 'win32' ? publishWindowsResetRecord(p.control, name, value) : publishRestoreRecord(p.control, name, value)
const controlCommitted = async (p: DevelopmentResetProfile) => process.platform === 'win32'
  ? !!(await readWindowsResetSelection(p.root, p.control)).id : cutoverJournalExists(p.control)

async function verifyActivePaths(p: DevelopmentResetProfile, tree = false) {
  if (process.platform === 'win32') {
    await verifyWindowsResetDirectory(p.root, false, tree, true)
    const selected = await readWindowsResetSelection(p.root, p.control)
    requireMigration(selected.roots.vault === p.roots.vault && selected.roots.data === p.roots.data,
      'dev-reset-active-storage-identity-mismatch')
  } else await checkBrowserRestorePaths(p.roots, p.work, authoritativeEnv(p), true)
}

/** The operator chooses one private local profile root. For a genuinely
 * empty root only, the supervisor provisions its four fixed directories.
 * Never create missing directories during startup recovery. */
export async function initializeDevelopmentProfileEnvironment(env: NodeJS.ProcessEnv, project: string,
  acquireWindowsControl: (control: string) => Promise<void>): Promise<NodeJS.ProcessEnv> {
  const root = readCanonicalEnv(env, DEV_RESET_ROOT)
  requireMigration(root && (supportedDevelopmentReset() || windowsFixture(root, env))
    && path.resolve(root) === root && path.dirname(root) !== root, 'dev-reset-platform-unverified')
  separateDevelopmentRoots(root, project)
  const windows = process.platform === 'win32'
  requireMigration((await lstat(root)).isDirectory() && await realpath(root) === root, 'dev-reset-profile-invalid')
  const empty = (await readdir(root)).length === 0
  if (windows) await verifyWindowsResetDirectory(root, empty, !empty, true)
  else await privateDirectory(root)
  const control = path.join(root, 'control')
  if (empty) {
    for (const dir of ['vault', 'data', 'control', 'work']) await mkdir(path.join(root, dir), { mode: 0o700 })
  }
  if (windows) {
    // Never let lease acquisition create a missing control directory inside
    // an existing profile. Hold the lease before initializing or recovering
    // any selector state.
    await verifyWindowsResetDirectory(control)
    await acquireWindowsControl(control)
    if (empty) await initializeWindowsResetState(root, control)
  }
  const selected = windows ? (await readWindowsResetSelection(root, control)).roots
    : { vault: path.join(root, 'vault'), data: path.join(root, 'data') }
  const derived = { VAULT_DIR: selected.vault, NUVYN_E2E_DB_PATH: path.join(selected.data, DB_NAME),
    NUVYN_MIGRATION_WORK_DIR: path.join(root, 'work') }
  for (const [key, value] of Object.entries(derived)) {
    const existing = readCanonicalEnv(env, key)
    requireMigration(!existing || existing === value, 'dev-reset-profile-binding-mismatch')
  }
  return { ...env, ...derived }
}

/** Explicit local opt-in only. No server request supplies paths, and the
 * project tree cannot be selected, even through a symlink or mount alias. */
export async function resolveDevelopmentResetProfile(env: NodeJS.ProcessEnv, project: string): Promise<DevelopmentResetProfile | undefined> {
  const root = readCanonicalEnv(env, DEV_RESET_ROOT)
  if (!root) return
  requireMigration(supportedDevelopmentReset() || windowsFixture(root, env), 'dev-reset-platform-unverified')
  requireMigration(root === path.resolve(root) && path.dirname(root) !== root && await realpath(project) === project,
    'dev-reset-profile-invalid')
  separateDevelopmentRoots(root, project)
  requireMigration(!readCanonicalEnv(env, 'NUVYN_STORAGE_LAYOUT')
    || readCanonicalEnv(env, 'NUVYN_STORAGE_LAYOUT') === 'legacy', 'dev-reset-profile-invalid')
  const control = path.join(root, 'control')
  const work = path.join(root, 'work')
  const windows = process.platform === 'win32'
  if (windows) await verifyWindowsResetDirectory(root, false, false, true)
  const roots = windows ? (await readWindowsResetSelection(root, control)).roots
    : { vault: path.join(root, 'vault'), data: path.join(root, 'data') }
  requireMigration(readCanonicalEnv(env, 'VAULT_DIR') === roots.vault
    && readCanonicalEnv(env, 'NUVYN_E2E_DB_PATH') === path.join(roots.data, DB_NAME)
    && readCanonicalEnv(env, 'NUVYN_MIGRATION_WORK_DIR') === work, 'dev-reset-profile-binding-mismatch')
  const configuredControl = readCanonicalEnv(env, 'NUVYN_MIGRATION_RESTORE_CONTROL_DIR')
  requireMigration(!configuredControl || configuredControl === control, 'dev-reset-profile-binding-mismatch')
  if (windows) await Promise.all([control, work].map(dir => verifyWindowsResetDirectory(dir)))
  else await Promise.all([root, control, work].map(privateDirectory))
  if (env.NUVYN_DEV_RESET_TEST_IPC === '1') {
    requireMigration(path.basename(root) === 'profile' && /^nuvyn-supervisor-smoke-[A-Za-z0-9]+$/.test(path.basename(path.dirname(root))),
      'dev-reset-test-fixture-required')
  }
  // Active roots may be between renames after a crash. The existing engine
  // proves expected identities during startup recovery before opening SQLite.
  return { root, project, roots, control, work, env }
}

const dbAt = (p: DevelopmentResetProfile) => path.join(p.roots.data, DB_NAME)
const keySource = (p: DevelopmentResetProfile) => ({ ...p.roots, ...servingMasterKeySource(p.roots, p.env) })
const setupEnv = (p: DevelopmentResetProfile) => ({ ...p.env, NUVYN_SETUP_TOKEN: p.env[DEV_RESET_SETUP] })
const authoritativeEnv = (p: DevelopmentResetProfile) => ({ ...p.env, NUVYN_MIGRATION_RESTORE_CONTROL_DIR: p.control })

export type BrowserResetOutcome = { id: string; outcome: 'reset' | 'rolled-back' | 'failed'; browser: boolean }

export async function initializeDevelopmentResetBrowserKey(p: DevelopmentResetProfile, lease: VaultWriterOwnership) {
  await assertActiveVaultWriterOwnership(lease, p.control)
  const key = await readControl(p, BROWSER_KEY, 64)
  if (key !== null) requireMigration(digest.test(key), 'dev-reset-browser-key-invalid')
  else {
    requireMigration(!(await readIntent(p))?.handoff, 'dev-reset-browser-key-invalid')
    await publishControl(p, BROWSER_KEY, randomBytes(32).toString('hex'))
  }
}

async function browserSecret(p: DevelopmentResetProfile, id: string, purpose: 'setup' | 'receipt') {
  const raw = await readControl(p, BROWSER_KEY, 64)
  requireMigration(raw && digest.test(raw) && uuid.test(id), 'dev-reset-browser-key-invalid')
  const key = Buffer.from(raw, 'hex')
  try {
    return createHmac('sha256', key).update(JSON.stringify(['nuvyn-dev-reset-v1', p.project, p.root, id, purpose])).digest('base64url')
  } finally { key.fill(0) }
}

async function intentSetupEnv(p: DevelopmentResetProfile, intent: Intent) {
  return intent.handoff === 'browser'
    ? { ...authoritativeEnv(p), NUVYN_SETUP_TOKEN: await browserSecret(p, intent.id, 'setup') }
    : { ...authoritativeEnv(p), NUVYN_SETUP_TOKEN: setupEnv(p).NUVYN_SETUP_TOKEN }
}

async function matchesBrowserReceipt(p: DevelopmentResetProfile, id: string, cookie: string | undefined) {
  if (!cookie || !/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(cookie) || !cookie.startsWith(id + '.')) return false
  const expected = await browserSecret(p, id, 'receipt')
  return timingSafeEqual(Buffer.from(cookie.slice(37), 'ascii'), Buffer.from(expected, 'ascii'))
}

export async function developmentResetBrowserReceipt(p: DevelopmentResetProfile, id: string) {
  return id + '.' + await browserSecret(p, id, 'receipt')
}

async function assertAvailableDevelopmentReset(p: DevelopmentResetProfile, allowExpiry: boolean) {
  const intent = await readIntent(p)
  requireMigration(!await controlCommitted(p) && !await readControl(p, ARMED, 512),
    'cutover-control-already-used')
  requireMigration(!intent || (allowExpiry && intent.handoff === 'browser' && intent.expiresAt <= Date.now()),
    'cutover-control-already-used')
  return intent
}

async function removeUnarmedIntent(p: DevelopmentResetProfile, intent: Intent) {
  if (process.platform === 'win32') {
    const raw = await readControl(p, INTENT, 8192)
    requireMigration(raw && JSON.parse(raw).id === intent.id, 'reset-plan-stale')
    return deleteWindowsResetRecord(p.control, INTENT, raw)
  }
  const artifact = await captureDurableFile(path.join(p.control, INTENT))
  requireMigration(artifact && (await readIntent(p))?.id === intent.id, 'reset-plan-stale')
  await removeCreatedDurableFile(artifact, { syncParent: () => syncRestoreDirectory(p.control) })
}

export async function assertDevelopmentResetReady(p: DevelopmentResetProfile, db: Database.Database) {
  await assertAvailableDevelopmentReset(p, true)
  await verifyActivePaths(p)
  requireMigration((await inspectStoragePairing(db, p.roots.vault)).state === 'paired', 'storage-pairing-required')
  requireMigration(await readExistingNuvynVaultId(p.roots.vault), 'dev-reset-source-identity-invalid')
  const key = await readControl(p, BROWSER_KEY, 64)
  requireMigration(key && digest.test(key), 'dev-reset-browser-key-invalid')
}

async function withUnarmedBrowserIntent<T>(p: DevelopmentResetProfile, db: Database.Database, supervisor: string,
  id: string, cookie: string | undefined, owner: number, session: number, action: (intent: Intent) => Promise<T>) {
  return instanceWriteBarrier.freeze(AbortSignal.timeout(20_000), async () => {
    const live = findSessionById(db, session)
    const intent = await readIntent(p)
    requireMigration(intent?.handoff === 'browser' && intent.id === id && intent.supervisor === supervisor
      && intent.owner === owner && intent.session === session && live.status === 'valid' && live.user?.id === owner
      && await matchesBrowserReceipt(p, id, cookie), 'reset-plan-stale')
    requireMigration(!await readControl(p, ARMED, 512) && !await controlCommitted(p), 'dev-reset-in-progress')
    return action(intent)
  })
}

export function armDevelopmentBrowserReset(p: DevelopmentResetProfile, db: Database.Database, supervisor: string,
  id: string, cookie: string | undefined, owner: number, session: number) {
  return withUnarmedBrowserIntent(p, db, supervisor, id, cookie, owner, session, async intent => {
    requireMigration(Date.now() < intent.expiresAt, 'reset-plan-stale')
    // Claim once; a retry or a competing tab must never schedule a second stop.
    await publishControl(p, ARMED, JSON.stringify({ id, sourceProof: intent.sourceProof }))
  })
}

export function cancelUnarmedDevelopmentBrowserReset(p: DevelopmentResetProfile, db: Database.Database, supervisor: string,
  id: string, cookie: string | undefined, owner: number, session: number) {
  return withUnarmedBrowserIntent(p, db, supervisor, id, cookie, owner, session, intent => removeUnarmedIntent(p, intent))
}

export async function authorizeBrowserResetSetup(p: DevelopmentResetProfile, outcome: BrowserResetOutcome | undefined,
  cookie: string | undefined) {
  if (!outcome?.browser || outcome.outcome !== 'reset' || !cookie) return
  const intent = await readIntent(p)
  if (intent?.handoff !== 'browser' || intent.id !== outcome.id
    || Date.now() > intent.expiresAt - ttl + DEV_RESET_HANDOFF_MAX_AGE * 1000
    || !await matchesBrowserReceipt(p, intent.id, cookie)) return
  const env = await intentSetupEnv(p, intent)
  if (intent.setupProof === resetSetupProof(env, intent.id)) return env.NUVYN_SETUP_TOKEN
}

export async function writeDevelopmentSetupRecovery(p: DevelopmentResetProfile, lease: VaultWriterOwnership) {
  const state = await recoverDevelopmentProfile(p, lease)
  requireMigration(state.result?.browser && state.result.outcome === 'reset' && state.setupToken, 'dev-reset-recovery-unavailable')
  const db = new Database(dbAt(p), { readonly: true, fileMustExist: true })
  try { requireMigration(!db.prepare('SELECT 1 FROM auth_instance WHERE id=1').get(), 'already-initialized') }
  finally { db.close() }
  const name = 'setup-recovery-' + randomUUID()
  const filename = path.join(p.control, name)
  if (process.platform === 'win32') {
    const fd = await open(filename, 'wx', 0o600)
    try { await fd.writeFile(state.setupToken + '\n'); await fd.sync() } finally { await fd.close() }
  } else await publishControl(p, name, state.setupToken + '\n')
  return filename
}

async function readIntent(p: DevelopmentResetProfile): Promise<Intent | null> {
  const raw = await readControl(p, INTENT, 8192)
  if (!raw) return null
  const value = JSON.parse(raw) as Intent
  requireMigration(value && value.version === 1 && (value.handoff === 'browser' ? Object.keys(value).length === 13
      : value.handoff === undefined && Object.keys(value).length === 12)
    && value.project === p.project && value.root === p.root && uuid.test(value.id) && uuid.test(value.supervisor)
    && Number.isSafeInteger(value.expiresAt) && Number.isSafeInteger(value.owner) && value.owner > 0
    && Number.isSafeInteger(value.session) && value.session > 0
    && digest.test(value.sourceProof) && digest.test(value.setupProof)
    && uuid.test(value.previousPairing) && uuid.test(value.previousHistory), 'dev-reset-intent-invalid')
  return value
}

async function readPrepared(p: DevelopmentResetProfile, intent: Intent): Promise<Prepared> {
  const raw = await readControl(p, PREPARED, 8192)
  requireMigration(raw, 'dev-reset-checkpoint-unavailable')
  const prepared = JSON.parse(raw) as Prepared
  const windows = process.platform === 'win32'
  requireMigration(prepared?.id === intent.id && Object.keys(prepared).length === (windows ? 7 : 6)
    && (windows ? typeof prepared.nextMasterKey === 'string' && digest.test(prepared.nextMasterKey) : prepared.nextMasterKey === undefined)
    && prepared.sourceProof === intent.sourceProof && digest.test(prepared.candidateSeal)
    && prepared.checkpoint && Object.keys(prepared.checkpoint).length === 4
    && digest.test(prepared.checkpoint.seal) && digest.test(prepared.checkpoint.database)
    && uuid.test(prepared.nextPairing) && uuid.test(prepared.nextHistory)
    && uuid.test(prepared.checkpoint.pairing) && uuid.test(prepared.checkpoint.history), 'dev-reset-checkpoint-invalid')
  return prepared
}

/** Only the serving Vite process can create an intent. Authentication uses
 * that process's existing Owner/session guard and rate limiter. */
export async function prepareDevelopmentReset(p: DevelopmentResetProfile, supervisor: string, db: Database.Database,
  auth: AuthService, input: DevResetCredentials, signal: AbortSignal, handoff?: 'browser') {
  requireMigration(uuid.test(supervisor), 'dev-reset-profile-binding-mismatch')
  requireMigration(input.confirmation === 'RESET' && input.externalWritersPaused === true, 'reset-confirmation-invalid')
  await assertAvailableDevelopmentReset(p, handoff === 'browser')
  const id = randomUUID()
  const next = handoff ? { ...p.env, NUVYN_SETUP_TOKEN: await browserSecret(p, id, 'setup') } : setupEnv(p)
  const newToken = requireResetSetupToken(next)
  requireMigration(newToken !== readCanonicalEnv(p.env, 'NUVYN_SETUP_TOKEN'), 'dev-reset-setup-token-must-rotate')
  const session = findSessionByRawToken(db, input.sessionToken)
  requireMigration(session.status === 'valid' && session.user && session.session, 'auth-session-required')
  const { user, session: sessionRow } = session
  // Credentials and the source proof describe the same write-frozen state.
  // This is intentionally not callable inside a normal admitted HTTP write.
  await instanceWriteBarrier.freeze(signal, async () => {
    await auth.reauthenticateOwner(user.id, sessionRow.id, input.password, signal)
    const sourceProof = await captureResetSourceProof(keySource(p), db, signal)
    const previousPairing = (await inspectStoragePairing(db, p.roots.vault)).identity?.id
    const previousHistory = await readExistingNuvynVaultId(p.roots.vault)
    requireMigration(previousPairing && previousHistory, 'dev-reset-source-identity-invalid')
    const confirmed = findSessionByRawToken(db, input.sessionToken)
    requireMigration(confirmed.status === 'valid' && confirmed.session?.id === sessionRow.id,
      'auth-session-required')
    const expired = await assertAvailableDevelopmentReset(p, handoff === 'browser')
    if (expired) await removeUnarmedIntent(p, expired)
    const record: Intent = { version: 1, id, project: p.project, root: p.root, supervisor,
      expiresAt: Date.now() + ttl, owner: user.id, session: sessionRow.id, sourceProof, setupProof: resetSetupProof(next, id),
      previousPairing, previousHistory, ...(handoff ? { handoff } : {}) }
    await publishControl(p, INTENT, JSON.stringify(record))
  })
  return id
}

/** Invoked only after an acknowledged child process actually exits. The
 * existing installer acquires both storage writer locks before opening the
 * source SQLite or copying the separately verified checkpoint. */
export async function applyDevelopmentReset(p: DevelopmentResetProfile, lease: VaultWriterOwnership,
  supervisor: string, id: string, signal: AbortSignal, interrupt?: (point: string) => Promise<void>) {
  await assertActiveVaultWriterOwnership(lease, p.control)
  const intent = await readIntent(p)
  requireMigration(intent && intent.id === id && intent.supervisor === supervisor && intent.expiresAt > Date.now(),
    'dev-reset-intent-invalid')
  const env = await intentSetupEnv(p, intent)
  requireMigration(intent.setupProof === resetSetupProof(env, id), 'dev-reset-intent-invalid')
  if (intent.handoff) {
    requireMigration(await readControl(p, ARMED, 512)
      === JSON.stringify({ id, sourceProof: intent.sourceProof }), 'dev-reset-intent-not-activated')
  }
  const prepare = async (workspace: string) => {
    const work = path.join(workspace, intent.id)
    await mkdir(work, { mode: 0o700 })
    const connection = new Database(dbAt(p), { fileMustExist: true, readonly: true })
    let checkpoint: Prepared['checkpoint']
    try {
      connection.pragma('trusted_schema = OFF')
      requireMigration(await captureResetSourceProof(keySource(p), connection, signal) === intent.sourceProof,
        'reset-source-changed')
      checkpoint = await captureDevResetCheckpoint(keySource(p), connection, path.join(work, 'checkpoint'), signal, process.platform === 'win32')
    } finally { connection.close() }
    const candidate = await prepareResetCandidate(work, p.roots, env, signal, id,
      process.platform === 'win32' ? verifyWindowsResetDirectory : undefined)
    await publishControl(p, PREPARED, JSON.stringify({
      id, sourceProof: intent.sourceProof, checkpoint, candidateSeal: candidate.seal,
      nextPairing: candidate.pairing.id, nextHistory: candidate.historyId,
      ...(process.platform === 'win32' ? { nextMasterKey: windowsResetMasterKeyFingerprint(
        servingMasterKeySource(candidate, env), candidate.data) } : {}),
    } satisfies Prepared))
    await interrupt?.('checkpoint')
    return { root: candidate.root, seal: candidate.seal, owner: intent.owner, session: intent.session,
      expiresAt: intent.expiresAt, sourceProof: intent.sourceProof,
      verifyCheckpoint: () => verifyDevResetCheckpointSeal(path.join(work, 'checkpoint'), checkpoint.seal, signal, process.platform === 'win32') }
  }
  if (process.platform !== 'win32') return applyPreparedReset({ roots: p.roots, workspace: p.work, signal }, env, prepare, lease, interrupt)

  // Keep the original pair unchanged. Only one SQLite row is committed;
  // no Windows directory rename or POSIX directory fsync is assumed.
  await verifyActivePaths(p, true)
  requireMigration(!await controlCommitted(p), 'cutover-control-already-used')
  const old = await acquireInstanceWriterOwnership(p.roots.vault, p.roots.data, { refuseExisting: true })
  try {
    const prepared = await prepare(p.work)
    await syncWindowsResetFiles(prepared.root, signal)
    await prepared.verifyCheckpoint()
    const selected = { vault: path.join(prepared.root, 'vault'), data: path.join(prepared.root, 'data') }
    const result = await verifyResetCandidate(selected, prepared.seal, env, signal)
    const db = new Database(dbAt(p), { fileMustExist: true, readonly: true })
    try {
      db.pragma('trusted_schema = OFF')
      const owner = findSessionById(db, intent.session)
      requireMigration(Date.now() < intent.expiresAt && owner.status === 'valid' && owner.user?.id === intent.owner
        && await captureResetSourceProof(keySource(p), db, signal) === intent.sourceProof, 'reset-source-changed')
    } finally { db.close() }
    signal.throwIfAborted()
    await selectWindowsResetGeneration(p.root, p.control, id)
    await interrupt?.('committed')
    return result
  } finally { requireMigration(await old.release(), 'cutover-target-release-failed') }
}

/** Never replay an intent merely because it exists. Only the existing durable
 * cutover journal can trigger recovery; a pre-journal crash keeps the old pair. */
export async function recoverDevelopmentProfile(p: DevelopmentResetProfile, lease: VaultWriterOwnership,
  interrupt?: (point: string) => Promise<void>): Promise<{ setupToken?: string; result?: BrowserResetOutcome }> {
  await assertActiveVaultWriterOwnership(lease, p.control)
  const intent = await readIntent(p)
  let outcome: BrowserResetOutcome['outcome'] = 'failed'
  if (await controlCommitted(p)) {
    requireMigration(intent, 'dev-reset-intent-invalid')
    const prepared = await readPrepared(p, intent)
    await verifyDevResetCheckpointSeal(path.join(p.work, intent.id, 'checkpoint'), prepared.checkpoint.seal,
      AbortSignal.timeout(120_000), process.platform === 'win32')
    const windows = process.platform === 'win32'
    const selected = windows ? await readWindowsResetSelection(p.root, p.control) : undefined
    if (windows || await recoverConfiguredCutover(p.control, p.roots, interrupt, true) === 'committed') {
      if (selected) {
        requireMigration(selected.id === intent.id, 'dev-reset-intent-invalid')
        p.roots = selected.roots
        await verifyActivePaths(p, true)
      }
      const env = await intentSetupEnv(p, intent)
      requireMigration(intent.setupProof === resetSetupProof(env, intent.id), 'dev-reset-setup-token-mismatch')
      if (windows) {
        requireMigration(prepared.nextMasterKey, 'dev-reset-checkpoint-invalid')
        windowsResetMasterKeyFingerprint(servingMasterKeySource(p.roots, env), p.roots.data, prepared.nextMasterKey)
        // The complete pre-start candidate bytes must still match after
        // selector commit. Later application writes legitimately alter them.
        const boot = await readControl(p, FIRST_BOOT, 64)
        if (boot === null) {
          await verifyResetCandidate(p.roots, prepared.candidateSeal, env, AbortSignal.timeout(120_000))
          await publishControl(p, FIRST_BOOT, intent.id)
        } else requireMigration(boot === intent.id, 'dev-reset-windows-state-invalid')
      }
      await checkActive(p, env.NUVYN_SETUP_TOKEN, { pairing: prepared.nextPairing, history: prepared.nextHistory })
      return { setupToken: env.NUVYN_SETUP_TOKEN, result: { id: intent.id, outcome: 'reset', browser: intent.handoff === 'browser' } }
    }
    outcome = 'rolled-back'
  }
  // Verify the resolved rollback/current roots before launching Vite, also
  // when an intent was published but no replacement began.
  await checkActive(p, p.env.NUVYN_SETUP_TOKEN, intent ? { pairing: intent.previousPairing, history: intent.previousHistory } : undefined)
  await verifyActivePaths(p)
  return { setupToken: p.env.NUVYN_SETUP_TOKEN, ...(intent ? { result: { id: intent.id, outcome, browser: intent.handoff === 'browser' } } : {}) }
}

async function checkActive(p: DevelopmentResetProfile, token?: string, expected?: { pairing: string; history: string }) {
  await Promise.all(Object.values(p.roots).map(dir =>
    process.platform === 'win32' ? verifyWindowsResetDirectory(dir) : privateDirectory(dir)))
  const stat = await lstat(dbAt(p)).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) {
    requireMigration(!expected && (await readdir(p.roots.data)).length === 0 && (await readdir(p.roots.vault)).length === 0,
      'dev-reset-active-storage-incomplete')
    return
  }
  requireMigration(stat.isFile() && stat.nlink === 1 && await realpath(dbAt(p)) === dbAt(p), 'dev-reset-active-storage-invalid')
  const db = new Database(dbAt(p), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    checkDatabase(db)
    const active = await inspectStoragePairing(db, p.roots.vault)
    requireMigration(active.state === 'paired', 'storage-pairing-required')
    if (expected) requireMigration(active.identity?.id === expected.pairing
      && await readExistingNuvynVaultId(p.roots.vault) === expected.history, 'dev-reset-active-storage-identity-mismatch')
    // If this was an interrupted reset, validate the explicit binding and
    // never create or print a fallback Setup capability in the supervisor.
    if (token) requireMigration(!createBootstrapState({ db, explicitToken: token }).hasGeneratedFallback(),
      'dev-reset-setup-token-mismatch')
  } finally { db.close() }
}
