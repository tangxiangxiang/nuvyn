import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import app from '../index.js'
import { applyMigrations } from '../db.js'
import { LATEST_SCHEMA_VERSION } from '../databaseSchema.js'
import { checkDatabase } from '../migration/database.js'
import { CONTENT_DIR, setContentDir } from '../paths.js'
import { deleteDocumentMetadata, moveDocumentMetadataReplacingDestination, saveDocumentMetadata } from '../documentMetadata.js'
import { createAuthenticatedTestContext, closeAuthTestContext, jsonRequest,
  unlockDiaryAccessForTesting, withDiaryCapability, withAuthCookie, type AuthenticatedTestContext } from './helpers/auth.js'

const originalRoot = CONTENT_DIR
let db: Database.Database
let auth: AuthenticatedTestContext
let vault: string
let id: string
let project: string
function call(method: string, route: string, body?: unknown, capability?: string) {
  const request = jsonRequest(route, { method, body, origin: auth.runtime.config.publicOrigin })
  return app.fetch(capability ? withDiaryCapability(auth, request, capability) : withAuthCookie(auth, request))
}
const ref = (kind: string, target: string) => project + '/references/' + kind + '/' + target
const references = async () => (await (await call('GET', project)).json()).references

beforeEach(async () => {
  vault = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-project-tests-'))
  await mkdir(path.join(vault, 'inbox'))
  await mkdir(path.join(vault, 'archive'))
  db = new Database(':memory:')
  auth = createAuthenticatedTestContext({ db })
  setContentDir(vault)
  const created = await call('POST', '/api/projects', { name: 'Trip', description: 'Planning notes' })
  expect(created.status).toBe(201)
  id = (await created.json()).project.id
  project = '/api/projects/' + id
})
afterEach(async () => {
  setContentDir(originalRoot)
  closeAuthTestContext(auth)
  db.close()
  await rm(vault, { recursive: true, force: true })
})

describe('Minimal Projects', () => {
  it('returns only the first three pinned projects and counts only live public targets', async () => {
    db.prepare('UPDATE projects SET pinned=1, updated_at=10 WHERE id=?').run(id)
    const insert = db.prepare('INSERT INTO projects VALUES (?,?,?,?,?,?)')
    const extra = Array.from({ length: 4 }, () => randomUUID())
    extra.forEach((key, index) => insert.run(key, 'Other ' + index, '', Number(index !== 0), 1, index))
    const board = randomUUID()
    const note = randomUUID()
    db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Public board')
    await writeFile(path.join(vault, 'inbox/linked.md'), '# Note')
    saveDocumentMetadata(db, { id: note, path: 'inbox/linked', title: 'Public note' })
    for (let i = 0; i < 2; i++) {
      expect((await call('PUT', ref('note', note))).status).toBe(204)
      expect((await call('PUT', ref('board', board))).status).toBe(204)
    }
    const summary = async () => (await (await call('GET', '/api/projects/home')).json()).projects
    expect(await summary()).toEqual([
      { id, name: 'Trip', description: 'Planning notes', pinned: true, counts: { note: 1, board: 1 } },
      { id: extra[3], name: 'Other 3', description: '', pinned: true, counts: { note: 0, board: 0 } },
      { id: extra[2], name: 'Other 2', description: '', pinned: true, counts: { note: 0, board: 0 } },
    ])
    await rm(path.join(vault, 'inbox/linked.md'))
    db.prepare('UPDATE boards SET deleted_at=2 WHERE id=?').run(board)
    expect((await summary())[0].counts).toEqual({ note: 0, board: 0 })
    expect(db.prepare('SELECT count(*) FROM projects WHERE pinned=1').pluck().get()).toBe(4)
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(2)
  })

  it('upgrades v78 in-place without modifying the historical fingerprint or data', () => {
    const old = new Database(':memory:')
    try {
      applyMigrations(old, 78)
      expect(checkDatabase(old, 78)).toBe(78)
      old.prepare("INSERT INTO settings VALUES ('project-test-unrelated', 'retained')").run()
      applyMigrations(old)
      applyMigrations(old)
      expect(checkDatabase(old)).toBe(LATEST_SCHEMA_VERSION)
      expect(old.prepare('SELECT * FROM projects').all()).toEqual([])
      expect(old.prepare("SELECT value FROM settings WHERE key='project-test-unrelated'").pluck().get()).toBe('retained')
    } finally { old.close() }
  })

  it('requires the owner and edits, pins and deletes only the project', async () => {
    expect((await app.fetch(jsonRequest('/api/projects', { method: 'GET' }))).status).toBe(401)
    const board = randomUUID()
    db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Board')
    expect((await call('PUT', ref('board', board))).status).toBe(204)
    expect((await call('PATCH', project, { name: 'Trip updated', description: 'Still planning', pinned: true })).status).toBe(200)
    expect((await (await call('GET', '/api/projects')).json()).projects).toEqual([
      { id, name: 'Trip updated', description: 'Still planning', pinned: true },
    ])
    expect((await call('DELETE', project)).status).toBe(204)
    expect(db.prepare('SELECT id FROM boards').pluck().get()).toBe(board)
    expect(db.prepare('SELECT * FROM project_references').all()).toEqual([])
  })

  it('binds a Note by identity across moves, recovery, and same-path reuse', async () => {
    const note = randomUUID()
    const other = randomUUID()
    const old = 'inbox/old'
    const moved = 'archive/moved'
    await writeFile(path.join(vault, old + '.md'), '# Note')
    saveDocumentMetadata(db, { id: note, path: old, title: 'Original' })
    for (let i = 0; i < 2; i++) expect((await call('PUT', ref('note', note))).status).toBe(204)
    expect(await references()).toEqual([{ kind: 'note', id: note, title: 'Original', updatedAt: expect.any(Number) }])
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(1)
    await rename(path.join(vault, old + '.md'), path.join(vault, moved + '.md'))
    moveDocumentMetadataReplacingDestination(db, old, moved)
    expect(await references()).toEqual([{ kind: 'note', id: note, title: 'Original', updatedAt: expect.any(Number) }])
    // A temporarily unobservable file never removes the persisted association.
    await rm(path.join(vault, moved + '.md'))
    expect(await references()).toEqual([])
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(1)
    deleteDocumentMetadata(db, moved)
    await writeFile(path.join(vault, moved + '.md'), '# Replacement')
    saveDocumentMetadata(db, { id: other, path: moved, title: 'Replacement' })
    expect(await references()).toEqual([])
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    deleteDocumentMetadata(db, moved)
    saveDocumentMetadata(db, { id: note, path: moved, title: 'Recovered same identity' })
    expect(await references()).toEqual([{ kind: 'note', id: note, title: 'Recovered same identity', updatedAt: expect.any(Number) }])
    expect((await call('DELETE', ref('note', note))).status).toBe(204)
    expect(db.prepare('SELECT id FROM documents WHERE path=?').pluck().get(moved)).toBe(note)
  })

  it('retains trashed Boards but cleans up when the original row is purged', async () => {
    const board = randomUUID()
    db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES(?,?,1,1)').run(board, 'Board')
    expect((await call('PUT', ref('board', board))).status).toBe(204)
    db.prepare('UPDATE boards SET deleted_at=2 WHERE id=?').run(board)
    expect(await references()).toEqual([])
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
    db.prepare('UPDATE boards SET deleted_at=NULL, title=? WHERE id=?').run('Restored Board', board)
    expect(await references()).toEqual([{ kind: 'board', id: board, title: 'Restored Board', updatedAt: 1, thumbnailAssetId: null }])
    db.prepare('DELETE FROM boards WHERE id=?').run(board)
    expect(db.prepare('SELECT * FROM project_references').all()).toEqual([])
  })

  it('uses the Diary capability before all private lookups and tracks series, not occurrences', async () => {
    const capability = await unlockDiaryAccessForTesting(auth)
    const event = randomUUID()
    const task = randomUUID()
    const series = randomUUID()
    const date = '2026-12-18'
    expect((await call('PUT', '/api/diary/life/events/' + event, {
      title: 'Private event', description: 'Encrypted description', emoji: '🎯', type: 'milestone',
      startDate: date, endDate: date, recurrence: 'none', allDay: true, startTime: null, endTime: null,
      isPrimary: false, showCountdown: false, expectedVersion: 0,
    }, capability)).status).toBe(200)
    expect((await call('PUT', '/api/diary/life/tasks/' + task,
      { title: 'Private todo', description: '', startDate: null, dueDate: date, dueTime: null, expectedVersion: 0 }, capability)).status).toBe(200)
    expect((await call('PUT', '/api/diary/life/task-series/' + series, {
      title: 'Private series', description: '', dueTime: null,
      recurrence: { frequency: 'daily', interval: 1, startDate: date, untilDate: null }, expectedVersion: 0,
    }, capability)).status).toBe(200)
    for (const [kind, target] of [['event', event], ['todo', task], ['todo-series', series]]) {
      expect((await call('PUT', ref(kind!, target!), undefined, capability)).status).toBe(204)
    }
    expect((await call('PATCH', project, { name: 'Trip', pinned: true })).status).toBe(200)
    expect((await call('POST', '/api/diary/life/tasks/' + task + '/complete', { expectedVersion: 1 }, capability)).status).toBe(200)
    expect((await call('POST', '/api/diary/life/task-series/' + series + '/occurrences/' + date + '/complete', { expectedVersion: 0 }, capability)).status).toBe(200)
    expect(await references()).toEqual([])
    const privateRead = await call('GET', project + '/diary', undefined, capability)
    expect(privateRead.headers.get('cache-control')).toBe('no-store')
    expect((await privateRead.json()).references).toEqual(expect.arrayContaining([
      { kind: 'event', id: event, title: 'Private event', updatedAt: expect.any(Number), date, emoji: '🎯' },
      { kind: 'todo', id: task, title: 'Private todo', completed: true, date, updatedAt: expect.any(Number) },
      { kind: 'todo-series', id: series, title: 'Private series', updatedAt: expect.any(Number) },
    ]))
    const homeDiary = '/api/projects/home/diary'
    const homePublic = await (await call('GET', '/api/projects/home', undefined, capability)).json()
    expect(homePublic.projects[0].counts).toEqual({ note: 0, board: 0 })
    const homePrivate = await call('GET', homeDiary, undefined, capability)
    expect(homePrivate.headers.get('cache-control')).toBe('no-store')
    expect(await homePrivate.json()).toEqual({ counts: [{ projectId: id, count: 3 }] })
    for (const [method, endpoint] of [
      ['GET', project + '/diary'], ['GET', '/api/projects/' + randomUUID() + '/diary'], ['GET', homeDiary],
      ['PUT', ref('event', event)], ['PUT', ref('event', randomUUID())],
      ['DELETE', ref('event', event)], ['DELETE', ref('event', randomUUID())],
    ]) {
      const result = await call(method!, endpoint!)
      expect(result.status).toBe(423)
      expect(await result.json()).toEqual({ code: 'diary-locked' })
    }
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(3)
    expect((await call('DELETE', '/api/diary/life/events/' + event, { expectedVersion: 1 }, capability)).status).toBe(200)
    expect(db.prepare("SELECT count(*) FROM project_references WHERE kind = 'event'").pluck().get()).toBe(0)
    await auth.runtime.diaryAccess.lock(auth.session.id)
    const stale = await call('GET', project + '/diary', undefined, capability)
    expect(stale.status).toBe(423)
    expect(await stale.json()).toEqual({ code: 'diary-locked' })
    expect((await call('GET', homeDiary, undefined, capability)).status).toBe(423)
    expect(db.prepare('SELECT count(*) FROM project_references').pluck().get()).toBe(2)
    expect(checkDatabase(db)).toBe(LATEST_SCHEMA_VERSION)
  })
})
