import { Temporal } from '@js-temporal/polyfill'
import type { LedgerAnalysisExportDto } from '../../../shared/ledgerAnalysis'
import { getLedgerAnalysisExport } from './api'

export type { LedgerAnalysisAccountDto, LedgerAnalysisExportDto, LedgerAnalysisTransactionDto } from '../../../shared/ledgerAnalysis'

export async function loadLedgerAnalysisExport(): Promise<LedgerAnalysisExportDto> {
  return getLedgerAnalysisExport()
}

/** Module-owned lifetime guard; no gesture, route or UI ownership here. */
export function createLedgerAnalysisExportCommand(
  isCurrent: () => boolean,
  onError: () => void = () => undefined,
): () => Promise<void> {
  let running = false
  return async () => {
    if (running || !isCurrent()) return
    running = true
    try {
      const data = await loadLedgerAnalysisExport()
      if (isCurrent()) downloadLedgerAnalysisExport(data)
    } catch {
      if (isCurrent()) onError()
    } finally {
      running = false
    }
  }
}

export function downloadLedgerAnalysisExport(data: LedgerAnalysisExportDto): void {
  const exportedAt = Temporal.Instant.from(data.exportedAt).toZonedDateTimeISO(data.timezone)
  const date = exportedAt.toPlainDate().toString()
  const time = [exportedAt.hour, exportedAt.minute, exportedAt.second].map((value) => String(value).padStart(2, '0')).join('-')
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const objectUrl = URL.createObjectURL(blob)
  let anchor: HTMLAnchorElement | undefined
  try {
    anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = `nuvyn-ledger-${date}_${time}.json`
    anchor.hidden = true
    document.body.appendChild(anchor)
    anchor.click()
  } finally {
    anchor?.remove()
    URL.revokeObjectURL(objectUrl)
  }
}
