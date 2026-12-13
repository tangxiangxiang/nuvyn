// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NUVYN_INSTANCE_GENERATION_META, NUVYN_INSTANCE_GENERATION_HEADER } from '../../../shared/technicalNamespace'

const generation = '12345678-1234-4123-8123-123456789012'
afterEach(() => {
  document.head.querySelector(`meta[name="${NUVYN_INSTANCE_GENERATION_META}"]`)?.remove()
  vi.resetModules()
})

describe('instance browser generation', () => {
  it('retains legacy keys when the current server did not replace the instance', async () => {
    const { NUVYN_BROWSER_STORAGE_KEYS } = await import('../../technicalNamespace')
    expect(NUVYN_BROWSER_STORAGE_KEYS.theme).toBe('nuvyn.theme')
  })

  it('does not interrupt legacy or adapted responses that supply no instance header', async () => {
    const client = await import('../instance-generation')
    expect(client.observeInstanceGeneration(new Response())).toBe(false)
    expect(client.observeInstanceGeneration({ ok: true } as Response)).toBe(false)
  })

  it('isolates preferences, pending Ledger state, selected tabs and all three IndexedDB stores', async () => {
    const meta = document.createElement('meta')
    meta.name = NUVYN_INSTANCE_GENERATION_META
    meta.content = generation
    document.head.append(meta)
    const keys = await import('../../technicalNamespace')
    const client = await import('../instance-generation')
    const names = [keys.NUVYN_BROWSER_STORAGE_KEYS.theme, keys.NUVYN_BROWSER_STORAGE_KEYS.ledgerPendingCreate,
      keys.nuvynScopedTabStorageKey('existing'), keys.NUVYN_DRAFT_DATABASE_NAME,
      keys.NUVYN_BOARD_RECOVERY_DATABASE_NAME, keys.NUVYN_BOARD_LIBRARY_DATABASE_NAME]
    for (const name of names) expect(name).toMatch(new RegExp(`^nuvyn:instance:${generation}:`))
    meta.remove()
    const headers = new Headers()
    client.attachInstanceGeneration(headers)
    expect(headers.get(NUVYN_INSTANCE_GENERATION_HEADER)).toBe(generation)
  })
})
