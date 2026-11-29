import { Hono } from 'hono'
import {
  parseIdempotencyKey,
  parseTransactionCreateRequest,
  parseTransactionQuery,
  parseTransactionRecycleBinQuery,
} from '../validation.js'
import {
  ledgerProjectionsForRequest,
  ledgerReplayResponse,
  readLedgerJson,
  withLedgerErrors,
  type LedgerProjectionFactory,
  type LedgerServiceFactory,
} from './shared.js'

export function createTransactionRoutes(
  getService: LedgerServiceFactory,
  getProjections: LedgerProjectionFactory = ledgerProjectionsForRequest,
): Hono {
  const routes = new Hono()

  routes.get('/', (c) => withLedgerErrors(c, () => c.json(
    getProjections().listTransactions(parseTransactionQuery(c.req.query())),
  )))

  routes.post('/', (c) => withLedgerErrors(c, async () => {
    const request = parseTransactionCreateRequest(await readLedgerJson(c))
    const idempotencyKey = parseIdempotencyKey(c.req.header('Idempotency-Key'))
    return ledgerReplayResponse(c, getService().createTransaction(request, idempotencyKey))
  }))

  routes.get('/recycle-bin', (c) => withLedgerErrors(c, () => c.json(
    getService().listTransactionRecycleBin(parseTransactionRecycleBinQuery(c.req.query())),
  )))

  routes.delete('/recycle-bin', (c) => withLedgerErrors(c, () => c.json(
    getService().clearTransactionRecycleBin(),
  )))

  routes.post('/:id/restore', (c) => withLedgerErrors(c, async () => {
    const body = await readLedgerJson(c)
    return c.json(getService().restoreDeletedTransaction(c.req.param('id'), body))
  }))

  routes.delete('/:id/permanent', (c) => withLedgerErrors(c, async () => {
    const body = await readLedgerJson(c)
    return c.json(getService().purgeDeletedTransaction(c.req.param('id'), body))
  }))

  routes.put('/:id/statistics-exclusion', (c) => withLedgerErrors(c, () => c.json(
    getService().excludeTransactionFromStatistics(c.req.param('id')),
  )))

  routes.delete('/:id/statistics-exclusion', (c) => withLedgerErrors(c, () => c.json(
    getService().restoreTransactionToStatistics(c.req.param('id')),
  )))

  routes.get('/:id', (c) => withLedgerErrors(c, () => c.json(
    getService().getTransaction(c.req.param('id')),
  )))

  routes.patch('/:id', (c) => withLedgerErrors(c, async () => {
    const body = await readLedgerJson(c)
    return c.json(getService().patchTransaction(c.req.param('id'), body))
  }))

  routes.delete('/:id', (c) => withLedgerErrors(c, async () => {
    const body = await readLedgerJson(c)
    return c.json(getService().deleteTransaction(c.req.param('id'), body))
  }))

  return routes
}
