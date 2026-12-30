import { expect, test, type APIRequestContext } from './fixtures/auth'
import { createPeriodExpense, ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts, selectOptionContaining } from './helpers/ledger-live'
import { formatLedgerMoney } from '../src/features/ledger/money'

type LedgerCategory = {
  id: string
  archivedAt: number | null
}

async function ensureTransactionHistoryFixture(request: APIRequestContext, count = 1): Promise<void> {
  await ensureLedgerDashboardFixtures(request)

  const accounts = await getAccounts(request)
  const account = accounts.find((candidate) => candidate.archivedAt === null)
  expect(account).toBeTruthy()
  if (!account) throw new Error('No active Ledger account available for the responsive fixture')

  const categoriesResponse = await request.get('/api/ledger/categories?kind=expense&includeArchived=true')
  expect(categoriesResponse.status(), await categoriesResponse.text()).toBe(200)
  const categories = await categoriesResponse.json() as LedgerCategory[]
  let category = categories.find((candidate) => candidate.archivedAt === null)
  if (!category) {
    const createCategory = await request.post('/api/ledger/categories', {
      data: { kind: 'expense', name: `Responsive layout category-${Date.now()}` },
      headers: { 'Idempotency-Key': `responsive-layout-category-${Date.now()}` },
    })
    expect(createCategory.status(), await createCategory.text()).toBe(201)
    category = await createCategory.json() as LedgerCategory
  }
  expect(category).toBeTruthy()
  if (!category) throw new Error('No expense category available for the responsive fixture')

  const now = Date.now()
  for (let index = 0; index < count; index++) {
    const createTransaction = await request.post('/api/ledger/transactions', {
      data: {
        type: 'expense',
        amountMinor: 123,
        accountId: account.id,
        categoryId: category.id,
        occurredAt: now - index,
        payee: 'Responsive layout fixture',
        note: '',
      },
      headers: { 'Idempotency-Key': `responsive-layout-transaction-${now}-${index}` },
    })
    expect(createTransaction.status(), await createTransaction.text()).toBe(201)
  }
}

type LayoutMetrics = {
  cardHeight: number
  tableHeight: number
  bodyHeight: number
  paginationTop: number
  paginationBottom: number
  cardBottom: number
  tableBottom: number
}

async function readLayoutMetrics(page: import('@playwright/test').Page): Promise<LayoutMetrics> {
  return await page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('.ledger-transaction-history')
    const table = document.querySelector<HTMLElement>('.ledger-transaction-table')
    const body = document.querySelector<HTMLElement>('.ledger-transaction-table .n-data-table-base-table-body')
    const pagination = document.querySelector<HTMLElement>('.ledger-transaction-pagination')
    if (!card || !table || !body || !pagination) throw new Error('Transaction history layout nodes are missing')

    const cardBox = card.getBoundingClientRect()
    const tableBox = table.getBoundingClientRect()
    const bodyBox = body.getBoundingClientRect()
    const paginationBox = pagination.getBoundingClientRect()
    return {
      cardHeight: cardBox.height,
      tableHeight: tableBox.height,
      bodyHeight: bodyBox.height,
      paginationTop: paginationBox.top,
      paginationBottom: paginationBox.bottom,
      cardBottom: cardBox.bottom,
      tableBottom: tableBox.bottom,
    }
  })
}

type MobileLayoutMetrics = {
  bodyHeight: number
  rowBottom: number
  paginationTop: number
  rowHit: boolean
}

async function readMobileLayoutMetrics(page: import('@playwright/test').Page): Promise<MobileLayoutMetrics> {
  return await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>('[data-testid="ledger-compact-transaction-list"]')
    const row = document.querySelector<HTMLElement>('.ledger-transaction-row')
    const pagination = document.querySelector<HTMLElement>('.ledger-transaction-pagination')
    if (!body || !row || !pagination) throw new Error('Mobile transaction history layout nodes are missing')

    const bodyBox = body.getBoundingClientRect()
    const rowBox = row.getBoundingClientRect()
    const paginationBox = pagination.getBoundingClientRect()
    const hitX = Math.max(1, Math.min(window.innerWidth - 1, rowBox.left + Math.min(24, rowBox.width / 2)))
    const hitTarget = document.elementFromPoint(hitX, rowBox.top + rowBox.height / 2)
    return {
      bodyHeight: bodyBox.height,
      rowBottom: rowBox.bottom,
      paginationTop: paginationBox.top,
      rowHit: hitTarget?.closest('.ledger-transaction-row') === row,
    }
  })
}

test('phone transaction filters fit on one row', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await page.goto('/ledger/transactions')
  const filters = page.getByTestId('ledger-filters-form').getByRole('combobox')
  await expect(filters).toHaveCount(3)

  for (const width of [320, 390, 430, 600]) {
    await page.setViewportSize({ width, height: 844 })
    const bounds = await filters.evaluateAll((controls) => controls.map((control) => {
      const { left, top, right } = control.getBoundingClientRect()
      return { left, top, right }
    }))
    const [account, category, date] = bounds
    expect(category!.top).toBe(account!.top)
    expect(date!.top).toBe(account!.top)
    expect(account!.left).toBeGreaterThanOrEqual(0)
    expect(account!.right).toBeLessThan(category!.left)
    expect(category!.right).toBeLessThan(date!.left)
    expect(date!.right).toBeLessThanOrEqual(width)
  }

  await filters.nth(2).click()
  await page.getByRole('option', { name: '自定义' }).click()
  await expect(page.getByTestId('ledger-filter-from')).toBeVisible()
  await expect(page.getByTestId('ledger-filter-to')).toBeVisible()
})

test('Ledger account details fit recent transactions and large balances across viewports', async ({ page, request }) => {
  const { categoryId, currency } = await ensurePeriodNavigationFixtures(request)
  const key = `account-detail-layout-${Date.now()}`
  const accountResponse = await request.post('/api/ledger/accounts', {
    data: {
      name: 'Responsive account', type: 'bank', nature: 'asset', currency,
      openingDate: '2026-01-01', openingBalanceMinor: 123_456_789_012_345, note: '',
    },
    headers: { 'Idempotency-Key': key },
  })
  expect(accountResponse.status(), await accountResponse.text()).toBe(201)
  const { id } = await accountResponse.json() as { id: string }
  const payee = '长交易摘要用于检查窄屏上的标题、分类和金额是否正确排列'
  await createPeriodExpense(request, { accountId: id, categoryId, amountMinor: 1472,
    occurredAt: Date.now(), payee, key: `${key}-expense` })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/ledger/accounts')
  const filter = page.locator('.ledger-account-type-filter').first()
  const accountHeading = page.locator('.ledger-accounts-page h1')
  const selectOptions = page.locator('.n-base-select-option')
  await expect(filter).toHaveCSS('opacity', '0')
  await filter.hover()
  await expect(filter).toHaveCSS('opacity', '1')
  await filter.locator('.n-base-selection').click()
  await selectOptions.filter({ hasText: /^资产$/ }).click()
  await accountHeading.click()
  await expect(filter).toHaveCSS('opacity', '1')
  await expect(filter).toContainText('资产')
  await filter.locator('.n-base-selection').click()
  await selectOptions.filter({ hasText: /^全部$/ }).click()
  await accountHeading.click()
  await expect(filter).toHaveCSS('opacity', '0')

  await page.goto(`/ledger/accounts/${id}`)
  const trendRange = page.locator('.ledger-trend-range')
  const trendTrigger = trendRange.locator('[tabindex="0"]')
  await expect(trendRange).toHaveCSS('opacity', '0')
  await trendTrigger.focus()
  await expect(trendTrigger).toBeFocused()
  await expect(trendRange).toHaveCSS('opacity', '1')
  await trendTrigger.press('Enter')
  await selectOptions.filter({ hasText: /^近7天$/ }).click()
  await page.locator('.ledger-account-page h1').click()
  await expect(trendRange).toContainText('近7天')
  await expect(trendRange).toHaveCSS('opacity', '1')
  await expect(page.locator('.n-base-select-menu:visible')).toHaveCount(0)

  const row = page.getByRole('button', { name: `查看${payee}交易详情` })
  const recentTable = page.locator('.ledger-recent-table')
  const tableHead = recentTable.locator('.ledger-recent-table-head')
  const metricGrid = page.getByTestId('ledger-account-movement')
  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    for (const width of [1440, 768, 430, 320]) {
      await page.setViewportSize({ width, height: 900 })
      const compact = width <= 430
      if (compact) {
        await expect(tableHead).toBeHidden()
        await expect(row.locator('.ledger-recent-balance-label')).toBeVisible()
        await expect(metricGrid.locator('.ledger-metric-item')).toHaveCount(4)
        const cards = await metricGrid.locator('.ledger-metric-item').evaluateAll((items) =>
          items.map((item) => {
            const { x, y } = item.getBoundingClientRect()
            return { x, y }
          }),
        )
        expect(cards[0]!.y).toBe(cards[1]!.y)
        expect(cards[2]!.y).toBe(cards[3]!.y)
        expect(cards[2]!.y).toBeGreaterThan(cards[0]!.y)
        expect(cards[0]!.x).toBe(cards[2]!.x)
        expect(cards[1]!.x).toBe(cards[3]!.x)
      } else {
        await expect(tableHead).toBeVisible()
      }
      await expect(row.locator('.ledger-transaction-summary')).toHaveText(payee)
      for (const item of [row.locator('time'), row.locator('.ledger-transaction-badge'), row.locator('.ledger-recent-amount'), row.locator('.ledger-transaction-balance')]) {
        await expect(item).toBeVisible()
      }
      const overflow = await page.locator('.ledger-recent-table, .ledger-recent-row, .ledger-metric-item strong').evaluateAll((items) =>
        items.map((item) => item.scrollWidth - item.clientWidth),
      )
      expect(Math.max(...overflow), `${theme} at ${width}px`).toBeLessThanOrEqual(1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  }
  await row.press('Enter')
  await expect(page.getByTestId('ledger-transaction-detail-sheet')).toBeVisible()
})

test('account detail loads older transactions in place on desktop and phone', async ({ page, request }) => {
  const { categoryId, currency } = await ensurePeriodNavigationFixtures(request)
  const now = Date.now()
  const key = `account-detail-pagination-${now}`
  const openingBalanceMinor = 20_000
  const amountMinor = 123
  const accountResponse = await request.post('/api/ledger/accounts', {
    data: {
      name: 'Account history pagination', type: 'bank', nature: 'asset', currency,
      openingDate: '2026-01-01', openingBalanceMinor, note: '',
    },
    headers: { 'Idempotency-Key': key },
  })
  expect(accountResponse.status(), await accountResponse.text()).toBe(201)
  const { id } = await accountResponse.json() as { id: string }
  const count = 17
  for (let index = 1; index <= count; index++) {
    await createPeriodExpense(request, {
      accountId: id, categoryId, amountMinor, occurredAt: now - count + index,
      payee: `History ${index}`, key: `${key}-${index}`,
    })
  }

  const path = `/ledger/accounts/${id}`
  const more = page.getByRole('button', { name: '查看更多', exact: true })
  const rows = page.locator('.ledger-recent-row')
  const panel = page.locator('.ledger-recent-transactions')
  const viewport = panel.locator('.ledger-recent-viewport')
  for (const width of [1440, 430]) {
    await page.setViewportSize({ width, height: width === 430 ? 640 : 800 })
    await page.goto(path)
    await expect(rows).toHaveCount(5)
    if (width === 430) await page.evaluate(() => window.scrollTo(0, 100))
    await more.scrollIntoViewIfNeeded()
    const initialScroll = await page.evaluate(() => window.scrollY)
    const initialHeight = await panel.evaluate((element) => element.offsetHeight)
    if (width === 430) expect(initialScroll).toBeGreaterThan(0)
    const chart = await page.getByTestId('ledger-balance-trend-chart').elementHandle()
    await more.click()
    await expect(rows).toHaveCount(15)
    await expect.poll(() => panel.evaluate((element) => element.offsetHeight)).toBe(initialHeight)
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    expect(await page.evaluate(() => window.scrollY)).toBe(initialScroll)
    expect(await chart!.evaluate((element) => element.isConnected)).toBe(true)

    await more.click()
    await expect(rows).toHaveCount(count)
    await expect(more).toHaveCount(0)
    await expect.poll(() => panel.evaluate((element) => element.offsetHeight)).toBe(initialHeight)
    await expect(viewport).toHaveCSS('scrollbar-width', 'none')
    expect(await viewport.evaluate((element) => element.scrollHeight)).toBeGreaterThan(
      await viewport.evaluate((element) => element.clientHeight),
    )
    await viewport.hover()
    const scrollBeforeWheel = await page.evaluate(() => window.scrollY)
    const heading = panel.getByRole('heading', { name: '最近交易' })
    const headingTop = (await heading.boundingBox())!.y
    await page.mouse.wheel(0, 160)
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBeforeWheel)
    expect((await heading.boundingBox())!.y).toBe(headingTop)
    await viewport.press('End')
    await expect.poll(() => viewport.evaluate((element) =>
      element.scrollHeight - element.clientHeight - element.scrollTop,
    )).toBeLessThanOrEqual(1)
    await expect(rows.last()).toBeInViewport()
    await expect(page.locator('html')).toHaveCSS('scrollbar-width', 'none')
    await expect(rows.locator('.ledger-transaction-summary')).toHaveText(
      Array.from({ length: count }, (_, index) => `History ${count - index}`),
    )
    await expect(rows.locator('.ledger-transaction-balance')).toHaveText(
      Array.from({ length: count }, (_, index) => formatLedgerMoney(openingBalanceMinor - (count - index) * amountMinor, currency)),
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const overflow = await rows.evaluateAll((items) => Math.max(...items.map((item) => item.scrollWidth - item.clientWidth)))
    expect(overflow).toBeLessThanOrEqual(1)
  }
})

test('account balance trend ignores a delayed old range after editing a transaction at 430px', async ({ page, request }) => {
  const { categoryId, currency } = await ensurePeriodNavigationFixtures(request)
  const key = crypto.randomUUID()
  const newAccount = await request.post('/api/ledger/accounts', {
    data: { name: 'Trend refresh race', type: 'bank', nature: 'asset', currency, openingDate: '2026-01-01', openingBalanceMinor: 20_000, note: '' },
    headers: { 'Idempotency-Key': `trend-race-account-${key}` },
  })
  expect(newAccount.status(), await newAccount.text()).toBe(201)
  const { id: accountId } = await newAccount.json() as { id: string }
  const newTransaction = await request.post('/api/ledger/transactions', {
    data: { type: 'expense', accountId, categoryId, amountMinor: 123, occurredAt: Date.now(), payee: 'Trend refresh expense', note: '' },
    headers: { 'Idempotency-Key': `trend-race-expense-${key}` },
  })
  expect(newTransaction.status(), await newTransaction.text()).toBe(201)
  const { id: transactionId } = await newTransaction.json() as { id: string }

  const trendPath = `/api/ledger/accounts/${accountId}/balance-trend`
  const pagePath = `/api/ledger/accounts/${accountId}/transactions`
  const requests = { trend: [] as string[], history: [] as string[] }
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.pathname === trendPath) requests.trend.push(url.searchParams.get('range') ?? '')
    if (url.pathname === pagePath) requests.history.push(url.searchParams.get('limit') ?? '')
  })
  await page.addInitScript(() => {
    const original = window.fetch
    window.fetch = async (...args) => {
      const response = await original(...args)
      if (response.headers.get('x-e2e-obsolete-trend') === '1') {
        const read = response.json.bind(response)
        response.json = async () => {
          const value = await read()
          // A render frame follows the response's promise consumers and Vue's flush.
          requestAnimationFrame(() => { document.documentElement.dataset.e2eTrendConsumed = 'yes' })
          return value
        }
      }
      return response
    }
  })

  let releaseOld!: () => void
  let sawOld!: () => void
  const oldHeld = new Promise<void>((resolve) => { releaseOld = resolve })
  const oldStarted = new Promise<void>((resolve) => { sawOld = resolve })
  let rangeReads = 0
  await page.route(`**${trendPath}?*`, async (route) => {
    const range = Number(new URL(route.request().url()).searchParams.get('range'))
    if (range !== 90 || ++rangeReads !== 1) return route.continue()
    sawOld()
    await oldHeld
    await route.fulfill({
      headers: { 'x-e2e-obsolete-trend': '1' },
      json: { range, points: [{ date: '2026-10-01', timestamp: Date.UTC(2026, 9, 1), balanceMinor: null }] },
    })
  })

  await page.setViewportSize({ width: 430, height: 832 })
  const row = page.getByTestId(`ledger-account-recent-transaction-row-${transactionId}`)
  const detail = page.getByTestId('ledger-transaction-detail-sheet')
  const chart = page.getByTestId('ledger-balance-trend-chart').locator('canvas')
  const runningBalance = row.locator('.ledger-transaction-balance')
  const balance = (minor: number) => formatLedgerMoney(minor, currency)
  try {
    await page.goto(`/ledger/accounts/${accountId}`)
    await expect(chart).toBeVisible()
    await expect(runningBalance).toHaveText(balance(19_877))
    const trendCard = page.locator('.ledger-balance-trend')
    await trendCard.hover()
    await trendCard.locator('[aria-label="趋势时间范围"] [tabindex="0"]').click()
    await page.locator('.n-base-select-menu').getByText('近3个月', { exact: true }).click()
    await oldStarted

    await row.click()
    await detail.getByRole('button', { name: '编辑交易' }).click()
    const form = detail.getByTestId('ledger-transaction-edit-form')
    await form.locator('input[name="amount"]').fill('4.13')
    await form.getByRole('button', { name: '保存', exact: true }).click()
    await expect(runningBalance).toHaveText(balance(19_587))
    await expect(chart).toBeVisible()
    expect(requests).toEqual({ trend: ['30', '90', '90'], history: ['5', '5'] })
    const liveChart = await chart.elementHandle()
    releaseOld()
    await expect(page.locator('html')).toHaveAttribute('data-e2e-trend-consumed', 'yes')
    await expect(chart).toBeVisible()
    expect(await liveChart!.evaluate((element) => element.isConnected)).toBe(true)
    await expect(page.locator('.ledger-trend-empty')).toHaveCount(0)
    await expect(runningBalance).toHaveText(balance(19_587))

    await detail.getByRole('button', { name: '删除记录', exact: true }).click()
    await page.getByRole('dialog', { name: '删除这笔交易？' }).getByRole('button', { name: '删除记录', exact: true }).click()
    await expect(row).toHaveCount(0)
    await expect(detail).not.toBeVisible()
    await expect(chart).toBeVisible()
    await expect(page.getByTestId('ledger-account-movement').locator('.is-balance')).toContainText(balance(20_000))
    expect(requests).toEqual({ trend: ['30', '90', '90', '90'], history: ['5', '5', '5'] })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(431)
  } finally {
    releaseOld()
  }
})

test('custom transaction date filters keep a calendar-only control across viewports', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/ledger/transactions?from=2026-01-01&to=2026-11-01')
  await page.evaluate(() => localStorage.setItem('nuvyn.theme', 'light'))
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  const fromPicker = page.getByTestId('ledger-filter-from')
  const toPicker = page.getByTestId('ledger-filter-to')
  const fromInput = fromPicker.locator('input')
  const toInput = toPicker.locator('input')
  const fromControl = page.locator('.ledger-date-picker-control').filter({ has: fromPicker })
  const fromCalendar = page.getByRole('button', { name: '选择从日期' })
  const toCalendar = page.getByRole('button', { name: '选择到日期' })
  const datePickers = [fromPicker, toPicker]
  const dateValues = ['2026-01-01', '2026-11-01']
  const assertQuerySummary = async (response: import('@playwright/test').Response) => {
    expect(response.status()).toBe(200)
    const result = await response.json() as {
      page?: { incomeMinor?: number; expenseMinor?: number; repaymentMinor?: number }
    }
    const summary = result.page
    expect(summary).toEqual(expect.objectContaining({
      incomeMinor: expect.any(Number),
      expenseMinor: expect.any(Number),
      repaymentMinor: expect.any(Number),
    }))
    const formatCurrency = (minor: number) => `¥${new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(minor / 100)}`
    const uiSummary = page.locator('.ledger-history-summary')
    const compact = await page.evaluate(() => window.innerWidth <= 720)
    for (const [selector, key] of [
      ['.is-income', 'incomeMinor'],
      ['.is-expense', 'expenseMinor'],
      ['.is-repayment', 'repaymentMinor'],
    ] as const) {
      const amount = formatCurrency(summary![key]!)
      const value = uiSummary.locator(selector)
      if (compact) await expect(value.locator('[role="button"]')).toHaveAttribute('aria-label', `金额 ${amount}`)
      else await expect(value).toHaveText(amount)
    }
  }
  const readControlPositions = (picker: import('@playwright/test').Locator) => picker.evaluate((element) => {
    const input = element.querySelector<HTMLElement>('input')
    const calendar = element.parentElement?.querySelector<HTMLElement>('.ledger-date-picker-action')
    if (!input || !calendar) throw new Error('Date picker layout nodes are missing')
    const inputRect = input.getBoundingClientRect()
    const calendarRect = calendar.getBoundingClientRect()
    return {
      input: [inputRect.left, inputRect.top, inputRect.width, inputRect.height, getComputedStyle(input).paddingRight],
      calendar: [calendarRect.left, calendarRect.top, calendarRect.width, calendarRect.height],
    }
  })
  const readDateTextLayout = (picker: import('@playwright/test').Locator) => picker.evaluate((element) => {
    const input = element.querySelector<HTMLInputElement>('input')
    const icon = element.parentElement?.querySelector<SVGElement>('.ledger-date-picker-action svg')
    if (!input || !icon) throw new Error('Date input text measurement nodes are missing')
    const style = getComputedStyle(input)
    const context = document.createElement('canvas').getContext('2d')!
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const textWidth = context.measureText(input.value).width
      + (style.letterSpacing === 'normal' ? 0 : Number.parseFloat(style.letterSpacing)) * Math.max(input.value.length - 1, 0)
    const inputRect = input.getBoundingClientRect()
    const iconRect = icon.getBoundingClientRect()
    const borderLeft = Number.parseFloat(style.borderLeftWidth)
    const borderRight = Number.parseFloat(style.borderRightWidth)
    const paddingLeft = Number.parseFloat(style.paddingLeft)
    const paddingRight = Number.parseFloat(style.paddingRight)
    const textLeft = inputRect.left + borderLeft + paddingLeft
    return {
      value: input.value,
      fontSize: style.fontSize,
      textWidth,
      availableTextWidth: input.clientWidth - paddingLeft - paddingRight,
      textToContentEndGap: inputRect.right - borderRight - paddingRight - (textLeft + textWidth),
      textToIconGap: iconRect.left - (textLeft + textWidth),
      iconWidth: iconRect.width,
      inputWidth: inputRect.width,
      paddingRight: style.paddingRight,
    }
  })

  const assertDateTextFits = async (width: number) => {
    await expect(page.locator('.ledger-header-date-range')).toBeVisible()
    for (const [index, picker] of datePickers.entries()) {
      const input = picker.locator('input')
      await expect(input).toHaveValue(dateValues[index]!)
      await expect(picker.locator('xpath=..').locator('.ledger-date-picker-action')).toHaveCount(1)
      await expect(picker.locator('.n-date-picker-icon')).toBeHidden()
      const layout = await readDateTextLayout(picker)
      const field = index === 0 ? 'start date' : 'end date'
      const diagnostic = `viewport=${width}px, field=${field}, inputWidth=${layout.inputWidth}px, textWidth=${layout.textWidth}px, availableTextWidth=${layout.availableTextWidth}px, paddingRight=${layout.paddingRight}, iconWidth=${layout.iconWidth}px`
      expect(layout.fontSize).toBe('14px')
      expect(layout.paddingRight).toBe('24px')
      expect(layout.textWidth + 4, diagnostic).toBeLessThanOrEqual(layout.availableTextWidth)
      expect(layout.textToContentEndGap, `${diagnostic}, textToContentEndGap=${layout.textToContentEndGap}px`)
        .toBeGreaterThanOrEqual(4)
      expect(layout.textToIconGap, `${diagnostic}, textToIconGap=${layout.textToIconGap}px`)
        .toBeGreaterThanOrEqual(4)
      expect(layout.iconWidth).toBe(16)
      expect(layout.inputWidth).toBeGreaterThan(0)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1)
  }

  await expect(fromInput).toHaveValue('2026-01-01')
  await expect(toInput).toHaveValue('2026-11-01')
  for (const width of [1440, 1280, 1024, 768, 430, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(fromPicker).toBeVisible()
    await expect(toPicker).toBeVisible()
    await expect(fromInput).toHaveValue('2026-01-01')
    await expect(toInput).toHaveValue('2026-11-01')
    await expect(page.getByRole('button', { name: '清除从日期' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '清除到日期' })).toHaveCount(0)
    await expect(fromCalendar).toBeVisible()
    await expect(toCalendar).toBeVisible()
    const fromPositions = await readControlPositions(fromPicker)
    const toPositions = await readControlPositions(toPicker)
    expect(fromPositions.input[4]).toBe('24px')
    expect(toPositions.input[4]).toBe('24px')
    const [fromBox, toBox, separatorBox] = await Promise.all([
      fromInput.boundingBox(),
      toInput.boundingBox(),
      page.locator('.ledger-header-date-range > span').boundingBox(),
    ])
    if (!fromBox || !toBox || !separatorBox) throw new Error('Custom date range layout nodes are not measurable')
    expect(Math.abs(fromBox.width - toBox.width)).toBeLessThanOrEqual(1)
    const separatorCenter = separatorBox.y + separatorBox.height / 2
    expect(Math.abs(separatorCenter - (fromBox.y + fromBox.height / 2))).toBeLessThanOrEqual(2)
    expect(Math.abs(separatorCenter - (toBox.y + toBox.height / 2))).toBeLessThanOrEqual(2)
    await assertDateTextFits(width)

    await fromControl.hover()
    expect(await readControlPositions(fromPicker)).toEqual(fromPositions)
    expect(await readControlPositions(toPicker)).toEqual(toPositions)
    await fromInput.focus()
    await page.keyboard.press('Tab')
    await expect(fromCalendar).toBeFocused()
    expect(await readControlPositions(fromPicker)).toEqual(fromPositions)
    expect(await readControlPositions(toPicker)).toEqual(toPositions)
    await expect(page.locator('.n-date-panel:visible')).toHaveCount(0)
    await assertDateTextFits(width)

    if (width !== 1440) {
      const reloadWithDates = page.goto('/ledger/transactions?from=2026-01-01&to=2026-11-01')
      await reloadWithDates
      await expect(fromInput).toHaveValue('2026-01-01')
      await expect(toInput).toHaveValue('2026-11-01')
    }
  }

  await page.goto('/ledger/transactions?from=2026-01-01&to=2026-11-01')
  await expect(fromInput).toHaveValue('2026-01-01')
  await expect(toInput).toHaveValue('2026-11-01')
  await page.locator('.theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(fromInput).toHaveValue('2026-01-01')
  await expect(toInput).toHaveValue('2026-11-01')
  await expect(page.getByRole('button', { name: '清除从日期' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '清除到日期' })).toHaveCount(0)
  await expect(fromInput).not.toHaveAttribute('readonly', '')
  for (const width of [1440, 1280, 1024, 768, 430, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(fromPicker).toBeVisible()
    await expect(toPicker).toBeVisible()
    await assertDateTextFits(width)
  }

  await fromCalendar.click()
  await expect(page.locator('.n-date-panel:visible')).toBeVisible()
  await page.locator('.ledger-transactions-header h1').click()
  await expect(page.locator('.n-date-panel:visible')).toHaveCount(0)

  const manuallyEdited = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && url.searchParams.has('from')
      && url.searchParams.has('to')
  })
  await fromInput.fill('2026-02-01')
  await page.keyboard.press('Tab')
  await assertQuerySummary(await manuallyEdited)
  await expect(fromInput).toHaveValue('2026-02-01')

  const manuallyCleared = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && !url.searchParams.has('from')
      && url.searchParams.has('to')
  })
  await fromInput.fill('')
  await page.keyboard.press('Tab')
  await assertQuerySummary(await manuallyCleared)
  await expect(fromInput).toHaveValue('')

  const restoredStartDate = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && url.searchParams.has('from')
      && url.searchParams.has('to')
  })
  await fromInput.fill('2026-01-01')
  await page.keyboard.press('Tab')
  await assertQuerySummary(await restoredStartDate)
  await expect(fromInput).toHaveValue('2026-01-01')

  const manuallyClearedEnd = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && url.searchParams.has('from')
      && !url.searchParams.has('to')
  })
  await toInput.fill('')
  await page.keyboard.press('Tab')
  await assertQuerySummary(await manuallyClearedEnd)
  await expect(toInput).toHaveValue('')

  const restoredEndDate = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && url.searchParams.has('from')
      && url.searchParams.has('to')
  })
  await toInput.fill('2026-11-01')
  await page.keyboard.press('Tab')
  await assertQuerySummary(await restoredEndDate)
  await expect(toInput).toHaveValue('2026-11-01')

  const allCleared = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && !url.searchParams.has('from')
      && !url.searchParams.has('to')
  })
  await selectOptionContaining(page, '日期', '全部')
  await assertQuerySummary(await allCleared)
  await expect(fromInput).toHaveValue('')
  await expect(toInput).toHaveValue('')
  await expect(page.locator('.ledger-header-date-range')).toBeHidden()
})

test('transaction table grows with desktop viewport height and keeps pagination at the card bottom', async ({ page, request }) => {
  await ensureTransactionHistoryFixture(request)

  const viewports = [
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ]
  const metrics: LayoutMetrics[] = []

  for (const viewport of viewports) {
    await page.setViewportSize(viewport)
    await page.goto('/ledger/transactions')
    await expect(page.getByTestId('ledger-transaction-list')).toBeVisible()
    metrics.push(await readLayoutMetrics(page))
  }

  for (const layout of metrics) {
    expect(layout.bodyHeight).toBeGreaterThan(0)
    expect(Math.abs(layout.paginationBottom - layout.cardBottom)).toBeLessThanOrEqual(2)
    expect(layout.tableBottom).toBeLessThanOrEqual(layout.paginationTop + 2)
  }

  expect(metrics[1]!.tableHeight).toBeGreaterThan(metrics[0]!.tableHeight + 200)
  expect(metrics[2]!.tableHeight).toBeGreaterThan(metrics[1]!.tableHeight + 200)
  expect(metrics[1]!.bodyHeight).toBeGreaterThan(metrics[0]!.bodyHeight + 200)
  expect(metrics[2]!.bodyHeight).toBeGreaterThan(metrics[1]!.bodyHeight + 200)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/ledger/transactions')
  await expect(page.getByTestId('ledger-compact-transaction-list')).toBeVisible()
  await expect(page.getByTestId('ledger-transaction-list')).toHaveCount(0)
  const mobileRow = page.locator('.ledger-transaction-row').first()
  await expect(mobileRow).toBeVisible()
  await expect(mobileRow.locator('.ledger-transaction-amount')).toHaveText('-¥1.23')
  await mobileRow.scrollIntoViewIfNeeded()
  const mobileLayout = await readMobileLayoutMetrics(page)

  expect(mobileLayout.bodyHeight).toBeGreaterThan(0)
  expect(mobileLayout.rowBottom).toBeLessThanOrEqual(mobileLayout.paginationTop + 1)
  expect(mobileLayout.rowHit).toBe(true)

  await mobileRow.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByTestId('ledger-transaction-detail-sheet')).toBeVisible()
})

test('transaction page-size selection shows the full label across viewports', async ({ page, request }) => {
  await ensureTransactionHistoryFixture(request)
  await page.setViewportSize({ width: 1920, height: 908 })
  await page.goto('/ledger/transactions')

  const picker = page.locator('.ledger-transaction-pagination .n-select')
  const label = picker.locator('.n-base-selection-input__content')
  await expect(label).toHaveText('25 / 页')
  await picker.click()
  await page.getByText('100 / 页', { exact: true }).click()
  await expect(label).toHaveText('100 / 页')

  for (const width of [1920, 768, 430, 320]) {
    await page.setViewportSize({ width, height: 908 })
    await expect.poll(() => label.evaluate((el) => {
      const bounds = el.getBoundingClientRect()
      return el.scrollWidth <= el.clientWidth && bounds.left >= 0 && bounds.right <= window.innerWidth
    }), { message: `The full page-size label fits at ${width}px` }).toBe(true)
    if (width <= 600) {
      await expect(page.locator('.ledger-mobile-pagination-size')).toBeVisible()
      await expect.poll(() => page.locator('.ledger-transaction-pagination').evaluate(footer => {
        const meta = footer.querySelector('.ledger-pagination-summary')!.getBoundingClientRect()
        const size = footer.querySelector('.ledger-mobile-pagination-size')!.getBoundingClientRect()
        const pages = footer.querySelector('.ledger-mobile-page-navigation')!.getBoundingClientRect()
        const outer = footer.getBoundingClientRect()
        return {
          sameRow: Math.abs(meta.top + meta.height / 2 - size.top - size.height / 2) <= 1
            && Math.abs(pages.top + pages.height / 2 - size.top - size.height / 2) <= 1,
          noOverlap: meta.right <= pages.left && pages.right <= size.left,
          inside: meta.left >= outer.left && size.right <= outer.right,
        }
      })).toEqual({ sameRow: true, noOverlap: true, inside: true })
    } else {
      await expect(page.locator('.ledger-mobile-pagination-size')).toHaveCount(0)
      await expect(page.locator('.ledger-pagination-controls .n-select')).toBeVisible()
    }
  }
})

test('desktop transaction table has no horizontal scroll and keeps the original row spacing', async ({ page, request }) => {
  await ensureTransactionHistoryFixture(request, 25)
  for (const width of [1200, 1280, 1440, 1920, 2560]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/ledger/transactions')
    const table = page.getByTestId('ledger-transaction-list')
    await expect(table.locator('.ledger-transaction-row').first()).toBeVisible()

    const layout = await table.evaluate((root) => {
      const header = root.querySelector<HTMLElement>('.n-data-table-base-table-header')!
      const headerTable = header.querySelector<HTMLTableElement>('table')!
      const scroller = root.querySelector<HTMLElement>('.n-data-table-base-table-body .n-scrollbar-container')!
      const content = scroller.querySelector<HTMLElement>('.n-scrollbar-content')!
      const firstRow = scroller.querySelector<HTMLElement>('.ledger-transaction-row')!
      const columns = Array.from(headerTable.querySelectorAll('th'))
      const cells = Array.from(firstRow.querySelectorAll('td'))
      const spacing = () => ({
        headerTop: header.getBoundingClientRect().top - root.getBoundingClientRect().top,
        headerHeight: header.getBoundingClientRect().height,
        rowTop: firstRow.getBoundingClientRect().top - header.getBoundingClientRect().bottom,
        rowHeight: firstRow.getBoundingClientRect().height,
      })
      const current = spacing()
      scroller.scrollLeft = 100
      const overflow = Math.max(header.scrollWidth - header.clientWidth, scroller.scrollWidth - scroller.clientWidth)
      const scrollLeft = scroller.scrollLeft
      const aligned = columns.every((column, index) => {
        const head = column.getBoundingClientRect()
        const cell = cells[index]!.getBoundingClientRect()
        return Math.abs(head.left - cell.left) <= 1 && Math.abs(head.right - cell.right) <= 1
      })
      const amountRight = cells.at(-1)!.getBoundingClientRect().right
      const clipRight = scroller.getBoundingClientRect().right

      // Naive UI applied the former scroll-x value to these two elements.
      headerTable.style.minWidth = '1190px'
      content.style.minWidth = '1190px'
      const original = spacing()
      headerTable.style.minWidth = '100%'
      content.style.minWidth = '100%'
      const pagination = root.parentElement!.querySelector('.ledger-transaction-pagination')!
      const paginationTop = pagination.getBoundingClientRect().top
      scroller.scrollTop = scroller.scrollHeight
      const scrollTop = scroller.scrollTop
      const paginationStayedPut = pagination.getBoundingClientRect().top === paginationTop
      return { current, original, overflow, scrollLeft, aligned, amountRight, clipRight, scrollTop, paginationStayedPut }
    })
    expect(layout.overflow, `${width}px`).toBeLessThanOrEqual(1)
    expect(layout.scrollLeft, `${width}px`).toBe(0)
    expect(layout.aligned, `${width}px`).toBe(true)
    expect(layout.amountRight, `${width}px`).toBeLessThanOrEqual(layout.clipRight + 1)
    expect(layout.current, `${width}px`).toEqual(layout.original)
    expect(layout.scrollTop, `${width}px`).toBeGreaterThan(0)
    expect(layout.paginationStayedPut, `${width}px`).toBe(true)
  }
})
