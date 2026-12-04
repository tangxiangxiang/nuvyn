import { promises as fs } from 'node:fs'
import Database from 'better-sqlite3'
import { applyMigrations } from '../../db.js'
import { planNoteBundle } from '../../noteBundlePlan.js'
import { executeNoteBundle } from '../../noteImportTransaction.js'
import { __setNoteBundleTestHook } from '../../noteBundleTransaction.js'
import { withVaultStructureLock } from '../../documentWriteLock.js'
import { withVaultMutation } from '../../vaultMutation.js'
import { readyAndWait } from './crash-child-ready.js'

async function main() {
  const root = process.env.NUVYN_IMPORT_VAULT!
  const db = new Database(process.env.NUVYN_IMPORT_DB!)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
  const point = process.env.NUVYN_IMPORT_CRASH_POINT!
  const zip = await fs.readFile(process.env.NUVYN_IMPORT_ZIP!)
  const plan = await planNoteBundle(root, db, 'inbox', 'keep-both', zip, 'crash-test', [], new AbortController().signal)
  __setNoteBundleTestHook(async (phase, file) => {
    if (phase === 'staging' && point === 'bundle-binary-partial' && file?.path.endsWith('.png')) {
      await fs.appendFile(file.stage!, file.bytes.subarray(0, 5))
      await readyAndWait(point)
    }
    if (phase === 'published' && point === 'bundle-nested-published' && file?.path.endsWith('/chapters/child.md')) {
      await readyAndWait(point)
    }
    if (phase === 'before-metadata' && point === 'bundle-before-metadata') await readyAndWait(point)
  })
  await withVaultMutation(root, () => withVaultStructureLock(
    () => executeNoteBundle(root, db, plan, 'test-bundle-token', 1, Date.now() + 30_000),
  ))
  throw Error('Bundle crash fixture did not reach ' + point)
}

main().catch(error => { console.error(error); process.exitCode = 1 })
