import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { createBootstrapState, RESET_SETUP_BINDING, resetBootstrapDigest } from '../server/auth/bootstrap.js'
import { deriveResetCapability } from '../server/instanceReset/control.js'
import { readResetJournal } from '../server/instanceReset/journal.js'
import { resetControlPath } from '../server/instanceReset/paths.js'
import { DB_NAME } from '../server/migration/database.js'
import { requireMigration } from '../server/migration/errors.js'

/** Local operator only. Never rotate the binding or expose this through HTTP. */
export async function pendingResetSetup(data: string) {
  const control = resetControlPath(data)
  const filename = path.join(data, DB_NAME)
  requireMigration(await realpath(filename) === filename, 'reset-storage-unsafe-path')
  const row = await readResetJournal(control)
  requireMigration(row?.phase === 'completed', 'reset-setup-unavailable')
  const token = await deriveResetCapability(control, row.id, 'setup')
  const db = new Database(filename, { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    const binding = db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(RESET_SETUP_BINDING)
    requireMigration(binding === row.id + ':' + resetBootstrapDigest(row.id, token)
      && createBootstrapState({ db, explicitToken: token }).verify(token), 'reset-setup-unavailable')
    return token
  } finally { db.close() }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    requireMigration(process.stdin.isTTY && process.stdout.isTTY && process.argv.length === 2, 'interactive-terminal-required')
    const data = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data')
    const token = await pendingResetSetup(data)
    process.stdout.write('Private setup token (valid until Owner creation): ' + token + '\n')
  } catch {
    console.error('Use an interactive local terminal with a completed reset awaiting Owner setup in the default data directory.')
    process.exitCode = 1
  }
}
