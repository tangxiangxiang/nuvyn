import { writeFile, rm, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { expect, test } from './fixtures/auth'
import { cleanupCreatedPaths, createDoc } from './helpers/edit-program'
import { deleteBoardIfExists, drawRectangle, goBackToBoardHome, waitForBoardSaved, waitForLocalRevision, waitForThumbnail } from './helpers/board'
import { ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts } from './helpers/ledger-live'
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
    await expect(page.getByRole('link', { name: '新建项目' })).toHaveCount(0)
    await page.getByRole('link', { name: '全部项目' }).click()
    const createList = page.getByRole('dialog', { name: '全部项目', exact: true })
    await createList.getByRole('button', { name: '新建项目', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '新建项目', exact: true })
    await editor.getByRole('textbox', { name: '名称', exact: true }).fill(name)
    await editor.getByRole('textbox', { name: '描述（可选）' }).fill('集中整理路线和出行资料。')
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/projects' && response.request().method() === 'POST' && response.ok())
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    project = (await (await saved).json()).project.id
    await expect(editor).toHaveCount(0)
    await expect(createList.getByRole('link', { name, exact: true })).toBeVisible()
    await expect(page).toHaveURL('/')
    // Keep coverage of the independent project route and its narrow layout.
    await page.goto('/project/' + project)
    await expect(page.getByRole('heading', { name })).toBeVisible()
    await page.getByRole('button', { name: '置顶', exact: true }).click()
    await expect(page.getByRole('button', { name: '取消置顶' })).toBeVisible()
    await page.getByRole('button', { name: '关联内容' }).click()
    const dialog = page.getByRole('dialog')
    const query = dialog.getByRole('textbox', { name: '搜索记录' })
    await dialog.getByRole('button', { name: '笔记', exact: true }).click()
    await query.fill(noteTitle)
    await dialog.getByRole('button', { name: noteTitle, exact: true }).click()
    await expect(dialog.getByRole('button', { name: noteTitle, exact: true })).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByRole('button', { name: '白板', exact: true }).click()
    await query.fill(boardTitle)
    await dialog.getByRole('button', { name: boardTitle, exact: true }).click()
    await expect(dialog.getByRole('button', { name: boardTitle, exact: true })).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByRole('button', { name: '确认关联', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('region', { name: '笔记', exact: true }).getByRole('link', { name: noteTitle, exact: true })).toHaveAttribute('href', '/note/' + documentId)
    await expect(page.getByRole('region', { name: '白板', exact: true }).getByRole('link', { name: boardTitle, exact: true })).toHaveAttribute('href', '/board/' + board)
    await page.screenshot({ path: testInfo.outputPath('projects-desktop-light.png'), animations: 'disabled' })

    for (const width of [1024, 680]) {
      await page.setViewportSize({ width, height: 850 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await expect(page.getByRole('region', { name: '白板', exact: true }).getByRole('link', { name: boardTitle })).toBeVisible()
    }
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.screenshot({ path: testInfo.outputPath('projects-narrow-dark.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 1440, height: 900 })

    // The first lazy Note workspace import can still be compiling in Vite.
    // Observe the actual source read, not an arbitrary delay or a relaxed URL assertion.
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/posts/' + sourcePath && response.ok()),
      page.getByRole('region', { name: '笔记', exact: true }).getByRole('link', { name: noteTitle }).click(),
    ])
    await expect(page).toHaveURL('/note/' + documentId)
    await page.goBack()
    await expect(page.getByRole('region', { name: '白板', exact: true }).getByRole('link', { name: boardTitle })).toBeVisible()
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/board/' + board && response.ok()),
      page.getByRole('region', { name: '白板', exact: true }).getByRole('link', { name: boardTitle }).click(),
    ])
    await expect(page).toHaveURL('/board/' + board)
    await page.goBack()
    await page.getByRole('button', { name: '解除关联: ' + boardTitle }).click()
    await expect(page.getByRole('region', { name: '白板', exact: true }).getByRole('link', { name: boardTitle })).toHaveCount(0)

    await page.goto('/')
    await expect(page.getByRole('link', { name })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('projects-home.png'), animations: 'disabled' })
    await page.getByRole('link', { name }).click()
    await expect(page.getByRole('dialog', { name: '项目详情' })).toBeVisible()
    await expect(page).toHaveURL('/')
    await page.getByRole('button', { name: '取消置顶' }).click()
    await page.getByRole('button', { name: '编辑项目', exact: true }).click()
    await page.getByRole('textbox', { name: '名称', exact: true }).fill('行程整理')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByRole('heading', { name: '行程整理' })).toBeVisible()
    await page.getByRole('button', { name: '关闭项目', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '项目详情' })).toHaveCount(0)
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('link', { name })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '行程整理' })).toHaveCount(0)
    await page.getByRole('link', { name: '全部项目' }).click()
    const allProjects = page.getByRole('dialog', { name: '全部项目' })
    await allProjects.getByRole('link', { name: '行程整理' }).click()
    await page.getByRole('dialog', { name: '项目详情' }).getByRole('button', { name: '删除项目' }).click()
    await page.getByRole('button', { name: '确定', exact: true }).click()
    await expect(allProjects).toBeVisible()
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('link', { name: '行程整理' })).toHaveCount(0)
    expect((await request.get('/api/posts/' + sourcePath)).ok()).toBe(true)
    expect((await request.get('/api/board/' + board)).ok()).toBe(true)
  } finally {
    if (project) await request.delete('/api/projects/' + project)
    if (board) await request.delete('/api/board/' + board)
    await cleanupCreatedPaths(request, created)
  }
})

test('Project bookmarks keep working while navigation uses Projects routes', async ({ page, request }) => {
  const name = '项目链接 ' + randomUUID().slice(0, 8)
  const response = await request.post('/api/projects', { data: { name } })
  expect(response.status()).toBe(201)
  const { project: { id } } = await response.json()
  try {
    const bookmark = '/collection/' + id + '?source=bookmark#references'
    await page.goto(bookmark)
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    await expect(page).toHaveURL(bookmark)
    await page.getByRole('navigation', { name: '项目', exact: true }).getByRole('link', { name: '项目', exact: true }).click()
    await expect(page).toHaveURL('/projects')
    const projectLink = page.getByRole('link', { name, exact: true })
    await expect(projectLink).toHaveAttribute('href', '/project/' + id)
    await projectLink.click()
    await expect(page).toHaveURL('/project/' + id)
    const tabs = page.getByRole('navigation', { name: '项目分类' })
    await expect(tabs.getByRole('button'))
      .toHaveText(['全部', /^\s*笔记\s*0\s*$/, /^\s*日程\s*0\s*$/, /^\s*财务\s*0\s*$/, /^\s*白板\s*0\s*$/, /^\s*附件\s*0\s*$/])
    await tabs.getByRole('button', { name: /附件\s*0/ }).click()
    await expect(tabs.getByRole('button', { name: /附件\s*0/ })).toHaveAttribute('aria-pressed', 'true')
    const attachments = page.getByRole('region', { name: '附件', exact: true })
    await expect(attachments.getByText('暂无关联内容')).toBeVisible()
    await expect(page.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true })).toBeEnabled()
    await expect(attachments.getByRole('heading')).toHaveCount(0)
    await tabs.getByRole('button', { name: '全部', exact: true }).click()
    await expect(attachments.getByText('暂无关联内容')).toBeVisible()
    await expect(attachments.getByRole('button', { name: '关联附件', exact: true })).toHaveCount(0)
    await expect(page.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '删除项目' }).click()
    const confirmation = page.getByRole('dialog')
    await expect(confirmation.getByText('删除此项目？原始记录不会被删除。')).toBeVisible()
    await confirmation.getByRole('button', { name: /确认|确定|删除/ }).click()
    await expect(page).toHaveURL('/projects')
    await expect(projectLink).toHaveCount(0)
  } finally {
    await request.delete('/api/projects/' + id)
  }
})

test('Project Diary references vanish on lock and stale reads cannot repopulate them', async ({ page, request, baseURL }, testInfo) => {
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
  const created: string[] = []
  const boards: string[] = []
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
    const { documentId } = await createDoc(request, 'inbox/project-travel-' + id.slice(0, 6), '# 出行资料\n', created)
    expect((await request.put(project + '/references/note/' + documentId)).status()).toBe(204)
    for (const title of ['路线规划', '出行备忘']) {
      const result = await request.post('/api/board', { data: { title, folderId: null } })
      expect(result.status()).toBe(201)
      const board = (await result.json()).metadata.id as string
      boards.push(board)
      expect((await request.put(project + '/references/board/' + board)).status()).toBe(204)
    }
    await page.goto('/board/' + boards[0])
    await drawRectangle(page)
    await waitForLocalRevision(page, 1)
    await waitForBoardSaved(page)
    await goBackToBoardHome(page)
    const thumbnail = (await waitForThumbnail(request, boards[0]!)).metadata.thumbnailAssetId
    await page.goto('/project/' + id)
    await page.getByRole('button', { name: '关联内容' }).click()
    const dialog = page.getByRole('dialog')
    for (const [kind, title] of [['待办', first], ['事件', second]]) {
      await dialog.getByRole('button', { name: kind!, exact: true }).click()
      await dialog.getByRole('textbox', { name: '搜索记录' }).fill(title!)
      await dialog.getByRole('button', { name: title!, exact: true }).click()
      await expect(dialog.getByRole('button', { name: title!, exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    await dialog.getByRole('button', { name: '确认关联', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    const tabs = page.getByRole('navigation', { name: '项目分类' })
    await expect(tabs.getByRole('button')).toHaveText(['全部', /^\s*笔记\s*1\s*$/, /^\s*日程\s*2\s*$/, /^\s*财务\s*0\s*$/, /^\s*白板\s*2\s*$/, /^\s*附件\s*0\s*$/])
    const all = page.locator('.project-grid--all')
    const aligned = () => all.evaluate(el => {
      const cards = Array.from(el.children, card => card.getBoundingClientRect())
      return cards.length === 6 && [0, 2, 4].every(i => Math.abs(cards[i]!.top - cards[i+1]!.top) < 1
        && Math.abs(cards[i]!.height - cards[i+1]!.height) < 1
        && Math.abs(cards[i]!.width - cards[i+1]!.width) < 1
        && Math.abs(cards[i]!.height - cards[0]!.height) < 1)
    })
    const thumbnailImage = page.locator('.project-boards img')
    await expect(thumbnailImage).toHaveCount(0)
    await expect.poll(aligned).toBe(true)
    const capture = (name: string) => page.screenshot({ path: testInfo.outputPath(name + '.png'), fullPage: true, animations: 'disabled' })
    await capture('projects-all-light-1440')
    for (const [name, file, section] of [
      [/^笔记/, 'note', '笔记'], [/^日程/, 'schedule', '待办事项'], [/^财务/, 'finance', '关联财务'], [/^白板/, 'board', '白板'],
    ] as const) {
      const tab = tabs.getByRole('button', { name })
      await tab.click()
      await expect(tab).toHaveAttribute('aria-pressed', 'true')
      if (file === 'note') {
        await expect(page.locator('.project-main').getByRole('region', { name: section, exact: true })).toBeVisible()
        await expect(page.locator('.project-main').getByRole('heading')).toHaveCount(0)
        await expect(page.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true })).toBeVisible()
      } else if (file === 'finance') {
        await expect(page.getByRole('region', { name: '财务', exact: true })).toBeVisible()
        await expect(page.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true })).toBeVisible()
      } else if (file === 'board') {
        await expect(page.getByRole('region', { name: '白板', exact: true })).toBeVisible()
        await expect(page.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true })).toBeVisible()
      } else if (file === 'schedule') {
        const schedule = page.locator('.project-grid--schedule')
        await expect(schedule.getByRole('heading', { name: section, exact: true })).toBeVisible()
        await expect(schedule.getByRole('heading', { name: '事件', exact: true })).toBeVisible()
      } else {
        await expect(page.locator('.project-main').getByRole('heading', { name: section, exact: true })).toBeVisible()
      }
      await expect(page.getByRole('heading', { name: '概览' })).toHaveCount(0)
      if (file === 'board') {
        await expect(thumbnailImage).toHaveAttribute('src', '/api/assets/' + thumbnail)
        await expect.poll(() => thumbnailImage.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
      }
      await capture('projects-' + file)
    }
    await tabs.getByRole('button', { name: '全部', exact: true }).click()
    await expect(thumbnailImage).toHaveCount(0)
    await page.setViewportSize({ width: 1024, height: 850 })
    await expect.poll(aligned).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await capture('projects-all-dark-1024')
    await expect(page).toHaveURL('/project/' + id)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.locator('[data-project-group="event"]').getByRole('button', { name: second, exact: true })).toBeVisible()
    await page.locator('[data-project-group="todo"]').getByRole('button', { name: new RegExp('^' + first) }).click()
    await expect(page).toHaveURL('/diary')
    await expect(page.locator('.diary-life-calendar')).toBeVisible()

    await page.goBack()
    await expect(page.locator('[data-project-group="event"]').getByRole('button', { name: second, exact: true })).toBeVisible()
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
    expect((await (await request.get(project)).json()).references).toHaveLength(3)
    await expect(page.locator('[data-project-group=todo] .project-row, [data-project-group=event] .project-row')).toHaveCount(0)
    await expect(page.locator('[data-project-group=todo] .project-count, [data-project-group=event] .project-count')).toHaveCount(0)
    await expect(tabs.getByRole('button', { name: '日程', exact: true }).locator('.project-count')).toHaveCount(0)
    await expect(page.getByText(first, { exact: true })).toHaveCount(0)
    await expect(page.getByText(second, { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '关联内容' }).click()
    await expect(dialog.getByRole('button', { name: /^(待办|事件)$/ })).toHaveCount(0)
    await dialog.getByRole('button', { name: '解锁日程' }).click()
    const unlock = page.locator('.diary-access-dialog')
    await unlock.locator('#diary-access-password').fill(password)
    await unlock.getByRole('button', { name: '解锁', exact: true }).click()
    await expect(unlock).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-project-group="todo"]').getByRole('button', { name: new RegExp('^' + first) })).toHaveCount(0)
    await expect(page.locator('[data-project-group="event"]').getByRole('button', { name: second, exact: true })).toBeVisible()

    // A private candidate selected but not confirmed is also sensitive.
    await page.getByRole('button', { name: '关联内容' }).click()
    await dialog.getByRole('button', { name: '待办', exact: true }).click()
    await dialog.getByRole('button', { name: first, exact: true }).click()
    await expect(dialog.getByText('已选择 1 项', { exact: true })).toBeVisible()
    const lockWhilePicking = await page.request.post('/api/diary/access/lock', { headers: { Origin: baseURL! } })
    expect(lockWhilePicking.ok()).toBe(true)
    // The next protected request detects the server-side lock and tears down
    // the candidate list and uncommitted selections.
    await dialog.getByRole('textbox', { name: '搜索记录' }).fill(first)
    await expect(dialog.getByRole('button', { name: /^(待办|事件)$/ })).toHaveCount(0)
    await expect(dialog.getByText('已选择 0 项', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: first, exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '确认关联', exact: true })).toBeDisabled()
    await dialog.getByRole('button', { name: '取消', exact: true }).click()

    await tabs.getByRole('button', { name: /^日程/ }).click()
    await page.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true }).click()
    const pickerDialog = page.getByRole('dialog', { name: '关联内容', exact: true })
    await expect(unlock).toBeVisible()
    await expect(pickerDialog).toHaveCount(0)
    await unlock.locator('#diary-access-password').fill(password)
    await unlock.getByRole('button', { name: '解锁', exact: true }).click()
    await expect(unlock).toBeHidden()
    await expect(pickerDialog.getByRole('button', { name: '待办', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await pickerDialog.getByRole('button', { name: '事件', exact: true }).click()
    await expect(pickerDialog.getByRole('button', { name: '事件', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-project-group="event"]').getByRole('button', { name: second, exact: true })).toBeVisible()
    await pickerDialog.getByRole('button', { name: '取消', exact: true }).click()
  } finally {
    release?.()
    await request.delete(project)
    for (const board of boards) await deleteBoardIfExists(request, board)
    await cleanupCreatedPaths(request, created)
    if (existingMode === 'standard') {
      const result = await request.post('/api/diary/access/policy', {
        headers: { Origin: baseURL! }, data: { mode: 'standard', password },
      })
      expect(result.status(), await result.text()).toBe(200)
    }
  }
})


test('Projects links existing Ledger transactions without modifying their source', async ({ page, request }, testInfo) => {
  test.setTimeout(75_000)
  await ensureLedgerDashboardFixtures(request)
  const { categoryId } = await ensurePeriodNavigationFixtures(request)
  const account = (await getAccounts(request)).find(row => row.archivedAt === null)!
  const slug = randomUUID()
  const title = '关联财务验收 ' + slug.slice(0, 8)
  const created = await request.post('/api/ledger/transactions', {
    data: { type: 'expense', accountId: account.id, categoryId, amountMinor: 12345, occurredAt: Date.now() - 1000, payee: title, note: '' },
    headers: { 'Idempotency-Key': slug },
  })
  expect(created.status(), await created.text()).toBe(201)
  const tx = await created.json()
  const projectResponse = await request.post('/api/projects', { data: { name: '财务项目 ' + slug.slice(0, 8), pinned: true } })
  expect(projectResponse.status()).toBe(201)
  const project = (await projectResponse.json()).project
  try {
    await page.goto('/project/' + project.id, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '关联内容', exact: true }).click()
    const picker = page.getByRole('dialog')
    await picker.getByRole('button', { name: '财务', exact: true }).click()
    await picker.getByRole('textbox', { name: '搜索记录' }).fill(title)
    await picker.getByRole('button', { name: title, exact: true }).click()
    await picker.getByRole('button', { name: '确认关联', exact: true }).click()
    await expect(picker).toHaveCount(0)
    const recent = page.getByRole('region', { name: '关联财务', exact: true })
    await expect(recent.getByText(title)).toBeVisible()
    await expect(recent.locator('.project-overview-amount')).toContainText('123.45')
    await page.screenshot({ path: testInfo.outputPath('projects-ledger-overview.png'), animations: 'disabled' })
    await page.getByRole('button', { name: /^财务\s*1$/ }).click()
    const finance = page.locator('[data-project-group="ledger"]')
    await expect(finance.getByText(title)).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('projects-ledger-light.png'), animations: 'disabled' })
    await Promise.all([
      page.waitForURL(/\/ledger\/transactions/),
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/ledger/transactions/' + tx.id && response.ok()),
      finance.getByRole('button', { name: `查看${title}交易详情` }).click(),
    ])
    await expect(page.getByTestId('ledger-transaction-detail-sheet').getByText(title, { exact: true }).first()).toBeVisible()
    await page.goto('/project/' + project.id, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: /^财务\s*1$/ }).click()
    await page.getByRole('button', { name: `解除关联: ${title}` }).click()
    await expect(finance.getByText(title)).toHaveCount(0)
    expect((await request.get('/api/ledger/transactions/' + tx.id)).ok()).toBe(true)
  } finally {
    await request.delete('/api/projects/' + project.id)
    const original = await request.get('/api/ledger/transactions/' + tx.id)
    if (original.ok()) await request.delete('/api/ledger/transactions/' + tx.id, { data: { expectedVersion: (await original.json()).version } })
  }
})


test('Project attachments link and download the original PDF and preserve the source on unlink', async ({page, request}, testInfo) => {
  test.setTimeout(75_000)
  const root = process.env.NUVYN_DRAFT_E2E_VAULT
  test.skip(!root || !path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'Requires isolated E2E Vault')
  const name = 'project-attachment-' + randomUUID().slice(0,8) + '.pdf'
  const file = path.join(root!, 'inbox', name)
  const bytes = Buffer.from('%PDF-1.4\n% test PDF\n%%EOF\n')
  await writeFile(file,bytes,{flag:'wx'})
  let id = '', shared = ''
  try {
    expect((await request.post('/api/attachments/refresh')).ok()).toBe(true)
    const created = await request.post('/api/projects',{data:{name:'旅行资料',pinned:true}})
    expect(created.status()).toBe(201)
    id = (await created.json()).project.id
    await page.goto('/project/'+id)
    await page.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/附件/}).click()
    await page.getByRole('button',{name:'关联内容',exact:true}).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox',{name:'搜索记录'}).fill(name)
    await dialog.getByRole('button',{name,exact:true}).click()
    await dialog.getByRole('button',{name:'确认关联',exact:true}).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/附件\s*1/})).toBeVisible()
    const secondary = await request.post('/api/projects',{data:{name:'共享资料',pinned:true}})
    expect(secondary.status()).toBe(201)
    shared=(await secondary.json()).project.id
    const candidate=(await (await request.get('/api/projects/attachment-search?'+new URLSearchParams({q:name}))).json()).results[0].attachmentCandidate
    expect((await request.post('/api/projects/'+shared+'/attachments',{data:candidate})).status()).toBe(204)
    await page.goto('/')
    for (const title of ['旅行资料','共享资料']) {
      const capsule=page.getByRole('link',{name:title,exact:true})
      await expect(capsule.locator('[title="附件: 1"]')).toBeVisible()
    }
    await page.screenshot({path:testInfo.outputPath('project-shared-home.png')})
    await page.getByRole('link',{name:'旅行资料',exact:true}).click()
    await expect(page.getByRole('dialog',{name:'项目详情'})).toBeVisible()
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('region',{name:'概览'})).toHaveCount(0)
    await expect(page.getByRole('region',{name:'附件',exact:true}).locator('.project-count')).toHaveText('1')
    await expect(page.getByRole('region',{name:'附件',exact:true}).getByRole('button',{name,exact:true})).toBeVisible()
    await expect(page.getByRole('region',{name:'最近更新'})).toHaveCount(0)
    await page.screenshot({path:testInfo.outputPath('project-overview-attachments.png')})
    await page.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/附件/}).click()
    await page.screenshot({path:testInfo.outputPath('project-attachment-light.png')})
    const download = page.waitForEvent('download')
    await page.getByRole('region',{name:'附件',exact:true}).getByRole('button',{name,exact:true}).click()
    const result = await download
    expect(result.suggestedFilename()).toBe(name)
    expect(await readFile((await result.path())!)).toEqual(bytes)
    await page.getByRole('button',{name:'关闭项目',exact:true}).click()
    await expect(page.getByRole('dialog',{name:'项目详情'})).toHaveCount(0)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await page.getByRole('link',{name:'旅行资料',exact:true}).click()
    await page.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/附件/}).click()
    await page.screenshot({path:testInfo.outputPath('project-attachment-dark.png')})
    await page.getByRole('button',{name:'解除关联: '+name}).focus()
    await page.getByRole('button',{name:'解除关联: '+name}).click()
    await expect(page.getByRole('region',{name:'附件',exact:true}).getByText('暂无关联内容')).toBeVisible()
    expect(await readFile(file)).toEqual(bytes)
    expect((await request.delete('/api/projects/'+id)).status()).toBe(204)
    id=''
    await page.goto('/project/'+shared)
    await expect(page.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/附件\s*1/})).toBeVisible()
    await expect(page.getByRole('region',{name:'附件',exact:true}).getByRole('button',{name,exact:true})).toBeVisible()
    expect(await readFile(file)).toEqual(bytes)
  } finally {
    if(id) await request.delete('/api/projects/'+id)
    if(shared) await request.delete('/api/projects/'+shared)
    await rm(file,{force:true})
  }
})


test('Resource picker browses six modules, stages cross-type choices and retries partial failure', async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(120_000)
  const slug = randomUUID().slice(0, 8)
  const root = process.env.NUVYN_DRAFT_E2E_VAULT
  test.skip(!root || !path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'Requires isolated E2E Vault')
  const name = '资源选择验收 ' + slug
  const noteTitle = 'picker-note-' + slug
  const boardTitle = '架构白板 ' + slug
  const todoTitle = '整理资料 ' + slug
  const eventTitle = '设计评审 ' + slug
  const ledgerTitle = '购买办公用品 ' + slug
  const fileName = '项目资料-' + slug + '.pdf'
  const file = path.join(root!, 'inbox', fileName)
  const task = randomUUID(), event = randomUUID()
  const date = Temporal.Now.plainDateISO('Asia/Shanghai').toString()
  const password = 'e2e-diary-access-password-strong-123'
  const existingMode = (await (await request.get('/api/diary/access/status')).json()).mode
  const created: string[] = []
  let projectId = '', boardId = '', txId = '', capability = ''
  const headers = () => ({ Origin: baseURL!, [NUVYN_DIARY_ACCESS_CAPABILITY_HEADER]: capability })
  try {
    await writeFile(file, Buffer.from('%PDF-1.4\n% picker fixture\n%%EOF\n'), { flag: 'wx' })
    expect((await request.post('/api/attachments/refresh')).ok()).toBe(true)
    const { documentId } = await createDoc(request, 'inbox/' + noteTitle, '# Picker metadata', created)
    const board = await request.post('/api/board', { data: { title: boardTitle, folderId: null } })
    expect(board.status()).toBe(201)
    boardId = (await board.json()).metadata.id
    await ensureLedgerDashboardFixtures(request)
    const { categoryId } = await ensurePeriodNavigationFixtures(request)
    const account = (await getAccounts(request)).find(row => row.archivedAt === null)!
    const tx = await request.post('/api/ledger/transactions', {
      data: { type: 'expense', accountId: account.id, categoryId, amountMinor: 3200, occurredAt: Date.now() - 1000, payee: ledgerTitle, note: '' },
      headers: { 'Idempotency-Key': randomUUID() },
    })
    expect(tx.status(), await tx.text()).toBe(201)
    txId = (await tx.json()).id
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
    capability = (await unlockResponse.json()).capability
    expect((await request.put('/api/diary/life/tasks/' + task, { headers: headers(), data: {
      title: todoTitle, description: '', startDate: null, dueDate: date, dueTime: null, expectedVersion: 0,
    } })).status()).toBe(200)
    expect((await request.put('/api/diary/life/events/' + event, { headers: headers(), data: {
      title: eventTitle, description: '', emoji: '🎯', type: 'milestone', startDate: date, endDate: date,
      recurrence: 'none', allDay: true, startTime: null, endTime: null, isPrimary: false, showCountdown: false, expectedVersion: 0,
    } })).status()).toBe(200)
    const project = await request.post('/api/projects', { data: { name, pinned: true } })
    expect(project.status()).toBe(201)
    projectId = (await project.json()).project.id
    await page.goto('/')
    const card = page.getByRole('link', { name, exact: true })
    await card.click()
    const detail = page.getByRole('dialog', { name: '项目详情', exact: true })
    const picker = page.getByRole('dialog', { name: '关联内容', exact: true })
    await detail.getByRole('navigation', { name: '项目分类' }).getByRole('button', { name: /^笔记/ }).click()
    await detail.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true }).click()
    await expect(picker).toHaveCSS('width', '640px')
    await expect(picker).toHaveCSS('height', '560px')
    await expect(picker.getByRole('button', { name: '笔记', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const confirm = picker.getByRole('button', { name: '确认关联', exact: true })
    await expect(confirm).toBeDisabled()
    const option = (title: string) => picker.getByRole('button', { name: title, exact: true })
    // Default browsing should expose a real note before any search is entered.
    await expect(option(noteTitle)).toBeVisible()
    await option(noteTitle).click()
    await expect(picker.getByText('已选择 1 项', { exact: true })).toBeVisible()
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    await expect(picker).toHaveCount(0)
    expect((await (await request.get('/api/projects/' + projectId)).json()).references).toEqual([])

    await detail.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true }).click()
    const original = await picker.boundingBox()
    for (const [type, title, file] of [
      ['笔记', noteTitle, 'note'], ['白板', boardTitle, 'board'],
      ['待办', todoTitle, 'todo'], ['事件', eventTitle, 'event'],
      ['财务', ledgerTitle, 'ledger'], ['附件', fileName, 'attachment'],
    ] as const) {
      await picker.getByRole('button', { name: type, exact: true }).click()
      await expect(option(title)).toBeVisible()
      await expect(picker).toHaveCSS('height', '560px')
      expect(await picker.boundingBox()).toEqual(original)
      await option(title).click()
      await expect(option(title)).toHaveAttribute('aria-pressed', 'true')
      await page.screenshot({ path: testInfo.outputPath('picker-' + file + '.png'), animations: 'disabled' })
    }
    await expect(picker.getByText('已选择 6 项', { exact: true })).toBeVisible()
    expect((await (await request.get('/api/projects/' + projectId)).json()).references).toEqual([])
    expect((await (await request.get('/api/projects/' + projectId + '/diary', { headers: headers() })).json()).references).toEqual([])
    await picker.getByRole('button', { name: '笔记', exact: true }).click()
    await picker.getByRole('textbox', { name: '搜索记录' }).fill('不存在的资源')
    await expect(picker.getByText('未找到可添加的记录')).toBeVisible()
    await expect(picker.getByText('已选择 6 项', { exact: true })).toBeVisible()

    // Simulate a single transient link failure, without changing the real API semantics.
    let failOnce = true
    await page.route('**/api/projects/' + projectId + '/references/board/' + boardId, async route => {
      if (route.request().method() === 'PUT' && failOnce) {
        failOnce = false
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
      } else await route.continue()
    })
    await confirm.click()
    await expect(picker.getByRole('alert')).toContainText('部分关联未完成')
    await expect(picker.getByText('已选择 1 项', { exact: true })).toBeVisible()
    await confirm.click()
    await expect(picker).toHaveCount(0)
    await expect(detail.getByRole('link', { name: noteTitle, exact: true }).first()).toBeVisible()
    const refs = (await (await request.get('/api/projects/' + projectId)).json()).references
    expect(refs.map(row => row.id)).toEqual(expect.arrayContaining([documentId, boardId, txId]))
    expect(refs).toHaveLength(4)
    expect((await (await request.get('/api/projects/' + projectId + '/diary', { headers: headers() })).json()).references).toHaveLength(2)
    await detail.getByRole('button', { name: '关闭项目', exact: true }).click()
    await expect(card.locator('[title="白板: 1"]')).toBeVisible()
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await card.click()
    await detail.getByRole('navigation', { name: '项目分类' }).getByRole('button', { name: /^白板/ }).click()
    await detail.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true }).click()
    await expect(picker.getByRole('button', { name: '白板', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(option(boardTitle)).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('picker-dark.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 1024, height: 800 })
    await expect(picker).toHaveCSS('width', '640px')
    await expect(picker).toHaveCSS('height', '560px')
    await picker.getByRole('button', { name: '取消', exact: true }).click()
  } finally {
    if (projectId) await request.delete('/api/projects/' + projectId)
    if (boardId) await deleteBoardIfExists(request, boardId)
    await cleanupCreatedPaths(request, created)
    await rm(file, { force: true })
    if (capability) {
      await request.delete('/api/diary/life/tasks/' + task, { headers: headers(), data: { expectedVersion: 1 } })
      await request.delete('/api/diary/life/events/' + event, { headers: headers(), data: { expectedVersion: 1 } })
    }
    if (existingMode === 'standard') {
      const result = await request.post('/api/diary/access/policy', { headers: { Origin: baseURL! }, data: { mode: 'standard', password } })
      expect(result.status(), await result.text()).toBe(200)
    }
  }
})

test('Resource picker keeps selection across pages, filters and cancelled requests', async ({ page, request }) => {
  test.setTimeout(90_000)
  const slug = randomUUID().slice(0, 8)
  const title = '分页选择 ' + slug
  const boards: string[] = []
  let projectId = ''
  let release: (() => void) | undefined
  try {
    const project = await request.post('/api/projects', { data: { name: title, pinned: true } })
    expect(project.status()).toBe(201)
    projectId = (await project.json()).project.id
    for (let n = 0; n < 24; n++) {
      const board = await request.post('/api/board', { data: { title: slug + ' 白板 ' + n, folderId: null } })
      expect(board.status()).toBe(201)
      boards.push((await board.json()).metadata.id)
    }
    await page.goto('/')
    await page.getByRole('link', { name: title, exact: true }).click()
    const detail = page.getByRole('dialog', { name: '项目详情', exact: true })
    await detail.getByRole('navigation', { name: '项目分类' }).getByRole('button', { name: /^白板/ }).click()
    await detail.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true }).click()
    const picker = page.getByRole('dialog', { name: '关联内容', exact: true })
    const list = picker.locator('.picker-list')
    const search = picker.getByRole('textbox', { name: '搜索记录' })
    await search.fill(slug)
    await expect(list.locator('.picker-row')).toHaveCount(20)
    const first = await list.locator('.picker-target').first().getAttribute('aria-label')
    await list.getByRole('checkbox', { name: first!, exact: true }).click()
    await expect(picker.getByText('已选择 1 项', { exact: true })).toBeVisible()
    const footer = picker.locator('.picker-footer')
    const before = await footer.boundingBox()
    await list.getByRole('button', { name: '更多结果' }).click()
    await expect(list.locator('.picker-row')).toHaveCount(24)
    await list.locator('.picker-target').last().click()
    await expect(picker.getByText('已选择 2 项', { exact: true })).toBeVisible()
    expect(await footer.boundingBox()).toEqual(before)
    expect(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollTop > 0)).toBe(true)
    await search.fill(first!)
    await expect(list.locator('.picker-row')).toHaveCount(1)
    await expect(list.locator('.picker-target')).toHaveAttribute('aria-pressed', 'true')
    await expect(picker.getByText('已选择 2 项', { exact: true })).toBeVisible()

    // Hold an authorized result from the old type, switch types and ensure
    // the late response cannot repaint the current list.
    let captured = false
    const gate = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/projects/' + projectId + '/candidates?*', async route => {
      if (new URL(route.request().url()).searchParams.get('kind') !== 'board') {
        await route.continue()
        return
      }
      const response = await route.fetch()
      captured = true
      await gate
      await route.fulfill({ response }).catch(() => {})
    })
    await search.fill(slug)
    await expect.poll(() => captured).toBe(true)
    await picker.getByRole('button', { name: '笔记', exact: true }).click()
    release?.()
    await expect(picker.getByRole('button', { name: '笔记', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(list.getByRole('button', { name: first!, exact: true })).toHaveCount(0)
    await expect(picker.getByText('已选择 2 项', { exact: true })).toBeVisible()
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    expect((await (await request.get('/api/projects/' + projectId)).json()).references).toEqual([])
  } finally {
    release?.()
    if (projectId) await request.delete('/api/projects/' + projectId)
    for (const id of boards) await deleteBoardIfExists(request, id)
  }
})

test('Home project compact board overview defers thumbnails to Board tab', async ({ page, request }, testInfo) => {
  test.setTimeout(75_000)
  const slug = randomUUID().slice(0, 8)
  const name = '设计研究 ' + slug
  const titles = ['架构草图 ' + slug, '系统设计 ' + slug + ' ' + '这是一段需要截断的白板名称'.repeat(10)]
  const noteTitle = 'overview-note-' + slug
  const created: string[] = []
  const boards: string[] = []
  let projectId = ''
  try {
    const [{ documentId }, projectResponse, ...boardResponses] = await Promise.all([
      createDoc(request, 'inbox/' + noteTitle, '# 设计资料', created),
      request.post('/api/projects', { data: { name, description: '设计资料与白板', pinned: true } }),
      ...titles.map(title => request.post('/api/board', { data: { title, folderId: null } })),
    ])
    expect(projectResponse.status()).toBe(201)
    projectId = (await projectResponse.json()).project.id
    for (const response of boardResponses) {
      expect(response.status()).toBe(201)
      boards.push((await response.json()).metadata.id)
    }
    expect((await request.put('/api/projects/' + projectId + '/references/note/' + documentId)).status()).toBe(204)
    await page.goto('/board/' + boards[0])
    await drawRectangle(page)
    await waitForLocalRevision(page, 1)
    await waitForBoardSaved(page)
    await goBackToBoardHome(page)
    const thumbnail = (await waitForThumbnail(request, boards[0]!)).metadata.thumbnailAssetId!
    expect(thumbnail).toBeTruthy()
    let thumbnailRequests = 0
    let sceneRequests = 0
    // Disable browser cache for this assertion so a previously rendered Board
    // thumbnail cannot conceal an accidental request from All.
    await page.route('**/api/assets/' + thumbnail, route => {
      thumbnailRequests++
      return route.continue()
    })
    page.on('request', event => {
      if (event.method() === 'GET' && boards.some(id => new URL(event.url()).pathname === '/api/board/' + id)) sceneRequests++
    })

    await page.goto('/')
    const card = page.getByRole('link', { name, exact: true })
    await card.click()
    const dialog = page.getByRole('dialog', { name: '项目详情', exact: true })
    const tabs = dialog.getByRole('navigation', { name: '项目分类' })
    const all = tabs.getByRole('button', { name: '全部', exact: true })
    const boardTab = tabs.getByRole('button', { name: /^白板/ })
    const group = dialog.getByRole('region', { name: '白板', exact: true })
    const note = dialog.getByRole('region', { name: '笔记', exact: true }).getByRole('link', { name: noteTitle, exact: true })
    const rows = group.locator('.project-row')
    await expect(group.getByText('暂无关联内容')).toBeVisible()
    await expect(boardTab).toHaveText(/^\s*白板\s*0\s*$/)
    const picker = page.getByRole('dialog', { name: '关联内容', exact: true })
    for (const [index, title] of titles.entries()) {
      await dialog.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true }).click()
      await picker.getByRole('button', { name: '白板', exact: true }).click()
      await picker.getByRole('textbox', { name: '搜索记录' }).fill(title.slice(0, 18))
      const option = picker.getByRole('button', { name: title, exact: true })
      await option.click()
      await expect(option).toHaveAttribute('aria-pressed', 'true')
      await picker.getByRole('button', { name: '确认关联', exact: true }).click()
      await expect(picker).toHaveCount(0)
      await expect(rows).toHaveCount(index + 1)
      await expect(boardTab.locator('.project-count')).toHaveText(String(index + 1))
    }
    const compact = group.locator('.project-row-source')
    await expect(compact).toHaveCount(2)
    await expect(group.locator('.project-board-image, .project-boards')).toHaveCount(0)
    const compare = (row: typeof note) => row.evaluate(el => {
      const css = getComputedStyle(el)
      const icon = el.querySelector('.n-icon')!.getBoundingClientRect()
      return { height: el.getBoundingClientRect().height, fontSize: css.fontSize, fontWeight: css.fontWeight,
        gap: css.gap, padding: css.padding, iconWidth: icon.width, iconHeight: icon.height }
    })
    expect(await compare(compact.first())).toEqual(await compare(note))
    const long = group.getByRole('link', { name: titles[1], exact: true })
    await expect(long).toHaveAttribute('title', titles[1])
    const label = long.locator('.project-row-title')
    expect(await label.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).whiteSpace === 'nowrap')).toBe(true)
    await expect(long.locator('svg')).toHaveCount(1)
    await expect(long.locator('time')).toHaveCount(1)
    await long.hover()
    const unlink = group.getByRole('button', { name: '解除关联: ' + titles[1], exact: true })
    await expect(unlink).toHaveCSS('opacity', '1')
    await page.mouse.move(10, 10)
    await expect(unlink).toHaveCSS('opacity', '0')
    expect(thumbnailRequests).toBe(0)
    expect(sceneRequests).toBe(0)
    await page.screenshot({ path: testInfo.outputPath('project-overview-light.png'), animations: 'disabled' })

    await boardTab.click()
    const image = group.locator('.project-boards img')
    await expect(image).toHaveAttribute('src', '/api/assets/' + thumbnail)
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    expect(thumbnailRequests).toBe(1)
    expect(sceneRequests).toBe(0)
    await expect(group.locator('.project-board')).toHaveCount(2)
    await page.screenshot({ path: testInfo.outputPath('project-board-tab-light.png'), animations: 'disabled' })
    await all.click()
    await expect(group.locator('.project-board-image')).toHaveCount(0)
    await expect(compact).toHaveCount(2)
    expect(thumbnailRequests).toBe(1)
    await boardTab.click()
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    expect(thumbnailRequests).toBeLessThanOrEqual(2)
    await all.click()
    await expect(compact).toHaveCount(2)
    await expect(image).toHaveCount(0)
    expect(sceneRequests).toBe(0)

    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await card.click()
    await expect(compact).toHaveCount(2)
    await page.screenshot({ path: testInfo.outputPath('project-overview-dark.png'), animations: 'disabled' })
    await boardTab.click()
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    await page.screenshot({ path: testInfo.outputPath('project-board-tab-dark.png'), animations: 'disabled' })
    await all.click()
    await unlink.focus()
    await unlink.click()
    await expect(boardTab).toHaveText(/^\s*白板\s*1\s*$/)
    await expect(compact).toHaveCount(1)
    await expect(group.locator('.project-board-image')).toHaveCount(0)
    await group.getByRole('link', { name: titles[0], exact: true }).click()
    await expect(page).toHaveURL('/board/' + boards[0])
    await expect(dialog).toHaveCount(0)
  } finally {
    if (projectId) await request.delete('/api/projects/' + projectId)
    for (const board of boards) await deleteBoardIfExists(request, board)
    await cleanupCreatedPaths(request, created)
  }
})

test('Home project All resource lists scroll independently without truncating records', async ({ page, request }) => {
  test.setTimeout(75_000)
  const slug = randomUUID().slice(0, 8)
  const name = '内部滚动项目 ' + slug
  const titles = Array.from({ length: 10 }, (_, index) => '项目白板 ' + index + ' ' + slug)
  const boards: string[] = []
  let projectId = ''
  try {
    const projectResponse = await request.post('/api/projects', { data: { name, pinned: true } })
    expect(projectResponse.status()).toBe(201)
    projectId = (await projectResponse.json()).project.id

    for (const title of titles) {
      const boardResponse = await request.post('/api/board', { data: { title, folderId: null } })
      expect(boardResponse.status()).toBe(201)
      const boardId = (await boardResponse.json()).metadata.id
      boards.push(boardId)
      expect((await request.put('/api/projects/' + projectId + '/references/board/' + boardId)).status()).toBe(204)
    }

    await page.goto('/')
    const card = page.getByRole('link', { name, exact: true })
    await expect(card).toBeVisible()
    await card.click()

    const dialog = page.getByRole('dialog', { name: '项目详情', exact: true })
    await expect(dialog.getByRole('heading', { name, exact: true })).toBeVisible()
    const tabs = dialog.getByRole('navigation', { name: '项目分类' })
    await expect(tabs.getByRole('button', { name: '全部', exact: true })).toHaveAttribute('aria-pressed', 'true')

    const panel = dialog.getByRole('region', { name: '白板', exact: true })
    const heading = panel.locator('.project-panel-heading')
    const list = panel.locator('.project-overview-rows')
    const rows = list.locator('.project-row')
    await expect(rows).toHaveCount(titles.length)
    await expect(list).toHaveCSS('overflow-y', 'auto')
    await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)

    const outer = dialog.locator('.project-scroll')
    const verifyScroll = async () => {
      await expect(rows).toHaveCount(titles.length)
      await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
      await list.hover()
      const headingBefore = await heading.boundingBox()
      const outerBefore = await outer.evaluate(el => el.scrollTop)
      await page.mouse.wheel(0, 160)
      await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
      await list.focus()
      await page.keyboard.press('End')
      await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
      const listBox = (await list.boundingBox())!, lastBox = (await rows.last().boundingBox())!
      expect(lastBox.y >= listBox.y - 1 && lastBox.y + lastBox.height <= listBox.y + listBox.height + 1).toBe(true)
      await page.mouse.wheel(0, 600)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      expect(await heading.boundingBox()).toEqual(headingBefore)
      expect(await outer.evaluate(el => el.scrollTop)).toBe(outerBefore)
      await page.keyboard.press('Home')
      await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0)
      await list.evaluate(el => el.blur())
    }
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click({ trial: true })
    await verifyScroll()
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await card.click()
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click({ trial: true })
    await verifyScroll()

    // At limited height the outer content really can scroll. Wheel at the
    // bottom of the Board list must not chain into that outer scroll region.
    await page.setViewportSize({ width: 1140, height: 600 })
    await expect.poll(() => outer.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
    await panel.scrollIntoViewIfNeeded()
    await list.hover()
    expect(await outer.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(0)
    await verifyScroll()
  } finally {
    if (projectId) await request.delete('/api/projects/' + projectId)
    for (const boardId of boards) await deleteBoardIfExists(request, boardId)
  }
})

test('Home project dialog preserves Home and scrolls independently', async ({page,request},testInfo) => {
  test.setTimeout(90_000)
  const slug = randomUUID().slice(0,8)
  const name = '弹框项目 '+slug
  const boards: string[] = []
  let projectId = ''
  let reads = 0
  const projectDialog = page.getByRole('dialog',{name:'项目详情',exact:true})
  const card = page.getByRole('link',{name,exact:true})
  try {
    const result = await request.post('/api/projects',{data:{name,description:'用于验收弹框滚动及关联操作',pinned:true}})
    expect(result.status()).toBe(201)
    projectId=(await result.json()).project.id
    for (let index=0;index<10;index++) {
      const boardResponse=await request.post('/api/board',{data:{title:'弹框白板 '+index+' '+slug,folderId:null}})
      expect(boardResponse.status()).toBe(201)
      const boardId=(await boardResponse.json()).metadata.id
      boards.push(boardId)
      expect((await request.put('/api/projects/'+projectId+'/references/board/'+boardId)).status()).toBe(204)
    }
    page.on('request',event=>{
      if(event.method()==='GET' && new URL(event.url()).pathname==='/api/projects/'+projectId) reads++
    })
    await page.setViewportSize({width:1280,height:600})
    await page.goto('/')
    await expect(card).toBeVisible()
    await page.evaluate(()=>window.scrollTo(0,24))
    const before=await page.evaluate(()=>window.scrollY)
    expect(before).toBeGreaterThan(0)
    const homeIdentity=await page.locator('.home-page').evaluate(el=>{el.dataset.modalTest='same';return el.dataset.modalTest})
    await card.click()
    await expect(projectDialog.getByRole('heading',{name,exact:true})).toBeVisible()
    await expect(page).toHaveURL('/')
    expect(reads).toBe(1)
    expect(await page.locator('.home-page').getAttribute('data-modal-test')).toBe(homeIdentity)
    const scroller=projectDialog.locator('.project-scroll')
    // Playwright's trial click waits for the dialog entrance transition to
    // settle without closing it. Measure the fixed header only after that.
    await projectDialog.getByRole('button',{name:'关闭项目',exact:true}).click({trial:true})
    const initialHeader=await projectDialog.locator('.project-header').boundingBox()
    await expect.poll(async()=>scroller.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true)
    await scroller.evaluate(el=>el.scrollTop=el.scrollHeight)
    expect(await scroller.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
    expect((await projectDialog.locator('.project-header').boundingBox())?.y).toBeCloseTo(initialHeader!.y,0)
    await page.mouse.move(4,4)
    await page.mouse.wheel(0,400)
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    expect(await page.evaluate(()=>window.scrollY)).toBe(before)
    await projectDialog.getByRole('button',{name:'关闭项目',exact:true}).click()
    await expect(projectDialog).toHaveCount(0)
    expect(await page.evaluate(()=>window.scrollY)).toBe(before)
    await expect(card).toBeFocused()
    expect(reads).toBe(1)
    await card.click()
    await expect(projectDialog.getByRole('heading',{name,exact:true})).toBeVisible()
    expect(reads).toBe(2)
    await page.keyboard.press('Escape')
    await expect(projectDialog).toHaveCount(0)
    await card.click()
    await expect(projectDialog.getByRole('heading',{name,exact:true})).toBeVisible()
    await page.mouse.click(4,4)
    await expect(projectDialog).toHaveCount(0)
    expect(reads).toBe(3)
    await page.setViewportSize({width:1440,height:900})
    await card.click()
    await expect(projectDialog.getByRole('heading',{name,exact:true})).toBeVisible()
    for (const [width,height] of [[1280,800],[1440,900],[1920,1080],[2560,1440]]) {
      await page.setViewportSize({width:width!,height:height!})
      const box=await projectDialog.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.y).toBeGreaterThanOrEqual(0)
      expect(box!.width).toBeLessThanOrEqual(1241)
      expect(box!.height).toBeLessThanOrEqual(height!*0.85+1)
      expect(box!.x+box!.width).toBeLessThanOrEqual(width!+1)
      expect(box!.y+box!.height).toBeLessThanOrEqual(height!+1)
      expect(await scroller.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
      await scroller.evaluate(el=>el.scrollTop=0)
      await page.screenshot({path:testInfo.outputPath('project-dialog-'+width+'x'+height+'.png'),animations:'disabled'})
    }
    await page.setViewportSize({width:1440,height:900})
    await expect(projectDialog.locator('.project-footer')).toHaveCount(0)
    await projectDialog.getByRole('button',{name:'关闭项目',exact:true}).click()
    await expect(projectDialog).toHaveCount(0)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
    await card.click()
    await expect(projectDialog.getByRole('heading',{name,exact:true})).toBeVisible()
    await page.screenshot({path:testInfo.outputPath('project-dialog-dark.png'),animations:'disabled'})
  } finally {
    if(projectId) await request.delete('/api/projects/'+projectId)
    for(const board of boards) await deleteBoardIfExists(request,board)
  }
})

test('Home project dialog protects edits and navigates linked sources', async ({page,request}) => {
  test.setTimeout(75_000)
  const slug = randomUUID().slice(0,8)
  const name = '弹框项目 '+slug
  const edited = name+' 已编辑'
  const created: string[] = []
  let boardId = ''
  let projectId = ''
  const projectDialog = page.getByRole('dialog',{name:'项目详情',exact:true})
  const noteTitle = 'modal-note-'+slug
  const sourcePath = 'inbox/'+noteTitle
  try {
    const {documentId} = await createDoc(request,sourcePath,'# Modal reference',created)
    const result = await request.post('/api/projects',{data:{name,description:'用于验收弹框关联操作',pinned:true}})
    expect(result.status()).toBe(201)
    projectId=(await result.json()).project.id
    const boardResponse=await request.post('/api/board',{data:{title:'弹框白板 0 '+slug,folderId:null}})
    expect(boardResponse.status()).toBe(201)
    boardId=(await boardResponse.json()).metadata.id
    expect((await request.put('/api/projects/'+projectId+'/references/board/'+boardId)).status()).toBe(204)
    await page.goto('/')
    await page.getByRole('link',{name,exact:true}).click()
    await expect(projectDialog.getByRole('heading',{name,exact:true})).toBeVisible()
    await expect(projectDialog.locator('.project-footer')).toHaveCount(0)
    await projectDialog.getByRole('button',{name:'编辑项目',exact:true}).click()
    const editor=page.getByRole('dialog',{name:'编辑',exact:true})
    const input=editor.getByRole('textbox',{name:'名称',exact:true})
    await input.fill(edited)
    await page.keyboard.press('Escape')
    await expect(page.getByText('放弃尚未保存的项目修改？',{exact:true})).toBeVisible()
    await page.getByRole('button',{name:'取消',exact:true}).last().click()
    await expect(input).toHaveValue(edited)
    await expect(projectDialog).toBeVisible()
    await editor.getByRole('button',{name:'保存',exact:true}).click()
    await expect(projectDialog.getByRole('heading',{name:edited,exact:true})).toBeVisible()
    await expect(projectDialog.getByRole('button',{name:'关联内容',exact:true})).toHaveCount(1)
    await projectDialog.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/^笔记/}).click()
    await projectDialog.locator('.project-actions').getByRole('button',{name:'关联内容',exact:true}).click()
    const picker=page.getByRole('dialog',{name:'关联内容',exact:true})
    await picker.getByRole('textbox',{name:'搜索记录'}).fill(noteTitle)
    await picker.getByRole('button',{name:noteTitle,exact:true}).click()
    await picker.getByRole('button',{name:'确认关联',exact:true}).click()
    await expect(picker).toHaveCount(0)
    await projectDialog.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/白板/}).click()
    await projectDialog.getByRole('button',{name:'解除关联: 弹框白板 0 '+slug}).focus()
    await projectDialog.getByRole('button',{name:'解除关联: 弹框白板 0 '+slug}).click()
    await expect(projectDialog.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/白板\s*0/})).toBeVisible()
    await projectDialog.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/笔记/}).click()
    await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname==='/api/posts/'+sourcePath && response.ok()),
      projectDialog.getByRole('link',{name:noteTitle,exact:true}).click(),
    ])
    await expect(page).toHaveURL('/note/'+documentId)
    await page.goBack()
    await expect(page).toHaveURL('/')
    await expect(projectDialog).toHaveCount(0)
    await page.getByRole('link',{name:edited,exact:true}).click()
    await expect(projectDialog.getByRole('heading',{name:edited,exact:true})).toBeVisible()
  } finally {
    if(projectId) await request.delete('/api/projects/'+projectId)
    if(boardId) await deleteBoardIfExists(request,boardId)
    await cleanupCreatedPaths(request,created)
  }
})


test('Home project dialog uses icon actions with deletion confirmation', async ({page,request},testInfo) => {
  test.setTimeout(75_000)
  const name = '项目删除验收 '+randomUUID().slice(0,8)
  const created = await request.post('/api/projects',{data:{name,pinned:true}})
  expect(created.status()).toBe(201)
  const id = (await created.json()).project.id
  const projectDialog = page.getByRole('dialog',{name:'项目详情',exact:true})
  const editor = page.getByRole('dialog',{name:'编辑',exact:true})
  try {
    await page.goto('/')
    await page.getByRole('link',{name,exact:true}).click()
    await expect(projectDialog.getByRole('heading',{name,exact:true})).toBeVisible()
    await expect(projectDialog.locator('.project-footer')).toHaveCount(0)
    await expect(projectDialog.getByRole('button',{name:'关联内容',exact:true})).toHaveCount(1)
    const editAction=projectDialog.getByRole('button',{name:'编辑项目',exact:true})
    const deleteAction=projectDialog.getByRole('button',{name:'删除项目',exact:true})
    await expect(editAction.locator('svg')).toBeVisible()
    await expect(deleteAction.locator('svg')).toBeVisible()
    await expect(editAction).toHaveText('')
    await expect(deleteAction).toHaveText('')
    await editAction.click()
    await expect(editor).toBeVisible()
    await expect(editor).toHaveCSS('width','480px')
    await page.screenshot({path:testInfo.outputPath('project-edit-compact.png'),animations:'disabled'})
    await expect(editor.getByRole('button',{name:'删除项目',exact:true})).toHaveCount(0)
    await editor.getByRole('button',{name:'取消',exact:true}).click()
    await expect(editor).toHaveCount(0)
    await page.screenshot({path:testInfo.outputPath('project-header-actions.png'),animations:'disabled'})
    await projectDialog.getByRole('navigation',{name:'项目分类'}).getByRole('button',{name:/^笔记/}).click()
    await projectDialog.locator('.project-actions').getByRole('button',{name:'关联内容',exact:true}).click()
    const picker=page.getByRole('dialog',{name:'关联内容',exact:true})
    await expect(picker).toHaveCSS('width','640px')
    await expect(picker).toHaveCSS('height','560px')
    await expect(picker.getByRole('button',{name:'笔记',exact:true})).toHaveAttribute('aria-pressed','true')
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    await deleteAction.click()
    await expect(page.getByText('删除此项目？原始记录不会被删除。',{exact:true})).toBeVisible()
    await page.getByRole('button',{name:'取消',exact:true}).click()
    await expect(projectDialog).toBeVisible()
    expect((await request.get('/api/projects/'+id)).status()).toBe(200)
    await deleteAction.click()
    await expect(page.getByText('删除此项目？原始记录不会被删除。',{exact:true})).toBeVisible()
    await page.getByRole('button',{name:'确定',exact:true}).click()
    await expect(projectDialog).toHaveCount(0)
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('link',{name,exact:true})).toHaveCount(0)
    expect((await request.get('/api/projects/'+id)).status()).toBe(404)
  } finally {
    await request.delete('/api/projects/'+id)
  }
})

test('Home all projects table keeps the pinned order and restores search and scroll', async ({ page, request }, testInfo) => {
  test.setTimeout(75_000)
  const slug = randomUUID().slice(0, 8)
  const ids: string[] = []
  const prefix = '验收 ' + slug
  const list = page.getByRole('dialog', { name: '全部项目', exact: true })
  const detail = page.getByRole('dialog', { name: '项目详情', exact: true })
  const search = list.getByRole('textbox', { name: '搜索项目' })
  const scroller = list.locator('.project-list-scroll')
  try {
    const create = async (index: number) => {
      const response = await request.post('/api/projects', { data: {
        name: prefix + ' ' + index, description: 'Travel ' + slug, pinned: index < 3,
      } })
      expect(response.status()).toBe(201)
      ids.push((await response.json()).project.id)
    }
    await create(0)
    await page.goto('/')
    const grid = page.getByRole('link', { name: '全部项目' })
    const homeCard = page.locator('.home-project-cards .project-capsule').filter({ hasText: prefix })
    await expect(homeCard).toHaveCount(1)
    const capsuleHeight = await homeCard.evaluate(el => (el as HTMLElement).offsetHeight)
    await grid.click()
    await expect(list).toBeVisible()
    await expect(page).toHaveURL('/')
    await expect(list.getByRole('link', { name: prefix + ' 0', exact: true })).toBeVisible()
    await expect(list).toHaveCSS('width', '840px')
    await expect(list.getByRole('columnheader')).toHaveText(['项目名称', '关联资源', '状态'])
    expect(await list.locator('tbody tr').first().evaluate(el => (el as HTMLElement).offsetHeight)).toBeLessThan(capsuleHeight)
    await expect(homeCard).toHaveCSS('min-height', '66px')
    await page.screenshot({ path: testInfo.outputPath('projects-list-single.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(list).toHaveCount(0)
    await expect(grid).toBeFocused()

    // These objects are independent. Batch setup/cleanup instead of serial HTTP round trips.
    for (let i = 1; i < 16; i += 5) await Promise.all(Array.from({ length: Math.min(5, 16 - i) }, (_, j) => create(i + j)))
    await page.goto('/')
    await expect(page.locator('.home-project-cards .project-capsule')).toHaveCount(3)
    await grid.click()
    await expect(list.locator('tbody tr')).toHaveCount(16)
    await expect(list.locator('tbody tr[data-pinned="true"]')).toHaveCount(3)
    expect(await list.locator('tbody tr').evaluateAll(rows => rows.map(row => row.getAttribute('data-pinned')))).toEqual([
      ...Array(3).fill('true'), ...Array(13).fill('false'),
    ])
    await page.screenshot({ path: testInfo.outputPath('projects-list-many.png'), animations: 'disabled' })
    await search.fill('TRAVEL ' + slug)
    await expect(list.locator('tbody tr')).toHaveCount(16)
    await search.fill('unknown')
    await expect(list.getByText('未找到项目', { exact: true })).toBeVisible()
    await search.fill(slug)
    await expect(list.locator('tbody tr')).toHaveCount(16)
    await page.screenshot({ path: testInfo.outputPath('projects-list-search.png'), animations: 'disabled' })
    const header = list.getByRole('columnheader').first()
    const headerBefore = (await header.boundingBox())!.y
    await scroller.evaluate(el => el.scrollTop = el.scrollHeight)
    expect((await header.boundingBox())!.y).toBeCloseTo(headerBefore, 0)
    const before = await scroller.evaluate(el => el.scrollTop)
    expect(before).toBeGreaterThan(0)
    const last = list.locator('tbody tr').last().getByRole('link')
    const name = await last.getAttribute('aria-label')
    await last.focus()
    await page.keyboard.press('Enter')
    await expect(list).toHaveCount(0)
    await expect(detail.getByRole('heading', { name: name!, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(detail).toHaveCount(0)
    await expect(list).toBeVisible()
    await expect(search).toHaveValue(slug)
    await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBe(before)
    await expect(list.getByRole('link', { name: name!, exact: true })).toBeFocused()
    await list.getByRole('button', { name: '新建项目' }).click()
    const editor = page.getByRole('dialog', { name: '新建项目', exact: true })
    await expect(editor).toBeVisible()
    await expect(editor).toHaveCSS('width', '480px')
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect(list).toBeVisible()
    await expect(search).toHaveValue(slug)
    await list.getByRole('button', { name: '新建项目' }).click()
    await editor.getByRole('textbox', { name: '名称', exact: true }).fill(prefix + ' new')
    await editor.getByRole('button', { name: '保存' }).click()
    await expect(editor).toHaveCount(0)
    await expect(list.getByRole('link', { name: prefix + ' new', exact: true })).toHaveCount(1)
    const created = (await (await request.get('/api/projects')).json()).projects.find((p: { name: string }) => p.name === prefix + ' new')
    ids.push(created.id)
    await expect(page).toHaveURL('/')
    await list.getByRole('link', { name: prefix + ' new', exact: true }).click()
    await expect(detail).toBeVisible()
    expect((await request.patch('/api/projects/' + ids[0], { data: {
      name: prefix + ' 0', description: 'Travel ' + slug, pinned: false,
    } })).ok()).toBe(true)
    await detail.getByRole('button', { name: '置顶', exact: true }).click()
    await expect(detail.getByRole('button', { name: '取消置顶' })).toBeVisible()
    await detail.getByRole('button', { name: '关闭项目' }).click()
    await expect(list.locator('tbody tr[data-pinned="true"]')).toHaveCount(3)
    await list.getByRole('link', { name: prefix + ' new', exact: true }).click()
    await detail.getByRole('button', { name: '删除项目' }).click()
    await page.getByRole('button', { name: '确定', exact: true }).click()
    await expect(list).toBeVisible()
    await expect(list.getByRole('link', { name: prefix + ' new', exact: true })).toHaveCount(0)
    await expect(page.locator('.home-project-cards').getByRole('link', { name: prefix + ' new', exact: true })).toHaveCount(0)
    await list.getByRole('button', { name: '关闭全部项目' }).click()
    await expect(list).toHaveCount(0)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await grid.click()
    await expect(list.locator('tbody tr')).toHaveCount(16)
    for (const [width, height] of [[1280,800],[1440,900],[1920,1080],[2560,1440]]) {
      await page.setViewportSize({ width: width!, height: height! })
      const box = await list.boundingBox()
      expect(box!.width).toBeLessThanOrEqual(840)
      expect(box!.height).toBeLessThanOrEqual(height! * .75 + 1)
      expect(box!.y).toBeGreaterThanOrEqual(0)
      expect(await scroller.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.screenshot({ path: testInfo.outputPath('projects-list-dark.png'), animations: 'disabled' })
    await page.mouse.click(5,5)
    await expect(list).toHaveCount(0)
    await expect(page).toHaveURL('/')
  } finally {
    for (let i = 0; i < ids.length; i += 5) await Promise.all(ids.slice(i, i + 5).map(id => request.delete('/api/projects/' + id)))
  }
})
