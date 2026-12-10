import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import { createDoc, interceptHistory } from './helpers/edit-program'

const panel = (page: Page) => page.locator('.history-panel')
const changed = (page: Page) => panel(page).locator('.history-change-row')
const timeline = (page: Page) => panel(page).locator('.history-timeline-scroll')
const openHistory = async (page: Page) => {
  await page.locator('button.ab-btn[aria-label="History"]').click()
  await expect(panel(page).locator('#history-version-message')).toBeVisible()
}

const measure = (page: Page) => panel(page).evaluate(root => {
  const rect = (selector: string) => {
    const { x, y, width, height } = root.querySelector(selector)!.getBoundingClientRect()
    return { x, y, width, height }
  }
  return {
    list: rect('.history-changes-list, .history-changes-empty'),
    input: rect('#history-version-message'),
    ai: rect('.history-generate-message'),
    commit: rect('.history-create-version'),
    heading: rect('.history-timeline-heading'),
    timeline: rect('.history-timeline-scroll'),
    panelHeight: root.clientHeight,
    panelOverflow: root.scrollHeight - root.clientHeight,
  }
})
type Geometry = Awaited<ReturnType<typeof measure>>

function expectSameGeometry(before: Geometry, after: Geometry) {
  for (const item of ['list', 'input', 'ai', 'commit', 'heading', 'timeline'] as const) {
    for (const axis of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(after[item][axis] - before[item][axis]), `${item}.${axis}`).toBeLessThanOrEqual(2)
    }
  }
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`left History layout · ${theme}`, () => {
    test.use({ locale: 'en-US', viewport: { width: 1440, height: 900 }, colorScheme: theme })

    test('keeps controls aligned across empty and overflowing lists', async ({ page }, testInfo) => {
      await interceptHistory(page, { files: [], raw: '', sha: 'unused' })
      let count = 0
      let historyCount = 0
      await page.route('**/api/history/status', route => route.fulfill({
        json: { available: true, dirty: Array.from({ length: count }, (_, i) => ({
          path: `inbox/layout-example-${i + 1}.md`, index: ' ', worktree: 'M',
        })) },
      }))
      await page.route('**/api/history/log?*', route => route.fulfill({
        json: { commits: Array.from({ length: historyCount }, (_, i) => ({
          sha: `sidebar-layout-${i}`, parents: [], author: 'E2E', date: '2026-07-21T08:00:00.000Z',
          subject: `Example version ${i + 1}`, body: '', files: [`inbox/layout-example-${i + 1}.md`],
        })) },
      }))
      await page.addInitScript(theme => {
        localStorage.setItem('nuvyn.theme', theme)
        localStorage.setItem('nuvyn.vault.layout', JSON.stringify({ activePanel: 'files', sidePanelWidth: 300 }))
      }, theme)
      const view = async (rows: number, versions: number) => {
        count = rows
        historyCount = versions
        await page.goto('/vault')
        await openHistory(page)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(changed(page)).toHaveCount(rows)
        if (!rows) await expect(panel(page).locator('.history-changes-empty')).toHaveText('No changed documents.')
        if (!versions) await expect(timeline(page).locator('.history-empty-inline')).toHaveText('No history yet.')
        else {
          await timeline(page).locator('.history-timeline-group-header').click()
          await expect(timeline(page).locator('.history-commit-row')).toHaveCount(versions)
        }
        return measure(page)
      }

      const empty = await view(0, 0)
      await panel(page).screenshot({ path: testInfo.outputPath('empty-tall.png') })
      const one = await view(1, 1)
      const many = await view(16, 35)
      await panel(page).screenshot({ path: testInfo.outputPath('changes-tall.png') })
      await page.setViewportSize({ width: 1440, height: 380 })
      const shortMany = await measure(page)
      await panel(page).screenshot({ path: testInfo.outputPath('changes-short.png') })
      const shortEmpty = await view(0, 0)
      await panel(page).screenshot({ path: testInfo.outputPath('empty-short.png') })
      const all = { empty, one, many, shortMany, shortEmpty }
      await testInfo.attach('history-layout', { body: JSON.stringify(all), contentType: 'application/json' })
      expectSameGeometry(empty, one)
      expectSameGeometry(empty, many)
      expectSameGeometry(shortEmpty, shortMany)
      expect(many.list.height).toBeCloseTo(180, 0)
      expect(shortMany.list.height).toBeLessThan(many.list.height)
      expect(shortMany.timeline.height).toBeGreaterThanOrEqual(60)
      for (const box of Object.values(all)) {
        expect(box.panelOverflow).toBeLessThanOrEqual(1)
        expect(box.commit.y + box.commit.height).toBeLessThan(box.heading.y)
      }

      await view(16, 35)
      const list = panel(page).locator('.history-changes-list')
      const assertHiddenScrolling = async (scroll: typeof list) => {
        await scroll.hover()
        const metrics = await scroll.evaluate(el => ({
          max: el.scrollHeight - el.clientHeight, bar: getComputedStyle(el).scrollbarWidth,
          overflow: getComputedStyle(el).overflowY,
        }))
        expect(metrics).toMatchObject({ bar: 'none', overflow: 'auto' })
        expect(metrics.max).toBeGreaterThan(0)
        await page.mouse.wheel(0, 200)
        await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
      }
      await assertHiddenScrolling(list)
      expect(await timeline(page).evaluate(el => el.scrollTop)).toBe(0)
      const saved = await list.evaluate(el => el.scrollTop)
      await assertHiddenScrolling(timeline(page))
      expect(await list.evaluate(el => el.scrollTop)).toBe(saved)
    })
  })
}

test('real version creation and withdrawal keep the composer in place', async ({ page, request }) => {
  const path = 'literature/history-layout-version-' + Date.now()
  const message = 'History layout version lifecycle'
  await page.setViewportSize({ width: 1440, height: 760 })
  await createDoc(request, path, '# Geometry lifecycle\n\nKeep this file after withdrawal.', [])
  try {
    await page.goto('/vault')
    await openHistory(page)
    const row = changed(page).filter({ has: page.getByRole('checkbox', { name: path + '.md', exact: false }) })
    await expect(row).toHaveCount(1)
    for (const checkbox of await changed(page).getByRole('checkbox', { checked: true }).all()) {
      if (!(await checkbox.getAttribute('aria-label'))?.includes(path + '.md')) await checkbox.click()
    }
    const checkbox = row.getByRole('checkbox')
    if (await checkbox.getAttribute('aria-checked') !== 'true') await checkbox.click()
    await expect(checkbox).toBeChecked()
    const before = await measure(page)
    await panel(page).locator('#history-version-message').fill(message)
    const commitResponse = page.waitForResponse(r => r.url().endsWith('/api/history/commits') && r.request().method() === 'POST')
    await panel(page).locator('.history-create-version').click()
    expect((await commitResponse).ok()).toBe(true)
    await expect(row).toHaveCount(0)
    await expect(panel(page).locator('#history-version-message')).toHaveValue('')
    expectSameGeometry(before, await measure(page))

    const day = timeline(page).locator('.history-timeline-group-header').first()
    const commit = timeline(page).getByRole('treeitem', { name: new RegExp(message) })
    await expect(day).toBeVisible()
    if (await day.getAttribute('aria-expanded') !== 'true') await day.click()
    await expect(commit).toBeVisible()
    await commit.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Withdraw latest version' }).click()
    const withdrawResponse = page.waitForResponse(r => r.url().endsWith('/api/history/drop') && r.request().method() === 'POST')
    await page.getByRole('button', { name: 'Withdraw version', exact: true }).click()
    expect((await withdrawResponse).ok()).toBe(true)
    await expect(row).toHaveCount(1)
    await expect(commit).toHaveCount(0)
    expectSameGeometry(before, await measure(page))
    expect((await (await request.get('/api/posts/' + path)).json()).raw).toContain('Keep this file after withdrawal.')
  } finally {
    await request.delete('/api/posts/' + path)
  }
})
