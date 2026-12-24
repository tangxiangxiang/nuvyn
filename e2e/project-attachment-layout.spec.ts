import { writeFile, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { zipSync, strToU8 } from 'fflate'
import { expect, test } from './fixtures/auth'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Project attachment list has a fixed header, accessible scroll and original file actions', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000)
  const root = process.env.NUVYN_DRAFT_E2E_VAULT
  test.skip(!root || !path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'Requires isolated E2E Vault')
  const slug = randomUUID().slice(0, 8)
  const projectName = 'MES 附件示例 ' + slug
  const pdf = Buffer.from('%PDF-1.4\n% layout fixture\n%%EOF\n')
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect x="10" y="10" width="140" height="80" fill="#778ca3"/></svg>')
  const slides = Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'),
    'ppt/presentation.xml': strToU8('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'),
  }))
  const data = [
    { name: 'MES 系统架构设计-' + slug + '.pdf', bytes: pdf, type: 'PDF' },
    { name: '生产数据采集方案-' + slug + '.pptx', bytes: slides, type: 'PPTX' },
    { name: '设备通信接口说明-' + slug + '.pdf', bytes: pdf, type: 'PDF' },
    { name: '系统部署拓扑-' + slug + '.svg', bytes: svg, type: 'SVG' },
    { name: '生产看板界面-' + slug + '.svg', bytes: svg, type: 'SVG' },
    { name: randomUUID() + '.svg', bytes: svg, type: 'SVG' },
  ]
  const paths: string[] = []
  let id = ''
  const add = async (files: typeof data) => {
    for (const file of files) {
      const name = path.join(root!, 'inbox', file.name)
      await writeFile(name, file.bytes, { flag: 'wx' })
      paths.push(name)
    }
    expect((await request.post('/api/attachments/refresh')).ok()).toBe(true)
    for (const file of files) {
      const search = await request.get('/api/projects/attachment-search?' + new URLSearchParams({q: file.name.slice(0, 100)}))
      expect(search.ok(), await search.text()).toBe(true)
      const result = (await search.json()).results.find((item: {title: string}) => item.title === file.name)
      expect(result, file.name).toBeTruthy()
      expect((await request.post('/api/projects/' + id + '/attachments', {data: result.attachmentCandidate})).status()).toBe(204)
    }
  }
  try {
    const created = await request.post('/api/projects', {data: {name: projectName, description: '工作项目', pinned: true}})
    expect(created.status()).toBe(201)
    id = (await created.json()).project.id
    await add(data)
    await page.goto('/')
    const card = page.getByRole('link', {name: projectName, exact: true})
    const detail = page.getByRole('dialog', {name: '项目详情', exact: true})
    const tabs = detail.getByRole('navigation', {name: '项目分类'})
    const region = detail.getByRole('region', {name: '附件', exact: true})
    const list = region.getByRole('list', {name: '附件列表'})
    const header = region.locator('.project-attachment-heading')
    const rows = list.getByRole('listitem')
    const close = () => detail.getByRole('button', {name: '关闭项目', exact: true}).click()
    const open = async () => {
      await card.click()
      await tabs.getByRole('button', {name: /^附件/}).click()
    }
    await open()
    await expect(detail.locator('.project-actions').getByRole('button', {name: '关联内容', exact: true})).toBeVisible()
    await expect(region.getByRole('heading')).toHaveCount(0)
    await expect(header).toContainText('文件名')
    await expect(header).toContainText('类型')
    await expect(header).toContainText('大小')
    await expect(rows).toHaveCount(data.length)
    for (const file of data) {
      const row = rows.filter({has: page.getByRole('button', {name: file.name, exact: true})})
      await expect(row.locator('.project-attachment-type')).toHaveText(file.type)
      await expect(row.locator('.project-attachment-size')).not.toBeEmpty()
    }
    expect(await list.evaluate(el => el.scrollHeight === el.clientHeight)).toBe(true)
    await page.mouse.move(4, 4)
    await page.screenshot({path: testInfo.outputPath('project-attachment-layout-light.png'), animations:'disabled'})

    // Existing preview and document download must address the original resource.
    await list.getByRole('button', {name: data[3]!.name, exact: true}).click()
    const preview = page.getByRole('dialog', {name: data[3]!.name, exact: true})
    await expect(preview.getByRole('img', {name: data[3]!.name})).toBeVisible()
    await expect.poll(() => preview.getByRole('img').evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await expect(detail).toBeVisible()
    for (const file of data.slice(0,2)) {
      const download = page.waitForEvent('download')
      await list.getByRole('button', {name: file.name, exact: true}).click()
      const result = await download
      expect(result.suggestedFilename()).toBe(file.name)
      expect(await readFile((await result.path())!)).toEqual(file.bytes)
    }
    const addButton = detail.locator('.project-actions').getByRole('button', {name: '关联内容', exact: true})
    await addButton.click()
    const picker = page.getByRole('dialog', {name: '关联内容', exact: true})
    await expect(picker.getByRole('button', {name: '附件', exact: true})).toHaveAttribute('aria-pressed', 'true')
    await picker.getByRole('button', {name: '取消', exact: true}).click()
    await expect(picker).toHaveCount(0)
    await close()
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await open()
    await expect(rows).toHaveCount(data.length)
    await page.mouse.move(4,4)
    await page.screenshot({path: testInfo.outputPath('project-attachment-layout-dark.png'), animations:'disabled'})
    await close()

    const more = Array.from({length: 12}, (_, index) => ({
      name: index === 11 ? 'long-' + 'filename-'.repeat(20) + slug + '.pdf' : '资料-' + slug + '-' + index + '.pdf',
      bytes: pdf, type: 'PDF',
    }))
    await add(more)
    await page.goto('/')
    await page.setViewportSize({width: 1024, height: 720})
    await open()
    await expect(rows).toHaveCount(data.length + more.length)
    await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    const headerRect = (await header.boundingBox())!
    const dialogRect = (await detail.boundingBox())!
    await list.hover()
    await page.mouse.wheel(0, 2000)
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await expect(rows.last()).toBeInViewport({ratio: 1})
    expect(await header.boundingBox()).toEqual(headerRect)
    expect(await detail.boundingBox()).toEqual(dialogRect)
    expect(await detail.locator('.project-scroll').evaluate(el => el.scrollTop)).toBe(0)
    const long = list.getByRole('button', {name: more.at(-1)!.name, exact: true})
    await expect(long).toHaveAttribute('title', more.at(-1)!.name)
    expect(await long.locator('.project-row-title').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
    await list.focus()
    await page.keyboard.press('Home')
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0)
    await page.keyboard.press('End')
    await expect(rows.last()).toBeInViewport({ratio: 1})
    const unlink = list.getByRole('button', {name: '解除关联: ' + more.at(-1)!.name})
    await unlink.focus()
    await expect(unlink).toHaveCSS('opacity', '1')
    await unlink.click()
    await expect(rows).toHaveCount(data.length + more.length - 1)
    expect(await readFile(path.join(root!, 'inbox', more.at(-1)!.name))).toEqual(pdf)
    await page.screenshot({path: testInfo.outputPath('project-attachment-layout-scroll.png'), animations:'disabled'})
  } finally {
    if (id) await request.delete('/api/projects/' + id)
    for (const file of paths) await rm(file, {force: true})
  }
})
