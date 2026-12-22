import { createHash } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import type { HomeUpcoming, HomeUpcomingItem } from '../shared/homeActivity.js'
import { addDays, displayEventTitle, eventOccurrenceStart, nextOccurrence, occursOn, type DiaryEvent } from '../shared/diaryLife.js'
import { taskDeadlineTimestamp } from '../shared/diaryTaskDeadline.js'
import { DiaryTaskExpansionLimit, type diaryTaskStore } from './diaryTasks.js'
import type { diaryLifeStore } from './diaryLife.js'
import { diaryToday } from './diaryDate.js'

const UPCOMING_LIMIT = 5
const MAX_OFFSET = 30_000 // At most 10k candidates from each source.
export class InvalidHomeUpcomingCursor extends Error {}
export class HomeUpcomingChanged extends Error {}
type Candidate = { item: HomeUpcomingItem; expiresAt?: number }

function eventItem(event: DiaryEvent, today: string, timeZone: string, now: number): Candidate | undefined {
  let date = today
  // A lunar year-end occurrence can fall in the following Gregorian year.
  const lunar = event.recurrence === 'yearly' && event.dateRule?.calendar === 'chinese'
  let start = occursOn(event, today) ? (lunar ? today : eventOccurrenceStart(event, today)) : null
  let expiresAt: number | undefined
  if (start && !event.allDay && event.endTime) {
    const dayEnds = event.recurrence === 'none' ? today === event.endDate
      : today === '9999-12-31' || !occursOn(event, addDays(today, 1))
    if (dayEnds) expiresAt = Temporal.PlainDate.from(today).toZonedDateTime({ timeZone, plainTime: event.endTime }).epochMilliseconds
  }
  if (!start || (expiresAt !== undefined && expiresAt <= now)) {
    const from = start ? (today === '9999-12-31' ? null : addDays(today, 1)) : today
    if (!from) return
    // Life periods are marked on their start and end, not expanded as daily events.
    const next = event.type === 'period' && event.startDate < from
      ? (event.endDate && event.endDate >= from ? event.endDate : null)
      : nextOccurrence(event, from)
    if (!next) return
    date = next
    start = lunar ? date : eventOccurrenceStart(event, date)
    expiresAt = undefined
  }
  if (!start) return
  if (event.type === 'period') start = date
  return { item: { kind: 'event', id: event.id, date, title: displayEventTitle(event, start), occurrenceDate: start, emoji: event.emoji }, expiresAt }
}

export function readDiaryHomeUpcoming(
  store: Pick<ReturnType<typeof diaryLifeStore>, 'upcomingEventCandidates'>,
  tasks: Pick<ReturnType<typeof diaryTaskStore>, 'upcomingTasks'>,
  timeZone: string,
  now: number,
  cursor?: string,
  check = false,
): HomeUpcoming {
  const parsed = cursor === undefined ? null : /^([1-9][0-9]{0,4})\.([a-f0-9]{64})$/.exec(cursor)
  const offset = parsed ? Number(parsed[1]) : 0
  if ((cursor !== undefined && !parsed) || offset > MAX_OFFSET || (check && !parsed)) {
    throw new InvalidHomeUpcomingCursor()
  }

  const today = diaryToday(timeZone, now)
  const end = offset + (check ? 0 : UPCOMING_LIMIT)
  const candidates: Candidate[] = []
  // The task store reads at most the relevant one-off prefix (plus one for
  // hasMore) and only one valid occurrence per recurring series.
  for (const task of tasks.upcomingTasks(today, timeZone, now, end + 1)) {
    if (!task.dueDate) continue
    const deadline = task.dueDate === today && task.dueTime ? taskDeadlineTimestamp(task.dueDate, task.dueTime, timeZone) : null
    candidates.push({
      item: {
        kind: 'task', id: task.kind === 'recurring' ? task.seriesId : task.id,
        date: task.dueDate, title: task.title,
        ...(task.kind === 'recurring' ? { occurrenceDate: task.occurrenceDate } : {}),
      },
      expiresAt: deadline === null ? undefined : deadline + 1,
    })
  }
  let scanned = 0
  for (const event of store.upcomingEventCandidates(today)) {
    if (++scanned > 10_000) throw new DiaryTaskExpansionLimit()
    const candidate = eventItem(event, today, timeZone, now)
    if (candidate) candidates.push(candidate)
  }
  candidates.sort(({ item: a }, { item: b }) =>
    // IDs are canonical UUIDs. Use the same binary ordering as SQLite's
    // one-off task prefix, independent of server locale.
    a.date < b.date ? -1 : a.date > b.date ? 1
      : a.kind < b.kind ? -1 : a.kind > b.kind ? 1
        : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

  // Validate the already displayed projection, not the unconsumed tail.
  // An insertion/removal/edit within the prefix requires a fresh first page,
  // while edits after the boundary can be reflected in the next page directly.
  const hash = createHash('sha256').update(JSON.stringify([today, timeZone]))
  const digest = () => hash.copy().digest('hex')
  const addToHash = (row: Candidate) => { hash.update(JSON.stringify(row) + '\n') }
  if (parsed) {
    for (const row of candidates.slice(0, offset)) addToHash(row)
    if (offset > candidates.length || digest() !== parsed[2]) throw new HomeUpcomingChanged()
  }
  const page = candidates.slice(offset, end)
  for (const row of page) addToHash(row)
  const count = offset + page.length
  const midnight = taskDeadlineTimestamp(today, null, timeZone)!
  let refreshAt = midnight
  for (const row of candidates.slice(0, count)) refreshAt = Math.min(refreshAt, row.expiresAt ?? midnight)
  return {
    today, refreshAfterMs: Math.max(1, refreshAt - now), items: page.map(row => row.item),
    cursor: count ? `${count}.${digest()}` : null, hasMore: candidates.length > count,
  }
}
