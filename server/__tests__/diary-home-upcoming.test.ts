import { describe, expect, it } from 'vitest'
import { readDiaryHomeUpcoming } from '../diaryHomeUpcoming.js'
import type { diaryLifeStore } from '../diaryLife.js'
import type { diaryTaskStore } from '../diaryTasks.js'
import type { DiaryEvent } from '../../shared/diaryLife.js'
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
type Store = ReturnType<typeof diaryLifeStore>
type Tasks = ReturnType<typeof diaryTaskStore>

describe('Home Upcoming', () => {
  it('uses seven civil days, stable order, true occurrences and excludes completed, skipped or already-ended items', () => {
    const store = { events: () => ({ items: [
      event({ id: 'past', endTime: '11:30', startTime: '11:00', allDay: false }),
      event({ id: 'annual', title: 'Annual', startDate: '2024-12-22', endDate: '2024-12-22', recurrence: 'yearly' }),
      event({ id: 'later', startDate: '2026-12-28', endDate: '2026-12-28' }),
      event({ id: 'today' }),
    ], next: null }) } as unknown as Store
    const tasks = { taskItemsInRange: (start: string, end: string) => {
      expect([start, end]).toEqual(['2026-12-21', '2026-12-27'])
      return { items: [
        task({ id: 'done', completedAt: now }),
        task({ id: 'skipped', kind: 'recurring', skipped: true, seriesId: 'series', occurrenceDate: '2026-12-21' }),
        task({ id: 'open-series', title: 'Daily', kind: 'recurring', skipped: false, seriesId: 'series', occurrenceDate: '2026-12-23', dueDate: '2026-12-23' }),
      ], nextCursor: null }
    } } as unknown as Tasks
    expect(readDiaryHomeUpcoming(store, tasks, 'Asia/Shanghai', now)).toEqual({
      today: '2026-12-21',
      items: [
        { kind: 'event', id: 'today', date: '2026-12-21', title: 'Event', emoji: '🎯', occurrenceDate: '2026-12-21' },
        { kind: 'event', id: 'annual', date: '2026-12-22', title: 'Annual', emoji: '🎯', occurrenceDate: '2026-12-22' },
        { kind: 'task', id: 'series', date: '2026-12-23', title: 'Daily', occurrenceDate: '2026-12-23' },
      ],
    })
  })

  it('takes the earliest five across task pages instead of using the first five candidates', () => {
    const store = { events: () => ({ items: [event({ id: 'first' })], next: null }) } as unknown as Store
    const tasks = { taskItemsInRange: (_start: string, _end: string, cursor?: string) => cursor
      ? { items: Array.from({ length: 6 }, (_, index) => task({ id: String(index), dueDate: '2026-12-22' })), nextCursor: null }
      : { items: [task({ completedAt: now })], nextCursor: 'second-page' } } as unknown as Tasks
    expect(readDiaryHomeUpcoming(store, tasks, 'Asia/Shanghai', now).items.map(item => item.id)).toEqual(['first', '0', '1', '2', '3'])
  })
})
