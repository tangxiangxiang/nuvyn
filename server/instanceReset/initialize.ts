import { randomUUID } from 'node:crypto'
import { link, lstat, open, readdir, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { applyMigrations } from '../db.js'
import { createBootstrapState, RESET_SETUP_BINDING, resetBootstrapDigest } from '../auth/bootstrap.js'
import { INSTANCE_GENERATION_SETTING } from '../auth/instanceGeneration.js'
import { ensureRepo } from '../history/repo.js'
import { readExistingNuvynVaultId } from '../history/git.js'
import { ensureInitialFolders } from '../seed.js'
import { resolveOrCreateMasterKey } from '../ai/settings.js'
import { NUVYN_MASTER_KEY_FILE_NAME } from '../technicalNamespace.js'
import { captureSourceMasterKey } from '../migration/sourceMasterKey.js'
import { DB_NAME, checkDatabase } from '../migration/database.js'
import { requireMigration } from '../migration/errors.js'
import { enrollStoragePairing, inspectStoragePairing, recoverStoragePairing } from '../migration/pairing.js'

type Initialize = {
  id: string
  vault: string
  data: string
  control: string
  token: string
  previous: { pairing: string; history: string | null; instance: string }
  /** Flush the application directory on supported platforms. */
  sync: (directory: string) => Promise<void>
}

const binding = (job: Initialize) => job.id + ':' + resetBootstrapDigest(job.id, job.token)
const stat = (filename: string) => lstat(filename, { bigint: true }).catch(error => {
  if (error.code === 'ENOENT') return null
  throw error
})
const sameFile = (a: NonNullable<Awaited<ReturnType<typeof stat>>>, b: NonNullable<Awaited<ReturnType<typeof stat>>>) =>
  a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs

/** Create only the empty SQLite file, not a second instance or Vault. The
 * private temp file permits atomic first publication after schema install. */
async function publishEmptyDatabase(job: Initialize, filename: string) {
  const staged = path.join(job.control, 'reset-db-' + job.id + '-' + randomUUID())
  const source = new Database(':memory:')
  let bytes: Buffer
  try {
    source.pragma('foreign_keys = ON')
    applyMigrations(source)
    const setting = source.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    setting.run(RESET_SETUP_BINDING, binding(job))
    setting.run(INSTANCE_GENERATION_SETTING, randomUUID())
    checkDatabase(source)
    bytes = source.serialize()
  } finally { source.close() }
  const handle = await open(staged, 'wx', 0o600)
  try { await handle.writeFile(bytes); await handle.sync() }
  finally { bytes.fill(0); await handle.close() }
  await link(staged, filename)
  await job.sync(job.data)
  await unlink(staged)
  await job.sync(job.control)
}

/** Only called during the persisted Initializing phase, under both writer
 * leases. A file that was not created by this exact intent is never adopted. */
export async function initializeOriginalResetPaths(job: Initialize) {
  requireMigration(job.token.length >= 32 && /^[a-f0-9-]{36}$/.test(job.id), 'reset-intent-invalid')
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_TEMPLATE_DIR']) {
    requireMigration(!process.env[key], 'reset-unsafe-git-environment')
  }
  for (const dir of [job.control, job.vault, job.data]) requireMigration(await realpath(dir) === dir, 'reset-storage-unsafe-path')
  const filename = path.join(job.data, DB_NAME)
  if (!await stat(filename)) await publishEmptyDatabase(job, filename)
  const current = await stat(filename)
  requireMigration(current && current.isFile() && await realpath(filename) === filename, 'reset-initialization-db-invalid')
  if (current.nlink > 1n) {
    const leftovers = (await readdir(job.control)).filter(name => name.startsWith('reset-db-' + job.id + '-'))
    const matching: string[] = []
    for (const leaf of leftovers) {
      const file = path.join(job.control, leaf)
      const candidate = await stat(file)
      if (candidate && sameFile(current, candidate)) matching.push(file)
    }
    requireMigration(current.nlink === 2n && matching.length === 1, 'reset-initialization-db-invalid')
    await unlink(matching[0]!)
    await job.sync(job.control)
  }
  const db = new Database(filename, { fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    db.pragma('foreign_keys = ON')
    db.pragma('synchronous = EXTRA')
    verifyEmpty(db, job)
    await recoverStoragePairing(db, job.vault, job.data)
    const paired = await inspectStoragePairing(db, job.vault)
    if (paired.state === 'unpaired') await enrollStoragePairing(db, job.vault, job.data, 'new-instance')
    else requireMigration(paired.state === 'paired' && paired.identity?.origin === 'new-instance'
      && paired.identity.id !== job.previous.pairing, 'reset-initialization-pairing-invalid')
    await ensureInitialFolders(job.vault)
    await ensureRepo(job.vault)
    resolveOrCreateMasterKey(db, {}, path.join(job.data, NUVYN_MASTER_KEY_FILE_NAME)).fill(0)
  } finally { db.close() }
  await job.sync(job.vault)
  await job.sync(job.data)
}

function verifyEmpty(db: Database.Database, job: Initialize) {
  checkDatabase(db)
  requireMigration(db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(RESET_SETUP_BINDING) === binding(job),
    'reset-initialization-db-invalid')
  for (const table of ['users', 'auth_instance', 'auth_sessions', 'documents', 'diary_days', 'diary_events',
    'diary_tasks', 'ledger_accounts', 'ledger_transactions', 'boards', 'board_materials', 'assets', 'note_image_identity', 'vault_attachment_identities',
    'projects', 'project_references', 'note_recent_access']) {
    requireMigration(!db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get(), 'reset-initialization-db-not-empty')
  }
  const instance = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(INSTANCE_GENERATION_SETTING)
  requireMigration(typeof instance === 'string' && instance !== job.previous.instance, 'reset-initialization-db-invalid')
  const bootstrap = createBootstrapState({ db, explicitToken: job.token })
  requireMigration(bootstrap.setupRequired && bootstrap.verify(job.token) && !bootstrap.hasGeneratedFallback(),
    'reset-initialization-setup-invalid')
  return instance
}

export async function verifyFreshResetPaths(job: Initialize) {
  const db = new Database(path.join(job.data, DB_NAME), { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    const instance = verifyEmpty(db, job)
    const pairing = await inspectStoragePairing(db, job.vault)
    const history = await readExistingNuvynVaultId(job.vault)
    requireMigration(pairing.state === 'paired' && pairing.identity?.origin === 'new-instance'
      && pairing.identity.id !== job.previous.pairing && history && history !== job.previous.history,
      'reset-initialization-identity-invalid')
    const key = captureSourceMasterKey({}, job.data)
    try {
      requireMigration(key.key, 'reset-initialization-key-invalid')
      key.assertUnchanged()
    } finally { key.key?.fill(0) }
    return { instance, pairing: pairing.identity.id, history }
  } finally { db.close() }
}
