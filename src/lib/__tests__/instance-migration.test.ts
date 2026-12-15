import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkSetupPackage, downloadPreparedMigrationExport, getMigrationExportEnabled, prepareMigrationExport, preflightMigrationExport,
} from '../instance-migration'

const signal = new AbortController().signal
const credentials = {
  ownerPassword: 'synthetic-owner', packagePassword: 'synthetic-package', externalWritersPaused: true as const,
  exportMode: 'complete' as const,
}

afterEach(() => vi.unstubAllGlobals())

describe('browser instance migration', () => {
  const job = {
    jobId: '75ccfda7-0731-4205-9113-061fdef18dde', bytes: 60,
    filename: 'nuvyn-instance-20261211-120000Z.nuvyn',
  }
  const octet = { 'content-type': 'application/octet-stream' }
  const data = new Uint8Array(job.bytes).fill(42)

  it('prepares a verified job without invoking a local file picker or writing a file', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(job))
    vi.stubGlobal('fetch', fetch)
    await expect(prepareMigrationExport(credentials, signal)).resolves.toEqual(job)
    expect(fetch).toHaveBeenCalledWith('/api/migration/exports', expect.objectContaining({
      method: 'POST', signal, body: JSON.stringify(credentials),
      headers: { 'Content-Type': 'application/json', 'X-Nuvyn-Export-Mode': 'prepare' },
    }))
    fetch.mockResolvedValue(Response.json({ code: 'migration-workspace-unavailable' }, { status: 503 }))
    await expect(prepareMigrationExport(credentials, signal)).rejects.toMatchObject({ code: 'migration-workspace-unavailable' })
  })

  it('streams an authenticated export to the chosen file and waits for successful close', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(data, { headers: { ...octet, 'content-length': String(data.length) } }))
    vi.stubGlobal('fetch', fetch)
    const write = vi.fn()
    const close = vi.fn()
    await downloadPreparedMigrationExport(job, { createWritable: async () => new WritableStream({ write, close }) }, signal)
    expect(write).toHaveBeenCalledWith(data, expect.anything())
    expect(close).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith('/api/migration/exports', expect.objectContaining({
      signal, headers: { 'X-Nuvyn-Export-Id': job.jobId },
    }))
  })

  it.each([
    ['zero length header', () => new Response(data, { headers: { ...octet, 'content-length': '0' } })],
    ['incorrect length header', () => new Response(data, { headers: { ...octet, 'content-length': '999' } })],
    ['wrong content type', () => Response.json({ jobId: 'foo' })],
    ['partial status', () => new Response(data, { headers: octet, status: 206 })],
    ['missing body', () => new Response(null, { headers: octet })],
  ])('rejects %s without opening the writable', async (_name, make) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(make()))
    const createWritable = vi.fn()
    await expect(downloadPreparedMigrationExport(job, { createWritable }, signal)).rejects.toMatchObject({ code: 'invalid-download' })
    expect(createWritable).not.toHaveBeenCalled()
  })

  it.each([0, 13, 61])('rejects %i received bytes and preserves the previous file', async size => {
    const close = vi.fn()
    const abort = vi.fn()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array(size), { headers: octet })))
    await expect(downloadPreparedMigrationExport(job, {
      createWritable: async () => new WritableStream({ close, abort }),
    }, signal)).rejects.toMatchObject({ code: 'invalid-download' })
    expect(close).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledOnce()
  })

  it('rejects a disconnected stream and aborts without committing', async () => {
    const source = new ReadableStream({ start(controller) { controller.error(new Error('network interrupted')) } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(source, { headers: octet })))
    const close = vi.fn()
    const abort = vi.fn()
    await expect(downloadPreparedMigrationExport(job, {
      createWritable: async () => new WritableStream({ close, abort }),
    }, signal)).rejects.toThrow('network interrupted')
    expect(close).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledOnce()
  })

  it('does not commit when writing fails, closing fails, or the user cancels', async () => {
    const writableClose = vi.fn()
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(data, { headers: octet })))
    await expect(downloadPreparedMigrationExport(job, {
      createWritable: async () => new WritableStream({ write() { throw new Error('disk full') }, close: writableClose }),
    }, signal)).rejects.toThrow('disk full')
    expect(writableClose).not.toHaveBeenCalled()
    await expect(downloadPreparedMigrationExport(job, {
      createWritable: async () => new WritableStream({ close() { throw new Error('commit error') } }),
    }, signal)).rejects.toThrow('commit error')
    const request = new AbortController()
    const onAbort = vi.fn()
    await expect(downloadPreparedMigrationExport(job, {
      async createWritable() {
        request.abort()
        return new WritableStream({ close: writableClose, abort: onAbort })
      },
    }, request.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(writableClose).not.toHaveBeenCalled()
    expect(onAbort).toHaveBeenCalledOnce()
  })

  it('bounds fallback memory and rejects mismatched fallback sizes', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array(11), { headers: octet }))
    vi.stubGlobal('fetch', fetch)
    await expect(downloadPreparedMigrationExport({ ...job, bytes: 64 * 1024 * 1024 + 1 }, undefined, signal))
      .rejects.toMatchObject({ code: 'download-too-large' })
    expect(fetch).not.toHaveBeenCalled()
    await expect(downloadPreparedMigrationExport(job, undefined, signal)).rejects.toMatchObject({ code: 'invalid-download' })
  })

  it('does not treat an error response or an unrelated success as a verified Setup import', async () => {
    const file = new File(['fixture'], 'fixture.nuvyn')
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'bootstrap-invalid' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ result: 'restored' }))
      .mockResolvedValueOnce(Response.json({ result: 'package-verified', completeness: 'complete' }))
    vi.stubGlobal('fetch', fetch)
    await expect(checkSetupPackage(file, 'synthetic-token', '包 password', signal))
      .rejects.toMatchObject({ code: 'bootstrap-invalid' })
    await expect(checkSetupPackage(file, 'synthetic-token', '包 password', signal))
      .rejects.toMatchObject({ code: 'unavailable' })
    await expect(checkSetupPackage(file, 'synthetic-token', '包 password', signal)).resolves.toEqual({ completeness: 'complete' })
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

  it('validates and returns a read-only preflight report', async () => {
    const report = { checkedAt: 1, complete: true, truncated: false, domains: [], issues: [] }
    const result = {
      report, completeExportAvailable: true, partialExportAvailable: false, partialIssueIds: [],
      migrationWorkspaceAvailable: true, estimatedRequiredBytes: 100, availableBytes: 200,
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(result)))
    await expect(preflightMigrationExport(signal)).resolves.toEqual(result)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...result, partialIssueIds: ['bad'] })))
    await expect(preflightMigrationExport(signal)).rejects.toMatchObject({ code: 'invalid-preflight' })
  })

  it('accepts an explicit partial package name and rejects path-like names', async () => {
    const partial = { ...job, filename: 'nuvyn-instance-20261211-120000Z-partial.nuvyn' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(partial)))
    await expect(prepareMigrationExport({ ...credentials, exportMode: 'partial', confirmedPartialIssueIds: ['a'.repeat(24)] }, signal))
      .resolves.toEqual(partial)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...partial, filename: '../partial.nuvyn' })))
    await expect(prepareMigrationExport(credentials, signal)).rejects.toMatchObject({ code: 'invalid-download' })
  })
})
