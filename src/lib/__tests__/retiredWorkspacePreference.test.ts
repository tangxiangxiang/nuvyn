// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { ownerScopedStorageKey, removeRetiredWorkspacePreference, NUVYN_BROWSER_STORAGE_KEYS } from '../../technicalNamespace'

describe('obsolete browser preference cleanup', () => {
  const owner = { id: 7, username: 'owner' }
  const other = { id: 8, username: 'other' }
  beforeEach(() => localStorage.clear())
  it('removes only the authenticated owner retired workspace key, preserving unrelated preferences', () => {
    const key = ownerScopedStorageKey('nuvyn.workspace.default', owner)
    const otherKey = ownerScopedStorageKey('nuvyn.workspace.default', other)
    localStorage.setItem(key, 'ledger')
    localStorage.setItem(otherKey, 'board')
    localStorage.setItem(NUVYN_BROWSER_STORAGE_KEYS.theme, 'dark')
    removeRetiredWorkspacePreference(owner)
    expect(localStorage.getItem(key)).toBeNull()
    expect(localStorage.getItem(otherKey)).toBe('board')
    expect(localStorage.getItem(NUVYN_BROWSER_STORAGE_KEYS.theme)).toBe('dark')
    expect(() => removeRetiredWorkspacePreference(owner)).not.toThrow()
    expect(() => removeRetiredWorkspacePreference(owner, null)).not.toThrow()
  })
})
