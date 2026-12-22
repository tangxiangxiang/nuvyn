import { Temporal } from '@js-temporal/polyfill'
import { addDays, displayEventTitle, eventOccurrenceStart, occursOn, occurrenceInYear } from '../shared/diaryLife.js'
import type { HomeActivityItem } from '../shared/homeActivity.js'
import { diaryToday } from './diaryDate.js'
import type { diaryLifeStore } from './diaryLife.js'
import { DiaryTaskExpansionLimit, type diaryTaskStore } from './diaryTasks.js'

type Store = ReturnType<typeof diaryLifeStore>
type Tasks = ReturnType<typeof diaryTaskStore>

export function* readDiaryHomeActivity(store: Store, tasks: Tasks, start: string, last: string, timeZone: string, now: number, detail: boolean): Iterable<{ date: string; item: HomeActivityItem }> {
  const today = diaryToday(timeZone, now)
  last = last < today ? last : today
  if (start > last) return
  const startOf = (date: string) => Temporal.PlainDate.from(date).toZonedDateTime(timeZone).epochMilliseconds
  for (const day of store.analysisDays(start, last)) {
    if (day.moodId || day.entries.length || day.attachmentCount) {
      yield { date: day.date, item: { kind: 'diary', id: day.date, at: startOf(day.date), preview: detail ? day.entries.join('\n').slice(0, 320) : '' } }
    }
  }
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
        const at = event.allDay || !event.startTime ? startOf(date)
          : Temporal.PlainDate.from(date).toZonedDateTime({ timeZone, plainTime: event.startTime }).epochMilliseconds
        if (at > now) continue
        yield { date, item: { kind: 'event', id: event.id, title: detail ? displayEventTitle(event, date) : '', emoji: detail ? event.emoji : '', occurrenceDate: date, at } }
      }
    }
    if (page.next === null) break
    if (page.next >= 4000) throw new DiaryTaskExpansionLimit()
    offset = page.next
  }
  for (const item of tasks.homeCompletions(startOf(start), Math.min(now + 1, startOf(addDays(last, 1))), detail)) {
    yield { date: diaryToday(timeZone, item.at), item: { kind: 'task', ...item } }
  }
}
