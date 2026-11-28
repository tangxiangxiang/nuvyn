// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LedgerAnalysisExportDto } from '../../../../shared/ledgerAnalysis'
import { createLedgerAnalysisExportCommand, downloadLedgerAnalysisExport, loadLedgerAnalysisExport } from '../ledgerAnalysisExport'

const api = vi.hoisted(() => ({ getLedgerAnalysisExport: vi.fn() }))
vi.mock('../api', () => api)

const data: LedgerAnalysisExportDto = {
  version: 1,
  exportedAt: '2026-10-01T16:30:09.000Z',
  currency: 'CNY',
  timezone: 'Asia/Shanghai',
  accounts: [{
    id: 'bank', name: '银行账户', nature: 'asset', type: 'bank',
    openingBalanceMinor: 100_000, openingDate: '2026-01-01', currentBalanceMinor: 80_000,
    currency: 'CNY', currencyExponent: 2, note: '', archivedAt: null,
  }],
  transactions: [],
}

beforeEach(() => {
  vi.resetAllMocks()
  api.getLedgerAnalysisExport.mockResolvedValue(data)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Ledger analysis data export', () => {
  it('loads the complete server snapshot through one request', async () => {
    await expect(loadLedgerAnalysisExport()).resolves.toBe(data)
    expect(api.getLedgerAnalysisExport).toHaveBeenCalledOnce()
  })
})

describe('Ledger module export command', () => {
  function observeDownloads() {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:ledger-analysis')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    return { createObjectURL, revokeObjectURL, click }
  }

  it('does not request data outside its current module lifetime', async () => {
    const { createObjectURL, click } = observeDownloads()
    await createLedgerAnalysisExportCommand(() => false)()
    expect(api.getLedgerAnalysisExport).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
  })

  it('prevents overlapping exports and downloads the eventual server snapshot once', async () => {
    const { click } = observeDownloads()
    let resolve!: (value: LedgerAnalysisExportDto) => void
    api.getLedgerAnalysisExport.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    const command = createLedgerAnalysisExportCommand(() => true)
    const pending = command()
    await command()
    expect(api.getLedgerAnalysisExport).toHaveBeenCalledOnce()
    resolve(data)
    await pending
    expect(click).toHaveBeenCalledOnce()
  })

  it('reports an export failure through the caller without leaking server details', async () => {
    const { click } = observeDownloads()
    const onError = vi.fn()
    api.getLedgerAnalysisExport
      .mockRejectedValueOnce(new Error('private database details'))
      .mockResolvedValueOnce(data)
    const command = createLedgerAnalysisExportCommand(() => true, onError)
    await command()
    expect(onError).toHaveBeenCalledOnce()
    await command()
    expect(api.getLedgerAnalysisExport).toHaveBeenCalledTimes(2)
    expect(click).toHaveBeenCalledOnce()
  })

  it('suppresses stale downloads and error feedback after leaving Ledger', async () => {
    const { createObjectURL, click } = observeDownloads()
    const onError = vi.fn()
    let resolve!: (value: LedgerAnalysisExportDto) => void
    api.getLedgerAnalysisExport.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    let current = true
    const pending = createLedgerAnalysisExportCommand(() => current, onError)()
    await vi.waitFor(() => expect(api.getLedgerAnalysisExport).toHaveBeenCalledOnce())
    current = false
    resolve(data)
    await pending
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()

    api.getLedgerAnalysisExport.mockRejectedValueOnce(new Error('stale failure'))
    await createLedgerAnalysisExportCommand(() => false, onError)()
    expect(onError).not.toHaveBeenCalled()
  })
})

describe('Ledger analysis export download', () => {
  it.each([
    ['Asia/Shanghai', '2026-10-02_00-30-09'],
    ['Pacific/Honolulu', '2026-10-01_06-30-09'],
    ['Asia/Kolkata', '2026-10-01_22-00-09'],
  ])('uses the Ledger-local timestamp for %s', (timezone, timestamp) => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:ledger-analysis'), revokeObjectURL: vi.fn() })
    const filenames: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      filenames.push(this.download)
    })

    downloadLedgerAnalysisExport({ ...data, timezone })

    expect(filenames).toEqual([`nuvyn-ledger-${timestamp}.json`])
  })

  it('distinguishes repeated exports within the same local day down to the second', () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:ledger-analysis'), revokeObjectURL: vi.fn() })
    const filenames: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      filenames.push(this.download)
    })

    downloadLedgerAnalysisExport(data)
    downloadLedgerAnalysisExport({ ...data, exportedAt: '2026-10-01T16:30:10.000Z' })

    expect(filenames).toEqual([
      'nuvyn-ledger-2026-10-02_00-30-09.json',
      'nuvyn-ledger-2026-10-02_00-30-10.json',
    ])
  })

  it('downloads readable UTF-8 JSON using the Ledger timezone and existing filename format', async () => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:ledger-analysis')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('nuvyn-ledger-2026-10-02_00-30-09.json')
    })

    downloadLedgerAnalysisExport(data)

    expect(click).toHaveBeenCalledOnce()
    const blob = createObjectURL.mock.calls[0]![0] as Blob
    expect(blob.type).toBe('application/json')
    const json = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob, 'utf-8')
    })
    expect(JSON.parse(json)).toEqual(data)
    expect(json).not.toMatch(/^\uFEFF/)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:ledger-analysis')
    expect(document.querySelector('a[download]')).toBeNull()
  })

  it('removes the anchor and revokes the URL if the browser download throws', () => {
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:failed'), revokeObjectURL })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { throw new Error('download failed') })

    expect(() => downloadLedgerAnalysisExport(data)).toThrow('download failed')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:failed')
    expect(document.querySelector('a[download]')).toBeNull()
  })
})
