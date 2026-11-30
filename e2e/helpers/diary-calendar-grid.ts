import { expect, type Locator, type Page } from '@playwright/test'
import { unlockDiary } from './diary-life'

export async function prepareDiaryCalendarGrid(page: Page, language = 'zh-CN') {
  await page.clock.install({ time: new Date(2026, 10, 16, 12) })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.addInitScript((locale) => {
    Object.defineProperty(navigator, 'language', { configurable: true, value: locale })
    Object.defineProperty(navigator, 'languages', { configurable: true, value: [locale] })
  }, language)
  await page.route('**/api/diary/life/**', async route => {
    const request = route.request()
    const pathname = new URL(request.url()).pathname
    if (request.method() === 'GET' && pathname === '/api/diary/life/events') {
      await route.fulfill({ json: { items: [{
        id: 'calendar-grid-birthday', title: '生日', description: '', emoji: '🎂', type: 'birthday',
        startDate: '2026-11-15', endDate: '2026-11-15', startTime: null, endTime: null,
        allDay: true, recurrence: 'none', showCountdown: false, isPrimary: false,
        version: 1, createdAt: 1, updatedAt: 1,
      }], next: null } })
    } else if (request.method() === 'GET' && pathname === '/api/diary/life/task-occurrences') {
      await route.fulfill({ json: { items: [], nextCursor: null } })
    } else await route.continue()
  })
  await page.goto('/diary')
  await unlockDiary(page)

  const calendar = page.locator('.diary-life-calendar')
  const monthLabel = calendar.locator('.life-month-label')
  const setTheme = async (theme: 'light' | 'dark') => {
    if (await page.locator('html').getAttribute('data-theme') !== theme) {
      await page.locator('.theme-toggle').click()
    }
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  }

  return { calendar, monthLabel, setTheme }
}

export async function inspectCalendarGrid(calendar: Locator) {
  return calendar.evaluate(root => {
    const grid = root.querySelector<HTMLElement>('.n-calendar-dates')!
    const nativeCells = [...grid.querySelectorAll<HTMLElement>('.n-calendar-cell')]
    const supplementalCells = [...root.querySelectorAll<HTMLElement>('.shared-month-calendar-supplement-cell')]
    const cells = [...nativeCells, ...supplementalCells]
    const firstCellBounds = cells[0]!.getBoundingClientRect()
    const lastCellBounds = cells[cells.length - 1]!.getBoundingClientRect()
    const weekdayLabels = [...root.querySelectorAll<HTMLElement>('.life-weekdays span')]
      .map(label => {
        const { x, y, width, height } = label.getBoundingClientRect()
        return { x, y, width, height }
      })
    const cellBounds = cells.map(cell => {
      const { x, y, width, height } = cell.getBoundingClientRect()
      return { x, y, width, height }
    })
    const gridBounds = {
      x: firstCellBounds.x,
      y: firstCellBounds.y,
      width: Math.max(...cellBounds.map(cell => cell.x + cell.width)) - firstCellBounds.x,
      height: lastCellBounds.y + lastCellBounds.height - firstCellBounds.y,
    }
    const borders = cells.map(cell => {
      const style = getComputedStyle(cell, '::before')
      return {
        position: getComputedStyle(cell).position,
        topWidth: style.borderTopWidth,
        topStyle: style.borderTopStyle,
        rightWidth: style.borderRightWidth,
        rightStyle: style.borderRightStyle,
        bottomWidth: style.borderBottomWidth,
        bottomStyle: style.borderBottomStyle,
        leftWidth: style.borderLeftWidth,
        leftStyle: style.borderLeftStyle,
        color: style.borderRightColor,
        topLeftRadius: style.borderTopLeftRadius,
        topRightRadius: style.borderTopRightRadius,
        bottomLeftRadius: style.borderBottomLeftRadius,
        bottomRightRadius: style.borderBottomRightRadius,
      }
    })
    const todayBadge = root.querySelector<HTMLElement>('.life-date.today .life-date-badge')
    const todayCell = todayBadge?.closest<HTMLElement>('.n-calendar-cell, .shared-month-calendar-supplement-cell')
    const todayCellBounds = todayCell?.getBoundingClientRect()
    const todayCellStyle = todayCell ? getComputedStyle(todayCell) : null
    const content = root.querySelector<HTMLElement>('.life-date-content')
    const contentStyle = content ? getComputedStyle(content) : null
    const dateCells = cells.map(cell => {
      const dateRoot = cell.classList.contains('life-date') ? cell : cell.querySelector<HTMLElement>('.life-date')
      const button = dateRoot?.querySelector<HTMLElement>('.life-date-action')
      const lunar = dateRoot?.querySelector<HTMLElement>('.life-date-lunar')
      const gregorian = dateRoot?.querySelector<HTMLElement>('.life-date-badge')
      const number = dateRoot?.querySelector<HTMLElement>('.life-date-number')
      const markerSlot = dateRoot?.querySelector<HTMLElement>('.life-marker-slot')
      const marker = dateRoot?.querySelector<HTMLElement>('.life-event-marker, .life-task-marker')
      const cellRect = cell.getBoundingClientRect()
      const lunarRect = lunar?.getBoundingClientRect()
      const gregorianRect = gregorian?.getBoundingClientRect()
      const numberRect = number?.getBoundingClientRect()
      const markerSlotRect = markerSlot?.getBoundingClientRect()
      const markerRect = marker?.getBoundingClientRect()
      return button && lunar && gregorian && number && markerSlot && lunarRect && gregorianRect && numberRect && markerSlotRect ? {
        date: dateRoot?.dataset.date ?? '',
        lunarText: lunar.textContent?.trim() ?? '',
        gregorianText: number.textContent?.trim() ?? '',
        cell: { x: cellRect.x, y: cellRect.y, width: cellRect.width, height: cellRect.height },
        lunar: { x: lunarRect.x, y: lunarRect.y, right: lunarRect.right, width: lunarRect.width },
        gregorian: { x: gregorianRect.x, y: gregorianRect.y, width: gregorianRect.width, right: gregorianRect.right },
        number: { x: numberRect.x, y: numberRect.y, width: numberRect.width, height: numberRect.height },
        markerSlot: { x: markerSlotRect.x, y: markerSlotRect.y, width: markerSlotRect.width, height: markerSlotRect.height },
        marker: markerRect ? { x: markerRect.x, y: markerRect.y, width: markerRect.width, height: markerRect.height, bottom: markerRect.bottom } : null,
      } : null
    })

    return {
      grid: { width: gridBounds.width, height: gridBounds.height },
      cells: cellBounds,
      nativeCellCount: nativeCells.length,
      supplementalCellCount: supplementalCells.length,
      borders,
      weekdayLabels,
      weekdayGap: gridBounds.y - Math.max(...weekdayLabels.map(label => label.y + label.height)),
      content: contentStyle ? {
        display: contentStyle.display,
        paddingTop: contentStyle.paddingTop,
        paddingRight: contentStyle.paddingRight,
        paddingBottom: contentStyle.paddingBottom,
        paddingLeft: contentStyle.paddingLeft,
      } : null,
      dateCells,
      today: todayCellBounds && todayCellStyle ? {
        width: todayCellBounds.width,
        height: todayCellBounds.height,
        background: todayCellStyle.backgroundColor,
      } : null,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    }
  })
}

export function assertCalendarGrid(metrics: Awaited<ReturnType<typeof inspectCalendarGrid>>) {
  const { cells, borders } = metrics
  expect(metrics.nativeCellCount).toBeGreaterThanOrEqual(28)
  expect(metrics.nativeCellCount).toBeLessThanOrEqual(42)
  expect(metrics.nativeCellCount % 7).toBe(0)
  expect(cells).toHaveLength(42)
  expect(metrics.supplementalCellCount).toBe(42 - metrics.nativeCellCount)
  expect(cells.length / 7).toBe(6)
  expect(metrics.horizontalOverflow).toBe(false)
  expect(borders).toHaveLength(cells.length)
  expect(metrics.dateCells).toHaveLength(cells.length)
  expect(metrics.weekdayGap).toBeGreaterThanOrEqual(10)
  expect(metrics.weekdayGap).toBeLessThanOrEqual(14)
  expect(metrics.weekdayLabels).toHaveLength(7)
  expect(metrics.content).toMatchObject({ display: 'grid', paddingTop: '8px', paddingBottom: '8px' })

  const dates = metrics.dateCells.map(day => day?.date)
  expect(new Set(dates).size).toBe(42)
  for (let index = 1; index < dates.length; index += 1) {
    const previous = Date.parse(`${dates[index - 1]}T00:00:00Z`)
    const current = Date.parse(`${dates[index]}T00:00:00Z`)
    expect(current - previous).toBe(86_400_000)
  }

  const first = cells[0]!
  for (const [index, label] of metrics.weekdayLabels.entries()) {
    expect(Math.abs(label.x + label.width / 2 - (first.x + (index + 0.5) * first.width))).toBeLessThan(0.75)
  }
  for (const [index, cell] of cells.entries()) {
    const row = Math.floor(index / 7)
    const column = index % 7
    expect(Math.abs(cell.x - (first.x + column * first.width))).toBeLessThan(0.75)
    expect(Math.abs(cell.y - (first.y + row * first.height))).toBeLessThan(0.75)
    expect(Math.abs(cell.width - first.width)).toBeLessThan(0.1)
    expect(Math.abs(cell.height - first.height)).toBeLessThan(0.1)

    const border = borders[index]!
    expect(border.position).toBe('relative')
    expect(border.rightWidth).toBe('1px')
    expect(border.rightStyle).toBe('solid')
    expect(border.bottomWidth).toBe('1px')
    expect(border.bottomStyle).toBe('solid')
    expect(border.color).not.toBe('rgba(0, 0, 0, 0)')
    expect(border.topWidth).toBe(index < 7 ? '1px' : '0px')
    expect(border.topStyle).toBe(index < 7 ? 'solid' : 'none')
    expect(border.leftWidth).toBe(index % 7 === 0 ? '1px' : '0px')
    expect(border.leftStyle).toBe(index % 7 === 0 ? 'solid' : 'none')
    expect(border.topLeftRadius).toBe(index === 0 ? '12px' : '0px')
    expect(border.topRightRadius).toBe(index === 6 ? '12px' : '0px')
    expect(border.bottomLeftRadius).toBe(index === cells.length - 7 ? '12px' : '0px')
    expect(border.bottomRightRadius).toBe(index === cells.length - 1 ? '12px' : '0px')

    const day = metrics.dateCells[index]!
    expect(day).not.toBeNull()
    expect(day!.lunarText.length).toBeGreaterThan(0)
    expect(day!.gregorianText).toBe(String(Number(day!.date.slice(-2))))
    expect(day!.lunar.x).toBeGreaterThanOrEqual(day!.cell.x)
    expect(day!.lunar.right).toBeLessThanOrEqual(day!.gregorian.x)
    expect(Math.abs(day!.gregorian.right - (day!.cell.x + day!.cell.width - Number.parseFloat(metrics.content!.paddingRight)))).toBeLessThan(0.75)
    expect(day!.number.y).toBeLessThan(day!.cell.y + day!.cell.height / 2)
    expect(Math.abs(day!.markerSlot.x + day!.markerSlot.width / 2 - (day!.cell.x + day!.cell.width / 2))).toBeLessThan(0.75)
    if (day!.marker) {
      expect(day!.marker.bottom).toBeLessThanOrEqual(day!.cell.y + day!.cell.height - 8)
      expect(Math.abs(day!.marker.x + day!.marker.width / 2 - (day!.cell.x + day!.cell.width / 2))).toBeLessThan(0.75)
    }
  }

  if (metrics.today) {
    expect(metrics.today.width).toBeCloseTo(first.width, 2)
    expect(metrics.today.height).toBeCloseTo(first.height, 2)
    expect(metrics.today.background).not.toBe('rgba(0, 0, 0, 0)')
  }
}
