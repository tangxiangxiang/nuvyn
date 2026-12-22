import { Hono } from 'hono'
import { getDb } from '../../db.js'
import { createLedgerBudgetService } from '../budget.js'
import { readLedgerJson, withLedgerErrors } from './shared.js'

export function createBudgetRoutes() {
  const routes = new Hono()
  routes.get('/', c => withLedgerErrors(c, () => c.json(createLedgerBudgetService(getDb()).read(c.req.query('cycleStart')))))
  routes.get('/current', c => withLedgerErrors(c, () => c.json(createLedgerBudgetService(getDb()).readCurrent())))
  routes.get('/current/overview', c => withLedgerErrors(c, () => c.json(createLedgerBudgetService(getDb()).readCurrentExpenseOverview())))
  routes.get('/current/expenses', c => withLedgerErrors(c, () => c.json(createLedgerBudgetService(getDb()).readCurrentExpenses(c.req.query('cursor'), c.req.query('refreshSize'), c.req.query('categoryId'), c.req.query('snapshot')))))
  routes.get('/cycle-preview', c => withLedgerErrors(c, () => c.json(createLedgerBudgetService(getDb()).previewStartDay(Number(c.req.query('startDay'))))))
  routes.put('/', c => withLedgerErrors(c, async () => c.json(createLedgerBudgetService(getDb()).change(await readLedgerJson(c)))))
  return routes
}
