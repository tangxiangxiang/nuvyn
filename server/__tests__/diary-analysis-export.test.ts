import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIARY_ANALYSIS_CATEGORIES } from '../../shared/diaryAnalysis'
import { lunarToSolar } from '../../shared/lunarCalendar'
import app from '../index'
import { closeAuthTestContext, createAuthenticatedTestContext, jsonRequest, unlockDiaryAccessForTesting, withAuthCookie, withDiaryCapability, type AuthenticatedTestContext } from './helpers/auth'

let db: Database.Database
let auth: AuthenticatedTestContext
let capability: string
const categories = DIARY_ANALYSIS_CATEGORIES

function request(method: string, path: string, body: unknown, unlocked = true, timezone = 'Asia/Shanghai') {
  const req = jsonRequest(`/api/diary/life${path}`, { method, body, origin: auth.runtime.config.publicOrigin })
  const headers = new Headers(req.headers)
  headers.set('X-Diary-Time-Zone', timezone)
  const zoned = new Request(req, { headers })
  return app.fetch(unlocked ? withDiaryCapability(auth, zoned, capability) : withAuthCookie(auth, zoned))
}

function exportRequest(body: unknown, unlocked = true, timezone?: string) {
  return request('POST', '/analysis-export', body, unlocked, timezone)
}

async function write(path: string, data: unknown, method = 'PUT') {
  const response = await request(method, path, data)
  expect(response.status, path).toBe(200)
  return response.json()
}

describe('Diary JSON analysis export', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-31T16:01:00Z'))
    db = new Database(':memory:')
    auth = createAuthenticatedTestContext({ db })
    capability = await unlockDiaryAccessForTesting(auth)
  })

  afterEach(() => {
    vi.useRealTimers()
    closeAuthTestContext(auth)
    db.close()
  })

  it('requires a live Diary capability and validates custom ranges and categories', async () => {
    const locked = await exportRequest({ mode: 'year', categories }, false)
    expect(locked.status).toBe(423)
    expect(locked.headers.get('Cache-Control')).toBe('no-store')
    const unauthenticated = await app.fetch(jsonRequest('/api/diary/life/analysis-export', {
      method: 'POST', body: { mode: 'all', categories }, origin: auth.runtime.config.publicOrigin,
    }))
    expect(unauthenticated.status).toBe(401)

    for (const body of [
      { mode: 'unknown', categories },
      { mode: 'year', categories: [] },
      { mode: 'year', categories: ['diary', 'diary'] },
      { mode: 'year', categories: ['other'] },
      { mode: 'year', categories, start: '2026-01-01' },
      { mode: 'custom', categories, start: '2024-02-30', end: '2026-01-01' },
      { mode: 'custom', categories, start: '2026-02-01', end: '2026-01-01' },
      { mode: 'custom', categories, start: '2026-02-01', end: '2026-02-02' },
    ]) expect((await exportRequest(body)).status).toBe(400)
    expect((await exportRequest({ mode: 'year', categories }, true, 'Mars/Olympus')).status).toBe(400)
  })

  it('uses the Diary timezone at midnight and preserves omission, empty arrays and all-history range semantics', async () => {
    for (let mask = 1; mask < 8; mask++) {
      const selected = categories.filter((_, index) => mask & (1 << index))
      const response = await exportRequest({ mode: 'all', categories: selected })
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      const data = await response.json()
      expect(data).toMatchObject({
        version: 1, timezone: 'Asia/Shanghai', exportedAt: '2026-02-01T00:01:00+08:00',
        range: { mode: 'all', start: null, end: '2026-02-01' },
      })
      for (const category of categories) {
        if (selected.includes(category)) expect(data[category]).toEqual([])
        else expect(data).not.toHaveProperty(category)
      }
    }
    for (const [mode, timezone, start, end] of [
      ['month', 'Asia/Shanghai', '2026-02-01', '2026-02-01'],
      ['month', 'America/Los_Angeles', '2026-01-01', '2026-01-31'],
      ['year', 'Asia/Shanghai', '2026-01-01', '2026-02-01'],
    ]) {
      expect(await (await exportRequest({ mode, categories }, true, timezone)).json()).toMatchObject({ range: { mode, start, end } })
    }
  })

  it('preserves original ordered text, mood-only and attachment-only days without exposing internal data', async () => {
    await write('/days/2024-02-29', { moodId: null, entries: [' 第一句  ', '第二句\n保留换行'], expectedVersion: 0 })
    await write('/days/2025-12-31', { moodId: 'happy', entries: [], expectedVersion: 0 })
    await write('/days/2026-02-01', { moodId: 'happy', entries: [], expectedVersion: 0 })
    const privateId = randomUUID()
    await auth.runtime.diaryAccess.withBodyOperation(auth.session.id, capability, operation => {
      const date = '2026-01-01'
      const encrypted = operation.life!.encrypt({ moodId: null, entries: [] }, JSON.stringify([auth.userId, 'day', date, 1]))
      db.prepare('INSERT INTO diary_days (owner_user_id, date, encrypted_fields, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)')
        .run(auth.userId, date, encrypted, Date.now(), Date.now())
      db.prepare(`INSERT INTO diary_day_attachments (id, owner_user_id, day_date, encrypted_metadata, status, created_at)
        VALUES (?, ?, ?, ?, 'attached', ?)`).run(privateId, auth.userId, date, Buffer.from('/private/images/private.png'), Date.now())
    })
    const result = await exportRequest({ mode: 'custom', categories: ['diary'], start: '2024-02-29', end: '2026-01-01' })
    expect(await result.json()).toEqual({
      version: 1, exportedAt: '2026-02-01T00:01:00+08:00', timezone: 'Asia/Shanghai',
      range: { mode: 'custom', start: '2024-02-29', end: '2026-01-01' },
      diary: [
        { date: '2024-02-29', mood: null, entries: [' 第一句  ', '第二句\n保留换行'] },
        { date: '2025-12-31', mood: 'happy', entries: [] },
        { date: '2026-01-01', mood: null, entries: [], attachmentCount: 1 },
      ],
    })
    const all = await (await exportRequest({ mode: 'all', categories: ['diary'] })).json()
    expect(all.range.start).toBe('2024-02-29')
    expect(all.diary.at(-1).date).toBe('2026-02-01')
    expect(JSON.stringify(all)).not.toMatch(new RegExp(`${privateId}|private.png|encrypted|version":(?!1)`))
  })

  it('includes intersecting one-off Events and life periods, and excludes all yearly and future events', async () => {
    const base = { title: 'Birthday party venue purchase', type: 'milestone', emoji: '🎂', description: 'A real one-off event', allDay: true,
      recurrence: 'none', startDate: '2026-02-01', endDate: '2026-02-01', startTime: null, endTime: null, showCountdown: false, isPrimary: false, expectedVersion: 0 }
    const putEvent = (fields: Record<string, unknown> = {}) => write(`/events/${randomUUID()}`, { ...base, ...fields })
    await putEvent()
    await putEvent({ title: 'First job', type: 'period', startDate: '2024-07-01', endDate: null })
    await putEvent({ title: 'Earlier life stage', type: 'period', startDate: '2025-07-01', endDate: '2026-01-01' })
    await putEvent({ title: 'Future milestone', startDate: '2026-02-02', endDate: '2026-02-02' })
    await putEvent({ title: 'Anniversary reminder', type: 'anniversary', recurrence: 'yearly' })
    const lunar = lunarToSolar({ year: 2025, month: 1, day: 1, isLeapMonth: false })!
    await putEvent({
      title: 'Lunar birthday', type: 'birthday', recurrence: 'yearly', startDate: lunar, endDate: lunar,
      birthday: { birthLunarYear: 2025 },
      dateRule: { calendar: 'chinese', lunarMonth: 1, lunarDay: 1, isLeapMonth: false, leapMonthPolicy: 'regular-month', shortMonthPolicy: 'last-day' },
    })
    const result = await (await exportRequest({ mode: 'year', categories: ['events'] })).json()
    expect(result.events.map((event: { title: string }) => event.title)).toEqual(['First job', 'Earlier life stage', base.title])
    expect(result.events[0]).toMatchObject({ type: 'period', startDate: '2024-07-01', endDate: null })
    expect(result.events[2]).not.toHaveProperty('completed')
    expect(result.events[2]).not.toHaveProperty('recurrence')
  })

  it('selects one-off tasks by due date, completion, overlap and overdue cutoff without inventing historical states', async () => {
    vi.setSystemTime(new Date('2025-12-01T00:00:00Z'))
    const base = { title: '', description: '', startDate: null, startTime: null, dueDate: '2026-01-05', dueTime: null, expectedVersion: 0 }
    const putTask = async (title: string, fields: Record<string, unknown> = {}) => {
      const id = randomUUID()
      await write(`/tasks/${id}`, { ...base, ...fields, title })
      return id
    }
    const complete = (id: string) => write(`/tasks/${id}/complete`, { expectedVersion: 1 }, 'POST')
    await putTask('Overdue at range end', { dueDate: '2025-12-20' })
    const late = await putTask('Completed across months', { dueDate: '2025-12-27' })
    await putTask('Overlapping', { startDate: '2025-12-28', dueDate: '2026-02-03' })
    const onTime = await putTask('On time', { dueTime: '09:00' })
    const later = await putTask('Completed after range', { dueDate: '2026-01-31' })
    await putTask('Future task', { dueDate: '2026-02-03' })
    vi.setSystemTime(new Date('2026-01-05T01:00:00Z'))
    await complete(late)
    await complete(onTime)
    vi.setSystemTime(new Date('2026-02-01T02:00:00Z'))
    await complete(later)
    const result = await (await exportRequest({ mode: 'custom', categories: ['todo'], start: '2026-01-01', end: '2026-01-31' })).json()
    expect(result.todo).toMatchObject([
      { kind: 'one-off', title: 'Overdue at range end', status: 'overdue', completedAt: null },
      { title: 'Completed across months', status: 'completed-late', completedAt: '2026-01-05T09:00:00+08:00' },
      { title: 'On time', status: 'completed' },
      { title: 'Completed after range', status: 'completed-late', completedAt: '2026-02-01T10:00:00+08:00' },
      { title: 'Overlapping', status: 'pending' },
    ])
    expect(result.taskStateSemantics).toContain('not a snapshot at range end')
  })

  it('returns an explicit size error rather than truncating recurrence expansion', async () => {
    await write(`/task-series/${randomUUID()}`, {
      title: 'Long-running daily task', description: '', dueTime: null, expectedVersion: 0,
      recurrence: { frequency: 'daily', startDate: '1600-01-01', untilDate: null },
    })
    const response = await exportRequest({ mode: 'all', categories: ['todo'] })
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ code: 'diary-analysis-export-too-large' })
  })

  it('keeps saved recurring task history across edits and stops, without generating dates after today', async () => {
    const previous = randomUUID()
    const next = randomUUID()
    const base = { title: 'Daily reading', description: 'Read one chapter', dueTime: null, expectedVersion: 0 }
    await write(`/task-series/${previous}`, {
      ...base, recurrence: { frequency: 'daily', startDate: '2026-01-28', untilDate: null },
    })
    await write(`/task-series/${previous}/occurrences/2026-01-28/complete`, { expectedVersion: 0 }, 'POST')
    await write(`/task-series/${previous}/occurrences/2026-01-29/skip`, { expectedVersion: 0 }, 'POST')
    await write(`/task-series/${previous}`, {
      ...base, title: 'Weekly reading', recurrence: { frequency: 'weekly', startDate: '2026-01-31', untilDate: null },
      effectiveDate: '2026-01-31', newSeriesId: next, expectedVersion: 1,
    })
    await write(`/task-series/${next}/stop`, { effectiveDate: '2026-02-07', expectedVersion: 1 }, 'POST')
    const changes = db.prepare('SELECT total_changes() AS count').get()
    const result = await (await exportRequest({ mode: 'all', categories: ['todo'] })).json()
    expect(db.prepare('SELECT total_changes() AS count').get()).toEqual(changes)
    expect(result.range).toEqual({ mode: 'all', start: '2026-01-28', end: '2026-02-01' })
    expect(result.todo).toMatchObject([
      { kind: 'recurring', title: 'Daily reading', recurrence: { frequency: 'daily', untilDate: '2026-01-30' }, occurrences: [
        { date: '2026-01-28', status: 'completed', completedAt: '2026-02-01T00:01:00+08:00' },
        { date: '2026-01-29', status: 'skipped', completedAt: null },
        { date: '2026-01-30', status: 'pending', completedAt: null },
      ] },
      { kind: 'recurring', title: 'Weekly reading', effectiveFrom: '2026-01-31', recurrence: { untilDate: '2026-02-07' },
        occurrences: [{ date: '2026-01-31', status: 'pending', completedAt: null }] },
    ])
  })
})
