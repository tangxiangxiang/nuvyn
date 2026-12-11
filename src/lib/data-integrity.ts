import { authFetch } from './auth-session'
import { DATA_INTEGRITY_PATH, type DataIntegrityReport } from '../../shared/dataIntegrity'

export async function inspectDataIntegrity(signal: AbortSignal): Promise<DataIntegrityReport> {
  const response = await authFetch(DATA_INTEGRITY_PATH, { method: 'POST', signal, cache: 'no-store' })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(typeof body?.code === 'string' ? body.code : 'data-integrity-failed')
  }
  return response.json() as Promise<DataIntegrityReport>
}
