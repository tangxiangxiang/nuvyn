import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { formatLedgerMoney } from '../src/features/ledger/money'
import { expect, test as baseTest } from './fixtures/auth'
import { createPeriodExpense, ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'

const overviewPath = '/api/ledger/budgets/current/overview'
const detailPath = '/api/ledger/budgets/current/expenses'
const isPath = (value: string, target: string) => new URL(value).pathname === target
const test = baseTest.extend<{
  period: { cycle: { start: string; end: string }; category: { id: string; name: string }; create: (name: string, index: number, id?: string) => Promise<void> }
}>({
  period: [async ({ request }, use) => {
    await ensureLedgerDashboardFixtures(request)
    const { categoryId, timezone } = await ensurePeriodNavigationFixtures(request)
    const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
    const response = await request.get('/api/ledger/budgets')
    expect(response.ok(), await response.text()).toBe(true)
    const { cycle, currentDefaultMinor } = await response.json()
    const categories = await (await request.get('/api/ledger/categories?kind=expense')).json() as Array<{ id: string; name: string; archivedAt: number | null }>
    const dining = categories.find(row => row.name === '餐饮') ?? categories.find(row => row.id === categoryId)!
    const date = Temporal.PlainDate.from(cycle.start)
    const instant = date.toZonedDateTime({ timeZone: timezone, plainTime: '00:00' }).epochMilliseconds
    const secondDay = date.add({ days: 1 }).toZonedDateTime({ timeZone: timezone, plainTime: '00:00' }).epochMilliseconds
    const create = async (name: string, index: number, id = dining.id) => {
      await createPeriodExpense(request, {
        accountId: account.id, categoryId: id, amountMinor: 500 + (index % 17) * 100,
        occurredAt: (index >= 35 && index < 60 ? secondDay : instant) + index * 1000, payee: `构成验收 ${name}`, key: randomUUID(),
      })
    }
    const save = async (amountMinor: number | null) => {
      const result = await request.put('/api/ledger/budgets', { data: { kind: 'default', amountMinor } })
      expect(result.ok(), await result.text()).toBe(true)
    }
    try {
      for (let i = 1; i <= 29; i++) await create(`餐饮 ${i}`, i)
      const others = categories.filter(row => row.id !== dining.id && row.archivedAt === null).slice(0, 12)
      for (const [i, category] of others.entries()) await create(`其他 ${i + 1}`, 35 + i, category.id)
      await save(null)
      await use({ cycle, category: dining, create })
    } finally {
      await save(currentDefaultMinor)
      const list = await request.get(`/api/ledger/transactions?limit=100&search=${encodeURIComponent('构成验收')}`)
      if (list.ok()) {
        for (const row of (await list.json()).transactions) {
          await request.delete(`/api/ledger/transactions/${row.id}`, { data: { expectedVersion: row.version } })
        }
      }
    }
  }, { timeout: 60_000 }],
})
test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Home shows the composition before fetching any transactions, and opens the shared details modal', async ({ page, request, period }) => {
  const { cycle, category } = period
  const requested: string[] = []
  page.on('request', outgoing => { if (isPath(outgoing.url(), detailPath)) requested.push(outgoing.url()) })
  const loaded = page.waitForResponse(response => isPath(response.url(), overviewPath) && response.ok())
  await page.goto('/')
  await loaded
  const budget = page.getByRole('region', { name: '预算', exact: true })
  const expenses = page.getByRole('region', { name: '支出构成', exact: true })
  const scroller = expenses.locator('.composition-scroll')
  const categoryRow = scroller.locator(`[data-category-id="${category.id}"] button`)
  await expect(budget.getByText('本周期未设置预算')).toBeVisible()
  await expect(categoryRow).toContainText(category.name)
  await expect(categoryRow).toContainText(/\d+%/)
  expect(requested).toEqual([])
  await expect(expenses.getByText(/构成验收/)).toHaveCount(0)

  const changed = await request.put('/api/ledger/budgets', { data: { kind: 'default', amountMinor: 280000 } })
  expect(changed.ok(), await changed.text()).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(budget.getByText('日均可支出', { exact: false })).toContainText(/· \d+天/)
  const compare = async () => {
    const left = (await budget.boundingBox())!
    const right = (await expenses.boundingBox())!
    const recent = (await page.getByRole('region', { name: '最近访问', exact: true }).boundingBox())!
    expect(right.y).toBeCloseTo(left.y)
    expect(right.height).toBeCloseTo(left.height)
    expect(right.width).toBeCloseTo(left.width)
    expect(right.x).toBeCloseTo(recent.x)
    expect(right.width).toBeCloseTo(recent.width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await compare()
  const output = process.env.NUVYN_HOME_EXPENSES_SCREENSHOTS
  if (output) await page.screenshot({ path: `${output}/home-expense-composition-light.png` })

  const header = (await expenses.getByRole('heading').boundingBox())!.y
  await scroller.evaluate(el => { el.scrollTop = 112 })
  const before = await scroller.evaluate(el => el.scrollTop)
  expect(before).toBeGreaterThan(0)
  expect((await expenses.getByRole('heading').boundingBox())!.y).toBe(header)
  const trigger = expenses.getByRole('button', { name: '周期支出明细', exact: true })
  const tooltip = page.locator('.n-tooltip').filter({ hasText: '周期支出明细' })
  await trigger.hover()
  await expect(tooltip).toBeVisible()
  const all = await Promise.all([
    page.waitForResponse(r => isPath(r.url(), detailPath) && r.ok()),
    trigger.click(),
  ])
  expect(new URL(all[0].url()).searchParams.has('categoryId')).toBe(false)
  const dialog = page.getByRole('dialog', { name: '周期支出明细', exact: true })
  await expect(dialog).toBeVisible()
  await expect(tooltip).toBeHidden()
  await expect(dialog.locator('time').nth(0)).toHaveAttribute('datetime', cycle.start)
  // The API keeps an inclusive query end; the displayed interval excludes the following day.
  const exclusiveEnd = Temporal.PlainDate.from(cycle.end).add({ days: 1 }).toString()
  await expect(dialog.locator('time').nth(1)).toHaveAttribute('datetime', exclusiveEnd)
  await expect(dialog.locator('time').nth(1)).toHaveText(exclusiveEnd.replaceAll('-', '.'))
  await expect(dialog.getByText('构成验收 其他 12', { exact: true })).toBeVisible()
  const detail = await all[0].json()
  await expect(dialog.getByTestId('budget-expense-detail-total')).toHaveText(formatLedgerMoney(detail.totalMinor, detail.budget.currency))
  expect(detail.totalMinor).toBe(detail.budget.spentMinor)
  await expect(dialog.locator('.expense-day')).toHaveCount(2)
  for (const item of detail.days) {
    await expect(dialog.locator(`[data-expense-date="${item.date}"] .expense-day-total`)).toHaveText(formatLedgerMoney(item.amountMinor, detail.budget.currency))
  }
  await expect(dialog.locator('.expense-row time')).toHaveCount(0)
  await expect(dialog.locator('.expense-icon').first()).toHaveCSS('width', '32px')
  if (output) await page.screenshot({ path: `${output}/expense-details-all.png` })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect(await scroller.evaluate(el => el.scrollTop)).toBe(before)

  await page.setViewportSize({ width: 1024, height: 820 })
  if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
  await compare()
  if (output) await page.screenshot({ path: `${output}/home-expense-composition-dark.png` })
})

test('Category details request the stable category ID and paginate without including other categories', async ({ page, period }) => {
  const { category } = period
  await page.goto('/')
  const expenses = page.getByRole('region', { name: '支出构成', exact: true })
  const categoryRow = expenses.locator(`[data-category-id="${category.id}"] button`)
  const output = process.env.NUVYN_HOME_EXPENSES_SCREENSHOTS
  const filtered = await Promise.all([
    page.waitForResponse(r => isPath(r.url(), detailPath) && new URL(r.url()).searchParams.get('categoryId') === category.id && r.ok()),
    categoryRow.click(),
  ])
  expect(new URL(filtered[0].url()).searchParams.get('categoryId')).toBe(category.id)
  const dialog = page.getByRole('dialog', { name: `${category.name}支出明细`, exact: true })
  const detailList = dialog.locator('.expenses-scroll')
  await expect(detailList.getByRole('listitem')).toHaveCount(25)
  await expect(dialog.getByText(/构成验收 其他/)).toHaveCount(0)
  const detail = await filtered[0].json()
  const total = dialog.getByTestId('budget-expense-detail-total')
  const subtotal = dialog.locator('.expense-day-total')
  await expect(total).toHaveText(formatLedgerMoney(detail.totalMinor, detail.budget.currency))
  await expect(subtotal).toHaveText(formatLedgerMoney(detail.totalMinor, detail.budget.currency))
  await page.mouse.move(0, 0)
  await expect(subtotal).toHaveCSS('opacity', '0')
  // The modal entry transform also scales its children.
  await expect.poll(() => dialog.evaluate(el => el.getAnimations().length)).toBe(0)
  const subtotalBox = (await subtotal.boundingBox())!
  await dialog.locator('.expense-day-heading').hover()
  await expect(subtotal).toHaveCSS('opacity', '1')
  expect(await subtotal.boundingBox()).toEqual(subtotalBox)
  await page.mouse.move(0, 0)
  await expect(subtotal).toHaveCSS('opacity', '0')
  await detailList.getByRole('link').first().focus()
  await expect(subtotal).toHaveCSS('opacity', '1')
  await detailList.focus()
  await expect(subtotal).toHaveCSS('opacity', '0')
  expect(detail.rows.reduce((sum: number, row: { expenseMinor: number }) => sum + row.expenseMinor, 0)).toBeLessThan(detail.totalMinor)
  await expect(detailList).toHaveCSS('mask-image', /linear-gradient/)
  await expect(detailList).toHaveCSS('scrollbar-width', 'none')
  const modalHeight = (await dialog.boundingBox())!.height
  const summaryY = (await total.boundingBox())!.y
  if (output) await page.screenshot({ path: `${output}/expense-details-category.png` })
  await detailList.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(detailList.getByRole('listitem')).toHaveCount(29)
  await expect(dialog.locator('.expense-day')).toHaveCount(1)
  await expect(subtotal).toHaveText(formatLedgerMoney(detail.totalMinor, detail.budget.currency))
  await expect(dialog.getByText('构成验收 餐饮 1', { exact: true })).toHaveCount(1)
  expect((await dialog.boundingBox())!.height).toBeCloseTo(modalHeight)
  expect((await total.boundingBox())!.y).toBeCloseTo(summaryY)
  await detailList.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(detailList).toHaveCSS('mask-image', 'none')
  expect(await detailList.getByRole('listitem').last().evaluate(el => el.closest('.expenses-scroll')!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(7)
  await page.setViewportSize({ width: 1280, height: 600 })
  expect((await dialog.boundingBox())!.y + (await dialog.boundingBox())!.height).toBeLessThanOrEqual(600)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
  await categoryRow.click()
  await expect(dialog.getByTestId('budget-expense-detail-total')).toHaveText(formatLedgerMoney(detail.totalMinor, detail.budget.currency))
  if (output) await page.screenshot({ path: `${output}/expense-details-category-dark.png` })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('Expense details open the original Ledger transaction and consume its route ID', async ({ page, period }) => {
  expect(period.category.id).not.toBe('')
  await page.goto('/')
  const expenses = page.getByRole('region', { name: '支出构成', exact: true })
  await expenses.getByRole('button', { name: '周期支出明细', exact: true }).click()
  await page.getByRole('dialog').getByRole('link', { name: /构成验收 其他 12/ }).click()
  await expect(page).toHaveURL(/\/ledger\/transactions\?.*type=budget-expense/)
  await expect(page.getByTestId('ledger-transaction-detail-sheet')).toContainText('构成验收 其他 12')
  await expect.poll(() => new URL(page.url()).searchParams.has('transactionId')).toBe(false)
})

test('Modal rejects stale pages and cancels a pending detail request when closed', async ({ page, period }) => {
  const { category, create } = period
  await page.goto('/')
  const expenses = page.getByRole('region', { name: '支出构成', exact: true })
  const target = expenses.locator(`[data-category-id="${category.id}"] button`)
  await target.click()
  const dialog = page.getByRole('dialog', { name: `${category.name}支出明细`, exact: true })
  const list = dialog.locator('.expenses-scroll')
  await expect(list.getByRole('listitem')).toHaveCount(25)
  const held = Promise.withResolvers<void>()
  const captured = Promise.withResolvers<void>()
  await page.route(url => isPath(url.href, detailPath) && url.searchParams.has('cursor'), async route => {
    captured.resolve()
    await held.promise
    await route.continue()
  }, { times: 1 })
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await captured.promise
  try {
    await create('后来新增', 99)
    const stale = page.waitForResponse(r => isPath(r.url(), detailPath) && r.status() === 409)
    const refreshed = page.waitForResponse(r => isPath(r.url(), overviewPath) && r.ok())
    const updatedDetails = page.waitForResponse(r => {
      const url = new URL(r.url())
      return url.pathname === detailPath && !url.searchParams.has('cursor') && r.ok()
    })
    held.resolve()
    await stale
    await refreshed
    expect(await (await updatedDetails).finished()).toBeNull()
    await expect(dialog.getByText('构成验收 后来新增', { exact: true })).toBeVisible()
    await expect(list.getByRole('listitem')).toHaveCount(25)
  } finally {
    held.resolve()
  }

  await page.keyboard.press('Escape')
  const next = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(url => isPath(url.href, detailPath), async route => {
    const response = await route.fetch()
    next.resolve()
    await release.promise
    await route.fulfill({ response }).catch(() => undefined)
  }, { times: 1 })
  try {
    await target.click()
    await next.promise
    const cancelled = page.waitForEvent('requestfailed', r => isPath(r.url(), detailPath))
    await page.keyboard.press('Escape')
    await cancelled
    await expect(dialog).toBeHidden()
  } finally {
    release.resolve()
  }
  await target.click()
  await expect(dialog.getByText('构成验收 后来新增', { exact: true })).toBeVisible()
})

test('Expense composition fades only while categories are clipped, without growing the panels', async ({ page, period }) => {
  expect(period.category.id).not.toBe('')
  let limit: number | undefined = 1
  await page.route(url => isPath(url.href, overviewPath), async route => {
    const response = await route.fetch()
    const overview = await response.json()
    if (limit === undefined) await route.fulfill({ response })
    else await route.fulfill({ response, json: {
      ...overview, categories: overview.categories.slice(0, limit), snapshot: overview.snapshot + ':' + limit,
    } })
  })
  const loaded = page.waitForResponse(r => isPath(r.url(), overviewPath) && r.ok())
  await page.goto('/')
  await loaded

  const budget = page.getByRole('region', { name: '预算', exact: true })
  const expenses = page.getByRole('region', { name: '支出构成', exact: true })
  const scroller = expenses.getByRole('group', { name: '支出构成' })
  const rows = scroller.getByRole('listitem')
  const header = expenses.getByRole('heading')
  const details = expenses.getByRole('button', { name: '周期支出明细' })
  const overflow = () => scroller.evaluate(el => el.scrollHeight - el.clientHeight)
  const refreshOverview = () => Promise.all([
    page.waitForResponse(r => isPath(r.url(), overviewPath) && r.ok()),
    page.evaluate(() => window.dispatchEvent(new Event('focus'))),
  ])
  const aligned = async () => {
    const left = (await budget.boundingBox())!
    const right = (await expenses.boundingBox())!
    expect(right.y).toBeCloseTo(left.y)
    expect(right.height).toBeCloseTo(left.height)
    expect(right.width).toBeCloseTo(left.width)
    return right.height
  }

  await expect(rows).toHaveCount(1)
  await scroller.scrollIntoViewIfNeeded()
  await expect(scroller).toHaveCSS('mask-image', 'none')
  expect(await overflow()).toBe(0)
  const height = await aligned()

  // Exercise the exact-fit boundary independently of font metrics and density.
  await scroller.evaluate(el => {
    const { paddingTop, paddingBottom } = getComputedStyle(el)
    el.querySelector('ul')!.style.minHeight = `${el.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)}px`
  })
  expect(await overflow()).toBe(0)
  await expect(scroller).toHaveCSS('mask-image', 'none')
  await scroller.evaluate(el => { el.querySelector('ul')!.style.removeProperty('min-height') })

  limit = undefined
  await refreshOverview()
  await expect(rows).toHaveCount(13)
  expect(await overflow()).toBeGreaterThan(0)
  await expect(scroller).toHaveCSS('scrollbar-width', 'none')
  await expect(scroller).toHaveCSS('mask-image', /linear-gradient/)
  expect(await aligned()).toBeCloseTo(height)
  const headingY = (await header.boundingBox())!.y
  const buttonY = (await details.boundingBox())!.y

  await scroller.hover()
  await page.mouse.wheel(0, 65)
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await expect(scroller).toHaveCSS('mask-image', /linear-gradient/)
  expect((await header.boundingBox())!.y).toBe(headingY)
  expect((await details.boundingBox())!.y).toBe(buttonY)
  const output = process.env.NUVYN_HOME_EXPENSES_SCREENSHOTS
  if (output) await page.screenshot({ path: `${output}/expense-fade-light.png` })

  await scroller.focus()
  await page.keyboard.press('End')
  await expect(scroller).toHaveCSS('mask-image', 'none')
  await expect.poll(() => rows.last().evaluate(row => {
    const viewport = row.closest('.composition-scroll')!
    const bounds = viewport.getBoundingClientRect()
    const last = row.getBoundingClientRect()
    return last.top >= bounds.top && last.bottom <= bounds.bottom - 7
  })).toBe(true)
  expect(await aligned()).toBeCloseTo(height)

  await page.setViewportSize({ width: 1024, height: 820 })
  if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await scroller.scrollIntoViewIfNeeded()
  await scroller.evaluate(el => { el.scrollTop = 0 })
  await expect(scroller).toHaveCSS('mask-image', /linear-gradient/)
  await aligned()
  if (output) await page.screenshot({ path: `${output}/expense-fade-dark.png` })
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(scroller).toHaveCSS('mask-image', 'none')
  if (output) await page.screenshot({ path: `${output}/expense-end-dark.png` })
})

test.describe('Touch Home', () => {
  test.use({ hasTouch: true, viewport: { width: 430, height: 932 } })

  test('tapping expense and budget actions leaves no tooltip over the dialog', async ({ page, period }) => {
    await page.clock.install()
    await page.goto('/')
    for (const name of ['周期支出明细', '预算设置']) {
      await page.getByRole('button', { name, exact: true }).tap()
      const dialog = page.getByRole('dialog', { name, exact: true })
      await expect(dialog).toBeVisible()
      // A tap can synthesize mouseenter without a matching mouseleave.
      await page.clock.runFor(500)
      await expect(page.locator('.n-tooltip').filter({ hasText: name })).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
    }
  })
})

test('Phone Home keeps the overview in one page with real budget and accessible expense dialogs', async ({ page, request, period }) => {
  const saved = await request.put('/api/ledger/budgets', { data: { kind: 'default', amountMinor: 300000 } })
  expect(saved.ok(), await saved.text()).toBe(true)
  await page.setViewportSize({ width: 430, height: 920 })
  await page.goto('/')
  const home = page.locator('.home-page')
  const upcoming = page.getByRole('region', { name: '即将发生', exact: true })
  const budget = page.getByRole('region', { name: '预算', exact: true })
  const expenses = page.getByRole('region', { name: '支出构成', exact: true })
  await expect(home.locator('.home-panel')).toHaveCount(3)
  await expect(budget.locator('.ring-label strong')).toContainText('%')
  const list = expenses.locator('.composition-scroll')
  await expect(list.locator('.composition-mobile-icon').first()).toBeVisible()
  const { categories } = await (await request.get(overviewPath)).json()
  expect(categories.length).toBeGreaterThan(5)
  await expect(list.locator('.composition-row')).toHaveCount(categories.length)
  await expect(expenses.getByRole('button', { name: '查看更多', exact: true })).toHaveCount(0)

  for (const width of [430, 320, 600]) {
    await page.setViewportSize({ width, height: 920 })
    for (const panel of [upcoming, budget, expenses]) {
      await expect(panel).toBeVisible()
    }
    const [a,b,c] = await Promise.all([upcoming.boundingBox(),budget.boundingBox(),expenses.boundingBox()])
    expect(a!.x).toBeCloseTo(b!.x)
    expect(a!.width).toBeCloseTo(c!.width)
    expect(a!.height).toBeLessThan(c!.height)
    expect(b!.y).toBeGreaterThanOrEqual(a!.y + a!.height)
    expect(c!.y).toBeGreaterThanOrEqual(b!.y + b!.height)
    await expect(list).toHaveCSS('overflow-y', 'auto')
    expect(await list.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  }

  await page.setViewportSize({ width: 430, height: 600 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await budget.getByRole('heading').hover()
  await page.mouse.wheel(0, 2000)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0)
  await expect(expenses.getByRole('heading')).toBeInViewport()
  const headerBefore = await expenses.getByRole('heading').boundingBox()
  const panelBefore = await expenses.boundingBox()
  const pageBefore = await page.evaluate(() => scrollY)
  await expect(list.locator('.composition-row')).toHaveCount(categories.length)
  await expect(expenses.getByRole('button', { name: '查看更多', exact: true })).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
  await list.hover()
  await page.mouse.wheel(0, 2000)
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await expect(list.locator('.composition-row').last()).toBeInViewport()
  expect(await page.evaluate(() => scrollY)).toBe(pageBefore)
  expect((await expenses.getByRole('heading').boundingBox())!.y).toBeCloseTo(headerBefore!.y)
  expect((await expenses.boundingBox())!.height).toBeCloseTo(panelBefore!.height)
  await list.locator('.composition-row').last().click()
  const detail = page.getByRole('dialog', { name: /支出明细$/ })
  await expect(detail).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()

  await budget.getByRole('button', { name: '预算设置' }).click()
  const settings = page.getByRole('dialog', { name: '预算设置', exact: true })
  await expect(settings).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(page).toHaveURL('/')

  await page.setViewportSize({ width: 430, height: 920 })
  const output = process.env.NUVYN_HOME_EXPENSES_SCREENSHOTS
  for (const theme of ['light','dark'] as const) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.evaluate(() => window.scrollTo(0,0))
    if (output) {
      await page.mouse.move(8, 45)
      await expect(page.getByRole('tooltip')).toHaveCount(0)
      await page.screenshot({ path: `${output}/mobile-budget-real-${theme}.png` })
    }
  }
})
