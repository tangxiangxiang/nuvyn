import { Hono } from 'hono'
import { civilDate } from '../../shared/diaryLife.js'
import { emptyHomeActivityCounts, homeActivityKinds, type HomeActivityDay } from '../../shared/homeActivity.js'
import { diaryToday, DIARY_TIME_ZONE_HEADER, resolveDiaryTimeZone } from '../diaryDate.js'
import { readDiaryHomeActivity } from '../diaryHomeActivity.js'
import { localDateRange } from '../ledger/time.js'
import { ledgerActivityCalendar, readLedgerHomeActivity } from '../ledger/repository.js'
import { dailyActivityPage, HomeActivityChanged, HomeActivityLimit, HOME_ACTIVITY_READ_LIMIT, readBoardHomeActivity, readNoteHomeActivity, type ActivityRow } from '../homeActivity.js'
import { withDiaryBodyOperation } from '../diaryAccess/guard.js'
import { DiaryAccessServiceError } from '../diaryAccess/service.js'
import { diaryLifeStore } from '../diaryLife.js'
import { diaryTaskStore, DiaryTaskExpansionLimit } from '../diaryTasks.js'
import { CONTENT_DIR } from '../paths.js'
import { metadataDb } from './shared.js'

type Env = { Variables: { authUser: { id: number }; authSessionId: number; diaryTimeZone: string } }
const routes = new Hono<Env>()
routes.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  const zone = resolveDiaryTimeZone(c.req.header(DIARY_TIME_ZONE_HEADER))
  if (!zone) return c.json({ code: 'invalid-diary-time-zone' }, 400)
  c.set('diaryTimeZone', zone)
  await next()
})

routes.get('/:mode', async c => {
  const owner = c.get('authUser')?.id
  if (!owner) return c.json({ code: 'auth-session-required' }, 401)
  const mode = c.req.param('mode')
  if (mode !== 'year' && mode !== 'day') return c.notFound()
  const detail = mode === 'day'
  const zone = c.get('diaryTimeZone')
  const now = Date.now()
  const localToday = diaryToday(zone, now)
  const year = c.req.query('year') ?? ''
  const date = c.req.query('date') ?? ''
  if (detail ? !civilDate(date) : !/^[0-9]{4}$/.test(year) || year === '0000') {
    return c.json({ code: 'invalid-home-activity-range' }, 400)
  }
  const start = detail ? date : year + '-01-01'
  const cursor = c.req.query('cursor')
  if (cursor && (!detail || cursor.length > 70)) return c.json({ code: 'invalid-home-activity-cursor' }, 400)
  try {
    const db = metadataDb()
    // The latest selectable civil date can already be next year in Ledger.
    // Each source still caps its own range at the same physical instant.
    const ledger = ledgerActivityCalendar(db, now)
    const today = ledger && ledger.today > localToday ? ledger.today : localToday
    if (detail ? date > today : year > today.slice(0, 4)) return c.json({ code: 'invalid-home-activity-range' }, 400)
    const end = detail ? date : [year + '-12-31', today].sort()[0]!
    const note = await readNoteHomeActivity(db, CONTENT_DIR, start, end, zone, now, detail, c.req.raw.signal)
    const publicRows: ActivityRow[] = []
    const publicCounts = new Map<string, HomeActivityDay>()
    const collect = (rows: Iterable<ActivityRow>, into: ActivityRow[], counts: Map<string, HomeActivityDay>) => {
      for (const row of rows) {
        c.req.raw.signal.throwIfAborted()
        if (detail) {
          if (into.length >= HOME_ACTIVITY_READ_LIMIT) throw new HomeActivityLimit()
          into.push(row)
        } else {
          const entry = counts.get(row.date) ?? { date: row.date, ...emptyHomeActivityCounts() }
          entry[row.item.kind]++
          counts.set(row.date, entry)
        }
      }
    }
    collect(note, publicRows, publicCounts)
    collect(readBoardHomeActivity(db, start, end, zone, now, detail), publicRows, publicCounts)
    collect(readLedgerHomeActivity(db, start, end, now, detail, ledger), publicRows, publicCounts)
    const privateData = await withDiaryBodyOperation(c, op => {
      const rows: ActivityRow[] = []
      const counts = new Map<string, HomeActivityDay>()
      collect(readDiaryHomeActivity(diaryLifeStore(db, owner, op), diaryTaskStore(db, owner, op), start, end, zone, now, detail), rows, counts)
      op.assertCurrent()
      return { rows, counts }
    }).catch(error => {
      if (error instanceof DiaryAccessServiceError) return null
      throw error
    })
    if (detail) return c.json({ today, date, ...dailyActivityPage(publicRows.concat(privateData?.rows ?? []).map(row => row.item), cursor) })
    for (const row of privateData?.counts.values() ?? []) {
      const current = publicCounts.get(row.date) ?? { date: row.date, ...emptyHomeActivityCounts() }
      for (const kind of homeActivityKinds) current[kind] += row[kind]
      publicCounts.set(row.date, current)
    }
    // The browser already tracks local midnight. Only a different business zone needs another wakeup.
    const ledgerDayEnd = ledger && ledger.timezone !== zone ? localDateRange(ledger.today, ledger.timezone).endMs : undefined
    return c.json({ today, ledgerDayEnd, days: [...publicCounts.values()].sort((a, b) => a.date.localeCompare(b.date)) })
  } catch (error) {
    if (error instanceof HomeActivityChanged) return c.json({ code: 'home-activity-changed' }, 409)
    if (error instanceof HomeActivityLimit || error instanceof DiaryTaskExpansionLimit) return c.json({ code: 'home-activity-range-too-large' }, 413)
    return c.json({ code: 'home-activity-unavailable' }, 503)
  }
})
export default routes
