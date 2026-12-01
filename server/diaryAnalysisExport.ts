import { Temporal } from '@js-temporal/polyfill'
import type { Database } from 'better-sqlite3'
import { DIARY_ANALYSIS_CATEGORIES, DIARY_ANALYSIS_MODES, type DiaryAnalysisExport, type DiaryAnalysisRequest, type DiaryAnalysisSeries, type DiaryAnalysisTask } from '../shared/diaryAnalysis.js'
import { civilDate, dayDistance } from '../shared/diaryLife.js'
import { taskRecurrenceDates } from '../shared/diaryTaskRecurrence.js'
import { isAfterTaskDeadline, taskDeadlineTimestamp } from '../shared/diaryTaskDeadline.js'
import type { diaryLifeStore } from './diaryLife.js'
import type { diaryTaskStore } from './diaryTasks.js'

const MIN_DATE = '0001-01-01'
const MAX_RECORDS_SCANNED = 25_000
const MAX_RECURRENCE_DAYS_SCANNED = 100_000
const MAX_JSON_BYTES = 16 * 1024 * 1024

export class DiaryAnalysisExportLimit extends Error {}
export class InvalidDiaryAnalysisRequest extends Error {}

function parseRequest(value: unknown): DiaryAnalysisRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidDiaryAnalysisRequest()
  const { mode, categories, start, end } = value as Record<string, unknown>
  if (!DIARY_ANALYSIS_MODES.some(item => item === mode)
    || !Array.isArray(categories) || !categories.length || new Set(categories).size !== categories.length
    || !categories.every(category => DIARY_ANALYSIS_CATEGORIES.some(item => item === category))
    || (mode === 'custom' ? !civilDate(start) || !civilDate(end) || start < MIN_DATE || end < start
      : start !== undefined || end !== undefined)) throw new InvalidDiaryAnalysisRequest()
  return { mode, categories, start, end } as DiaryAnalysisRequest
}

export function createDiaryAnalysisExport(
  db: Database,
  life: ReturnType<typeof diaryLifeStore>,
  tasks: ReturnType<typeof diaryTaskStore>,
  request: unknown,
  timezone: string,
  signal?: AbortSignal,
  now = Date.now(),
): DiaryAnalysisExport {
  const { mode, categories, start, end } = parseRequest(request)
  const zoned = (timestamp: number) => Temporal.Instant.fromEpochMilliseconds(timestamp).toZonedDateTimeISO(timezone)
  const exportedAt = zoned(now)
  const today = exportedAt.toPlainDate().toString()
  const rangeEnd = mode === 'custom' ? end! : today
  if (rangeEnd > today) throw new InvalidDiaryAnalysisRequest()
  const rangeStart = mode === 'custom' ? start! : mode === 'year' ? `${today.slice(0, 4)}-01-01`
    : mode === 'month' ? `${today.slice(0, 7)}-01` : MIN_DATE
  const cutoff = rangeEnd === today ? now : taskDeadlineTimestamp(rangeEnd, null, timezone)! - 1

  const result: DiaryAnalysisExport = {
    version: 1,
    exportedAt: exportedAt.toString({ timeZoneName: 'never' }),
    timezone,
    range: { mode, start: mode === 'all' ? null : rangeStart, end: rangeEnd },
  }
  let scanned = 0
  let recurrenceDays = 0
  let bytes = 0
  const checkRecord = () => {
    signal?.throwIfAborted()
    if (++scanned > MAX_RECORDS_SCANNED) throw new DiaryAnalysisExportLimit()
  }
  function accountForItem(item: unknown, ...dates: (string | null)[]) {
    bytes += Buffer.byteLength(JSON.stringify(item, null, 2))
    if (bytes > MAX_JSON_BYTES) throw new DiaryAnalysisExportLimit()
    if (mode === 'all') {
      for (const date of dates) {
        if (date && date <= rangeEnd && (!result.range.start || date < result.range.start)) result.range.start = date
      }
    }
  }
  const inRange = (date: string | null) => date !== null && date >= rangeStart && date <= rangeEnd

  return db.transaction(() => {
    if (categories.includes('diary')) {
      const days = result.diary = [] as NonNullable<DiaryAnalysisExport['diary']>
      for (const { date, moodId, entries, attachmentCount } of life.analysisDays(rangeStart, rangeEnd)) {
        checkRecord()
        if (!moodId && !entries.length && !attachmentCount) continue
        const item = { date, mood: moodId, entries, ...(attachmentCount ? { attachmentCount } : {}) }
        accountForItem(item, date)
        days.push(item)
      }
    }
    if (categories.includes('events')) {
      const events = result.events = [] as NonNullable<DiaryAnalysisExport['events']>
      // Both current and legacy lunar Events require yearly recurrence. For
      // non-repeating Events the stored civil dates are their Gregorian dates.
      for (const event of life.analysisEvents(rangeStart, rangeEnd)) {
        checkRecord()
        if (event.startDate === today && event.startTime !== null
          && taskDeadlineTimestamp(event.startDate, event.startTime, timezone)! > now) continue
        const item = {
          title: event.title, description: event.description, type: event.legacySchedule ? 'schedule' as const : event.type,
          emoji: event.emoji, startDate: event.startDate, endDate: event.endDate,
          startTime: event.startTime, endTime: event.endTime, allDay: event.allDay, dateRule: event.dateRule,
        }
        accountForItem(item, event.startDate)
        events.push(item)
      }
    }
    if (categories.includes('todo')) {
      const todo = result.todo = [] as NonNullable<DiaryAnalysisExport['todo']>
      result.taskStateSemantics = 'Task fields and states are the latest saved values, not a snapshot at range end. Edited fields, deleted tasks and previous states after reopening cannot be reconstructed. An overdue task included solely by its deadline must still be open at export. Recurring states without a saved record are pending.'
      const oneOff: { item: DiaryAnalysisTask; date: string }[] = []
      for (const task of tasks.analysisTasks()) {
        checkRecord()
        const { title, description, startDate, startTime, dueDate, dueTime, completedAt } = task
        const completed = completedAt === null ? null : zoned(completedAt)
        const completedDate = completed?.toPlainDate().toString() ?? null
        const deadline = taskDeadlineTimestamp(dueDate, dueTime, timezone)
        const overdueAtCutoff = completedAt === null && task.createdAt <= cutoff && deadline !== null
          && isAfterTaskDeadline(cutoff, deadline, dueTime)
        const startedInTime = startDate !== null && startDate <= rangeEnd
          && (startTime === null || taskDeadlineTimestamp(startDate, startTime, timezone)! <= cutoff)
        const intersects = startedInTime && (completedDate ?? dueDate ?? rangeEnd) >= rangeStart
        if (!inRange(dueDate) && !inRange(completedDate) && !intersects && !overdueAtCutoff) continue
        const late = deadline !== null && isAfterTaskDeadline(completedAt ?? now, deadline, dueTime)
        const status = completedAt === null ? (late ? 'overdue' : 'pending') : (late ? 'completed-late' : 'completed')
        const item: DiaryAnalysisTask = {
          kind: 'one-off', title, description, startDate, startTime, dueDate, dueTime,
          completedAt: completed?.toString({ timeZoneName: 'never' }) ?? null, status,
        }
        accountForItem(item, startDate, dueDate, completedDate)
        oneOff.push({ item, date: dueDate ?? startDate ?? completedDate! })
      }
      oneOff.sort((a, b) => a.date.localeCompare(b.date))
      for (const { item } of oneOff) todo.push(item)

      for (const { series, states } of tasks.analysisSeries(rangeStart, rangeEnd)) {
        checkRecord()
        const { title, description, dueTime, effectiveFrom, recurrence } = series
        const first = effectiveFrom > rangeStart ? effectiveFrom : rangeStart
        const last = recurrence.untilDate && recurrence.untilDate < rangeEnd ? recurrence.untilDate : rangeEnd
        const scanDays = dayDistance(first, last) + 1
        recurrenceDays += scanDays
        if (recurrenceDays > MAX_RECURRENCE_DAYS_SCANNED) throw new DiaryAnalysisExportLimit()
        const occurrences = new Map<string, DiaryAnalysisSeries['occurrences'][number]>()
        for (const date of taskRecurrenceDates(recurrence, first, last, effectiveFrom, scanDays)) {
          checkRecord()
          occurrences.set(date, { date, status: 'pending', completedAt: null })
        }
        // Saved occurrence state wins, including historical records belonging
        // to the terminated segment of an edited series.
        for (const { date, status, completedAt } of states) {
          checkRecord()
          occurrences.set(date, { date, status, completedAt: completedAt === null ? null : zoned(completedAt).toString({ timeZoneName: 'never' }) })
        }
        if (!occurrences.size) continue
        const ordered = [...occurrences.values()].sort((a, b) => a.date.localeCompare(b.date))
        const item: DiaryAnalysisSeries = { kind: 'recurring', title, description, dueTime, effectiveFrom, recurrence, occurrences: ordered }
        accountForItem(item, ordered[0]!.date)
        todo.push(item)
      }
    }
    signal?.throwIfAborted()
    return result
  })()
}
