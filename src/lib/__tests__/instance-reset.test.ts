import { afterEach, expect, it, vi } from 'vitest'
import { activateInstanceReset } from '../instance-reset'

const signal = new AbortController().signal
afterEach(() => vi.unstubAllGlobals())

it.each([
  ['reset-windows-filesystem-unverified', true],
  ['reset-storage-unrecognized-entry', true],
  ['reset-plan-stale', false],
  ['reset-in-progress', false],
  ['reset-restart-required', false],
] as const)('preserves %s without a second PUT', async (code, released) => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ code }, {
    status: 409, headers: released ? { 'X-Nuvyn-Reset-Reservation': 'released' } : {},
  }))
  vi.stubGlobal('fetch', fetch)
  await expect(activateInstanceReset('fixture', signal)).rejects.toMatchObject({ code })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('still cancels an outstanding reservation and keeps the initial error if cancellation fails', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 'reset-unavailable' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ code: 'reset-plan-stale' }, { status: 409 }))
  vi.stubGlobal('fetch', fetch)
  await expect(activateInstanceReset('fixture', signal)).rejects.toMatchObject({ code: 'reset-unavailable' })
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(new Headers(fetch.mock.calls[1]![1].headers).get('X-Nuvyn-Reset-Cancel')).toBe('1')
})
