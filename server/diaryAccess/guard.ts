import { classifyDiaryPath } from '../../shared/diaryProtocol.js'
import { getAuthRuntime } from '../auth/runtime.js'
import { readDiaryAccessCapability, type DiaryBodyOperation } from './service.js'

/** History routes conventionally include `.md`; the live API uses logical paths. */
function logicalBodyPath(path: string): string {
  return path.endsWith('.md') ? path.slice(0, -3) : path
}

function lockedResponse(c: any): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({ error: 'Diary access is locked.', code: 'diary-locked' }, 423)
}

export function isManagedDiaryBodyPath(path: string): boolean {
  return classifyDiaryPath(logicalBodyPath(path)) === 'managed'
}

export function hasDiaryBodyAccess(sessionId: unknown, capability: unknown): boolean {
  if (typeof sessionId !== 'number') return false
  const runtime = getAuthRuntime()
  return Boolean(runtime && runtime.diaryAccess.isCapabilityValid(sessionId, capability))
}

/** Execute a bounded body operation without exposing the live DEK to routes. */
export async function withDiaryBodyOperation<T>(
  c: any,
  callback: (operation: DiaryBodyOperation) => Promise<T> | T,
): Promise<T | null> {
  const runtime = getAuthRuntime()
  const sessionId = c.get('authSessionId')
  const capability = readDiaryAccessCapability(c.req.raw.headers)
  if (!runtime || typeof sessionId !== 'number') return null
  return runtime.diaryAccess.withBodyOperation(sessionId, capability, callback)
}

/**
 * Return a 423 response for managed Diary body access without a capability.
 * Structural metadata endpoints intentionally do not call this helper.
 */
export function requireDiaryBodyAccess(c: any, path: string): Response | null {
  if (!isManagedDiaryBodyPath(path)) return null
  const runtime = getAuthRuntime()
  const sessionId = c.get('authSessionId')
  const capability = readDiaryAccessCapability(c.req.raw.headers)
  if (runtime && hasDiaryBodyAccess(sessionId, capability)) return null
  return lockedResponse(c)
}

/** Stable 422 for private managed-Diary metadata operations. */
export function rejectManagedDiaryPrivateMetadata(c: any): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({
    error: 'Private managed Diary metadata is unavailable until an adapter-aware owner exists.',
    code: 'diary-private-metadata-unsupported',
  }, 422)
}
