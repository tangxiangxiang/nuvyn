import { expect, test } from './fixtures/auth'
import { currencyExponentFor } from '../shared/ledgerCurrency'
import type { LedgerAccountTransactionsDto, LedgerTransactionDto, LedgerTransactionPageDto } from '../shared/ledgerProtocol'
import { calendarVisibleDates } from '../src/components/calendar/calendarAdapter'
import { formatLedgerCalendarAmountCandidates, formatLedgerMoney } from '../src/features/ledger/money'
import { ledgerPresentationOutflowMinor } from '../src/features/ledger/presentation'
import {
  ensureLedgerDashboardFixtures,
  ensurePeriodNavigationFixtures,
  createPeriodExpense,
  getAccounts,
  getTransactions,
  selectOptionContaining,
} from './helpers/ledger-live'

type Viewport = {
  width: number
  height: number
}

type Box = {
  top: number
  bottom: number
  left: number
  right: number
  height: number
}

type AccountLayoutMetrics = {
  page: Box
  sections: Box
  cards: Array<Box & { content: Box | null }>
  lists: Array<Box & { clientHeight: number; scrollHeight: number; overflowY: string }>
  documentScrollHeight: number
}

type AccountRowPresentation = {
  flexDirection: string
  alignItems: string
  minHeight: string
  nameFlexGrow: string
  amountFlexShrink: string
  amountWhiteSpace: string
  amountInsideRow: boolean
  nameBeforeAmount: boolean
}

type SortableHeaderMetrics = {
  textLeft: number
  textRight: number
  textTop: number
  textBottom: number
  sorterLeft: number
  sorterRight: number
  sorterTop: number
  sorterBottom: number
  headerLeft: number
  headerRight: number
  paddingLeft: number
  paddingRight: number
}

async function readSortableHeaderMetrics(
  page: import('@playwright/test').Page,
  columnClass: string,
): Promise<SortableHeaderMetrics> {
  return await page.locator(`.ledger-transaction-table .n-data-table-th.${columnClass}`).evaluate((header) => {
    const title = header.querySelector<HTMLElement>('.n-data-table-th__title')
    const sorter = header.querySelector<HTMLElement>('.n-data-table-sorter')
    if (!title || !sorter) throw new Error('Sortable transaction header is missing its title or sorter')

    const range = document.createRange()
    range.selectNodeContents(title)
    const textRect = range.getBoundingClientRect()
    const sorterRect = sorter.getBoundingClientRect()
    const headerRect = header.getBoundingClientRect()
    const headerStyle = getComputedStyle(header)
    return {
      textLeft: textRect.left,
      textRight: textRect.right,
      textTop: textRect.top,
      textBottom: textRect.bottom,
      sorterLeft: sorterRect.left,
      sorterRight: sorterRect.right,
      sorterTop: sorterRect.top,
      sorterBottom: sorterRect.bottom,
      headerLeft: headerRect.left,
      headerRight: headerRect.right,
      paddingLeft: Number.parseFloat(headerStyle.paddingLeft),
      paddingRight: Number.parseFloat(headerStyle.paddingRight),
    }
  })
}

async function readAccountLayoutMetrics(page: import('@playwright/test').Page): Promise<AccountLayoutMetrics> {
  return await page.evaluate(() => {
    function box(element: Element): Box {
      const rect = element.getBoundingClientRect()
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        height: rect.height,
      }
    }

    const pageElement = document.querySelector<HTMLElement>('[data-testid="ledger-accounts-page"]')
    const sections = document.querySelector<HTMLElement>('.ledger-account-sections')
    const cards = [...document.querySelectorAll<HTMLElement>('.ledger-account-section')]
    const lists = [...document.querySelectorAll<HTMLElement>('.ledger-account-list')]
    if (!pageElement || !sections || cards.length !== 2) throw new Error('Accounts layout nodes are missing')

    return {
      page: box(pageElement),
      sections: box(sections),
      cards: cards.map((card) => ({
        ...box(card),
        content: (() => {
          const content = card.querySelector<HTMLElement>('.ledger-account-list, .ledger-inline-empty, .ledger-archived-empty')
          return content ? box(content) : null
        })(),
      })),
      lists: lists.map((list) => ({
        ...box(list),
        clientHeight: list.clientHeight,
        scrollHeight: list.scrollHeight,
        overflowY: getComputedStyle(list).overflowY,
      })),
      documentScrollHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
    }
  })
}

async function readAccountRowPresentation(page: import('@playwright/test').Page): Promise<AccountRowPresentation[]> {
  return await page.locator('.ledger-account-list .ledger-account-row').evaluateAll((rows) => rows.map((row) => {
    const name = row.querySelector<HTMLElement>('.ledger-account-name')
    const amount = row.querySelector<HTMLElement>('.ledger-account-balance')
    if (!name || !amount) throw new Error('Account row contents are missing')

    const rowRect = row.getBoundingClientRect()
    const nameRect = name.getBoundingClientRect()
    const amountRect = amount.getBoundingClientRect()
    const rowStyle = getComputedStyle(row)

    return {
      flexDirection: rowStyle.flexDirection,
      alignItems: rowStyle.alignItems,
      minHeight: rowStyle.minHeight,
      nameFlexGrow: getComputedStyle(name).flexGrow,
      amountFlexShrink: getComputedStyle(amount).flexShrink,
      amountWhiteSpace: getComputedStyle(amount).whiteSpace,
      amountInsideRow: amountRect.left >= rowRect.left && amountRect.right <= rowRect.right,
      nameBeforeAmount: nameRect.right <= amountRect.left,
    }
  }))
}

function assertDesktopContainment(metrics: AccountLayoutMetrics, viewport: Viewport): void {
  const tolerance = 2
  expect(metrics.page.bottom, `${viewport.width}x${viewport.height} page containment`).toBeLessThanOrEqual(viewport.height + tolerance)
  expect(metrics.sections.bottom, `${viewport.width}x${viewport.height} sections containment`).toBeLessThanOrEqual(metrics.page.bottom + tolerance)
  expect(metrics.cards).toHaveLength(2)

  for (const card of metrics.cards) {
    expect(card.height, `${viewport.width}x${viewport.height} card height`).toBeGreaterThan(0)
    expect(card.bottom, `${viewport.width}x${viewport.height} card containment`).toBeLessThanOrEqual(metrics.page.bottom + tolerance)
    expect(card.content, `${viewport.width}x${viewport.height} card content`).not.toBeNull()
    if (card.content) {
      expect(card.content.height, `${viewport.width}x${viewport.height} card content height`).toBeGreaterThan(0)
      expect(card.content.bottom, `${viewport.width}x${viewport.height} card content containment`).toBeLessThanOrEqual(card.bottom + tolerance)
    }
  }

  expect(metrics.lists.length, `${viewport.width}x${viewport.height} account list count`).toBeGreaterThanOrEqual(1)
  for (const list of metrics.lists) {
    expect(list.clientHeight, `${viewport.width}x${viewport.height} list client height`).toBeGreaterThan(0)
    expect(list.overflowY, `${viewport.width}x${viewport.height} list scrolling`).toBe('auto')
  }
  expect(metrics.documentScrollHeight, `${viewport.width}x${viewport.height} document containment`).toBeLessThanOrEqual(viewport.height + tolerance)
}

test('mobile overview uses compact metric and cashflow summaries without changing tablet or desktop layouts', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await page.goto('/ledger')
  const cards = page.locator('.ledger-metric-card')
  await expect(cards).toHaveCount(3)

  for (const width of [640, 768, 960]) {
    await page.setViewportSize({ width, height: 900 })
    const measurements = await cards.evaluateAll((elements, amounts) => elements.map((card, index) => {
      const amount = card.querySelector('.n-statistic-value__content')!
      amount.textContent = amounts[index]!
      const range = document.createRange()
      range.selectNodeContents(amount)
      const text = range.getBoundingClientRect()
      const bounds = card.getBoundingClientRect()
      const layout = card.querySelector<HTMLElement>('.ledger-metric-layout')!
      const icon = card.querySelector<HTMLElement>('.ledger-metric-icon')!
      const layoutStyle = getComputedStyle(layout)
      const iconStyle = getComputedStyle(icon)
      return {
        top: bounds.top,
        left: text.left - bounds.left,
        right: bounds.right - text.right,
        textHeight: text.height,
        layoutPadding: layoutStyle.padding,
        iconWidth: iconStyle.width,
        iconHeight: iconStyle.height,
      }
    }), ['410,520.90', '227,119.00', '183,401.90'])
    expect(Math.max(...measurements.map((measurement) => measurement.top))
      - Math.min(...measurements.map((measurement) => measurement.top))).toBeLessThan(1)
    for (const measurement of measurements) {
      expect(measurement.left).toBeGreaterThan(0)
      expect(measurement.right).toBeGreaterThan(0)
      expect(measurement.textHeight).toBeLessThan(32)
      expect(measurement.layoutPadding).toBe('16px')
      expect(measurement.iconWidth).toBe('28px')
      expect(measurement.iconHeight).toBe('28px')
    }
  }

  for (const width of [320, 360, 375, 376, 390, 430, 600]) {
    await page.setViewportSize({ width, height: 900 })

    const metricLayout = await page.locator('.ledger-metric-grid').evaluate((grid) => ({
      columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      rowGap: getComputedStyle(grid).rowGap,
      borderRadius: getComputedStyle(grid).borderRadius,
      cards: Array.from(grid.children).map((card) => ({
        height: card.getBoundingClientRect().height,
        layout: (() => {
          const element = card.querySelector<HTMLElement>('.ledger-metric-layout')!
          const icon = card.querySelector<HTMLElement>('.ledger-metric-icon')!
          const statistic = card.querySelector<HTMLElement>('.n-statistic')!
          return {
            height: element.getBoundingClientRect().height,
            padding: getComputedStyle(element).padding,
            iconWidth: getComputedStyle(icon).width,
            iconHeight: getComputedStyle(icon).height,
            statisticDisplay: getComputedStyle(statistic).display,
          }
        })(),
      })),
    }))
    expect(metricLayout.columns).toBe(1)
    expect(metricLayout.rowGap).toBe('0px')
    expect(metricLayout.borderRadius).toBe('12px')
    expect(metricLayout.cards).toHaveLength(3)
    for (const card of metricLayout.cards) {
      expect(card.height).toBeGreaterThanOrEqual(52)
      expect(card.height).toBeLessThanOrEqual(54)
      expect(card.layout.height).toBeGreaterThanOrEqual(52)
      expect(card.layout.padding).toBe('7px 12px')
      expect(card.layout.iconWidth).toBe('28px')
      expect(card.layout.iconHeight).toBe('28px')
      expect(card.layout.statisticDisplay).toBe('flex')
    }

    const cashflowLayout = await page.getByTestId('ledger-dashboard-cashflow').evaluate((grid) => {
      const children = Array.from(grid.children).map((element) => {
        const rect = element.getBoundingClientRect()
        return {
          top: rect.top, left: rect.left, height: rect.height,
          boxSizing: getComputedStyle(element).boxSizing,
        }
      })
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        children,
      }
    })
    expect(cashflowLayout.columns).toBe(2)
    expect(cashflowLayout.children).toHaveLength(4)
    expect(Math.abs(cashflowLayout.children[0]!.top - cashflowLayout.children[1]!.top)).toBeLessThan(1)
    expect(Math.abs(cashflowLayout.children[2]!.top - cashflowLayout.children[3]!.top)).toBeLessThan(1)
    expect(cashflowLayout.children[2]!.top).toBeGreaterThan(cashflowLayout.children[0]!.top)
    for (const child of cashflowLayout.children) {
      expect(child.boxSizing).toBe('border-box')
      expect(child.height).toBeLessThanOrEqual(68)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  const desktopMeasurements = await cards.evaluateAll((elements) => elements.map((card) => {
    const layout = card.querySelector<HTMLElement>('.ledger-metric-layout')!
    const icon = card.querySelector<HTMLElement>('.ledger-metric-icon')!
    return {
      layoutPadding: getComputedStyle(layout).padding,
      iconWidth: getComputedStyle(icon).width,
      iconHeight: getComputedStyle(icon).height,
    }
  }))
  for (const measurement of desktopMeasurements) {
    expect(measurement.layoutPadding).toBe('10px 16px')
    expect(measurement.iconWidth).toBe('40px')
    expect(measurement.iconHeight).toBe('40px')
  }
})

test('Accounts cards and lists use the desktop workspace height without mobile regression', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const headingStyle = (element: Element) => {
    const { fontSize, fontWeight, letterSpacing, color } = getComputedStyle(element)
    return { fontSize, fontWeight, letterSpacing, color }
  }
  await page.goto('/ledger')
  const sectionTypography = await page.locator('#ledger-dashboard-accounts-title').evaluate(headingStyle)

  const desktopViewports: Viewport[] = [
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ]
  const desktopMetrics: AccountLayoutMetrics[] = []

  for (const viewport of desktopViewports) {
    await page.setViewportSize(viewport)
    await page.goto('/ledger/accounts')
    await expect(page.getByTestId('ledger-accounts-page')).toBeVisible()
    await expect(page.getByTestId('ledger-active-account-list').or(page.getByTestId('ledger-active-account-empty'))).toBeVisible()
    await expect(page.getByTestId('ledger-archived-account-list').or(page.getByTestId('ledger-archived-account-empty'))).toBeVisible()
    for (const heading of await page.locator('.ledger-account-section h2').all()) {
      expect(await heading.evaluate(headingStyle)).toEqual(sectionTypography)
    }
    await expect(page.getByTestId('ledger-active-account-list')).toHaveCSS('scrollbar-width', 'none')
    const metrics = await readAccountLayoutMetrics(page)
    assertDesktopContainment(metrics, viewport)
    const rowPresentations = await readAccountRowPresentation(page)
    expect(rowPresentations.length).toBeGreaterThan(0)
    for (const row of rowPresentations) {
      expect(row.flexDirection).toBe('row')
      expect(row.minHeight).toBe('64px')
      expect(row.nameFlexGrow).toBe('0')
    }
    desktopMetrics.push(metrics)
  }

  const activeListHeights = desktopMetrics.map((metrics) => {
    const list = metrics.lists[0]
    if (!list) throw new Error('Active account list is missing')
    return list.height
  })
  expect(activeListHeights[1]).toBeGreaterThan(activeListHeights[0]! + 20)
  expect(activeListHeights[2]).toBeGreaterThanOrEqual(activeListHeights[1]! - 2)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/ledger/accounts')
  await expect(page.getByTestId('ledger-accounts-page')).toBeVisible()
  await expect(page.getByTestId('ledger-active-account-list').or(page.getByTestId('ledger-active-account-empty'))).toBeVisible()
  await expect(page.getByTestId('ledger-archived-account-list').or(page.getByTestId('ledger-archived-account-empty'))).toBeVisible()
  const mobileMetrics = await readAccountLayoutMetrics(page)
  expect(mobileMetrics.lists.length).toBeGreaterThan(0)
  for (const list of mobileMetrics.lists) {
    expect(list.overflowY).toBe('visible')
    expect(list.scrollHeight).toBeLessThanOrEqual(list.clientHeight + 1)
  }
  expect(mobileMetrics.cards[0]).toBeTruthy()
  expect(mobileMetrics.cards[1]).toBeTruthy()
  if (mobileMetrics.cards[0] && mobileMetrics.cards[1]) {
    expect(Math.abs(mobileMetrics.cards[0].left - mobileMetrics.cards[1].left)).toBeLessThanOrEqual(1)
    expect(mobileMetrics.cards[1].top).toBeGreaterThanOrEqual(mobileMetrics.cards[0].bottom - 1)
  }
  await expect(page.locator('.ledger-account-list .ledger-account-row').first()).toBeVisible()
  const mobileRows = await readAccountRowPresentation(page)
  expect(mobileRows.length).toBeGreaterThan(0)
  for (const row of mobileRows) {
    expect(row.flexDirection).toBe('row')
    expect(row.alignItems).toBe('center')
    expect(row.minHeight).toBe('0px')
    expect(row.nameFlexGrow).toBe('1')
    expect(row.amountFlexShrink).toBe('0')
    expect(row.amountWhiteSpace).toBe('nowrap')
    expect(row.amountInsideRow).toBe(true)
    expect(row.nameBeforeAmount).toBe(true)
  }

  const accountFixture = (await getAccounts(request)).find((item) => item.archivedAt === null)
  expect(accountFixture).toBeTruthy()
  if (!accountFixture) throw new Error('No active account available for the Dashboard scroll fixture')
  const fixtureId = `ledger-dashboard-scroll-${Date.now()}`
  for (let index = 0; index < 9; index += 1) {
    const createAccount = await request.post('/api/ledger/accounts', {
      data: {
        name: `${fixtureId}-${index}`,
        type: 'bank',
        nature: 'asset',
        openingBalanceMinor: 0,
        openingDate: accountFixture.openingDate,
        currency: accountFixture.currency,
        note: '',
      },
      headers: { 'Idempotency-Key': `${fixtureId}-${index}` },
    })
    expect(createAccount.status(), await createAccount.text()).toBe(201)
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/ledger')
  await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
  const assetsViewport = page.getByTestId('ledger-dashboard-assets-viewport')
  await expect(assetsViewport).toHaveCSS('max-height', '280px')
  await expect(assetsViewport).toHaveCSS('overflow-y', 'auto')
  await expect(assetsViewport).toHaveCSS('scrollbar-width', 'none')
  expect(await assetsViewport.evaluate((element) => getComputedStyle(element, '::-webkit-scrollbar').display)).toBe('none')
  await expect.poll(() => assetsViewport.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)

  const accountAlignment = await page.getByTestId('ledger-dashboard-assets').evaluate((group) => {
    const headingLabel = group.querySelector<HTMLElement>('h3 > span')
    const headingAmount = group.querySelector<HTMLElement>('h3 > strong')
    const firstRow = group.querySelector<HTMLElement>('.ledger-dashboard-account')
    const firstIdentity = firstRow?.querySelector<HTMLElement>('.ledger-account-identity')
    const firstAmount = firstRow?.querySelector<HTMLElement>('.ledger-account-amount')
    if (!headingLabel || !headingAmount || !firstIdentity || !firstAmount) {
      throw new Error('Dashboard asset group alignment nodes are missing')
    }
    return {
      headingLabelLeft: headingLabel.getBoundingClientRect().left,
      firstIdentityLeft: firstIdentity.getBoundingClientRect().left,
      headingAmountRight: headingAmount.getBoundingClientRect().right,
      firstAmountRight: firstAmount.getBoundingClientRect().right,
    }
  })
  expect(Math.abs(accountAlignment.headingLabelLeft - accountAlignment.firstIdentityLeft)).toBeLessThanOrEqual(1)
  expect(Math.abs(accountAlignment.headingAmountRight - accountAlignment.firstAmountRight)).toBeLessThanOrEqual(1)
  expect(await assetsViewport.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)

  await assetsViewport.hover()
  await page.mouse.wheel(0, 360)
  await expect.poll(() => assetsViewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await assetsViewport.focus()
  await assetsViewport.press('Home')
  await expect.poll(() => assetsViewport.evaluate((element) => element.scrollTop)).toBe(0)
})

test('transaction statistics exclusion keeps the row visible and is reversible from the context menu', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)

  const accounts = await getAccounts(request)
  const account = accounts.find((candidate) => candidate.archivedAt === null)
  expect(account).toBeTruthy()
  if (!account) throw new Error('No active Ledger account available for the statistics exclusion fixture')

  const categoriesResponse = await request.get('/api/ledger/categories?kind=expense&includeArchived=true')
  expect(categoriesResponse.status(), await categoriesResponse.text()).toBe(200)
  const categories = await categoriesResponse.json() as Array<{ id: string; archivedAt: number | null }>
  const category = categories.find((candidate) => candidate.archivedAt === null)
  expect(category).toBeTruthy()
  if (!category) throw new Error('No expense category available for the statistics exclusion fixture')

  const fixtureId = `statistics-exclusion-${Date.now()}`
  const payee = `统计排除 E2E ${fixtureId}`
  const createTransaction = await request.post('/api/ledger/transactions', {
    data: {
      type: 'expense',
      amountMinor: 777,
      accountId: account.id,
      categoryId: category.id,
      occurredAt: Date.now(),
      payee,
      note: '',
    },
    headers: { 'Idempotency-Key': `${fixtureId}-create` },
  })
  expect(createTransaction.status(), await createTransaction.text()).toBe(201)
  const created = await createTransaction.json() as { id: string }

  const search = encodeURIComponent(payee)
  const beforeResponse = await request.get(`/api/ledger/transactions?limit=100&includeDeleted=true&search=${search}`)
  expect(beforeResponse.status(), await beforeResponse.text()).toBe(200)
  const before = await beforeResponse.json() as {
    transactions: Array<{ id: string; excludedFromStatistics: boolean }>
    page: { total: number; statisticsExcludedCount?: number }
  }
  expect(before.transactions).toEqual([expect.objectContaining({ id: created.id, excludedFromStatistics: false })])
  expect(before.page.total).toBe(1)

  await page.goto(`/ledger/transactions?search=${search}`)
  const row = page.getByTestId(`ledger-transaction-row-${created.id}`)
  await expect(row).toBeVisible()
  await expect(row).not.toContainText('不计统计')
  await expect(page.locator('.ledger-pagination-meta')).toContainText('共 1 条')
  await row.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: '交易操作' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: '不计入统计' })).toBeVisible()
  await menu.getByRole('menuitem', { name: '不计入统计' }).click()

  await expect(row).toBeVisible()
  await expect(row).not.toContainText('不计统计')
  await expect(row).toHaveClass(/is-statistics-excluded/)
  await expect(page.locator('.ledger-history-summary')).not.toContainText('已排除')
  await expect(page.locator('.ledger-pagination-meta')).toContainText('共 1 条')
  await expect(page.locator('.ledger-pagination-summary')).toContainText('已排除 1 笔')
  const afterExclude = await request.get(`/api/ledger/transactions?limit=100&includeDeleted=true&search=${search}`)
  expect(afterExclude.status()).toBe(200)
  const excluded = await afterExclude.json() as {
    transactions: Array<{ id: string; excludedFromStatistics: boolean }>
    page: { total: number; statisticsExcludedCount?: number }
  }
  expect(excluded.transactions).toEqual([expect.objectContaining({ id: created.id, excludedFromStatistics: true })])
  expect(excluded.page).toMatchObject({ total: 1, statisticsExcludedCount: 1 })

  await page.reload()
  await expect(row).toBeVisible()
  await expect(row).not.toContainText('不计统计')
  await expect(row).toHaveClass(/is-statistics-excluded/)
  await row.click({ button: 'right' })
  const restoreMenu = page.getByRole('menu', { name: '交易操作' })
  await expect(restoreMenu.getByRole('menuitem', { name: '恢复计入统计' })).toBeVisible()
  await restoreMenu.getByRole('menuitem', { name: '恢复计入统计' }).click()

  await expect(row).toBeVisible()
  await expect(row).not.toHaveClass(/is-statistics-excluded/)
  await expect(page.locator('.ledger-statistics-excluded-count')).toHaveCount(0)
  const afterRestore = await request.get(`/api/ledger/transactions?limit=100&includeDeleted=true&search=${search}`)
  expect(afterRestore.status()).toBe(200)
  const restored = await afterRestore.json() as {
    transactions: Array<{ id: string; excludedFromStatistics: boolean }>
    page: { total: number; statisticsExcludedCount?: number }
  }
  expect(restored.transactions).toEqual([expect.objectContaining({ id: created.id, excludedFromStatistics: false })])
  expect(restored.page).toMatchObject({ total: 1, statisticsExcludedCount: 0 })
})

test.describe(() => {
  test.beforeEach(async ({ request }) => {
    await ensureLedgerDashboardFixtures(request)
  })

  for (const failure of ['reset', '504']) {
    test(`response loss recovers one real transaction with the original intent key (${failure})`, async ({ page, request }) => {
      await page.goto('/ledger')
      await expect(page.getByTestId('ledger-dashboard')).toBeVisible()

      const before = await getTransactions(request)
      const accountsBefore = await getAccounts(request)
      const account = accountsBefore.find((candidate) => candidate.archivedAt === null)
      expect(account).toBeTruthy()

      let shouldDropResponse = true
      let droppedKey = ''
      let droppedPayload = ''
      await page.route('**/api/ledger/transactions', async (route) => {
        const intercepted = route.request()
        if (intercepted.method() !== 'POST' || !shouldDropResponse) {
          await route.continue()
          return
        }
        shouldDropResponse = false
        droppedKey = intercepted.headers()['idempotency-key'] ?? ''
        droppedPayload = intercepted.postData() ?? ''
        const response = await route.fetch()
        await response.body()
        expect(response.status()).toBe(201)
        if (failure === '504') await route.fulfill({ status: 504, body: 'Gateway Timeout' })
        else await route.abort('connectionreset')
      })

      await page.getByTestId('ledger-record-button').click()
      await page.locator('#ledger-transaction-amount').fill('12')
      await selectOptionContaining(page, '账户', account!.name)
      await selectOptionContaining(page, '分类', '餐饮')
      await page.getByRole('button', { name: '保存' }).click()

      await expect(page.getByTestId('ledger-recovery')).toBeVisible()
      expect(droppedKey).not.toBe('')
      expect(droppedPayload).toContain('"amountMinor":1200')
      const pendingBeforeReload = await page.evaluate(() => sessionStorage.getItem('nuvyn.ledger.pending-create'))
      expect(pendingBeforeReload).toContain(droppedKey)

      await page.reload()
      await expect(page.getByTestId('ledger-recovery')).toBeVisible()
      await expect(page.getByText('上一次交易保存结果未知')).toBeVisible()
      await page.getByRole('button', { name: '用同一内容重试' }).click()

      await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
      await expect(page.getByTestId('ledger-recovery')).toBeHidden()
      await expect.poll(async () => (await getTransactions(request)).transactions.length).toBe(before.transactions.length + 1)

      const after = await getTransactions(request)
      const previousIds = new Set(before.transactions.map(row => row.id))
      const created = after.transactions.filter(transaction => !previousIds.has(transaction.id))
      expect(created).toHaveLength(1)
      expect(created[0]).toMatchObject({ type: 'expense', amountMinor: 1200 })
      expect(await page.evaluate(() => sessionStorage.getItem('nuvyn.ledger.pending-create'))).toBeNull()

    })
  }

  test('an unreadable successful transaction response replays the same committed intent once', async ({ page, request }) => {
    await page.goto('/ledger')
    await expect(page.getByTestId('ledger-dashboard')).toBeVisible()

    const before = await getTransactions(request)
    const accountsBefore = await getAccounts(request)
    const account = accountsBefore.find((candidate) => candidate.archivedAt === null)
    expect(account).toBeTruthy()

    let shouldBreakBody = true
    let droppedKey = ''
    let droppedPayload = ''
    await page.route('**/api/ledger/transactions**', async (route) => {
      const intercepted = route.request()
      if (intercepted.method() !== 'POST' || !shouldBreakBody) {
        await route.continue()
        return
      }
      shouldBreakBody = false
      droppedKey = intercepted.headers()['idempotency-key'] ?? ''
      droppedPayload = intercepted.postData() ?? ''
      const response = await route.fetch()
      const status = response.status()
      await response.body()
      await route.fulfill({
        status,
        headers: { 'content-type': 'application/json' },
        body: '{broken-success-body',
      })
    })

    await page.getByTestId('ledger-record-button').click()
    await page.locator('#ledger-transaction-amount').fill('13')
    await selectOptionContaining(page, '账户', account!.name)
    await selectOptionContaining(page, '分类', '餐饮')
    await page.getByRole('button', { name: '保存' }).click()

    await expect(page.getByTestId('ledger-recovery')).toBeVisible()
    expect(droppedKey).not.toBe('')
    expect(droppedPayload).toContain('"amountMinor":1300')
    await page.reload()
    await expect(page.getByTestId('ledger-recovery')).toBeVisible()
    await page.getByRole('button', { name: '用同一内容重试' }).click()

    await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
    await expect(page.getByTestId('ledger-recovery')).toBeHidden()
    await expect.poll(async () => (await getTransactions(request)).transactions.length).toBe(before.transactions.length + 1)

    const after = await getTransactions(request)
    const previousIds = new Set(before.transactions.map(row => row.id))
    const created = after.transactions.filter(transaction => !previousIds.has(transaction.id))
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ type: 'expense', amountMinor: 1300 })
    expect((await getAccounts(request)).find((candidate) => candidate.id === account!.id)?.currentBalanceMinor)
      .toBe(account!.currentBalanceMinor - 1300)
    expect(await page.evaluate(() => sessionStorage.getItem('nuvyn.ledger.pending-create'))).toBeNull()
  })

  test('an account response loss remains gated after reload and creates one account on replay', async ({ page, request }) => {
    await page.goto('/ledger/accounts')
    await expect(page.getByTestId('ledger-accounts-page')).toBeVisible()

    const uniqueName = `回放账户-${Date.now()}`
    let shouldDropResponse = true
    let droppedKey = ''
    let droppedPayload = ''
    await page.route('**/api/ledger/accounts**', async (route) => {
      const intercepted = route.request()
      if (intercepted.method() !== 'POST' || !shouldDropResponse) {
        await route.continue()
        return
      }
      shouldDropResponse = false
      droppedKey = intercepted.headers()['idempotency-key'] ?? ''
      droppedPayload = intercepted.postData() ?? ''
      const response = await route.fetch()
      await response.body()
      await route.abort('connectionreset')
    })

    await page.getByRole('button', { name: '新增账户' }).click()
    await expect(page.getByTestId('ledger-account-form')).toBeVisible()
    await page.locator('#ledger-account-card-number').fill('6222021234567890')
    await page.locator('#ledger-account-name').fill(uniqueName)
    await page.getByRole('button', { name: '创建' }).click()

    await expect(page.getByTestId('ledger-recovery')).toBeVisible()
    expect(droppedKey).not.toBe('')
    expect(droppedPayload).toContain(uniqueName)
    await page.reload()
    await expect(page.getByTestId('ledger-recovery')).toBeVisible()
    await page.getByRole('button', { name: '用同一内容重试' }).click()

    await expect(page.getByTestId('ledger-accounts-page')).toBeVisible()
    await expect(page.getByTestId('ledger-recovery')).toBeHidden()
    await expect.poll(async () => (await getAccounts(request)).filter((account) => account.name === uniqueName).length).toBe(1)
    expect(await page.evaluate(() => sessionStorage.getItem('nuvyn.ledger.pending-create'))).toBeNull()
  })
})

test.describe('tablet transaction table scrolling', () => {
  test.use({ hasTouch: true })

  test('shows tablet amounts without horizontal scrolling and preserves desktop columns', async ({ page, request }) => {
    await ensureLedgerDashboardFixtures(request)
    const { categoryId } = await ensurePeriodNavigationFixtures(request)
    const account = (await getAccounts(request)).find((item) => item.archivedAt === null)!
    await createPeriodExpense(request, {
      accountId: account.id, categoryId, amountMinor: 41052090, occurredAt: Date.now(),
      payee: 'Tablet horizontal scroll', key: `tablet-scroll-${Date.now()}`,
    })
    for (const width of [601, 700, 768, 1024, 1180]) {
      await page.setViewportSize({ width, height: 1000 })
      await page.goto('/ledger/transactions')
      const table = page.getByTestId('ledger-transaction-list')
      await expect(table).toBeVisible()
      const scroller = table.locator('.n-data-table-base-table-body .n-scrollbar-container')
      await expect(scroller).toBeVisible()
      await expect(scroller).toHaveCSS('scrollbar-width', 'none')
      await expect(table.locator('.n-scrollbar-rail:visible')).toHaveCount(0)
      const bounds = await table.boundingBox()
      expect(bounds!.x + bounds!.width, `${width}px table fits viewport`).toBeLessThanOrEqual(width)
      const extent = await scroller.evaluate((element) => element.scrollWidth - element.clientWidth)
      await expect(table.locator('th')).toHaveText(['交易对象', '类型', '账户', '时间', '金额'])
      const dates = table.locator('.ledger-transaction-date')
      for (const date of await dates.all()) {
        await expect(date).toHaveText(/^\d{4}\/\d{2}\/\d{2}$/)
        await expect(date).toHaveAttribute('title', /\d{1,2}:\d{2}/)
        const geometry = await date.evaluate((element) => ({
          height: element.getBoundingClientRect().height,
          lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
        }))
        expect(geometry.height).toBeLessThanOrEqual(geometry.lineHeight + 1)
      }
      expect(extent, `${width}px five columns fit without scrolling`).toBeLessThanOrEqual(1)
      const amountHeader = (await table.locator('th').last().boundingBox())!
      expect(amountHeader.x + amountHeader.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1)
      const amounts = await table.locator('.ledger-transaction-amount').evaluateAll((elements) => elements.map((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const text = range.getBoundingClientRect()
        const cell = element.closest('td')!.getBoundingClientRect()
        return { left: text.left - cell.left, right: cell.right - text.right }
      }))
      expect(amounts.length).toBeGreaterThan(0)
      for (const amount of amounts) {
        expect(amount.left).toBeGreaterThanOrEqual(0)
        expect(amount.right).toBeGreaterThanOrEqual(0)
      }
      const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(pageOverflow).toBeLessThanOrEqual(1)
    }
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 1000 })
      await page.goto('/ledger/transactions')
      const table = page.getByTestId('ledger-transaction-list')
      await expect(table).toBeVisible()
      const bounds = (await table.boundingBox())!
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
      await expect(table.locator('th')).toHaveText(['交易对象', '类型', '分类', '账户', '备注', '时间', '金额'])
      await table.locator('.n-data-table-base-table-body .n-scrollbar-container')
        .evaluate((element) => { element.scrollLeft = element.scrollWidth })
      const amountHeader = table.locator('th').last()
      await expect.poll(async () => {
        const amount = (await amountHeader.boundingBox())!
        return amount.x + amount.width
      }).toBeLessThanOrEqual(bounds.x + bounds.width + 1)
      expect((await amountHeader.boundingBox())!.x).toBeGreaterThanOrEqual(bounds.x)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
    }
  })
})

test('tablet account detail places the actions beside the identity and wraps safely on narrow screens', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const account = (await getAccounts(request)).find((item) => item.archivedAt === null)!
  for (const width of [768, 1024, 1180, 601, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(`/ledger/accounts/${account.id}`)
    const header = page.locator('.ledger-detail-header')
    await expect(header).toBeVisible()
    const identity = (await header.locator('.ledger-account-identity').boundingBox())!
    const actions = (await header.locator('.ledger-detail-header-actions').boundingBox())!
    // Flex wrapping follows the space needed by the actual rendered buttons,
    // whose font metrics differ between macOS and Linux CI.
    const fitsBesideIdentity = width >= 601 && await header.evaluate((element) => {
      const identity = element.querySelector<HTMLElement>('.ledger-account-identity')!
      const actions = element.querySelector<HTMLElement>('.ledger-detail-header-actions')!
      const style = getComputedStyle(element)
      const available = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const required = parseFloat(getComputedStyle(identity).flexBasis)
        + actions.getBoundingClientRect().width + parseFloat(style.columnGap)
      return required <= available
    })
    if (fitsBesideIdentity) {
      expect(actions.x).toBeGreaterThanOrEqual(identity.x + identity.width)
      expect(Math.abs(identity.y + identity.height / 2 - actions.y - actions.height / 2)).toBeLessThan(1)
    } else {
      expect(actions.y).toBeGreaterThanOrEqual(identity.y + identity.height)
    }
    expect(actions.x + actions.width).toBeLessThanOrEqual(width)
    if (width >= 601) {
      const info = (await page.locator('.ledger-account-info').boundingBox())!
      const note = (await page.locator('.ledger-detail-note').boundingBox())!
      const recent = (await page.locator('.ledger-recent-transactions').boundingBox())!
      expect(info.y).toBeGreaterThanOrEqual(recent.y + recent.height)
      expect(note.y).toBeGreaterThanOrEqual(info.y + info.height)
      expect(Math.abs(info.x - note.x)).toBeLessThan(1)
      expect(Math.abs(info.width - note.width)).toBeLessThan(1)
      expect(note.height).toBeLessThan(120)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
  }

  // Exercise insufficient space explicitly rather than relying on one
  // platform's font metrics to push the 601px viewport over the wrap point.
  await page.setViewportSize({ width: 601, height: 1000 })
  await page.goto(`/ledger/accounts/${account.id}`)
  const header = page.locator('.ledger-detail-header')
  await expect(header).toBeVisible()
  await header.evaluate((element) => { element.style.maxWidth = '400px' })
  const identity = (await header.locator('.ledger-account-identity').boundingBox())!
  const actions = (await header.locator('.ledger-detail-header-actions').boundingBox())!
  expect(actions.y).toBeGreaterThanOrEqual(identity.y + identity.height)
  const controls = header.locator('.ledger-detail-header-actions > *')
  const boxes = await controls.evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect()
    return { left: box.left, right: box.right, centerY: box.top + box.height / 2 }
  }))
  expect(boxes.length).toBeGreaterThan(1)
  for (const [index, box] of boxes.entries()) {
    expect(Math.abs(box.centerY - boxes[0]!.centerY)).toBeLessThan(1)
    if (index > 0) expect(box.left).toBeGreaterThanOrEqual(boxes[index - 1]!.right)
  }
  expect(actions.x + actions.width).toBeLessThanOrEqual((await header.boundingBox())!.x + 400)

  const titleIds = [
    'ledger-balance-trend-title',
    'ledger-recent-title',
    'ledger-account-info-title',
    'ledger-account-note-title',
  ]
  for (const theme of ['light', 'dark'] as const) {
    await page.goto('/ledger')
    await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
    const html = page.locator('html')
    if (await html.getAttribute('data-theme') !== theme) {
      await page.locator('.theme-toggle').click()
    }
    await expect(html).toHaveAttribute('data-theme', theme)
    const dashboardTitleStyle = await page.locator('#ledger-dashboard-accounts-title').evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        letterSpacing: style.letterSpacing,
        color: style.color,
      }
    })

    await page.goto(`/ledger/accounts/${account.id}`)
    await expect(page.locator('.ledger-detail-header')).toBeVisible()
    for (const width of [1280, 768, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      const titleStyles = await page.evaluate((ids) => ids.map((id) => {
        const title = document.getElementById(id)
        if (!title) throw new Error(`Account detail title #${id} is missing`)
        const style = getComputedStyle(title)
        const containerStyle = getComputedStyle(title.parentElement!)
        return {
          id,
          typography: {
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
            letterSpacing: style.letterSpacing,
            color: style.color,
          },
          marginTop: style.marginTop,
          marginBottom: style.marginBottom,
          containerMarginBottom: containerStyle.marginBottom,
        }
      }), titleIds)

      expect(titleStyles).toHaveLength(titleIds.length)
      for (const title of titleStyles) {
        expect(title.typography, `${theme} ${width}px #${title.id} typography`).toEqual(dashboardTitleStyle)
        expect(title.marginTop, `${theme} ${width}px #${title.id} top margin`).toBe('0px')
        expect(title.marginBottom, `${theme} ${width}px #${title.id} bottom margin`).toBe('0px')
        expect(Number.parseFloat(title.containerMarginBottom), `${theme} ${width}px #${title.id} container spacing`).toBeGreaterThan(0)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${theme} ${width}px title layout overflow`).toBeLessThanOrEqual(1)
    }
  }
})

test('account balance trend renders nullable samples across viewports and themes', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const account = (await getAccounts(request)).find((item) => item.archivedAt === null)!
  await page.addInitScript(() => {
    localStorage.setItem('nuvyn.theme', localStorage.getItem('nuvyn.theme') ?? 'light')
  })
  await page.route('**/api/ledger/accounts/*/balance-trend?*', async (route) => {
    const range = Number(new URL(route.request().url()).searchParams.get('range'))
    const balances = range === 7 ? Array.from({ length: 7 }, () => null) : [
      ...Array.from({ length: 29 }, () => null), 0,
    ]
    await route.fulfill({
      json: {
        range,
        points: balances.map((balanceMinor, index) => {
          const timestamp = Date.UTC(2026, 8, index + 1)
          return { date: new Date(timestamp).toISOString().slice(0, 10), timestamp, balanceMinor }
        }),
      },
    })
  })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(`/ledger/accounts/${account.id}`)
  const card = page.locator('.ledger-balance-trend')
  const plot = page.getByTestId('ledger-balance-trend-chart')
  const empty = card.getByText('所选范围内暂无余额数据。')
  async function chooseRange(label: string): Promise<void> {
    await card.hover()
    await card.locator('[aria-label="趋势时间范围"] [tabindex="0"]').click()
    await page.locator('.n-base-select-menu').getByText(label, { exact: true }).click()
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(plot.locator('canvas')).toBeVisible()

  for (const width of [1440, 768, 430]) {
    await page.setViewportSize({ width, height: 960 })
    await chooseRange('近7天')
    await expect(empty).toBeVisible()
    await expect(plot).toHaveCount(0)
    await chooseRange('近30天')
    await expect(plot.locator('canvas')).toBeVisible()
    await expect(empty).toHaveCount(0)
    const bounds = (await card.boundingBox())!
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1)
  }

  await page.evaluate(() => localStorage.setItem('nuvyn.theme', 'dark'))
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(plot.locator('canvas')).toBeVisible()
  await chooseRange('近7天')
  await expect(empty).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(431)
})

test('grouped repayment amount search and sorting follow the displayed net amount', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)

  const suffix = Date.now()
  const createAccount = async (name: string, type: 'bank' | 'loan', nature: 'asset' | 'liability', openingBalanceMinor: number) => {
    const response = await request.post('/api/ledger/accounts', {
      data: {
        name, type, nature, openingBalanceMinor, openingDate: '2026-01-01', currency: 'CNY', note: '',
      },
      headers: { 'Idempotency-Key': `grouped-amount-e2e-account-${suffix}-${type}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    return await response.json() as { id: string }
  }
  const bank = await createAccount(`金额排序账户-${suffix}`, 'bank', 'asset', 2_000_000)
  const loan = await createAccount(`金额排序负债-${suffix}`, 'loan', 'liability', 0)
  const note = `Grouped amount E2E ${suffix}`
  const createRepayment = async (key: string, amountMinor: number, feeMinor: number) => {
    const response = await request.post('/api/ledger/transactions', {
      data: {
        type: 'transfer', transferKind: 'repayment', amountMinor, feeMinor,
        fromAccountId: bank.id, toAccountId: loan.id, occurredAt: Date.now(), note,
      },
      headers: { 'Idempotency-Key': `${key}-${suffix}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    return await response.json() as { id: string }
  }

  const rebatePrincipalMinor = 1_000_000 + (suffix % 10_000)
  const interestPrincipalMinor = 900_000 + (suffix % 10_000)
  const interestMinor = 50_000
  // The higher principal has the lower displayed total after its rebate.
  const lowerDisplayed = await createRepayment('grouped-amount-rebate', rebatePrincipalMinor, -500_000)
  const higherDisplayed = await createRepayment('grouped-amount-interest', interestPrincipalMinor, interestMinor)
  await page.goto(`/ledger/transactions?type=transfer&search=${encodeURIComponent(note)}`)
  await page.setViewportSize({ width: 1280, height: 900 })
  const rows = page.locator('.ledger-transaction-row')
  await expect(rows).toHaveCount(2)

  const amountHeader = page.getByRole('columnheader', { name: '金额' })
  const timeHeader = page.getByRole('columnheader', { name: '时间' })
  const timeHeaderBefore = await readSortableHeaderMetrics(page, 'ledger-transaction-time-column')
  const amountHeaderBefore = await readSortableHeaderMetrics(page, 'ledger-transaction-amount-column')
  for (const metrics of [timeHeaderBefore, amountHeaderBefore]) {
    const gap = metrics.sorterLeft - metrics.textRight
    const textCenter = (metrics.textTop + metrics.textBottom) / 2
    const sorterCenter = (metrics.sorterTop + metrics.sorterBottom) / 2
    expect(gap).toBeGreaterThanOrEqual(4)
    expect(gap).toBeLessThanOrEqual(6)
    expect(Math.abs(textCenter - sorterCenter)).toBeLessThanOrEqual(1)
  }
  expect(timeHeaderBefore.textLeft).toBeCloseTo(timeHeaderBefore.headerLeft + timeHeaderBefore.paddingLeft, 0)
  expect(amountHeaderBefore.sorterRight).toBeCloseTo(amountHeaderBefore.headerRight - amountHeaderBefore.paddingRight, 0)

  const expectHeaderPositionsStable = async () => {
    const [time, amount] = await Promise.all([
      readSortableHeaderMetrics(page, 'ledger-transaction-time-column'),
      readSortableHeaderMetrics(page, 'ledger-transaction-amount-column'),
    ])
    for (const [before, after] of [[timeHeaderBefore, time], [amountHeaderBefore, amount]] as const) {
      for (const key of ['textLeft', 'textRight', 'sorterLeft', 'sorterRight', 'sorterTop', 'sorterBottom'] as const) {
        expect(Math.abs(after[key] - before[key])).toBeLessThan(0.5)
      }
    }
  }
  const readOrderedIds = () => rows.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-testid')))
  const timeAscending = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && url.searchParams.get('sortBy') === 'occurredAt'
      && url.searchParams.get('sortDirection') === 'asc'
  })
  await timeHeader.click()
  await timeAscending
  await expectHeaderPositionsStable()

  const timeDescending = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && url.searchParams.get('search') === note
      && !url.searchParams.has('sortBy')
      && !url.searchParams.has('sortDirection')
  })
  await timeHeader.click()
  await timeDescending
  await expectHeaderPositionsStable()

  const descending = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && url.searchParams.get('sortBy') === 'amount'
      && url.searchParams.get('sortDirection') === 'desc'
  })
  await amountHeader.click()
  await descending
  await expectHeaderPositionsStable()
  await expect.poll(readOrderedIds).toEqual([
    `ledger-transaction-row-${higherDisplayed.id}`,
    `ledger-transaction-row-${lowerDisplayed.id}`,
  ])

  const ascending = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/ledger/transactions'
      && url.searchParams.get('sortBy') === 'amount'
      && url.searchParams.get('sortDirection') === 'asc'
  })
  await amountHeader.click()
  await ascending
  await expectHeaderPositionsStable()
  await expect.poll(readOrderedIds).toEqual([
    `ledger-transaction-row-${lowerDisplayed.id}`,
    `ledger-transaction-row-${higherDisplayed.id}`,
  ])

  const displayedAmountSearch = ((interestPrincipalMinor + interestMinor) / 100).toFixed(2)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/ledger/transactions?search=${displayedAmountSearch}`)
  await expect(page.getByTestId(`ledger-transaction-row-${higherDisplayed.id}`)).toBeVisible()
  await expect(page.getByTestId(`ledger-transaction-row-${lowerDisplayed.id}`)).toHaveCount(0)
  await expect(rows).toHaveCount(1)
  const summary = page.locator('.ledger-history-summary')
  const formatCurrency = (minor: number) => `¥${new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(minor / 100)}`
  await expect(summary.locator('.is-expense')).toHaveText(formatCurrency(interestMinor))
  await expect(summary.locator('.is-repayment')).toHaveText(formatCurrency(interestPrincipalMinor))

  // The destination account selects the visible repayment, including the
  // interest booked to the source account, without treating principal as expense.
  for (const accountId of [loan.id, bank.id]) {
    await page.goto(`/ledger/transactions?accountId=${accountId}&search=${displayedAmountSearch}`)
    await expect(page.getByTestId(`ledger-transaction-row-${higherDisplayed.id}`)).toBeVisible()
    await expect(rows).toHaveCount(1)
    await expect(summary.locator('.is-expense')).toHaveText(formatCurrency(interestMinor))
    await expect(summary.locator('.is-repayment')).toHaveText(formatCurrency(interestPrincipalMinor))
  }

  await page.goto('/ledger')
  await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
  const interestRow = page.locator('.ledger-breakdown-row').filter({ hasText: '利息' })
  await expect(interestRow).toBeVisible()
  await expect(interestRow.locator('.ledger-breakdown-amount')).toContainText('-¥')
  await expect(interestRow.locator('.ledger-breakdown-share')).toHaveCount(0)
  await expect(interestRow.locator('.ledger-breakdown-bar')).toHaveCount(0)
  await expect(interestRow.locator('.ledger-breakdown-bar-placeholder')).toHaveCount(1)
})

test('account detail shows actual grouped cash movement with server running balances', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const suffix = Date.now()
  const createAccount = async (key: string, type: 'bank' | 'loan', openingBalanceMinor: number) => {
    const response = await request.post('/api/ledger/accounts', {
      data: {
        name: `金额验收-${key}-${suffix}`, type, nature: type === 'loan' ? 'liability' : 'asset',
        openingBalanceMinor, openingDate: '2026-01-01', currency: 'CNY',
      },
      headers: { 'Idempotency-Key': `account-flow-${key}-${suffix}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    return (await response.json() as { id: string }).id
  }
  const source = await createAccount('source', 'bank', 1_000_000)
  const loan = await createAccount('loan', 'loan', 500_000)
  const bank = await createAccount('bank', 'bank', 0)
  const cases = [
    { to: loan, kind: 'repayment', amount: 150_000, fee: 30_000, principal: 150_000, total: 180_000, fromBalance: 820_000, toBalance: 350_000 },
    { to: loan, kind: 'repayment', amount: 180_000, fee: -1, principal: 180_000, total: 179_999, fromBalance: 640_001, toBalance: 170_000 },
    { to: loan, kind: 'repayment', amount: 1_000, fee: 0, principal: 1_000, total: 1_000, fromBalance: 639_001, toBalance: 169_000 },
    { to: bank, kind: 'withdrawal', amount: 10_000, fee: 200, feeMode: 'extra', principal: 10_000, total: 10_200, fromBalance: 628_801, toBalance: 10_000 },
    { to: bank, kind: 'withdrawal', amount: 10_000, fee: 200, feeMode: 'deducted', principal: 9_800, total: 10_000, fromBalance: 618_801, toBalance: 19_800 },
    { to: bank, kind: 'general', amount: 2_000, fee: 0, principal: 2_000, total: 2_000, fromBalance: 616_801, toBalance: 21_800 },
  ]
  const transactions: LedgerTransactionDto[] = []
  for (const [index, entry] of cases.entries()) {
    const response = await request.post('/api/ledger/transactions', {
      data: {
        type: 'transfer', transferKind: entry.kind, amountMinor: entry.amount, feeMinor: entry.fee,
        feeMode: entry.feeMode, fromAccountId: source, toAccountId: entry.to, occurredAt: suffix - 10_000 + index,
      },
      headers: { 'Idempotency-Key': `account-flow-tx-${suffix}-${index}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    transactions.push(await response.json() as LedgerTransactionDto)
  }

  for (const accountId of [source, loan, bank]) {
    const relevant = cases.map((entry, index) => ({ ...entry, id: transactions[index]!.id }))
      .filter((entry) => accountId === source || accountId === entry.to)
    const response = await request.get(`/api/ledger/accounts/${accountId}/transactions?limit=20`)
    expect(response.status(), await response.text()).toBe(200)
    const data = await response.json() as LedgerAccountTransactionsDto
    expect(data.transactions.map(({ id }) => id)).toEqual(relevant.map(({ id }) => id).reverse())
    for (const entry of relevant) {
      expect(data.transactions.find(({ id }) => id === entry.id)).toMatchObject({
        type: 'transfer', amountMinor: entry.principal,
        ...(entry.fee === 0 ? {} : { bundle: { chargeMinor: entry.fee, totalMinor: entry.total } }),
      })
      expect(data.transactionBalances).toContainEqual({
        transactionId: entry.id, balanceMinor: accountId === source ? entry.fromBalance : entry.toBalance,
      })
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto(`/ledger/accounts/${accountId}`)
    const table = page.locator('.ledger-recent-transactions')
    const recent = relevant.slice(-5)
    await expect(table.locator('.ledger-recent-row')).toHaveCount(recent.length)
    if (accountId === source) {
      const screenshots = process.env.NUVYN_LEDGER_UI_SCREENSHOT_DIR
      if (screenshots) await table.screenshot({ path: `${screenshots}/account-transactions.png`, animations: 'disabled' })
      await page.getByTestId(`ledger-account-recent-transaction-row-${transactions[1]!.id}`).click()
      const detail = page.getByTestId('ledger-transaction-detail-sheet')
      await expect(detail).toBeVisible()
      const heroAmount = detail.locator('.n-statistic-value__content')
      await expect(heroAmount).toHaveText('¥1,799.99')
      const repaymentColor = await table.locator('strong.is-repayment').first().evaluate((element) => getComputedStyle(element).color)
      await expect(heroAmount).toHaveCSS('color', repaymentColor)
      if (screenshots) await detail.screenshot({ path: `${screenshots}/transaction-detail.png`, animations: 'disabled' })
      await detail.getByRole('button', { name: '关闭交易详情' }).click()
      await expect(detail).toBeHidden()
    }
    for (const entry of recent) {
      const row = table.getByTestId(`ledger-account-recent-transaction-row-${entry.id}`)
      const value = (accountId === source ? entry.total : entry.principal) / 100
      await expect(row.locator('strong')).toHaveText(`${accountId === source ? '-' : '+'}¥${value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`)
      const amountColor = await row.locator('.ledger-recent-amount').evaluate((element) => getComputedStyle(element).color)
      const typeColor = await row.locator('.ledger-transaction-badge').evaluate((element) => getComputedStyle(element).color)
      expect(amountColor).toBe(typeColor)
    }
  }

  const groupResponse = await request.get(`/api/ledger/accounts/${source}/transactions?groupId=${transactions[0]!.groupId}`)
  expect(groupResponse.status(), await groupResponse.text()).toBe(200)
  const group = await groupResponse.json() as LedgerAccountTransactionsDto
  expect(group.transactions).toHaveLength(2)
  expect(group.transactions).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'transfer', amountMinor: 150_000 }),
    expect.objectContaining({ type: 'expense', amountMinor: 30_000 }),
  ]))
  let balance = 1_000_000
  for (const member of [...group.transactions].reverse()) {
    expect(member).not.toHaveProperty('bundle')
    balance -= member.amountMinor
    expect(group.transactionBalances).toContainEqual({ transactionId: member.id, balanceMinor: balance })
  }
})

test('quick entry copies a history expense across all three views and recovers one independent create', async ({ browser, page, request, storageState, baseURL }) => {
  await ensureLedgerDashboardFixtures(request)
  const { categoryId, currency } = await ensurePeriodNavigationFixtures(request)
  const key = `quick-expense-${Date.now()}`
  const accountResponse = await request.post('/api/ledger/accounts', {
    data: { name: key, type: 'bank', nature: 'asset', openingBalanceMinor: 50_000, openingDate: '2026-01-01', currency, note: '' },
    headers: { 'Idempotency-Key': `${key}-account` },
  })
  expect(accountResponse.status(), await accountResponse.text()).toBe(201)
  const account = await accountResponse.json() as { id: string }
  const sourceResponse = await request.post('/api/ledger/transactions', {
    data: { type: 'expense', amountMinor: 3800, accountId: account.id, categoryId, occurredAt: Date.now(), payee: key, note: '原始备注', location: '上海' },
    headers: { 'Idempotency-Key': `${key}-source` },
  })
  expect(sourceResponse.status(), await sourceResponse.text()).toBe(201)
  const source = await sourceResponse.json() as LedgerTransactionDto
  const excluded = await request.put(`/api/ledger/transactions/${source.id}/statistics-exclusion`, { data: {} })
  expect(excluded.status(), await excluded.text()).toBe(200)

  let committed = 0
  const attempts: Array<{ key: string; payload: unknown }> = []
  await page.route('**/api/ledger/transactions', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    attempts.push({ key: route.request().headers()['idempotency-key']!, payload: route.request().postDataJSON() })
    if (attempts.length !== 1) return route.continue()
    const response = await route.fetch()
    committed = response.status()
    await route.abort('connectionreset')
  })

  for (const viewport of [{ width: 768, height: 1024 }, { width: 430, height: 850 }]) {
    const touchContext = await browser.newContext({ baseURL, storageState, viewport, hasTouch: true })
    try {
      const touchPage = await touchContext.newPage()
      const dashboard = viewport.width === 768
      await touchPage.goto(dashboard ? '/ledger' : `/ledger/accounts/${account.id}`)
      const row = touchPage.getByTestId(`ledger-${dashboard ? '' : 'account-'}recent-transaction-row-${source.id}`)
      await row.focus()
      await row.tap()
      const detail = touchPage.getByTestId('ledger-transaction-detail-sheet')
      await expect(detail).toBeVisible()
      await detail.getByRole('button', { name: '再记一笔' }).tap()
      const sheet = touchPage.getByTestId('ledger-transaction-sheet')
      await expect(sheet).toBeVisible()
      await expect(detail).toHaveCount(0)
      await expect(touchPage.locator('.n-modal-mask:visible')).toHaveCount(1)
      await expect(sheet.locator('input[name="amount"]')).toBeFocused()
      await expect(sheet.locator('input[name="amount"]')).toHaveValue('38.00')
      expect(await sheet.evaluate((element) => {
        const box = element.getBoundingClientRect()
        return Math.max(-box.left, box.right - innerWidth, element.scrollWidth - element.clientWidth)
      })).toBeLessThanOrEqual(1)
      await sheet.getByRole('button', { name: '取消', exact: true }).tap()
      await expect(sheet).toHaveCount(0)
      await expect(row).toBeFocused()
      if (dashboard) {
        await touchPage.getByTestId('ledger-record-button').tap()
        await expect(sheet.locator('input[name="amount"]')).toHaveValue('')
        await expect(sheet.locator('textarea[name="note"]')).toHaveValue('')
      }
    } finally {
      await touchContext.close()
    }
  }

  const search = encodeURIComponent(key)
  const path = `/ledger/transactions?search=${search}`
  await page.goto(path)
  const row = page.getByTestId(`ledger-transaction-row-${source.id}`)
  const detail = page.getByTestId('ledger-transaction-detail-sheet')
  const sheet = page.getByTestId('ledger-transaction-sheet')
  await row.press('Enter')
  await detail.getByRole('button', { name: '再记一笔' }).click()
  await expect(sheet.locator('input[name="amount"]')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(row).toBeFocused()
  expect(attempts).toEqual([])

  await row.press('Enter')
  await detail.getByRole('button', { name: '再记一笔' }).click()
  await expect(sheet.locator('input[name="payee"]')).toHaveValue(key)
  await sheet.locator('input[name="amount"]').fill('42')
  await sheet.locator('form').evaluate((form: HTMLFormElement) => {
    form.requestSubmit()
    form.requestSubmit()
  })
  const recovery = page.getByTestId('ledger-recovery')
  await expect(recovery).toBeVisible()
  expect(committed).toBe(201)
  expect(attempts).toHaveLength(1)
  expect(attempts[0]!.key).toBeTruthy()
  expect(attempts[0]!.key).not.toBe(`${key}-source`)
  expect(attempts[0]!.payload).toEqual({
    type: 'expense', amountMinor: 4200, accountId: account.id, categoryId,
    occurredAt: expect.any(Number), payee: key, note: '原始备注', location: '上海',
  })

  await recovery.getByRole('button', { name: '用同一内容重试' }).click()
  await expect(recovery).toBeHidden()
  expect(attempts).toEqual([attempts[0], attempts[0]])
  await expect(page.locator('.ledger-transaction-row')).toHaveCount(2)
  await expect(page).toHaveURL(new RegExp(`/ledger/transactions\\?search=${search}$`))
  const results = await request.get(`/api/ledger/transactions?search=${search}`)
  expect(results.status(), await results.text()).toBe(200)
  const result = await results.json() as LedgerTransactionPageDto
  expect(result.page).toMatchObject({ total: 2, expenseMinor: 4200, statisticsExcludedCount: 1 })
  expect(result.transactions).toEqual(expect.arrayContaining([
    { ...source, excludedFromStatistics: true },
    expect.objectContaining({ amountMinor: 4200, excludedFromStatistics: false }),
  ]))
  expect(new Set(result.transactions.map((transaction) => transaction.id)).size).toBe(2)
  expect((await getAccounts(request)).find((item) => item.id === account.id)?.currentBalanceMinor).toBe(42_000)
})

test('quick entry keeps repayment charges and both withdrawal modes in independent groups', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const { currency } = await ensurePeriodNavigationFixtures(request)
  const key = `quick-transfer-${Date.now()}`
  async function createAccount(role: string, type: 'bank' | 'loan', nature: 'asset' | 'liability') {
    const response = await request.post('/api/ledger/accounts', {
      data: { name: `${key}-${role}`, type, nature, openingBalanceMinor: 500_000, openingDate: '2026-01-01', currency, note: '' },
      headers: { 'Idempotency-Key': `${key}-${role}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    return await response.json() as { id: string }
  }
  const bank = await createAccount('sender', 'bank', 'asset')
  const wallet = await createAccount('receiver', 'bank', 'asset')
  const loan = await createAccount('loan', 'loan', 'liability')
  const cases = [
    { kind: 'repayment', fee: 30000, request: 150000, stored: 150000, amount: '1500.00', charge: '300.00' },
    { kind: 'repayment', fee: -1, request: 180000, stored: 180000, amount: '1800.00', charge: '-0.01' },
    { kind: 'withdrawal', fee: 200, request: 10000, stored: 10000, amount: '100.00', charge: '2.00', mode: 'extra', modeLabel: '额外扣除' },
    { kind: 'withdrawal', fee: 200, request: 10000, stored: 9800, amount: '100.00', charge: '2.00', mode: 'deducted', modeLabel: '从提现金额中扣除' },
  ] as const

  const sources = []
  for (const [index, scenario] of cases.entries()) {
    const response = await request.post('/api/ledger/transactions', {
      data: {
        type: 'transfer', transferKind: scenario.kind, amountMinor: scenario.request, feeMinor: scenario.fee,
        feeMode: 'mode' in scenario ? scenario.mode : undefined, fromAccountId: bank.id,
        toAccountId: scenario.kind === 'repayment' ? loan.id : wallet.id, occurredAt: Date.now(), note: `${key} ${index}`,
      },
      headers: { 'Idempotency-Key': `${key}-source-${index}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    sources.push(await response.json() as LedgerTransactionDto)
  }

  const transactionsPath = `/ledger/transactions?search=${encodeURIComponent(key)}`
  await page.goto(transactionsPath)
  for (const [index, scenario] of cases.entries()) {
    const source = sources[index]!
    const fromAccountDetail = index === cases.length - 1
    const accountPath = `/ledger/accounts/${bank.id}`
    if (fromAccountDetail) await page.goto(accountPath)
    const rowPrefix = fromAccountDetail ? 'ledger-account-recent-transaction-row' : 'ledger-transaction-row'
    await page.getByTestId(`${rowPrefix}-${source.id}`).click()
    await page.getByTestId('ledger-transaction-detail-sheet').getByRole('button', { name: '再记一笔' }).click()
    const sheet = page.getByTestId('ledger-transaction-sheet')
    await expect(sheet.locator('input[name="amount"]')).toHaveValue(scenario.amount)
    await expect(sheet.locator('input[name="feeAmount"]')).toHaveValue(scenario.charge)
    if ('modeLabel' in scenario) await expect(sheet.getByRole('button', { name: `修改手续费方式：${scenario.modeLabel}` })).toBeVisible()
    const created = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/ledger/transactions' && response.request().method() === 'POST')
    await sheet.getByRole('button', { name: '保存', exact: true }).click()
    const result = await created
    expect(result.status(), await result.text()).toBe(201)
    const duplicate = await result.json() as LedgerTransactionDto
    expect(duplicate).toMatchObject({ type: 'transfer', transferKind: scenario.kind, amountMinor: scenario.stored, note: `${key} ${index}` })
    expect(duplicate.id).not.toBe(source.id)
    expect(duplicate.groupId).toBeTruthy()
    expect(duplicate.groupId).not.toBe(source.groupId)
    const group = await request.get(`/api/ledger/transactions?groupId=${duplicate.groupId}&includeDeleted=true`)
    expect(group.status(), await group.text()).toBe(200)
    expect((await group.json() as LedgerTransactionPageDto).transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: duplicate.id, amountMinor: scenario.stored }),
      expect.objectContaining({ type: scenario.fee < 0 ? 'income' : 'expense', amountMinor: Math.abs(scenario.fee) }),
    ]))
    await expect(sheet).toHaveCount(0)
    if (fromAccountDetail) {
      await expect(page).toHaveURL(new RegExp(`${accountPath}$`))
      await expect(page.getByTestId(`${rowPrefix}-${duplicate.id}`)).toBeVisible()
    }
  }
  await page.goto(transactionsPath)
  await expect(page.locator('.ledger-transaction-row')).toHaveCount(8)
})

test('Ledger trend title matches the section heading and reveals the year picker on hover or focus', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/ledger')

  const title = page.locator('h2#ledger-trend-title')
  const toggle = title.getByRole('button')
  const header = page.locator('.ledger-section-heading').filter({ has: title })
  const card = page.locator('.ledger-dashboard-section').filter({ has: title })
  const date = header.locator('.ledger-trend-date')
  const year = date.locator('input')
  await expect(header.locator('p')).toHaveText('最近 12 个月')
  await card.evaluate((element) => element.scrollIntoView({ block: 'end' }))

  let releaseWealth!: () => void
  const wealthPending = new Promise<void>((resolve) => { releaseWealth = resolve })
  await page.route(/\/api\/ledger\/wealth-trend\?/, async (route) => {
    await wealthPending
    await route.continue()
  }, { times: 1 })

  const typography = (element: Element) => {
    const { color, fontFamily, fontSize, fontWeight, letterSpacing, lineHeight } = getComputedStyle(element)
    return { color, fontFamily, fontSize, fontWeight, letterSpacing, lineHeight }
  }
  const readCardBounds = () => card.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return [x, y, width, height].map(Math.round)
  })
  const sectionTypography = await page.locator('h2#ledger-periods-title').evaluate(typography)
  const headerHeight = await header.evaluate((element) => element.getBoundingClientRect().height)
  const cardBounds = await readCardBounds()
  const restingDateBox = await date.boundingBox()
  await expect(date).toHaveCSS('opacity', '0')
  await date.hover()
  await expect(date).toHaveCSS('opacity', '1')
  expect(await date.boundingBox()).toEqual(restingDateBox)
  await page.mouse.move(0, 0)
  await expect(date).toHaveCSS('opacity', '0')

  await expect(title).toHaveText('收支趋势')
  expect(await toggle.evaluate(typography)).toEqual(sectionTypography)
  await toggle.hover()
  await expect(toggle).toHaveCSS('cursor', 'pointer')
  expect(await toggle.evaluate(typography)).toEqual(sectionTypography)
  try {
    await toggle.click()
    await expect(title).toHaveText('资产趋势')
    await expect(card.getByRole('status')).toContainText('正在加载趋势数据')
    expect(await readCardBounds()).toEqual(cardBounds)
  } finally {
    releaseWealth()
  }
  await expect(page.getByTestId('ledger-wealth-trend-canvas').locator('canvas')).toBeVisible()
  expect(await readCardBounds()).toEqual(cardBounds)
  expect(await toggle.evaluate(typography)).toEqual(sectionTypography)
  expect(await header.evaluate((element) => element.getBoundingClientRect().height)).toBe(headerHeight)

  await toggle.press('Space')
  await expect(title).toHaveText('收支趋势')
  expect(await readCardBounds()).toEqual(cardBounds)
  await expect(toggle).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Tab')
  await expect(date).toHaveCSS('opacity', '1')
  await expect(year).toHaveValue(/\d{4}/)
  expect(await date.boundingBox()).toEqual(restingDateBox)

  await date.getByRole('button', { name: '选择选择趋势时间' }).click()
  const panel = page.locator('.n-date-panel--month')
  await expect(panel).toBeVisible()
  await panel.hover()
  await panel.focus()
  await expect(date).toHaveCSS('opacity', '1')
  await page.getByTestId('ledger-dashboard').locator('h1').click()
  await expect(panel).toBeHidden()
  await expect(date).toHaveCSS('opacity', '0')
})

test.describe('Ledger wealth trend', () => {
  test.use({ hasTouch: true })

  test('loads on demand and keeps chart, keyboard controls and tooltip within the viewport', async ({ page, request }) => {
    await ensureLedgerDashboardFixtures(request)
    const requests: string[] = []
    page.on('request', (event) => {
      if (new URL(event.url()).pathname === '/api/ledger/wealth-trend') requests.push(event.url())
    })
    await page.addInitScript(() => {
      localStorage.setItem('nuvyn.theme', localStorage.getItem('nuvyn.theme') ?? 'light')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/ledger')
    const title = page.locator('h2#ledger-trend-title')
    const toggle = title.getByRole('button')
    const date = page.getByTestId('ledger-trend-date')
    const plot = page.getByTestId('ledger-wealth-trend-canvas')
    await expect(page.getByTestId('ledger-cashflow-trend-canvas')).toBeVisible()
    await expect(title).toHaveText('收支趋势')
    await expect(toggle).toHaveAccessibleName('收支趋势，切换到资产趋势')
    expect(requests).toEqual([])
    await toggle.press('Enter')
    await expect(title).toHaveText('资产趋势')
    await expect(toggle).toHaveAccessibleName('资产趋势，切换到收支趋势')
    await expect(plot.locator('canvas')).toBeVisible()
    expect(requests).toHaveLength(1)
    await expect(page.getByRole('table', { name: /每月账面资产/ }).locator('tbody tr')).toHaveCount(12)

    for (const [width, height] of [[1440, 900], [1024, 900], [768, 900], [430, 860], [390, 844], [320, 700]]) {
      await page.setViewportSize({ width: width!, height: height! })
      await plot.scrollIntoViewIfNeeded()
      const bounds = (await plot.boundingBox())!
      const dateBox = (await date.boundingBox())!
      const titleBox = (await toggle.boundingBox())!
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width!)
      expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(dateBox.x)
      expect(Math.abs(dateBox.y - titleBox.y)).toBeLessThan(24)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width!)
      await expect.poll(() => plot.locator('canvas').first().evaluate((canvas) => canvas.getBoundingClientRect().width))
        .toBeCloseTo(bounds.width, 0)
    }

    await plot.tap()
    const tooltip = page.locator('.ledger-wealth-tooltip')
    await expect(tooltip).toBeVisible()
    await expect(tooltip).toContainText(/\d{4}年\d{1,2}月/)
    await expect(tooltip).toContainText(/暂无账务历史|净资产/)
    const tooltipBox = (await tooltip.boundingBox())!
    expect(tooltipBox.x).toBeGreaterThanOrEqual(0)
    expect(tooltipBox.x + tooltipBox.width).toBeLessThanOrEqual(320)

    const year = date.locator('input')
    await page.setViewportSize({ width: 430, height: 860 })
    const dateControl = page.locator('.ledger-trend-date')
    const previousYear = Number(await year.inputValue()) - 1
    await expect(dateControl).toHaveCSS('opacity', '0')
    await dateControl.getByRole('button', { name: '选择选择趋势时间' }).tap()
    const panel = page.locator('.n-date-panel--month')
    await expect(panel).toBeVisible()
    await expect(dateControl).toHaveCSS('opacity', '1')
    await panel.locator('[data-n-date]').filter({ hasText: new RegExp(`^${previousYear}年?$`) }).tap()
    await expect(year).toHaveValue(String(previousYear))
    await expect.poll(() => new URL(requests.at(-1)!).searchParams.get('anchorDate')).toBe(`${previousYear}-12-31`)

    await year.fill('2000')
    await year.press('Enter')
    await expect.poll(() => new URL(requests.at(-1)!).searchParams.get('anchorDate')).toBe('2000-12-31')
    await expect(plot.locator('canvas')).toBeVisible()
    await plot.tap()
    await expect(tooltip).toHaveText(/2000年\d{1,2}月暂无账务历史/)
    await toggle.tap()
    await expect(title).toHaveText('收支趋势')
    await expect(year).toHaveValue('2000')
    await expect(page.getByTestId('ledger-cashflow-trend-canvas')).toBeVisible()

    await page.evaluate(() => localStorage.setItem('nuvyn.theme', 'dark'))
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await toggle.tap()
    await expect(title).toHaveText('资产趋势')
    await expect(toggle).toHaveCSS('color', await page.locator('h2#ledger-periods-title').evaluate((element) => getComputedStyle(element).color))
    await expect(plot.locator('canvas')).toBeVisible()
    await plot.tap()
    await expect(tooltip).toBeVisible()
    const expectedBackground = await plot.evaluate((element) => {
      const probe = document.createElement('span')
      probe.style.backgroundColor = 'var(--bg)'
      element.append(probe)
      const background = getComputedStyle(probe).backgroundColor
      probe.remove()
      return background
    })
    await expect(tooltip).toHaveCSS('background-color', expectedBackground)
    await toggle.tap()
    await expect(plot).toHaveCount(0)
    await expect(page.getByTestId('ledger-cashflow-trend-canvas')).toBeVisible()
  })
})

test('transaction recycle bin restores a deleted entry and lets the owner fully clean up a test account', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const suffix = Date.now()
  const accountName = `回收站账户 ${suffix}`
  const payee = `回收站测试交易 ${suffix}`
  const settingsResponse = await request.get('/api/ledger/settings')
  const { baseCurrency } = await settingsResponse.json()
  const accountCreate = await request.post('/api/ledger/accounts', {
    headers: { 'Idempotency-Key': `recycle-bin-account-${suffix}` },
    data: {
      name: accountName, type: 'bank', nature: 'asset', openingBalanceMinor: 0,
      openingDate: '2025-01-01', currency: baseCurrency,
    },
  })
  expect(accountCreate.status(), await accountCreate.text()).toBe(201)
  const account = await accountCreate.json()
  const categories = await request.get('/api/ledger/categories?kind=expense&includeArchived=false')
  const [category] = await categories.json()
  const created = await request.post('/api/ledger/transactions', {
    headers: { 'Idempotency-Key': `recycle-bin-transaction-${suffix}` },
    data: { type: 'expense', accountId: account.id, categoryId: category.id, amountMinor: 75, occurredAt: Date.now(), payee },
  })
  expect(created.status(), await created.text()).toBe(201)
  const transaction = await created.json() as LedgerTransactionDto
  const accountApi = `/api/ledger/accounts/${account.id}`
  const transactionApi = `/api/ledger/transactions/${transaction.id}`
  const softDelete = (expectedVersion: number) => request.delete(transactionApi, { data: { expectedVersion } })
  const history = async () => {
    const response = await request.get(`${accountApi}/transactions`)
    expect(response.status()).toBe(200)
    return response.json()
  }
  expect((await softDelete(transaction.version)).status()).toBe(200)
  expect(await history()).toMatchObject({ hasHistory: true, transactions: [] })
  const blocked = await request.delete(accountApi, { data: { expectedVersion: account.version } })
  expect(blocked.status()).toBe(409)
  expect(await blocked.json()).toMatchObject({ code: 'ledger-account-has-history' })

  await page.goto('/note')
  await page.locator('.navbar [data-testid="account-button"]').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await settings.getByRole('button', { name: '账本', exact: true }).click()
  const binNav = settings.getByRole('button', { name: /交易回收站|Transaction recycle bin/i })
  await binNav.click()
  const row = settings.getByRole('listitem').filter({ hasText: payee })
  await expect(row).toContainText(accountName)
  await expect(row).toContainText('剩余 30 天')
  const restoredResponse = page.waitForResponse((response) =>
    response.url().endsWith(`${transactionApi}/restore`) && response.status() === 200)
  await row.getByRole('button', { name: `恢复交易：${payee}` }).click()
  const restored = await (await restoredResponse).json()
  expect(restored).toMatchObject({ id: transaction.id, deletedAt: null, version: transaction.version + 2 })
  await expect(page.getByRole('dialog', { name: /恢复交易/ })).toHaveCount(0)
  await expect(row).toHaveCount(0)

  expect((await softDelete(restored.version)).status()).toBe(200)
  await settings.getByRole('button', { name: /交易分类|Transaction categories/i }).click()
  await binNav.click()
  await page.setViewportSize({ width: 430, height: 850 })
  await expect(row).toBeVisible()
  await expect.poll(() => row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  const purgeButton = row.getByRole('button', { name: `彻底删除交易：${payee}` })
  await purgeButton.click()
  const confirm = page.getByRole('dialog', { name: `彻底删除「${payee}」？` })
  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('此操作不可撤销，交易将永久从账本中移除。')
  await confirm.getByRole('button', { name: '取消', exact: true }).click()
  await expect(row).toBeVisible()

  await purgeButton.click()
  const purgeResponse = page.waitForResponse((response) => response.url().endsWith(`${transactionApi}/permanent`))
  await confirm.getByRole('button', { name: '彻底删除', exact: true }).click()
  expect((await purgeResponse).status()).toBe(200)
  await expect(row).toHaveCount(0)
  expect(await history()).toMatchObject({ hasHistory: false, account: { currentBalanceMinor: 0 } })

  await page.setViewportSize({ width: 1280, height: 850 })
  await page.goto(`/ledger/accounts/${account.id}`)
  await page.getByRole('button', { name: '归档账户', exact: true }).click()
  await page.getByRole('dialog', { name: `归档账户“${accountName}”？` }).getByRole('button', { name: /^(确定|确认|Confirm)$/i }).click()
  await expect(page.getByRole('button', { name: '删除账户', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '删除账户', exact: true }).click()
  const deleteResponse = page.waitForResponse((response) =>
    response.url().endsWith(accountApi) && response.request().method() === 'DELETE')
  await page.getByRole('dialog', { name: `永久删除“${accountName}”？` }).getByRole('button', { name: '永久删除', exact: true }).click()
  expect((await deleteResponse).status()).toBe(200)
  expect((await request.get(accountApi)).status()).toBe(404)
})

test('transaction recycle bin confirms clear once and reports retained records', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const occurredAt = Date.now() - 86_400_000
  const failedId = 'recycle-bin-protected-fixture'
  const safeId = 'recycle-bin-clear-fixture'
  let clearCalls = 0

  // Keep the shared browser suite's other transactions untouched. Owner API
  // integration tests separately exercise a real clear against SQLite.
  await page.route(/\/api\/ledger\/transactions\/recycle-bin(?:\?|$)/, async (route) => {
    if (route.request().method() === 'DELETE') {
      clearCalls += 1
      await route.fulfill({ json: { purgedCount: 1, failures: [{ transactionId: failedId, reason: 'adjustment-history' }] } })
      return
    }
    const legacy = new URL(route.request().url()).searchParams.get('legacy') === 'true'
    const common = {
      accountNames: ['清理测试账户'], categoryName: null, companionTombstone: false,
      relatedCount: 0, remainingDays: 29,
    }
    const commonTransaction = {
      amountMinor: 100, occurredAt, deletedAt: occurredAt, version: 2,
      createdAt: occurredAt, updatedAt: occurredAt, excludedFromStatistics: false,
      accountId: 'recycle-bin-account-fixture', location: '', note: '',
    }
    const safe = {
      ...common,
      batchId: 'clear-fixture-batch',
      purgeBlockedReason: null,
      transaction: { ...commonTransaction, type: 'expense', id: safeId, categoryId: 'fixture-category', payee: '待清理交易' },
    }
    const protectedAdjustment = {
      ...common,
      batchId: null,
      purgeBlockedReason: 'adjustment-history',
      transaction: {
        ...commonTransaction, type: 'adjustment', id: failedId,
        adjustmentCalculatedBalanceMinor: 0, adjustmentTargetBalanceMinor: 100,
      },
    }
    const entries = legacy ? [protectedAdjustment] : clearCalls === 0 ? [safe] : []
    await route.fulfill({ json: {
      entries, total: entries.length, canClear: clearCalls === 0, currency: 'CNY', timezone: 'Asia/Shanghai',
    } })
  })

  await page.goto('/note')
  await page.locator('.navbar [data-testid="account-button"]').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await settings.getByRole('button', { name: '账本', exact: true }).click()
  await settings.getByRole('button', { name: /交易回收站|Transaction recycle bin/i }).click()
  await expect(settings.getByText('已删除的交易将在 30 天后自动彻底删除。')).toBeVisible()
  await expect(settings.getByText('剩余 29 天', { exact: false })).toBeVisible()
  const clear = settings.getByRole('button', { name: '清空', exact: true })
  const dialog = page.getByRole('dialog', { name: '清空交易回收站？' })
  await clear.click()
  await expect(dialog).toContainText('回收站中的可清理交易将被永久删除，此操作不可撤销。')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  expect(clearCalls).toBe(0)
  await clear.click()
  await dialog.getByRole('button', { name: '清空', exact: true }).click()
  await expect(settings.getByText('已彻底删除 1 笔，1 笔未清理。', { exact: false })).toBeVisible()
  await expect(settings.getByRole('listitem').filter({ hasText: '待清理交易' })).toHaveCount(0)
  await expect(clear).toBeDisabled()
  expect(clearCalls).toBe(1)
  await settings.getByText('历史删除记录', { exact: true }).click()
  const protectedRow = settings.getByRole('listitem').filter({ hasText: '余额调整' })
  await expect(protectedRow).toContainText('余额调整记录须保留在账户历史中。')
  await expect(protectedRow.getByRole('button', { name: '彻底删除交易：余额调整' })).toBeDisabled()
})

test('transaction recycle bin presents verified totals and scrolls without a visible scrollbar', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const deletedAt = Date.now()
  const transfer = {
    id: 'display-repayment', type: 'transfer', transferKind: 'repayment', groupId: 'display-group',
    fromAccountId: 'display-bank', toAccountId: 'display-loan',
    amountMinor: 180_000, occurredAt: deletedAt, deletedAt, version: 2, excludedFromStatistics: false,
  }
  const row = {
    transaction: { ...transfer, bundle: { chargeMinor: -1, totalMinor: 179_999 } },
    batchId: 'display-batch', accountNames: ['展示账户', '展示贷款'], categoryName: null,
    companionTombstone: false, relatedCount: 1, remainingDays: 29, purgeBlockedReason: null,
  }
  await page.route(/\/api\/ledger\/transactions\/recycle-bin\?/, async (route) => {
    const query = new URL(route.request().url()).searchParams
    const legacy = query.get('legacy') === 'true'
    const entries = legacy ? [{ ...row, batchId: null, transaction: { ...transfer, id: 'legacy-repayment' } }]
      : Array.from({ length: query.get('offset') === '20' ? 1 : 20 }, (_, index) => ({
        ...row, transaction: { ...row.transaction, id: `repayment-${query.get('offset')}-${index}` },
      }))
    await route.fulfill({ json: { entries, total: legacy ? 1 : 21, canClear: true, currency: 'CNY', timezone: 'Asia/Shanghai' } })
  })

  await page.goto('/note')
  const openBin = async () => {
    await page.locator('.navbar [data-testid="account-button"]').click()
    await page.getByTestId('account-settings').click()
    const settings = page.locator('.settings-modal')
    await settings.getByRole('button', { name: '账本', exact: true }).click()
    await settings.getByRole('button', { name: /交易回收站|Transaction recycle bin/i }).click()
  }
  await openBin()
  const body = page.locator('.recycle-bin-body')
  const amount = body.locator('section .recycle-bin-amount').first()
  await expect(amount).toHaveText('¥1,799.99')
  await expect(amount).toHaveClass(/\bis-repayment\b/)
  const initialTheme = await page.locator('html').getAttribute('data-theme')
  expect(initialTheme).not.toBe('dark')
  await expect(body).toHaveCSS('scrollbar-width', 'none')
  await expect(body).toHaveCSS('overflow-y', 'auto')
  await body.hover()
  await page.mouse.wheel(0, 480)
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await body.focus()
  await body.press('Home')
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0)
  for (const width of [1280, 768, 430]) {
    await page.setViewportSize({ width, height: 760 })
    await expect.poll(() => body.evaluate((el) =>
      el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight)).toBe(true)
  }
  const touch = await page.context().newCDPSession(page)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  try {
    const bounds = (await body.boundingBox())!
    const x = bounds.x + bounds.width / 2
    const y = bounds.y + bounds.height / 2
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] })
    for (let step = 1; step <= 10; step++) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ id: 1, x, y: y - step * 24 }],
      })
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  } finally {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await touch.detach()
  }
  await page.setViewportSize({ width: 1280, height: 760 })

  await body.press('End')
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(480)
  await body.locator('.n-pagination').getByText('2', { exact: true }).click()
  await expect(body.locator('section li')).toHaveCount(1)
  await body.getByText('历史删除记录', { exact: true }).click()
  const legacy = body.locator('details li')
  await expect(legacy).toContainText('仅显示本金')
  await expect(legacy.locator('.recycle-bin-amount')).toHaveText('¥1,800')

  await page.evaluate(() => localStorage.setItem('nuvyn.theme', 'dark'))
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await openBin()
  await expect(amount).toHaveText('¥1,799.99')
  await expect(amount).toHaveCSS('color', 'rgb(167, 139, 250)')
  await expect(body).toHaveCSS('scrollbar-width', 'none')
})

function pickFinanceCalendarMockDates(transactionDate: string, visibleDates: readonly string[]) {
  const month = transactionDate.slice(0, 7)
  return visibleDates
    .filter(date => date.slice(0, 7) === month && date !== transactionDate)
    .slice(0, 6)
}

test('Finance Calendar mock dates do not collide with transactions on days 1 through 7', () => {
  for (const month of ['2026-02', '2026-12']) {
    const visibleDates = calendarVisibleDates(`${month}-01`, 'en')
    for (let day = 1; day <= 7; day += 1) {
      const transactionDate = `${month}-${String(day).padStart(2, '0')}`
      const mockDates = pickFinanceCalendarMockDates(transactionDate, visibleDates)
      expect(mockDates, transactionDate).toHaveLength(6)
      expect(new Set([transactionDate, ...mockDates]).size, transactionDate).toBe(7)
      expect(mockDates.every(date => date.slice(0, 7) === month), transactionDate).toBe(true)
    }
  }
})

test('Finance Calendar separates repayment interest and discounts without changing their details', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const { timezone, currency } = await ensurePeriodNavigationFixtures(request)
  const occurredAt = Date.now()
  const key = `calendar-repayment-${occurredAt}`
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(occurredAt))
  const date = ['year', 'month', 'day'].map(part => dateParts.find(item => item.type === part)!.value).join('-')
  const createAccount = async (role: string, type: 'bank' | 'loan', nature: 'asset' | 'liability') => {
    const response = await request.post('/api/ledger/accounts', {
      data: { name: `${role}-${key}`, type, nature, openingBalanceMinor: 1_000_000, openingDate: '2026-01-01', currency },
      headers: { 'Idempotency-Key': `${key}-account-${role}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    return await response.json() as { id: string }
  }
  const from = await createAccount('source', 'bank', 'asset')
  const to = await createAccount('loan', 'loan', 'liability')
  const repayments: LedgerTransactionDto[] = []
  const companionIds: string[] = []
  for (const [index, [amountMinor, feeMinor]] of [[165_768, 6535], [180_000, -1], [15_000, 0]].entries()) {
    const response = await request.post('/api/ledger/transactions', {
      data: { type: 'transfer', transferKind: 'repayment', fromAccountId: from.id, toAccountId: to.id, amountMinor, feeMinor, occurredAt },
      headers: { 'Idempotency-Key': `${key}-repayment-${index}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    const transaction = await response.json() as LedgerTransactionDto
    repayments.push(transaction)
    if (feeMinor) {
      expect(transaction.groupId).toBeDefined()
      const group = await request.get(`/api/ledger/transactions?groupId=${transaction.groupId}`)
      expect(group.status()).toBe(200)
      const { transactions } = await group.json() as LedgerTransactionPageDto
      const companion = transactions.find(member => member.id !== transaction.id)
      expect(companion).toBeDefined()
      companionIds.push(companion!.id)
    }
  }

  await page.setViewportSize({ width: 1280, height: 760 })
  await page.goto('/ledger/calendar')
  const cell = page.locator(`.ledger-finance-month-calendar [data-date="${date}"] .life-date-action`)
  await cell.click()
  const day = page.getByTestId('ledger-finance-day-dialog')
  const allRows = day.locator('[data-transaction-id]')
  const rowsFor = (transaction: LedgerTransactionDto) => day.locator(`[data-transaction-id="${transaction.id}"]`)
  const [interest, discount, free] = repayments
  const [interestRows, discountRows, freeRows] = [rowsFor(interest!), rowsFor(discount!), rowsFor(free!)]
  const value = '.ledger-finance-day-transaction-amount'
  await expect(interestRows).toHaveCount(2)
  await expect(discountRows).toHaveCount(2)
  await expect(freeRows).toHaveCount(1)
  const ids = await allRows.evaluateAll(elements => elements.map(element => element.getAttribute('data-transaction-id')))
  for (const transaction of [interest!, discount!]) {
    expect(ids.lastIndexOf(transaction.id)).toBe(ids.indexOf(transaction.id) + 1)
  }
  for (const id of companionIds) expect(ids).not.toContain(id)
  await expect(day.locator('.ledger-finance-day-list-heading span')).toHaveText(String(ids.length))
  await expect(interestRows.first().locator(value)).toHaveText(formatLedgerMoney(165_768, currency))
  await expect(interestRows.first().locator(value)).toHaveClass(/\bis-repayment\b/)
  await expect(interestRows.last().locator(value)).toHaveText(`−${formatLedgerMoney(6535, currency)}`)
  await expect(interestRows.last().locator(value)).toHaveClass(/\bis-expense\b/)
  await expect(interestRows.last().locator('strong')).toHaveText(/^(还款利息|Repayment interest)$/)
  await expect(interestRows.last().locator('small')).toContainText(`source-${key}`)
  await expect(discountRows.last().locator(value)).toHaveText(`+${formatLedgerMoney(1, currency)}`)
  await expect(discountRows.last().locator(value)).toHaveClass(/\bis-expense\b/)
  await expect(discountRows.last().locator('strong')).toHaveText(/^(还款优惠|Repayment discount)$/)
  await expect(freeRows.first().locator(value)).toHaveText(formatLedgerMoney(15_000, currency))

  const detail = page.getByTestId('ledger-transaction-detail-sheet')
  for (const [target, total, label, charge] of [
    [interestRows.first(), 172_303, /^(利息|Interest)$/, 6535],
    [interestRows.last(), 172_303, /^(利息|Interest)$/, 6535],
    [discountRows.last(), 179_999, /^(优惠|Discount)$/, 1],
    [freeRows.first(), 15_000, /^(利息|Interest|优惠|Discount)$/, 0],
  ] as const) {
    await target.click()
    await expect(detail.locator('.n-statistic-value__content')).toHaveText(formatLedgerMoney(total, currency))
    const chargeLabel = detail.getByText(label)
    if (charge) {
      await expect(detail.locator('.ledger-detail-row').filter({ has: page.getByText(label) }).locator('strong'))
        .toHaveText(formatLedgerMoney(charge, currency))
    } else {
      await expect(chargeLabel).toHaveCount(0)
    }
    await detail.getByRole('button', { name: '关闭交易详情' }).click()
    await expect(detail).toHaveCount(0)
    await expect(day).toBeVisible()
  }

  await page.keyboard.press('Escape')
  await expect(day).toBeHidden()
  if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.setViewportSize({ width: 430, height: 760 })
  await cell.click()
  const list = day.locator('.ledger-finance-day-transactions')
  await expect(list).toHaveCSS('scrollbar-width', 'none')
  const geometry = await list.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }))
  expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1)
  const summary = day.getByTestId('ledger-finance-day-summary')
  for (const [row, kind] of [[interestRows.first(), 'repayment'], [interestRows.last(), 'expense']] as const) {
    const color = await summary.locator(`.is-${kind} strong`).evaluate(element => getComputedStyle(element).color)
    await expect(row.locator(value)).toHaveCSS('color', color)
  }
})

test('Finance Calendar isolates server totals and preserves day transaction handoff', async ({ page, request }, testInfo) => {
  await ensureLedgerDashboardFixtures(request)
  const { categoryId, timezone, currency } = await ensurePeriodNavigationFixtures(request)
  const suffix = Date.now()
  const key = `finance-calendar-${suffix}`
  const occurredAt = Date.now()
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(occurredAt))
  const date = `${dateParts.find(part => part.type === 'year')!.value}-${dateParts.find(part => part.type === 'month')!.value}-${dateParts.find(part => part.type === 'day')!.value}`
  const month = date.slice(0, 7)
  const gridLocale = await page.evaluate(() => navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en')
  const visibleDates = calendarVisibleDates(`${month}-01`, gridLocale)
  expect(visibleDates).toHaveLength(42)
  const visibleStartDate = visibleDates[0]!
  const visibleEndDate = visibleDates[41]!
  type CalendarDay = { date: string; incomeMinor: number; expenseMinor: number; repaymentMinor: number }
  type CalendarProjection = {
    month: string; visibleStartDate: string; visibleEndDate: string; currency: string
    incomeMinor: number; expenseMinor: number; repaymentMinor: number; days: CalendarDay[]
  }
  const loadProjection = async (): Promise<CalendarProjection> => {
    const response = await request.get(`/api/ledger/finance-calendar?month=${month}&from=${visibleStartDate}&to=${visibleEndDate}`)
    expect(response.status(), await response.text()).toBe(200)
    return await response.json() as CalendarProjection
  }
  const baseline = await loadProjection()
  const baselineDay = baseline.days.find(candidate => candidate.date === date)
    ?? { date, incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0 }

  const createAccount = async (role: string, type: 'bank' | 'loan', nature: 'asset' | 'liability') => {
    const response = await request.post('/api/ledger/accounts', {
      data: {
        name: `${key}-${role}`, type, nature, openingBalanceMinor: 1_000_000,
        openingDate: '2026-01-01', currency, note: '',
      },
      headers: { 'Idempotency-Key': `${key}-account-${role}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    return await response.json() as { id: string }
  }
  const source = await createAccount('source', 'bank', 'asset')
  const recipient = await createAccount('recipient', 'bank', 'asset')
  const loan = await createAccount('loan', 'loan', 'liability')
  const incomeCategoriesResponse = await request.get('/api/ledger/categories?kind=income')
  expect(incomeCategoriesResponse.status()).toBe(200)
  const incomeCategories = await incomeCategoriesResponse.json() as Array<{ id: string; archivedAt: number | null }>
  let incomeCategoryId = incomeCategories.find(candidate => candidate.archivedAt === null)?.id
  if (!incomeCategoryId) {
    const response = await request.post('/api/ledger/categories', {
      data: { kind: 'income', name: `${key}-income-category` },
      headers: { 'Idempotency-Key': `${key}-income-category` },
    })
    expect(response.status(), await response.text()).toBe(201)
    incomeCategoryId = (await response.json() as { id: string }).id
  }
  const createTransaction = async (data: Record<string, unknown>, id: string) => {
    const response = await request.post('/api/ledger/transactions', {
      data,
      headers: { 'Idempotency-Key': `${key}-${id}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    return await response.json() as LedgerTransactionDto
  }
  const createdTransactions = [
    await createTransaction({ type: 'income', amountMinor: 50_000, accountId: source.id, categoryId: incomeCategoryId, occurredAt, payee: `${key}-income`, note: '' }, 'income'),
    await createTransaction({ type: 'expense', amountMinor: 12_345, accountId: source.id, categoryId, occurredAt, payee: `${key}-expense`, note: '' }, 'expense'),
    await createTransaction({ type: 'transfer', transferKind: 'repayment', amountMinor: 30_000, feeMinor: 425, fromAccountId: source.id, toAccountId: loan.id, occurredAt, payee: `${key}-repayment`, note: '' }, 'repayment-interest'),
    await createTransaction({ type: 'transfer', transferKind: 'repayment', amountMinor: 18_000, feeMinor: -1, fromAccountId: source.id, toAccountId: loan.id, occurredAt, payee: `${key}-repayment-rebate`, note: '' }, 'repayment-rebate'),
    await createTransaction({ type: 'transfer', transferKind: 'withdrawal', amountMinor: 10_000, feeMinor: 200, feeMode: 'extra', fromAccountId: source.id, toAccountId: recipient.id, occurredAt, payee: `${key}-withdrawal-extra`, note: '' }, 'withdrawal-extra'),
    await createTransaction({ type: 'transfer', transferKind: 'withdrawal', amountMinor: 10_000, feeMinor: 200, feeMode: 'deducted', fromAccountId: source.id, toAccountId: recipient.id, occurredAt, payee: `${key}-withdrawal-deducted`, note: '' }, 'withdrawal-deducted'),
    await createTransaction({ type: 'transfer', transferKind: 'general', amountMinor: 8_825, fromAccountId: source.id, toAccountId: recipient.id, occurredAt, payee: `${key}-transfer`, note: '' }, 'transfer'),
  ]

  const projection = await loadProjection()
  const day = projection.days.find(candidate => candidate.date === date)
  expect(day).toBeTruthy()
  if (!day) throw new Error('Finance Calendar projection omitted the fixture date')
  const expectedDelta = { incomeMinor: 50_000, expenseMinor: 13_169, repaymentMinor: 48_000 }
  expect(projection.incomeMinor - baseline.incomeMinor).toBe(expectedDelta.incomeMinor)
  expect(projection.expenseMinor - baseline.expenseMinor).toBe(expectedDelta.expenseMinor)
  expect(projection.repaymentMinor - baseline.repaymentMinor).toBe(expectedDelta.repaymentMinor)
  expect(day.incomeMinor - baselineDay.incomeMinor).toBe(expectedDelta.incomeMinor)
  expect(day.expenseMinor - baselineDay.expenseMinor).toBe(expectedDelta.expenseMinor)
  expect(day.repaymentMinor - baselineDay.repaymentMinor).toBe(expectedDelta.repaymentMinor)
  expect((day.expenseMinor + day.repaymentMinor) - (baselineDay.expenseMinor + baselineDay.repaymentMinor)).toBe(61_169)

  // Mock amount formatting without replacing the real transaction day or adjacent-month cells.
  const mockDates = pickFinanceCalendarMockDates(date, visibleDates)
  const [unevenDate, subunitDate, expenseOnlyDate, mixedMetricsDate, allZeroDate, negativeExpenseDate] = mockDates
  expect(mockDates, 'Finance Calendar needs six mock dates').toHaveLength(6)
  expect(new Set([date, ...mockDates]).size, 'Real and mock dates must be unique').toBe(7)
  expect(mockDates.every(mockDate => mockDate.slice(0, 7) === month), 'Mock dates must stay in the test month').toBe(true)
  const previousMonthDate = projection.days.find(candidate => candidate.date.slice(0, 7) < month)?.date
  const nextMonthDate = projection.days.find(candidate => candidate.date.slice(0, 7) > month)?.date
  // Reuse the already-verified real projection for this exact grid. The
  // route only overlays formatting fixtures; it must not hold a fetched
  // APIResponse open across the calendar’s final navigation or page teardown.
  const presentationProjection = (() => {
    const unit = 10 ** currencyExponentFor(currency)
    const unevenDay = {
      date: unevenDate, incomeMinor: 1000 * unit, expenseMinor: 437_000 * unit, repaymentMinor: 0,
    }
    const subunitDay = {
      date: subunitDate, incomeMinor: unit - 1, expenseMinor: unit, repaymentMinor: 0,
    }
    const expenseOnlyDay = {
      date: expenseOnlyDate, incomeMinor: 0, expenseMinor: 10 * unit, repaymentMinor: 0,
    }
    const mixedMetricsDay = {
      date: mixedMetricsDate, incomeMinor: 13_697 * unit, expenseMinor: 798 * unit, repaymentMinor: 3_000 * unit,
    }
    const allZeroDay = { date: allZeroDate, incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0 }
    const negativeExpenseDay = { date: negativeExpenseDate, incomeMinor: 0, expenseMinor: -1, repaymentMinor: 0 }
    const previousMonthIncome = 15_800 * unit
    const nextMonthExpense = 4_370_000 * unit
    return {
      ...projection,
      days: projection.days.map(candidate => {
        if (candidate.date === unevenDate) return unevenDay
        if (candidate.date === subunitDate) return subunitDay
        if (candidate.date === expenseOnlyDate) return expenseOnlyDay
        if (candidate.date === mixedMetricsDate) return mixedMetricsDay
        if (candidate.date === allZeroDate) return allZeroDay
        if (candidate.date === negativeExpenseDate) return negativeExpenseDay
        if (candidate.date === previousMonthDate) return { ...candidate, incomeMinor: previousMonthIncome }
        if (candidate.date === nextMonthDate) return { ...candidate, expenseMinor: nextMonthExpense }
        return candidate
      }),
    }
  })()
  await page.route(url => url.pathname === '/api/ledger/finance-calendar'
    && url.searchParams.get('month') === month
    && url.searchParams.get('from') === visibleStartDate
    && url.searchParams.get('to') === visibleEndDate,
  route => route.fulfill({ status: 200, json: presentationProjection }))

  await page.goto('/ledger')
  await expect(page.getByTestId('ledger-page')).toBeVisible()
  const toggle = page.getByTestId('ledger-finance-calendar-toggle')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.click()
  await expect(page).toHaveURL(/\/ledger\/calendar$/)

  const calendar = page.getByTestId('ledger-finance-calendar-page')
  await expect(calendar.getByTestId('ledger-finance-calendar-month-summary')).toHaveCount(0)
  await expect(calendar.locator('.ledger-finance-month-calendar .life-date')).toHaveCount(42)
  const headerGeometry = await calendar.locator('.ledger-finance-month-calendar .n-calendar-header').evaluate(header => {
    const title = header.querySelector<HTMLElement>('.n-calendar-header__title')!
    return { height: getComputedStyle(header).flexBasis, rows: getComputedStyle(title).gridTemplateRows }
  })
  expect(headerGeometry).toEqual({ height: '98px', rows: '72px 26px' })
  for (const viewport of [
    { width: 320, height: 480 },
    { width: 390, height: 568 },
    { width: 768, height: 600 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(viewport)
    await calendar.locator('.life-month-picker').click()
    const monthPanel = page.locator('.n-date-panel:visible').last()
    await expect(monthPanel).toBeVisible()
    const bounds = (await monthPanel.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(-1)
    expect(bounds.y).toBeGreaterThanOrEqual(-1)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width + 1)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height + 1)
    await page.keyboard.press('Escape')
    await expect(monthPanel).toHaveCount(0)
  }
  await page.setViewportSize({ width: 1280, height: 760 })
  const calendarViewport = await page.evaluate(() => {
    const page = document.querySelector<HTMLElement>('.ledger-finance-calendar-page')!
    const host = document.querySelector<HTMLElement>('.ledger-finance-calendar-host')!
    const cells = [...document.querySelectorAll<HTMLElement>(
      '.ledger-finance-month-calendar .n-calendar-cell, .ledger-finance-month-calendar .shared-month-calendar-supplement-cell',
    )]
    const firstDateCell = cells[0]!.getBoundingClientRect()
    const lastDateCell = cells[cells.length - 1]!.getBoundingClientRect()
    const rowTops = [...new Set(cells.map(cell => Math.round(cell.getBoundingClientRect().top * 10) / 10))]
    const rowHeights = rowTops.map(top => Math.max(...cells
      .filter(cell => Math.abs(cell.getBoundingClientRect().top - top) < 0.2)
      .map(cell => cell.getBoundingClientRect().height)))
    return {
      viewport: window.innerHeight,
      document: document.documentElement.scrollHeight,
      page: { top: page.getBoundingClientRect().top, bottom: page.getBoundingClientRect().bottom, height: page.getBoundingClientRect().height },
      host: { top: host.getBoundingClientRect().top, bottom: host.getBoundingClientRect().bottom, height: host.getBoundingClientRect().height },
      header: document.querySelector<HTMLElement>('.ledger-finance-month-calendar .n-calendar-header')!.getBoundingClientRect().height,
      dates: lastDateCell.bottom - firstDateCell.top,
      rowHeights,
    }
  })
  expect(calendarViewport.rowHeights).toHaveLength(6)
  expect(Math.max(...calendarViewport.rowHeights) - Math.min(...calendarViewport.rowHeights)).toBeLessThan(0.6)
  expect(Math.min(...calendarViewport.rowHeights)).toBeGreaterThanOrEqual(80)
  expect(Math.max(...calendarViewport.rowHeights)).toBeLessThanOrEqual(80)
  expect(calendarViewport.dates).toBeGreaterThanOrEqual(480)
  expect(calendarViewport.dates).toBeLessThanOrEqual(792)
  expect(calendarViewport.host.bottom, JSON.stringify(calendarViewport)).toBeLessThanOrEqual(calendarViewport.viewport)

  const setTheme = async (theme: 'light' | 'dark') => {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  }
  const selectedCell = page.locator(`.ledger-finance-month-calendar [data-date="${date}"]`)
  const expectedCalendarLabels = (minor: number) => {
    if (minor === 0 || Math.abs(minor) < 10 ** currencyExponentFor(currency)) return ['']
    const prefix = minor > 0 ? '+' : ''
    return ['zh-CN', 'en-US'].flatMap(locale => (
      formatLedgerCalendarAmountCandidates(minor, currency, locale).map(candidate => `${prefix}${candidate}`)
    ))
  }
  const expectedIncomeLabels = expectedCalendarLabels(day.incomeMinor)
  const expectedOutflowLabels = expectedCalendarLabels(-ledgerPresentationOutflowMinor(day))
  const measureAmountGeometry = async (cellLocator = selectedCell) => cellLocator.evaluate(cell => {
    const slot = cell.querySelector<HTMLElement>('.life-marker-slot')!
    const slotRect = slot.getBoundingClientRect()
    const values = [...cell.querySelectorAll<HTMLElement>('.ledger-finance-calendar-day-values > span')]
    const measured = values.map(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const rect = range.getBoundingClientRect()
      const labelWidth = element.getBoundingClientRect().width
      return {
        text: element.textContent?.trim() ?? '', left: rect.left, right: rect.right,
        width: rect.width, labelWidth,
        withinSlot: rect.left >= slotRect.left - 1 && rect.right <= slotRect.right + 1,
        noEllipsis: !element.textContent?.includes('…') && !element.textContent?.includes('...'),
        validAmount: /^[+-]?\d[\d,]*(?:\.\d{1,2}[KMB]|[KMB])?$/.test(element.textContent?.trim() ?? ''),
      }
    })
    const income = values.find(element => element.classList.contains('is-income'))
    const outflow = values.find(element => element.classList.contains('is-outflow'))
    const rangeOf = (element: HTMLElement | undefined) => {
      if (!element) return null
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getBoundingClientRect()
    }
    const incomeBounds = rangeOf(income)
    const outflowBounds = rangeOf(outflow)
    return {
      measured,
      incomeText: income?.textContent?.trim() ?? '',
      outflowText: outflow?.textContent?.trim() ?? '',
      overlap: Boolean(incomeBounds && outflowBounds && incomeBounds.right > outflowBounds.left),
    }
  })

  if (previousMonthDate) {
    const adjacentIncome = calendar.locator(`.life-date[data-date="${previousMonthDate}"] .ledger-finance-calendar-day-values`)
    await expect(adjacentIncome.locator('.is-income')).toBeVisible()
    await expect(adjacentIncome).toHaveClass(/\bis-adjacent-month\b/)
    await expect(adjacentIncome.locator('.is-income')).toHaveCSS('opacity', '0.58')
  }
  if (nextMonthDate) {
    const adjacentOutflow = calendar.locator(`.life-date[data-date="${nextMonthDate}"] .ledger-finance-calendar-day-values`)
    await expect(adjacentOutflow.locator('.is-outflow')).toBeVisible()
    await expect(adjacentOutflow).toHaveClass(/\bis-adjacent-month\b/)
    await expect(adjacentOutflow.locator('.is-outflow')).toHaveCSS('opacity', '0.58')
  }
  const subunitCell = calendar.locator(`.life-date[data-date="${subunitDate}"]`)
  await expect(subunitCell.locator('.is-income')).toHaveCount(0)
  await expect(subunitCell.locator('.is-outflow')).toHaveText('-1')
  expect(await subunitCell.locator('.life-date-action').getAttribute('aria-label'))
    .toContain(formatLedgerMoney(10 ** currencyExponentFor(currency) - 1, currency))

  const readDayLabel = async (targetDate: string) => {
    const action = calendar.locator(`.life-date[data-date="${targetDate}"] .life-date-action`)
    const attributes = await action.evaluate(element => ({
      ariaLabel: element.getAttribute('aria-label'),
      title: element.getAttribute('title'),
    }))
    expect(attributes.title).toBe(attributes.ariaLabel)
    return attributes.ariaLabel ?? ''
  }
  const mixedMetricsLabel = await readDayLabel(mixedMetricsDate)
  const mixedParts = mixedMetricsLabel.split('，')
  expect(mixedParts).toHaveLength(4)
  expect(mixedParts[0]).toBe(mixedMetricsDate)
  const incomeAmount = formatLedgerMoney(13_697 * 10 ** currencyExponentFor(currency), currency)
  const expenseAmount = formatLedgerMoney(798 * 10 ** currencyExponentFor(currency), currency)
  const repaymentAmount = formatLedgerMoney(3_000 * 10 ** currencyExponentFor(currency), currency)
  const fieldName = (part: string, amount: string) => {
    expect(part.endsWith(amount)).toBe(true)
    return part.slice(0, -amount.length).trim()
  }
  const incomeLabel = fieldName(mixedParts[1]!, incomeAmount)
  const expenseLabel = fieldName(mixedParts[2]!, expenseAmount)
  const repaymentLabel = fieldName(mixedParts[3]!, repaymentAmount)
  expect(incomeLabel).toMatch(/^(Income|收入)$/)
  expect(expenseLabel).toMatch(/^(Expenses?|支出)$/)
  expect(repaymentLabel).toMatch(/^(Repayments?|还款)$/)
  expect(mixedParts.slice(1)).toEqual([
    `${incomeLabel} ${incomeAmount}`,
    `${expenseLabel} ${expenseAmount}`,
    `${repaymentLabel} ${repaymentAmount}`,
  ])
  expect(await readDayLabel(expenseOnlyDate)).toBe(
    `${expenseOnlyDate}，${expenseLabel} ${formatLedgerMoney(10 * 10 ** currencyExponentFor(currency), currency)}`,
  )
  expect(await readDayLabel(subunitDate)).toBe([
    subunitDate,
    `${incomeLabel} ${formatLedgerMoney(10 ** currencyExponentFor(currency) - 1, currency)}`,
    `${expenseLabel} ${formatLedgerMoney(10 ** currencyExponentFor(currency), currency)}`,
  ].join('，'))
  expect(await readDayLabel(negativeExpenseDate)).toBe(
    `${negativeExpenseDate}，${expenseLabel} ${formatLedgerMoney(-1, currency)}`,
  )
  expect(await readDayLabel(allZeroDate)).toBe(allZeroDate)

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    for (const width of [1920, 1440, 1280, 1024, 768, 430, 390, 320]) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 760 })
      await expect(calendar.locator('.ledger-finance-month-calendar .life-date')).toHaveCount(42)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${theme} ${width}px Finance Calendar must not overflow`).toBe(true)
      await expect.poll(async () => {
        const geometry = await measureAmountGeometry()
        const result = {
          valid: geometry.measured.every(value => value.withinSlot && value.noEllipsis && value.validAmount && value.width <= value.labelWidth + 1)
            && !geometry.overlap
            && (day.incomeMinor === 0 && ledgerPresentationOutflowMinor(day) === 0
              || Boolean(geometry.incomeText || geometry.outflowText))
            && (!geometry.incomeText || expectedIncomeLabels.includes(geometry.incomeText))
            && (!geometry.outflowText || expectedOutflowLabels.includes(geometry.outflowText))
            && (width <= 390 || (expectedIncomeLabels.includes(geometry.incomeText)
              && expectedOutflowLabels.includes(geometry.outflowText))),
          ...geometry,
        }
        return JSON.stringify(result)
      }, `${theme} ${width}px calendar amount geometry`).toContain('"valid":true')
      const geometry = await measureAmountGeometry()
      expect(geometry.measured.every(value => value.withinSlot && value.noEllipsis && value.validAmount && value.width <= value.labelWidth + 1), `${theme} ${width}px: ${JSON.stringify(geometry.measured)}`).toBe(true)
      expect(geometry.overlap, `${theme} ${width}px: ${JSON.stringify(geometry.measured)}`).toBe(false)
      if (width === 390 || width === 320) {
        const unevenCell = calendar.locator(`.life-date[data-date="${unevenDate}"]`)
        await expect.poll(async () => {
          const { incomeText, outflowText, measured, overlap } = await measureAmountGeometry(unevenCell)
          return {
            incomeText,
            outflowFits: width === 390
              ? outflowText === '-437K'
              : ['-437,000', '-437000', '-437K'].includes(outflowText),
            fits: !overlap && measured.every(value => value.withinSlot && value.width <= value.labelWidth + 1),
          }
        }, `${theme} ${width}px uneven amounts`).toEqual({
          incomeText: width === 390 ? '+1K' : '',
          outflowFits: true,
          fits: true,
        })
      }
      if ([1440, 768, 390].includes(width)) {
        await testInfo.attach(`ledger-finance-calendar-${theme}-${width}.png`, { body: await page.screenshot(), contentType: 'image/png' })
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 760 })
  await setTheme('light')
  await page.screenshot({ path: testInfo.outputPath('ledger-finance-calendar.png'), fullPage: true, animations: 'disabled' })

  await selectedCell.locator('.life-date-action').click()
  const dayDialog = page.getByTestId('ledger-finance-day-dialog')
  await expect(dayDialog).toBeVisible()
  await expect(selectedCell).not.toHaveClass(/\bselected\b/)
  const daySummary = dayDialog.getByTestId('ledger-finance-day-summary')
  await expect(daySummary.locator('.is-income strong')).toHaveText(formatLedgerMoney(day.incomeMinor, currency))
  await expect(daySummary.locator('.is-expense strong')).toHaveText(formatLedgerMoney(day.expenseMinor, currency))
  await expect(daySummary.locator('.is-repayment strong')).toHaveText(formatLedgerMoney(day.repaymentMinor, currency))
  const row = dayDialog.locator('[data-transaction-id]').filter({ hasText: key })
  await expect(row.and(dayDialog.locator('[data-transaction-id]:not([data-repayment-charge])'))).toHaveCount(createdTransactions.length)
  await expect(row.and(dayDialog.locator('[data-repayment-charge]'))).toHaveCount(2)
  await expect(row.filter({ hasText: `${key}-transfer` })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('ledger-finance-calendar-day.png'), fullPage: true, animations: 'disabled' })
  await row.filter({ hasText: `${key}-expense` }).click()

  const detail = page.getByTestId('ledger-transaction-detail-sheet')
  await expect(detail).toBeVisible()
  await expect(detail.getByText(`${key}-expense`, { exact: true })).toBeVisible()
  await detail.getByRole('button', { name: '关闭交易详情' }).click()
  await expect(detail).toHaveCount(0)
  await expect(dayDialog).toBeVisible()
  await row.filter({ hasText: `${key}-expense` }).click()
  await detail.getByRole('button', { name: '再记一笔' }).click()
  const entry = page.getByTestId('ledger-transaction-sheet')
  await expect(entry).toBeVisible()
  await expect(detail).toHaveCount(0)
  await expect(dayDialog).toBeHidden()
  await expect(entry.locator('input[name="amount"]')).toHaveValue('123.45')
  await page.keyboard.press('Escape')
  await expect(entry).toBeHidden()
  await expect(dayDialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dayDialog).toBeHidden()
  await expect(selectedCell).not.toHaveClass(/\bselected\b/)
  await expect(selectedCell.locator('.life-date-action')).toHaveAttribute('aria-pressed', 'false')
  await expect(selectedCell).toHaveClass(/\btoday\b/)

  const adjacentDateCell = page.locator('.ledger-finance-month-calendar .life-date[data-in-current-month="false"]').first()
  const adjacentDate = (await adjacentDateCell.getAttribute('data-date'))!
  await adjacentDateCell.locator('.life-date-action').click()
  await expect(calendar.locator('.life-month-label')).toHaveAttribute('data-month', adjacentDate.slice(0, 7))
  await expect(dayDialog).toBeVisible()
  await expect(dayDialog.getByTestId('ledger-finance-day-summary')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dayDialog).toBeHidden()

  const monthLabel = calendar.locator('.life-month-label')
  await calendar.locator('.n-calendar-header__extra .n-button:last-child').click()
  const monthToRetain = await monthLabel.getAttribute('data-month')
  await toggle.click()
  await expect(page).toHaveURL(/\/ledger$/)
  await toggle.click()
  await expect(page).toHaveURL(/\/ledger\/calendar$/)
  await expect(monthLabel).toHaveAttribute('data-month', monthToRetain ?? '')
  await page.unrouteAll({ behavior: 'wait' })
})
