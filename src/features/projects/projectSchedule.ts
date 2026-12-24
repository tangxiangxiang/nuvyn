import type { ProjectReference } from '../../../shared/projects'

export type ProjectScheduleGroup = { label: 'projects.picker_open' | 'projects.completed' | 'home.upcoming' | 'projects.event_history'; rows: ProjectReference[] }

export function scheduleDate(row: ProjectReference) {
  return row.eventSchedule?.date ?? row.date ?? null
}

export function projectScheduleGroups(kind: 'todo' | 'event', rows: readonly ProjectReference[], today: string): ProjectScheduleGroup[] {
  const ascending = (a: ProjectReference, b: ProjectReference) =>
    (scheduleDate(a) ?? '9999-12-31').localeCompare(scheduleDate(b) ?? '9999-12-31') || a.id.localeCompare(b.id)
  const upcoming = (row: ProjectReference) => row.eventSchedule?.upcoming ?? (scheduleDate(row) ?? '') >= today
  const groups: ProjectScheduleGroup[] = kind === 'todo'
    ? [
        { label: 'projects.picker_open', rows: rows.filter(row => !row.completed).sort(ascending) },
        { label: 'projects.completed', rows: rows.filter(row => row.completed).sort(ascending) },
      ]
    : [
        { label: 'home.upcoming', rows: rows.filter(upcoming).sort(ascending) },
        { label: 'projects.event_history', rows: rows.filter(row => !upcoming(row)).sort((a, b) => ascending(b, a)) },
      ]
  return groups.filter(group => group.rows.length > 0)
}
