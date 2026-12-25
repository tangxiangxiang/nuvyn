import { getDb } from '../../db.js'
import { LedgerError, isLedgerError, ledgerValidationError } from '../errors.js'
import { createLedgerAnalysisExportSnapshot } from '../analysisExport.js'
import { previewLedgerImport, readLedgerImportChanges } from '../importPlanner.js'
import { LEDGER_IMPORT_LIMITS } from '../exchangeValidation.js'
import { createLedgerExchangeSnapshot } from '../exchange.js'
import type { LedgerReplayResult } from '../idempotency.js'
import { createLedgerRepository } from '../repository.js'
import { createLedgerProjections, type LedgerProjections } from '../projections.js'
import { createLedgerService, type LedgerService } from '../service.js'

export type LedgerServiceFactory = () => LedgerService
export type LedgerProjectionFactory = () => LedgerProjections
export type LedgerExchangeExportFactory = () => ReturnType<typeof createLedgerExchangeSnapshot>
export type LedgerAnalysisExportFactory = () => ReturnType<typeof createLedgerAnalysisExportSnapshot>

export function ledgerServiceForRequest(): LedgerService {
  const db = getDb()
  return createLedgerService(db, createLedgerRepository(db))
}

export function ledgerProjectionsForRequest(): LedgerProjections {
  const db = getDb()
  return createLedgerProjections(createLedgerRepository(db))
}

export function ledgerAnalysisExportForRequest(): ReturnType<typeof createLedgerAnalysisExportSnapshot> {
  return createLedgerAnalysisExportSnapshot(getDb())
}

export function ledgerExchangeExportForRequest(): ReturnType<typeof createLedgerExchangeSnapshot> {
  return createLedgerExchangeSnapshot(getDb())
}

export async function ledgerImportPreviewForRequest(request: Request, offsetValue?: string) {
  const offset = offsetValue === undefined ? 0 : /^\d+$/.test(offsetValue) ? Number(offsetValue) : NaN
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > LEDGER_IMPORT_LIMITS.expandedChanges * 2) {
    throw ledgerValidationError('Invalid exchange preview offset')
  }
  const changeSet = await readLedgerImportChanges(request)
  const db = getDb()
  const plan = await previewLedgerImport(db, changeSet, request.signal)
  if (getDb() !== db) throw new LedgerError('ledger-exchange-baseline-stale', 409, 'Ledger instance changed; export again and regenerate the change set')
  const total = plan.differences.length
  if (offset > total) throw ledgerValidationError('Invalid exchange preview offset')
  const end = Math.min(total, offset + LEDGER_IMPORT_LIMITS.pageSize)
  return { ...plan, differences: plan.differences.slice(offset, end),
    page: { offset, total, nextOffset: end < total ? end : null } }
}

export async function readLedgerJson(c: any): Promise<unknown> {
  try {
    // Node 22+ supplies the original token even if JSON decoding rounded a
    // fraction to a safe integer. Check decimal scale including exponents.
    return JSON.parse(await c.req.text(), (key, value, context?: { source: string }) => {
      if (typeof value === 'number' && key.endsWith('Minor') && Number.isSafeInteger(value)) {
        const [mantissa, exponent = '0'] = context!.source.split(/[eE]/)
        const places = (mantissa!.split('.')[1]?.length ?? 0) - Number(exponent)
        if (places > 0 && /[1-9]/.test(mantissa!.replace('.', '').slice(-places))) {
          throw ledgerValidationError('Amount must use whole minor units', { field: key })
        }
      }
      return value
    })
  } catch (error) {
    if (isLedgerError(error)) throw error
    throw ledgerValidationError('request body must be valid JSON')
  }
}

export function ledgerErrorResponse(c: any, error: unknown): Response {
  c.header('Cache-Control', 'no-store')
  if (isLedgerError(error)) {
    return c.json({
      error: error.message,
      code: error.code,
      ...(error.details === undefined ? {} : { details: error.details }),
    }, error.status)
  }
  return c.json({
    error: 'Ledger operation failed.',
    code: 'ledger-internal-error',
  }, 500)
}

export async function withLedgerErrors(
  c: any,
  operation: () => Response | Promise<Response>,
): Promise<Response> {
  try {
    return await operation()
  } catch (error) {
    return ledgerErrorResponse(c, error)
  }
}

/** Return the already serialized replay snapshot without rebuilding it. */
export function ledgerReplayResponse(c: any, result: LedgerReplayResult): Response {
  c.header('Cache-Control', 'no-store')
  c.header('Content-Type', 'application/json; charset=UTF-8')
  return c.body(result.responseBodyJson, result.responseStatus)
}
