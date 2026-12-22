import { randomUUID } from 'node:crypto'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import app from '../index.js'
import { applyMigrations } from '../db.js'
import { deleteDocumentMetadata, moveDocumentMetadataReplacingDestination, saveDocumentMetadata } from '../documentMetadata.js'
import { checkDatabase, SCHEMA_VERSION } from '../migration/database.js'
import { CONTENT_DIR, setContentDir } from '../paths.js'
import { closeAuthTestContext, createAuthenticatedTestContext, jsonRequest, withAuthCookie } from './helpers/auth.js'

describe('Home Recent', () => {
  it('upgrades v79 once without changing the historical fingerprint', () => {
    const db = new Database(':memory:')
    try {
      applyMigrations(db, 79)
      expect(checkDatabase(db, 79)).toBe(79)
      applyMigrations(db, 80)
      expect(checkDatabase(db, 80)).toBe(80)
      applyMigrations(db)
      applyMigrations(db)
      expect(checkDatabase(db)).toBe(SCHEMA_VERSION)
      expect(db.prepare('SELECT * FROM note_recent_access').all()).toEqual([])
    } finally { db.close() }
  })

  it('records active access only, keeps current titles and stable IDs, and never inherits deleted history', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-recent-test-'))
    const original = CONTENT_DIR
    const db = new Database(':memory:')
    const auth = createAuthenticatedTestContext({ db })
    setContentDir(root)
    const call = (method: string, endpoint: string) => app.fetch(withAuthCookie(auth,
      jsonRequest(endpoint, { method, origin: auth.runtime.config.publicOrigin })))
    const read = async () => (await (await call('GET', '/api/home/recent')).json()).items
    const note = randomUUID(), board = randomUUID(), unopened = randomUUID()
    try {
      expect((await app.fetch(jsonRequest('/api/home/recent', { method: 'GET' }))).status).toBe(401)
      await writeFile(path.join(root, 'before.md'), '# Sample')
      saveDocumentMetadata(db, { id: note, path: 'before', title: 'Original' })
      db.prepare("INSERT INTO boards (id,title,created_at,updated_at,last_opened_at) VALUES (?, 'Board', 1, 2, 3), (?, 'Unopened', 1, 4, NULL)").run(board, unopened)
      expect(await read()).toEqual([{ kind: 'board', id: board, title: 'Board', openedAt: 3 }])
      expect((await call('POST', `/api/home/recent/notes/${note}`)).status).toBe(204)
      expect((await call('POST', `/api/home/recent/notes/${note}`)).status).toBe(204)
      expect(db.prepare('SELECT count(*) FROM note_recent_access').pluck().get()).toBe(1)

      await rename(path.join(root, 'before.md'), path.join(root, 'moved.md'))
      moveDocumentMetadataReplacingDestination(db, 'before', 'moved')
      db.prepare('UPDATE documents SET title=? WHERE id=?').run('Renamed', note)
      expect((await read())[0]).toMatchObject({ kind: 'note', id: note, title: 'Renamed' })
      db.prepare('UPDATE boards SET deleted_at=4 WHERE id=?').run(board)
      expect((await read()).map((row: { id: string }) => row.id)).toEqual([note])
      db.prepare('UPDATE boards SET deleted_at=NULL WHERE id=?').run(board)
      expect((await read()).map((row: { id: string }) => row.id)).toEqual([note, board])
      await rm(path.join(root, 'moved.md'))
      expect((await read()).map((row: { id: string }) => row.id)).toEqual([board])
      expect(db.prepare('SELECT count(*) FROM note_recent_access').pluck().get()).toBe(1)
      deleteDocumentMetadata(db, 'moved')
      await writeFile(path.join(root, 'moved.md'), '# New file')
      saveDocumentMetadata(db, { id: randomUUID(), path: 'moved', title: 'Replacement' })
      expect(db.prepare('SELECT count(*) FROM note_recent_access').pluck().get()).toBe(0)
      expect((await call('POST', `/api/home/recent/notes/${note}`)).status).toBe(404)
      expect((await read()).map((row: { id: string }) => row.id)).toEqual([board])
    } finally {
      setContentDir(original)
      closeAuthTestContext(auth)
      db.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
