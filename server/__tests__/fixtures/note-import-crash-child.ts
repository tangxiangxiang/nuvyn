import { __setAtomicWriteTestHooksForTesting } from '../../atomicTextWrite.js'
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
  const point = process.env.NUVYN_IMPORT_CRASH_POINT ?? 'import-published'
  __setAtomicWriteTestHooksForTesting({
    async duringImportStaging(stage, temporaryPath, handle) {
      if (!temporaryPath.endsWith('-0')) return
      if ((stage === 'before-ownership' && point === 'import-unproven')
        || (stage === 'before-write' && point === 'import-empty')
        || (stage === 'before-sync' && point === 'import-unsynced')) await readyAndWait(point)
      if (stage === 'before-write' && point === 'import-partial') {
        const written = await handle.write(Buffer.from('First'))
        if (written.bytesWritten !== 5) throw new Error('Incomplete fixture write')
        await readyAndWait(point)
      }
    },
    async afterCreateCommitBeforeCleanup(targetPath) {
      if (point === 'import-linked' && targetPath.endsWith('first.md')) await readyAndWait(point)
    },
  })
  __setNoteImportHookForTesting(async (stage, index) => {
    if (index !== 0) return
    if ((stage === 'after-plan' && point === 'import-planned')
      || (stage === 'before-prepared-checkpoint' && point === 'import-synced')
      || (stage === 'after-prepared' && point === 'import-prepared')
      || (stage === 'after-publish' && point === 'import-published')) await readyAndWait(point)
  })
  await withVaultMutation(root, () => withVaultStructureLock(
    () => executeNoteImport(root, db, plan, 'test-import-token', 1, Date.now() + 30_000),
  ))
  throw new Error('Expected the import process to be killed at ' + point)
}

main().catch(error => { console.error(error); process.exitCode = 1 })
