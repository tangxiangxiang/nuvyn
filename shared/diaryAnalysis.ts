import type { EventFields } from './diaryLife.js'
import type { TaskRecurrenceRule } from './diaryTaskRecurrence.js'

export const DIARY_ANALYSIS_CATEGORIES = ['diary', 'events', 'todo'] as const
export const DIARY_ANALYSIS_MODES = ['month', 'year', 'all', 'custom'] as const
export type DiaryAnalysisCategory = typeof DIARY_ANALYSIS_CATEGORIES[number]
export type DiaryAnalysisMode = typeof DIARY_ANALYSIS_MODES[number]

export interface DiaryAnalysisRequest {
  mode: DiaryAnalysisMode
  categories: DiaryAnalysisCategory[]
  start?: string
  end?: string
}

export interface DiaryAnalysisDay {
  date: string
  mood: string | null
  entries: string[]
  attachmentCount?: number
}

export type DiaryAnalysisEvent = Pick<EventFields,
  'title' | 'description' | 'emoji' | 'startDate' | 'endDate' | 'startTime' | 'endTime' | 'allDay' | 'dateRule'
> & { type: EventFields['type'] | 'schedule' }

export interface DiaryAnalysisTask {
  kind: 'one-off'
  title: string
  description: string
  startDate: string | null
  startTime: string | null
  dueDate: string | null
  dueTime: string | null
  completedAt: string | null
  status: 'pending' | 'overdue' | 'completed' | 'completed-late'
}

export interface DiaryAnalysisSeries {
  kind: 'recurring'
  title: string
  description: string
  dueTime: string | null
  effectiveFrom: string
  recurrence: TaskRecurrenceRule
  occurrences: { date: string; status: 'pending' | 'completed' | 'skipped'; completedAt: string | null }[]
}

export interface DiaryAnalysisExport {
  version: 1
  exportedAt: string
  timezone: string
  range: { mode: DiaryAnalysisMode; start: string | null; end: string }
  taskStateSemantics?: string
  diary?: DiaryAnalysisDay[]
  events?: DiaryAnalysisEvent[]
  todo?: (DiaryAnalysisTask | DiaryAnalysisSeries)[]
}
