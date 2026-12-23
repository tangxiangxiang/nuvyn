import { Temporal } from '@js-temporal/polyfill'
import type { Locator } from '@playwright/test'
import { emptyHomeActivityCounts, type HomeActivityItem } from '../shared/homeActivity'
import { expect, test } from './fixtures/auth'

const zone = 'Asia/Shanghai'
const sizes = [[1280, 800], [1440, 900], [1920, 1080], [2560, 1440]] as const
test.use({ locale: 'zh-CN', timezoneId: zone, reducedMotion: 'reduce' })

function records(date: string, count: number) {
  const at = Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: zone, plainTime: '12:00' }).epochMilliseconds
  const items: HomeActivityItem[] = count === 121 ? [
    { kind: 'note', id: 'version', at, summary: '整理行程', parentId: null, notes: [{ id: 'note', title: '旅行计划', historicalPath: 'travel' }] },
    { kind: 'board', id: 'board', at, title: '路线图' },
    { kind: 'diary', id: date, at, preview: '今天沿湖散步。' },
    { kind: 'event', id: 'event', at, title: '看展', emoji: '🎨', occurrenceDate: date },
    { kind: 'task', id: 'task', at, title: '预订车票', targetDate: date },
  ] : []
  while (items.length < count) {
    const n = items.length + 1
    items.push({ kind: 'ledger', id: String(n), at, title: (n % 4 ? '交通' : '报销') + ' · ' + n,
      type: n % 4 ? 'expense' : 'income', account: '储蓄卡', amountMinor: n * 105, currency: 'CNY' })
  }
  const counts = emptyHomeActivityCounts()
  for (const item of items) counts[item.kind]++
  return { items, counts }
}

async function checkLayout(dialog: Locator, last = false) {
  await expect.poll(() => dialog.evaluate((card, last) => {
    const rect = card.getBoundingClientRect()
    const errors: string[] = []
    if (Math.abs(rect.left + rect.right - innerWidth) > 2 || Math.abs(rect.top + rect.bottom - innerHeight) > 2
      || rect.x < 0 || rect.y < 0) errors.push('viewport')
    const details = card.querySelector<HTMLElement>('.recap-details')!
    const grid = card.querySelector('.activity-dialog-grid')!.getBoundingClientRect()
    const header = card.querySelector('.n-card-header')!.getBoundingClientRect()
    if (grid.top < header.bottom - 1 || details.scrollWidth > details.clientWidth) errors.push(['grid',grid.top,header.bottom,details.scrollWidth,details.clientWidth].join(' '))
    for (const selector of ['.n-card-header', '.activity-modal-title', '.day-nav', '.n-card-header__close',
      '.n-card-content', '.activity-dialog-grid', '.activity-summary', '.recap-details']) {
      const el = card.querySelector<HTMLElement>(selector)!
      const box = el.getBoundingClientRect()
      const parent = el === details || el.matches('.activity-summary') ? grid : rect
      if (!box.width || !box.height || box.top < parent.top - 1 || box.bottom > parent.bottom + 1
        || box.left < parent.left - 1 || box.right > parent.right + 1
        || (el.matches('.n-card-content, .activity-dialog-grid, .activity-summary') && el.scrollHeight > el.clientHeight + 1)) errors.push([selector, box.x, box.y, box.width, box.height, el.scrollHeight, el.clientHeight, rect.y, rect.height].join(' '))
    }
    const date = card.querySelector('.recap-date')!
    const number = date.querySelector('strong')!
    const month = card.querySelector('.recap-month')!
    if (date.children.length !== 1 || Math.abs(number.getBoundingClientRect().left - month.getBoundingClientRect().left) > 1) errors.push('date alignment')
    if (last) {
      const end = details.querySelector('.recap-section:last-child .recap-row:last-child')!.getBoundingClientRect()
      const view = details.getBoundingClientRect()
      if (end.top < view.top - 1 || end.bottom > view.bottom + 1 || details.scrollTop <= 0) errors.push('last row')
    }
    return errors
  }, last)).toEqual([])
}

for (const theme of ['light', 'dark']) test('Activity stays contained as days, pages and viewport change in ' + theme, async ({ page, request, baseURL }) => {
  const access = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(access.ok(), await access.text()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone)
  const dates = [121, 1, 0, 10, 50].map((count, i) => {
    const date = today.subtract({ days: i }).toString()
    return { date, ...records(date, count) }
  })
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: {
    today: today.toString(), days: dates.map(({ date, counts }) => ({ date, ...counts })),
  } }))
  await page.route('**/api/home/activity/day?**', route => {
    const query = new URL(route.request().url()).searchParams
    const { date, counts, items } = dates.find(day => day.date === query.get('date'))!
    const offset = Number(query.get('cursor'))
    return route.fulfill({ json: { date, counts, today: today.toString(), items: items.slice(offset, offset + 50),
      cursor: offset + 50 < items.length ? String(offset + 50) : null } })
  })
  await page.addInitScript(value => localStorage.setItem('nuvyn.theme', value), theme)
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  for (const [i, level] of [4, 1, 0, 4, 4].entries()) {
    await expect(page.locator(`[data-activity-date="${dates[i]!.date}"]`)).toHaveAttribute('data-level', String(level))
  }
  await page.locator('[data-activity-date="' + today.toString() + '"]').click()
  const dialog = page.locator('.daily-activity-modal')
  const details = dialog.locator('.recap-details')
  const summary = dialog.locator('.activity-summary')
  await expect(summary.locator('.recap-category')).toHaveCount(6)
  await expect(details.locator('.recap-section')).toHaveCount(6)
  await checkLayout(dialog)
  const initial = await dialog.boundingBox()
  for (const n of [100, 121]) {
    await details.getByRole('button', { name: '加载更多' }).click()
    await expect(details.locator('.recap-money')).toHaveCount(n - 5)
    await expect(dialog).toHaveJSProperty('clientHeight', Math.round(initial!.height))
  }
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await checkLayout(dialog)
    const left = await summary.boundingBox()
    await details.evaluate(el => { el.scrollTop = el.scrollHeight })
    await checkLayout(dialog, true)
    expect(await summary.boundingBox()).toEqual(left)
    const screenshots = process.env.NUVYN_HOME_ACTIVITY_SCREENSHOTS
    if (screenshots) await page.screenshot({ path: screenshots + '/activity-' + width + '-' + theme + '.png' })
  }
  const dense = await dialog.boundingBox()
  for (const [direction, count] of [['上一日', 1], ['下一日', 121], ['上一日', 1], ['上一日', 0],
    ['上一日', 10], ['上一日', 50]] as const) {
    await dialog.getByRole('button', { name: direction }).click()
    await expect(dialog.locator('.recap-total')).toHaveText(count + ' 次活动')
    await expect(details.locator('.recap-money')).toHaveCount(count === 121 ? 45 : count)
    await checkLayout(dialog)
    expect(await details.evaluate(el => el.scrollTop)).toBe(0)
    if (count <= 1) expect((await dialog.boundingBox())!.height).toBeLessThan(dense!.height)
  }
})
