import { test, expect } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc, gotoVaultReady, interceptHistory, openDoc } from './helpers/edit-program'

for (const locale of ['en-US', 'zh-CN']) {
  test.describe(locale, () => {
    test.use({ locale })

    test('changes composer stays compact and explains disabled submission', async ({ page }) => {
      const longPath = 'inbox/a-very-long-document-title-for-sidebar-layout-testing.md'
      await interceptHistory(page, { files: [longPath], raw: '# Preview', sha: 'preview-test', subject: 'Preview changes' })
      await page.route('**/api/history/status', route => route.fulfill({
        json: { available: true, dirty: [
          { path: longPath, index: ' ', worktree: 'M' },
          { path: 'inbox/new.md', index: '?', worktree: '?' },
        ] },
      }))
      await page.goto('/vault')
      await page.locator(`button.ab-btn[aria-label="${locale === 'zh-CN' ? '历史' : 'History'}"]`).click()
      await expect(page.locator('.history-selected-count')).toHaveCount(0)
      await expect(page.locator('.history-create-version')).toBeDisabled()
      await expect(page.locator('.history-create-action')).toHaveAttribute('title', locale === 'zh-CN' ? '填写提交说明后即可创建版本' : 'Enter a version message to create this version')
      const input = page.locator('#history-version-message')
      const ai = page.locator('.history-generate-message')
      const inputBox = await input.boundingBox()
      const aiBox = await ai.boundingBox()
      expect(aiBox!.y).toBeGreaterThanOrEqual(inputBox!.y + inputBox!.height)
      const submitBox = await page.locator('.history-create-version').boundingBox()
      expect(aiBox!.height).toBeCloseTo(submitBox!.height, 0)
      expect(aiBox!.y).toBeCloseTo(submitBox!.y, 0)
      expect(submitBox!.x - (aiBox!.x + aiBox!.width)).toBeCloseTo(0, 0)
      expect(aiBox!.width).toBeCloseTo(submitBox!.width, 0)
      const actionBox = await page.locator('.history-composer-actions').boundingBox()
      expect(aiBox!.x).toBeCloseTo(actionBox!.x, 0)
      expect(submitBox!.x + submitBox!.width).toBeCloseTo(actionBox!.x + actionBox!.width, 0)
      if (locale === 'zh-CN') await page.locator('.history-version-composer').screenshot({ path: '/tmp/nuvyn-history-composer-buttons-preview.png' })
      await input.fill('Preview changes')
      await expect(page.locator('.history-create-version')).toBeEnabled()
      await expect(page.locator('.history-commit-hint')).toHaveCount(0)
      await page.locator('.history-changes-actions button').click()
      await expect(page.locator('.history-create-action')).toHaveAttribute('title', locale === 'zh-CN' ? '请选择要提交的文件' : 'Select files to include in this version')
      await expect(ai).toBeDisabled()
      await page.locator('.history-changes-actions button').click()
      const title = page.locator('.history-change-copy strong').first()
      expect(await title.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
      await expect(page.locator('.history-change-open').first()).toHaveAttribute('title', `a-very-long-document-title-for-sidebar-layout-testing\n${longPath}`)
      const statusEdges = await page.locator('.history-change-status').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().right))
      expect(statusEdges[0]).toBeCloseTo(statusEdges[1]!, 0)
      if (locale === 'zh-CN') await page.locator('.history-panel').screenshot({ path: '/tmp/nuvyn-history-composer-preview.png' })
      const splitter = page.locator('.splitter:not(.splitter-toc)')
      const splitterBox = await splitter.boundingBox()
      await splitter.dispatchEvent('pointerdown', { clientX: splitterBox!.x + splitterBox!.width / 2 })
      await page.mouse.move(0, splitterBox!.y + 80)
      await page.mouse.up()
      expect(await page.locator('.history-composer-actions').evaluate(element => {
        const bounds = element.getBoundingClientRect()
        return [...element.querySelectorAll('button')].every(child => {
          const box = child.getBoundingClientRect()
          return box.left >= bounds.left && box.right <= bounds.right + 1
        })
      })).toBe(true)
      await expect(page.locator('.history-create-version')).toBeEnabled()
    })

    test('history rows use sidebar hover colors without accent text', async ({ page }) => {
      await interceptHistory(page, { files: ['inbox/hover-note.md'], raw: '# Hover note', sha: 'hover-test', subject: 'Hover test' })
      await page.goto('/vault')
      await page.locator(`button.ab-btn[aria-label="${locale === 'zh-CN' ? '历史' : 'History'}"]`).click()
      const day = page.locator('.history-timeline-group-header').first()
      await expect(day.locator('.history-timeline-group-title')).toHaveText(locale === 'zh-CN' ? '2026-07-21 周二' : '2026-07-21 Tue')
      await day.click()
      const commit = page.locator('.history-commit-row').first()
      await commit.click()
      await expect(commit).toHaveAttribute('title', 'Hover test\nhover-t')
      await expect(page.locator('.history-commit-tooltip')).toHaveCount(0)
      const file = page.locator('.history-file-row').first()
      await expect(day.locator('.history-timeline-count')).toHaveText(locale === 'zh-CN' ? '1 次提交' : '1 commit')
      await expect(commit.locator('.history-row-file-count')).toHaveText(locale === 'zh-CN' ? '1 个文件' : '1 file')
      await expect.poll(() => commit.locator('.history-row-title').evaluate(element => {
        const probe = document.createElement('span')
        probe.style.color = 'var(--vs-text-1)'
        element.append(probe)
        const matches = getComputedStyle(element).color === getComputedStyle(probe).color
        probe.remove()
        return matches
      })).toBe(true)
      const dateEdge = await day.locator('.history-timeline-count').boundingBox()
      const commitEdge = await commit.locator('.history-row-file-count').boundingBox()
      expect(dateEdge).not.toBeNull()
      expect(commitEdge).not.toBeNull()
      expect(dateEdge!.x + dateEdge!.width).toBeCloseTo(commitEdge!.x + commitEdge!.width, 0)
      const textRight = (element: Element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        return range.getBoundingClientRect().right
      }
      expect(await day.locator('.history-timeline-count').evaluate(textRight))
        .toBeCloseTo(await commit.locator('.history-row-file-count').evaluate(textRight), 0)
      for (const row of [day, commit, file]) {
        await row.hover()
        await expect.poll(() => row.evaluate(element => {
          const probe = document.createElement('span')
          probe.style.backgroundColor = 'var(--vs-hover-bg)'
          probe.style.color = 'var(--vs-text-1)'
          element.append(probe)
          const reference = getComputedStyle(probe)
          const actual = getComputedStyle(element)
          const result = actual.backgroundColor === reference.backgroundColor && actual.color === reference.color
          probe.remove()
          return result
        })).toBe(true)
      }
    })
  })
}

for (const { railWidth, colorScheme } of [{ railWidth: 280, colorScheme: 'light' }, { railWidth: 520, colorScheme: 'dark' }] as const) {
  test(`file history aligns title and time within the ${railWidth}px ${colorScheme} rail`, async ({ page, request }) => {
    const slug = `literature/history-alignment-${railWidth}`
    const created: string[] = []
    const subject = 'An intentionally long version title '.repeat(9).trim()
    await page.setViewportSize({ width: 1600, height: 850 })
    await page.emulateMedia({ colorScheme })
    await page.addInitScript(width => {
      localStorage.setItem('nuvyn.vault.layout', JSON.stringify({
        activePanel: 'files', rightRailTab: 'history', rightRailCollapsed: false, rightRailWidth: width,
      }))
    }, railWidth)
    try {
      await createDoc(request, slug, '# History alignment', created)
      await interceptHistory(page, { files: [`${slug}.md`], raw: '# Earlier version', sha: 'rail-alignment', subject })
      await gotoVaultReady(page)
      await openDoc(page, slug)
      await page.locator('.right-rail [data-tab="history"]').click()
      const rail = page.locator('.right-rail-history')
      const header = rail.locator('.history-timeline-group-header')
      const row = rail.locator('.history-file-commit-row')
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
      await expect(row).toBeVisible()
      const widths = await rail.evaluate(el => ({
        rail: el.getBoundingClientRect().width,
        row: el.querySelector('.history-file-commit-row')!.getBoundingClientRect().width,
      }))
      expect(widths.rail).toBeCloseTo(railWidth, 0)
      expect(widths.row).toBeGreaterThan(railWidth - 24)
      const alignment = await rail.evaluate(el => {
        const group = el.querySelector('.history-timeline-group-header')!.getBoundingClientRect()
        const count = el.querySelector('.history-timeline-count')!.getBoundingClientRect()
        const row = el.querySelector('.history-file-commit-row')!
        const icon = row.querySelector('.history-commit-marker')!.getBoundingClientRect()
        const title = row.querySelector<HTMLElement>('.history-row-title')!
        const time = row.querySelector<HTMLElement>('.history-row-meta')!
        const timeText = document.createRange()
        timeText.selectNodeContents(time)
        return {
          groupInset: count.right - group.right,
          iconInset: icon.left - row.getBoundingClientRect().left,
          timeOffset: time.getBoundingClientRect().right - count.right,
          timeClipped: timeText.getBoundingClientRect().width > time.getBoundingClientRect().width + 1,
          titleEllipsized: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
        }
      })
      expect(alignment.iconInset).toBeCloseTo(28, 0)
      expect(alignment.groupInset).toBeCloseTo(-18, 0)
      expect(alignment.timeOffset).toBeCloseTo(0, 0)
      expect(alignment.timeClipped).toBe(false)
      expect(alignment.titleEllipsized).toBe(true)
      await row.click({ position: { x: 4, y: 14 } })
      await expect(row).toHaveAttribute('aria-selected', 'true')

      await page.locator('button.ab-btn[aria-label="History"]').click()
      const left = page.locator('.history-panel')
      const leftHeader = left.locator('.history-timeline-group-header')
      await leftHeader.click()
      const leftCommit = left.locator('.history-commit-row')
      const headerCount = await leftHeader.locator('.history-timeline-count').boundingBox()
      const commitCount = await leftCommit.locator('.history-row-file-count').boundingBox()
      expect(commitCount!.x + commitCount!.width).toBeCloseTo(headerCount!.x + headerCount!.width, 0)
      await expect(header).toHaveCount(1)
    } finally {
      await cleanupCreatedPaths(request, created)
    }
  })
}
