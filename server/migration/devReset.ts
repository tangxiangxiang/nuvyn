import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { createBootstrapState } from '../auth/bootstrap.js'
import { findSessionByRawToken } from '../auth/session.js'
import type { AuthService } from '../auth/service.js'
import type { DevResetCredentials } from '../devSupervisorLifecycle.js'
import { readExistingNuvynVaultId } from '../history/git.js'
import { readCanonicalEnv } from '../env.js'
import { servingMasterKeySource } from '../storageLayout.js'
import { assertActiveVaultWriterOwnership, type VaultWriterOwnership } from '../vaultWriterOwnership.js'
import { applyPreparedReset, checkBrowserRestorePaths } from './cutover.js'
import { cutoverJournalExists, publishRestoreRecord, readRestoreRecord } from './cutoverJournal.js'
import { recoverConfiguredCutover } from './cutoverRuntime.js'
import { checkDatabase, DB_NAME } from './database.js'
import { captureDevResetCheckpoint, verifyDevResetCheckpointSeal } from './devResetCheckpoint.js'
import { requireMigration } from './errors.js'
import { separateRoots } from './inventory.js'
import { inspectStoragePairing } from './pairing.js'
import { prepareResetCandidate, requireResetSetupToken } from './resetCandidate.js'
import { resetSetupProof } from './resetConfirmation.js'
import { captureResetSourceProof } from './resetSourceProof.js'
import { instanceWriteBarrier } from './barrier.js'

export const DEV_RESET_ROOT = 'NUVYN_DEV_RESET_ROOT'
export const DEV_RESET_SETUP = 'NUVYN_DEV_RESET_SETUP_TOKEN'
export const DEV_RESET_NONCE = 'NUVYN_DEV_SUPERVISOR_NONCE'
const INTENT = 'development-reset-intent.json'
const PREPARED = 'development-reset-checkpoint.json'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/
const ttl = 15 * 60_000

type Roots = { vault: string; data: string }
export type DevelopmentResetProfile = { root: string; project: string; roots: Roots; control: string; work: string; env: NodeJS.ProcessEnv }
type Intent = { version: 1; id: string; project: string; root: string; supervisor: string; expiresAt: number;
  owner: number; session: number; sourceProof: string; setupProof: string; previousPairing: string; previousHistory: string }
type Prepared = { id: string; sourceProof: string; checkpoint: { seal: string; database: string; pairing: string; history: string }; candidateSeal: string; nextPairing: string; nextHistory: string }

async function privateDirectory(dir: string) {
  const st = await lstat(dir)
  requireMigration(st.isDirectory() && st.uid === process.getuid?.() && (st.mode & 0o077) === 0
    && await realpath(dir) === dir, 'dev-reset-profile-not-private')
}

/** Explicit local opt-in only. No server request supplies paths, and the
 * project tree cannot be selected, even through a symlink or mount alias. */
export async function resolveDevelopmentResetProfile(env: NodeJS.ProcessEnv, project: string): Promise<DevelopmentResetProfile | undefined> {
  const root = readCanonicalEnv(env, DEV_RESET_ROOT)
  if (!root) return
  requireMigration(process.platform === 'linux' && !!process.getuid?.(), 'dev-reset-platform-unverified')
  requireMigration(root === path.resolve(root) && path.dirname(root) !== root && await realpath(project) === project,
    'dev-reset-profile-invalid')
  separateRoots(root, project)
  requireMigration(!readCanonicalEnv(env, 'NUVYN_STORAGE_LAYOUT')
    || readCanonicalEnv(env, 'NUVYN_STORAGE_LAYOUT') === 'legacy', 'dev-reset-profile-invalid')
  const roots = { vault: path.join(root, 'vault'), data: path.join(root, 'data') }
  const control = path.join(root, 'control')
  const work = path.join(root, 'work')
  requireMigration(readCanonicalEnv(env, 'VAULT_DIR') === roots.vault
    && readCanonicalEnv(env, 'NUVYN_E2E_DB_PATH') === path.join(roots.data, DB_NAME)
    && readCanonicalEnv(env, 'NUVYN_MIGRATION_WORK_DIR') === work, 'dev-reset-profile-binding-mismatch')
  const configuredControl = readCanonicalEnv(env, 'NUVYN_MIGRATION_RESTORE_CONTROL_DIR')
  requireMigration(!configuredControl || configuredControl === control, 'dev-reset-profile-binding-mismatch')
  await Promise.all([root, control, work].map(privateDirectory))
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
const authoritativeEnv = (p: DevelopmentResetProfile) => ({ ...setupEnv(p), NUVYN_MIGRATION_RESTORE_CONTROL_DIR: p.control })

async function readIntent(p: DevelopmentResetProfile): Promise<Intent | null> {
  const raw = await readRestoreRecord(p.control, INTENT, 8192)
  if (!raw) return null
  const value = JSON.parse(raw) as Intent
  requireMigration(value && value.version === 1 && Object.keys(value).length === 12
    && value.project === p.project && value.root === p.root && uuid.test(value.id) && uuid.test(value.supervisor)
    && Number.isSafeInteger(value.expiresAt) && Number.isSafeInteger(value.owner) && value.owner > 0
    && Number.isSafeInteger(value.session) && value.session > 0
    && digest.test(value.sourceProof) && digest.test(value.setupProof)
    && uuid.test(value.previousPairing) && uuid.test(value.previousHistory), 'dev-reset-intent-invalid')
  return value
}

async function readPrepared(p: DevelopmentResetProfile, intent: Intent): Promise<Prepared> {
  const raw = await readRestoreRecord(p.control, PREPARED, 8192)
  requireMigration(raw, 'dev-reset-checkpoint-unavailable')
  const prepared = JSON.parse(raw) as Prepared
  requireMigration(prepared?.id === intent.id && Object.keys(prepared).length === 6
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
  auth: AuthService, input: DevResetCredentials, signal: AbortSignal) {
  requireMigration(uuid.test(supervisor), 'dev-reset-profile-binding-mismatch')
  requireMigration(input.confirmation === 'RESET' && input.externalWritersPaused === true, 'reset-confirmation-invalid')
  requireMigration(!await readIntent(p) && !await cutoverJournalExists(p.control), 'cutover-control-already-used')
  const newToken = requireResetSetupToken(setupEnv(p))
  requireMigration(newToken !== readCanonicalEnv(p.env, 'NUVYN_SETUP_TOKEN'), 'dev-reset-setup-token-must-rotate')
  const session = findSessionByRawToken(db, input.sessionToken)
  requireMigration(session.status === 'valid' && session.user && session.session, 'auth-session-required')
  const { user, session: sessionRow } = session
  const id = randomUUID()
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
    requireMigration(!await readIntent(p) && !await cutoverJournalExists(p.control), 'cutover-control-already-used')
    const record: Intent = { version: 1, id, project: p.project, root: p.root, supervisor,
      expiresAt: Date.now() + ttl, owner: user.id, session: sessionRow.id, sourceProof, setupProof: resetSetupProof(setupEnv(p), id),
      previousPairing, previousHistory }
    await publishRestoreRecord(p.control, INTENT, JSON.stringify(record))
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
  requireMigration(intent && intent.id === id && intent.supervisor === supervisor && intent.expiresAt > Date.now()
    && intent.setupProof === resetSetupProof(setupEnv(p), id), 'dev-reset-intent-invalid')
  const env = authoritativeEnv(p)
  return applyPreparedReset({ roots: p.roots, workspace: p.work, signal }, env, async workspace => {
    const work = path.join(workspace, intent.id)
    await mkdir(work, { mode: 0o700 })
    const connection = new Database(dbAt(p), { fileMustExist: true, readonly: true })
    let checkpoint: Prepared['checkpoint']
    try {
      connection.pragma('trusted_schema = OFF')
      requireMigration(await captureResetSourceProof(keySource(p), connection, signal) === intent.sourceProof,
        'reset-source-changed')
      checkpoint = await captureDevResetCheckpoint(keySource(p), connection, path.join(work, 'checkpoint'), signal)
    } finally { connection.close() }
    const candidate = await prepareResetCandidate(work, p.roots, env, signal, id)
    await publishRestoreRecord(p.control, PREPARED, JSON.stringify({
      id, sourceProof: intent.sourceProof, checkpoint, candidateSeal: candidate.seal,
      nextPairing: candidate.pairing.id, nextHistory: candidate.historyId,
    } satisfies Prepared))
    await interrupt?.('checkpoint')
    return { root: candidate.root, seal: candidate.seal, owner: intent.owner, session: intent.session,
      expiresAt: intent.expiresAt, sourceProof: intent.sourceProof,
      verifyCheckpoint: () => verifyDevResetCheckpointSeal(path.join(work, 'checkpoint'), checkpoint.seal, signal) }
  }, lease, interrupt)
}

/** Never replay an intent merely because it exists. Only the existing durable
 * cutover journal can trigger recovery; a pre-journal crash keeps the old pair. */
export async function recoverDevelopmentProfile(p: DevelopmentResetProfile, lease: VaultWriterOwnership,
  interrupt?: (point: string) => Promise<void>) {
  await assertActiveVaultWriterOwnership(lease, p.control)
  const intent = await readIntent(p)
  if (await cutoverJournalExists(p.control)) {
    requireMigration(intent, 'dev-reset-intent-invalid')
    const prepared = await readPrepared(p, intent)
    await verifyDevResetCheckpointSeal(path.join(p.work, intent.id, 'checkpoint'), prepared.checkpoint.seal,
      AbortSignal.timeout(120_000))
    if (await recoverConfiguredCutover(p.control, p.roots, interrupt) === 'committed') {
      requireMigration(intent.setupProof === resetSetupProof(setupEnv(p), intent.id), 'dev-reset-setup-token-mismatch')
      await checkActive(p, setupEnv(p).NUVYN_SETUP_TOKEN, { pairing: prepared.nextPairing, history: prepared.nextHistory })
      return setupEnv(p).NUVYN_SETUP_TOKEN
    }
  }
  // Verify the resolved rollback/current roots before launching Vite, also
  // when an intent was published but no replacement began.
  await checkActive(p, p.env.NUVYN_SETUP_TOKEN, intent ? { pairing: intent.previousPairing, history: intent.previousHistory } : undefined)
  await checkBrowserRestorePaths(p.roots, p.work, authoritativeEnv(p))
  return p.env.NUVYN_SETUP_TOKEN
}

async function checkActive(p: DevelopmentResetProfile, token?: string, expected?: { pairing: string; history: string }) {
  await Promise.all(Object.values(p.roots).map(privateDirectory))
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
