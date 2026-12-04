import { expect, test, type Locator } from './fixtures/auth'
import {
  assertCalendarGrid,
  assertCalendarGridGeometryAndBorders,
  inspectCalendarGrid,
  prepareDiaryCalendarGrid,
} from './helpers/diary-calendar-grid'

async function navigateCalendarToMonth(calendar: Locator, monthLabel: Locator, targetMonth: string) {
  const currentMonth = await monthLabel.getAttribute('data-month')
  expect(currentMonth).not.toBeNull()
  const [currentYear, currentNumber] = currentMonth!.split('-').map(Number)
  const [targetYear, targetNumber] = targetMonth.split('-').map(Number)
  const delta = (targetYear! - currentYear!) * 12 + targetNumber! - currentNumber!
  const button = calendar.locator(`.n-calendar-header__extra .n-button:${delta > 0 ? 'last-child' : 'first-child'}`)
  const step = Math.sign(delta)

  for (let index = 1; index <= Math.abs(delta); index += 1) {
    const monthIndex = currentYear! * 12 + currentNumber! - 1 + step * index
    const nextMonth = `${Math.floor(monthIndex / 12)}-${String(monthIndex % 12 + 1).padStart(2, '0')}`
    await button.click()
    await expect(monthLabel).toHaveAttribute('data-month', nextMonth)
  }
}

test('shows the lunar calendar modal centered at supported viewport sizes', async ({ page }, testInfo) => {
  const { calendar, setTheme } = await prepareDiaryCalendarGrid(page)
  await page.getByTestId('diary-view-mode-diary').click()
  await setTheme('light')

  const lunarTrigger = calendar.locator('.life-date[data-date="2026-11-16"] .life-date-lunar')
  const lunarModal = page.locator('#diary-lunar-calendar-modal')
  await expect(lunarModal).toHaveCount(0)
  await lunarTrigger.hover()
  await expect(lunarModal).toHaveCount(0)
  await expect(lunarTrigger).toHaveCSS('cursor', 'pointer')
  await lunarTrigger.click()
  await expect(lunarModal).toBeVisible()
  await expect(page.getByRole('dialog', { name: '农历日期详情' })).toBeVisible()
  await expect(page.locator('.n-modal-mask')).toBeVisible()
  await page.clock.runFor(300)
  await expect(lunarTrigger).toHaveAttribute('aria-expanded', 'true')
  await expect(lunarTrigger).toHaveAttribute('aria-controls', 'diary-lunar-calendar-modal')
  await expect(page.getByRole('button', { name: '关闭日记' })).toHaveCount(0)
  expect(await lunarModal.evaluate(element => getComputedStyle(element.closest('.lunar-calendar-modal')!).backgroundColor))
    .toBe('rgb(249, 250, 251)')
  await expect(lunarModal.locator('.lunar-calendar-modal-ganzhi')).toHaveText('丙午年 己亥月 甲午日')
  await expect(lunarModal.locator('.lunar-calendar-modal-date')).toHaveText('农历 十月初八日')
  await expect(lunarModal.locator('.lunar-calendar-time-item')).toHaveCount(12)
  expect(await lunarModal.locator('.lunar-calendar-time-grid').evaluate(element => {
    const style = getComputedStyle(element)
    return {
      columns: style.gridTemplateColumns.trim().split(/\s+/).length,
      rows: style.gridTemplateRows.trim().split(/\s+/).length,
    }
  })).toEqual({ columns: 3, rows: 4 })
  await expect(lunarModal.locator('[data-time-pillar="zi"] .lunar-calendar-time-ganzhi')).toHaveText('甲子时')
  await expect(lunarModal.locator('[data-time-pillar="zi"] .lunar-calendar-time-range')).toHaveText('23:00–01:00')
  await expect(lunarModal.locator('.is-current-time')).toHaveCount(1)
  await expect(lunarModal.locator('.is-current-time')).toHaveAttribute('data-time-pillar', 'wu')
  await expect(lunarModal.locator('img, svg')).toHaveCount(0)
  await expect(lunarModal).not.toContainText(/生肖|马|🐎/)

  for (const width of [320, 390, 430, 768, 1280]) {
    const height = width < 600 ? 844 : 900
    await page.setViewportSize({ width, height })
    await expect(lunarModal).toBeVisible()
    const bounds = await lunarModal.evaluate(element => {
      const card = element.closest('.lunar-calendar-modal')!
      const rect = card.getBoundingClientRect()
      return {
        x: rect.x,
        y: rect.y,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        centerX: rect.x + rect.width / 2,
        centerY: rect.y + rect.height / 2,
      }
    })
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.y).toBeGreaterThanOrEqual(0)
    expect(bounds.right).toBeLessThanOrEqual(width)
    expect(bounds.bottom).toBeLessThanOrEqual(height)
    expect(Math.abs(bounds.centerX - width / 2)).toBeLessThan(1)
    expect(Math.abs(bounds.centerY - height / 2)).toBeLessThan(1)
    expect(bounds.width).toBeLessThanOrEqual(width - 24)
    if (width >= 364) expect(bounds.width).toBe(340)
    if ([390, 768, 1280].includes(width)) {
      await testInfo.attach(`lunar-calendar-modal-${width}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      })
    }
  }
  await page.mouse.click(4, 4)
  await expect(lunarModal).toHaveCount(0)
})

test('keeps lunar modal controls isolated from calendar date actions', async ({ page }) => {
  const { calendar, monthLabel, setTheme } = await prepareDiaryCalendarGrid(page)
  await page.getByTestId('diary-view-mode-diary').click()
  await setTheme('light')

  const lunarTrigger = calendar.locator('.life-date[data-date="2026-11-16"] .life-date-lunar')
  const lunarModal = page.locator('#diary-lunar-calendar-modal')
  await lunarTrigger.click()
  await expect(lunarModal).toBeVisible()
  await page.mouse.click(4, 4)
  await expect(lunarModal).toHaveCount(0)

  await lunarTrigger.focus()
  await page.keyboard.press('Enter')
  await expect(lunarModal).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(lunarModal).toHaveCount(0)
  await expect(lunarTrigger).toBeFocused()
  await page.keyboard.press('Space')
  await expect(lunarModal).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(lunarModal).toHaveCount(0)

  await lunarTrigger.click()
  await expect(lunarModal).toBeVisible()
  const blockedDateAction = calendar.locator('.life-date[data-date="2026-11-15"] .life-date-action')
  const blockedDateBounds = await blockedDateAction.boundingBox()
  expect(blockedDateBounds).not.toBeNull()
  await page.mouse.click(blockedDateBounds!.x + blockedDateBounds!.width / 2, blockedDateBounds!.y + blockedDateBounds!.height / 2)
  await expect(lunarModal).toHaveCount(0)
  await expect(page.getByTestId('diary-day-dialog')).toHaveCount(0)
  await expect(blockedDateAction).toHaveAttribute('aria-pressed', 'false')

  const nextLunarTrigger = calendar.locator('.life-date[data-date="2026-11-17"] .life-date-lunar')
  await nextLunarTrigger.click()
  await expect(lunarModal).toBeVisible()
  await expect(lunarModal.locator('.lunar-calendar-modal-ganzhi')).toContainText('乙未日')
  await expect(lunarModal.locator('.is-current-time')).toHaveCount(0)
  await page.mouse.click(4, 4)
  await expect(lunarModal).toHaveCount(0)

  const monthBeforeModalDismissal = await monthLabel.getAttribute('data-month')
  await calendar.locator('.n-calendar-header__extra .n-button:last-child').click()
  await expect(monthLabel).not.toHaveAttribute('data-month', monthBeforeModalDismissal ?? '')
  await calendar.locator('.n-calendar-header__extra .n-button:first-child').click()
  await setTheme('dark')
  await lunarTrigger.click()
  await expect(lunarModal).toBeVisible()
  expect(await lunarModal.evaluate(element => getComputedStyle(element.closest('.lunar-calendar-modal')!).backgroundColor))
    .toBe('rgb(37, 37, 38)')
  await page.mouse.click(4, 4)
  await expect(lunarModal).toHaveCount(0)
  await calendar.locator('.life-date[data-date="2026-11-17"] .life-date-action').click()
  await expect(page.getByRole('button', { name: '关闭日记' })).toBeVisible()
  await page.getByRole('button', { name: '关闭日记' }).click()
})

test('keeps the calendar grid continuous through dates, markers, and month changes', async ({ page }) => {
  const { calendar, monthLabel, setTheme } = await prepareDiaryCalendarGrid(page)
  await page.getByTestId('diary-view-mode-diary').click()
  await setTheme('light')
  expect((await inspectCalendarGrid(calendar)).today).not.toBeNull()
  await page.getByTestId('diary-view-mode-events').click()
  const birthdayMarker = calendar.locator('.life-date[data-date="2026-11-15"] .life-event-marker')
  await expect(birthdayMarker).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 900 })
  const initialMetrics = await inspectCalendarGrid(calendar)
  assertCalendarGrid(initialMetrics)
  const birthdayLayout = initialMetrics.dateCells.find(day => day?.date === '2026-11-15')!
  const todayLayout = initialMetrics.dateCells.find(day => day?.date === '2026-11-16')!
  expect(birthdayLayout.marker).not.toBeNull()
  expect(Math.abs(
    (birthdayLayout.number.y - birthdayLayout.cell.y) - (todayLayout.number.y - todayLayout.cell.y),
  )).toBeLessThan(0.75)
  const hoverDate = calendar.locator('.life-date[data-date="2026-11-17"]')
  const beforeHover = await hoverDate.locator('.life-date-badge').evaluate(element => {
    const highlight = getComputedStyle(element, '::before')
    const gridLine = getComputedStyle(element.closest('.n-calendar-cell')!, '::before')
    return { background: highlight.backgroundColor, border: gridLine.borderRightColor }
  })
  await hoverDate.hover()
  const afterHover = await hoverDate.locator('.life-date-badge').evaluate(element => {
    const highlight = getComputedStyle(element, '::before')
    const gridLine = getComputedStyle(element.closest('.n-calendar-cell')!, '::before')
    return { background: highlight.backgroundColor, border: gridLine.borderRightColor }
  })
  expect(afterHover.background).not.toBe(beforeHover.background)
  expect(afterHover.border).toBe(beforeHover.border)
  await page.getByTestId('diary-view-mode-diary').click()
  await calendar.locator('.life-date.today').click()
  await expect(page.getByRole('button', { name: '关闭日记' })).toBeVisible()
  expect(await calendar.locator('.life-date.today').evaluate(button => getComputedStyle(button.closest('.n-calendar-cell')!).backgroundColor))
    .not.toBe('rgba(0, 0, 0, 0)')
  await page.getByRole('button', { name: '关闭日记' }).click()

  const nativeRowCounts = new Set<number>()
  for (let index = 0; index < 15; index += 1) {
    const monthBefore = await monthLabel.getAttribute('data-month')
    await calendar.locator('.n-calendar-header__extra .n-button:last-child').click()
    await expect(monthLabel).not.toHaveAttribute('data-month', monthBefore ?? '')
    const metrics = await inspectCalendarGrid(calendar)
    assertCalendarGrid(metrics)
    nativeRowCounts.add(metrics.nativeCellCount / 7)
  }
  expect([...nativeRowCounts]).toEqual(expect.arrayContaining([4, 5, 6]))
})

test('keeps adjacent dates and all six grid rows consistent in short months', async ({ page }) => {
  const { calendar, monthLabel, setTheme } = await prepareDiaryCalendarGrid(page)
  await page.getByTestId('diary-view-mode-events').click()

  const cases = [
    { month: '2026-10', nativeCellCount: 35, firstDate: '2026-09-28', lastDate: '2026-11-08' },
    { month: '2026-11', nativeCellCount: 42, firstDate: '2026-10-26', lastDate: '2026-12-06' },
    { month: '2026-12', nativeCellCount: 35, firstDate: '2026-11-30', lastDate: '2027-01-10' },
    { month: '2027-02', nativeCellCount: 28, firstDate: '2027-02-01', lastDate: '2027-03-14' },
  ] as const

  await setTheme('light')
  await page.setViewportSize({ width: 1280, height: 900 })
  for (const { month, nativeCellCount, firstDate, lastDate } of cases) {
    await navigateCalendarToMonth(calendar, monthLabel, month)
    const metrics = await inspectCalendarGrid(calendar)
    assertCalendarGrid(metrics)
    expect(metrics.month).toBe(month)
    expect(metrics.nativeCellCount).toBe(nativeCellCount)
    expect(metrics.dateCells[0]?.date).toBe(firstDate)
    expect(metrics.dateCells.at(-1)?.date).toBe(lastDate)

    if (month === '2026-10') {
      const markerCell = calendar.locator('.life-date[data-date="2026-11-08"]')
      await expect(markerCell.locator('.life-event-marker')).toBeVisible()
      await expect(markerCell).toHaveClass(/\bis-adjacent-month\b/)
      expect(await markerCell.evaluate(element => getComputedStyle(element).opacity)).toBe('0.7')
    }
  }
})

test('keeps six-row grid geometry across themes, viewports, and browser zoom', async ({ page }) => {
  const { calendar, monthLabel, setTheme } = await prepareDiaryCalendarGrid(page)
  await page.getByTestId('diary-view-mode-events').click()

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    for (const month of ['2026-10', '2027-02'] as const) {
      await page.setViewportSize({ width: 1280, height: 900 })
      await navigateCalendarToMonth(calendar, monthLabel, month)
      for (const width of [320, 390, 430, 768, 1280]) {
        await page.setViewportSize({ width, height: width < 600 ? 844 : 900 })
        const metrics = await inspectCalendarGrid(calendar)
        assertCalendarGridGeometryAndBorders(metrics)
        if (width === 1280) assertCalendarGrid(metrics)
      }
    }
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  await navigateCalendarToMonth(calendar, monthLabel, '2026-10')
  await page.evaluate(() => { document.documentElement.style.zoom = '125%' })
  assertCalendarGridGeometryAndBorders(await inspectCalendarGrid(calendar))
  await page.evaluate(() => { document.documentElement.style.zoom = '' })
})

test('uses a continuous 42-cell grid for the English Sunday-first calendar', async ({ page }) => {
  const { calendar } = await prepareDiaryCalendarGrid(page, 'en-US')
  await page.getByTestId('diary-view-mode-diary').click()
  const metrics = await inspectCalendarGrid(calendar)
  assertCalendarGrid(metrics)
  expect(metrics.nativeCellCount).toBe(35)
  expect(metrics.dateCells[0]?.date).toBe('2026-11-01')
  expect(metrics.weekdayLabels.map(label => label.x).sort((a, b) => a - b)[0]).toBeLessThan(metrics.dateCells[0]!.cell.x + 1)
  expect(await calendar.locator('.life-weekdays').allTextContents()).toEqual(['SunMonTueWedThuFriSat'])
})

for (const theme of ['light', 'dark'] as const) {
  test(`keeps identical calendar geometry across views and widths in ${theme} theme`, async ({ page }) => {
    const { calendar, setTheme } = await prepareDiaryCalendarGrid(page)
    await setTheme(theme)
    const geometryByWidth = new Map<number, number[]>()
    for (const width of [320, 390, 430, 768, 1280]) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 })
      for (const view of ['diary', 'events', 'tasks'] as const) {
        const modeButton = page.getByTestId(`diary-view-mode-${view}`)
        await modeButton.click()
        await expect(modeButton).toHaveAttribute('aria-pressed', 'true')

        const metrics = await inspectCalendarGrid(calendar)
        assertCalendarGrid(metrics)
        const rowHeight = metrics.cells[0]!.height
        expect(Math.max(...metrics.cells.map(cell => cell.height)) - Math.min(...metrics.cells.map(cell => cell.height))).toBeLessThan(0.1)
        expect(rowHeight).toBeGreaterThanOrEqual(width <= 900 ? 68 : 80)
        expect(rowHeight).toBeLessThanOrEqual(width <= 900 ? 96 : 80)
        expect(metrics.grid.height).toBeCloseTo(rowHeight * 6, 1)
        const geometry = [metrics.grid.width, metrics.grid.height, metrics.cells.length,
          metrics.cells[0]!.x, metrics.cells[0]!.y, metrics.cells[0]!.width, metrics.cells[0]!.height]
          .map(value => Math.round(value * 100) / 100)
        const baseline = geometryByWidth.get(width)
        if (baseline) expect(geometry).toEqual(baseline)
        else geometryByWidth.set(width, geometry)
      }
    }
  })
}

test('uses distinct grid border colors in light and dark themes', async ({ page }) => {
  const { calendar, setTheme } = await prepareDiaryCalendarGrid(page)
  await setTheme('light')
  const lightColor = (await inspectCalendarGrid(calendar)).borders[0]!.color
  await setTheme('dark')
  const darkColor = (await inspectCalendarGrid(calendar)).borders[0]!.color
  expect(lightColor).not.toBe(darkColor)
})
