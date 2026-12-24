import { describe, expect, it } from 'vitest'
import type { ProjectReference } from '../../../../shared/projects'
import { projectScheduleGroups, scheduleDate } from '../projectSchedule'

const row = (id: string, kind: ProjectReference['kind'], date?: string, completed?: boolean): ProjectReference => ({ id, kind, title: id, date, completed })
describe('project Schedule presentation', () => {
  it('keeps pending and completed to-dos separate, with due dates ascending and undated series last', () => {
    const rows = [row('done', 'todo', '2026-12-01', true), row('later', 'todo', '2027-01-01'), row('series', 'todo-series'), row('today', 'todo', '2026-12-24')]
    expect(projectScheduleGroups('todo', rows, '2026-12-24').map(group => [group.label, group.rows.map(item => item.id)])).toEqual([
      ['projects.picker_open', ['today', 'later', 'series']],
      ['projects.completed', ['done']],
    ])
  })
  it('uses the current server-projected recurrence rather than an original historical date', () => {
    const recurring = { ...row('anniversary', 'event', '2000-12-25'), eventSchedule: { date: '2026-12-25', upcoming: true, time: null } }
    const rows = [row('old', 'event', '2025-01-01'), row('recent', 'event', '2026-12-23'), row('future', 'event', '2027-01-01'), recurring]
    expect(scheduleDate(recurring)).toBe('2026-12-25')
    expect(projectScheduleGroups('event', rows, '2026-12-24').map(group => [group.label, group.rows.map(item => item.id)])).toEqual([
      ['home.upcoming', ['anniversary', 'future']],
      ['projects.event_history', ['recent', 'old']],
    ])
    expect(projectScheduleGroups('event', [], '2026-12-24')).toEqual([])
  })
})
