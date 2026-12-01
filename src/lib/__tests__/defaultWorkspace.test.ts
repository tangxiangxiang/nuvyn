// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { AuthUser } from '../auth-api'
import { resolveDefaultWorkspacePath, resolvePostAuthPath, readDefaultWorkspace, writeDefaultWorkspace } from '../defaultWorkspace'
import { NUVYN_BROWSER_STORAGE_KEYS, ownerScopedStorageKey, writeStorageKey } from '../../technicalNamespace'

const owner: AuthUser = { id: 7, username: 'owner' }
const otherOwner: AuthUser = { id: 8, username: 'other' }

beforeEach(() => localStorage.clear())

describe('default workspace preference', () => {
  it('defaults to Note when no valid owner preference exists', () => {
    expect(readDefaultWorkspace(owner)).toBe('note')
    expect(resolveDefaultWorkspacePath(owner)).toBe('/vault')
    expect(resolveDefaultWorkspacePath(null)).toBe('/vault')
  })

  it.each([
    ['note', '/vault'],
    ['diary', '/diary'],
    ['ledger', '/ledger'],
    ['board', '/board'],
  ] as const)('maps %s to its fixed internal route', (workspace, path) => {
    writeDefaultWorkspace(workspace, owner)
    expect(readDefaultWorkspace(owner)).toBe(workspace)
    expect(resolveDefaultWorkspacePath(owner)).toBe(path)
  })

  it('isolates preferences by owner identity', () => {
    writeDefaultWorkspace('ledger', owner)
    writeDefaultWorkspace('board', otherOwner)

    expect(readDefaultWorkspace(owner)).toBe('ledger')
    expect(readDefaultWorkspace(otherOwner)).toBe('board')
  })

  it('ignores malformed workspace values and never treats storage as a route', () => {
    const key = ownerScopedStorageKey(NUVYN_BROWSER_STORAGE_KEYS.defaultWorkspace, owner)
    writeStorageKey(key, '/ledger/transactions')

    expect(readDefaultWorkspace(owner)).toBe('note')
    expect(resolveDefaultWorkspacePath(owner)).toBe('/vault')
  })

  it('uses safe explicit internal redirects before the preference', () => {
    writeDefaultWorkspace('ledger', owner)

    expect(resolvePostAuthPath('/vault/inbox/welcome?view=read#intro', owner))
      .toBe('/vault/inbox/welcome?view=read#intro')
    expect(resolvePostAuthPath('/diary', owner)).toBe('/diary')
    expect(resolvePostAuthPath('https://outside.example', owner)).toBe('/ledger')
    expect(resolvePostAuthPath('/', owner)).toBe('/ledger')
  })

  it('falls back safely when local storage is unavailable', () => {
    expect(readDefaultWorkspace(owner, null)).toBe('note')
    expect(resolveDefaultWorkspacePath(owner)).toBe('/vault')
    expect(() => writeDefaultWorkspace('diary', owner, null)).not.toThrow()
  })
})
