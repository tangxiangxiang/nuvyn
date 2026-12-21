import { Temporal } from '@js-temporal/polyfill'
import type { HomeUpcomingItem } from '../shared/homeActivity.js'
import { addDays, eventOccurrenceStart, occursOn, type DiaryEvent } from '../shared/diaryLife.js'
import { DiaryTaskExpansionLimit, type diaryTaskStore } from './diaryTasks.js'
import type { diaryLifeStore } from './diaryLife.js'

const UPCOMING_LIMIT = 5
const SCAN_LIMIT = 4000

function eventItem(event: DiaryEvent, today: string, end: string, timeZone: string, now: number): HomeUpcomingItem | undefined {
  for (let date = today; date <= end; date = addDays(date, 1)) {
    if (!occursOn(event, date)) continue
    const start = eventOccurrenceStart(event, date)
    if (!start) continue
    // For an ongoing event spanning multiple days, select its next visible
    // date but open the original occurrence. Single-day elapsed events stay out.
    const dayEnds = event.recurrence === 'none' ? date === event.endDate : !occursOn(event, addDays(date, 1))
    if (date === today && dayEnds && !event.allDay && event.endTime
      && Temporal.PlainDate.from(date).toZonedDateTime({ timeZone, plainTime: event.endTime }).epochMilliseconds <= now) continue
    return { kind: 'event', id: event.id, date, title: event.title, occurrenceDate: start, emoji: event.emoji }
  }
}

export function readDiaryHomeUpcoming(
  store: ReturnType<typeof diaryLifeStore>,
  tasks: ReturnType<typeof diaryTaskStore>,
  timeZone: string,
  now: number,
): { today: string; items: HomeUpcomingItem[] } {
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone).toPlainDate().toString()
  const end = addDays(today, 6)
  const items: HomeUpcomingItem[] = []
  let cursor: string | undefined
  let scanned = 0
  do {
    const page = tasks.taskItemsInRange(today, end, cursor)
    for (const task of page.items) {
      if (!task.dueDate || task.completedAt !== null || (task.kind === 'recurring' && task.skipped)) continue
      items.push({
        kind: 'task', id: task.kind === 'recurring' ? task.seriesId : task.id,
        date: task.dueDate, title: task.title,
        ...(task.kind === 'recurring' ? { occurrenceDate: task.occurrenceDate } : {}),
      })
      if (items.length === UPCOMING_LIMIT) break
    }
    if (items.length >= UPCOMING_LIMIT || !page.nextCursor) break
    scanned += page.items.length
    if (scanned >= SCAN_LIMIT) throw new DiaryTaskExpansionLimit()
    cursor = page.nextCursor
  } while (cursor)

  let offset = 0
  for (;;) {
    const page = store.events(today, end, offset)
    for (const event of page.items) {
      const item = eventItem(event, today, end, timeZone, now)
      if (item) items.push(item)
    }
    if (page.next === null) break
    if (page.next >= SCAN_LIMIT) throw new DiaryTaskExpansionLimit()
    offset = page.next
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
  return { today, items: items.slice(0, UPCOMING_LIMIT) }
}
