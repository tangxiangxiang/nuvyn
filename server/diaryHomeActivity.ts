import { Temporal } from '@js-temporal/polyfill'
import { addDays, eventOccurrenceStart, occursOn, occurrenceInYear } from '../shared/diaryLife.js'
import type { HomeActivityDay, HomeActivityYear } from '../shared/homeActivity.js'
import { diaryToday } from './diaryDate.js'
import type { diaryLifeStore } from './diaryLife.js'
import { DiaryTaskExpansionLimit, type diaryTaskStore } from './diaryTasks.js'

type Store = ReturnType<typeof diaryLifeStore>
type Tasks = ReturnType<typeof diaryTaskStore>

export function readDiaryHomeActivityYear(store: Store, tasks: Tasks, year: string, timeZone: string, now: number): HomeActivityYear {
  const today = diaryToday(timeZone, now)
  const start = `${year}-01-01`
  const end = `${year}-12-31`
  const last = end < today ? end : today
  const days = new Map<string, HomeActivityDay>()
  if (start > last) return { today, days: [] }

  function count(date: string, kind: 'diary' | 'event' | 'task') {
    let day = days.get(date)
    if (!day) {
      day = { date, diary: 0, event: 0, task: 0 }
      days.set(date, day)
    }
    day[kind]++
  }
  const startOf = (date: string) => Temporal.PlainDate.from(date).toZonedDateTime(timeZone).epochMilliseconds
  // The encrypted day record is the only authority for a mood/text entry.
  // Use the existing day projection with a single attachment-count query;
  // plaintext stays in the guarded server operation and is never returned.
  for (const day of store.analysisDays(start, last)) {
    if (day.moodId || day.entries.length || day.attachmentCount) count(day.date, 'diary')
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
        count(date, 'event')
      }
    }
    if (page.next === null) break
    if (page.next >= 4000) throw new DiaryTaskExpansionLimit()
    offset = page.next
  }
  for (const completedAt of tasks.homeCompletionTimes(startOf(start), Math.min(now + 1, startOf(addDays(last, 1))))) {
    count(diaryToday(timeZone, completedAt), 'task')
  }
  return { today, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) }
}
