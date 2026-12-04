import { expect, test, type Locator } from './fixtures/auth'
import { prepareDiaryCalendarGrid } from './helpers/diary-calendar-grid'
import { unlockDiary } from './helpers/diary-life'
import { ensureLedgerDashboardFixtures } from './helpers/ledger-live'
import { selectWorkspace } from './helpers/workspace-navigation'

async function calendarGeometry(calendar: Locator) {
  await expect(calendar.locator('.life-date')).toHaveCount(42)
  return calendar.evaluate(root => {
    const surface = root.closest('main')!
    const rect = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return [x, y, width, height]
    }
    const first = root.querySelector('.life-date')!
    const last = [...root.querySelectorAll('.life-date')].at(-1)!
    return {
      surface: rect(surface),
      month: rect(root.querySelector('.life-month-label')!),
      weekdays: [...root.querySelectorAll('.life-weekdays > span')].flatMap(rect),
      grid: [first.getBoundingClientRect().top, last.getBoundingClientRect().bottom],
      cells: [...root.querySelectorAll('.life-date')].flatMap(rect),
    }
  })
}

type CalendarGeometry = Awaited<ReturnType<typeof calendarGeometry>>

function expectMatchingGeometry(actual: CalendarGeometry, expected: CalendarGeometry) {
  for (const key of Object.keys(expected) as (keyof CalendarGeometry)[]) {
    expect(actual[key]).toHaveLength(expected[key].length)
    const difference = Math.max(...actual[key].map((value, index) => Math.abs(value - expected[key][index]!)))
    expect(difference, `${key} geometry differs by ${difference} CSS px`).toBeLessThanOrEqual(1)
  }
}

async function measureResponsiveCalendar(calendar: Locator) {
  return await calendar.evaluate(root => {
    const main = root.closest<HTMLElement>('main.calendar-layout')
    if (!main) throw new Error('Calendar page surface is missing')
    const cells = [...root.querySelectorAll<HTMLElement>('.life-date')]
    const rect = (element: Element) => {
      const bounds = element.getBoundingClientRect()
      return { x: bounds.x, y: bounds.y, right: bounds.right, bottom: bounds.bottom, width: bounds.width, height: bounds.height }
    }
    const unique = (values: number[]) => [...new Set(values.map(value => Math.round(value * 10) / 10))].sort((left, right) => left - right)
    const cellRects = cells.map(rect)
    const rowTops = unique(cellRects.map(cell => cell.y))
    const columnLefts = unique(cellRects.map(cell => cell.x))
    const rowHeights = rowTops.map(top => Math.max(...cellRects.filter(cell => Math.abs(cell.y - top) < 0.2).map(cell => cell.height)))
    const columnWidths = columnLefts.map(left => Math.max(...cellRects.filter(cell => Math.abs(cell.x - left) < 0.2).map(cell => cell.width)))
    const shell = rect(root)
    const mainBounds = main.getBoundingClientRect()
    const mainStyle = getComputedStyle(main)
    const contentWidth = main.clientWidth - Number.parseFloat(mainStyle.paddingLeft) - Number.parseFloat(mainStyle.paddingRight)
    const maxScroll = Math.max(0, main.scrollHeight - main.clientHeight)
    const initialScrollTop = main.scrollTop
    const initialFirstCellTop = cells[0]!.getBoundingClientRect().top
    const initialLastCellBottom = cells.at(-1)!.getBoundingClientRect().bottom
    main.scrollTop = maxScroll
    const lastCellBottomAfterScroll = cells.at(-1)!.getBoundingClientRect().bottom
    const usableTop = mainBounds.top + Number.parseFloat(mainStyle.paddingTop)
    const usableBottom = mainBounds.bottom - Number.parseFloat(mainStyle.paddingBottom)
    main.scrollTop = initialScrollTop
    return {
      shell,
      cellCount: cells.length,
      rowTops,
      columnLefts,
      rowHeights,
      columnWidths,
      grid: {
        width: Math.max(...cellRects.map(cell => cell.right)) - Math.min(...cellRects.map(cell => cell.x)),
        height: Math.max(...cellRects.map(cell => cell.bottom)) - Math.min(...cellRects.map(cell => cell.y)),
      },
      surface: {
        usableTop,
        overflowY: mainStyle.overflowY,
        scrollbarWidth: mainStyle.scrollbarWidth,
        touchAction: getComputedStyle(root).touchAction,
        scrollWidth: main.scrollWidth,
        clientWidth: main.clientWidth,
        contentWidth,
        maxScroll,
        initiallyFits: initialFirstCellTop >= usableTop - 1 && initialLastCellBottom <= usableBottom + 1,
        lastCellBottomAfterScroll,
        usableBottom,
        documentWidth: document.documentElement.scrollWidth,
      },
    }
  })
}

const responsiveViewports = [
  { width: 2560, height: 1440, calendarWidth: 1240 },
  { width: 1920, height: 1240, calendarWidth: 1088 },
  { width: 1920, height: 1080, calendarWidth: 1088 },
  { width: 1920, height: 940, calendarWidth: 1088 },
  { width: 1920, height: 830, calendarWidth: 1088 },
  { width: 1920, height: 700, calendarWidth: 1088 },
  { width: 1456, height: 900, calendarWidth: 809.6 },
  { width: 1440, height: 900 },
  { width: 1440, height: 706 },
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 430, height: 932 },
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 844, height: 390 },
  { width: 1024, height: 600 },
]

test('calendar width and six row heights adapt to the viewport while Diary and Ledger stay aligned', async ({ page, request }, testInfo) => {
  await ensureLedgerDashboardFixtures(request)
  const { calendar: diaryCalendar } = await prepareDiaryCalendarGrid(page)
  await page.getByTestId('diary-view-mode-diary').click()

  const diaryGeometries: CalendarGeometry[] = []
  const responsiveMeasurements: Array<{
    workspace: 'Diary' | 'Ledger'
    viewport: { width: number; height: number }
    shell: { y: number; width: number; height: number }
    rowHeights: number[]
    columnWidths: number[]
    maxScroll: number
  }> = []
  for (const viewport of responsiveViewports) {
    await page.setViewportSize(viewport)
    const metrics = await measureResponsiveCalendar(diaryCalendar)
    const label = `Diary ${viewport.width}x${viewport.height}`
    if (viewport.width === 1440 && viewport.height === 706) {
      await testInfo.attach('mac-reference-1440x706.json', {
        body: JSON.stringify({ viewport, geometry: await calendarGeometry(diaryCalendar) }, null, 2),
        contentType: 'application/json',
      })
    }
    expect(metrics.cellCount, label).toBe(42)
    expect(metrics.rowTops, label).toHaveLength(6)
    expect(metrics.columnLefts, label).toHaveLength(7)
    expect(Math.max(...metrics.rowHeights) - Math.min(...metrics.rowHeights), `${label} unequal week heights`).toBeLessThan(0.6)
    expect(Math.max(...metrics.columnWidths) - Math.min(...metrics.columnWidths), `${label} unequal day widths`).toBeLessThan(0.6)
    const expectedWidth = Math.min(metrics.surface.contentWidth, viewport.calendarWidth ?? 800)
    expect(Math.abs(metrics.shell.width - expectedWidth), `${label} width adapts to available space`).toBeLessThanOrEqual(1)
    const offset = metrics.shell.y - metrics.surface.usableTop
    if (viewport.width === 1456) {
      expect(offset, `${label} applies a gradual shift near 1440px`).toBeCloseTo(2, 1)
    } else if (viewport.width > 1440 && viewport.height >= 940) {
      expect(offset, `${label} uses surplus height for top spacing`).toBeGreaterThan(0)
      expect(offset, `${label} limits the shift`).toBeLessThanOrEqual(36)
      expect(metrics.surface.maxScroll, `${label} shift adds no scrolling`).toBe(0)
    } else {
      expect(Math.abs(offset), `${label} preserves the original top spacing`).toBeLessThanOrEqual(1)
    }
    expect(metrics.rowHeights[0], `${label} minimum row height`).toBeGreaterThanOrEqual(viewport.width <= 900 ? 67 : 79)
    expect(metrics.rowHeights[0], `${label} maximum row height`).toBeLessThanOrEqual(viewport.width <= 900 ? 96 : expectedWidth / 10 + 0.1)
    expect(metrics.surface.overflowY, `${label} scroll behavior`).toBe('auto')
    expect(metrics.surface.scrollbarWidth, `${label} hidden scrollbar`).toBe('none')
    expect(metrics.surface.touchAction, `${label} preserves browser vertical touch scrolling`).toContain('pan-y')
    expect(metrics.surface.scrollWidth, `${label} no inner horizontal overflow`).toBeLessThanOrEqual(metrics.surface.clientWidth + 1)
    expect(metrics.surface.documentWidth, `${label} no page horizontal overflow`).toBeLessThanOrEqual(viewport.width + 1)
    if (viewport.height >= 768) expect(metrics.surface.initiallyFits, `${label} six rows fit in a normal-height viewport`).toBe(true)
    expect(metrics.surface.lastCellBottomAfterScroll, `${label} final week remains reachable`)
      .toBeLessThanOrEqual(metrics.surface.usableBottom + 1)
    if (viewport.height <= 450) {
      expect(metrics.surface.maxScroll, `${label} keeps readable minimum rows and scrolls`).toBeGreaterThan(0)
    }
    diaryGeometries.push(await calendarGeometry(diaryCalendar))
    responsiveMeasurements.push({ workspace: 'Diary', viewport, shell: metrics.shell, rowHeights: metrics.rowHeights, columnWidths: metrics.columnWidths, maxScroll: metrics.surface.maxScroll })

    if ((viewport.width === 1440 && viewport.height === 900) || (viewport.width === 430 && viewport.height === 932)) {
      await testInfo.attach(`diary-calendar-${viewport.width}x${viewport.height}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      })
    }
  }

  await selectWorkspace(page, 'ledger')
  await page.getByTestId('ledger-finance-calendar-toggle').click()
  const ledgerCalendar = page.locator('.ledger-finance-month-calendar')
  await expect(ledgerCalendar.locator('.life-date')).toHaveCount(42)
  for (let index = 0; index < responsiveViewports.length; index += 1) {
    const viewport = responsiveViewports[index]!
    await page.setViewportSize(viewport)
    const metrics = await measureResponsiveCalendar(ledgerCalendar)
    const label = `Ledger ${viewport.width}x${viewport.height}`
    expect(metrics.cellCount, label).toBe(42)
    expect(metrics.rowTops, label).toHaveLength(6)
    expect(metrics.columnLefts, label).toHaveLength(7)
    expect(Math.max(...metrics.rowHeights) - Math.min(...metrics.rowHeights), `${label} unequal week heights`).toBeLessThan(0.6)
    expect(Math.max(...metrics.columnWidths) - Math.min(...metrics.columnWidths), `${label} unequal day widths`).toBeLessThan(0.6)
    expect(metrics.surface.overflowY, `${label} scroll behavior`).toBe('auto')
    expect(metrics.surface.scrollbarWidth, `${label} hidden scrollbar`).toBe('none')
    expect(metrics.surface.touchAction, `${label} preserves browser vertical touch scrolling`).toContain('pan-y')
    expect(metrics.surface.scrollWidth, `${label} no inner horizontal overflow`).toBeLessThanOrEqual(metrics.surface.clientWidth + 1)
    expect(metrics.surface.documentWidth, `${label} no page horizontal overflow`).toBeLessThanOrEqual(viewport.width + 1)
    if (viewport.height >= 768) expect(metrics.surface.initiallyFits, `${label} six rows fit in a normal-height viewport`).toBe(true)
    expect(metrics.surface.lastCellBottomAfterScroll, `${label} final week remains reachable`)
      .toBeLessThanOrEqual(metrics.surface.usableBottom + 1)
    if (viewport.height <= 450) {
      expect(metrics.surface.maxScroll, `${label} keeps readable minimum rows and scrolls`).toBeGreaterThan(0)
    }
    expectMatchingGeometry(await calendarGeometry(ledgerCalendar), diaryGeometries[index]!)
    responsiveMeasurements.push({ workspace: 'Ledger', viewport, shell: metrics.shell, rowHeights: metrics.rowHeights, columnWidths: metrics.columnWidths, maxScroll: metrics.surface.maxScroll })
    if ((viewport.width === 1440 && viewport.height === 900) || (viewport.width === 430 && viewport.height === 932)) {
      await testInfo.attach(`ledger-calendar-${viewport.width}x${viewport.height}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      })
    }
  }
  await testInfo.attach('calendar-responsive-measurements.json', {
    body: JSON.stringify(responsiveMeasurements, null, 2),
    contentType: 'application/json',
  })

  const diaryRowHeight = (width: number, height: number) => responsiveMeasurements
    .find(metric => metric.workspace === 'Diary' && metric.viewport.width === width && metric.viewport.height === height)!.rowHeights[0]!
  expect(diaryRowHeight(2560, 1440)).toBeCloseTo(124, 1)
  expect(diaryRowHeight(1920, 940)).toBeCloseTo(108.8, 1)
  expect(diaryRowHeight(1920, 700)).toBeLessThan(diaryRowHeight(1920, 940))
  expect(diaryRowHeight(1440, 900)).toBe(80)
  expect(diaryRowHeight(1280, 800)).toBeGreaterThan(diaryRowHeight(844, 390))

  await page.setViewportSize({ width: 844, height: 390 })
  const monthLabel = ledgerCalendar.locator('.life-month-label')
  const shortViewportMonth = await monthLabel.getAttribute('data-month')
  const scrollSurface = page.locator('.ledger-finance-calendar-page')
  const touch = await page.context().newCDPSession(page)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  try {
    const bounds = (await ledgerCalendar.boundingBox())!
    const x = bounds.x + bounds.width / 2
    const y = bounds.y + bounds.height / 2
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] })
    for (let step = 1; step <= 8; step += 1) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ id: 1, x, y: y - step * 24 }],
      })
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => scrollSurface.evaluate(element => element.scrollTop), 'short-height touch swipe scrolls the page')
      .toBeGreaterThan(0)
    await expect(monthLabel).toHaveAttribute('data-month', shortViewportMonth!)
  } finally {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await touch.detach()
  }

  const setTheme = async (theme: 'light' | 'dark') => {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  }
  for (const viewport of [{ width: 1440, height: 900 }, { width: 430, height: 932 }]) {
    await page.setViewportSize(viewport)
    await setTheme('light')
    const lightGeometry = await calendarGeometry(ledgerCalendar)
    await setTheme('dark')
    expectMatchingGeometry(await calendarGeometry(ledgerCalendar), lightGeometry)
  }
})

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 768, height: 700 },
  { width: 320, height: 450 },
]) {
  test(`aligns Ledger, Diary, Events and Todo at ${viewport.width}×${viewport.height}`, async ({ page, request }) => {
    await ensureLedgerDashboardFixtures(request)
    const { calendar: diaryCalendar } = await prepareDiaryCalendarGrid(page)
    await page.setViewportSize(viewport)
    const expected = await calendarGeometry(diaryCalendar)
    const ledgerCalendar = page.locator('.ledger-finance-month-calendar')
    const ledgerPage = page.getByTestId('ledger-finance-calendar-page')
    const openLedgerCalendar = async () => {
      await selectWorkspace(page, 'ledger')
      await page.getByTestId('ledger-finance-calendar-toggle').click()
      await expect(page).toHaveURL(/\/ledger\/calendar$/)
    }
    const expectScrollableSurface = async (surface: Locator) => {
      const scroll = await surface.evaluate(element => {
        const initial = element.scrollTop
        element.scrollTop = element.scrollHeight
        const distance = element.scrollTop - initial
        element.scrollTop = initial
        return {
          distance,
          overflow: getComputedStyle(element).overflowY,
          scrollbar: getComputedStyle(element).scrollbarWidth,
          horizontal: element.scrollWidth - element.clientWidth,
          document: document.documentElement.scrollHeight - innerHeight,
        }
      })
      expect(scroll).toMatchObject({ overflow: 'auto', scrollbar: 'none', horizontal: 0 })
      expect(scroll.document).toBeLessThanOrEqual(1)
      if (viewport.width === 320) expect(scroll.distance).toBeGreaterThan(0)
    }

    await openLedgerCalendar()
    await expect(ledgerCalendar.locator('.ledger-finance-calendar-day-values').first()).toBeAttached()
    expectMatchingGeometry(await calendarGeometry(ledgerCalendar), expected)
    await expectScrollableSurface(ledgerPage)

    await selectWorkspace(page, 'diary')
    const eventsGate = Promise.withResolvers<void>()
    await page.route('**/api/diary/life/events?*', async route => {
      await eventsGate.promise
      await route.fallback()
    })
    try {
      const eventsRequest = page.waitForRequest('**/api/diary/life/events?*')
      await page.getByTestId('diary-view-mode-events').click()
      await eventsRequest
      await expect(diaryCalendar.locator('.life-event-marker')).toHaveCount(0)
      expectMatchingGeometry(await calendarGeometry(diaryCalendar), expected)
    } finally {
      eventsGate.resolve()
    }
    await expect(diaryCalendar.locator('.life-event-marker').first()).toBeVisible()
    expectMatchingGeometry(await calendarGeometry(diaryCalendar), expected)
    await page.getByTestId('diary-view-mode-tasks').click()
    expectMatchingGeometry(await calendarGeometry(diaryCalendar), expected)
    await expectScrollableSurface(page.getByTestId('diary-life'))

    const ledgerGate = Promise.withResolvers<void>()
    await page.route('**/api/ledger/finance-calendar?*', async route => {
      await ledgerGate.promise
      await route.continue()
    })
    try {
      const ledgerRequest = page.waitForRequest('**/api/ledger/finance-calendar?*')
      await openLedgerCalendar()
      await ledgerRequest
      await expect(ledgerPage.getByRole('status')).toBeVisible()
      await expect(ledgerCalendar.locator('.ledger-finance-calendar-day-values')).toHaveCount(0)
      expectMatchingGeometry(await calendarGeometry(ledgerCalendar), expected)
      await expectScrollableSurface(ledgerPage)
    } finally {
      ledgerGate.resolve()
    }
    await expect(ledgerCalendar.locator('.ledger-finance-calendar-day-values').first()).toBeAttached()
    expectMatchingGeometry(await calendarGeometry(ledgerCalendar), expected)

    const bootstrapGate = Promise.withResolvers<void>()
    await page.route('**/api/ledger/settings', async route => {
      await bootstrapGate.promise
      await route.continue()
    }, { times: 1 })
    try {
      await page.reload()
      await expect(ledgerPage.getByTestId('ledger-finance-calendar-loading')).toBeVisible()
      expectMatchingGeometry(await calendarGeometry(ledgerCalendar), expected)
    } finally {
      bootstrapGate.resolve()
    }
    await expect(ledgerCalendar.locator('.ledger-finance-calendar-day-values').first()).toBeAttached()
    expectMatchingGeometry(await calendarGeometry(ledgerCalendar), expected)

    await selectWorkspace(page, 'diary')
    await unlockDiary(page)
    await page.getByTestId('diary-view-mode-diary').click()
    expectMatchingGeometry(await calendarGeometry(diaryCalendar), expected)
  })
}
