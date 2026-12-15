import { authFetch } from './auth-session'
import { DATA_CLEANUP_PREVIEW_PATH, DATA_INTEGRITY_PATH, type DataIntegrityReport, type HistoricalCleanupPreview } from '../../shared/dataIntegrity'

export async function inspectDataIntegrity(signal: AbortSignal): Promise<DataIntegrityReport> {
  const response = await authFetch(DATA_INTEGRITY_PATH, { method: 'POST', signal, cache: 'no-store' })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(typeof body?.code === 'string' ? body.code : 'data-integrity-failed')
  }
  return response.json() as Promise<DataIntegrityReport>
}

export async function previewHistoricalCleanup(page: number, signal: AbortSignal, reviewId?: string): Promise<HistoricalCleanupPreview> {
  const query = new URLSearchParams({ page: String(page) })
  if (reviewId) query.set('review', reviewId)
  const response = await authFetch(`${DATA_CLEANUP_PREVIEW_PATH}?${query}`, { method: 'POST', signal, cache: 'no-store' })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(typeof body?.code === 'string' ? body.code : 'data-integrity-failed')
  }
  return response.json() as Promise<HistoricalCleanupPreview>
}

export async function repairRequest(url: string, input: object, signal: AbortSignal) {
  const response = await authFetch(url, {
    method: 'POST', signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(body?.code ?? 'data-repair-failed')
  }
  return response
}
