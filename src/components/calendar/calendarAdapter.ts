import { Temporal } from '@js-temporal/polyfill'

export interface CalendarMonthFields {
  readonly year: number
  readonly month: number
}

export function calendarDateFromFields(value: { year?: unknown; month?: unknown; date?: unknown } | null | undefined): string | null {
  if (!value || !Number.isInteger(value.year) || !Number.isInteger(value.month) || !Number.isInteger(value.date)) return null
  try {
    return Temporal.PlainDate.from({ year: value.year as number, month: value.month as number, day: value.date as number }, { overflow: 'reject' }).toString()
  } catch {
    return null
  }
}

export function calendarMonthFromFields(value: unknown): CalendarMonthFields | null {
  if (!value || typeof value !== 'object') return null
  const fields = value as { year?: unknown; month?: unknown }
  if (!Number.isInteger(fields.year) || !Number.isInteger(fields.month)) return null
  if ((fields.year as number) < 0 || (fields.year as number) > 9999 || (fields.month as number) < 1 || (fields.month as number) > 12) return null
  return { year: fields.year as number, month: fields.month as number }
}

interface CalendarGridMetrics {
  readonly nativeCellCount: 28 | 35 | 42
  readonly firstDate: Temporal.PlainDate
}

function calendarGridMetrics(month: string, locale: string): CalendarGridMetrics | null {
  if (!/^\d{4}-\d{2}(?:-\d{2})?$/.test(month)) return null
  try {
    const [year, monthNumber] = month.slice(0, 7).split('-').map(Number)
    const first = Temporal.PlainDate.from({ year: year!, month: monthNumber!, day: 1 }, { overflow: 'reject' })
    const weekStartsOn = locale === 'zh' ? 1 : 0
    const weekdaySundayFirst = first.dayOfWeek % 7
    const leadingDays = (weekdaySundayFirst - weekStartsOn + 7) % 7
    const firstDate = first.subtract({ days: leadingDays })
    const monthSpan = leadingDays + first.daysInMonth
    const nativeCellCount = monthSpan <= 28 ? 28 : monthSpan <= 35 ? 35 : 42
    return { nativeCellCount, firstDate }
  } catch {
    return null
  }
}

export function calendarNativeGridCellCount(month: string, locale: string): 28 | 35 | 42 | 0 {
  return calendarGridMetrics(month, locale)?.nativeCellCount ?? 0
}

/** The complete 6×7 local-date range rendered by SharedMonthCalendar. */
export function calendarVisibleDates(month: string, locale: string): string[] {
  const grid = calendarGridMetrics(month, locale)
  if (!grid) return []
  return Array.from({ length: 42 }, (_, index) => grid.firstDate.add({ days: index }).toString())
}

export function calendarSupplementalDates(month: string, locale: string): string[] {
  const grid = calendarGridMetrics(month, locale)
  if (!grid) return []
  return Array.from({ length: 42 - grid.nativeCellCount }, (_, index) => (
    grid.firstDate.add({ days: grid.nativeCellCount + index }).toString()
  ))
}

export function naiveCalendarValueForMonth(month: CalendarMonthFields): number | null {
  const date = calendarDateFromFields({ year: month.year, month: month.month, date: 1 })
  if (!date) return null
  const [year, monthNumber, day] = date.split('-').map(Number)
  const value = new Date(0)
  value.setFullYear(year!, monthNumber! - 1, day!)
  value.setHours(12, 0, 0, 0)
  const timestamp = value.getTime()
  return Number.isFinite(timestamp) ? timestamp : null
}

function calendarTimeZone(timezone?: string): string {
  return timezone ?? Temporal.Now.timeZoneId()
}

export function calendarDateForInstant(epochMilliseconds: number, timezone?: string): string {
  return Temporal.Instant.fromEpochMilliseconds(epochMilliseconds)
    .toZonedDateTimeISO(calendarTimeZone(timezone))
    .toPlainDate()
    .toString()
}

export function calendarHourForInstant(epochMilliseconds: number, timezone?: string): number {
  return Temporal.Instant.fromEpochMilliseconds(epochMilliseconds)
    .toZonedDateTimeISO(calendarTimeZone(timezone))
    .hour
}

export function nextCalendarClockBoundary(epochMilliseconds: number, timezone?: string): number {
  const zone = calendarTimeZone(timezone)
  const now = Temporal.Instant.fromEpochMilliseconds(epochMilliseconds)
  const localDate = now.toZonedDateTimeISO(zone).toPlainDate()
  const candidates = [localDate, localDate.add({ days: 1 })]
    .flatMap(date => [0, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23].map(hour => {
      const boundary = Temporal.ZonedDateTime.from({
        timeZone: zone,
        year: date.year,
        month: date.month,
        day: date.day,
        hour,
      }, { disambiguation: 'compatible' })
      return boundary.epochMilliseconds
    }))
    .filter(timestamp => timestamp > epochMilliseconds)

  return candidates.length ? Math.min(...candidates) : epochMilliseconds + 60_000
}
