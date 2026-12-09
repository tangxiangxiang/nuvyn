import { expect, test } from '@playwright/test'

test('inline badges keep their colors in the reader and printable exports', async ({ page }, testInfo) => {
  await page.goto('/__markdown-test?mode=reading')
  await page.evaluate(async () => {
    const { render } = await import('/src/lib/markdown.ts')
    const { useTheme } = await import('/src/composables/useTheme.ts')
    useTheme().set('light')
    const article = document.createElement('article')
    article.id = 'badge-fixture'
    article.className = 'article reading'
    article.innerHTML = await render([
      '## API :badge[v2.0]{info}', '',
      '项目 :badge[默认] :badge[进行中]{info} :badge[已完成]{success} :badge[注意]{warning} :badge[阻塞]{danger} :badge[精通]{purple}', '',
      '| 技术 | 熟练度 |', '| --- | --- |', '| Vue | :badge[熟悉]{success} |',
    ].join('\n'))
    document.body.replaceChildren(article)
  })
  const article = page.locator('#badge-fixture')
  const badges = article.locator('p .nuvyn-badge')
  await expect(badges).toHaveCount(6)
  await expect(article.locator('td .nuvyn-badge')).toHaveText('熟悉')

  const palette = () => badges.evaluateAll((elements) => elements.map((element) => {
    const { color, backgroundColor, display } = getComputedStyle(element)
    return { color, backgroundColor, display }
  }))

  const light = await palette()
  await article.screenshot({ path: testInfo.outputPath('badges-light.png') })
  await page.evaluate(async () => (await import('/src/composables/useTheme.ts')).useTheme().set('dark'))
  const dark = await palette()
  await article.screenshot({ path: testInfo.outputPath('badges-dark.png') })
  for (const colors of [light, dark]) {
    expect(new Set(colors.map(({ color }) => color)).size).toBe(6)
    expect(colors.every(({ display, backgroundColor }) => display === 'inline' && backgroundColor !== 'rgba(0, 0, 0, 0)')).toBe(true)
  }
  expect(dark.every(({ color }, index) => color !== light[index]?.color)).toBe(true)

  const html = await page.evaluate(async () => {
    const { buildHtmlDocument } = await import('/src/lib/htmlExport.ts')
    return buildHtmlDocument({
      snapshot: { path: 'inbox/badges', title: 'Badges', raw: '', filename: 'badges.md' },
      article: document.querySelector<HTMLElement>('#badge-fixture')!,
      signal: new AbortController().signal,
    })
  })
  const offline = await page.context().newPage()
  try {
    await offline.setContent(html)
    await expect(offline.locator('td .nuvyn-badge-success')).toHaveText('熟悉')
    await expect(offline.locator('p .nuvyn-badge-info')).toHaveCSS('color', light[1]!.color)
  } finally {
    await offline.close()
  }

  const download = page.waitForEvent('download')
  const [pdf] = await Promise.all([
    download,
    page.evaluate(async (printColor) => {
      const { downloadPdfDocument, preparePdfArticleHtml, __testing__ } = await import('/src/lib/pdfExport.ts')
      const article = document.querySelector<HTMLElement>('#badge-fixture')!
      let printedColor: string | undefined
      __testing__.setPdfCloneObserver((doc, root) => {
        const badge = root.querySelector('p .nuvyn-badge-info')!
        printedColor = doc.defaultView!.getComputedStyle(badge).color
      })
      try {
        await downloadPdfDocument({ title: 'Badges', articleHtml: preparePdfArticleHtml(article) })
        if (printedColor !== printColor) throw new Error(`Expected printable Badge color ${printColor}, got ${printedColor}`)
      } finally {
        __testing__.setPdfCloneObserver(null)
      }
    }, light[1]!.color),
  ])
  expect(pdf.suggestedFilename()).toBe('Badges.pdf')
})
