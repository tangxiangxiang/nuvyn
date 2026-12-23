import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import app from '../index'
import { createSession } from '../auth/session'
import { closeAuthTestContext, createAuthenticatedTestContext, jsonRequest, unlockDiaryAccessForTesting, withAuthCookie, withDiaryCapability, type AuthenticatedTestContext } from './helpers/auth'
import { DiaryTaskCursorError, DiaryTaskValidationError, diaryTaskStore } from '../diaryTasks'
import * as database from '../db'
import { LATEST_SCHEMA_VERSION } from '../db'
import { isTaskOverdue } from '../../shared/diaryTasks'
import { lunarToSolar } from '../../shared/lunarCalendar'

let db: Database.Database
let auth: AuthenticatedTestContext
let capability: string
let tempRoot: string
const base = '/api/diary/life'
const accessPassword = 'diary-access-test-password'

// The historical upgrade fixtures start from a current DB and rewind its schema.
function removeLedgerRecoverySchemaFromFixture() {
  db.exec(`
    DROP TABLE ledger_transaction_deletion_members;
    DROP TABLE ledger_transaction_deletion_batches;
    DROP INDEX idx_ledger_transactions_deleted_order;
    DROP INDEX idx_ledger_idempotency_transaction_result;
  `)
}

function removeLaterWorkspaceSchemaFromFixture() {
  // This fixture starts from latest so it can write real encrypted rows
  // through today's API. Reset the empty attachment and Ledger tables to their actual
  // v46/v47 shape before replaying the historical schema fingerprint check.
  const legacy = new Database(':memory:')
  try {
    database.applyMigrations(legacy, 46)
    for (const table of ['attachment_trash', 'attachment_operation_audit', 'ledger_transactions']) {
      expect(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0)
      const objects = legacy.prepare(`
        SELECT sql FROM sqlite_schema WHERE tbl_name = ? AND sql IS NOT NULL
        ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name
      `).pluck().all(table) as string[]
      db.exec(`DROP TABLE ${table};
${objects.join(';\n')};`)
    }
  } finally { legacy.close() }
  db.exec(`
    DROP TABLE ledger_budget_cycle_config;
    DROP TABLE ledger_budget_amounts;
    DROP TABLE note_recent_access;
    DROP TRIGGER project_board_purged;
    DROP TRIGGER project_todo_deleted;
    DROP TRIGGER project_todo_series_deleted;
    DROP TRIGGER project_event_deleted;
    DROP TRIGGER project_vault_attachment_purged;
    DROP TRIGGER project_note_image_purged;
    DROP TABLE vault_attachment_identities;
    DROP TABLE project_references;
    DROP TABLE projects;
    DROP TABLE speech_profiles;
    DROP TABLE note_bundle_entries;
    DROP INDEX idx_boards_deleted_at;
    ALTER TABLE boards DROP COLUMN deleted_at;
    ALTER TABLE documents DROP COLUMN note_bundle_origin;
    DROP TABLE note_import_receipts;
    DROP TABLE note_import_journal;
    DROP TABLE hidden_note_documents;
    DROP TABLE hidden_note_directories;
    DROP TRIGGER IF EXISTS asset_cleanup_reference_insert_guard;
    DROP TRIGGER IF EXISTS asset_cleanup_reference_update_guard;
    DROP TABLE IF EXISTS asset_cleanup_journal;
  `)
}

function removeAiProfileModelFieldsFromFixture() {
  db.exec(`
    ALTER TABLE ai_profiles DROP COLUMN reasoning_effort;
    ALTER TABLE ai_profiles DROP COLUMN max_output_tokens;
    ALTER TABLE ai_profiles DROP COLUMN context_window_tokens;
  `)
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function request(method: string, route: string, body?: unknown, unlocked = true) {
  const req = jsonRequest(`${base}${route}`, { method, body, origin: auth.runtime.config.publicOrigin })
  return app.fetch(unlocked ? withDiaryCapability(auth, req, capability) : withAuthCookie(auth, req))
}

function taskListRevision(): number {
  return (db.prepare('SELECT revision FROM diary_task_list_revisions WHERE owner_user_id = ?')
    .get(auth.userId) as { revision: number } | undefined)?.revision ?? 0
}

function fields(overrides: Record<string, unknown> = {}) {
  return { title: 'Buy groceries', description: 'Milk\nBread', startDate: null, startTime: null, dueDate: '2026-11-17', dueTime: '09:30', ...overrides }
}

async function seedLegacyUndatedTask(id: string, title: string, overrides: { startDate?: string | null; startTime?: string | null; completedAt?: number | null } = {}) {
  const now = Date.now()
  await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
    const payload = {
      title,
      description: '',
      startDate: overrides.startDate ?? null,
      startTime: overrides.startTime ?? null,
      dueDate: null,
      dueTime: null,
      completedAt: overrides.completedAt ?? null,
    }
    const encrypted = operation.life!.encrypt(payload, JSON.stringify([auth.userId, 'task', id, 1]))
    db.prepare(`INSERT INTO diary_tasks (owner_user_id, id, due_date, encrypted_fields, created_at, updated_at, version)
      VALUES (?, ?, NULL, ?, ?, ?, 1)`).run(auth.userId, id, encrypted, now, now)
  })
}

function seriesFields(overrides: Record<string, unknown> = {}) {
  return {
    title: '每周整理笔记',
    description: '课程和复习记录',
    dueTime: '19:00',
    recurrence: { frequency: 'weekly', startDate: '2026-11-16', untilDate: null },
    ...overrides,
  }
}

function milestoneFields(overrides: Record<string, unknown> = {}) {
  return {
    title: '周六体检', description: '带好证件', emoji: '🩺', type: 'milestone',
    startDate: '2026-11-21', endDate: '2026-11-21', startTime: null, endTime: null,
    allDay: true, recurrence: 'none', showCountdown: false, isPrimary: false,
    ...overrides,
  }
}

describe('Diary task API', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-16T08:00:00Z'))
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-diary-tasks-'))
    db = new Database(path.join(tempRoot, 'fixture.db'))
    auth = createAuthenticatedTestContext({ db })
    capability = await unlockDiaryAccessForTesting(auth, accessPassword)
  })

  afterEach(async () => {
    vi.useRealTimers()
    closeAuthTestContext(auth)
    db.close()
    await fs.rm(tempRoot, { recursive: true, force: true })
  })

  it('Home Upcoming skips completed and elapsed tasks, scans stored recurrence exceptions and keeps far deadlines', async () => {
    const date = '2026-11-16'
    const make = async (title: string, overrides: Record<string, unknown> = {}) => {
      const id = randomUUID()
      expect((await request('PUT', `/tasks/${id}`, { ...fields({ title, dueDate: date, dueTime: null, ...overrides }), expectedVersion: 0 })).status).toBe(200)
      return id
    }
    await make('All day')
    await make('Elapsed', { dueTime: '07:59' })
    const done = await make('Done')
    expect((await request('POST', `/tasks/${done}/complete`, { expectedVersion: 1 })).status).toBe(200)
    await make('Late', { dueDate: '2026-11-15' })
    await make('Far deadline', { dueDate: '2027-08-17' })
    const daily = randomUUID()
    const expired = randomUUID()
    expect((await request('PUT', `/task-series/${daily}`, {
      ...seriesFields({ title: 'Daily', dueTime: null, recurrence: { frequency: 'daily', startDate: date, untilDate: null } }),
      expectedVersion: 0,
    })).status).toBe(200)
    expect((await request('PUT', `/task-series/${expired}`, {
      ...seriesFields({ title: 'Ended series', recurrence: { frequency: 'daily', startDate: '2026-11-12', untilDate: '2026-11-15' } }),
      expectedVersion: 0,
    })).status).toBe(200)
    expect((await request('POST', `/task-series/${daily}/occurrences/${date}/skip`, { expectedVersion: 0 })).status).toBe(200)
    const access = await request('GET', '/home-upcoming')
    expect(access.status).toBe(200)
    const result = await access.json()
    expect(result.items).toEqual([
      { kind: 'task', id: expect.any(String), title: 'All day', date },
      { kind: 'task', id: daily, title: 'Daily', date: '2026-11-17', occurrenceDate: '2026-11-17' },
      { kind: 'task', id: expect.any(String), title: 'Far deadline', date: '2027-08-17' },
    ])
    const nextPage = '/home-upcoming?cursor=' + result.cursor
    const last = await request('GET', nextPage)
    expect(await last.json()).toMatchObject({ items: [], hasMore: false })
    expect((await request('GET', '/home-upcoming?cursor=invalid')).status).toBe(400)
    for (const path of ['/home-upcoming', nextPage, '/home-upcoming?cursor=invalid']) {
      const locked = await request('GET', path, undefined, false)
      expect(locked.status).toBe(423)
      expect(await locked.json()).toEqual({ code: 'diary-locked' })
    }
  })

  it('validates task fields, defaults optional values, and rejects client completion timestamps', async () => {
    const id = randomUUID()
    const invalid = [
      { title: '   ' },
      { title: 'x'.repeat(161) },
      { title: 'Valid', description: 'd'.repeat(4001) },
      { title: 'Valid', dueDate: '2026-02-29' },
      { title: 'Valid', dueDate: '2026-11-17', dueTime: '9:30' },
      { title: 'Valid', dueDate: null, dueTime: '09:30' },
      { title: 'Missing due date' },
      { title: 'Null due date', dueDate: null },
      { title: 'Valid', startDate: '2026-11-21', dueDate: '2026-11-19' },
      { title: 'Valid', startDate: '2026-11-19', startTime: '15:00', dueDate: '2026-11-19', dueTime: '12:00' },
      { title: 'Valid', startTime: '09:00' },
      { title: 'Valid', completedAt: 1 },
    ]
    for (const body of invalid) {
      expect((await request('PUT', `/tasks/${id}`, { ...body, expectedVersion: 0 })).status).toBe(400)
    }

    const validDateOnly = await request('PUT', `/tasks/${randomUUID()}`, { ...fields({ dueTime: null }), expectedVersion: 0 })
    expect(validDateOnly.status).toBe(200)
    expect((await validDateOnly.json()).task).toMatchObject({ dueDate: '2026-11-17', dueTime: null })

    const saved = await request('PUT', `/tasks/${id}`, { ...fields(), expectedVersion: 0 })
    expect(saved.status).toBe(200)
    const original = (await saved.json()).task
    const missingDueUpdate = await request('PUT', `/tasks/${id}`, { title: 'Missing update date', expectedVersion: 1 })
    expect(missingDueUpdate.status).toBe(400)
    const undatedUpdate = await request('PUT', `/tasks/${id}`, { ...fields({ dueDate: null, dueTime: null }), expectedVersion: 1 })
    expect(undatedUpdate.status).toBe(400)
    expect((await (await request('GET', `/tasks/${id}`)).json()).task).toEqual(original)
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const store = diaryTaskStore(db, auth.userId, operation)
      expect(() => store.putTask(randomUUID(), {
        title: 'Missing deadline', description: '', startDate: null, startTime: null, dueDate: null, dueTime: null,
      }, 0)).toThrow(DiaryTaskValidationError)
    })
  })

  it('reads legacy undated tasks, lets users repair or delete them, and lists repaired dates on the calendar', async () => {
    const repairedId = '00000000-0000-4000-8000-000000000001'
    const deletedId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    await seedLegacyUndatedTask(repairedId, 'Legacy task to repair', { startDate: '2026-11-19', startTime: '09:00' })
    await seedLegacyUndatedTask(deletedId, 'Legacy task to delete')
    const originalRow = db.prepare('SELECT encrypted_fields, version FROM diary_tasks WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, repairedId) as { encrypted_fields: Buffer; version: number }

    const summary = await request('GET', '/tasks/undated')
    expect(summary.status).toBe(200)
    expect(await summary.json()).toMatchObject({
      count: 2,
      task: { id: repairedId, title: 'Legacy task to repair', startDate: '2026-11-19', startTime: '09:00', dueDate: null },
    })
    expect((await (await request('GET', `/tasks/${repairedId}`)).json()).task).toMatchObject({ dueDate: null })
    expect(db.prepare('SELECT encrypted_fields, version FROM diary_tasks WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, repairedId)).toEqual(originalRow)

    const repaired = await request('PUT', `/tasks/${repairedId}`, {
      title: 'Legacy task to repair', description: '', startDate: '2026-11-19', startTime: '09:00',
      dueDate: '2026-11-21', dueTime: null, expectedVersion: 1,
    })
    expect(repaired.status).toBe(200)
    expect((await repaired.json()).task).toMatchObject({ id: repairedId, dueDate: '2026-11-21' })
    expect((await (await request('GET', '/task-occurrences?start=2026-11-21&end=2026-11-21')).json()).items)
      .toContainEqual(expect.objectContaining({ id: repairedId, dueDate: '2026-11-21' }))
    expect((await (await request('GET', '/tasks/undated')).json())).toMatchObject({ count: 1, task: { id: deletedId } })

    expect((await request('DELETE', `/tasks/${deletedId}`, { expectedVersion: 1 })).status).toBe(200)
    expect((await (await request('GET', '/tasks/undated')).json())).toEqual({ count: 0, task: null })
    expect((await request('GET', `/tasks/${deletedId}`)).status).toBe(404)
  })

  it('searches encrypted Todos by title and description, including completed and undated history', async () => {
    const completedId = randomUUID()
    const descriptionId = randomUUID()
    const undatedId = randomUUID()
    expect((await request('PUT', `/tasks/${completedId}`, {
      ...fields({ title: 'Call grandpa', description: 'Discuss tea and family photos', dueDate: '2026-11-20' }), expectedVersion: 0,
    })).status).toBe(200)
    expect((await request('POST', `/tasks/${completedId}/complete`, { expectedVersion: 1 })).status).toBe(200)
    expect((await request('PUT', `/tasks/${descriptionId}`, {
      ...fields({ title: 'Prepare a gift', description: 'grandpa tea checklist', dueDate: '2026-11-21' }), expectedVersion: 0,
    })).status).toBe(200)
    await seedLegacyUndatedTask(undatedId, 'Legacy grandpa call without a date')

    const titleResult = await (await request('POST', '/tasks/search', { query: 'CALL GRANDPA' })).json()
    expect(titleResult).toMatchObject({ items: [{
      id: completedId, kind: 'one-off', title: 'Call grandpa', targetDate: '2026-11-20',
      completedAt: Date.now(), match: 'title',
    }] })
    const descriptionResult = await (await request('POST', '/tasks/search', { query: 'grandpa tea' })).json()
    expect(descriptionResult.items).toContainEqual(expect.objectContaining({
      id: descriptionId, snippet: 'grandpa tea checklist', match: 'description',
    }))
    const legacyResult = await (await request('POST', '/tasks/search', { query: 'Legacy grandpa call' })).json()
    expect(legacyResult.items).toMatchObject([{ id: undatedId, targetDate: null, title: 'Legacy grandpa call without a date' }])

    const encrypted = db.prepare('SELECT encrypted_fields FROM diary_tasks WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, descriptionId) as { encrypted_fields: Buffer }
    expect(encrypted.encrypted_fields.toString()).not.toContain('grandpa tea checklist')
  })

  it('deduplicates recurring Todos by series and chooses an effective non-skipped occurrence', async () => {
    const upcomingId = randomUUID()
    expect((await request('PUT', `/task-series/${upcomingId}`, {
      ...seriesFields({ title: 'Read vocabulary daily', description: 'words to remember', recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: '2026-11-18' } }),
      expectedVersion: 0,
    })).status).toBe(200)
    expect((await request('POST', `/task-series/${upcomingId}/occurrences/2026-11-16/skip`, { expectedVersion: 0 })).status).toBe(200)

    const endedId = randomUUID()
    expect((await request('PUT', `/task-series/${endedId}`, {
      ...seriesFields({ title: 'Archived weekly review', recurrence: { frequency: 'weekly', startDate: '2026-10-01', untilDate: '2026-10-15' } }),
      expectedVersion: 0,
    })).status).toBe(200)

    const upcoming = await (await request('POST', '/tasks/search', { query: 'Read vocabulary daily' })).json()
    expect(upcoming.items).toMatchObject([{ id: upcomingId, seriesId: upcomingId, kind: 'recurring', targetDate: '2026-11-17' }])
    expect(upcoming.items).toHaveLength(1)
    const bySeries = await (await request('POST', '/tasks/search', { query: ` ${upcomingId.slice(0, 12).toUpperCase()} ` })).json()
    expect(bySeries.items).toEqual([expect.objectContaining({
      id: upcomingId, seriesId: upcomingId, kind: 'recurring', match: 'id', targetDate: '2026-11-17', snippet: '',
    })])
    expect((await request('POST', '/tasks/search', { query: upcomingId }, false)).status).toBe(423)
    const ended = await (await request('POST', '/tasks/search', { query: 'Archived weekly review' })).json()
    expect(ended.items).toMatchObject([{ id: endedId, targetDate: '2026-10-15' }])
    expect((await request('GET', `/task-series/${upcomingId}/search-target`)).status).toBe(200)
  })

  it('ranks one-off and recurring Todo ID matches with the same title/description order', async () => {
    const id = (tail: string) => '00000000-0000-4000-8000-' + tail.padStart(12, '0')
    const exact = id('abcd')
    const title = id('ffff')
    const partial = id('abcd1')
    const titlePart = id('ffee')
    const body = id('ffdd')
    for (const [taskId, name, description] of [
      [exact, exact, 'abcd'], [title, 'abcd', exact], [titlePart, 'About abcd', 'abcd'], [body, 'Other title', 'abcd'],
    ]) {
      expect((await request('PUT', '/tasks/' + taskId, { ...fields({ title: name, description }), expectedVersion: 0 })).status).toBe(200)
    }
    expect((await request('PUT', '/task-series/' + partial, {
      ...seriesFields({ title: 'Unrelated', description: 'abcd' }), expectedVersion: 0,
    })).status).toBe(200)
    const first = await (await request('POST', '/tasks/search', { query: ' ' + exact.toUpperCase() + ' ', limit: 1 })).json()
    expect(first.items).toMatchObject([{ id: exact, match: 'id', kind: 'one-off', snippet: '' }])
    const q = { query: 'AbCd', limit: 2 }
    const a = await (await request('POST', '/tasks/search', q)).json()
    const b = await (await request('POST', '/tasks/search', { ...q, cursor: a.nextCursor })).json()
    const c = await (await request('POST', '/tasks/search', { ...q, cursor: b.nextCursor })).json()
    expect([a, b, c].flatMap(page => page.items.map(({ id: taskId, match }: { id: string; match: string }) => [taskId, match]))).toEqual([
      [title, 'title'], [exact, 'id'], [partial, 'id'], [titlePart, 'title'], [body, 'description'],
    ])
    expect(b.items[0]).toMatchObject({ kind: 'recurring', seriesId: partial, snippet: '' })
    expect(c.nextCursor).toBeNull()
  })

  it('paginates Todo series and one-off search hits without duplicate identities', async () => {
    const ids = Array.from({ length: 23 }, (_, index) => `00000000-0000-4000-8000-${String(index + 300).padStart(12, '0')}`)
    for (const id of ids) {
      const saved = await request('PUT', `/tasks/${id}`, {
        ...fields({ title: 'shared task page marker', description: '', dueDate: '2026-11-20', dueTime: null }), expectedVersion: 0,
      })
      expect(saved.status).toBe(200)
    }
    const first = await (await request('POST', '/tasks/search', { query: 'shared task page marker', limit: 20 })).json()
    const second = await (await request('POST', '/tasks/search', { query: 'shared task page marker', limit: 20, cursor: first.nextCursor })).json()
    expect(first.items).toHaveLength(20)
    expect(second.items).toHaveLength(3)
    expect(second.nextCursor).toBeNull()
    expect(new Set([...first.items, ...second.items].map((item: { id: string }) => item.id)).size).toBe(23)
    expect((await request('POST', '/tasks/search', { query: 'valid', cursor: 'invalid' })).status).toBe(400)
  })

  it('supports encrypted CRUD, completion, reopening, and completed-state-preserving edits with CAS versions', async () => {
    const id = randomUUID()
    const initialFields = fields({ startDate: '2026-11-16', startTime: '08:15' })
    const createdResponse = await request('PUT', `/tasks/${id}`, { ...initialFields, expectedVersion: 0 })
    expect(createdResponse.status).toBe(200)
    const created = (await createdResponse.json()).task
    expect(created).toMatchObject({ ...initialFields, id, completedAt: null, version: 1 })
    expect(created.createdAt).toBe(Date.now())

    const row = db.prepare('SELECT due_date, encrypted_fields FROM diary_tasks WHERE owner_user_id = ? AND id = ?').get(auth.userId, id) as { due_date: string; encrypted_fields: Buffer }
    expect(row.due_date).toBe('2026-11-17')
    expect(row.encrypted_fields.toString()).not.toContain('Buy groceries')
    expect(row.encrypted_fields.toString()).not.toContain('Milk')
    expect((await (await request('GET', `/tasks/${id}`)).json()).task).toEqual(created)

    const completed = await request('POST', `/tasks/${id}/complete`, { expectedVersion: 1 })
    expect(completed.status).toBe(200)
    expect((await completed.json()).task).toMatchObject({ ...created, completedAt: Date.now(), version: 2 })
    expect((await request('POST', `/tasks/${id}/complete`, { expectedVersion: 2 })).status).toBe(409)
    expect((await request('PUT', `/tasks/${id}`, { ...fields({ title: 'Updated task' }), expectedVersion: 1 })).status).toBe(409)

    const edited = await request('PUT', `/tasks/${id}`, { ...fields({ ...initialFields, title: 'Updated task' }), expectedVersion: 2 })
    expect(edited.status).toBe(200)
    const editedTask = (await edited.json()).task
    expect(editedTask).toMatchObject({ title: 'Updated task', description: 'Milk\nBread', startDate: '2026-11-16', startTime: '08:15', dueDate: '2026-11-17', dueTime: '09:30', completedAt: Date.now(), version: 3 })

    const reopened = await request('POST', `/tasks/${id}/reopen`, { expectedVersion: 3 })
    expect(reopened.status).toBe(200)
    const reopenedTask = (await reopened.json()).task
    expect(reopenedTask).toMatchObject({ ...editedTask, completedAt: null, version: 4 })
    expect((await request('POST', `/tasks/${id}/reopen`, { expectedVersion: 4 })).status).toBe(409)
    const completedAgain = await request('POST', `/tasks/${id}/complete`, { expectedVersion: 4 })
    expect((await completedAgain.json()).task).toMatchObject({ ...editedTask, completedAt: Date.now(), version: 5 })
  })

  it('normalizes legacy encrypted tasks without requiring a rewrite', async () => {
    const id = randomUUID()
    const now = Date.now()
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const legacyPayload = { title: 'Legacy task', description: '', dueDate: '2026-11-21', dueTime: '12:00', completedAt: null }
      const encrypted = operation.life!.encrypt(legacyPayload, JSON.stringify([auth.userId, 'task', id, 1]))
      db.prepare(`INSERT INTO diary_tasks (owner_user_id, id, due_date, encrypted_fields, created_at, updated_at, version)
        VALUES (?, ?, ?, ?, ?, ?, 1)`).run(auth.userId, id, legacyPayload.dueDate, encrypted, now, now)

      expect(diaryTaskStore(db, auth.userId, operation).getTask(id)).toMatchObject({
        id, startDate: null, startTime: null, dueDate: '2026-11-21', dueTime: '12:00',
      })
    })
  })

  it('keeps Todo fields encrypted and intact while Events remain independent', async () => {
    const taskId = randomUUID()
    const eventId = randomUUID()
    const taskFields = fields({
      title: '跨天准备',
      startDate: '2026-11-19',
      startTime: '09:00',
      dueDate: '2026-11-21',
      dueTime: '12:00',
    })
    const sameDateEvent = { ...milestoneFields(), startDate: '2026-11-21', endDate: '2026-11-21' }
    expect((await request('PUT', `/events/${eventId}`, { ...sameDateEvent, expectedVersion: 0 })).status).toBe(200)
    expect((await request('PUT', `/tasks/${taskId}`, { ...taskFields, expectedVersion: 0 })).status).toBe(200)

    const encryptedRow = db.prepare('SELECT encrypted_fields FROM diary_tasks WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, taskId) as { encrypted_fields: Buffer }
    expect(encryptedRow.encrypted_fields.toString()).not.toContain('2026-11-19')

    const completed = await request('POST', `/tasks/${taskId}/complete`, { expectedVersion: 1 })
    expect(completed.status).toBe(200)
    expect((await (await request('GET', `/tasks/${taskId}`)).json()).task).toMatchObject(taskFields)
    expect((await request('POST', `/tasks/${taskId}/reopen`, { expectedVersion: 2 })).status).toBe(200)

    const changedEvent = await request('PUT', `/events/${eventId}`, {
      ...sameDateEvent, startDate: '2026-11-22', endDate: '2026-11-22', expectedVersion: 1,
    })
    expect(changedEvent.status).toBe(200)
    expect((await (await request('GET', `/tasks/${taskId}`)).json()).task).toMatchObject({ ...taskFields, version: 3 })

    expect((await request('DELETE', `/events/${eventId}`, { expectedVersion: 2 })).status).toBe(200)
    expect((await (await request('GET', `/tasks/${taskId}`)).json()).task).toMatchObject({ ...taskFields, version: 3 })

    const independentEventId = randomUUID()
    expect((await request('PUT', `/events/${independentEventId}`, { ...sameDateEvent, expectedVersion: 0 })).status).toBe(200)
    expect((await request('DELETE', `/tasks/${taskId}`, { expectedVersion: 3 })).status).toBe(200)
    expect((await request('GET', `/events/${independentEventId}`)).status).toBe(200)
  })

  it('includes far-future and start-only open tasks in paginated recent items but not calendar ranges', async () => {
    const total = 203
    const ids = Array.from({ length: total }, () => randomUUID())
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const store = diaryTaskStore(db, auth.userId, operation)
      for (let index = 1; index < total; index += 1) {
        const id = ids[index]!
        store.putTask(id, {
          title: `Planned task ${index}`,
          description: '',
          startDate: null,
          startTime: null,
          dueDate: '2035-01-01',
          dueTime: '12:00',
        }, 0)
      }
    })
    await seedLegacyUndatedTask(ids[0]!, 'Planned task 0', { startDate: '2026-11-19', startTime: '09:00' })

    const query = 'start=2026-10-17&end=2027-02-14&status=open'
    const first = await (await request('GET', `/task-items?${query}`)).json()
    expect(first.items).toHaveLength(200)
    expect(first.nextCursor).toEqual(expect.any(String))
    const second = await (await request('GET', `/task-items?${query}&cursor=${encodeURIComponent(first.nextCursor)}`)).json()
    const allItems = [...first.items, ...second.items]
    expect(allItems).toHaveLength(total)
    expect(new Set(allItems.map((item: { id: string }) => item.id)).size).toBe(total)
    expect(allItems.find((item: { id: string }) => item.id === ids[0])).toMatchObject({
      startDate: '2026-11-19', startTime: '09:00', dueDate: null,
    })
    expect(second.nextCursor).toBeNull()
    expect(allItems.some((item: { dueDate: string | null }) => item.dueDate === '2035-01-01')).toBe(true)
    expect(allItems.every((item: { completedAt: number | null }) => item.completedAt === null)).toBe(true)

    const calendarItems = await (await request('GET', '/task-occurrences?start=2026-11-19&end=2026-11-21')).json()
    expect(calendarItems.items).toEqual([])
  })

  it('stores recurring rules and per-date completion and skip state independently', async () => {
    const id = randomUUID()
    const created = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({
        title: '每月还房贷',
        description: '银行扣款前确认余额',
        recurrence: { frequency: 'monthly', startDate: '2026-01-31', untilDate: '2026-04-30' },
      }),
      expectedVersion: 0,
    })
    expect(created.status).toBe(200)
    expect((await created.json()).series).toMatchObject({
      id,
      effectiveFrom: '2026-01-31',
      recurrence: { frequency: 'monthly', startDate: '2026-01-31', untilDate: '2026-04-30' },
      version: 1,
    })
    const storedSeries = db.prepare('SELECT encrypted_fields FROM diary_task_series WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, id) as { encrypted_fields: Buffer }
    expect((db.prepare('PRAGMA table_info(diary_task_series)').all() as Array<{ name: string }>).map(column => column.name))
      .not.toContain('frequency')
    expect(storedSeries.encrypted_fields.toString()).not.toContain('每月还房贷')
    expect(storedSeries.encrypted_fields.toString()).not.toContain('银行扣款')

    const range = await (await request('GET', '/task-occurrences?start=2026-01-31&end=2026-04-30')).json()
    expect(range.items.map((item: { occurrenceDate: string }) => item.occurrenceDate)).toEqual([
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30',
    ])
    expect(range.items.every((item: { completedAt: number | null; skipped: boolean }) => item.completedAt === null && !item.skipped)).toBe(true)

    const completed = await request('POST', `/task-series/${id}/occurrences/2026-01-31/complete`, { expectedVersion: 0 })
    expect((await completed.json()).occurrence).toMatchObject({ occurrenceDate: '2026-01-31', completedAt: Date.now(), occurrenceVersion: 1 })
    expect((await request('POST', `/task-series/${id}/occurrences/2026-01-31/complete`, { expectedVersion: 1 })).status).toBe(409)
    const skipped = await request('POST', `/task-series/${id}/occurrences/2026-02-28/skip`, { expectedVersion: 0 })
    expect((await skipped.json()).occurrence).toMatchObject({ occurrenceDate: '2026-02-28', completedAt: null, skipped: true, occurrenceVersion: 1 })
    expect((await request('POST', `/task-series/${id}/occurrences/2026-02-28/complete`, { expectedVersion: 0 })).status).toBe(409)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-03-30/complete`, { expectedVersion: 0 })).status).toBe(400)

    const reopened = await request('POST', `/task-series/${id}/occurrences/2026-02-28/reopen`, { expectedVersion: 1 })
    expect((await reopened.json()).occurrence).toMatchObject({ occurrenceDate: '2026-02-28', completedAt: null, skipped: false, occurrenceVersion: 2 })
    const completedMarch = await request('POST', `/task-series/${id}/occurrences/2026-03-31/complete`, { expectedVersion: 0 })
    expect((await completedMarch.json()).occurrence.completedAt).toBe(Date.now())
    const nextState = await (await request('GET', `/task-series/${id}/occurrences/2026-04-30`)).json()
    expect(nextState.occurrence).toMatchObject({ completedAt: null, skipped: false, occurrenceVersion: 0 })
    const storedOccurrence = db.prepare(`SELECT encrypted_fields FROM diary_task_occurrences
      WHERE owner_user_id = ? AND series_id = ? AND occurrence_date = '2026-01-31'`).get(auth.userId, id) as { encrypted_fields: Buffer }
    expect(storedOccurrence.encrypted_fields.toString()).not.toContain('completed')
  })

  it('splits edits at the selected occurrence, keeps history, stops and tombstones a series', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/task-series/${id}`, { ...seriesFields(), expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-16/complete`, { expectedVersion: 0 })).status).toBe(200)

    const nextId = randomUUID()
    const edited = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ title: '每周复盘', recurrence: { frequency: 'weekly', startDate: '2026-11-23', untilDate: null } }),
      newSeriesId: nextId,
      effectiveDate: '2026-11-23',
      expectedVersion: 1,
    })
    expect(edited.status).toBe(200)
    expect((await edited.json()).series).toMatchObject({ id: nextId, title: '每周复盘', effectiveFrom: '2026-11-23', version: 1 })
    expect(await (await request('GET', `/task-series/${id}/occurrences/2026-11-16`)).json()).toMatchObject({
      occurrence: { title: '每周整理笔记', completedAt: Date.now() },
    })
    expect(await (await request('GET', `/task-series/${nextId}/occurrences/2026-11-23`)).json()).toMatchObject({
      occurrence: { title: '每周复盘', completedAt: null, skipped: false, occurrenceVersion: 0 },
    })
    expect((await request('GET', `/task-series/${id}/occurrences/2026-11-23`)).status).toBe(400)
    expect((await request('POST', `/task-series/${nextId}/occurrences/2026-11-23/complete`, { expectedVersion: 0 })).status).toBe(200)

    const stopped = await request('POST', `/task-series/${nextId}/stop`, { effectiveDate: '2026-11-30', expectedVersion: 1 })
    expect((await stopped.json()).series).toMatchObject({ recurrence: { untilDate: '2026-11-30' }, version: 2 })
    expect((await request('GET', `/task-series/${nextId}/occurrences/2026-11-30`)).status).toBe(200)
    expect((await request('GET', `/task-series/${nextId}/occurrences/2026-12-07`)).status).toBe(400)

    const deleted = await request('DELETE', `/task-series/${nextId}`, { expectedVersion: 2 })
    expect(await deleted.json()).toEqual({ ok: true, version: 3 })
    expect(db.prepare('SELECT COUNT(*) AS count FROM diary_task_occurrences WHERE owner_user_id = ? AND series_id = ?').get(auth.userId, nextId))
      .toMatchObject({ count: 0 })
    expect((await request('PUT', `/task-series/${nextId}`, { ...seriesFields(), expectedVersion: 0 })).status).toBe(409)
    expect(db.prepare('SELECT version FROM diary_task_series_deleted_records WHERE owner_user_id = ? AND id = ?').get(auth.userId, nextId))
      .toMatchObject({ version: 3 })
  })

  it('stops a recurring series when no later occurrence state has been recorded', async () => {
    const id = randomUUID()
    const daily = seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } })
    expect((await request('PUT', `/task-series/${id}`, { ...daily, expectedVersion: 0 })).status).toBe(200)
    const revision = taskListRevision()

    const stopped = await request('POST', `/task-series/${id}/stop`, { effectiveDate: '2026-11-20', expectedVersion: 1 })

    expect(stopped.status).toBe(200)
    expect((await stopped.json()).series).toMatchObject({ recurrence: { untilDate: '2026-11-20' }, version: 2 })
    expect(taskListRevision()).toBe(revision + 1)
    expect((await request('GET', `/task-series/${id}/occurrences/2026-11-20`)).status).toBe(200)
    expect((await request('GET', `/task-series/${id}/occurrences/2026-11-21`)).status).toBe(400)
  })

  it('protects a completed future occurrence when stopping a recurring series', async () => {
    const id = randomUUID()
    const daily = seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } })
    expect((await request('PUT', `/task-series/${id}`, { ...daily, expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-25/complete`, { expectedVersion: 0 })).status).toBe(200)
    const revision = taskListRevision()

    const stopped = await request('POST', `/task-series/${id}/stop`, { effectiveDate: '2026-11-20', expectedVersion: 1 })

    expect(stopped.status).toBe(409)
    expect(await stopped.json()).toEqual({ code: 'diary-task-history-protected' })
    expect(taskListRevision()).toBe(revision)
    expect((await (await request('GET', `/task-series/${id}`)).json()).series)
      .toMatchObject({ recurrence: { untilDate: null }, version: 1 })
    expect((await (await request('GET', `/task-series/${id}/occurrences/2026-11-25`)).json()).occurrence)
      .toMatchObject({ completedAt: Date.now(), skipped: false, occurrenceVersion: 1 })
  })

  it('protects a skipped future occurrence when stopping a recurring series', async () => {
    const id = randomUUID()
    const daily = seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } })
    expect((await request('PUT', `/task-series/${id}`, { ...daily, expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-25/skip`, { expectedVersion: 0 })).status).toBe(200)
    const revision = taskListRevision()

    const stopped = await request('POST', `/task-series/${id}/stop`, { effectiveDate: '2026-11-20', expectedVersion: 1 })

    expect(stopped.status).toBe(409)
    expect(await stopped.json()).toEqual({ code: 'diary-task-history-protected' })
    expect(taskListRevision()).toBe(revision)
    expect((await (await request('GET', `/task-series/${id}`)).json()).series)
      .toMatchObject({ recurrence: { untilDate: null }, version: 1 })
    expect((await (await request('GET', `/task-series/${id}/occurrences/2026-11-25`)).json()).occurrence)
      .toMatchObject({ completedAt: null, skipped: true, occurrenceVersion: 1 })
  })

  it('protects a reopened future occurrence with a pending version when stopping a series', async () => {
    const id = randomUUID()
    const daily = seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } })
    expect((await request('PUT', `/task-series/${id}`, { ...daily, expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-25/complete`, { expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-25/reopen`, { expectedVersion: 1 })).status).toBe(200)
    const revision = taskListRevision()

    const stopped = await request('POST', `/task-series/${id}/stop`, { effectiveDate: '2026-11-20', expectedVersion: 1 })

    expect(stopped.status).toBe(409)
    expect(await stopped.json()).toEqual({ code: 'diary-task-history-protected' })
    expect(taskListRevision()).toBe(revision)
    expect((await (await request('GET', `/task-series/${id}`)).json()).series)
      .toMatchObject({ recurrence: { untilDate: null }, version: 1 })
    expect((await (await request('GET', `/task-series/${id}/occurrences/2026-11-25`)).json()).occurrence)
      .toMatchObject({ completedAt: null, skipped: false, occurrenceVersion: 2 })
    expect(db.prepare(`SELECT version FROM diary_task_occurrences
      WHERE owner_user_id = ? AND series_id = ? AND occurrence_date = ?`).get(auth.userId, id, '2026-11-25'))
      .toMatchObject({ version: 2 })
  })

  it('allows stopping on a recorded occurrence date and keeps that date accessible', async () => {
    const id = randomUUID()
    const daily = seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } })
    expect((await request('PUT', `/task-series/${id}`, { ...daily, expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-20/complete`, { expectedVersion: 0 })).status).toBe(200)
    const revision = taskListRevision()

    const stopped = await request('POST', `/task-series/${id}/stop`, { effectiveDate: '2026-11-20', expectedVersion: 1 })

    expect(stopped.status).toBe(200)
    expect((await stopped.json()).series).toMatchObject({ recurrence: { untilDate: '2026-11-20' }, version: 2 })
    expect(taskListRevision()).toBe(revision + 1)
    expect((await (await request('GET', `/task-series/${id}/occurrences/2026-11-20`)).json()).occurrence)
      .toMatchObject({ completedAt: Date.now(), occurrenceVersion: 1 })
    expect((await request('GET', `/task-series/${id}/occurrences/2026-11-21`)).status).toBe(400)
  })

  it('returns a CAS conflict without advancing revision after a series was stopped', async () => {
    const id = randomUUID()
    const daily = seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } })
    expect((await request('PUT', `/task-series/${id}`, { ...daily, expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/stop`, { effectiveDate: '2026-11-25', expectedVersion: 1 })).status).toBe(200)
    const revision = taskListRevision()

    const stale = await request('POST', `/task-series/${id}/stop`, { effectiveDate: '2026-11-26', expectedVersion: 1 })

    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({ code: 'diary-conflict' })
    expect(taskListRevision()).toBe(revision)
    expect((await (await request('GET', `/task-series/${id}`)).json()).series)
      .toMatchObject({ recurrence: { untilDate: '2026-11-25' }, version: 2 })
  })

  it('ignores another owner’s future occurrence state when stopping a series', async () => {
    const id = randomUUID()
    const daily = seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } })
    const otherOwner = Number(db.prepare(`INSERT INTO users (username, username_normalized, password_hash, disabled, created_at, updated_at)
      VALUES (?, ?, ?, 0, ?, ?)`).run('second-series-owner', 'second-series-owner', 'test', Date.now(), Date.now()).lastInsertRowid)
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const otherStore = diaryTaskStore(db, otherOwner, operation)
      otherStore.putSeries(id, daily, 0)
      otherStore.completeOccurrence(id, '2026-11-25', 0)
    })
    expect((await request('PUT', `/task-series/${id}`, { ...daily, expectedVersion: 0 })).status).toBe(200)
    const revision = taskListRevision()

    const stopped = await request('POST', `/task-series/${id}/stop`, { effectiveDate: '2026-11-20', expectedVersion: 1 })

    expect(stopped.status).toBe(200)
    expect((await stopped.json()).series).toMatchObject({ recurrence: { untilDate: '2026-11-20' }, version: 2 })
    expect(taskListRevision()).toBe(revision + 1)
    expect((await request('GET', `/task-series/${id}/occurrences/2026-11-21`)).status).toBe(400)
  })

  it('keeps split boundaries and completed or skipped history when an old Series is edited again', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } }),
      expectedVersion: 0,
    })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-18/complete`, { expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-19/skip`, { expectedVersion: 0 })).status).toBe(200)

    const nextId = randomUUID()
    const split = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ title: '每周复盘', recurrence: { frequency: 'weekly', startDate: '2026-11-23', untilDate: null } }),
      newSeriesId: nextId,
      effectiveDate: '2026-11-23',
      expectedVersion: 1,
    })
    expect(split.status).toBe(200)
    expect((await split.json()).series).toMatchObject({ id: nextId, effectiveFrom: '2026-11-23', version: 1 })
    expect((await (await request('GET', `/task-series/${id}`)).json()).series).toMatchObject({
      recurrence: { untilDate: '2026-11-22' }, version: 2,
    })

    const beforeRejectedEdit = taskListRevision()
    const reopened = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } }),
      newSeriesId: randomUUID(),
      effectiveDate: '2026-11-16',
      expectedVersion: 2,
    })
    expect(reopened.status).toBe(409)
    expect(await reopened.json()).toEqual({ code: 'diary-task-history-protected' })
    expect(taskListRevision()).toBe(beforeRejectedEdit)
    expect((await (await request('GET', `/task-series/${id}`)).json()).series).toMatchObject({
      recurrence: { untilDate: '2026-11-22' }, version: 2,
    })
    expect((await (await request('GET', `/task-series/${id}/occurrences/2026-11-18`)).json()).occurrence)
      .toMatchObject({ title: '每周整理笔记', completedAt: Date.now() })
    expect((await (await request('GET', `/task-series/${id}/occurrences/2026-11-19`)).json()).occurrence)
      .toMatchObject({ title: '每周整理笔记', skipped: true })

    const items = (await (await request('GET', '/task-occurrences?start=2026-11-16&end=2026-11-25')).json()).items as Array<{ seriesId: string; occurrenceDate: string }>
    expect(new Set(items.map(item => item.occurrenceDate)).size).toBe(items.length)
    expect(items.filter(item => item.occurrenceDate === '2026-11-23').map(item => item.seriesId)).toEqual([nextId])
    expect(items.filter(item => item.seriesId === id).every(item => item.occurrenceDate <= '2026-11-22')).toBe(true)
  })

  it('rejects same-start edits that would rewrite recorded task content', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/task-series/${id}`, { ...seriesFields(), expectedVersion: 0 })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-16/complete`, { expectedVersion: 0 })).status).toBe(200)
    const revision = taskListRevision()
    const rejected = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ title: '被改写的历史任务' }),
      newSeriesId: randomUUID(),
      effectiveDate: '2026-11-16',
      expectedVersion: 1,
    })
    expect(rejected.status).toBe(409)
    expect(await rejected.json()).toEqual({ code: 'diary-task-history-protected' })
    expect(taskListRevision()).toBe(revision)
    expect((await (await request('GET', `/task-series/${id}`)).json()).series).toMatchObject({ title: '每周整理笔记', version: 1 })
    expect((await (await request('GET', `/task-series/${id}/occurrences/2026-11-16`)).json()).occurrence)
      .toMatchObject({ title: '每周整理笔记', completedAt: Date.now() })
  })

  it('rolls back a split when a recorded future state is absent from the new recurrence', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } }),
      expectedVersion: 0,
    })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-20/skip`, { expectedVersion: 0 })).status).toBe(200)
    const revision = taskListRevision()
    const newId = randomUUID()
    const rejected = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ recurrence: { frequency: 'weekly', startDate: '2026-11-18', untilDate: null } }),
      newSeriesId: newId,
      effectiveDate: '2026-11-18',
      expectedVersion: 1,
    })
    expect(rejected.status).toBe(409)
    expect(await rejected.json()).toEqual({ code: 'diary-task-history-protected' })
    expect(taskListRevision()).toBe(revision)
    expect((await (await request('GET', `/task-series/${id}`)).json()).series).toMatchObject({
      recurrence: { untilDate: null }, version: 1,
    })
    expect((await request('GET', `/task-series/${newId}`)).status).toBe(404)
    expect((await (await request('GET', `/task-series/${id}/occurrences/2026-11-20`)).json()).occurrence)
      .toMatchObject({ skipped: true, occurrenceVersion: 1 })
  })

  it('moves a recorded future skip only when the new recurrence preserves its date and content', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } }),
      expectedVersion: 0,
    })).status).toBe(200)
    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-23/skip`, { expectedVersion: 0 })).status).toBe(200)
    const newId = randomUUID()
    const split = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ recurrence: { frequency: 'weekly', startDate: '2026-11-23', untilDate: null } }),
      newSeriesId: newId,
      effectiveDate: '2026-11-23',
      expectedVersion: 1,
    })
    expect(split.status).toBe(200)
    expect((await (await request('GET', `/task-series/${newId}/occurrences/2026-11-23`)).json()).occurrence)
      .toMatchObject({ title: '每周整理笔记', skipped: true, occurrenceVersion: 1 })
  })

  it('keeps three consecutive Series splits disjoint', async () => {
    const firstId = randomUUID()
    expect((await request('PUT', `/task-series/${firstId}`, {
      ...seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-16', untilDate: null } }),
      expectedVersion: 0,
    })).status).toBe(200)

    const secondId = randomUUID()
    expect((await request('PUT', `/task-series/${firstId}`, {
      ...seriesFields({ title: '每周复盘', recurrence: { frequency: 'weekly', startDate: '2026-11-18', untilDate: null } }),
      newSeriesId: secondId,
      effectiveDate: '2026-11-18',
      expectedVersion: 1,
    })).status).toBe(200)

    const thirdId = randomUUID()
    expect((await request('PUT', `/task-series/${secondId}`, {
      ...seriesFields({ title: '每月回顾', recurrence: { frequency: 'monthly', startDate: '2026-11-25', untilDate: null } }),
      newSeriesId: thirdId,
      effectiveDate: '2026-11-25',
      expectedVersion: 1,
    })).status).toBe(200)

    const items = (await (await request('GET', '/task-occurrences?start=2026-11-16&end=2026-11-27')).json()).items as Array<{ seriesId: string; occurrenceDate: string }>
    expect(new Set(items.map(item => item.occurrenceDate)).size).toBe(items.length)
    expect(items.filter(item => item.occurrenceDate === '2026-11-16' || item.occurrenceDate === '2026-11-17')
      .every(item => item.seriesId === firstId)).toBe(true)
    expect(items.filter(item => item.occurrenceDate === '2026-11-18').map(item => item.seriesId)).toEqual([secondId])
    expect(items.filter(item => item.occurrenceDate === '2026-11-25').map(item => item.seriesId)).toEqual([thirdId])
    expect(items.some(item => item.seriesId === firstId && item.occurrenceDate >= '2026-11-18')).toBe(false)
    expect(items.some(item => item.seriesId === secondId && item.occurrenceDate >= '2026-11-25')).toBe(false)
  })

  it('allows only one update at a Series version and does not advance revision for the stale request', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/task-series/${id}`, { ...seriesFields(), expectedVersion: 0 })).status).toBe(200)
    const winner = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ title: '胜出的修改' }),
      newSeriesId: randomUUID(),
      effectiveDate: '2026-11-16',
      expectedVersion: 1,
    })
    expect(winner.status).toBe(200)
    const revision = taskListRevision()
    const stale = await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ title: '过期修改' }),
      newSeriesId: randomUUID(),
      effectiveDate: '2026-11-16',
      expectedVersion: 1,
    })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({ code: 'diary-conflict' })
    expect(taskListRevision()).toBe(revision)
    expect((await (await request('GET', `/task-series/${id}`)).json()).series)
      .toMatchObject({ title: '胜出的修改', version: 2 })
  })

  it('paginates mixed recurrence instances with revision-bound cursors and bounded expansion', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/task-series/${id}`, {
      ...seriesFields({ recurrence: { frequency: 'daily', startDate: '2026-11-01', untilDate: '2027-06-06' } }),
      expectedVersion: 0,
    })).status).toBe(200)
    const start = '2026-11-01'
    const end = '2027-06-06'
    const first = await (await request('GET', `/task-items?start=${start}&end=${end}&status=open`)).json()
    expect(first.items).toHaveLength(200)
    expect(first.items.every((item: { kind: string }) => item.kind === 'recurring')).toBe(true)
    expect(first.nextCursor).toEqual(expect.any(String))
    const cursorPayload = JSON.parse(Buffer.from(first.nextCursor.split('.')[0], 'base64url').toString())
    expect(cursorPayload.id).toMatch(/^[a-f0-9-]+:\d{4}-\d{2}-\d{2}$/)
    const second = await (await request('GET', `/task-items?start=${start}&end=${end}&status=open&cursor=${encodeURIComponent(first.nextCursor)}`)).json()
    expect(second.items).toHaveLength(18)
    expect(second.nextCursor).toBeNull()
    expect(new Set([...first.items, ...second.items].map((item: { id: string }) => item.id)).size).toBe(218)

    const rangeFirst = await (await request('GET', `/task-occurrences?start=${start}&end=${end}`)).json()
    const rangeSecond = await (await request('GET', `/task-occurrences?start=${start}&end=${end}&cursor=${encodeURIComponent(rangeFirst.nextCursor)}`)).json()
    expect([...rangeFirst.items, ...rangeSecond.items]).toHaveLength(218)
    expect((await request('GET', `/task-items?start=2026-01-01&end=2027-01-03`)).status).toBe(400)

    expect((await request('POST', `/task-series/${id}/occurrences/2026-11-01/complete`, { expectedVersion: 0 })).status).toBe(200)
    expect((await request('GET', `/task-items?start=${start}&end=${end}&status=open&cursor=${encodeURIComponent(first.nextCursor)}`)).status).toBe(409)
  })

  it('rejects legacy Event-Todo association writes and keeps date-coincident records independent', async () => {
    const eventId = randomUUID()
    const taskId = randomUUID()
    const sameDate = { ...milestoneFields(), startDate: '2026-11-21', endDate: '2026-11-21' }
    expect((await request('PUT', `/events/${eventId}`, { ...sameDate, expectedVersion: 0 })).status).toBe(200)

    for (const legacyFields of [
      { eventId, occurrenceDate: '2026-11-21' },
      { occurrenceDate: '2026-11-21' },
      { eventId, eventOccurrenceDate: '2026-11-21' },
      { eventOccurrenceDate: '2026-11-21' },
    ]) {
      expect((await request('PUT', `/tasks/${taskId}`, {
        ...fields({ dueDate: '2026-11-21' }), ...legacyFields, expectedVersion: 0,
      })).status).toBe(400)
    }
    expect((await request('PUT', `/task-series/${randomUUID()}`, {
      ...seriesFields(), eventId, expectedVersion: 0,
    })).status).toBe(400)

    const created = await request('PUT', `/tasks/${taskId}`, {
      ...fields({ dueDate: '2026-11-21' }), eventId: null, occurrenceDate: null, eventOccurrenceDate: null, expectedVersion: 0,
    })
    expect(created.status).toBe(200)
    const createdBody = await created.json()
    expect(createdBody.task).not.toHaveProperty('eventId')
    expect(createdBody.task).not.toHaveProperty('eventOccurrenceDate')

    expect((await request('GET', `/events/${eventId}`)).status).toBe(200)
    expect((await request('GET', `/tasks/${taskId}`)).status).toBe(200)
    expect((await request('GET', `/events/${eventId}/tasks?occurrenceDate=2026-11-21`)).status).toBe(404)
    expect((await request('PUT', `/tasks/${taskId}/event-link`, { eventId, expectedVersion: 1 })).status).toBe(404)
    expect((await request('DELETE', `/tasks/${taskId}/event-link`, { expectedVersion: 1 })).status).toBe(404)

    expect((await request('PUT', `/events/${eventId}`, {
      ...sameDate, startDate: '2026-11-22', endDate: '2026-11-22', expectedVersion: 1,
    })).status).toBe(200)
    expect((await request('GET', `/tasks/${taskId}`)).status).toBe(200)
    expect((await request('DELETE', `/events/${eventId}`, { expectedVersion: 2 })).status).toBe(200)
    expect((await request('GET', `/tasks/${taskId}`)).status).toBe(200)

    const retainedEventId = randomUUID()
    expect((await request('PUT', `/events/${retainedEventId}`, { ...sameDate, expectedVersion: 0 })).status).toBe(200)
    expect((await request('DELETE', `/tasks/${taskId}`, { expectedVersion: 1 })).status).toBe(200)
    expect((await request('GET', `/events/${retainedEventId}`)).status).toBe(200)
  })

  it('uses content-free delete tombstones to reject stale task resurrection', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/tasks/${id}`, { ...fields(), expectedVersion: 0 })).status).toBe(200)
    expect((await request('DELETE', `/tasks/${id}`, { expectedVersion: 0 })).status).toBe(400)
    const removed = await request('DELETE', `/tasks/${id}`, { expectedVersion: 1 })
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ ok: true, version: 2 })
    expect((await request('GET', `/tasks/${id}`)).status).toBe(404)
    expect((await request('PUT', `/tasks/${id}`, { ...fields(), expectedVersion: 0 })).status).toBe(409)
    expect((db.prepare('SELECT * FROM diary_task_deleted_records WHERE owner_user_id = ? AND id = ?').get(auth.userId, id) as object)).toBeTruthy()

    const reused = await request('PUT', `/tasks/${id}`, { ...fields({ title: 'Explicitly versioned reuse' }), expectedVersion: 2 })
    expect(reused.status).toBe(200)
    expect((await reused.json()).task).toMatchObject({ title: 'Explicitly versioned reuse', version: 3 })
  })

  it('lists dated and undated tasks with stable cursor pagination and no repeated or missing rows', async () => {
    const total = 203
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const store = diaryTaskStore(db, auth.userId, operation)
      for (let index = 1; index < total; index += 1) {
        store.putTask(randomUUID(), {
          title: `Task ${index}`,
          description: '',
          startDate: null,
          startTime: null,
          dueDate: `2026-11-${String(1 + (index % 17)).padStart(2, '0')}`,
          dueTime: null,
        }, 0)
      }
    })
    await seedLegacyUndatedTask(randomUUID(), 'Task 0', { startDate: '2026-11-19', startTime: '09:00' })
    const first = await (await request('GET', '/tasks/list')).json()
    expect(first.items).toHaveLength(200)
    expect(first.nextCursor).toEqual(expect.any(String))
    const cursorPayload = JSON.parse(Buffer.from(first.nextCursor.split('.')[0], 'base64url').toString())
    expect(cursorPayload).toMatchObject({ v: 1, owner: auth.userId, revision: total - 1, query: { type: 'list' } })
    expect(cursorPayload).toMatchObject({ id: first.items.at(-1).id, dueDate: first.items.at(-1).dueDate })
    const second = await (await request('GET', `/tasks/list?cursor=${encodeURIComponent(first.nextCursor)}`)).json()
    expect(second.items).toHaveLength(3)
    expect(second.nextCursor).toBeNull()
    const ids = [...first.items, ...second.items].map((task: { id: string }) => task.id)
    expect(new Set(ids).size).toBe(total)
    expect(ids).toEqual([...ids].sort((left, right) => {
      const leftTask = [...first.items, ...second.items].find((task: { id: string }) => task.id === left)!
      const rightTask = [...first.items, ...second.items].find((task: { id: string }) => task.id === right)!
      const leftDate = leftTask.dueDate ?? '9999-12-31'
      const rightDate = rightTask.dueDate ?? '9999-12-31'
      return leftDate.localeCompare(rightDate) || left.localeCompare(right)
    }))
    expect((await request('GET', '/tasks/list?offset=0')).status).toBe(400)
    expect((await request('GET', '/tasks/list?cursor=')).status).toBe(400)
    expect((await request('GET', `/tasks/list?cursor=${'x'.repeat(1025)}`)).status).toBe(400)
    const tampered = `${first.nextCursor.slice(0, -1)}${first.nextCursor.endsWith('A') ? 'B' : 'A'}`
    expect((await request('GET', `/tasks/list?cursor=${tampered}`)).status).toBe(400)

    const rangePath = '/tasks?start=2026-11-01&end=2026-11-17'
    const rangeFirst = await (await request('GET', rangePath)).json()
    expect(rangeFirst.items).toHaveLength(200)
    expect(rangeFirst.nextCursor).toEqual(expect.any(String))
    const rangeSecond = await (await request('GET', `${rangePath}&cursor=${encodeURIComponent(rangeFirst.nextCursor)}`)).json()
    expect([...rangeFirst.items, ...rangeSecond.items].map((task: { id: string }) => task.id)).toHaveLength(total - 1)
    expect((await request('GET', `/tasks?start=2026-11-02&end=2026-11-17&cursor=${encodeURIComponent(rangeFirst.nextCursor)}`)).status).toBe(400)
    expect((await request('GET', `/tasks?start=2026-11-01&end=2026-11-17&offset=0`)).status).toBe(400)
    expect((await request('GET', `/tasks?start=2026-11-01&end=2026-11-17&cursor=${encodeURIComponent(first.nextCursor)}`)).status).toBe(400)

    const listRowsBefore = Number((db.prepare('SELECT COUNT(*) AS count FROM diary_tasks WHERE owner_user_id = ?').get(auth.userId) as { count: number }).count)
    const revisionBefore = Number((db.prepare('SELECT revision FROM diary_task_list_revisions WHERE owner_user_id = ?').get(auth.userId) as { revision: number }).revision)
    expect((await request('GET', '/tasks/list?cursor=not-a-cursor')).status).toBe(400)
    expect(Number((db.prepare('SELECT COUNT(*) AS count FROM diary_tasks WHERE owner_user_id = ?').get(auth.userId) as { count: number }).count)).toBe(listRowsBefore)
    expect(Number((db.prepare('SELECT revision FROM diary_task_list_revisions WHERE owner_user_id = ?').get(auth.userId) as { revision: number }).revision)).toBe(revisionBefore)
  })

  it('filters completed state within revision-bound cursor pages without mixing statuses', async () => {
    const total = 402
    const ids: string[] = []
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const store = diaryTaskStore(db, auth.userId, operation)
      // Preserve real encrypted rows and revision updates without flushing
      // hundreds of separate SQLite transactions just to seed the fixture.
      db.transaction(() => {
        for (let index = 0; index < total; index += 1) {
          const id = randomUUID()
          ids.push(id)
          store.putTask(id, { title: `Status ${index}`, description: '', startDate: null, startTime: null, dueDate: '2026-11-18', dueTime: null }, 0)
          if (index % 2 === 1) store.completeTask(id, 1)
        }
      })()
    })

    const openFirstResponse = await request('GET', '/tasks/list?status=open')
    expect(openFirstResponse.status).toBe(200)
    const openFirst = await openFirstResponse.json()
    expect(openFirst.items).toHaveLength(200)
    expect(openFirst.items.every((task: { completedAt: number | null }) => task.completedAt === null)).toBe(true)
    const openCursor = openFirst.nextCursor as string
    const openCursorPayload = JSON.parse(Buffer.from(openCursor.split('.')[0], 'base64url').toString())
    expect(openCursorPayload.query).toEqual({ type: 'list', completed: false })
    const openSecond = await (await request('GET', `/tasks/list?status=open&cursor=${encodeURIComponent(openCursor)}`)).json()
    expect(openSecond.items).toHaveLength(1)
    expect(openSecond.items[0].completedAt).toBeNull()
    expect(openSecond.nextCursor).toBeNull()

    const completedFirst = await (await request('GET', '/tasks/list?status=completed')).json()
    expect(completedFirst.items).toHaveLength(200)
    expect(completedFirst.items.every((task: { completedAt: number | null }) => task.completedAt !== null)).toBe(true)
    const completedCursor = completedFirst.nextCursor as string
    const completedCursorPayload = JSON.parse(Buffer.from(completedCursor.split('.')[0], 'base64url').toString())
    expect(completedCursorPayload.query).toEqual({ type: 'list', completed: true })
    const completedSecond = await (await request('GET', `/tasks/list?status=completed&cursor=${encodeURIComponent(completedCursor)}`)).json()
    expect(completedSecond.items).toHaveLength(1)
    expect(completedSecond.items[0].completedAt).not.toBeNull()
    expect(completedSecond.nextCursor).toBeNull()

    expect((await request('GET', `/tasks/list?status=completed&cursor=${encodeURIComponent(openCursor)}`)).status).toBe(400)
    expect((await request('GET', '/tasks/list?status=unknown')).status).toBe(400)
    expect((await request('POST', `/tasks/${ids[0]}/complete`, { expectedVersion: 1 })).status).toBe(200)
    const staleCursor = await request('GET', `/tasks/list?status=open&cursor=${encodeURIComponent(openCursor)}`)
    expect(staleCursor.status).toBe(409)
    expect(await staleCursor.json()).toEqual({ code: 'diary-task-list-changed' })
  })

  it('queries inclusive date-range boundaries across years and excludes undated tasks', async () => {
    const before = randomUUID()
    const start = randomUUID()
    const end = randomUUID()
    const after = randomUUID()
    const undated = randomUUID()
    const rows = [
      [before, '2025-12-30'], [start, '2025-12-31'], [end, '2026-01-01'], [after, '2026-01-02'], [undated, null],
    ] as const
    for (const [id, dueDate] of rows) {
      if (dueDate === null) await seedLegacyUndatedTask(id, id)
      else expect((await request('PUT', `/tasks/${id}`, { ...fields({ title: id, dueDate, dueTime: null }), expectedVersion: 0 })).status).toBe(200)
    }
    const boundary = await request('GET', '/tasks?start=2025-12-31&end=2026-01-01')
    expect(boundary.status).toBe(200)
    expect((await boundary.json()).items.map((task: { id: string }) => task.id)).toEqual([start, end])
    expect((await request('GET', '/tasks?start=2026-02-30&end=2026-03-01')).status).toBe(400)
    expect((await request('GET', '/tasks?start=2026-11-17&end=2026-11-16')).status).toBe(400)
  })

  it('invalidates cursors after every task mutation and isolates revisions by owner', async () => {
    const ids = Array.from({ length: 201 }, () => randomUUID())
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const store = diaryTaskStore(db, auth.userId, operation)
      for (const [index, id] of ids.entries()) {
        store.putTask(id, { title: `Revision ${index}`, description: '', startDate: null, startTime: null, dueDate: '2026-12-01', dueTime: null }, 0)
      }
    })
    const readRevision = (owner = auth.userId) => Number((db.prepare(
      'SELECT revision FROM diary_task_list_revisions WHERE owner_user_id = ?',
    ).get(owner) as { revision: number } | undefined)?.revision ?? 0)
    const firstPage = await (await request('GET', '/tasks/list')).json()
    expect(firstPage.items).toHaveLength(200)
    expect(firstPage.nextCursor).toEqual(expect.any(String))

    const ownerB = Number(db.prepare(`INSERT INTO users (username, username_normalized, password_hash, disabled, created_at, updated_at)
      VALUES (?, ?, ?, 0, ?, ?)`).run('task-revision-owner-b', 'task-revision-owner-b', 'test', Date.now(), Date.now()).lastInsertRowid)
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      diaryTaskStore(db, ownerB, operation).putTask(randomUUID(), {
        title: 'Other owner task', description: '', startDate: null, startTime: null, dueDate: '2026-12-01', dueTime: null,
      }, 0)
    })
    expect(readRevision(ownerB)).toBe(1)
    expect(readRevision()).toBe(201)
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      expect(() => diaryTaskStore(db, ownerB, operation).listTasks(firstPage.nextCursor)).toThrow(DiaryTaskCursorError)
    })
    const pageTwoBeforeOwnerChange = await request('GET', `/tasks/list?cursor=${encodeURIComponent(firstPage.nextCursor)}`)
    expect(pageTwoBeforeOwnerChange.status).toBe(200)

    const expectCursorInvalidated = async (cursor: string) => {
      const response = await request('GET', `/tasks/list?cursor=${encodeURIComponent(cursor)}`)
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ code: 'diary-task-list-changed' })
    }
    let revision = readRevision()
    const createdId = randomUUID()
    expect((await request('PUT', `/tasks/${createdId}`, { ...fields(), expectedVersion: 0 })).status).toBe(200)
    expect(readRevision()).toBe(revision + 1)
    await expectCursorInvalidated(firstPage.nextCursor)

    const secondPage = await (await request('GET', '/tasks/list')).json()
    revision = readRevision()
    expect((await request('DELETE', `/tasks/${ids[0]}`, { expectedVersion: 1 })).status).toBe(200)
    expect(readRevision()).toBe(revision + 1)
    await expectCursorInvalidated(secondPage.nextCursor)

    const thirdPage = await (await request('GET', '/tasks/list')).json()
    revision = readRevision()
    expect((await request('PUT', `/tasks/${ids[1]}`, {
      ...fields({ title: 'Moved to another due date', dueDate: '2027-01-01', dueTime: null }), expectedVersion: 1,
    })).status).toBe(200)
    expect(readRevision()).toBe(revision + 1)
    await expectCursorInvalidated(thirdPage.nextCursor)

    const fourthPage = await (await request('GET', '/tasks/list')).json()
    revision = readRevision()
    expect((await request('POST', `/tasks/${ids[2]}/complete`, { expectedVersion: 1 })).status).toBe(200)
    expect(readRevision()).toBe(revision + 1)
    await expectCursorInvalidated(fourthPage.nextCursor)

    const fifthPage = await (await request('GET', '/tasks/list')).json()
    revision = readRevision()
    expect((await request('POST', `/tasks/${ids[2]}/reopen`, { expectedVersion: 2 })).status).toBe(200)
    expect(readRevision()).toBe(revision + 1)
    await expectCursorInvalidated(fifthPage.nextCursor)

    const beforeCasFailure = readRevision()
    expect((await request('PUT', `/tasks/${ids[2]}`, { ...fields(), expectedVersion: 1 })).status).toBe(409)
    expect(readRevision()).toBe(beforeCasFailure)

    db.prepare('UPDATE diary_task_list_revisions SET revision = ? WHERE owner_user_id = ?').run(Number.MAX_SAFE_INTEGER, auth.userId)
    const beforeExhaustion = db.prepare('SELECT version, encrypted_fields FROM diary_tasks WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, ids[2]) as { version: number; encrypted_fields: Buffer }
    const exhausted = await request('PUT', `/tasks/${ids[2]}`, {
      ...fields({ title: 'Revision exhausted' }), expectedVersion: 3,
    })
    expect(exhausted.status).toBe(503)
    expect(db.prepare('SELECT version, encrypted_fields FROM diary_tasks WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, ids[2])).toEqual(beforeExhaustion)
    expect(readRevision()).toBe(Number.MAX_SAFE_INTEGER)
    expect(readRevision(ownerB)).toBe(1)
  })

  it('calculates overdue by due date and ignores the due-time threshold', async () => {
    const id = randomUUID()
    await request('PUT', `/tasks/${id}`, { ...fields({ dueDate: '2026-11-15', dueTime: '23:59' }), expectedVersion: 0 })
    const overdue = await request('GET', `/tasks/${id}`)
    const task = (await overdue.json()).task
    expect(task).toMatchObject({ dueDate: '2026-11-15', dueTime: '23:59', completedAt: null })
    expect(isTaskOverdue(task, '2026-11-16')).toBe(true)
    expect(isTaskOverdue(task, '2026-11-15')).toBe(false)
    expect(isTaskOverdue({ ...task, completedAt: Date.now() }, '2026-11-16')).toBe(false)
  })

  it('scopes identical task IDs by owner and authenticates the owner in ciphertext', async () => {
    const id = randomUUID()
    expect((await request('PUT', `/tasks/${id}`, { ...fields(), expectedVersion: 0 })).status).toBe(200)
    const ownerRow = db.prepare('SELECT * FROM diary_tasks WHERE owner_user_id = ? AND id = ?').get(auth.userId, id) as { encrypted_fields: Buffer; version: number }
    const owner2 = Number(db.prepare(`INSERT INTO users (username, username_normalized, password_hash, disabled, created_at, updated_at)
      VALUES (?, ?, ?, 0, ?, ?)`).run('second-task-owner', 'second-task-owner', 'test', Date.now(), Date.now()).lastInsertRowid)
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const owner2Store = diaryTaskStore(db, owner2, operation)
      expect(owner2Store.getTask(id)).toBeNull()
      const otherOnlyId = randomUUID()
      owner2Store.putTask(otherOnlyId, {
        title: 'Private to other owner', description: '', startDate: null, startTime: null, dueDate: '2026-11-17', dueTime: null,
      }, 0)
      const other = owner2Store.putTask(id, {
        title: 'Other owner task', description: '', startDate: null, startTime: null, dueDate: '2026-11-17', dueTime: null,
      }, 0)
      expect(other.title).toBe('Other owner task')
      expect(diaryTaskStore(db, auth.userId, operation).getTask(id)?.title).toBe('Buy groceries')

      const otherRow = db.prepare('SELECT * FROM diary_tasks WHERE owner_user_id = ? AND id = ?').get(owner2, id) as { encrypted_fields: Buffer; version: number }
      db.prepare('UPDATE diary_tasks SET encrypted_fields = ? WHERE owner_user_id = ? AND id = ?').run(ownerRow.encrypted_fields, owner2, id)
      expect(() => owner2Store.getTask(id)).toThrow()
      db.prepare('UPDATE diary_tasks SET encrypted_fields = ? WHERE owner_user_id = ? AND id = ?').run(otherRow.encrypted_fields, owner2, id)
      expect((owner2Store.listTasks().items).some(task => task.id === otherOnlyId)).toBe(true)
    })
    const foreignTaskId = db.prepare('SELECT id FROM diary_tasks WHERE owner_user_id = ? AND id <> ? ORDER BY id LIMIT 1').get(owner2, id) as { id: string }
    expect((await request('GET', `/tasks/${foreignTaskId.id}`)).status).toBe(404)
    expect((await request('DELETE', `/tasks/${foreignTaskId.id}`, { expectedVersion: 1 })).status).toBe(404)
    expect(db.prepare('SELECT id FROM diary_tasks WHERE owner_user_id = ? AND id = ?').get(owner2, foreignTaskId.id)).toBeTruthy()
  })

  it('rejects tampered ciphertext and inconsistent plaintext due-date indexes', async () => {
    const first = randomUUID()
    const second = randomUUID()
    const third = randomUUID()
    const fourth = randomUUID()
    await request('PUT', `/tasks/${first}`, { ...fields(), expectedVersion: 0 })
    await request('PUT', `/tasks/${second}`, { ...fields(), expectedVersion: 0 })
    await seedLegacyUndatedTask(third, 'Legacy task with null due date')
    await request('PUT', `/tasks/${fourth}`, { ...fields(), expectedVersion: 0 })
    const firstCipher = (db.prepare('SELECT encrypted_fields FROM diary_tasks WHERE id = ?').get(first) as { encrypted_fields: Buffer }).encrypted_fields
    db.prepare('UPDATE diary_tasks SET encrypted_fields = ? WHERE id = ?').run(firstCipher, second)
    expect((await request('GET', `/tasks/${second}`)).status).toBe(503)
    db.prepare('UPDATE diary_tasks SET due_date = ? WHERE id = ?').run('2026-11-18', third)
    expect((await request('GET', `/tasks/${third}`)).status).toBe(503)
    db.prepare('UPDATE diary_tasks SET version = 2 WHERE id = ?').run(fourth)
    expect((await request('GET', `/tasks/${fourth}`)).status).toBe(503)

    const encrypted = db.prepare('SELECT encrypted_fields FROM diary_tasks WHERE id = ?').get(first) as { encrypted_fields: Buffer }
    const changed = Buffer.from(encrypted.encrypted_fields)
    changed[changed.length - 1] = changed[changed.length - 1]! ^ 1
    db.prepare('UPDATE diary_tasks SET encrypted_fields = ? WHERE id = ?').run(changed, first)
    expect((await request('GET', `/tasks/${first}`)).status).toBe(503)
  })

  it('requires authentication and an unlocked Diary session for every Todo API operation', async () => {
    const id = randomUUID()
    const lockedRequests: Array<[string, string, unknown?]> = [
      ['GET', '/tasks/list'],
      ['GET', '/tasks/undated'],
      ['POST', '/tasks/search', { query: 'private' }],
      ['GET', '/tasks?start=2026-11-01&end=2026-11-30'],
      ['GET', `/tasks/${id}`],
      ['GET', `/task-series/${id}`],
      ['GET', `/task-series/${id}/search-target`],
      ['GET', `/task-series/${id}/occurrences/2026-11-17`],
      ['GET', '/task-occurrences?start=2026-11-01&end=2026-11-30'],
      ['GET', '/task-items?start=2026-11-01&end=2026-11-30'],
      ['PUT', `/tasks/${id}`, { ...fields(), expectedVersion: 0 }],
      ['PUT', `/task-series/${id}`, { ...seriesFields(), expectedVersion: 0 }],
      ['POST', `/task-series/${id}/occurrences/2026-11-17/complete`, { expectedVersion: 0 }],
      ['POST', `/tasks/${id}/complete`, { expectedVersion: 1 }],
      ['POST', `/tasks/${id}/reopen`, { expectedVersion: 2 }],
      ['DELETE', `/tasks/${id}`, { expectedVersion: 1 }],
    ]
    for (const [method, route, body] of lockedRequests) {
      const locked = await request(method, route, body, false)
      expect(locked.status, `${method} ${route}`).toBe(423)
      expect(locked.headers.get('cache-control')).toBe('no-store')
    }
    const noAuth = await app.fetch(jsonRequest(`${base}/tasks/list`, { method: 'GET', origin: auth.runtime.config.publicOrigin }))
    expect(noAuth.status).toBe(401)
    expect(noAuth.headers.get('cache-control')).toBe('no-store')
  })

  it('drains in-flight Todo writes before lock and logout invalidation, then rejects old capabilities', async () => {
    const createBlockedWrite = (id: string, title: string) => {
      const bodyReadStarted = deferred<void>()
      const releaseBody = deferred<void>()
      let pulled = false
      const jsonBody = JSON.stringify({ ...fields({ title }), expectedVersion: 0 })
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (pulled) return
          pulled = true
          bodyReadStarted.resolve()
          await releaseBody.promise
          controller.enqueue(new TextEncoder().encode(jsonBody))
          controller.close()
        },
      }, { highWaterMark: 0 })
      const raw = new Request(`http://localhost${base}/tasks/${id}`, {
        method: 'PUT',
        headers: {
          Origin: auth.runtime.config.publicOrigin,
          'Content-Type': 'application/json',
          'Content-Length': String(new TextEncoder().encode(jsonBody).length),
        },
        body: stream,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' })
      return {
        response: app.fetch(withDiaryCapability(auth, raw, capability)),
        bodyReadStarted: bodyReadStarted.promise,
        releaseBody: () => releaseBody.resolve(),
      }
    }
    const rowCount = () => Number((db.prepare(
      'SELECT COUNT(*) AS count FROM diary_tasks WHERE owner_user_id = ?',
    ).get(auth.userId) as { count: number }).count)
    const revision = () => Number((db.prepare(
      'SELECT revision FROM diary_task_list_revisions WHERE owner_user_id = ?',
    ).get(auth.userId) as { revision: number } | undefined)?.revision ?? 0)

    const firstId = randomUUID()
    const firstWrite = createBlockedWrite(firstId, 'Write leased before lock')
    await firstWrite.bodyReadStarted
    let lockSettled = false
    const lock = auth.runtime.diaryAccess.lock(auth.session.id).then((result) => {
      lockSettled = true
      return result
    })
    expect(lockSettled).toBe(false)
    expect((await request('GET', '/tasks/list')).status).toBe(423)
    expect(rowCount()).toBe(0)
    firstWrite.releaseBody()
    const firstResponse = await firstWrite.response
    expect(firstResponse.status).toBe(200)
    expect((await firstResponse.json()).task.title).toBe('Write leased before lock')
    await expect(lock).resolves.toEqual({ state: 'LOCKED' })
    expect(lockSettled).toBe(true)
    expect(rowCount()).toBe(1)
    expect(revision()).toBe(1)
    const oldRead = await request('GET', `/tasks/${firstId}`)
    expect(oldRead.status).toBe(423)
    expect(await oldRead.json()).toEqual({ code: 'diary-locked' })
    expect((await request('PUT', `/tasks/${randomUUID()}`, { ...fields(), expectedVersion: 0 })).status).toBe(423)
    expect(rowCount()).toBe(1)

    capability = (await auth.runtime.diaryAccess.unlock(auth.session.id, accessPassword)).capability
    const secondId = randomUUID()
    const secondWrite = createBlockedWrite(secondId, 'Write leased before logout')
    await secondWrite.bodyReadStarted
    let invalidationSettled = false
    const invalidation = auth.runtime.diaryAccess.invalidateAuthSession(auth.session.id).then(() => {
      invalidationSettled = true
    })
    expect(invalidationSettled).toBe(false)
    expect((await request('GET', '/tasks/list')).status).toBe(423)
    secondWrite.releaseBody()
    const secondResponse = await secondWrite.response
    expect(secondResponse.status).toBe(200)
    expect((await secondResponse.json()).task.title).toBe('Write leased before logout')
    await invalidation
    expect(invalidationSettled).toBe(true)
    expect(rowCount()).toBe(2)
    expect(revision()).toBe(2)
    expect((await request('GET', `/tasks/${secondId}`)).status).toBe(423)
    expect((await request('DELETE', `/tasks/${firstId}`, { expectedVersion: 1 })).status).toBe(423)
    expect(rowCount()).toBe(2)
  })

  it('preserves Diary rows and task migration tombstones when upgrading from version 46', async () => {
    const dayDate = '2026-11-15'
    const eventId = randomUUID()
    const taskId = randomUUID()
    const savedDay = await request('PUT', `/days/${dayDate}`, { moodId: null, entries: ['Existing diary entry'], expectedVersion: 0 })
    expect(savedDay.status).toBe(200)
    const eventFields = {
      title: 'Existing anniversary', description: '', emoji: '🎉', type: 'anniversary',
      startDate: '2026-11-14', endDate: '2026-11-14', startTime: null, endTime: null,
      allDay: true, recurrence: 'none', showCountdown: false, isPrimary: false,
    }
    expect((await request('PUT', `/events/${eventId}`, { ...eventFields, expectedVersion: 0 })).status).toBe(200)
    expect((await request('DELETE', `/events/${eventId}`, { expectedVersion: 1 })).status).toBe(200)
    const birthLunarYear = 1951
    const birthdayDate = lunarToSolar({ year: birthLunarYear, month: 10, day: 7, isLeapMonth: false })
    expect(birthdayDate).not.toBeNull()
    const birthdayId = randomUUID()
    const birthdayRule = {
      calendar: 'chinese',
      lunarMonth: 10,
      lunarDay: 7,
      isLeapMonth: false,
      leapMonthPolicy: 'regular-month',
      shortMonthPolicy: 'last-day',
    }
    expect((await request('PUT', `/events/${birthdayId}`, {
      title: 'Grandpa', description: '', emoji: '🎂', type: 'birthday',
      startDate: birthdayDate, endDate: birthdayDate, startTime: null, endTime: null,
      allDay: true, dateRule: birthdayRule, birthday: { birthLunarYear }, recurrence: 'yearly',
      showCountdown: true, isPrimary: false, expectedVersion: 0,
    })).status).toBe(200)

    removeLedgerRecoverySchemaFromFixture()
    removeAiProfileModelFieldsFromFixture()
    removeLaterWorkspaceSchemaFromFixture()
    db.exec('DROP TRIGGER IF EXISTS diary_events_mark_attachments_deleting; DROP TABLE IF EXISTS diary_event_attachments; DROP TABLE diary_task_occurrences; DROP TABLE diary_task_series_deleted_records; DROP TABLE diary_task_series; DROP TABLE diary_task_list_cursor_key; DROP TABLE diary_task_list_revisions; DROP TABLE diary_task_deleted_records; DROP TABLE diary_tasks; DROP TABLE IF EXISTS ai_finance_skill_tombstones; DROP TABLE IF EXISTS ai_finance_skills; DROP TABLE IF EXISTS ai_finance_memory_tombstones; DROP TABLE IF EXISTS ai_finance_memory; DROP TABLE IF EXISTS note_batch_journal; UPDATE schema_version SET version = 46')
    database.applyMigrations(db)

    expect((await (await request('GET', `/days/${dayDate}`)).json()).day.entries).toEqual(['Existing diary entry'])
    expect((await request('GET', `/events/${eventId}`)).status).toBe(404)
    expect((await request('PUT', `/events/${eventId}`, { ...eventFields, expectedVersion: 1 })).status).toBe(409)
    expect((await (await request('GET', `/events/${birthdayId}`)).json()).event).toMatchObject({
      type: 'birthday',
      birthday: { birthLunarYear },
      startDate: birthdayDate,
      dateRule: birthdayRule,
    })
    expect((await request('GET', `/tasks/${taskId}`)).status).toBe(404)
    expect(db.prepare("SELECT version FROM diary_deleted_records WHERE owner_user_id = ? AND kind = 'event' AND id = ?").get(auth.userId, eventId)).toMatchObject({ version: 2 })
    expect(db.prepare("SELECT version FROM schema_version").get()).toMatchObject({ version: LATEST_SCHEMA_VERSION })
  })

  it('adds the list revision foundation without changing existing Todo ciphertext or version', async () => {
    const id = randomUUID()
    const saved = await request('PUT', `/tasks/${id}`, { ...fields(), expectedVersion: 0 })
    expect(saved.status).toBe(200)
    const task = (await saved.json()).task
    const before = db.prepare('SELECT owner_user_id, id, due_date, encrypted_fields, version FROM diary_tasks WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, id) as { owner_user_id: number; id: string; due_date: string; encrypted_fields: Buffer; version: number }

    removeLedgerRecoverySchemaFromFixture()
    removeAiProfileModelFieldsFromFixture()
    removeLaterWorkspaceSchemaFromFixture()
    db.exec('DROP TRIGGER IF EXISTS diary_events_mark_attachments_deleting; DROP TABLE IF EXISTS diary_event_attachments; DROP TABLE diary_task_occurrences; DROP TABLE diary_task_series_deleted_records; DROP TABLE diary_task_series; DROP TABLE diary_task_list_cursor_key; DROP TABLE diary_task_list_revisions; DROP TABLE IF EXISTS ai_finance_skill_tombstones; DROP TABLE IF EXISTS ai_finance_skills; DROP TABLE IF EXISTS ai_finance_memory_tombstones; DROP TABLE IF EXISTS ai_finance_memory; DROP TABLE IF EXISTS note_batch_journal; UPDATE schema_version SET version = 47')
    database.applyMigrations(db)

    const after = db.prepare('SELECT owner_user_id, id, due_date, encrypted_fields, version FROM diary_tasks WHERE owner_user_id = ? AND id = ?')
      .get(auth.userId, id) as typeof before
    expect(after).toEqual(before)
    expect((await (await request('GET', `/tasks/${id}`)).json()).task).toEqual(task)
    expect((await (await request('GET', '/tasks/list')).json()).items).toContainEqual(task)
    expect(db.prepare('SELECT version FROM schema_version').get()).toMatchObject({ version: LATEST_SCHEMA_VERSION })
    expect((db.prepare('SELECT revision FROM diary_task_list_revisions WHERE owner_user_id = ?').get(auth.userId) as { revision: number }).revision).toBe(0)
  })
})
