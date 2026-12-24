import { Temporal } from '@js-temporal/polyfill'
import type { Locator, Page } from '@playwright/test'
import { emptyHomeActivityCounts, type HomeActivityItem } from '../shared/homeActivity'
import { formatSolarLunarDate } from '../shared/lunarCalendar'
import { expect, test } from './fixtures/auth'

const zone = 'Asia/Shanghai'
const sizes = [[1280, 800], [1440, 900], [1920, 1080], [2560, 1440]] as const
test.use({ locale: 'zh-CN', timezoneId: zone, reducedMotion: 'reduce' })

function records(date: string, count: number) {
  const at = Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: zone, plainTime: '12:00' }).epochMilliseconds
  const items: HomeActivityItem[] = count === 121 || count === 10 ? [
    { kind: 'note', id: 'version', at, summary: '整理行程', parentId: null, notes: [{ id: 'note', title: '旅行计划', historicalPath: 'travel' }, { id: 'note-2', title: '出行清单', historicalPath: 'packing' }] },
    { kind: 'board', id: 'board', at, title: '路线图' },
    { kind: 'diary', id: date, at, preview: '今天沿湖散步。' },
    { kind: 'event', id: 'event', at, title: '看展', emoji: '🎯', occurrenceDate: date },
    { kind: 'task', id: 'task', at, title: '预订车票', targetDate: date },
  ] : []
  if (count === 3) items.push(
    { kind: 'note', id: 'version', at, summary: 'Hidden commit message', parentId: null, notes: [{ id: 'note', title: '旅行计划', historicalPath: 'travel' }] },
    { kind: 'board', id: 'board', at, title: '路线图' },
    { kind: 'event', id: 'event', at, title: '看展', emoji: '🎯', occurrenceDate: date },
  )
  if (count === 96) for (let i = 0; i < 16; i++) {
    // The same Note has multiple distinct commits; each group has two records.
    items.push(
      { kind: 'note', id: 'version-' + i, at: at + i, summary: 'Hidden commit ' + i, parentId: null,
        notes: [{ id: 'shared-note', title: '旅行计划', historicalPath: 'travel' }, { id: 'note-' + i, title: '笔记 ' + i, historicalPath: 'packing' }] },
      { kind: 'board', id: 'board-' + i, at, title: '路线图 ' + i },
      { kind: 'diary', id: 'day-' + i, at, preview: '日记记录 ' + i },
      { kind: 'event', id: 'event-' + i, at, title: '看展 ' + i, emoji: '🎯', occurrenceDate: date },
      { kind: 'task', id: 'task-' + i, at, title: '预订车票 ' + i, targetDate: date },
      { kind: 'ledger', id: 'ledger-' + i, at, title: i % 5 >= 2 ? '' : '交通 ' + i,
        type: i % 5 === 0 ? 'expense' : i % 5 === 1 ? 'income' : 'transfer',
        ...(i % 5 >= 2 ? { transferKind: (['general', 'repayment', 'withdrawal'] as const)[i % 5 - 2] } : {}),
        account: i % 5 >= 2 ? '储蓄卡 → 钱包' : '储蓄卡', category: i % 5 >= 2 ? '' : '交通', timezone: zone,
        amountMinor: (i % 5 === 0 ? -1 : 1) * (i * 105 + 100), currency: 'CNY' },
    )
  }
  while (items.length < count) {
    const n = items.length + 1
    items.push({ kind: 'ledger', id: String(n), at, title: (n % 4 ? '交通' : '报销') + ' · ' + n,
      type: n % 4 ? 'expense' : 'income', account: '储蓄卡', category: n % 4 ? '交通' : '报销', timezone: zone, amountMinor: (n % 4 ? -1 : 1) * n * 105, currency: 'CNY' })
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
      || rect.x < 0 || rect.y < 0 || Math.abs(rect.height - Math.min(600, innerHeight - 48)) > 1) errors.push(['viewport', rect.x, rect.y, rect.width, rect.height, innerWidth, innerHeight, getComputedStyle(card).height, getComputedStyle(card).boxSizing].join(' '))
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
        || ((el.matches('.n-card-content, .activity-dialog-grid') || (el.matches('.activity-summary') && innerHeight >= 800)) && el.scrollHeight > el.clientHeight + 1)
        || (el.matches('.activity-summary') && (getComputedStyle(el).overflowY !== 'auto' || getComputedStyle(el).scrollbarWidth !== 'none'))) errors.push([selector, box.x, box.y, box.width, box.height, el.scrollHeight, el.clientHeight, rect.y, rect.height].join(' '))
    }
    const summary = card.querySelector('.activity-summary')!.getBoundingClientRect()
    if (Math.abs(summary.top - grid.top) > 1 || Math.abs(summary.bottom - grid.bottom) > 1
      || Math.abs(details.getBoundingClientRect().bottom - grid.bottom) > 1) errors.push('grid does not fill body')
    const date = card.querySelector('.recap-date')!
    const number = date.querySelector('strong')!
    const month = card.querySelector('.recap-month')!
    if (date.children.length !== 1 || Math.abs(number.getBoundingClientRect().left - month.getBoundingClientRect().left) > 1) errors.push('date alignment')
    for (const viewport of details.querySelectorAll<HTMLElement>('.recap-module-scroll')) {
      const style = getComputedStyle(viewport)
      if (!Number.isFinite(parseFloat(style.maxHeight)) || viewport.clientHeight > parseFloat(style.maxHeight) + 1
        || viewport.scrollWidth > viewport.clientWidth || viewport.clientHeight > viewport.scrollHeight + 1
        || viewport.clientHeight <= 0 || style.overflowY !== 'auto' || style.scrollbarWidth !== 'none') errors.push('module viewport')
      if (getComputedStyle(viewport).overscrollBehaviorY !== 'auto') errors.push('module scroll chaining')
      if (getComputedStyle(viewport).maskImage !== 'none') errors.push('scroll viewport must not use a compositor mask')
      if (viewport.scrollTop === 0 && viewport.scrollHeight > viewport.clientHeight) {
        const edge = viewport.getBoundingClientRect().bottom
        const rows = [...viewport.querySelectorAll('.recap-row, .ledger-recent-row')]
        if (rows.some(row => {
          const rect = row.getBoundingClientRect()
          return rect.top < edge - 1 && rect.bottom > edge + 1
        })) errors.push('partial record at initial scroll edge')
      }
    }
    if (last) {
      const end = details.querySelector('.recap-section:last-child :is(.recap-row, .ledger-recent-row):last-child')!.getBoundingClientRect()
      const view = details.getBoundingClientRect()
      if (end.top < view.top - 1 || end.bottom > view.bottom + 1 || details.scrollTop <= 0) errors.push('last row')
    }
    return errors
  }, last)).toEqual([])
}

async function verifyCardScroll(page: Page, dialog: Locator, card: Locator, checkChain: boolean) {
  const viewport = card.locator('.recap-module-scroll')
  const title = card.locator('h3')
  const details = dialog.locator('.recap-details')
  await viewport.scrollIntoViewIfNeeded()
  await viewport.evaluate(el => { el.scrollTop = 0 })
  expect(await viewport.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
  await expect(viewport).toHaveCSS('mask-image', 'none')
  const beforeTitle = await title.boundingBox()
  await viewport.evaluate(el => el.focus({ preventScroll: true }))
  await page.keyboard.press('End')
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
  await expect(viewport).toHaveCSS('mask-image', 'none')
  expect(await title.boundingBox()).toEqual(beforeTitle)
  const lastRow = (await card.locator('.recap-row, .ledger-recent-row').last().boundingBox())!
  const innerBox = (await viewport.boundingBox())!
  expect(lastRow.y).toBeGreaterThanOrEqual(innerBox.y - 1)
  expect(lastRow.y + lastRow.height).toBeLessThanOrEqual(innerBox.y + innerBox.height + 1)
  if (!checkChain) return
  // A real wheel at the inner bottom must scroll the outer list, not Home.
  await details.evaluate(el => { el.scrollTop = 0 })
  const before = await details.evaluate(el => el.scrollTop)
  const homeBefore = await page.evaluate(() => document.scrollingElement!.scrollTop)
  const box = (await viewport.boundingBox())!
  const visible = (await details.boundingBox())!
  const point = { x: box.x + box.width / 2, y: Math.max(box.y, visible.y) + 12 }
  await page.mouse.move(point.x, point.y)
  // The final fractional pixel may be consumed by the first wheel event.
  // A continuous wheel gesture must then naturally chain to the outer viewport.
  await page.mouse.wheel(0, 120)
  await page.mouse.wheel(0, 120)
  await expect.poll(() => details.evaluate(el => el.scrollTop)).toBeGreaterThan(before)
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(homeBefore)
}

test('Activity lunar date follows empty days across a calendar year', async ({ page }) => {
  const today = Temporal.Now.plainDateISO(zone)
  const firstDay = today.with({ month: 1, day: 1 })
  const selected = firstDay.toString()
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: { today: today.toString(), days: [] } }))
  await page.route('**/api/home/activity/day?**', route => route.fulfill({ json: {
    date: new URL(route.request().url()).searchParams.get('date'),
    today: today.toString(), counts: emptyHomeActivityCounts(), items: [], cursor: null,
  } }))
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.locator(`[data-activity-date="${selected}"]`).click()
  const dialog = page.locator('.daily-activity-modal')
  const lunar = dialog.locator('.recap-lunar')
  await expect(lunar).toHaveText(formatSolarLunarDate(selected)!)
  await expect(dialog.locator('.recap-total')).toHaveText('0 次活动')
  await dialog.getByRole('button', { name: '上一日' }).click()
  await expect(lunar).toHaveText(formatSolarLunarDate(firstDay.subtract({ days: 1 }).toString())!)
  await dialog.getByRole('button', { name: '下一日' }).click()
  await expect(lunar).toHaveText(formatSolarLunarDate(selected)!)
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await checkLayout(dialog)
  }
})

for (const theme of ['light', 'dark']) test('Activity stays contained as days, pages and viewport change in ' + theme, async ({ page, request, baseURL }) => {
  const access = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(access.ok(), await access.text()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone)
  const dates = [121, 1, 0, 3, 10, 50, 96].map((count, i) => {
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
  for (const [i, level] of [4, 1, 0, 2, 4, 4, 4].entries()) {
    await expect(page.locator(`[data-activity-date="${dates[i]!.date}"]`)).toHaveAttribute('data-level', String(level))
  }
  await page.locator('[data-activity-date="' + today.toString() + '"]').click()
  const dialog = page.locator('.daily-activity-modal')
  const details = dialog.locator('.recap-details')
  const summary = dialog.locator('.activity-summary')
  await expect(summary.locator('.recap-lunar')).toHaveText(formatSolarLunarDate(today.toString())!)
  await expect(summary.locator('.recap-category')).toHaveCount(6)
  await expect(details.locator('.recap-section')).toHaveCount(6)
  await checkLayout(dialog)
  const initial = await dialog.boundingBox()
  const note = details.locator('.recap-note')
  await expect(note.getByRole('button')).toHaveCount(2)
  await expect(note.locator('small')).toHaveCount(1)
  await expect(note).not.toContainText('整理行程')
  const screenshots = process.env.NUVYN_HOME_ACTIVITY_SCREENSHOTS
  const pagedLedger = details.locator('[data-recap-kind="ledger"] .recap-module-scroll')
  await expect.poll(() => pagedLedger.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
  const beforePage = await pagedLedger.evaluate(el => {
    el.scrollTop = 58
    return { height: el.clientHeight, top: el.scrollTop }
  })
  for (const n of [100, 121]) {
    await details.getByRole('button', { name: '加载更多' }).click()
    await expect(details.locator('.ledger-recent-amount')).toHaveCount(n - 5)
    await expect(dialog).toHaveJSProperty('clientHeight', Math.round(initial!.height))
    if (n === 100) await expect.poll(() => pagedLedger.evaluate(el => ({ height: el.clientHeight, top: el.scrollTop }))).toEqual(beforePage)
  }
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await checkLayout(dialog)
    const left = await summary.boundingBox()
    const ledger = details.locator('.recap-section').last().locator('.recap-module-scroll')
    await ledger.evaluate(el => { el.scrollTop = el.scrollHeight })
    await details.evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect(ledger).toHaveCSS('mask-image', 'none')
    await checkLayout(dialog, true)
    expect(await summary.boundingBox()).toEqual(left)
    if (screenshots) await page.screenshot({ path: screenshots + '/activity-' + width + '-' + theme + '.png' })
    await details.evaluate(el => { el.scrollTop = 0 })
    await ledger.evaluate(el => { el.scrollTop = 0 })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await checkLayout(dialog)
  const geometry = () => dialog.evaluate(card => [card, ...card.querySelectorAll('.day-nav button, .n-card-header__close')].map(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return { x, y, width, height }
  }))
  const fixed = await geometry()
  for (const [direction, count] of [['上一日', 1], ['下一日', 121], ['上一日', 1], ['上一日', 0],
    ['上一日', 3], ['上一日', 10], ['上一日', 50], ['上一日', 96]] as const) {
    await dialog.getByRole('button', { name: direction }).click()
    await expect(dialog.locator('.recap-total')).toHaveText(count + ' 次活动')
    const record = dates.find(item => item.items.length === count)!
    await expect(summary.locator('.recap-lunar')).toHaveText(formatSolarLunarDate(record.date)!)
    await expect(details.locator('.ledger-recent-amount')).toHaveCount(record.items.slice(0, 50).filter(item => item.kind === 'ledger').length)
    await checkLayout(dialog)
    expect(await details.evaluate(el => el.scrollTop)).toBe(0)
    await expect.poll(() => details.locator('.recap-module-scroll').evaluateAll(elements => elements.every(el => el.scrollTop === 0))).toBe(true)
    if (count <= 1) {
      await expect(details.locator('.recap-section')).toHaveCount(count)
      expect(await details.locator('.recap-module-scroll').evaluateAll(elements => elements.every(el => el.scrollHeight <= el.clientHeight + 1))).toBe(true)
    }
    expect(await geometry()).toEqual(fixed)
    if (count === 3 && screenshots) {
      await page.screenshot({ path: screenshots + '/activity-few-' + theme + '.png' })
    }
  }
  // All six modules are independently scrollable; the global cursor lives outside every card.
  await details.getByRole('button', { name: '加载更多' }).click()
  await expect(details.locator('.recap-section')).toHaveCount(6)
  await expect(details.locator('.recap-note')).toHaveCount(16)
  await expect(details.locator('.recap-note').getByRole('button', { name: /旅行计划/ })).toHaveCount(16)
  await expect(details.locator('.recap-row, .ledger-recent-row')).toHaveCount(112)
  await expect(details.getByRole('button', { name: '加载更多' })).toHaveCount(0)
  await details.evaluate(el => { el.scrollTop = 0 })
  const ledgerRows = details.locator('.ledger-recent-row')
  await expect(ledgerRows.nth(0).locator('.ledger-recent-info small')).toHaveText('12:00 · 交通 · 储蓄卡')
  await expect(ledgerRows.nth(1).locator('.ledger-recent-amount')).toHaveClass(/is-income/)
  await expect(ledgerRows.nth(2).locator('.ledger-recent-info strong')).toHaveText('转账')
  await expect(ledgerRows.nth(2).locator('.ledger-recent-info small')).toHaveText('12:00 · 转账 · 储蓄卡 → 钱包')
  await expect(ledgerRows.nth(3).locator('.ledger-recent-icon')).toHaveClass(/is-repayment/)
  await expect(ledgerRows.nth(3).locator('.ledger-recent-info small')).toHaveText('12:00 · 还款 · 储蓄卡 → 钱包')
  await expect(ledgerRows.nth(4).locator('.ledger-recent-info small')).toHaveText('12:00 · 提现 · 储蓄卡 → 钱包')
  expect(await details.locator('.recap-module-scroll').evaluateAll(elements => elements.filter(el => el.scrollHeight > el.clientHeight).length)).toBe(6)
  if (screenshots) await page.screenshot({ path: screenshots + '/activity-many-' + theme + '.png' })
  for (const [index, card] of (await details.locator('.recap-section').all()).entries()) {
    await verifyCardScroll(page, dialog, card, index === 0)
  }
  const lastViewport = details.locator('.recap-module-scroll').last()
  await details.evaluate(el => { el.scrollTop = el.scrollHeight })
  await lastViewport.evaluate(el => { el.scrollTop = 0 })
  if (screenshots) await page.screenshot({ path: screenshots + '/activity-ledger-' + theme + '.png' })
  await lastViewport.evaluate(el => { el.scrollTop = el.scrollHeight })
  const edge = (await lastViewport.boundingBox())!
  const pageScroll = await page.evaluate(() => document.scrollingElement!.scrollTop)
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
  await page.mouse.wheel(0, 150)
  await page.mouse.wheel(0, 150)
  await expect.poll(() => details.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(pageScroll)
  await dialog.getByRole('button', { name: '下一日' }).click()
  await expect(dialog.locator('.recap-total')).toHaveText('50 次活动')
  await expect.poll(() => details.locator('.recap-module-scroll').evaluateAll(elements => elements.every(el => el.scrollTop === 0))).toBe(true)
  await expect.poll(() => details.evaluate(el => el.scrollTop)).toBe(0)
  expect(await geometry()).toEqual(fixed)
  await page.setViewportSize({ width: 1140, height: 480 })
  await checkLayout(dialog)
  const small = await geometry()
  // At a short viewport the lunar date and six summary rows may legitimately
  // require scrolling. Verify the last row is reachable without moving Home.
  const summaryBox = (await summary.boundingBox())!
  const homeScroll = await page.evaluate(() => document.scrollingElement!.scrollTop)
  await page.mouse.move(summaryBox.x + summaryBox.width / 2, summaryBox.y + summaryBox.height / 2)
  await page.mouse.wheel(0, 400)
  await expect.poll(() => summary.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
  const lastSummary = (await summary.locator('.recap-category').last().boundingBox())!
  expect(lastSummary.y + lastSummary.height).toBeLessThanOrEqual(summaryBox.y + summaryBox.height + 1)
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(homeScroll)
  await dialog.getByRole('button', { name: '下一日' }).click()
  await expect(dialog.locator('.recap-total')).toHaveText('10 次活动')
  await checkLayout(dialog)
  expect(await geometry()).toEqual(small)
  await expect.poll(() => summary.evaluate(el => el.scrollTop)).toBe(0)
})

for (const theme of ['light', 'dark']) test('Activity summary quickly locates module cards in ' + theme, async ({ page, request, baseURL }) => {
  const access = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(access.ok(), await access.text()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone)
  const dates = [96, 1, 0].map((count, index) => {
    const date = today.subtract({ days: index }).toString()
    const { items, counts } = records(date, count)
    // Ensure at least one module has counts but no card until the next page.
    return { date, counts, items: items.sort((a, b) => a.kind.localeCompare(b.kind)) }
  })
  let dayRequests = 0
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: {
    today: today.toString(), days: dates.map(({ date, counts }) => ({ date, ...counts })),
  } }))
  await page.route('**/api/home/activity/day?**', route => {
    dayRequests++
    const query = new URL(route.request().url()).searchParams
    const { date, counts, items } = dates.find(day => day.date === query.get('date'))!
    const offset = Number(query.get('cursor'))
    return route.fulfill({ json: { date, counts, today: today.toString(), items: items.slice(offset, offset + 50),
      cursor: offset + 50 < items.length ? String(offset + 50) : null } })
  })
  await page.addInitScript(value => localStorage.setItem('nuvyn.theme', value), theme)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await page.locator(`[data-activity-date="${today.toString()}"]`).click()
  const dialog = page.locator('.daily-activity-modal')
  const details = dialog.locator('.recap-details')
  const target = (kind: string) => dialog.locator(`[data-recap-target="${kind}"]`)
  await expect(dialog.locator('.recap-total')).toHaveText('96 次活动')
  await expect(target('note')).toBeDisabled()
  const before = dayRequests
  await target('note').evaluate(el => (el as HTMLButtonElement).click())
  expect(dayRequests).toBe(before)
  await details.getByRole('button', { name: '加载更多' }).click()
  await expect(details.locator('.recap-section')).toHaveCount(6)
  await expect(target('note')).toBeEnabled()
  await expect(details.getByRole('button', { name: '加载更多' })).toHaveCount(0)
  const loaded = dayRequests
  await target('note').hover()
  await expect(target('note')).toHaveCSS('cursor', 'pointer')
  const geometry = await dialog.boundingBox()
  const inner = await details.locator('.recap-module-scroll').evaluateAll(els => els.map(el => {
    el.scrollTop = 40
    return el.scrollTop
  }))
  const position = () => details.evaluate(el => el.scrollTop)
  const pagePosition = await page.evaluate(() => document.scrollingElement!.scrollTop)
  // Exercise native click and keyboard activation. Batch already-visible and
  // rapid click checks within one frame so browser-driver latency isn't measured.
  await target('note').click()
  expect(await position()).toBe(0)
  await target('ledger').click()
  const maximum = await details.evaluate(el => el.scrollHeight - el.clientHeight)
  expect(await position()).toBeCloseTo(maximum, 0)
  await target('note').focus()
  await page.keyboard.press('Enter')
  expect(await position()).toBe(0)
  await target('ledger').focus()
  await page.keyboard.press('Space')
  expect(await position()).toBeCloseTo(maximum, 0)
  const navigated = await dialog.evaluate(el => {
    const viewport = el.querySelector<HTMLElement>('.recap-details')!
    const click = (kind: string) => el.querySelector<HTMLButtonElement>(`[data-recap-target="${kind}"]`)!.click()
    click('ledger')
    const unchangedLast = viewport.scrollTop
    click('note')
    click('note')
    const unchangedFirst = viewport.scrollTop
    for (const kind of ['board', 'task', 'note', 'ledger', 'event']) click(kind)
    const card = viewport.querySelector('[data-recap-kind="event"]')!
    const top = viewport.getBoundingClientRect().top
    const rect = card.getBoundingClientRect()
    return {
      unchangedLast, unchangedFirst, aligned: rect.top >= top - 1 && rect.bottom <= top + viewport.clientHeight + 1,
      inner: [...viewport.querySelectorAll('.recap-module-scroll')].map(el => el.scrollTop),
      page: document.scrollingElement!.scrollTop,
    }
  })
  expect(navigated.unchangedLast).toBeCloseTo(maximum, 0)
  expect(navigated.unchangedFirst).toBe(0)
  expect(navigated.aligned).toBe(true)
  expect(navigated.inner).toEqual(inner)
  expect(navigated.page).toBe(pagePosition)
  expect(await dialog.boundingBox()).toEqual(geometry)
  expect(dayRequests).toBe(loaded)
  // Compare actual painted pixels after a quick navigation, without another scroll.
  await verifyStoppedPixels(page, details)
  await dialog.getByRole('button', { name: '上一日' }).click()
  await expect(dialog.locator('.recap-total')).toHaveText('1 次活动')
  await expect(target('note')).toHaveCount(0)
  await target('ledger').click()
  expect(await position()).toBe(0)
  await dialog.getByRole('button', { name: '上一日' }).click()
  await expect(dialog.locator('.recap-total')).toHaveText('0 次活动')
  await expect(dialog.locator('.recap-category')).toHaveCount(0)
  await dialog.getByRole('button', { name: '下一日' }).click()
  await expect(target('ledger')).toBeEnabled()
  await target('ledger').click()
  expect(await position()).toBe(0)
})

// Compare the actual painted pixels at the same stopped scroll position, not
// just scrollTop. Clip to the card so unrelated content behind the modal
// cannot make this regression check flaky.
async function verifyStableScrollPixels(page: Page, viewport: Locator) {
  await viewport.scrollIntoViewIfNeeded()
  await viewport.evaluate(el => { el.scrollTop = 200 })
  await expect(viewport).toHaveCSS('mask-image', 'none')
  const box = (await viewport.boundingBox())!
  const before = await viewport.evaluate(el => el.scrollTop)
  const layoutWrites = await viewport.evaluateHandle(el => {
    let count = 0
    const observer = new MutationObserver(records => { count += records.length })
    for (const card of el.closest('.recap-details')!.querySelectorAll('.recap-section')) {
      observer.observe(card, { attributes: true, attributeFilter: ['style'] })
    }
    return { stop: () => { observer.disconnect(); return count } }
  })
  try {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (const delta of [120, -60, 120, -90, 60]) {
      await page.mouse.wheel(0, delta)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    }
    await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBeGreaterThan(before)
    await verifyStoppedPixels(page, viewport, box)
    expect(await layoutWrites.evaluate(probe => probe.stop())).toBe(0)
  } finally {
    await layoutWrites.dispose()
  }
}

async function verifyStoppedPixels(page: Page, viewport: Locator, previousBox?: { x: number; y: number; width: number; height: number }) {
  const box = previousBox ?? (await viewport.boundingBox())!
  const stopped = await viewport.evaluate(el => el.scrollTop)
  const origin = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))
  const clip = { x: Math.ceil(box.x + origin.x), y: Math.ceil(box.y + origin.y), width: Math.floor(box.width) - 2, height: Math.floor(box.height) - 2, scale: 1 }
  // Chromium's compositor capture samples the surface directly, without
  // locator screenshot stability/animation processing before taking the frame.
  const session = await page.context().newCDPSession(page)
  try {
    const capture = async () => Buffer.from((await session.send('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: false, clip,
    })).data, 'base64')
    const immediate = await capture()
    // Observe the reported residual-frame window in the test only.
    await page.waitForTimeout(1200)
    expect(await viewport.evaluate(el => el.scrollTop)).toBe(stopped)
    expect(await viewport.boundingBox()).toEqual(box)
    const settled = await capture()
    expect(immediate.equals(settled), 'scrolling pixels changed after the viewport had stopped').toBe(true)
  } finally {
    await session.detach()
  }
}

for (const [theme, count, reducedMotion] of [
  ['light', 121, 'no-preference'],
  ['dark', 96, 'reduce'],
] as const) test('Activity scroll pixels remain stable in ' + theme, async ({ page, request, baseURL }) => {
  const access = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(access.ok(), await access.text()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone).toString()
  const { counts, items } = records(today, count)
  await page.emulateMedia({ reducedMotion })
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: { today, days: [{ date: today, ...counts }] } }))
  await page.route('**/api/home/activity/day?**', route => {
    const offset = Number(new URL(route.request().url()).searchParams.get('cursor'))
    return route.fulfill({ json: { date: today, counts, today, items: items.slice(offset, offset + 50),
      cursor: offset + 50 < items.length ? String(offset + 50) : null } })
  })
  await page.addInitScript(value => localStorage.setItem('nuvyn.theme', value), theme)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await page.locator('[data-activity-date="' + today + '"]').click()
  const dialog = page.locator('.daily-activity-modal')
  const details = dialog.locator('.recap-details')
  await expect(dialog.locator('.recap-total')).toHaveText(count + ' 次活动')
  for (let offset = 50; offset < count; offset += 50) {
    await details.getByRole('button', { name: '加载更多' }).click()
  }
  await expect(details.getByRole('button', { name: '加载更多' })).toHaveCount(0)
  await expect(details.locator('.ledger-recent-row')).toHaveCount(items.filter(item => item.kind === 'ledger').length)
  await expect.poll(() => dialog.evaluate(el => el.getAnimations().length)).toBe(0)
  await checkLayout(dialog)
  const geometry = await dialog.boundingBox()
  if (count === 96) await verifyStableScrollPixels(page, details.locator('.recap-module-scroll').first())
  await verifyStableScrollPixels(page, details.locator('.recap-module-scroll').last())
  expect(await dialog.boundingBox()).toEqual(geometry)
})

test('Activity resets the short-viewport summary even when the next date has all six modules', async ({ page, request, baseURL }) => {
  const access = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(access.ok()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone)
  const dates = [today, today.subtract({ days: 1 })].map(day => {
    const date = day.toString()
    return { date, ...records(date, 121) }
  })
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: {
    today: today.toString(), days: dates.map(({ date, counts }) => ({ date, ...counts })),
  } }))
  await page.route('**/api/home/activity/day?**', route => {
    const day = dates.find(day => day.date === new URL(route.request().url()).searchParams.get('date'))!
    return route.fulfill({ json: { date: day.date, today: today.toString(), counts: day.counts,
      items: day.items.slice(0, 50), cursor: 'next' } })
  })
  await page.setViewportSize({ width: 1140, height: 480 })
  await page.goto('/')
  await page.locator(`[data-activity-date="${today.toString()}"]`).click()
  const dialog = page.locator('.daily-activity-modal')
  const summary = dialog.locator('.activity-summary')
  await expect(summary.locator('.recap-category')).toHaveCount(6)
  await expect.poll(() => summary.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
  await summary.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect.poll(() => summary.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await dialog.getByRole('button', { name: '上一日' }).click()
  await expect(summary.locator('.recap-date strong')).toHaveText(String(today.subtract({ days: 1 }).day))
  await expect(summary.locator('.recap-category')).toHaveCount(6)
  await expect.poll(() => summary.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
  await expect.poll(() => summary.evaluate(el => el.scrollTop)).toBe(0)
})

for (const theme of ['light', 'dark']) test('Activity allocates remaining space to busy modules in ' + theme, async ({ page, request, baseURL }, testInfo) => {
  const access = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(access.ok(), await access.text()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone)
  const datasets = ['empty', 'one', 'ledger', 'board-ledger', 'notes-ledger', 'six-small', 'ledger-one', 'board-ledger-one'].map((name, i) => {
    const date = today.subtract({ days: i }).toString()
    const many = records(date, 96).items
    const note = many.find(item => item.kind === 'note')!
    const board = many.filter(item => item.kind === 'board').slice(0, 1)
    const items: HomeActivityItem[] = name === 'empty' ? [] : name === 'one' ? board
      : name === 'ledger-one' ? records(date, 1).items
      : name === 'board-ledger-one' ? [...board, ...records(date, 1).items]
      : name === 'ledger' ? records(date, 30).items
      : name === 'board-ledger' ? [...board, ...records(date, 16).items]
      : name === 'notes-ledger' ? [...Array.from({ length: 20 }, (_, index) => ({ ...note, id: 'note-' + index })),
        ...records(date, 30).items]
      : [...new Map(many.map(item => [item.kind, item])).values()]
    const counts = emptyHomeActivityCounts()
    for (const item of items) counts[item.kind]++
    return { name, date, items, counts }
  })
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: {
    today: today.toString(), days: datasets.map(({ date, counts }) => ({ date, ...counts })),
  } }))
  await page.route('**/api/home/activity/day?**', route => {
    const day = datasets.find(item => item.date === new URL(route.request().url()).searchParams.get('date'))!
    return route.fulfill({ json: { date: day.date, today: today.toString(), counts: day.counts, items: day.items, cursor: null } })
  })
  await page.addInitScript(value => localStorage.setItem('nuvyn.theme', value), theme)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await page.locator(`[data-activity-date="${today.toString()}"]`).click()
  const dialog = page.locator('.daily-activity-modal')
  const details = dialog.locator('.recap-details')
  const measure = () => details.evaluate(root => {
    const cards = Array.from(root.querySelectorAll<HTMLElement>('.recap-section'))
    return { outerOverflow: root.scrollHeight - root.clientHeight,
      unused: root.getBoundingClientRect().bottom - (cards.at(-1)?.getBoundingClientRect().bottom ?? root.getBoundingClientRect().top),
      cards: cards.map(card => {
        const view = card.querySelector<HTMLElement>('.recap-module-scroll')!
        const list = card.querySelector<HTMLElement>('.recap-module-list')!
        return { kind: card.dataset.recapKind, height: view.clientHeight, natural: list.offsetHeight,
          scrollable: view.scrollHeight > view.clientHeight + 1, rows: list.querySelectorAll('button, [role="button"]').length }
      }) }
  })
  await expect(dialog.locator('.recap-total')).toHaveText('0 次活动')
  await checkLayout(dialog)
  const original = await dialog.boundingBox()
  for (const [index, day] of datasets.entries()) {
    if (index) await dialog.getByRole('button', { name: '上一日' }).click()
    await expect(dialog.locator('.recap-total')).toHaveText(day.items.length + ' 次活动')
    await checkLayout(dialog)
    expect(await dialog.boundingBox()).toEqual(original)
    const metrics = await measure()
    if (day.name !== 'six-small') expect(metrics.outerOverflow).toBeLessThanOrEqual(1)
    if (metrics.cards.some(card => card.kind === 'ledger') && metrics.outerOverflow <= 1) {
      expect(Math.abs(metrics.unused), `${day.name} Ledger card bottom alignment`).toBeLessThanOrEqual(1)
    }
    if (['empty', 'one', 'ledger-one', 'board-ledger-one', 'six-small'].includes(day.name)) {
      expect(metrics.cards.every(card => card.height === card.natural && !card.scrollable)).toBe(true)
      if (day.name === 'empty' || day.name === 'one') expect(metrics.unused).toBeGreaterThan(150)
    } else {
      expect(metrics.unused).toBeLessThan(59)
      const ledger = metrics.cards.find(card => card.kind === 'ledger')!
      expect(ledger.scrollable).toBe(true)
      if (day.name === 'ledger' || day.name === 'board-ledger') expect(ledger.height).toBeGreaterThan(200)
      if (day.name === 'board-ledger') {
        const board = metrics.cards.find(card => card.kind === 'board')!
        expect(board.height).toBe(board.natural)
      }
      if (day.name === 'notes-ledger') {
        expect(metrics.cards.find(card => card.kind === 'note')!.scrollable).toBe(true)
        expect(ledger.height).toBeGreaterThanOrEqual(174)
      }
      if (day.name !== 'ledger') await page.screenshot({ path: testInfo.outputPath(day.name + '-' + theme + '.png'), animations: 'disabled' })
      if (day.name === 'board-ledger') {
        const board = details.locator('[data-recap-kind="board"]')
        const ledgerCard = details.locator('[data-recap-kind="ledger"]')
        const boardBounds = await board.boundingBox()
        const summaryBounds = await dialog.locator('.activity-summary').boundingBox()
        const viewport = ledgerCard.locator('.recap-module-scroll')
        await viewport.hover()
        await page.mouse.wheel(0, 240)
        await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
        await verifyCardScroll(page, dialog, ledgerCard, false)
        expect(await details.evaluate(el => el.scrollTop)).toBe(0)
        expect(await board.boundingBox()).toEqual(boardBounds)
        expect(await dialog.locator('.activity-summary').boundingBox()).toEqual(summaryBounds)
        await page.setViewportSize({ width: 1140, height: 480 })
        await checkLayout(dialog)
        await expect.poll(async () => Math.abs((await measure()).unused)).toBeLessThanOrEqual(1)
        await page.setViewportSize({ width: 1440, height: 900 })
        await checkLayout(dialog)
        expect(await dialog.boundingBox()).toEqual(original)
      }
    }
  }
  // Closing and reopening must restore the filled layout without old scroll state.
  const mixed = datasets.find(day => day.name === 'board-ledger')!
  await dialog.locator('.n-card-header__close').click()
  await expect(dialog).toBeHidden()
  await page.locator(`[data-activity-date="${mixed.date}"]`).click()
  await expect(dialog.locator('.recap-total')).toHaveText('17 次活动')
  await checkLayout(dialog)
  await expect.poll(async () => Math.abs((await measure()).unused)).toBeLessThanOrEqual(1)
  await expect.poll(() => details.locator('.recap-module-scroll').evaluateAll(elements => elements.every(el => el.scrollTop === 0))).toBe(true)
})

test('Activity reallocates space after Diary lock removes protected cards', async ({ page, request, baseURL }) => {
  const password = 'e2e-diary-access-password-strong-123'
  const origin = { Origin: baseURL!, 'X-Diary-Time-Zone': zone }
  const before = (await (await request.get('/api/diary/access/status')).json()).mode
  if (before !== 'protected') {
    const changed = await request.post('/api/diary/access/policy', { headers: origin, data: { mode: 'protected', password } })
    expect(changed.ok(), await changed.text()).toBe(true)
  }
  expect((await request.post('/api/diary/access/lock', { headers: origin })).ok()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone).toString()
  const items = records(today, 96).items.filter(item => item.kind === 'diary' || item.kind === 'ledger')
  const counts = emptyHomeActivityCounts()
  for (const item of items) counts[item.kind]++
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: { today, days: [{ date: today, ...counts }] } }))
  await page.route('**/api/home/activity/day?**', route => route.fulfill({ json: { date: today, today, counts, items, cursor: null } }))
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await page.getByRole('button', { name: '解锁日程活动', exact: true }).click()
    await page.locator('.diary-access-dialog #diary-access-password').fill(password)
    await page.locator('.diary-access-dialog').getByRole('button', { name: '解锁', exact: true }).click()
    await page.locator(`[data-activity-date="${today}"]`).click()
    const dialog = page.locator('.daily-activity-modal')
    await expect(dialog.locator('[data-recap-kind="diary"]')).toBeVisible()
    const ledger = dialog.locator('[data-recap-kind="ledger"] .recap-module-scroll')
    await checkLayout(dialog)
    const previous = await ledger.evaluate(el => el.clientHeight)
    const geometry = await dialog.boundingBox()
    expect((await request.post('/api/diary/access/lock', { headers: origin })).ok()).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(dialog.locator('[data-recap-kind="diary"]')).toHaveCount(0)
    await expect.poll(() => ledger.evaluate(el => el.clientHeight)).toBeGreaterThan(previous)
    await expect(dialog.locator('.recap-total')).toHaveText('16 次活动')
    await checkLayout(dialog)
    expect(await dialog.boundingBox()).toEqual(geometry)
  } finally {
    if (before !== 'protected') {
      const restore = await request.post('/api/diary/access/policy', { headers: origin, data: { mode: 'standard', password } })
      expect(restore.ok(), await restore.text()).toBe(true)
    }
  }
})

test('Activity measures multi-document commits in list coordinates, including positioned groups', async ({ page, request, baseURL }) => {
  const init = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(init.ok(), await init.text()).toBe(true)
  const today = Temporal.Now.plainDateISO(zone).toString()
  const fixture = records(today, 96)
  const items = fixture.items.filter(item => item.kind === 'note')
  const counts = { ...emptyHomeActivityCounts(), note: items.length }
  await page.route('**/api/home/activity/year?**', route => route.fulfill({ json: { today, days: [{ date: today, ...counts }] } }))
  await page.route('**/api/home/activity/day?**', route => route.fulfill({ json: { date: today, today, counts, items, cursor: null } }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.locator(`[data-activity-date="${today}"]`).click()
  const dialog = page.locator('.daily-activity-modal')
  const viewport = dialog.locator('[data-recap-kind="note"] .recap-module-scroll')
  const list = viewport.locator('.recap-module-list')
  await expect(list.locator('.recap-note')).toHaveCount(16)
  await checkLayout(dialog)
  await expect.poll(() => viewport.evaluate(el => el.clientHeight)).toBeGreaterThan(400)
  // Introduce a legitimate nested offset context, with a border/padding, to
  // guard the contract whenever a group adds a local positioning context.
  await list.locator('.recap-note').evaluateAll(groups => {
    for (const group of groups) {
      const node = group as HTMLElement
      node.style.position = 'relative'
      node.style.borderTop = '2px solid transparent'
      node.style.paddingTop = '3px'
    }
  })
  await expect.poll(() => list.locator('.recap-row').nth(2).evaluate(row => (
    row.offsetParent?.classList.contains('recap-note')
  ))).toBe(true)
  await page.setViewportSize({ width: 1140, height: 540 })
  await checkLayout(dialog)
  await page.setViewportSize({ width: 1440, height: 900 })
  await checkLayout(dialog)
  await expect.poll(() => viewport.evaluate(el => el.clientHeight)).toBeGreaterThan(400)
  const metrics = await viewport.evaluate(el => {
    const view = el.getBoundingClientRect()
    const root = el.closest('.recap-details')!.getBoundingClientRect()
    const rows = Array.from(el.querySelectorAll('.recap-row'))
    const complete = rows.filter(row => row.getBoundingClientRect().bottom <= view.bottom + 1).length
    return { complete, unused: root.bottom - el.closest('.recap-section')!.getBoundingClientRect().bottom }
  })
  expect(metrics.complete).toBeGreaterThanOrEqual(10)
  expect(metrics.unused).toBeLessThan(50)
})
