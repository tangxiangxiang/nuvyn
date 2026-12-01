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
