import type { AuthUser } from './auth-api'
import { safeInternalRedirect } from './auth-redirect'
import {
  NUVYN_BROWSER_STORAGE_KEYS,
  ownerScopedStorageKey,
  readStorageKey,
  writeStorageKey,
} from '../technicalNamespace'
import {
  isWorkspaceNavigationAvailable,
  workspaceCompactNavigationQuery,
  type WorkspaceNavigationKey,
  type WorkspaceNavigationViewport,
} from './workspace'

export type DefaultWorkspace = WorkspaceNavigationKey

export const DEFAULT_WORKSPACES: readonly DefaultWorkspace[] = ['note', 'diary', 'ledger', 'board']

const DEFAULT_WORKSPACE_ROUTES: Record<DefaultWorkspace, string> = {
  note: '/vault',
  diary: '/diary',
  ledger: '/ledger',
  board: '/board',
}

export function isDefaultWorkspace(value: unknown): value is DefaultWorkspace {
  return typeof value === 'string' && DEFAULT_WORKSPACES.some((workspace) => workspace === value)
}

function preferenceKey(owner: AuthUser): string {
  return ownerScopedStorageKey(NUVYN_BROWSER_STORAGE_KEYS.defaultWorkspace, owner)
}

export function readDefaultWorkspace(
  owner: AuthUser | null | undefined,
  storage?: Storage | null,
): DefaultWorkspace {
  if (!owner) return 'note'
  const value = readStorageKey(preferenceKey(owner), storage, isDefaultWorkspace)
  return isDefaultWorkspace(value) ? value : 'note'
}

export function writeDefaultWorkspace(
  value: unknown,
  owner: AuthUser | null | undefined,
  storage?: Storage | null,
): void {
  if (!owner || !isDefaultWorkspace(value)) return
  writeStorageKey(preferenceKey(owner), value, storage)
}

function currentViewport(): WorkspaceNavigationViewport {
  try {
    return typeof window !== 'undefined'
      && window.matchMedia(workspaceCompactNavigationQuery).matches
      ? 'compact'
      : 'desktop'
  } catch {
    return 'desktop'
  }
}

export function resolveDefaultWorkspacePath(
  owner: AuthUser | null | undefined,
  viewport = currentViewport(),
): string {
  const workspace = readDefaultWorkspace(owner)
  return isWorkspaceNavigationAvailable(workspace, viewport)
    ? DEFAULT_WORKSPACE_ROUTES[workspace]
    : DEFAULT_WORKSPACE_ROUTES.note
}

/** A validated explicit destination wins; the root path means the configured home. */
export function resolvePostAuthPath(
  redirect: unknown,
  owner: AuthUser | null | undefined,
): string {
  const target = safeInternalRedirect(redirect, '')
  const isHomeTarget = target === '/' || target.startsWith('/?') || target.startsWith('/#')
  return target && !isHomeTarget
    ? target
    : resolveDefaultWorkspacePath(owner)
}
