import { Temporal } from '@js-temporal/polyfill'
import type { HomeUpcoming, HomeUpcomingItem } from '../shared/homeActivity.js'
import { addDays, displayEventTitle, eventOccurrenceStart, nextOccurrence, occursOn, type DiaryEvent } from '../shared/diaryLife.js'
import { taskDeadlineTimestamp } from '../shared/diaryTaskDeadline.js'
import { DiaryTaskExpansionLimit, type diaryTaskStore } from './diaryTasks.js'
import type { diaryLifeStore } from './diaryLife.js'
import { diaryToday } from './diaryDate.js'

const UPCOMING_LIMIT = 5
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
): HomeUpcoming {
  const today = diaryToday(timeZone, now)
  const candidates: Candidate[] = []
  const add = (candidate: Candidate) => {
    candidates.push(candidate)
    candidates.sort(({ item: a }, { item: b }) =>
      a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
    if (candidates.length > UPCOMING_LIMIT) candidates.pop()
  }

  for (const task of tasks.upcomingTasks(today, timeZone, now, UPCOMING_LIMIT)) {
    if (!task.dueDate) continue
    const deadline = task.dueDate === today && task.dueTime ? taskDeadlineTimestamp(task.dueDate, task.dueTime, timeZone) : null
    add({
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
    if (candidate) add(candidate)
  }

  const midnight = taskDeadlineTimestamp(today, null, timeZone)!
  const refreshAt = Math.min(midnight, ...candidates.map(candidate => candidate.expiresAt ?? midnight))
  return { today, refreshAfterMs: Math.max(1, refreshAt - now), items: candidates.map(candidate => candidate.item) }
}
