import { randomUUID } from 'node:crypto'
import { expect, test } from './fixtures/auth'
import { deleteBoardIfExists } from './helpers/board'
import type { ProjectStatus } from '../shared/projects'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Project status edits preserve references and pin preference while ended projects leave Home', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000)
  const slug = randomUUID().slice(0, 8)
  const ids: string[] = []
  let board = ''
  const prefix = '项目状态 ' + slug + ' '
  const names = { active: prefix + 'MES 工作', completed: prefix + '完成项目', failed: prefix + '失败项目', closed: prefix + '暂停项目' }
  const create = async (status: ProjectStatus, name: string) => {
    const result = await request.post('/api/projects', { data: { name, description: '工作项目', pinned: true, status } })
    expect(result.status(), await result.text()).toBe(201)
    const id = (await result.json()).project.id
    ids.push(id)
    return id
  }
  try {
    const active = await create('active', names.active)
    await create('completed', names.completed)
    await create('failed', names.failed)
    await create('closed', names.closed)
    const boardResponse = await request.post('/api/board', { data: { title: '关联白板 ' + slug, folderId: null } })
    expect(boardResponse.status()).toBe(201)
    board = (await boardResponse.json()).metadata.id
    expect((await request.put('/api/projects/' + active + '/references/board/' + board)).status()).toBe(204)
    const storedRefs = (await (await request.get('/api/projects/' + active)).json()).references
    await page.goto('/')
    const home = page.getByRole('region', { name: '项目', exact: true })
    const list = page.getByRole('dialog', { name: '全部项目', exact: true })
    const detail = page.getByRole('dialog', { name: '项目详情', exact: true })
    const editor = page.getByRole('dialog', { name: '编辑', exact: true })
    const addList = home.getByRole('link', { name: '全部项目', exact: true })
    const action = (name: string) => detail.getByRole('button', { name, exact: true })
    const radio = (name: string) => editor.getByRole('radio', { name, exact: true })
    const status = async (name: string) => {
      await editor.getByText(name, {exact:true}).click()
      await expect(radio(name)).toBeChecked()
    }
    await expect(home.getByRole('link', {name: names.active, exact:true})).toBeVisible()
    for (const name of [names.completed, names.failed, names.closed]) {
      await expect(home.getByRole('link', {name, exact:true})).toHaveCount(0)
    }
    await home.getByRole('link', {name: names.active, exact:true}).click()
    await action('编辑项目').click()
    await expect(radio('进行中')).toBeChecked()
    await expect(editor.getByRole('radio')).toHaveCount(4)
    await status('已完成')
    await page.keyboard.press('Escape')
    await expect(page.getByText('放弃尚未保存的项目修改？', {exact:true})).toBeVisible()
    await page.getByRole('button', {name:'确定', exact:true}).click()
    await expect(editor).toHaveCount(0)
    expect((await (await request.get('/api/projects/' + active)).json()).project.status).toBe('active')
    await action('编辑项目').click()
    await status('已关闭')
    await page.screenshot({path:testInfo.outputPath('project-status-edit-light.png'), animations:'disabled'})
    await editor.getByRole('button',{name:'保存',exact:true}).click()
    await expect(editor).toHaveCount(0)
    await expect(detail.locator('.project-status-label')).toHaveText('已关闭')
    await action('关闭项目').click()
    await expect(detail).toHaveCount(0)
    await expect(home.getByRole('link',{name:names.active,exact:true})).toHaveCount(0)
    await addList.click()
    const filter = list.locator('[aria-label="项目状态筛选"]')
    async function selectStatus(label: string) {
      await filter.click()
      await page.locator('.n-base-select-option').filter({ hasText: new RegExp('^' + label + '$') }).click()
      await expect(filter).toContainText(label)
    }
    const row = (name: string) => list.getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) })
    await expect(filter).toContainText('进行中')
    for (const name of Object.values(names)) await expect(list.getByRole('link',{name,exact:true})).toHaveCount(0)
    const search = list.getByRole('textbox',{name:'搜索项目'})
    await selectStatus('已失败')
    await search.fill(names.failed)
    await expect(list.getByRole('link',{name:names.failed,exact:true})).toBeVisible()
    await expect(row(names.failed).locator('.project-status-label')).toHaveText('已失败')
    await expect(list.locator('tbody tr')).toHaveCount(1)
    await search.clear()
    await selectStatus('已完成')
    await expect(row(names.completed)).toHaveCount(1)
    await selectStatus('已关闭')
    await expect(row(names.active)).toHaveCount(1)
    await expect(row(names.closed)).toHaveCount(1)
    await selectStatus('全部状态')
    for (const [name,label] of [[names.completed,'已完成'],[names.failed,'已失败'],[names.closed,'已关闭'],[names.active,'已关闭']]) {
      await expect(row(name!).locator('.project-status-label')).toHaveText(label!)
    }
    await page.mouse.move(4,4)
    await page.screenshot({path:testInfo.outputPath('project-status-list-light.png'),animations:'disabled'})
    await selectStatus('已关闭')
    await row(names.active).locator('td').last().click()
    await expect(detail.locator('.project-status-label')).toHaveText('已关闭')
    await expect(detail.getByRole('link',{name:'关联白板 '+slug,exact:true})).toBeVisible()
    await action('编辑项目').click()
    await expect(radio('已关闭')).toBeChecked()
    await status('进行中')
    await editor.getByRole('button',{name:'保存',exact:true}).click()
    await expect(editor).toHaveCount(0)
    await expect(detail.locator('.project-status-label')).toHaveCount(0)
    await action('关闭项目').click()
    await expect(filter).toContainText('进行中')
    await expect(list.getByRole('link',{name:names.active,exact:true})).toBeVisible()
    await list.getByRole('button',{name:'关闭全部项目',exact:true}).click()
    await expect(home.getByRole('link',{name:names.active,exact:true})).toBeVisible()
    const after = (await (await request.get('/api/projects/' + active)).json())
    expect(after.project).toMatchObject({id:active,status:'active',pinned:true})
    expect(after.references).toEqual(storedRefs)
    expect((await request.get('/api/board/' + board)).ok()).toBe(true)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await addList.click()
    await expect(filter).toContainText('进行中')
    await selectStatus('全部状态')
    await expect(list.getByRole('link',{name:names.failed,exact:true})).toBeVisible()
    await page.mouse.move(4,4)
    await page.screenshot({path:testInfo.outputPath('project-status-list-dark.png'),animations:'disabled'})
  } finally {
    for (const id of ids) await request.delete('/api/projects/' + id)
    if (board) await deleteBoardIfExists(request, board)
  }
})

test('Project pin limit rejects a fourth active pin and preserves all three existing pins', async ({ page, request }) => {
  const ids: string[] = []
  const names = ['置顶甲', '置顶乙', '置顶丙', '候选项目']
  try {
    for (const [index, name] of names.entries()) {
      const response = await request.post('/api/projects', { data: { name, pinned: index < 3 } })
      expect(response.status()).toBe(201)
      ids.push((await response.json()).project.id)
    }
    await page.goto('/')
    const home = page.getByRole('region', { name: '项目', exact: true })
    const list = page.getByRole('dialog', { name: '全部项目', exact: true })
    const detail = page.getByRole('dialog', { name: '项目详情', exact: true })
    await expect(home.locator('.project-capsule')).toHaveCount(3)
    await home.getByRole('link', { name: '全部项目' }).click()
    await list.getByRole('link', { name: names[3], exact: true }).click()
    const pin = detail.getByRole('button', { name: '置顶', exact: true })
    await pin.click()
    await expect(detail.getByText('首页最多置顶 3 个进行中的项目。请先取消一个置顶。', { exact: true })).toBeVisible()
    await expect(pin).toHaveAttribute('aria-pressed', 'false')
    await detail.getByRole('button', { name: '关闭项目' }).click()
    await expect(list.locator('tbody tr[data-pinned="true"]')).toHaveCount(3)
    for (const name of names.slice(0, 3)) await expect(home.getByRole('link', { name, exact: true })).toHaveCount(1)

    await list.getByRole('link', { name: names[0], exact: true }).click()
    await detail.getByRole('button', { name: '取消置顶', exact: true }).click()
    await expect(pin).toHaveAttribute('aria-pressed', 'false')
    await detail.getByRole('button', { name: '关闭项目' }).click()
    await expect(list.locator('tbody tr[data-pinned="true"]')).toHaveCount(2)
    await list.getByRole('link', { name: names[3], exact: true }).click()
    await pin.click()
    await expect(detail.getByRole('button', { name: '取消置顶', exact: true })).toBeVisible()
    await detail.getByRole('button', { name: '关闭项目' }).click()
    await expect(list.locator('tbody tr[data-pinned="true"]')).toHaveCount(3)
    await expect(home.getByRole('link', { name: names[3], exact: true })).toHaveCount(1)
    await expect(home.getByRole('link', { name: names[0], exact: true })).toHaveCount(0)
  } finally {
    for (const id of ids) await request.delete('/api/projects/' + id)
  }
})

test('a stale project can unpin safely and a conflicting profile edit keeps the draft', async ({ page, request }) => {
  const name = '并发编辑 ' + randomUUID()
  const created = await request.post('/api/projects', { data: { name, description: '', pinned: true } })
  expect(created.status()).toBe(201)
  const original = (await created.json()).project
  const path = '/api/projects/' + original.id
  try {
    await page.goto('/')
    await page.getByRole('link', { name, exact: true }).click()
    const detail = page.getByRole('dialog', { name: '项目详情', exact: true })
    const unpin = detail.getByRole('button', { name: '取消置顶', exact: true })
    await expect(unpin).toBeVisible()
    const edit = await request.patch(path, { data: { description: '其他窗口', expected: original } })
    expect(edit.status()).toBe(200)
    await unpin.click()
    await expect(detail.getByRole('button', { name: '置顶', exact: true })).toBeVisible()
    const updated = (await (await request.get(path)).json()).project
    expect(updated).toMatchObject({ description: '其他窗口', pinned: false })
    await detail.getByRole('button', { name: '编辑项目', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '编辑', exact: true })
    const field = editor.getByRole('textbox', { name: '名称', exact: true })
    await field.fill('保留这个草稿')
    expect((await request.patch(path, { data: { status: 'completed', expected: updated } })).status()).toBe(200)
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await expect(editor.getByText(/项目资料已变更/)).toBeVisible()
    await expect(field).toHaveValue('保留这个草稿')
    expect((await (await request.get(path)).json()).project).toMatchObject({ name, status: 'completed' })
  } finally {
    await request.delete(path)
  }
})
