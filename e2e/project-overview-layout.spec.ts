import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { isPrivateProjectReference, isProjectAttachmentKind, type Project, type ProjectReference } from '../shared/projects'
import { expect, test } from './fixtures/auth'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

const panelKinds = ['todo', 'attachment-file', 'note', 'board', 'event', 'ledger'] as const
const panelLabels = ['待办事项', '附件', '笔记', '白板', '日程', '关联财务']
type PanelKind = typeof panelKinds[number]

test('Project All six-panel lists stay aligned and preserve access to all references', async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(60_000)
  const access = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
  expect(access.ok(), await access.text()).toBe(true)
  const now = Date.now()
  const today = Temporal.Now.plainDateISO('Asia/Shanghai')
  const date = (days: number) => today.add({ days }).toString()
  const ref = (kind: PanelKind, title: string, updatedAt: number): ProjectReference => ({ kind, id: randomUUID(), title, updatedAt })
  const titles = [
    ['完善 Projects 详情界面', '完成 Ledger 全局检查', '优化附件管理与索引', '整理项目资料', '补充验收说明'],
    ['MES 需求说明.pdf', '系统接口文档.docx', '采集流程图.png', '技术设计.pdf', '部署文档.pdf'],
    ['后端开发', 'MES 架构设计', '数据库表结构', '系统接口', '工程实践'],
    ['MES 数据采集流程', 'OEE 指标分析', '产线数据模型', '设备状态图', '部署拓扑'],
    ['订阅 ChatGPT Plus', 'MES 阶段验收', '项目复盘会议', '日程整理', '接口讨论'],
    ['服务器费用', '软件订阅（年付）', '开发工具（团队）', '其他服务', '设备费用'],
  ]
  const amounts = [-48000, -129900, 123456789, -29900, -50800]
  const fixture = panelKinds.map((kind, g) => titles[g]!.map((title, index) => {
    const row = ref(kind, title, now - index * 86_400_000)
    if (kind === 'todo') Object.assign(row, { date: date(index + 1), completed: index === 2 })
    if (kind === 'event') Object.assign(row, { date: date(3 - index), emoji: ['📅','🎯','📝','📆','📌'][index] })
    if (kind === 'attachment-file') Object.assign(row, { attachment: { name: title, mimeType: 'application/pdf', byteSize: [2516582, 1258291, 491520, 4096, 8192][index], source: 'vault-file', available: true } })
    if (kind === 'ledger') Object.assign(row, { transaction: { title, type: index === 2 ? 'income' : 'expense', at: now - index * 86_400_000, category: '办公', account: '银行卡', amountMinor: amounts[index], currency: 'CNY', timezone: 'Asia/Shanghai' } })
    return row
  }))
  const project: Project = { id: randomUUID(), name: '示例 MES 项目', description: '工作项目', pinned: true, status: 'active' }
  let selected: ProjectReference[] = []
  let detailName = project.name
  const groupRows = (kind: PanelKind) => selected.filter(row => kind === 'attachment-file' ? isProjectAttachmentKind(row.kind) : row.kind === kind || (kind === 'todo' && row.kind === 'todo-series'))
  await page.route('**/api/projects/home', route => route.fulfill({ json: { projects: [{ ...project, counts: { note: 0, board: 0, ledger: 0, attachments: 0 } }] } }))
  await page.route('**/api/projects/home/diary', route => route.fulfill({ json: { counts: [] } }))
  await page.route('**/api/projects/' + project.id, route => route.fulfill({ json: { project: { ...project, name: detailName }, references: selected.filter(row => !isPrivateProjectReference(row.kind)) } }))
  await page.route('**/api/projects/' + project.id + '/diary', route => route.fulfill({ json: { references: selected.filter(row => isPrivateProjectReference(row.kind)) } }))
  await page.goto('/')
  const trigger = page.getByRole('link', { name: project.name, exact: true })
  const dialog = page.getByRole('dialog', { name: '项目详情', exact: true })
  const tabs = dialog.locator('.project-tabs')
  const content = dialog.locator('.project-scroll')
  const panels = dialog.locator('.project-grid--all > .project-panel')
  let fixedHeight: number | undefined
  let panelHeight: number | undefined
  const metrics = () => panels.evaluateAll(elements => {
    const boxes = elements.map(el => el.getBoundingClientRect())
    const grid = elements[0]!.parentElement!.getBoundingClientRect()
    return {
      widths: boxes.map(box => box.width), heights: boxes.map(box => box.height),
      top: boxes.map(box => box.top), left: boxes.map(box => box.left),
      gap: boxes[1]!.left - boxes[0]!.right, rowGap: boxes[2]!.top - boxes[0]!.bottom,
      lastBottom: boxes[5]!.bottom, gridBottom: grid.bottom,
      clippedList: elements.some(panel => {
        const list = panel.querySelector('ul')
        const heading = panel.querySelector('.project-panel-heading')!
        if (!list) return false
        const rect = list.getBoundingClientRect()
        return rect.top < heading.getBoundingClientRect().bottom - 1 || rect.bottom > panel.getBoundingClientRect().bottom - 1
          || list.scrollWidth > list.clientWidth + 1
      }),
      cardScroll: elements.some(panel => panel.scrollHeight > panel.clientHeight + 1),
      listOverflow: elements.map(panel => {
        const list = panel.querySelector('ul')
        return list ? list.scrollHeight - list.clientHeight : 0
      }),
    }
  })
  const verifyAllPanelScrolls = async () => {
    for (const index of [0, 1, 2, 3, 4, 5]) {
      const panel = panels.nth(index)
      const list = panel.locator('.project-overview-rows')
      const heading = panel.locator('.project-panel-heading')
      const last = list.locator('.project-row').last()
      await expect(list.locator('.project-row')).toHaveCount(5)
      await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
      await list.hover()
      const headerBefore = await heading.boundingBox()
      const outerBefore = await content.evaluate(el => el.scrollTop)
      const neighborBefore = await panels.nth((index + 1) % 6).locator('.project-overview-rows').evaluate(el => el.scrollTop)
      await page.mouse.wheel(0, 400)
      await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
      await list.focus()
      await page.keyboard.press('End')
      await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
      const listBox = (await list.boundingBox())!, lastBox = (await last.boundingBox())!
      expect(lastBox.y >= listBox.y - 1 && lastBox.y + lastBox.height <= listBox.y + listBox.height + 1).toBe(true)
      expect(await heading.boundingBox()).toEqual(headerBefore)
      expect(await content.evaluate(el => el.scrollTop)).toBe(outerBefore)
      expect(await panels.nth((index + 1) % 6).locator('.project-overview-rows').evaluate(el => el.scrollTop)).toBe(neighborBefore)
      await page.keyboard.press('Home')
      await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0)
      await list.evaluate(el => el.blur())
    }
  }
  for (const [name, rows] of [
    ['empty', []], ['sparse', fixture.map(group => group[0]!)], ['partial', [...fixture[0]!.slice(0, 2), fixture[4]![0]!]],
    ['rich', fixture.flat()],
  ] as const) {
    selected = [...rows].reverse() // projection order is intentionally not display order
    detailName = project.name
    await trigger.click()
    await expect(dialog.getByRole('heading', { name: detailName, exact: true })).toBeVisible()
    await expect(tabs.getByRole('button', { name: /^日程/ }).locator('.project-count')).toHaveText(String(selected.filter(row => isPrivateProjectReference(row.kind)).length))
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click({ trial: true })
    await expect(panels).toHaveCount(6)
    await expect(panels.locator('h2')).toHaveText(panelLabels)
    await expect(panels.locator('.project-count')).toHaveText(panelKinds.map(kind => String(groupRows(kind).length)))
    await expect(dialog.getByRole('heading', { name: /概况|最近更新|快速添加/ })).toHaveCount(0)
    await expect(dialog.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true })).toBeEnabled()
    await expect(dialog.getByRole('button', { name: '关联内容', exact: true })).toHaveCount(1)
    for (const [index, kind] of panelKinds.entries()) {
      const panel = panels.nth(index)
      await expect(panel.locator('.project-panel-heading').getByRole('button')).toHaveCount(0)
      const expected = fixture[index]!.filter(row => selected.includes(row))
      await expect(panel.locator('.project-row-title')).toHaveText(expected.map(row => row.title))
      await expect(panel.locator('.project-row')).toHaveCount(groupRows(kind).length)
      if (!expected.length) await expect(panel.locator('.project-empty')).toHaveCount(1)
    }
    const m = await metrics()
    const box = (await dialog.boundingBox())!
    fixedHeight ??= box.height
    panelHeight ??= m.heights[0]!
    expect(box.height).toBeCloseTo(fixedHeight, 0)
    for (const i of [0, 2, 4]) {
      expect(m.top[i]).toBeCloseTo(m.top[i+1]!, 0)
      expect(m.widths[i]).toBeCloseTo(m.widths[i+1]!, 0)
      expect(m.heights[i]).toBeCloseTo(panelHeight, 0)
      expect(m.heights[i+1]).toBeCloseTo(panelHeight, 0)
    }
    expect(m.gap).toBeCloseTo(16, 0)
    expect(m.rowGap).toBeCloseTo(16, 0)
    expect(m.lastBottom).toBeCloseTo(m.gridBottom, 0)
    expect(m.clippedList || m.cardScroll).toBe(false)
    expect(m.listOverflow.every(delta => name === 'rich' ? delta > 0 : delta <= 1)).toBe(true)
    expect(await content.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: testInfo.outputPath(name+'-light.png'), animations: 'disabled' })
    if (name === 'rich') {
      await verifyAllPanelScrolls()
      await expect(panels.nth(0).locator('.project-overview-icon img')).toHaveCount(5)
      await expect(panels.nth(0).locator('.project-row-source svg')).toHaveCount(0)
      await expect(panels.nth(0).locator('.project-task-completed')).toHaveCount(1)
      await expect(panels.nth(5).locator('.project-overview-amount.is-expense')).toHaveCount(4)
      await expect(panels.nth(5).locator('.project-overview-amount.is-income')).toHaveCount(1)
      await expect(panels.nth(5).locator('.project-overview-amount.is-income')).toContainText('1,234,567.89')
      await expect(panels.nth(5).locator('.project-overview-amount.is-expense').first()).toContainText('480')
      await tabs.getByRole('button', { name: /^附件/ }).click()
      await expect(dialog.locator('[data-project-group="attachment-file"] .project-row')).toHaveCount(5)
      await tabs.getByRole('button', { name: /^日程/ }).click()
      await expect(dialog.locator('[data-project-group="todo"] .project-row')).toHaveCount(5)
      await expect(dialog.locator('[data-project-group="event"] .project-row')).toHaveCount(5)
      await tabs.getByRole('button', { name: '全部', exact: true }).click()
      for (const [width,height] of [[1280,800],[1920,1080],[2560,1440],[1140,600],[1140,480]]) {
        await page.setViewportSize({ width: width!, height: height! })
        const adjusted = (await dialog.boundingBox())!
        expect(adjusted.y >= 0 && adjusted.y + adjusted.height <= height! + 1).toBe(true)
        expect(await content.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        const layout = await metrics()
        expect(layout.clippedList || layout.cardScroll).toBe(false)
        expect(layout.listOverflow.every(delta => delta > 0)).toBe(true)
        if (height! >= 800) expect(await content.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
        else {
          const header = await dialog.locator('.project-header').boundingBox()
          const tabBox = await tabs.boundingBox()
          await content.focus()
          await page.keyboard.press('End')
          await expect.poll(() => content.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
          await expect(panels.last().locator('.project-overview-rows')).toBeInViewport()
          const inner = panels.last().locator('.project-overview-rows')
          const outerBefore = await content.evaluate(el => el.scrollTop)
          await inner.focus()
          await page.keyboard.press('End')
          await expect.poll(() => inner.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
          await expect(inner.locator('.project-row').last()).toBeInViewport()
          expect(await content.evaluate(el => el.scrollTop)).toBe(outerBefore)
          expect(await dialog.locator('.project-header').boundingBox()).toEqual(header)
          expect(await tabs.boundingBox()).toEqual(tabBox)
          await content.evaluate(el => { el.scrollTop = 0 })
        }
        await page.mouse.move(5,5)
        await page.screenshot({ path: testInfo.outputPath(`rich-${width}x${height}.png`), animations:'disabled' })
      }
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  await page.locator('.theme-toggle').click()
  selected = fixture.flat().map(row => row === fixture[0]![0] || row === fixture[1]![0] ? { ...row, title: row.title + '非常长的文件或者任务名称'.repeat(14) } : row)
  await trigger.click()
  await expect(dialog.getByRole('heading', { name: project.name, exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(panels.nth(0).locator('.project-row')).toHaveCount(5)
  await expect(panels.nth(1).locator('.project-row')).toHaveCount(5)
  for (const i of [0,1]) expect(await panels.nth(i).locator('.project-row-title').first().evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: '关闭项目', exact: true }).click({ trial: true })
  await verifyAllPanelScrolls()
  await page.screenshot({path:testInfo.outputPath('rich-dark-long.png'),animations:'disabled'})
})
