import { randomUUID } from 'node:crypto'
import { expect, test } from './fixtures/auth'
import { createDoc, gotoVaultReady, interceptAutosaveAborted, setEditorContent } from './helpers/edit-program'
import { ensureVaultLeftDrawerOpen, selectWorkspace } from './helpers/workspace-navigation'

for (const config of [
  { width: 1280, theme: 'light', tablet: false },
  { width: 820, theme: 'dark', tablet: true },
] as const) {
  test.describe(`Note hidden items · ${config.theme} ${config.width}px`, () => {
    test.use({ locale: 'en-US', viewport: { width: config.width, height: 900 }, colorScheme: config.theme })

    test('hides, reveals and restores items without obscuring system roots or breaking links', async ({ page, request }, testInfo) => {
      const key = randomUUID().slice(0, 8)
      const project = `inbox/visibility-${key}`
      const assets = `${project}/assets`
      const nested = `${assets}/nested-${key}`
      const leaf = `${project}/hidden-${key}`
      const shown = `${project}/reference`
      const rootChild = `archive/direct-${key}`
      expect((await request.post('/api/folders', { data: { path: assets } })).status()).toBe(201)
      try {
        await createDoc(request, shown, `# Reference\n\n[[${nested}|Hidden link]]\n\n[Relative target](./assets/nested-${key}.md)`, [])
        await createDoc(request, nested, '# Nested inside assets', [])
        await createDoc(request, leaf, '# Hidden note title', [])
        await createDoc(request, rootChild, '# Root child', [])
        expect((await request.put('/api/tree/visibility', { data: { path: rootChild, kind: 'file', hidden: true } })).ok()).toBe(true)
        await page.addInitScript(theme => localStorage.setItem('nuvyn.theme', theme), config.theme)
        await gotoVaultReady(page)
        if (config.tablet) await ensureVaultLeftDrawerOpen(page)
        await expect(page.locator('html')).toHaveAttribute('data-theme', config.theme)

        const row = (kind: string, path: string) => page.locator(`[data-tree-key="${kind}:${path}"]`)
        const line = (kind: string, path: string) => row(kind, path).locator(':scope > .row-line')
        const menu = page.locator('.tree-context-menu')
        const folderAction = async (path: string, action: string) => {
          await line('folder', path).click({ button: 'right' })
          await menu.getByRole('button', { name: action, exact: true }).click()
        }
        const open = async (path: string) => {
          if (await row('folder', path).getAttribute('aria-expanded') !== 'true') await line('folder', path).click()
        }

        for (const root of ['inbox', 'literature', 'archive']) await expect(row('folder', root)).toBeVisible()
        await line('folder', 'archive').click({ button: 'right' })
        await expect(menu.getByRole('button', { name: /^Hide\s*H$/ })).toHaveCount(0)
        await menu.getByRole('button', { name: 'Show Hidden Items', exact: true }).click()
        await expect(row('file', rootChild)).toHaveClass(/row-hidden-note/)
        await open('inbox')
        await open(project)
        await expect(row('folder', assets)).toBeVisible()
        await expect(row('file', leaf)).toBeVisible()

        if (!config.tablet) {
          const filter = page.locator('.file-tree input')
          await filter.focus()
          await line('file', leaf).hover()
          await page.keyboard.press('h')
          await expect(filter).toHaveValue('h')
          await filter.fill('')
          await row('folder', project).focus()
          await line('folder', 'inbox').hover()
          await page.keyboard.press('h')
          await expect(row('folder', 'inbox')).toBeVisible()
          await line('file', leaf).hover()
          await page.keyboard.press('h')
        } else {
          await line('file', leaf).click({ button: 'right' })
          await menu.getByRole('button', { name: /^Hide\s*H$/ }).click()
        }
        await expect(row('file', leaf)).toHaveCount(0)
        await folderAction(assets, 'Hide H')
        await expect(row('folder', assets)).toHaveCount(0)
        await folderAction(project, 'Show Hidden Items')
        await open(assets)
        await expect(row('file', nested)).toBeVisible()
        await expect(row('file', leaf)).toHaveClass(/row-hidden-note/)
        await expect(row('folder', assets)).toHaveClass(/row-hidden-note/)
        await expect(row('file', rootChild)).toBeVisible()
        await page.mouse.move(0, 0)
        await page.screenshot({ path: testInfo.outputPath(`note-hidden-${config.theme}.png`), animations: 'disabled' })

        await line('folder', project).click()
        await open(project)
        await expect(row('folder', assets)).toHaveCount(0)
        await expect(row('file', leaf)).toHaveCount(0)
        await expect(row('file', rootChild)).toBeVisible()
        await folderAction(project, 'Show Hidden Items')
        if (!config.tablet) {
          await line('file', leaf).hover()
          await page.keyboard.press('h')
        } else {
          await line('file', leaf).click({ button: 'right' })
          await menu.getByRole('button', { name: /^Unhide\s*H$/ }).click()
        }
        await expect(row('file', leaf)).not.toHaveClass(/row-hidden-note/)
        await folderAction(project, 'Hide Hidden Items')
        await expect(row('file', leaf)).toBeVisible()
        await expect(row('folder', assets)).toHaveCount(0)

        await page.reload()
        if (config.tablet) await ensureVaultLeftDrawerOpen(page)
        await expect(row('file', leaf)).toBeVisible()
        await expect(row('file', rootChild)).toHaveCount(0)
        await expect(row('folder', assets)).toHaveCount(0)
        if (!config.tablet) {
          await folderAction(project, 'Show Hidden Items')
          await expect(row('folder', assets)).toBeVisible()
          await selectWorkspace(page, 'board')
          await selectWorkspace(page, 'note')
          await expect(row('file', leaf)).toBeVisible()
          await expect(row('folder', assets)).toHaveCount(0)
        }

        await line('file', shown).click()
        await expect(page).toHaveURL(new RegExp('/vault/' + shown + '$'))
        // The toolbar only mounts once the selected document finishes loading.
        const viewMode = page.getByTestId('view-toggle')
        await expect(viewMode).toBeVisible()
        if (await viewMode.getAttribute('aria-label') === 'Switch to read') await viewMode.click()
        await expect(viewMode).toHaveAttribute('aria-label', 'Switch to edit')
        await page.getByRole('link', { name: 'Hidden link', exact: true }).click()
        await expect(page).toHaveURL(new RegExp('/vault/' + nested + '$'))
        if (config.tablet) await ensureVaultLeftDrawerOpen(page)
        await line('file', shown).click()
        await page.getByRole('link', { name: 'Relative target', exact: true }).click()
        await expect(page).toHaveURL(new RegExp('/vault/' + nested + '$'))
        await expect(page.getByRole('heading', { name: 'Nested inside assets' })).toBeVisible()
      } finally {
        await request.delete(`/api/folders/${project}?recursive=true`)
        await request.delete(`/api/posts/${rootChild}`)
      }
    })
  })
}

test('does not discover a revealed note or discard its unsaved editor content', async ({ page, request }) => {
  const key = randomUUID().slice(0, 8)
  const folder = `inbox/visibility-${key}`
  const leaf = `${folder}/hidden-${key}`
  const author = `${folder}/author`
  const other = `${folder}/visible-${key}`
  const tag = `private-${key}`
  const hiddenTitle = 'Phantomdiscoveryzxqwk'
  const draft = `unsaved body ${key}`
  expect((await request.post('/api/folders', { data: { path: folder } })).status()).toBe(201)
  try {
    await createDoc(request, leaf, '# Secret document', [])
    await createDoc(request, other, '# Visible document', [])
    await createDoc(request, author, '# Existing author note', [])
    const detail = await (await request.get('/api/posts/' + leaf)).json()
    const metadata = await request.patch('/api/metadata/documents/' + leaf, {
      data: { title: hiddenTitle, tags: [tag], expectedUpdatedAt: detail.metadata.updatedAt },
    })
    expect(metadata.ok(), await metadata.text()).toBe(true)
    await interceptAutosaveAborted(page, leaf)
    await interceptAutosaveAborted(page, author)
    await gotoVaultReady(page)
    const line = (kind: string, item: string) =>
      page.locator(`[data-tree-key="${kind}:${item}"] > .row-line`)
    if (!await line('folder', folder).isVisible()) await line('folder', 'inbox').click()
    await line('folder', folder).click()
    await line('file', leaf).dblclick()
    await setEditorContent(page, draft)
    const tab = page.locator(`[data-tab-id="${leaf}"]`)
    const editor = page.locator('.editor-pane .monaco-editor .view-lines').first()
    await expect(tab).toHaveAttribute('data-save-status', /^(dirty|error)$/)
    await line('file', leaf).hover()
    await page.keyboard.press('h')
    await expect(line('file', leaf)).toBeVisible()
    await line('file', leaf).click({ button: 'right' })
    const menu = page.locator('.tree-context-menu')
    await menu.getByRole('button', { name: /^Hide\s*H$/ }).click()
    await expect(line('file', leaf)).toHaveCount(0)
    await expect(tab).toHaveAttribute('data-save-status', /^(dirty|error)$/)
    await expect(editor).toContainText(draft)

    await line('folder', folder).click({ button: 'right' })
    await menu.getByRole('button', { name: 'Show Hidden Items', exact: true }).click()
    await expect(line('file', leaf)).toBeVisible()
    await page.locator('.nav-search').click()
    const search = page.locator('.palette-input input')
    await search.fill(`visible-${key}`)
    await expect(page.getByRole('option').filter({ hasText: 'visible-' + key }).first()).toBeVisible()
    await search.fill(hiddenTitle)
    await expect(page.locator('.palette-empty')).toBeVisible()
    await expect(page.getByRole('option')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Tags', exact: true }).click()
    await expect(page.getByText(tag, { exact: true })).toHaveCount(0)
    await expect(tab).toHaveAttribute('data-save-status', /^(dirty|error)$/)
    await expect(editor).toContainText(draft)
    expect((await (await request.get('/api/posts/' + leaf)).json()).raw).toBe('# Secret document')

    await page.getByRole('button', { name: /Explorer/ }).click()
    await expect(line('file', leaf)).toBeVisible()
    await line('file', author).dblclick()
    await setEditorContent(page, `[[${key}`)
    await page.locator('.monaco-host').evaluate(el =>
      (el as any).__vueParentComponent.setupState.editor.getAction('editor.action.triggerSuggest').run())
    const options = page.locator('.suggest-widget.visible .monaco-list-row')
    await expect(options.filter({ hasText: `visible-${key}` }).first()).toBeVisible()
    await expect(options.filter({ hasText: `hidden-${key}` })).toHaveCount(0)
  } finally {
    await request.delete(`/api/folders/${folder}?recursive=true`)
  }
})
