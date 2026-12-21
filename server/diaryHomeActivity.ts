import { Temporal } from '@js-temporal/polyfill'
import { addDays, eventOccurrenceStart, occursOn } from '../shared/diaryLife.js'
import type { DiaryHomeActivity } from '../shared/homeActivity.js'
import { diaryToday } from './diaryDate.js'
import type { diaryLifeStore } from './diaryLife.js'
import { DiaryTaskExpansionLimit, type diaryTaskStore } from './diaryTasks.js'

export function readDiaryHomeActivity(
  store: ReturnType<typeof diaryLifeStore>,
  tasks: ReturnType<typeof diaryTaskStore>,
  start: string,
  end: string,
  timeZone: string,
  now: number,
): DiaryHomeActivity[] {
  const last = [end, diaryToday(timeZone, now)].sort()[0]!
  if (start > last) return []
  const startOf = (date: string) => Temporal.PlainDate.from(date).toZonedDateTime(timeZone).epochMilliseconds
  const items: DiaryHomeActivity[] = store.days(start, last)
    .filter(day => day.moodId || day.entries.length || day.hasAttachments)
    .map(({ date }) => ({ kind: 'diary', date }))
  // Reuse the existing Event projection and occurrence rules. Bound the
  // candidate scan even when many annual events overlap the requested years.
  let offset = 0
  for (;;) {
    const page = store.events(start, last, offset)
    for (const event of page.items) {
      for (let date = start; date <= last; date = addDays(date, 1)) {
        if (!occursOn(event, date) || eventOccurrenceStart(event, date) !== date) continue
        const occurredAt = event.allDay || !event.startTime
          ? null
          : Temporal.PlainDate.from(date).toZonedDateTime({ timeZone, plainTime: event.startTime }).epochMilliseconds
        if (occurredAt !== null && occurredAt > now) continue
        items.push({ kind: 'event', date, eventId: event.id, title: event.title, emoji: event.emoji, occurredAt })
      }
    }
    if (page.next === null) break
    if (page.next >= 4000) throw new DiaryTaskExpansionLimit()
    offset = page.next
  }
  for (const task of tasks.homeCompletions(startOf(start), Math.min(now + 1, startOf(addDays(last, 1))))) {
    const date = diaryToday(timeZone, task.occurredAt)
    items.push({ kind: 'task', date, ...task })
  }
  return items
}
