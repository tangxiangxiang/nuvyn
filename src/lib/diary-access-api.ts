import { authFetch, diaryAuthFetch } from './auth-session'
import { jsonOrThrow } from './api'

export type DiaryAccessState = 'UNINITIALIZED' | 'LOCKED' | 'UNLOCKED'
export type DiaryAccessMode = 'protected' | 'standard'

export interface DiaryAccessStatus {
  state: DiaryAccessState
  mode?: DiaryAccessMode
  epoch?: number
  capability?: string
}

export interface DiaryAccessPolicy {
  mode: DiaryAccessMode
}

export interface DiaryAccessUnlocked extends DiaryAccessStatus {
  state: 'UNLOCKED'
  capability: string
  epoch: number
}

function isState(value: unknown): value is DiaryAccessState {
  return value === 'UNINITIALIZED' || value === 'LOCKED' || value === 'UNLOCKED'
}

function validateStatus(value: unknown): DiaryAccessStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Diary access returned an invalid status.')
  }
  const record = value as Record<string, unknown>
  if (!isState(record.state)) throw new Error('Diary access returned an invalid status.')
  return {
    state: record.state,
    mode: record.mode === 'standard' ? 'standard' : 'protected',
    ...(typeof record.epoch === 'number' ? { epoch: record.epoch } : {}),
    ...(typeof record.capability === 'string' ? { capability: record.capability } : {}),
  }
}

function validateUnlocked(value: unknown): DiaryAccessUnlocked {
  const status = validateStatus(value)
  const record = value as Record<string, unknown>
  if (status.state !== 'UNLOCKED' || typeof record.capability !== 'string' || !record.capability) {
    throw new Error('Diary access returned an invalid unlock response.')
  }
  if (typeof record.epoch !== 'number' || !Number.isSafeInteger(record.epoch)) {
    throw new Error('Diary access returned an invalid unlock response.')
  }
  return { state: 'UNLOCKED', mode: status.mode, capability: record.capability, epoch: record.epoch }
}

export async function getDiaryAccessStatus(): Promise<DiaryAccessStatus> {
  // Status is the access-session reconciliation seam: when this browser
  // process already holds a capability, the server must be able to report
  // UNLOCKED rather than making the caller infer that a missing header means
  // that the Diary is locked. Setup/unlock remain ordinary auth requests;
  // only this capability-aware status read uses the explicit Diary seam.
  return validateStatus(await jsonOrThrow(await diaryAuthFetch('/api/diary/access/status')))
}

export async function getDiaryAccessPolicy(): Promise<DiaryAccessPolicy> {
  const response = await jsonOrThrow(await authFetch('/api/diary/access/policy'))
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('Diary access returned an invalid policy.')
  }
  const mode = (response as Record<string, unknown>).mode
  if (mode !== 'protected' && mode !== 'standard') throw new Error('Diary access returned an invalid policy.')
  return { mode }
}

export async function setDiaryAccessPolicy(mode: DiaryAccessMode, password: string): Promise<DiaryAccessPolicy> {
  const response = await jsonOrThrow(await authFetch('/api/diary/access/policy', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode, password }),
  }))
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('Diary access returned an invalid policy.')
  }
  const resolvedMode = (response as Record<string, unknown>).mode
  if (resolvedMode !== mode) throw new Error('Diary access returned an invalid policy.')
  return { mode: resolvedMode as DiaryAccessMode }
}

export async function initializeStandardDiaryAccess(): Promise<DiaryAccessStatus> {
  return validateStatus(await jsonOrThrow(await authFetch('/api/diary/access/initialize', { method: 'POST' })))
}

async function postPassword(path: string, password: string, rememberDevice: boolean): Promise<DiaryAccessUnlocked> {
  return validateUnlocked(await jsonOrThrow(await authFetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password, rememberDevice }),
  })))
}

export function setupDiaryAccess(password: string, rememberDevice = false): Promise<DiaryAccessUnlocked> {
  return postPassword('/api/diary/access/setup', password, rememberDevice)
}

export function unlockDiaryAccess(password: string, rememberDevice = false): Promise<DiaryAccessUnlocked> {
  return postPassword('/api/diary/access/unlock', password, rememberDevice)
}

export async function resumeDiaryAccess(): Promise<DiaryAccessUnlocked | { state: 'LOCKED' }> {
  const response = await jsonOrThrow(await authFetch('/api/diary/access/resume', { method: 'POST' }))
  const status = validateStatus(response)
  return status.state === 'UNLOCKED' ? validateUnlocked(response) : { state: 'LOCKED' }
}

export async function lockDiaryAccess(): Promise<void> {
  await jsonOrThrow(await authFetch('/api/diary/access/lock', { method: 'POST' }))
}
