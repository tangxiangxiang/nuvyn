import type { Database } from 'better-sqlite3'
import type { DiaryBodyOperation } from './diaryAccess/service.js'
import { civilDate, displayEventTitle, nextOccurrence, occursOn, parseDay, parseEvent, parseLegacySchedule, type DiaryDay, type DiaryEvent, type DiaryEventSearchItem, type DiaryEventSearchPage, type DiarySearchItem, type DiarySearchPage, type DayFields, type EventFields } from '../shared/diaryLife.js'
import { formatLunarRule } from '../shared/lunarCalendar.js'
import { isDiaryAttachmentMimeType, MAX_DIARY_DAY_ATTACHMENTS } from '../shared/diaryAttachments.js'
import { DiaryAttachmentError, listDiaryDayAttachments } from './diaryAttachments/service.js'
import type { ProjectPickerReference } from '../shared/projects.js'
import { diaryRecordSearchMatch, diarySearchSnippet, searchDiaryByPriority } from './diarySearch.js'

export class DiaryConflict extends Error {}
type Row = { id: string; date: string; start_date: string; end_date: string | null; recurrence: string; encrypted_fields: Buffer; version: number; created_at: number; updated_at: number }
const EVENT_TYPE_LABEL: Record<EventFields['type'], string> = {
  birthday: '生日',
  anniversary: '纪念日',
  milestone: '人生时刻',
  period: '人生阶段',
}

function eventSearchTargetDate(value: DiaryEvent, today: string): string | null {
  if (value.type === 'period') return value.startDate
  if (value.recurrence === 'none') return value.startDate
  if (occursOn(value, today)) return today
  return nextOccurrence(value, today)
}

function eventSearchSubtitle(value: DiaryEvent, targetDate: string | null): string {
  const label = value.legacySchedule ? '旧重要日程' : EVENT_TYPE_LABEL[value.type]
  if (!targetDate) return `${label} · 暂无可定位日期`
  const lunar = value.dateRule?.calendar === 'chinese' ? formatLunarRule(value.dateRule) : null
  return [label, lunar, targetDate].filter(Boolean).join(' · ')
}
export function diaryLifeStore(db: Database, owner: number, operation: DiaryBodyOperation) {
  const crypto = operation.life
  if (!crypto) throw new Error('Diary crypto unavailable')
  const identity = (kind: string, id: string, version: number) => JSON.stringify([owner, kind, id, version])
  const deletedVersion = (kind: string, id: string) => (db.prepare('SELECT version FROM diary_deleted_records WHERE owner_user_id = ? AND kind = ? AND id = ?').get(owner, kind, id) as { version: number } | undefined)?.version ?? 0
  function day(row: Row): DiaryDay {
    const fields = parseDay(crypto!.decrypt(row.encrypted_fields, identity('day', row.date, row.version)))
    if (!fields) throw new Error('Invalid Diary day')
    return { ...fields, date: row.date, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at }
  }
  function event(row: Row): DiaryEvent {
    const plaintext = crypto!.decrypt(row.encrypted_fields, identity('event', row.id, row.version))
    const fields = parseEvent(plaintext) ?? parseLegacySchedule(plaintext)
    if (!fields || fields.startDate !== row.start_date || fields.endDate !== row.end_date || fields.recurrence !== row.recurrence) throw new Error('Invalid Diary event')
    return { ...fields, id: row.id, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at }
  }
  return {
    dayVersion(date: string) { return this.getDay(date)?.version ?? deletedVersion('day', date) },
    getDay(date: string) {
      const row = db.prepare('SELECT * FROM diary_days WHERE owner_user_id = ? AND date = ?').get(owner, date) as Row | undefined
      return row ? day(row) : null
    },
    days(start: string, end: string) {
      return (db.prepare('SELECT * FROM diary_days WHERE owner_user_id = ? AND date BETWEEN ? AND ? ORDER BY date').all(owner, start, end) as Row[]).map(row => ({
        ...day(row),
        hasAttachments: (db.prepare(`SELECT 1 AS found FROM diary_day_attachments
          WHERE owner_user_id = ? AND day_date = ? AND status = 'attached' LIMIT 1`).get(owner, row.date) !== undefined),
      }))
    },
    *analysisDays(start: string, end: string) {
      const rows = db.prepare(`SELECT d.*, (SELECT COUNT(*) FROM diary_day_attachments a
        WHERE a.owner_user_id = d.owner_user_id AND a.day_date = d.date AND a.status = 'attached') AS attachmentCount
        FROM diary_days d WHERE d.owner_user_id = ? AND d.date BETWEEN ? AND ? ORDER BY d.date`)
        .iterate(owner, start, end) as Iterable<Row & { attachmentCount: number }>
      for (const row of rows) {
        operation.assertCurrent()
        yield { ...day(row), attachmentCount: row.attachmentCount }
      }
    },
    *analysisEvents(start: string, end: string) {
      const rows = db.prepare(`SELECT * FROM diary_events WHERE owner_user_id = ? AND recurrence = 'none'
        AND start_date <= ? AND (end_date IS NULL OR end_date >= ?) ORDER BY start_date, id`)
        .iterate(owner, end, start) as Iterable<Row>
      for (const row of rows) {
        operation.assertCurrent()
        yield event(row)
      }
    },
    searchDays(query: string, limit: number, cursor: string | null, signal?: AbortSignal): Promise<DiarySearchPage> {
      type DayRow = { id: string; encrypted_fields: Buffer; version: number }
      return searchDiaryByPriority({
        db, owner, scope: 'days', query, limit, cursor, operation, signal,
        readBatch({ phase, afterId }, count, needle): DayRow[] {
          const select = 'SELECT date AS id, encrypted_fields, version FROM diary_days WHERE owner_user_id = ?'
          if (phase === 'date') {
            return afterId === null ? db.prepare(select + ' AND date = ?').all(owner, needle) as DayRow[] : []
          }
          return (afterId === null
            ? db.prepare(select + ' ORDER BY date DESC LIMIT ?').all(owner, count)
            : db.prepare(select + ' AND date < ? ORDER BY date DESC LIMIT ?').all(owner, afterId, count)) as DayRow[]
        },
        classify(row, needle) {
          const date = row.id
          const fields = parseDay(crypto!.decrypt(row.encrypted_fields, identity('day', date, row.version)))
          if (!fields) throw new Error('Invalid Diary day')
          const exactId = fields.entryIds?.find(id => id === needle)
          if (exactId) return { phase: 'exact-id', item: (): DiarySearchItem => ({ date, entryId: exactId, snippet: '', match: 'id' }) }
          if (date === needle && civilDate(needle)) return { phase: 'date', item: (): DiarySearchItem => ({ date, snippet: '', match: 'date' }) }
          const partialId = fields.entryIds?.find(id => id.includes(needle))
          if (partialId) return { phase: 'partial-id', item: (): DiarySearchItem => ({ date, entryId: partialId, snippet: '', match: 'id' }) }
          const entryIndex = fields.entries.findIndex(entry => entry.toLowerCase().includes(needle))
          if (entryIndex < 0) return null
          const entryId = fields.entryIds?.[entryIndex]
          return { phase: 'description', item: (): DiarySearchItem => ({
            date, ...(entryId ? { entryId } : { entryIndex }),
            snippet: diarySearchSnippet(fields.entries[entryIndex]!, query), match: 'entry',
          }) }
        },
      })
    },
    searchEvents(query: string, limit: number, cursor: string | null, today: string, signal?: AbortSignal): Promise<DiaryEventSearchPage> {
      return searchDiaryByPriority({
        db, owner, scope: 'events', query, limit, cursor, operation, signal,
        readBatch({ phase, afterId }, count, needle): Row[] {
          const select = 'SELECT * FROM diary_events WHERE owner_user_id = ?'
          if (phase === 'exact-id') {
            return afterId === null ? db.prepare(select + ' AND id = ?').all(owner, needle) as Row[] : []
          }
          return (afterId === null
            ? db.prepare(select + ' ORDER BY id DESC LIMIT ?').all(owner, count)
            : db.prepare(select + ' AND id < ? ORDER BY id DESC LIMIT ?').all(owner, afterId, count)) as Row[]
        },
        classify(row, needle) {
          const value = event(row)
          const targetDate = eventSearchTargetDate(value, today)
          const title = displayEventTitle(value, targetDate)
          const phase = diaryRecordSearchMatch(value.id, [title, value.title], value.description, needle)
          if (!phase) return null
          return { phase, item: (): DiaryEventSearchItem => ({
            id: value.id, title, emoji: value.emoji, type: value.type, targetDate,
            subtitle: eventSearchSubtitle(value, targetDate),
            snippet: phase === 'description' ? diarySearchSnippet(value.description, query) : '',
            match: phase === 'exact-id' || phase === 'partial-id' ? 'id' : phase === 'description' ? 'description' : 'title',
          }) }
        },
      })
    },
    dayAttachments(date: string) {
      return listDiaryDayAttachments(db, owner, date, operation)
    },
    putDay(date: string, fields: DayFields, expected: number, requestedAttachmentIds?: string[]) {
      operation.assertCurrent()
      const now = Date.now()
      const payload = crypto.encrypt(fields, identity('day', date, expected + 1))
      db.transaction(() => {
        const row = db.prepare('SELECT version FROM diary_days WHERE owner_user_id = ? AND date = ?').get(owner, date) as { version: number } | undefined
        if ((row?.version ?? deletedVersion('day', date)) !== expected) throw new DiaryConflict()
        const currentIds = (db.prepare(`SELECT id FROM diary_day_attachments
          WHERE owner_user_id = ? AND day_date = ? AND status = 'attached' ORDER BY display_order, created_at, id`).all(owner, date) as Array<{ id: string }>).map(item => item.id)
        const attachmentIds = requestedAttachmentIds ?? currentIds
        if (attachmentIds.length > MAX_DIARY_DAY_ATTACHMENTS || new Set(attachmentIds).size !== attachmentIds.length) throw new DiaryAttachmentError('invalid', 400)
        const wanted = new Set(attachmentIds)
        const placedImageIds = new Set((fields.imageGroups ?? []).flatMap(group => group.attachmentIds))
        if ([...placedImageIds].some(id => !wanted.has(id))) throw new DiaryAttachmentError('conflict', 409)
        for (const id of attachmentIds) {
          const attachment = db.prepare(`SELECT day_date, status, encrypted_metadata FROM diary_day_attachments
            WHERE owner_user_id = ? AND id = ?`).get(owner, id) as { day_date: string; status: string; encrypted_metadata: Buffer } | undefined
          if (!attachment || attachment.day_date !== date || !['attached', 'staged'].includes(attachment.status)) throw new DiaryAttachmentError('conflict', 409)
          if (placedImageIds.has(id)) {
            const metadata = operation.attachments!.decryptMetadata(attachment.encrypted_metadata, { owner, date, id })
            const mimeType = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
              ? (metadata as Record<string, unknown>).mimeType
              : null
            if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)
              || !isDiaryAttachmentMimeType(mimeType) || !mimeType.startsWith('image/')) {
              throw new DiaryAttachmentError('invalid', 400)
            }
          }
        }
        for (const id of currentIds) {
          if (!wanted.has(id)) db.prepare("UPDATE diary_day_attachments SET status = 'deleting', expires_at = NULL, stage_session_id = NULL WHERE owner_user_id = ? AND id = ? AND status = 'attached'").run(owner, id)
        }
        attachmentIds.forEach((id, index) => {
          db.prepare(`UPDATE diary_day_attachments SET status = 'attached', display_order = ?, expires_at = NULL, stage_session_id = NULL
            WHERE owner_user_id = ? AND id = ? AND day_date = ? AND status IN ('staged', 'attached')`)
            .run(index, owner, id, date)
        })
        db.prepare(`INSERT INTO diary_days VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(owner_user_id, date)
          DO UPDATE SET encrypted_fields = excluded.encrypted_fields, updated_at = excluded.updated_at, version = excluded.version`)
          .run(owner, date, payload, now, now, expected + 1)
        db.prepare("DELETE FROM diary_deleted_records WHERE owner_user_id = ? AND kind = 'day' AND id = ?").run(owner, date)
      })()
      return this.getDay(date)!
    },
    getEvent(id: string) {
      const row = db.prepare('SELECT * FROM diary_events WHERE owner_user_id = ? AND id = ?').get(owner, id) as Row | undefined
      return row ? event(row) : null
    },
    *upcomingEventCandidates(today: string) {
      const rows = db.prepare(`SELECT * FROM diary_events WHERE owner_user_id = ?
        AND (start_date >= ? OR end_date >= ? OR recurrence = 'yearly')`).iterate(owner, today, today) as Iterable<Row>
      for (const row of rows) {
        operation.assertCurrent()
        yield event(row)
      }
    },
    events(start: string, end: string, offset = 0) {
      const rows = db.prepare(`SELECT * FROM diary_events WHERE owner_user_id = ?
        AND ((start_date <= ? AND end_date >= ?) OR recurrence = 'yearly' OR start_date BETWEEN ? AND ?)
        ORDER BY id LIMIT 201 OFFSET ?`)
        .all(owner, end, start, start, end, offset) as Row[]
      return { items: rows.slice(0, 200).map(event), next: rows.length > 200 ? offset + 200 : null }
    },
    /** Candidate browsing stays inside the Diary access operation; return metadata only. */
    projectEvents(input: { query: string; offset: number; today: string; from?: string; to?: string; excluded: ReadonlySet<string> }) {
      operation.assertCurrent()
      const pageSize = 20
      const batch = db.prepare(`SELECT * FROM diary_events WHERE owner_user_id = ?
        ORDER BY ABS(julianday(start_date) - julianday(?)), start_date DESC, id LIMIT 101 OFFSET ?`)
        .all(owner, input.today, input.offset) as Row[]
      const results: ProjectPickerReference[] = []
      let consumed = 0
      for (const row of batch.slice(0, 100)) {
        operation.assertCurrent()
        consumed++
        if (input.excluded.has('event:' + row.id)) continue
        const value = event(row)
        const anchor = input.from ?? (input.to && input.to < input.today ? value.startDate : input.today)
        const date = eventSearchTargetDate(value, anchor)
        if ((input.from && (!date || date < input.from)) || (input.to && (!date || date > input.to))) continue
        const title = displayEventTitle(value, date)
        if (input.query && ![title, value.title, value.id].some(text => text.toLocaleLowerCase().includes(input.query))) continue
        results.push({ kind: 'event', id: row.id, title, date, emoji: value.emoji, updatedAt: value.updatedAt })
        if (results.length === pageSize) break
      }
      operation.assertCurrent()
      return { results, cursor: consumed < batch.length ? String(input.offset + consumed) : null }
    },
    allEvents(offset = 0) {
      const rows = db.prepare(`SELECT * FROM diary_events WHERE owner_user_id = ?
        ORDER BY start_date DESC, id DESC LIMIT 201 OFFSET ?`)
        .all(owner, offset) as Row[]
      return { items: rows.slice(0, 200).map(event), next: rows.length > 200 ? offset + 200 : null }
    },
    putEvent(id: string, fields: EventFields, expected: number) {
      operation.assertCurrent()
      const now = Date.now()
      db.transaction(() => {
        const row = db.prepare('SELECT version FROM diary_events WHERE owner_user_id = ? AND id = ?').get(owner, id) as { version: number } | undefined
        if ((row?.version ?? deletedVersion('event', id)) !== expected) throw new DiaryConflict()
        const payload = crypto.encrypt(fields, identity('event', id, expected + 1))
        db.prepare(`INSERT INTO diary_events (owner_user_id, id, start_date, end_date, recurrence, encrypted_fields, created_at, updated_at, version)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(owner_user_id, id) DO UPDATE SET start_date = excluded.start_date, end_date = excluded.end_date,
          recurrence = excluded.recurrence, encrypted_fields = excluded.encrypted_fields,
          updated_at = excluded.updated_at, version = excluded.version`)
          .run(owner, id, fields.startDate, fields.endDate, fields.recurrence, payload, now, now, expected + 1)
        db.prepare("DELETE FROM diary_deleted_records WHERE owner_user_id = ? AND kind = 'event' AND id = ?").run(owner, id)
      })()
      return this.getEvent(id)!
    },
    remove(kind: 'day' | 'event', id: string, version: number) {
      operation.assertCurrent()
      const table = kind === 'day' ? 'diary_days' : 'diary_events'
      const column = kind === 'day' ? 'date' : 'id'
      db.transaction(() => {
        if (kind === 'day') {
          db.prepare(`UPDATE diary_day_attachments SET status = 'deleting', expires_at = NULL, stage_session_id = NULL
            WHERE owner_user_id = ? AND day_date = ? AND status IN ('staged', 'attached')`).run(owner, id)
        }
        const result = db.prepare(`DELETE FROM ${table} WHERE owner_user_id = ? AND ${column} = ? AND version = ?`).run(owner, id, version)
        if (!result.changes) throw new DiaryConflict()
        db.prepare('INSERT INTO diary_deleted_records VALUES (?, ?, ?, ?) ON CONFLICT(owner_user_id, kind, id) DO UPDATE SET version = excluded.version').run(owner, kind, id, version + 1)
      })()
    },
  }
}
