import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { PROTECTED_ROOTS } from '../../shared/archiveProtocol.js'
import { resolveExistingMasterKey, resolveOrCreateMasterKey } from '../ai/settings.js'
import { createBootstrapState, MIN_EXPLICIT_BOOTSTRAP_TOKEN_BYTES, RESET_SETUP_BINDING, resetBootstrapDigest } from '../auth/bootstrap.js'
import { INSTANCE_GENERATION_SETTING } from '../auth/instanceGeneration.js'
import { openApplicationDatabase } from '../db.js'
import { readCanonicalEnv } from '../env.js'
import { readExistingNuvynVaultId, run } from '../history/git.js'
import { ensureRepo } from '../history/repo.js'
import { ensureInitialFolders } from '../seed.js'
import { NUVYN_MASTER_KEY_FILE_NAME } from '../technicalNamespace.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { checkDatabase, DB_NAME } from './database.js'
import { requireMigration } from './errors.js'
import { assertSameScan, copyOrHash, scan, separateRoots } from './inventory.js'
import { inspectStoragePairing, prepareStoragePairingForStartup } from './pairing.js'

export function requireResetSetupToken(env: NodeJS.ProcessEnv): string {
  const token = readCanonicalEnv(env, 'NUVYN_SETUP_TOKEN')
  requireMigration(token && Buffer.byteLength(token, 'utf8') >= MIN_EXPLICIT_BOOTSTRAP_TOKEN_BYTES,
    'reset-setup-token-required')
  return token
}

/** Provision an empty generation under a newly reserved private workspace.
 * This does not operate on the running instance or authorize a cutover. */
export async function prepareResetCandidate(
  job: string, live: { vault: string; data: string }, env: NodeJS.ProcessEnv, signal: AbortSignal, resetId?: string, verifyPrivateWorkspace?: (root: string) => Promise<void>,
) {
  const setupToken = requireResetSetupToken(env)
  // The standard History initializer runs Git in the candidate's cwd.
  // Refuse operator overrides that could redirect it to an existing repository.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_TEMPLATE_DIR']) {
    requireMigration(!process.env[key], 'reset-unsafe-git-environment')
  }
  const root = await realpath(job)
  const stat = await lstat(job)
  requireMigration(root === job && stat.isDirectory(), 'reset-workspace-invalid')
  if (verifyPrivateWorkspace && process.platform === 'win32') await verifyPrivateWorkspace(root)
  else requireMigration(process.getuid?.() === stat.uid && (stat.mode & 0o077) === 0, 'reset-workspace-invalid')
  for (const active of [live.vault, live.data]) separateRoots(root, await realpath(active))
  const keyFile = readCanonicalEnv(env, 'NUVYN_MASTER_KEY_FILE')
  if (keyFile) {
    const resolvedKey = await realpath(keyFile)
    for (const dir of [root, live.vault, live.data]) separateRoots(await realpath(dir), resolvedKey)
  }

  signal.throwIfAborted()
  const candidate = path.join(root, 'reset-candidate')
  await mkdir(candidate, { mode: 0o700 })
  const vault = path.join(candidate, 'vault')
  const data = path.join(candidate, 'data')
  const filename = path.join(data, DB_NAME)
  await mkdir(vault, { mode: 0o700 })
  await mkdir(data, { mode: 0o700 })
  const lease = await acquireInstanceWriterOwnership(vault, data, { refuseExisting: true })
  let database: Database.Database | undefined
  try {
    await prepareStoragePairingForStartup(vault, data, filename, () => {
      database = openApplicationDatabase(filename)
      return database
    })
    requireMigration(database, 'reset-candidate-invalid')
    if (resetId) {
      const put = database.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
      put.run(RESET_SETUP_BINDING, resetId + ':' + resetBootstrapDigest(resetId, setupToken))
      put.run(INSTANCE_GENERATION_SETTING, randomUUID())
    }
    await ensureInitialFolders(vault)
    await ensureRepo(vault)
    resolveOrCreateMasterKey(database, env, path.join(data, NUVYN_MASTER_KEY_FILE_NAME)).fill(0)
  } finally {
    try { database?.close() }
    finally { requireMigration(await lease.release(), 'reset-candidate-writer-release-failed') }
  }

  signal.throwIfAborted()
  const identity = await readResetCandidate({ vault, data }, setupToken, signal)
  return { root: candidate, vault, data, ...identity, seal: await resetCandidateSeal({ vault, data }, env, signal) }
}

async function readResetCandidate(roots: { vault: string; data: string }, setupToken: string, signal: AbortSignal) {
  const { vault, data } = roots
  const db = new Database(path.join(data, DB_NAME), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    const schemaVersion = checkDatabase(db)
    const pairing = await inspectStoragePairing(db, vault)
    const historyId = await readExistingNuvynVaultId(vault)
    requireMigration(pairing.state === 'paired' && pairing.identity?.origin === 'new-instance' && historyId,
      'reset-candidate-invalid')
    requireMigration(!db.prepare('SELECT 1 FROM users LIMIT 1').get()
      && !db.prepare('SELECT 1 FROM auth_sessions LIMIT 1').get(), 'reset-candidate-invalid')
    const bootstrap = createBootstrapState({ db, explicitToken: setupToken })
    requireMigration(bootstrap.setupRequired && bootstrap.verify(setupToken) && !bootstrap.hasGeneratedFallback(),
      'reset-candidate-invalid')
    for (const folder of PROTECTED_ROOTS) {
      const dir = path.join(vault, folder)
      requireMigration((await lstat(dir)).isDirectory() && (await readdir(dir)).length === 0, 'reset-candidate-invalid')
    }
    const refs = await run(vault, ['for-each-ref', '--format=%(refname)'], { signal })
    requireMigration(refs.status === 0 && !refs.stdout.trim(), 'reset-candidate-invalid')
    return { schemaVersion, pairing: pairing.identity, historyId }
  } finally { db.close() }
}


async function resetCandidateSeal(
  roots: { vault: string; data: string }, env: NodeJS.ProcessEnv, signal: AbortSignal,
): Promise<string> {
  const digest = createHash('sha256')
  for (const [name, root] of [['vault', roots.vault], ['data', roots.data]] as const) {
    const nodes = await scan(root, () => 'keep', signal)
    digest.update(JSON.stringify(name))
    for (const node of nodes) {
      signal.throwIfAborted()
      const entry = node.kind === 'file' ? await copyOrHash(root, node, signal) : { name: node.name, kind: node.kind }
      digest.update(JSON.stringify(entry))
    }
    assertSameScan(nodes, await scan(root, () => 'keep', signal))
  }
  const key = resolveExistingMasterKey(env, path.join(roots.data, NUVYN_MASTER_KEY_FILE_NAME))
  requireMigration(key, 'reset-candidate-invalid')
  try { digest.update(key) } finally { key.fill(0) }
  return digest.digest('hex')
}

/** Revalidate a candidate after copying to the same-volume incoming slots.
 * The expected seal must come from the original private preparation record,
 * never from the client or from the directory being revalidated. */
export async function verifyResetCandidate(
  roots: { vault: string; data: string }, seal: string, env: NodeJS.ProcessEnv, signal: AbortSignal,
) {
  const token = requireResetSetupToken(env)
  requireMigration(await resetCandidateSeal(roots, env, signal) === seal, 'reset-candidate-changed')
  return readResetCandidate(roots, token, signal)
}
