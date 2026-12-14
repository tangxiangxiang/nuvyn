import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, open, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { syncRestoreDirectory } from '../migration/cutoverJournal.js'
import { verifyResetControl } from './control.js'
import { requireMigration } from '../migration/errors.js'
import { resetPhases, type ResetPhase } from './forward.js'

const name = 'instance-reset.sqlite'
const applicationId = 0x4e565253
const limit = 40 * 1024 ** 2
const ddl = "CREATE TABLE reset (slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('authorized','deleting','initializing','verified','completed')), payload TEXT NOT NULL, digest TEXT NOT NULL) STRICT"
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const hash = (text: string) => createHash('sha256').update(text).digest('hex')

type State = { id: string; phase: ResetPhase; payload: string; digest: string }

const statIfPresent = (filename: string) => lstat(filename, { bigint: true }).catch(error => {
  if (error.code === 'ENOENT') return undefined
  throw error
})

/** A failed or canceled reset preparation can leave a directory without any
 * durable authorization. Inspect names only; never open an unverified journal. */
export async function inspectResetJournal(control: string) {
  const directory = await statIfPresent(control)
  if (!directory) return undefined
  requireMigration(directory.isDirectory() && await realpath(control) === control, 'reset-control-unverified')
  const filename = path.join(control, name)
  const info = await statIfPresent(filename)
  if (!info) {
    const sidecars = await Promise.all(['-journal', '-wal', '-shm'].map(suffix => statIfPresent(filename + suffix)))
    requireMigration(sidecars.every(sidecar => !sidecar), 'reset-journal-invalid')
  }
  return info
}

function configure(db: Database.Database) {
  db.pragma('trusted_schema = OFF')
  db.pragma('synchronous = EXTRA')
  requireMigration(db.pragma('journal_mode', { simple: true }) === 'delete', 'reset-journal-invalid')
}

/** All callers must hold the controller's writer lease. The real deletion
 * manifest stays outside both deletion inventories. No password/token here. */
export async function openResetJournal(control: string, create = false) {
  return accessJournal(control, create, false)
}

/** Operator inspection must never create a journal or acquire a write transaction. */
export async function readResetJournal(control: string) {
  const journal = await accessJournal(control, false, true)
  try { return journal?.read() }
  finally { journal?.close() }
}

async function accessJournal(control: string, create: boolean, readonly: boolean) {
  let info = await inspectResetJournal(control)
  if (!info && !create) return undefined
  await verifyResetControl(control)
  const filename = path.join(control, name)
  if (!info && create) {
    const stage = path.join(control, 'reset-journal-' + randomUUID())
    const placeholder = await open(stage, 'wx', 0o600)
    await placeholder.close()
    try {
      const init = new Database(stage, { fileMustExist: true })
      try {
        configure(init)
        init.transaction(() => {
          init.pragma('application_id = ' + applicationId)
          init.exec(ddl)
        })()
      } finally { init.close() }
      const handle = await open(stage, 'r+')
      try { await handle.sync() }
      finally { await handle.close() }
      await link(stage, filename)
      if (process.platform !== 'win32') await syncRestoreDirectory(control)
    } finally { await unlink(stage) }
    if (process.platform !== 'win32') await syncRestoreDirectory(control)
    info = await statIfPresent(filename)
  }
  if (!info) return undefined
  // An interruption after publishing and before unlink can leave the private
  // staging hard link. It is not part of a reset data inventory.
  requireMigration(info.isFile() && info.ino > 0n && info.size <= BigInt(limit * 3)
    && await realpath(filename) === filename, 'reset-journal-invalid')
  const db = new Database(filename, { fileMustExist: true, readonly })
  try {
    const actual = await lstat(filename, { bigint: true })
    requireMigration(actual.isFile() && actual.dev === info.dev && actual.ino === info.ino
      && actual.birthtimeNs === info.birthtimeNs, 'reset-journal-invalid')
    configure(db)
    requireMigration(db.pragma('application_id', { simple: true }) === applicationId
      && db.pragma('quick_check', { simple: true }) === 'ok'
      && JSON.stringify(db.prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").raw().all())
        === JSON.stringify([['reset', ddl]]), 'reset-journal-invalid')

    const read = () => {
      const row = db.prepare('SELECT id, phase, payload, digest FROM reset WHERE slot=1').get() as State | undefined
      if (!row) return undefined
      requireMigration(uuid.test(row.id) && resetPhases.includes(row.phase)
        && Buffer.byteLength(row.payload) <= limit && hash(row.payload) === row.digest, 'reset-journal-invalid')
      return row
    }
    return {
      read,
      begin(id: string, payload: string) {
        requireMigration(uuid.test(id) && Buffer.byteLength(payload) > 0 && Buffer.byteLength(payload) <= limit, 'reset-intent-invalid')
        db.transaction(() => {
          const prior = read()
          requireMigration(!prior || prior.id !== id && prior.phase === 'completed', 'reset-in-progress')
          db.prepare("INSERT INTO reset VALUES (1,?,'authorized',?,?) ON CONFLICT(slot) DO UPDATE SET id=excluded.id, phase=excluded.phase, payload=excluded.payload, digest=excluded.digest")
            .run(id, payload, hash(payload))
        })()
      },
      sealPlan(expected: Pick<State, 'id' | 'phase' | 'digest'>, payload: string) {
        requireMigration(expected.phase === 'authorized' && Buffer.byteLength(payload) > 0
          && Buffer.byteLength(payload) <= limit, 'reset-intent-invalid')
        requireMigration(db.prepare("UPDATE reset SET payload=?,digest=? WHERE slot=1 AND id=? AND phase='authorized' AND digest=?")
          .run(payload, hash(payload), expected.id, expected.digest).changes === 1, 'reset-intent-invalid')
      },
      advance(expected: Pick<State, 'id' | 'phase'>, next: ResetPhase) {
        const position = resetPhases.indexOf(expected.phase)
        requireMigration(position >= 0 && resetPhases[position + 1] === next, 'reset-intent-invalid')
        requireMigration(db.prepare('UPDATE reset SET phase=? WHERE slot=1 AND id=? AND phase=?')
          .run(next, expected.id, expected.phase).changes === 1, 'reset-intent-invalid')
      },
      close() { db.close() },
    }
  } catch (error) {
    db.close()
    throw error
  }
}
