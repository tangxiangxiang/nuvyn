import { Hono } from 'hono'
import { getDb } from '../../db.js'
import { createLedgerBudgetService } from '../budget.js'
import { readLedgerJson, withLedgerErrors } from './shared.js'

export function createBudgetRoutes() {
  const routes = new Hono()
  routes.get('/', c => withLedgerErrors(c, () => c.json(createLedgerBudgetService(getDb()).read(c.req.query('month')))))
  routes.get('/current', c => withLedgerErrors(c, () => c.json(createLedgerBudgetService(getDb()).readCurrent())))
  routes.put('/', c => withLedgerErrors(c, async () => c.json(createLedgerBudgetService(getDb()).change(await readLedgerJson(c)))))
  return routes
}
