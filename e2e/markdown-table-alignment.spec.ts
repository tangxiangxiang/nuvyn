import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { Locator } from '@playwright/test'
import { test, expect } from './fixtures/auth'
import { chooseDocumentExport } from './helpers/document-export'
import { createDoc, interceptHistory } from './helpers/edit-program'

const alignedTable = [
  '| Default | Left | Center | Right |',
  '| --- | :--- | :---: | ---: |',
  '| Text | :badge[Ready]{success} | [Link](https://example.com) | `code` |',
].join('\n')
const expected = ['left', 'left', 'center', 'right']

async function expectAligned(table: Locator) {
  await expect(table.locator('thead th')).toHaveCount(4)
  await expect(table.locator('tbody td')).toHaveCount(4)
  for (const kind of ['thead th', 'tbody td']) {
    expect(await table.locator(kind).evaluateAll(cells => cells.map(cell => getComputedStyle(cell).textAlign))).toEqual(expected)
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`renders Markdown table alignment in the ${theme} Reader`, async ({ page, request }, info) => {
    const path = 'inbox/alignment-' + randomUUID().slice(0, 8)
    await page.addInitScript(value => {
      localStorage.setItem('nuvyn.theme', value)
      localStorage.setItem('nuvyn.vault.viewMode', 'read')
    }, theme)
    await createDoc(request, path, '# Column alignment\n\n' + alignedTable, [])
    try {
      await page.goto('/vault/' + path)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const table = page.locator('.reading-pane article table')
      await expectAligned(table)
      await expect(table.locator('tbody td').nth(1).locator('.nuvyn-badge-success')).toHaveText('Ready')
      await expect(table.locator('tbody td').nth(2).locator('a')).toHaveText('Link')
      await expect(table.locator('tbody td').nth(3).locator('code')).toHaveText('code')
      await table.screenshot({ path: info.outputPath(`reader-table-${theme}.png`), animations: 'disabled' })
    } finally {
      await request.delete('/api/posts/' + path)
    }
  })
}

test('keeps the Markdown Guide table aligned and leaves revision comparisons as source', async ({ page, request }, info) => {
  const path = 'literature/alignment-history-' + randomUUID().slice(0, 8)
  const raw = '# Revision table\n\n' + alignedTable
  await page.addInitScript(() => localStorage.setItem('nuvyn.vault.viewMode', 'read'))
  await createDoc(request, path, raw, [])
  await interceptHistory(page, { files: [path + '.md'], raw, sha: 'alignment-revision' })
  try {
    await page.goto('/vault/' + path)
    await expectAligned(page.locator('.reading-pane article table'))
    await page.getByTestId('markdown-guide-trigger').click()
    const guide = page.getByTestId('markdown-guide-dialog')
    const guideTable = guide.locator('.markdown-guide-rendered table').filter({ hasText: '进行中' })
    await expect(guideTable.locator('thead th').nth(1)).toHaveCSS('text-align', 'right')
    await expect(guideTable.locator('tbody td').nth(1)).toHaveCSS('text-align', 'right')
    await guideTable.screenshot({ path: info.outputPath('guide-table.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(guide).not.toBeVisible()

    await page.locator('.right-rail [data-tab="history"]').click()
    await page.locator('.right-rail .history-file-commit-row').click()
    const comparison = page.locator('.history-comparison-pane')
    await expect(comparison).toBeVisible()
    await expect(comparison).toContainText('| --- | :--- | :---: | ---: |')
    await expect(comparison.locator('table')).toHaveCount(0)
  } finally {
    await request.delete('/api/posts/' + path)
  }
})

test('downloads aligned HTML and PDF using the rendered table', async ({ page, request, browser }, info) => {
  const path = 'inbox/alignment-export-' + randomUUID().slice(0, 8)
  const raw = '# Column alignment\n\n' + alignedTable
  await page.addInitScript(() => {
    localStorage.setItem('nuvyn.theme', 'dark')
    localStorage.setItem('nuvyn.vault.viewMode', 'read')
  })
  await createDoc(request, path, raw, [])
  const offline = await browser.newContext({ offline: true })
  try {
    await page.goto('/vault/' + path)
    await expectAligned(page.locator('.reading-pane article table'))
    const row = page.locator(`[data-tree-key="file:${path}"]`)
    if (!await row.isVisible()) await page.locator('[data-tree-key="folder:inbox"] > .row-line .chevron').click()

    for (const format of ['html', 'pdf'] as const) {
      if (format === 'pdf') {
        await page.evaluate(async () => {
          // Observe the actual paginated clone handed to html2canvas,
          // not just the app's live Reader or prepared HTML output.
          const { __testing__ } = await import('/src/lib/pdfExport.ts')
          __testing__.setPdfCloneObserver((doc) => {
            const target = doc.querySelector('.html2pdf__container [data-nuvyn-pdf-download-root="true"]')
            if (!target || !doc.defaultView) throw new Error('Missing paginated PDF table')
            const measure = (selector: string) => Array.from(target.querySelectorAll(selector), cell =>
              doc.defaultView!.getComputedStyle(cell).textAlign)
            document.documentElement.dataset.pdfAlignment = JSON.stringify([measure('thead th'), measure('tbody td')])
          })
        })
      }
      await row.locator(':scope > .row-line').click({ button: 'right' })
      const pending = page.waitForEvent('download')
      await chooseDocumentExport(page, format)
      const artifact = info.outputPath(`aligned-table.${format}`)
      const download = await pending
      await download.saveAs(artifact)
      if (format === 'html') {
        const reader = await offline.newPage()
        await reader.goto(pathToFileURL(artifact).href)
        await expectAligned(reader.locator('article table'))
        await reader.locator('article table').screenshot({ path: info.outputPath('offline-table.png'), animations: 'disabled' })
        await reader.close()
      } else {
        expect((await readFile(artifact)).subarray(0, 5).toString()).toBe('%PDF-')
        await expect(page.locator('html')).toHaveAttribute('data-pdf-alignment', JSON.stringify([expected, expected]))
      }
    }
  } finally {
    await offline.close()
    await request.delete('/api/posts/' + path)
  }
})
