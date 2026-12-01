import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const authState = ref<'authenticated' | 'unauthenticated'>('authenticated')

vi.mock('../../../lib/diary-access-api', () => ({
  getDiaryAccessStatus: vi.fn(),
  resumeDiaryAccess: vi.fn(),
  lockDiaryAccess: vi.fn(),
  setupDiaryAccess: vi.fn(),
  unlockDiaryAccess: vi.fn(),
}))
vi.mock('../../useAuth', () => ({
  useAuth: () => ({
    state: authState,
    onSessionExpired: (_listener: () => void) => () => {},
  }),
}))

import {
  getDiaryAccessStatus,
  resumeDiaryAccess,
  unlockDiaryAccess,
} from '../../../lib/diary-access-api'
import { getDiaryCapability } from '../../../lib/diary-capability'
import {
  resetDiaryAccessSessionForTesting,
  refreshDiaryAccessSession,
  subscribeDiaryTeardown,
  useDiaryAccessSession,
} from '../useDiaryAccessSession'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

describe('D8.1 Diary client transition generation', () => {
  beforeEach(() => {
    authState.value = 'authenticated'
    resetDiaryAccessSessionForTesting()
    vi.mocked(getDiaryAccessStatus).mockReset()
    vi.mocked(resumeDiaryAccess).mockReset()
    vi.mocked(unlockDiaryAccess).mockReset()
  })

  it('ignores a stale UNLOCKED status after clear/server lock', async () => {
    const pending = deferred<{ state: 'UNLOCKED'; epoch: number }>()
    vi.mocked(getDiaryAccessStatus).mockReturnValue(pending.promise)
    const access = useDiaryAccessSession()
    const status = access.ensureStatus()
    access.clear()
    pending.resolve({ state: 'UNLOCKED', epoch: 4 })
    await status
    expect(access.isUnlocked.value).toBe(false)
    expect(access.statusResolved.value).toBe(false)
    expect(getDiaryCapability()).toBeNull()
  })

  it('ignores a stale unlock after auth invalidation', async () => {
    const pending = deferred<{ state: 'UNLOCKED'; capability: string; epoch: number }>()
    vi.mocked(unlockDiaryAccess).mockReturnValue(pending.promise)
    const access = useDiaryAccessSession()
    const unlock = access.unlock('secondary password')
    authState.value = 'unauthenticated'
    await Promise.resolve()
    pending.resolve({ state: 'UNLOCKED', capability: 'stale-capability', epoch: 5 })
    await unlock
    expect(access.isUnlocked.value).toBe(false)
    expect(getDiaryCapability()).toBeNull()
  })

  it('lets a newer transition supersede an older unlock result', async () => {
    const older = deferred<{ state: 'UNLOCKED'; capability: string; epoch: number }>()
    const newer = deferred<{ state: 'UNLOCKED'; capability: string; epoch: number }>()
    vi.mocked(unlockDiaryAccess)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    const access = useDiaryAccessSession()
    const first = access.unlock('old password')
    const second = access.unlock('new password')
    newer.resolve({ state: 'UNLOCKED', capability: 'current-capability', epoch: 2 })
    await second
    older.resolve({ state: 'UNLOCKED', capability: 'stale-capability', epoch: 1 })
    await first
    expect(access.isUnlocked.value).toBe(true)
    expect(access.epoch.value).toBe(2)
    expect(access.statusResolved.value).toBe(true)
    expect(getDiaryCapability()).toBe('current-capability')
  })

  it('keeps status reconciliation resolved after a real lock boundary', async () => {
    vi.mocked(getDiaryAccessStatus).mockResolvedValue({ state: 'UNLOCKED', epoch: 7 })
    const access = useDiaryAccessSession()

    await access.ensureStatus()
    expect(access.statusResolved.value).toBe(true)
    expect(access.isUnlocked.value).toBe(true)

    access.clear()
    expect(access.state.value).toBe('LOCKED')
    expect(access.statusResolved.value).toBe(true)
  })

  it('fences derived holders when status polling observes an external lock', async () => {
    vi.mocked(getDiaryAccessStatus)
      .mockResolvedValueOnce({ state: 'UNLOCKED', epoch: 7 })
      .mockResolvedValueOnce({ state: 'LOCKED' })
    const events: string[] = []
    const unsubscribe = subscribeDiaryTeardown((event) => events.push(event.reason))
    const access = useDiaryAccessSession()

    await access.ensureStatus()
    await access.ensureStatus()

    unsubscribe()
    expect(events).toContain('auth-invalidated')
    expect(access.isUnlocked.value).toBe(false)
    expect(getDiaryCapability()).toBeNull()
  })

  it('invalidates private holders when reconciliation returns an unlocked replacement epoch', async () => {
    vi.mocked(getDiaryAccessStatus)
      .mockResolvedValueOnce({ state: 'UNLOCKED', mode: 'standard', epoch: 7, capability: 'old-grant' })
      .mockResolvedValueOnce({ state: 'UNLOCKED', mode: 'standard', epoch: 9, capability: 'new-grant' })
    const teardown = vi.fn()
    const unsubscribe = subscribeDiaryTeardown(teardown)
    try {
      const access = useDiaryAccessSession()
      await access.ensureStatus()
      await access.ensureStatus()
      expect(teardown).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'capability-replaced' }))
      expect(access.epoch.value).toBe(9)
      expect(getDiaryCapability()).toBe('new-grant')
    } finally {
      unsubscribe()
    }
  })

  it('restores only a fresh locked bootstrap from the remembered-device endpoint', async () => {
    vi.mocked(getDiaryAccessStatus).mockResolvedValue({ state: 'LOCKED' })
    vi.mocked(resumeDiaryAccess).mockResolvedValue({
      state: 'UNLOCKED', capability: 'restored-capability', epoch: 9,
    })
    const access = useDiaryAccessSession()
    expect(await access.ensureStatus()).toBe('UNLOCKED')
    expect(access.epoch.value).toBe(9)
    expect(getDiaryCapability()).toBe('restored-capability')
    expect(resumeDiaryAccess).toHaveBeenCalledTimes(1)

    vi.mocked(getDiaryAccessStatus).mockResolvedValue({ state: 'LOCKED' })
    await access.ensureStatus()
    expect(access.isUnlocked.value).toBe(false)
    expect(resumeDiaryAccess).toHaveBeenCalledTimes(1)
    expect(getDiaryCapability()).toBeNull()
  })

  it('discards a delayed device restore after an explicit invalidation', async () => {
    const pending = deferred<{ state: 'UNLOCKED'; capability: string; epoch: number }>()
    vi.mocked(getDiaryAccessStatus).mockResolvedValue({ state: 'LOCKED' })
    vi.mocked(resumeDiaryAccess).mockReturnValue(pending.promise)
    const access = useDiaryAccessSession()
    const refresh = access.ensureStatus()
    await vi.waitFor(() => expect(resumeDiaryAccess).toHaveBeenCalledOnce())
    access.clear()
    pending.resolve({ state: 'UNLOCKED', capability: 'stale-remembered', epoch: 2 })
    await refresh
    expect(access.isUnlocked.value).toBe(false)
    expect(getDiaryCapability()).toBeNull()
  })

  it('fences a pre-policy status response and reconciles the new server capability', async () => {
    const stale = deferred<{ state: 'UNLOCKED'; mode: 'standard'; capability: string; epoch: number }>()
    vi.mocked(getDiaryAccessStatus)
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ state: 'UNLOCKED', mode: 'standard', capability: 'new-policy-capability', epoch: 8 })
    const events: string[] = []
    const unsubscribe = subscribeDiaryTeardown((event) => events.push(event.reason))
    const access = useDiaryAccessSession()
    const oldStatus = access.ensureStatus()

    await expect(refreshDiaryAccessSession()).resolves.toBe('UNLOCKED')
    stale.resolve({ state: 'UNLOCKED', mode: 'standard', capability: 'stale-policy-capability', epoch: 7 })
    await oldStatus

    unsubscribe()
    expect(events).toContain('capability-replaced')
    expect(access.epoch.value).toBe(8)
    expect(getDiaryCapability()).toBe('new-policy-capability')
  })
})
