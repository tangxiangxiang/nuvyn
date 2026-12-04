import Database from 'better-sqlite3'
import { applyMigrations } from '../../db.js'
import { planNoteImport } from '../../noteImportPlan.js'
import { executeNoteImport, __setNoteImportHookForTesting } from '../../noteImportTransaction.js'
import { withVaultStructureLock } from '../../documentWriteLock.js'
import { withVaultMutation } from '../../vaultMutation.js'
import { readyAndWait } from './crash-child-ready.js'

async function main() {
  const root = process.env.NUVYN_IMPORT_VAULT!
  const db = new Database(process.env.NUVYN_IMPORT_DB!)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
  const plan = await planNoteImport(root, db, 'inbox', 'keep-both', [
    { name: 'first.md', bytes: Buffer.from('First import') },
    { name: 'second.md', bytes: Buffer.from('Second import') },
  ])
  __setNoteImportHookForTesting(async (stage, index) => {
    if (stage === 'after-publish' && index === 0) await readyAndWait('import-published')
  })
  await withVaultMutation(root, () => withVaultStructureLock(
    () => executeNoteImport(root, db, plan, 'test-import-token', 1, Date.now() + 30_000),
  ))
  throw new Error('Expected the import process to be killed after publication')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
