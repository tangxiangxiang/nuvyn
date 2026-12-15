import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { createHistoricalImageCleanupArchive, recoverHistoricalImageCleanupCopy } from '../dataCleanupArchive.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { applyMigrations } from '../db.js'
import { ensureNuvynVaultId } from '../history/git.js'
import { enrollStoragePairing } from '../migration/pairing.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'

it('restores all exact historical registrations into an isolated copy and refuses a later collision', async () => {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nuvyn-historical-cleanup-')))
  const vault = path.join(base, 'vault'), data = path.join(base, 'data'), workspace = path.join(base, 'work')
  const database = path.join(data, 'nuvyn.db')
  const signal = new AbortController().signal
  const password = Buffer.from('synthetic-cleanup-fixture-only')
  try {
    await Promise.all([vault, data, workspace].map(dir => mkdir(dir, { mode: 0o700 })))
    const lease = await acquireInstanceWriterOwnership(vault, data)
    const db = new Database(database)
    try {
      applyMigrations(db)
      const pairing = await enrollStoragePairing(db, vault, data, 'new-instance')
      const history = await ensureNuvynVaultId(vault)
      const make = (key: string) => {
        const id = randomUUID()
        return { vault_key: key, path: 'attachments/images/' + id + '.png',
          resource_id: id, mime_type: 'image/png', byte_size: 73, sha256: 'e'.repeat(64), dev: '1', ino: '2', mtime: '3' }
      }
      const keep = make(attachmentVaultKey(vault)), first = make('a'.repeat(64)), second = make('b'.repeat(64))
      const insert = db.prepare('INSERT INTO note_image_identity VALUES(@vault_key,@path,@resource_id,@mime_type,@byte_size,@sha256,@dev,@ino,@mtime)')
      for (const row of [keep, first, second]) insert.run(row)
      db.exec("INSERT INTO settings VALUES ('kept-after-repair','yes')")
      const args = { db, source: { vault, data }, workspace, password, signal, pairing, history, revalidate: async () => {} }
      await expect(createHistoricalImageCleanupArchive({ ...args, registrations: [keep] })).rejects.toMatchObject({ code: 'data-cleanup-invalid-backup' })
      const archive = await createHistoricalImageCleanupArchive({ ...args, registrations: [first, second] })
      const encrypted = path.join(base, 'archive.nuvyn-repair')
      await writeFile(encrypted, archive, { mode: 0o600 })
      const rows = () => db.prepare('SELECT * FROM note_image_identity').all()
      expect(rows()).toHaveLength(3)

      // Simulate removal in the disposable fixture, not in the recovery code.
      const omit = db.prepare('DELETE FROM note_image_identity WHERE vault_key=? AND path=?')
      for (const row of [first, second]) omit.run(row.vault_key, row.path)
      const target = path.join(base, 'recovered')
      const recover = (destination: string, secret = password) =>
        recoverHistoricalImageCleanupCopy({ database, vault, encrypted, destination, password: secret, signal })
      const result = await recover(target)
      expect(result.restored).toBe(2)
      const copy = new Database(result.filename, { readonly: true })
      try {
        expect(copy.prepare('SELECT * FROM note_image_identity').all()).toEqual(expect.arrayContaining([keep, first, second]))
        expect(copy.prepare("SELECT value FROM settings WHERE key='kept-after-repair'").pluck().get()).toBe('yes')
      } finally { copy.close() }
      expect(rows()).toEqual([keep])
      await expect(recover(target)).rejects.toMatchObject({ code: 'EEXIST' })

      const wrong = path.join(base, 'wrong-password')
      await expect(recover(wrong, Buffer.from('different-password'))).rejects.toMatchObject({ code: 'package-authentication-failed' })
      await expect(lstat(wrong)).rejects.toMatchObject({ code: 'ENOENT' })

      const collision = { ...second, vault_key: keep.vault_key }
      insert.run(collision)
      const conflict = path.join(base, 'conflict')
      await expect(recover(conflict)).rejects.toMatchObject({ code: 'data-repair-plan-stale' })
      await expect(lstat(conflict)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(rows()).toEqual([keep, collision])
    } finally { db.close(); await lease.release() }
  } finally { password.fill(0); await rm(base, { recursive: true, force: true }) }
}, 15_000)
