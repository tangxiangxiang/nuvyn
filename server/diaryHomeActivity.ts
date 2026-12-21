import { Temporal } from '@js-temporal/polyfill'
import { addDays, eventOccurrenceStart, occursOn, occurrenceInYear } from '../shared/diaryLife.js'
import type { DiaryHomeActivity, HomeActivityDay, HomeActivityYear } from '../shared/homeActivity.js'
import { diaryToday } from './diaryDate.js'
import type { diaryLifeStore } from './diaryLife.js'
import { DiaryTaskExpansionLimit, type diaryTaskStore } from './diaryTasks.js'

type Store = ReturnType<typeof diaryLifeStore>
type Tasks = ReturnType<typeof diaryTaskStore>

function* projectHomeActivity(store: Store, tasks: Tasks, start: string, last: string, timeZone: string, now: number, details: boolean): Generator<DiaryHomeActivity> {
  if (start > last) return
  const startOf = (date: string) => Temporal.PlainDate.from(date).toZonedDateTime(timeZone).epochMilliseconds
  // The encrypted day record is the only authority for a mood/text entry.
  // Use the existing day projection with a single attachment-count query;
  // plaintext stays in the guarded server operation and is never returned.
  for (const day of store.analysisDays(start, last)) {
    if (day.moodId || day.entries.length || day.attachmentCount) yield { kind: 'diary', date: day.date }
  }

  // Check candidate starts, not every day for every event. The prior lunar
  // year can project into January/February of the selected Gregorian year.
  const firstYear = Temporal.PlainDate.from(start).year
  const lastYear = Temporal.PlainDate.from(last).year
  let offset = 0
  for (;;) {
    const page = store.events(start, last, offset)
    for (const event of page.items) {
      const candidates = new Set<string>()
      if (event.recurrence !== 'yearly') candidates.add(event.startDate)
      else {
        for (let year = event.dateRule?.calendar === 'chinese' ? firstYear - 1 : firstYear; year <= lastYear; year++) {
          const date = occurrenceInYear(event, year)
          if (date) candidates.add(date)
        }
      }
      for (const date of candidates) {
        if (date < start || date > last || !occursOn(event, date) || eventOccurrenceStart(event, date) !== date) continue
        const occurredAt = event.allDay || !event.startTime
          ? null
          : Temporal.PlainDate.from(date).toZonedDateTime({ timeZone, plainTime: event.startTime }).epochMilliseconds
        if (occurredAt !== null && occurredAt > now) continue
        yield { kind: 'event', date, eventId: event.id, title: details ? event.title : '', emoji: details ? event.emoji : '', occurredAt }
      }
    }
    if (page.next === null) break
    if (page.next >= 4000) throw new DiaryTaskExpansionLimit()
    offset = page.next
  }
  for (const task of tasks.homeCompletions(startOf(start), Math.min(now + 1, startOf(addDays(last, 1))), details)) {
    yield { kind: 'task', date: diaryToday(timeZone, task.occurredAt), ...task }
  }
}

export function readDiaryHomeActivity(store: Store, tasks: Tasks, start: string, end: string, timeZone: string, now: number): DiaryHomeActivity[] {
  const today = diaryToday(timeZone, now)
  return [...projectHomeActivity(store, tasks, start, end < today ? end : today, timeZone, now, true)]
}

export function readDiaryHomeActivityYear(store: Store, tasks: Tasks, year: string, timeZone: string, now: number): HomeActivityYear {
  const today = diaryToday(timeZone, now)
  const end = `${year}-12-31`
  const days = new Map<string, HomeActivityDay>()
  for (const row of projectHomeActivity(store, tasks, `${year}-01-01`, end < today ? end : today, timeZone, now, false)) {
    let day = days.get(row.date)
    if (!day) {
      day = { date: row.date, diary: 0, event: 0, task: 0 }
      days.set(row.date, day)
    }
    day[row.kind]++
  }
  return { today, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) }
}
