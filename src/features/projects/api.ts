import {
  isPrivateProjectReference, type ProjectAttachmentCandidate, type HomeProject, type HomeProjectScheduleCount,
  type Project, type ProjectFinanceSummary, type ProjectReference, type ProjectReferenceKey, type ProjectPickerKind, type ProjectPickerFilters, type ProjectPickerPage,
} from '../../../shared/projects'
import { authFetch, diaryAuthFetch } from '../../lib/auth-session'

export class ProjectApiError extends Error {
  readonly status: number
  readonly code?: string
  constructor(status: number, code?: string) {
    super('Project request failed')
    this.status = status
    this.code = code
  }
}

async function request<T>(suffix = '', method = 'GET', body?: unknown, signal?: AbortSignal, diary = false): Promise<T> {
  const fetch = diary ? diaryAuthFetch : authFetch
  const response = await fetch('/api/projects' + suffix, {
    method, signal, cache: 'no-store',
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  if (!response.ok) {
    const failure = response.status === 409 ? await response.json().catch(() => null) : null
    throw new ProjectApiError(response.status, typeof failure?.code === 'string' ? failure.code : undefined)
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}

type ProjectFields = Omit<Project, 'id'>
type Profile = Omit<ProjectFields, 'pinned'>
type ProjectPatch = { pinned: boolean } | (Profile & { expected: Profile })
function location(id: string): string { return '/' + encodeURIComponent(id) }

export const projectsApi = {
  candidates(projectId: string, kind: ProjectPickerKind, query: string, filters: ProjectPickerFilters, cursor: string | null, signal: AbortSignal) {
    const params = new URLSearchParams({ q: query, ...(cursor ? { cursor } : {}) })
    if (kind === 'attachment-file') {
      params.set('project', projectId)
      if (filters.attachmentType) params.set('type', filters.attachmentType)
      return request<ProjectPickerPage>('/attachment-search?' + params, 'GET', undefined, signal)
    }
    if (kind === 'ledger') {
      params.set('project', projectId)
      if (filters.transactionType) params.set('type', filters.transactionType)
      if (filters.from) params.set('from', filters.from)
      if (filters.to) params.set('to', filters.to)
      return request<ProjectPickerPage>('/ledger-search?' + params, 'GET', undefined, signal)
    }
    params.set('kind', kind)
    if (filters.directory) params.set('directory', filters.directory)
    if (filters.status) params.set('status', filters.status)
    if (filters.from) params.set('from', filters.from)
    if (filters.to) params.set('to', filters.to)
    const diary = isPrivateProjectReference(kind)
    return request<ProjectPickerPage>(location(projectId) + (diary ? '/diary-candidates?' : '/candidates?') + params, 'GET', undefined, signal, diary)
  },
  linkAttachment: (id: string, candidate: ProjectAttachmentCandidate, signal: AbortSignal) =>
    request<void>(location(id) + '/attachments', 'POST', candidate, signal),
  attachmentUrl: (id: string, key: ProjectReferenceKey, preview = false) => '/api/projects' + location(id) + '/attachments/' + key.kind + '/' + encodeURIComponent(key.id) + (preview ? '/preview' : '/download'),
  home: (signal: AbortSignal, all = false) => request<{ projects: HomeProject[] }>('/home' + (all ? '?scope=all' : ''), 'GET', undefined, signal),
  homeSchedule: (signal: AbortSignal, all = false) => request<{ counts: HomeProjectScheduleCount[] }>('/home/diary' + (all ? '?scope=all' : ''), 'GET', undefined, signal, true),
  list: (signal?: AbortSignal) => request<{ projects: Project[] }>('', 'GET', undefined, signal),
  detail: (id: string, signal?: AbortSignal) => request<{ project: Project; references: ProjectReference[]; financeSummary: ProjectFinanceSummary | null }>(location(id), 'GET', undefined, signal),
  diary: (id: string, signal: AbortSignal) => request<{ references: ProjectReference[] }>(location(id) + '/diary', 'GET', undefined, signal, true),
  create: (fields: ProjectFields, signal?: AbortSignal) => request<{ project: Project }>('', 'POST', fields, signal),
  update: (id: string, fields: ProjectPatch, signal?: AbortSignal) => request<{ project: Project }>(location(id), 'PATCH', fields, signal),
  delete: (id: string, signal?: AbortSignal) => request<void>(location(id), 'DELETE', undefined, signal),
  reference: (projectId: string, key: ProjectReferenceKey, add: boolean, signal: AbortSignal) =>
    request<void>(location(projectId) + '/references/' + key.kind + '/' + encodeURIComponent(key.id),
      add ? 'PUT' : 'DELETE', undefined, signal, isPrivateProjectReference(key.kind)),
}
