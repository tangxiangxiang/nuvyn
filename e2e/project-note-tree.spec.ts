import { randomUUID } from 'node:crypto'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc } from './helpers/edit-program'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Project Notes shows only linked original directory paths and preserves note identity', async ({ page, request }, testInfo) => {
  test.setTimeout(75_000)
  const slug = 'project-tree-' + randomUUID().slice(0, 8)
  const projectName = '项目笔记示例'
  const root = 'inbox/' + slug
  const java = root + '/learning/java'
  const work = root + '/work'
  const unrelated = root + '/unrelated'
  const created: string[] = []
  let projectId = ''
  try {
    for (const folder of [root, root+'/learning', java, work, unrelated]) {
      const response = await request.post('/api/folders', { data: { path: folder } })
      expect(response.ok(), folder + ': ' + await response.text()).toBe(true)
    }
    const p = await request.post('/api/projects', { data: { name: projectName, pinned: true } })
    expect(p.status()).toBe(201)
    projectId = (await p.json()).project.id
    const noteIds = new Map<string, string>()
    const linked = ['ch10', 'ch2', ...Array.from({ length: 14 }, (_, i) => 'resource-' + (i + 1))]
    for (const name of linked) {
      const doc = await createDoc(request, java+'/'+name, '# '+name, created)
      noteIds.set(name, doc.documentId)
      expect((await request.put('/api/projects/'+projectId+'/references/note/'+doc.documentId)).status()).toBe(204)
    }
    const workDoc = await createDoc(request, work+'/backend', '# backend', created)
    expect((await request.put('/api/projects/'+projectId+'/references/note/'+workDoc.documentId)).status()).toBe(204)
    await createDoc(request, java+'/not-linked', '# not linked', created)
    await createDoc(request, unrelated+'/not-linked-2', '# unrelated', created)

    await page.goto('/')
    const card = page.getByRole('link', { name: projectName, exact: true })
    const dialog = page.getByRole('dialog', { name: '项目详情', exact: true })
    const tabs = dialog.getByRole('navigation', { name: '项目分类' })
    await card.click()
    await expect(tabs.getByRole('button', { name: /^笔记\s*17$/ })).toBeVisible()
    await expect(dialog.locator('.project-grid--all [data-project-group=note] .project-row')).toHaveCount(17)
    await tabs.getByRole('button', { name: /^笔记/ }).click()
    const panel = dialog.getByRole('region', { name: '笔记', exact: true })
    const tree = panel.locator('.project-note-tree')
    const folder = (name: string) => tree.locator('button[aria-expanded][title="'+name+'"]')
    await expect(tree.getByRole('link')).toHaveCount(17)
    await expect(folder('java')).toHaveText(/java\s*16/)
    await expect(folder('work')).toHaveText(/work\s*1/)
    await expect(folder('unrelated')).toHaveCount(0)
    await expect(tree.getByText('not-linked', { exact: true })).toHaveCount(0)
    await expect(tree.getByText('not-linked-2', { exact: true })).toHaveCount(0)
    await expect(tree.getByRole('link').nth(0)).toHaveText('ch2')
    await expect(tree.getByRole('link').nth(1)).toHaveText('ch10')
    expect((await folder('java').boundingBox())!.height).toBeCloseTo((await tree.getByRole('link').first().boundingBox())!.height, 0)
    await expect(tree.getByRole('link', { name: 'ch2', exact: true })).toHaveAttribute('href', '/note/'+noteIds.get('ch2'))
    await expect(panel.getByRole('heading')).toHaveCount(0)
    const add = dialog.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true })
    await expect(add).toBeEnabled()
    await expect(panel.getByRole('button', { name: '关联笔记', exact: true })).toHaveCount(0)
    await add.click()
    const picker = page.getByRole('dialog', { name: '关联内容', exact: true })
    await expect(picker.getByRole('button', { name: '笔记', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    await expect(picker).toHaveCount(0)

    await folder('java').focus()
    await page.keyboard.press('Enter')
    await expect(folder('java')).toHaveAttribute('aria-expanded', 'false')
    await expect(tree.getByRole('link')).toHaveCount(1)
    await expect(tree.getByRole('link', { name: 'backend', exact: true })).toBeVisible()
    await page.keyboard.press('Space')
    await expect(tree.getByRole('link')).toHaveCount(17)
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click({ trial: true })
    const header = await tabs.boundingBox()
    const outer = dialog.locator('.project-scroll')
    const outerBefore = await outer.evaluate(el => el.scrollTop)
    await expect.poll(() => tree.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
    await tree.hover()
    await page.mouse.wheel(0, 700)
    await expect.poll(() => tree.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await tree.focus()
    await page.keyboard.press('End')
    await expect.poll(() => tree.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
    const last = tree.getByRole('link', { name: 'backend', exact: true })
    const listBox = (await tree.boundingBox())!, lastBox = (await last.boundingBox())!
    expect(lastBox.y >= listBox.y - 1 && lastBox.y + lastBox.height <= listBox.y + listBox.height + 1).toBe(true)
    expect(await outer.evaluate(el => el.scrollTop)).toBe(outerBefore)
    expect(await tabs.boundingBox()).toEqual(header)
    await tree.focus()
    await page.keyboard.press('Home')
    await expect.poll(() => tree.evaluate(el => el.scrollTop)).toBe(0)
    await page.mouse.move(5,5)
    await tree.evaluate(el => el.blur())
    await page.screenshot({ path: testInfo.outputPath('project-note-tree-light.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    await expect(dialog).toHaveCount(0)

    // Move the original note; the association is not rewritten. Reopen the project.
    const moved = work+'/renamed-ch2'
    expect((await request.patch('/api/posts/'+java+'/ch2', { data: { targetPath: moved } })).ok()).toBe(true)
    created.push(moved)
    expect((await (await request.get('/api/posts/'+moved)).json()).metadata.id).toBe(noteIds.get('ch2'))
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await card.click()
    await tabs.getByRole('button', { name: /^笔记/ }).click()
    await expect(folder('java')).toHaveText(/java\s*15/)
    await expect(folder('work')).toHaveText(/work\s*2/)
    const movedLink = tree.locator('a[href="/note/'+noteIds.get('ch2')+'"]')
    await expect(movedLink).toHaveCount(1)
    const row = movedLink.locator('..')
    const unlink = row.getByRole('button', { name: /^解除关联:/ })
    await movedLink.focus()
    await expect(unlink).toHaveCSS('opacity', '1')
    await unlink.click()
    await expect(movedLink).toHaveCount(0)
    expect((await request.get('/api/posts/'+moved)).ok()).toBe(true)
    await expect(folder('work')).toHaveText(/work\s*1/)
    await expect(tabs.getByRole('button', { name: /^笔记\s*16$/ })).toBeVisible()
    await tree.focus()
    await page.keyboard.press('Home')
    await expect.poll(() => tree.evaluate(el => el.scrollTop)).toBe(0)
    await tree.evaluate(el => el.blur())
    await page.mouse.move(5,5)
    await page.screenshot({ path: testInfo.outputPath('project-note-tree-dark.png'), animations: 'disabled' })
    const source = tree.getByRole('link', { name: 'ch10', exact: true })
    await source.click()
    await expect(page).toHaveURL('/note/'+noteIds.get('ch10'))
  } finally {
    if (projectId) await request.delete('/api/projects/'+projectId)
    await cleanupCreatedPaths(request, created)
    await request.delete('/api/folders/'+root+'?recursive=true')
  }
})
