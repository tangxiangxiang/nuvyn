import { Temporal } from '@js-temporal/polyfill'

export const timelineScale = { day: 144, week: 76, month: 5.5 } as const
export type TimelineScale = keyof typeof timelineScale
export const timelinePadding = 76
const epoch = Temporal.PlainDate.from('1970-01-01')
export const timelineDay = (date: string) => Temporal.PlainDate.from(date).since(epoch).days
export const timelineDate = (day: number) => epoch.add({ days: day }).toString()
export const timelineFirstDay = timelineDay('0001-01-01')
export const timelineLastDay = timelineDay('9999-12-31')
export type TimelineRange = { first: number; last: number }

export function dayPosition(day: number, origin: number, scale: TimelineScale): number {
  return timelinePadding + (day - origin) * timelineScale[scale]
}

export function positionDay(x: number, origin: number, scale: TimelineScale): number {
  return origin + Math.round((x - timelinePadding) / timelineScale[scale])
}

export function timelineRange(left: number, width: number, origin: number, end: number, scale: TimelineScale, buffer = 0): TimelineRange {
  const step = timelineScale[scale]
  const first = Math.min(end, Math.max(origin, origin + Math.floor((left - timelinePadding) / step) - buffer))
  return { first, last: Math.max(first, Math.min(end, origin + Math.ceil((left + width - timelinePadding) / step) + buffer)) }
}

export function rangeMonths(first: number, last: number): string[] {
  const months: string[] = []
  const end = timelineDate(last).slice(0, 7)
  for (let month = Temporal.PlainYearMonth.from(timelineDate(first).slice(0, 7)); ;) {
    const key = month.toString()
    if (key > end) break
    months.push(key)
    if (key === end) break
    month = month.add({ months: 1 })
  }
  return months
}
