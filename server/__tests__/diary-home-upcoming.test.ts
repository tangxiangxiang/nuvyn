import { describe, expect, it } from 'vitest'
import { readDiaryHomeUpcoming } from '../diaryHomeUpcoming.js'
import type { DiaryEvent } from '../../shared/diaryLife.js'
import { lunarOccurrenceInYear } from '../../shared/lunarCalendar.js'
import type { DiaryTaskListItem } from '../../shared/diaryTasks.js'

const now = Date.parse('2026-12-21T04:00:00Z')
const event = (values: Partial<DiaryEvent>): DiaryEvent => ({
  id: 'event', title: 'Event', description: 'Do not send', allDay: true,
  startTime: null, endTime: null, startDate: '2026-12-21', endDate: '2026-12-21',
  recurrence: 'none', type: 'milestone', emoji: '🎯', ...values,
} as DiaryEvent)
const task = (values: Partial<DiaryTaskListItem>): DiaryTaskListItem => ({
  id: 'task', title: 'Todo', description: 'Do not send', dueDate: '2026-12-21', dueTime: null,
  kind: 'one-off', completedAt: null, ...values,
} as DiaryTaskListItem)
function upcoming(events: DiaryEvent[], tasks: DiaryTaskListItem[] = [], instant = now) {
  return readDiaryHomeUpcoming({ upcomingEventCandidates: () => events }, {
    upcomingTasks(today, zone, when, limit) {
      expect([today, zone, when, limit]).toEqual(['2026-12-21', 'Asia/Shanghai', instant, 5])
      return tasks
    },
  }, 'Asia/Shanghai', instant)
}

describe('Home Upcoming', () => {
  it('keeps the actual nearest five, ordered stably, even when the next items are months away', () => {
    const result = upcoming([
      event({ id: 'historical', startDate: '2026-05-02', endDate: '2026-05-02' }),
      event({ id: 'past-today', endTime: '11:30', startTime: '11:00', allDay: false }),
      event({ id: 'long', startDate: '2032-01-01', endDate: '2032-01-01' }),
      event({ id: 'far', startDate: '2027-06-21', endDate: '2027-06-21' }),
      event({ id: 'b', startDate: '2026-12-29', endDate: '2026-12-29' }),
      event({ id: 'a', startDate: '2026-12-29', endDate: '2026-12-29' }),
      event({ id: 'today' }),
    ], [task({ id: 'tomorrow', dueDate: '2026-12-22' })])
    expect(result.items.map(item => [item.id, item.date])).toEqual([
      ['today', '2026-12-21'], ['tomorrow', '2026-12-22'], ['a', '2026-12-29'],
      ['b', '2026-12-29'], ['far', '2027-06-21'],
    ])
    expect(JSON.stringify(result)).not.toContain('Do not send')
  })

  it('is not empty merely because nothing is scheduled in the next week', () => {
    const result = upcoming([
      event({ id: 'day-eight', startDate: '2026-12-29', endDate: '2026-12-29' }),
      event({ id: 'months-later', startDate: '2027-06-21', endDate: '2027-06-21' }),
    ])
    expect(result.items.map(item => item.id)).toEqual(['day-eight', 'months-later'])
  })

  it('uses the next actual lunar, leap-day and elapsed annual occurrences, one per series', () => {
    const result = upcoming([
      event({
        id: 'lunar', title: '小家生日', type: 'birthday', birthday: { birthLunarYear: 2000 },
        startDate: '2024-02-10', endDate: '2024-02-10', recurrence: 'yearly',
        dateRule: { calendar: 'chinese', lunarMonth: 1, lunarDay: 1, isLeapMonth: false, leapMonthPolicy: 'regular-month', shortMonthPolicy: 'last-day' },
      }),
      event({ id: 'leap', title: '小春生日', type: 'birthday', birthday: { birthGregorianYear: 2000 }, startDate: '2024-02-29', endDate: '2024-02-29', recurrence: 'yearly' }),
      event({ id: 'ended-this-year', startDate: '2024-12-21', endDate: '2024-12-21', recurrence: 'yearly', allDay: false, startTime: '08:00', endTime: '09:00' }),
    ])
    expect(result.items.map(item => [item.id, item.date, item.kind === 'event' && item.occurrenceDate])).toEqual([
      ['lunar', '2027-02-06', '2027-02-06'],
      ['leap', '2027-02-28', '2027-02-28'],
      ['ended-this-year', '2027-12-21', '2027-12-21'],
    ])
  })

  it('preserves a lunar year-end occurrence that falls in the next Gregorian year', () => {
    const dateRule = { calendar: 'chinese', lunarMonth: 12, lunarDay: 20, isLeapMonth: false, leapMonthPolicy: 'regular-month', shortMonthPolicy: 'last-day' } as const
    const target = lunarOccurrenceInYear(dateRule, 2026)!
    expect(target.startsWith('2027-')).toBe(true)
    const result = upcoming([event({
      startDate: '2024-01-30', endDate: '2024-01-30', recurrence: 'yearly', dateRule,
    })])
    expect(result.items).toMatchObject([{ date: target, occurrenceDate: target }])
  })

  it('retains the original occurrence for ongoing events and refreshes at their visible deadline', () => {
    const result = upcoming([
      event({ id: 'spanning', legacySchedule: true, startDate: '2026-12-20', endDate: '2026-12-21', allDay: false, startTime: '10:00', endTime: '13:00' }),
      event({ id: 'period', type: 'period', startDate: '2025-11-01', endDate: '2027-01-03' }),
    ], [task({ dueTime: '12:15' })])
    expect(result.items.map(item => [item.id, item.date, item.occurrenceDate])).toEqual([
      ['spanning', '2026-12-21', '2026-12-20'],
      ['task', '2026-12-21', undefined],
      ['period', '2027-01-03', '2027-01-03'],
    ])
    expect(result.refreshAfterMs).toBe(15 * 60_000 + 1)
    expect(upcoming([])).toEqual({ today: '2026-12-21', refreshAfterMs: 12 * 3600_000, items: [] })
  })
})
