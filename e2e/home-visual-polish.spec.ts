import { Temporal } from '@js-temporal/polyfill'
import { writeFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { HomeUpcomingItem } from '../shared/homeActivity'
import type { LedgerBudgetExpenseOverview } from '../shared/ledgerBudget'
import { expect, test as base } from './fixtures/auth'

const resolutions = [[1280, 800], [1440, 900], [1920, 1080], [2560, 1440]] as const
const zone = 'Asia/Shanghai'
const test = base.extend<{ fixtures: { targetMonth: number } }>({
  fixtures: [async ({ page, request, baseURL, locale }, use) => {
    const access = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
    expect(access.ok(), await access.text()).toBe(true)
    await use(await dashboardFixtures(page, locale === 'zh-CN'))
  }, { timeout: 60_000 }],
})
test.use({ timezoneId: zone, reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } })

async function dashboardFixtures(page: Page, chinese: boolean) {
  const today = Temporal.Now.plainDateISO(zone)
  const upcomingToday = today.with({ month: 12, day: 22 })
  const date = (days: number) => upcomingToday.add({ days }).toString()
  const title = (cn: string, en: string) => chinese ? cn : en
  const schedule: HomeUpcomingItem[] = [
    { kind: 'event', id: 'birthday', title: title('朋友生日', 'A friend’s birthday'), date: date(0), occurrenceDate: date(0), emoji: '🎂' },
    { kind: 'task', id: 'notes', title: title('整理本周笔记和稍后要补充的参考资料', 'Organize this week’s notes and the reference material to review later'), date: date(1) },
    { kind: 'event', id: 'walk', title: title('周末散步', 'Weekend walk'), date: date(10), occurrenceDate: date(10), emoji: '🎉' },
    ...[100, 120, 145, 180, 205, 230].map((days, index): HomeUpcomingItem => ({
      kind: 'task', id: `task-${index}`, title: title(`计划 ${index + 1}`, `Plan ${index + 1}`), date: date(days),
    })),
  ]
  await page.route(/\/api\/diary\/life\/home-upcoming(?:\?|$)/, async route => {
    const query = new URL(route.request().url()).searchParams
    await route.fulfill({ json: {
      today: date(0), refreshAfterMs: 60_000,
      cursor: query.has('cursor') ? 'all' : 'first', hasMore: !query.has('cursor'),
      items: query.has('check') ? [] : query.has('cursor') ? schedule.slice(5) : schedule.slice(0, 5),
    } })
  })
  await page.route(/\/api\/home\/activity\/year\?/, route => route.fulfill({ json: {
    today: today.toString(),
    days: Array.from({ length: today.dayOfYear }, (_, index) => ({
      date: today.with({ month: 1, day: 1 }).add({ days: index }).toString(),
      diary: index % 5 === 0 ? 1 : 0, event: index % 11 === 0 ? 2 : 0,
      task: index % 4 === 0 ? 3 : 0, note: index % 29 === 0 ? 1 : 0, board: 0, ledger: index % 7 === 0 ? 8 : index % 3 === 0 ? 2 : 0,
    })),
  } }))
  await page.route('**/api/home/recent', route => route.fulfill({ json: { items: [
    { kind: 'note', id: '10000000-0000-0000-0000-000000000001', title: title('首页设计笔记', 'Dashboard design notes'), openedAt: Date.now() - 60_000 },
    { kind: 'board', id: '10000000-0000-0000-0000-000000000002', title: title('生活工作台草图', 'Personal workspace sketch'), openedAt: Date.now() - 86_400_000 },
  ] } }))
  await page.route('**/api/projects/home', route => route.fulfill({ json: { projects: [
    { id: '10000000-0000-0000-0000-000000000003', name: 'Nuvyn', description: title('个人知识与生活工作台', 'Personal knowledge and life workspace'), pinned: true, status: 'active', counts: { note: 12, board: 0, ledger: 0 } },
  ] } }))
  const categoryIcons = ['custom_builtin_category_expense_other', 'custom_builtin_category_expense_food', 'custom_builtin_category_expense_daily', 'custom_builtin_category_expense_clothing', 'custom_builtin_category_expense_transport', 'custom_builtin_category_expense_ingredients', 'custom_builtin_category_income_refund'] as const
  const categories = [
    [title('人情往来', 'Gifts'), 54312], [title('餐饮', 'Dining'), 47786],
    [title('日用', 'Household'), 13376], [title('服饰', 'Clothing'), 12125],
    [title('交通', 'Transport'), 8275], [title('食品', 'Groceries'), 3813],
    [title('退款抵扣', 'Refund credit'), -2264],
  ].map(([name, amountMinor], index) => ({ categoryId: 'category-' + index, name: String(name), amountMinor: Number(amountMinor), icon: categoryIcons[index] }))
  const spentMinor = categories.reduce((sum, row) => sum + row.amountMinor, 0)
  const budgetMinor = 240000
  const start = today.with({ day: 1 }).toString()
  const overview: LedgerBudgetExpenseOverview = { snapshot: 'visual-fixture', categories, budget: {
    cycle: { start, end: today.with({ day: today.daysInMonth }).toString() },
    currentStart: start, previousStart: null, nextStart: null, startDay: 1, overrideConflict: null, unresolvedCycles: [],
    currency: 'CNY', source: 'default', budgetMinor, currentDefaultMinor: budgetMinor, spentMinor,
    remainingMinor: budgetMinor - spentMinor, progress: spentMinor / budgetMinor,
    usagePercent: (spentMinor / budgetMinor * 100).toFixed(2), daysRemaining: today.daysInMonth - today.day + 1,
    dailyAllowanceMinor: 12000,
  } }
  await page.route('**/api/ledger/budgets/current/overview', route => route.fulfill({ json: overview }))
  return { targetMonth: today.month }
}

function geometry(page: Page) {
  return page.locator('.home-page').evaluate(home => {
    const box = (selector: string) => home.querySelector(selector)!.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number }
    const root = document.documentElement
    const alignRight = (selector: string) => {
      const edges = Array.from(home.querySelectorAll(selector), el => el.getBoundingClientRect().right)
      return Math.max(...edges) - Math.min(...edges)
    }
    const scrollbars = ['#home-upcoming-list', '.composition-scroll'].map(selector =>
      getComputedStyle(home.querySelector(selector)!).scrollbarWidth)
    return {
      upcoming: box('[aria-labelledby="home-upcoming-title"].home-panel'),
      recent: box('[aria-labelledby="home-recent-title"].home-panel'),
      budget: box('.budget-panel'), expenses: box('.expenses-panel'),
      upcomingFirst: box('#home-upcoming-list li:first-child .home-overview-name'),
      recentFirst: box('[aria-labelledby="home-recent-title"] li:first-child .home-overview-name'),
      recentIcons: Array.from(home.querySelectorAll('[aria-labelledby="home-recent-title"] li svg'), el => el.getBoundingClientRect().width),
      firstDateRight: home.querySelector('#home-upcoming-list time')!.getBoundingClientRect().right,
      dateRightSpread: alignRight('#home-upcoming-list time'),
      offsetRightSpread: alignRight('.home-upcoming-offset'),
      rootScrollbar: getComputedStyle(root).scrollbarWidth,
      pageOverflow: root.scrollHeight - root.clientHeight,
      fullBleed: home.parentElement!.getBoundingClientRect().width === root.clientWidth,
      contentHeight: home.getBoundingClientRect().height + document.querySelector('.navbar')!.getBoundingClientRect().height,
      amountColor: getComputedStyle(home.querySelector('.composition-scroll .ledger-breakdown-amount')!).color,
      expenseTitleColor: getComputedStyle(home.querySelector('#home-expenses-title')!).color,
      expenseBarColor: getComputedStyle(home.querySelector('.composition-scroll .ledger-breakdown-bar-fill')!).backgroundColor,
      scrollbars, overflow: root.scrollWidth > root.clientWidth,
    }
  })
}

for (const locale of ['zh-CN', 'en-US']) {
  test.describe(locale, () => {
    test.use({ locale, colorScheme: 'light' })
    test('polished Home keeps dates, icons, amounts and scroll edges aligned', async ({ page, fixtures }) => {
      const chinese = locale === 'zh-CN'
      const { targetMonth } = fixtures
      await page.goto('/')
      const upcoming = page.locator('#home-upcoming-list')
      const composition = page.locator('.composition-scroll')
      await upcoming.waitFor()
      await composition.waitFor()
      await page.locator('[aria-labelledby="home-recent-title"] li:nth-child(2)').waitFor()
      await expect(upcoming.getByRole('listitem')).toHaveCount(5)
      const screenshots = process.env.NUVYN_HOME_POLISH_SCREENSHOTS

      const month = page.locator(`[data-month="${String(targetMonth).padStart(2, '0')}"]`)
      const first = page.locator(`.activity-cell[data-activity-date="${Temporal.Now.plainDateISO(zone).with({ day: 1 })}"]`)
      expect(Math.abs((await month.boundingBox())!.x - (await first.boundingBox())!.x)).toBeLessThanOrEqual(1)
      for (const [width, height] of resolutions) {
        const theme = chinese === (width === 1440 || width === 2560) ? 'light' : 'dark'
        await page.setViewportSize({ width, height })
        const root = page.locator('html')
        if (await root.getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
        await expect(root).toHaveAttribute('data-theme', theme)
        const g = await geometry(page)
        const project = page.locator('.home-project-cards a').first()
        await expect(project).toHaveCSS('min-height', '66px')
        await expect(project).toHaveCSS('border-radius', '20px')
        await expect(project.locator('.home-project-icon svg').first()).toHaveCSS('width', '14px')
        const headings = page.locator('.home-page .home-panel-heading h2')
        await expect(headings).toHaveText(chinese
          ? ['项目', '年度活动', '即将发生', '最近访问', '预算', '支出构成']
          : ['Projects', 'Activity', 'Upcoming', 'Recent', 'Budget', 'Expenses'])
        await expect(headings.locator('small')).toHaveCount(0)
        for (const [left, right] of [[g.upcoming, g.recent], [g.budget, g.expenses]] as const) {
          expect(left.width).toBeCloseTo(right.width)
          expect(left.height).toBeCloseTo(right.height)
          expect(left.y).toBeCloseTo(right.y)
        }
        expect(g.upcomingFirst.x - g.upcoming.x).toBeCloseTo(g.recentFirst.x - g.recent.x)
        expect(g.upcomingFirst.y).toBeCloseTo(g.recentFirst.y)
        expect(g.recentIcons).toEqual([16, 16])
        expect(g.dateRightSpread).toBeLessThanOrEqual(1)
        expect(g.offsetRightSpread).toBeLessThanOrEqual(1)
        expect([g.rootScrollbar, ...g.scrollbars]).toEqual(['none', 'none', 'none'])
        expect(g.overflow).toBe(false)
        expect(g.fullBleed).toBe(true)
        if (g.contentHeight <= height) expect(g.pageOverflow).toBe(0)
        else expect(g.pageOverflow).toBeGreaterThan(0)
        expect(g.amountColor).toBe(g.expenseTitleColor)
        expect(g.amountColor).not.toBe(g.expenseBarColor)
        if (screenshots && (chinese === (width <= 1440))) {
          await page.screenshot({ path: `${screenshots}/home-after-${width}-${theme}-${locale}.png` })
        }
      }

    })
  })
}

test('Home keeps the date columns after paging and reveals the entire last expense', async ({ page, fixtures: _fixtures }) => {
  await page.goto('/')
  const upcoming = page.locator('#home-upcoming-list')
  const composition = page.locator('.composition-scroll')
  await upcoming.waitFor()
  await composition.waitFor()
  await page.locator('[aria-labelledby="home-recent-title"] li:nth-child(2)').waitFor()
  const firstMetrics = await geometry(page)
  await page.locator('.home-upcoming-more').click()
  await expect(upcoming.getByRole('listitem')).toHaveCount(9)
  const loaded = await geometry(page)
  expect(loaded.upcoming.height).toBeCloseTo(firstMetrics.upcoming.height)
  expect(loaded.firstDateRight).toBeCloseTo(firstMetrics.firstDateRight)
  expect(loaded.dateRightSpread).toBeLessThanOrEqual(1)
  expect(loaded.offsetRightSpread).toBeLessThanOrEqual(1)
  await expect(upcoming.locator('time').nth(3)).toContainText(/\d{4}/)
  await expect(upcoming.locator('.home-upcoming-offset').nth(3)).toContainText(/100/)

  await expect(composition).toHaveCSS('mask-image', /linear-gradient/)
  await composition.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(composition).toHaveCSS('mask-image', 'none')
  const last = composition.locator('li').last()
  await expect(last.locator('.ledger-breakdown-amount')).toContainText(/[-−]/)
  expect(await last.evaluate(el => el.closest('.composition-scroll')!.getBoundingClientRect().bottom
    - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(7)
})

test('Home scrolls the document only below its real content height', async ({ page, fixtures: _fixtures }) => {
  await page.goto('/')
  await page.locator('#home-upcoming-list').waitFor()
  await page.locator('.composition-scroll').waitFor()
  const required = await page.locator('.home-page').evaluate(home => Math.ceil(
    home.getBoundingClientRect().height + document.querySelector('.navbar')!.getBoundingClientRect().height,
  ))
  const actual = () => page.evaluate(() => {
    const root = document.scrollingElement!
    return { overflow: root.scrollHeight - root.clientHeight, position: root.scrollTop }
  })

  for (const height of [required, required + 2]) {
    await page.setViewportSize({ width: 1440, height })
    await page.mouse.move(12, 160)
    await page.mouse.wheel(0, 120)
    expect(await actual()).toEqual({ overflow: 0, position: 0 })
  }
  await page.setViewportSize({ width: 1440, height: required - 2 })
  const { overflow } = await actual()
  expect(overflow).toBeGreaterThan(0)
  await page.keyboard.press('End')
  await expect.poll(async () => (await actual()).position).toBe(overflow)
  await expect(page.locator('html')).toHaveCSS('scrollbar-width', 'none')
})

for (const locale of ['zh-CN', 'en-US']) {
  test.describe(locale + ' panel titles', () => {
    test.use({ locale, colorScheme: 'light' })
    test('Home uses single-language headings without moving panel actions', async ({ page, fixtures: _fixtures }, testInfo) => {
      const chinese = locale === 'zh-CN'
      await page.setViewportSize({ width: 1440, height: 1080 })
      await page.goto('/')
      await page.locator('#home-upcoming-list li').first().waitFor()
      await page.locator('.composition-scroll li').first().waitFor()
      await page.locator('.home-project-cards a').first().waitFor()
      await page.locator('[aria-labelledby="home-recent-title"] li').first().waitFor()
      const titles = page.locator('.home-page .home-panel-heading h2')
      const expected = chinese ? ['项目', '年度活动', '即将发生', '最近访问', '预算', '支出构成'] : ['Projects', 'Activity', 'Upcoming', 'Recent', 'Budget', 'Expenses']
      await expect(titles).toHaveText(expected)
      await expect(titles.locator('small')).toHaveCount(0)
      for (const theme of ['light', 'dark']) {
        const root = page.locator('html')
        if (await root.getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
        await expect(root).toHaveAttribute('data-theme', theme)
        const geometry = await page.locator('.home-page').evaluate(home => {
          const rect = (el: Element) => {
            const { x, y, width, height } = el.getBoundingClientRect()
            return { x, y, width, height }
          }
          const headers = [...home.querySelectorAll('.home-panel-heading')]
          return {
            panels: headers.map(header => rect(header.parentElement!)),
            headers: headers.map(rect),
            actions: headers.map(header => [...header.querySelectorAll('button, a')].map(rect)),
            titleStyles: headers.map(header => {
              const title = header.querySelector('h2')!
              const css = getComputedStyle(title)
              const { x, y, height } = rect(title)
              return { x, y, height, fontSize: css.fontSize, fontWeight: css.fontWeight, color: css.color }
            }),
            pageOverflow: document.documentElement.scrollHeight - document.documentElement.clientHeight,
            horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          }
        })
        await writeFile(testInfo.outputPath('title-geometry-' + theme + '.json'), JSON.stringify(geometry, null, 2))
        await page.screenshot({ path: testInfo.outputPath('titles-' + locale + '-' + theme + '.png'), animations: 'disabled' })
        expect(geometry.horizontalOverflow).toBe(0)
        expect(geometry.pageOverflow).toBe(0)
      }
      await page.getByRole('link', { name: chinese ? '全部项目' : 'All projects', exact: true }).click()
      const list = page.getByRole('dialog', { name: chinese ? '全部项目' : 'All projects', exact: true })
      await expect(list).toBeVisible()
      await expect(list.locator('.project-list-heading h2')).toHaveText(expected[0]!)
      await expect(list.locator('.project-list-heading small')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('project-list-' + locale + '.png'), animations: 'disabled' })
      await list.getByRole('button', { name: chinese ? '关闭全部项目' : 'Close all projects' }).click()
      await expect(list).toBeHidden()
      await page.locator('.activity-cell').first().click()
      const recap = page.getByRole('dialog', { name: chinese ? '活动回顾' : 'Activity', exact: true })
      await expect(recap).toBeVisible()
      await expect(recap.locator('.activity-modal-title')).toHaveText(chinese ? '活动回顾' : 'Activity')
      await expect(recap.locator('.activity-modal-title small')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('activity-recap-' + locale + '.png'), animations: 'disabled' })
    })
  })
}


test.describe('mobile Home', () => {
  test.use({ locale: 'zh-CN', colorScheme: 'light' })
  test('Mobile Home uses the existing navbar and readable unclipped single-column panels', async ({ page, fixtures: _fixtures }) => {
    await page.setViewportSize({ width: 430, height: 920 })
    const loaded = page.waitForResponse(response => response.url().endsWith('/api/ledger/budgets/current/overview') && response.ok())
    await page.goto('/')
    const overview: LedgerBudgetExpenseOverview = await (await loaded).json()
    const upcoming = page.locator('#home-upcoming-list')
    const composition = page.locator('.composition-scroll')
    await expect(upcoming.getByRole('listitem')).toHaveCount(5)
    await expect(upcoming.getByRole('listitem').nth(4)).toBeInViewport({ ratio: 1 })
    await expect(composition.locator('.composition-row')).toHaveCount(7)
    await expect(composition.locator('.composition-row').nth(4)).toBeInViewport({ ratio: 1 })
    await expect(composition.locator('.composition-row').last()).not.toBeInViewport()
    await expect(composition).toHaveCSS('overflow-y', 'auto')
    const sizes = () => home.locator('.home-panel').evaluateAll(panels => panels.map(panel => panel.getBoundingClientRect().height))
    const home = page.locator('.home-page')
    await expect(home.locator('.home-panel-heading h2')).toHaveText(['即将发生', '预算', '支出构成'])
    await expect(page.locator('.navbar-inner')).toHaveCSS('height', '36px')
    await expect(page.locator('.home-cat, #home-cat-nav-controls')).toHaveCount(0)
    const screenshots = process.env.NUVYN_HOME_POLISH_SCREENSHOTS
    const verifyOneScreen = async () => {
      const [first, , last] = await sizes()
      expect(first).toBeLessThan(last!)
      expect(await home.evaluate(el => el.getBoundingClientRect().bottom)).toBeCloseTo(await page.evaluate(() => innerHeight), 0)
      expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1)
    }
    await verifyOneScreen()
    const initialSizes = await sizes()
    for (const theme of ['light', 'dark']) {
      if (await page.locator('html').getAttribute('data-theme') !== theme) await page.locator('.theme-toggle').click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.mouse.move(8, 45)
      await expect(page.getByRole('tooltip')).toHaveCount(0)
      if (screenshots) await page.screenshot({ path: `${screenshots}/mobile-home-populated-${theme}.png` })
    }
    for (const width of [320, 370, 430, 600]) {
      await page.setViewportSize({ width, height: 760 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      await expect(upcoming).toHaveCSS('overflow-y', 'auto')
      await expect(composition).toHaveCSS('mask-image', 'none')
      await verifyOneScreen()
      await expect(home.getByRole('region', { name: '支出构成', exact: true })).toBeInViewport({ ratio: 1 })
      await expect(upcoming.getByRole('listitem').nth(4)).toBeInViewport({ ratio: 1 })
      await expect(composition.locator('.composition-row').nth(4)).toBeInViewport({ ratio: 1 })
      if (width === 370) {
        expect(await upcoming.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
        expect(await composition.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
        if (screenshots) await page.screenshot({ path: `${screenshots}/mobile-home-370x760-dark.png` })
        await page.locator('.theme-toggle').click()
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
        await page.mouse.move(8, 45)
        await expect(page.getByRole('tooltip')).toHaveCount(0)
        if (screenshots) await page.screenshot({ path: `${screenshots}/mobile-home-370x760-light.png` })
      }
    }
    await page.locator('.home-upcoming-more').click()
    await expect(upcoming.getByRole('listitem')).toHaveCount(9)
    await upcoming.getByRole('listitem').last().scrollIntoViewIfNeeded()
    await expect(upcoming.getByRole('listitem').last()).toBeInViewport()
    expect(await upcoming.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await page.setViewportSize({ width: 430, height: 920 })
    await page.evaluate(() => scrollTo(0, 0))
    await verifyOneScreen()
    const more = home.getByRole('button', { name: '查看更多', exact: true })
    // The complete composition is always rendered, with no View all action.
    await expect(more).toHaveCount(0)
    await expect(composition.locator('.composition-row')).toHaveCount(7)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await composition.locator('.composition-row').last().scrollIntoViewIfNeeded()
    await expect(composition.locator('.composition-row').last()).toBeInViewport()
    expect(await composition.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await verifyOneScreen()
    await page.mouse.move(8, 45)
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    if (screenshots) await page.screenshot({ path: `${screenshots}/mobile-home-scrolled-expenses.png` })

    // Fewer rows must not change panel geometry or leave the View all action.
    // Keep the same cycle while returning a small, internally consistent fixture.
    const fewer = overview.categories.slice(0, 2)
    const spentMinor = fewer.reduce((sum, row) => sum + row.amountMinor, 0)
    const remainingMinor = overview.budget.budgetMinor! - spentMinor
    await page.route('**/api/ledger/budgets/current/overview', route => route.fulfill({ json: {
      ...overview, snapshot: 'mobile-fewer', categories: fewer,
      budget: { ...overview.budget, spentMinor, remainingMinor,
          dailyAllowanceMinor: Math.floor(remainingMinor / overview.budget.daysRemaining!),
          usagePercent: (spentMinor / overview.budget.budgetMinor! * 100).toFixed(2),
          progress: spentMinor / overview.budget.budgetMinor! },
    } }))
    await page.route(/\/api\/diary\/life\/home-upcoming(?:\?|$)/, route => route.fulfill({ json: {
      today: Temporal.Now.plainDateISO(zone).toString(), refreshAfterMs: 60000, items: [], cursor: null, hasMore: false,
    } }))
    await page.reload()
    await expect(composition.locator('.composition-row')).toHaveCount(2)
    await expect(upcoming).toHaveCount(0)
    await expect(more).toHaveCount(0)
    await verifyOneScreen()
    const sparseSizes = await sizes()
    sparseSizes.forEach((height, index) => expect(height).toBeCloseTo(initialSizes[index]!, 0))
    if (screenshots) await page.screenshot({ path: `${screenshots}/mobile-home-few.png` })
  })
})
