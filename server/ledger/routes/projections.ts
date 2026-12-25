import { Hono } from 'hono'
import {
  parseOverviewScope,
  parseOverviewAnchorDate,
  parseTrendMonths,
  parseLedgerCalendarMonth,
} from '../validation.js'
import { parseLedgerLocalDate } from '../time.js'
import {
  ledgerAnalysisExportForRequest,
  ledgerExchangeExportForRequest,
  ledgerImportPreviewForRequest,
  type LedgerExchangeExportFactory,
  withLedgerErrors,
  type LedgerAnalysisExportFactory,
  type LedgerProjectionFactory,
} from './shared.js'

export function createProjectionRoutes(
  getProjections: LedgerProjectionFactory,
  getAnalysisExport: LedgerAnalysisExportFactory = ledgerAnalysisExportForRequest,
  getExchangeExport: LedgerExchangeExportFactory = ledgerExchangeExportForRequest,
): Hono {
  const routes = new Hono()

  routes.post('/exchange-preview', (c) => withLedgerErrors(c, async () => c.body(
    await ledgerImportPreviewForRequest(c.req.raw), 200, { 'Content-Type': 'application/json; charset=UTF-8' },
  )))

  routes.get('/exchange-export', (c) => withLedgerErrors(c, () => c.json(getExchangeExport())))

  routes.get('/analysis-export', (c) => withLedgerErrors(c, () => c.json(getAnalysisExport())))

  routes.get('/overview', (c) => withLedgerErrors(c, () => c.json(
    getProjections().getOverview({
      scope: parseOverviewScope(c.req.query('scope')),
      anchorDate: parseOverviewAnchorDate(c.req.query('anchorDate')),
    }),
  )))

  routes.get('/trend', (c) => withLedgerErrors(c, () => c.json(
    getProjections().getTrend(
      parseTrendMonths(c.req.query('months')),
      parseOverviewAnchorDate(c.req.query('anchorDate')),
    ),
  )))

  routes.get('/wealth-trend', (c) => withLedgerErrors(c, () => c.json(
    getProjections().getWealthTrend(
      parseTrendMonths(c.req.query('months')),
      parseOverviewAnchorDate(c.req.query('anchorDate')),
    ),
  )))

  routes.get('/finance-calendar', (c) => withLedgerErrors(c, () => c.json(
    getProjections().getFinanceCalendar(
      parseLedgerCalendarMonth(c.req.query('month')),
      parseLedgerLocalDate(c.req.query('from'), 'from'),
      parseLedgerLocalDate(c.req.query('to'), 'to'),
    ),
  )))

  return routes
}
