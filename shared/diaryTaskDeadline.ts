import { Temporal } from '@js-temporal/polyfill'
import { civilDate } from './diaryLife.js'

export function taskDeadlineTimestamp(
  dueDate: string | null,
  dueTime: string | null,
  timezone = Temporal.Now.timeZoneId(),
): number | null {
  if (!civilDate(dueDate) || (dueTime !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(dueTime))) return null
  const day = Temporal.PlainDate.from(dueDate)
  // A date-only deadline is inclusive through the end of the local day.
  return dueTime === null
    ? day.add({ days: 1 }).toZonedDateTime(timezone).epochMilliseconds
    : day.toZonedDateTime({ timeZone: timezone, plainTime: dueTime }).epochMilliseconds
}

export function isAfterTaskDeadline(timestamp: number, deadline: number, dueTime: string | null): boolean {
  return dueTime === null ? timestamp >= deadline : timestamp > deadline
}
