import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkSetupPackage, downloadMigrationExport, getMigrationExportEnabled,
} from '../instance-migration'

const signal = new AbortController().signal
const credentials = { ownerPassword: 'synthetic-owner', packagePassword: 'synthetic-package', externalWritersPaused: true as const }

afterEach(() => vi.unstubAllGlobals())

describe('browser instance migration', () => {
  it('streams an authenticated export straight to the chosen writable file', async () => {
    const body = new Uint8Array([21, 32, 45])
    const fetch = vi.fn().mockResolvedValue(new Response(body))
    vi.stubGlobal('fetch', fetch)
    const write = vi.fn()
    const close = vi.fn()
    await downloadMigrationExport(credentials, {
      createWritable: async () => new WritableStream({ write, close }),
    }, signal)
    expect(write).toHaveBeenCalledWith(body, expect.anything())
    expect(close).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith('/api/migration/exports', expect.objectContaining({
      method: 'POST', signal, body: JSON.stringify(credentials),
    }))
  })

  it('cancels an oversized download without allocating a large fallback blob', async () => {
    const cancel = vi.fn()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }), {
      headers: { 'content-length': String(64 * 1024 * 1024 + 1) },
    })))
    await expect(downloadMigrationExport(credentials, undefined, signal)).rejects.toMatchObject({ code: 'download-too-large' })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('does not treat an error response or an unrelated success as a verified Setup import', async () => {
    const file = new File(['fixture'], 'fixture.nuvyn')
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'bootstrap-invalid' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ result: 'restored' }))
      .mockResolvedValueOnce(Response.json({ result: 'package-verified' }))
    vi.stubGlobal('fetch', fetch)
    await expect(checkSetupPackage(file, 'synthetic-token', '包 password', signal))
      .rejects.toMatchObject({ code: 'bootstrap-invalid' })
    await expect(checkSetupPackage(file, 'synthetic-token', '包 password', signal))
      .rejects.toMatchObject({ code: 'unavailable' })
    await expect(checkSetupPackage(file, 'synthetic-token', '包 password', signal)).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalledWith('/api/migration/setup-package', {
      method: 'POST', signal, body: file, credentials: 'omit',
      headers: {
        'Content-Type': 'application/octet-stream', 'X-Nuvyn-Setup-Token': 'synthetic-token',
        'X-Nuvyn-Package-Password': '%E5%8C%85%20password',
      },
    })
  })

  it('only enables export for an explicit capability response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ enabled: false })))
    expect(await getMigrationExportEnabled(signal)).toBe(false)
  })
})
