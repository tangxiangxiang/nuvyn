import {
  isPrivateProjectReference, type ProjectAttachmentCandidate, type HomeProject, type HomeProjectScheduleCount,
  type Project, type ProjectReference, type ProjectReferenceKey,
} from '../../../shared/projects'
import { authFetch, diaryAuthFetch } from '../../lib/auth-session'

export class ProjectApiError extends Error {
  readonly status: number
  constructor(status: number) {
    super('Project request failed')
    this.status = status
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
  if (!response.ok) throw new ProjectApiError(response.status)
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}

type ProjectFields = Omit<Project, 'id'>
function location(id: string): string { return '/' + encodeURIComponent(id) }

export const projectsApi = {
  searchAttachments: (query: string, cursor: string | null, signal: AbortSignal) =>
    request<{ results: ProjectReference[]; cursor: string | null }>('/attachment-search?' + new URLSearchParams({ q: query, ...(cursor ? { cursor } : {}) }), 'GET', undefined, signal),
  linkAttachment: (id: string, candidate: ProjectAttachmentCandidate, signal: AbortSignal) =>
    request<void>(location(id) + '/attachments', 'POST', candidate, signal),
  attachmentUrl: (id: string, key: ProjectReferenceKey, preview = false) => '/api/projects' + location(id) + '/attachments/' + key.kind + '/' + encodeURIComponent(key.id) + (preview ? '/preview' : '/download'),
  searchLedger: (query: string, cursor: string | null, signal: AbortSignal) =>
    request<{ results: ProjectReference[]; cursor: string | null }>('/ledger-search?' + new URLSearchParams({ q: query, ...(cursor ? { cursor } : {}) }), 'GET', undefined, signal),
  home: (signal: AbortSignal, all = false) => request<{ projects: HomeProject[] }>('/home' + (all ? '?scope=all' : ''), 'GET', undefined, signal),
  homeSchedule: (signal: AbortSignal, all = false) => request<{ counts: HomeProjectScheduleCount[] }>('/home/diary' + (all ? '?scope=all' : ''), 'GET', undefined, signal, true),
  list: (signal?: AbortSignal) => request<{ projects: Project[] }>('', 'GET', undefined, signal),
  detail: (id: string, signal?: AbortSignal) => request<{ project: Project; references: ProjectReference[] }>(location(id), 'GET', undefined, signal),
  diary: (id: string, signal: AbortSignal) => request<{ references: ProjectReference[] }>(location(id) + '/diary', 'GET', undefined, signal, true),
  create: (fields: ProjectFields, signal?: AbortSignal) => request<{ project: Project }>('', 'POST', fields, signal),
  update: (id: string, fields: ProjectFields, signal?: AbortSignal) => request<{ project: Project }>(location(id), 'PATCH', fields, signal),
  delete: (id: string, signal?: AbortSignal) => request<void>(location(id), 'DELETE', undefined, signal),
  reference: (projectId: string, key: ProjectReferenceKey, add: boolean, signal: AbortSignal) =>
    request<void>(location(projectId) + '/references/' + key.kind + '/' + encodeURIComponent(key.id),
      add ? 'PUT' : 'DELETE', undefined, signal, isPrivateProjectReference(key.kind)),
}
