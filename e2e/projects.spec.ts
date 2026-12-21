import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc } from './helpers/edit-program'
import { setDiaryAccessLock } from './helpers/diary-life'
import { NUVYN_DIARY_ACCESS_CAPABILITY_HEADER } from '../shared/technicalNamespace'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 } })

test('Home projects create, edit, pin, search references and delete without deleting sources', async ({ page, request }, testInfo) => {
  test.setTimeout(75_000)
  const slug = randomUUID().slice(0, 8)
  const name = '周末出行计划'
  const sourcePath = 'inbox/project-note-' + slug
  const noteTitle = 'project-note-' + slug
  const boardTitle = '行程白板 ' + slug
  const created: string[] = []
  let project = ''
  let board = ''
  try {
    const { documentId } = await createDoc(request, sourcePath, '# Route notes\n', created)
    const boardResponse = await request.post('/api/board', { data: { title: boardTitle, folderId: null } })
    expect(boardResponse.status()).toBe(201)
    board = (await boardResponse.json()).metadata.id
    await page.goto('/')
    await page.getByRole('link', { name: '新建项目' }).click()
    await page.getByRole('textbox', { name: '名称', exact: true }).fill(name)
    await page.getByRole('textbox', { name: '描述（可选）' }).fill('集中整理路线和出行资料。')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page).toHaveURL(/\/project\/[0-9a-f-]{36}$/)
    project = new URL(page.url()).pathname.split('/').at(-1)!
    await expect(page.getByRole('heading', { name })).toBeVisible()
    await page.getByRole('button', { name: '置顶', exact: true }).click()
    await expect(page.getByRole('button', { name: '取消置顶' })).toBeVisible()
    await page.getByRole('button', { name: '添加已有记录' }).click()
    const dialog = page.getByRole('dialog')
    const query = dialog.getByRole('textbox', { name: '搜索记录' })
    await query.fill(noteTitle)
    await dialog.getByRole('button', { name: noteTitle, exact: true }).click()
    await expect(dialog.getByRole('button', { name: noteTitle, exact: true })).toHaveCount(0)
    await dialog.getByRole('button', { name: '白板', exact: true }).click()
    await query.fill(boardTitle)
    await dialog.getByRole('button', { name: boardTitle, exact: true }).click()
    await expect(dialog.getByRole('button', { name: boardTitle, exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('link', { name: noteTitle, exact: true })).toHaveAttribute('href', '/note/' + documentId)
    await expect(page.getByRole('link', { name: boardTitle, exact: true })).toHaveAttribute('href', '/board/' + board)
    await page.screenshot({ path: testInfo.outputPath('projects-desktop-light.png'), animations: 'disabled' })

    for (const width of [1024, 680]) {
      await page.setViewportSize({ width, height: 850 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await expect(page.getByRole('link', { name: boardTitle })).toBeVisible()
    }
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.screenshot({ path: testInfo.outputPath('projects-narrow-dark.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 1440, height: 900 })

    await page.getByRole('link', { name: noteTitle }).click()
    await expect(page).toHaveURL('/note/' + documentId)
    await page.goBack()
    await expect(page.getByRole('link', { name: boardTitle })).toBeVisible()
    await page.getByRole('link', { name: boardTitle }).click()
    await expect(page).toHaveURL('/board/' + board)
    await page.goBack()
    await page.getByRole('button', { name: '解除关联: ' + boardTitle }).click()
    await expect(page.getByRole('link', { name: boardTitle })).toHaveCount(0)

    await page.goto('/')
    await expect(page.getByRole('link', { name })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('projects-home.png'), animations: 'disabled' })
    await page.getByRole('link', { name }).click()
    await page.getByRole('button', { name: '取消置顶' }).click()
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    await page.getByRole('textbox', { name: '名称', exact: true }).fill('行程整理')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByRole('heading', { name: '行程整理' })).toBeVisible()
    await page.goto('/')
    await expect(page.getByRole('link', { name: '行程整理' })).toHaveCount(0)
    await page.getByRole('link', { name: '全部项目' }).click()
    await page.getByRole('link', { name: '行程整理' }).click()
    await page.getByRole('button', { name: '删除项目' }).click()
    await page.getByRole('dialog').getByRole('button', { name: /确认|确定|删除/ }).click()
    await expect(page).toHaveURL('/projects')
    await expect(page.getByRole('link', { name: '行程整理' })).toHaveCount(0)
    expect((await request.get('/api/posts/' + sourcePath)).ok()).toBe(true)
    expect((await request.get('/api/board/' + board)).ok()).toBe(true)
  } finally {
    if (project) await request.delete('/api/projects/' + project)
    if (board) await request.delete('/api/board/' + board)
    await cleanupCreatedPaths(request, created)
  }
})

test('Project Diary references vanish on lock and stale reads cannot repopulate them', async ({ page, request, baseURL }) => {
  test.setTimeout(75_000)
  const password = 'e2e-diary-access-password-strong-123'
  const existingMode = (await (await request.get('/api/diary/access/status')).json()).mode
  const date = Temporal.Now.plainDateISO('Asia/Shanghai').toString()
  const task = randomUUID()
  const event = randomUUID()
  const first = '安排出行 ' + task.slice(0, 5)
  const second = '出行当天 ' + event.slice(0, 5)
  const response = await request.post('/api/projects', { data: { name: 'Privacy fixture' } })
  expect(response.status()).toBe(201)
  const id = (await response.json()).project.id as string
  const project = '/api/projects/' + id
  let release: (() => void) | undefined
  try {
    await page.goto('/diary')
    await setDiaryAccessLock(page, true, password)
    await page.goto('/')
    const [unlockResponse] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/diary/access/unlock')),
      (async () => {
        await page.getByRole('button', { name: '解锁日程', exact: true }).click()
        const modal = page.locator('.diary-access-dialog')
        await modal.locator('#diary-access-password').fill(password)
        await page.getByTestId('diary-remember-device').click()
        await modal.getByRole('button', { name: '解锁', exact: true }).click()
      })(),
    ])
    const { capability } = await unlockResponse.json()
    const headers = { Origin: baseURL!, [NUVYN_DIARY_ACCESS_CAPABILITY_HEADER]: capability }
    expect((await request.put('/api/diary/life/tasks/' + task, { headers, data: {
      title: first, description: '', startDate: null, dueDate: date, dueTime: null, expectedVersion: 0,
    } })).status()).toBe(200)
    expect((await request.put('/api/diary/life/events/' + event, { headers, data: {
      title: second, description: '', emoji: '🎯', type: 'milestone', startDate: date, endDate: date,
      recurrence: 'none', allDay: true, startTime: null, endTime: null, isPrimary: false, showCountdown: false, expectedVersion: 0,
    } })).status()).toBe(200)
    await page.goto('/project/' + id)
    await page.getByRole('button', { name: '添加已有记录' }).click()
    const dialog = page.getByRole('dialog')
    for (const [kind, title] of [['待办', first], ['事件', second]]) {
      await dialog.getByRole('button', { name: kind!, exact: true }).click()
      await dialog.getByRole('textbox', { name: '搜索记录' }).fill(title!)
      await dialog.getByRole('button', { name: title!, exact: true }).click()
      await expect(dialog.getByRole('button', { name: title!, exact: true })).toHaveCount(0)
    }
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: second, exact: true })).toBeVisible()
    await page.getByRole('button', { name: first, exact: true }).click()
    await expect(page).toHaveURL('/diary')
    await expect(page.locator('.diary-life-calendar')).toBeVisible()

    await page.goBack()
    await expect(page.getByRole('button', { name: second, exact: true })).toBeVisible()
    let captured = false
    const unblock = new Promise<void>(resolve => { release = resolve })
    await page.route('**' + project + '/diary', async intercepted => {
      const authorized = await intercepted.fetch()
      captured = authorized.ok()
      await unblock
      await intercepted.fulfill({ response: authorized }).catch(() => {})
    })
    // An ordinary unlink refreshes the private projection. Hold that response
    // while Event is still visible, then lock before releasing it.
    await page.getByRole('button', { name: '解除关联: ' + first }).click()
    await expect.poll(() => captured).toBe(true)
    await page.getByTestId('account-button').click()
    const [lockResponse] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/diary/access/lock')),
      page.getByTestId('account-lock-diary').click(),
    ])
    expect(lockResponse.ok()).toBe(true)
    release?.()
    const locked = await request.get(project + '/diary')
    expect(locked.status()).toBe(423)
    expect(await locked.json()).toEqual({ code: 'diary-locked' })
    expect((await (await request.get(project)).json()).references).toEqual([])
    await expect(page.locator('[data-project-group=todo], [data-project-group=event]')).toHaveCount(0)
    await expect(page.getByText(first, { exact: true })).toHaveCount(0)
    await expect(page.getByText(second, { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '添加已有记录' }).click()
    await expect(dialog.getByRole('button', { name: /^(待办|事件)$/ })).toHaveCount(0)
    await dialog.getByRole('button', { name: '解锁日程' }).click()
    const unlock = page.locator('.diary-access-dialog')
    await unlock.locator('#diary-access-password').fill(password)
    await unlock.getByRole('button', { name: '解锁', exact: true }).click()
    await expect(unlock).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: first, exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: second, exact: true })).toBeVisible()
  } finally {
    release?.()
    await request.delete(project)
    if (existingMode === 'standard') {
      const result = await request.post('/api/diary/access/policy', {
        headers: { Origin: baseURL! }, data: { mode: 'standard', password },
      })
      expect(result.status(), await result.text()).toBe(200)
    }
  }
})
