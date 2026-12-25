import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { expect, test } from './fixtures/auth'
import { NUVYN_DIARY_ACCESS_CAPABILITY_HEADER } from '../shared/technicalNamespace'

const zone = 'Asia/Shanghai'
test.use({ locale: 'zh-CN', timezoneId: zone, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Project Schedule shows two natural-height grouped panels and independent scrolling', async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const origin = { Origin: baseURL! }
  const init = await request.post('/api/diary/access/initialize', { headers: origin })
  expect(init.ok(), await init.text()).toBe(true)
  const access = await init.json()
  let capability = access.capability
  if (access.mode === 'protected') {
    const unlocked = page.waitForResponse(res => res.url().endsWith('/api/diary/access/unlock') && res.ok())
    await page.goto('/')
    await page.getByRole('region', { name: '即将发生', exact: true }).getByRole('button', { name: '解锁日程' }).click()
    await page.locator('#diary-access-password').fill('e2e-diary-access-password-strong-123')
    await page.locator('.diary-access-dialog').getByRole('button', { name: '解锁', exact: true }).click()
    capability = (await (await unlocked).json()).capability
  }
  const headers = { ...origin, 'X-Diary-Time-Zone': zone, ...(capability ? { [NUVYN_DIARY_ACCESS_CAPABILITY_HEADER]: capability } : {}) }
  const today = Temporal.Now.plainDateISO(zone)
  const date = (days: number) => today.add({ days }).toString()
  const entries = new Map<string, number>()
  const name = 'MES 计划示例'
  const created = await request.post('/api/projects', { data: { name, description: '工作项目', pinned: true } })
  expect(created.status()).toBe(201)
  const id = (await created.json()).project.id
  const project = '/api/projects/' + id
  const save = async (kind: 'todo' | 'event', fields: object) => {
    const ref = randomUUID()
    const path = '/api/diary/life/' + (kind === 'todo' ? 'tasks/' : 'events/') + ref
    const result = await request.put(path, { headers, data: { ...fields, expectedVersion: 0 } })
    expect(result.ok(), await result.text()).toBe(true)
    entries.set(path, 1)
    expect((await request.put(project + '/references/' + kind + '/' + ref, { headers })).status()).toBe(204)
    return path
  }
  const todo = (title: string, dueDate: string) => save('todo', { title, dueDate, dueTime: null, startDate: null, description: '' })
  const event = (title: string, d: string, recurring = false) => save('event', {
    title, description: '', emoji: '🎯', type: recurring ? 'anniversary' : 'milestone', startDate: d, endDate: d,
    startTime: null, endTime: null, allDay: true, dateRule: { calendar: 'gregory' },
    recurrence: recurring ? 'yearly' : 'none', showCountdown: false, isPrimary: false,
  })
  try {
    await todo('整理接口联调文档', date(5))
    await todo('OEE 报表开发', date(0))
    await todo('完善设备数据采集', date(2))
    const done = await todo('完成需求评审', date(-2))
    expect((await request.post(done + '/complete', { headers, data: { expectedVersion: 1 } })).ok()).toBe(true)
    entries.set(done, 2)
    await event('项目复盘会议', date(6))
    await event('MES 阶段验收', date(4))
    await event('系统接口评审', date(-4))
    await event('年度订阅续费', today.add({ days: 3 }).with({ year: 2000 }).toString(), true)
    const detail = await request.get(project + '/diary', { headers })
    const recurring = (await detail.json()).references.find((r: { title: string }) => r.title === '年度订阅续费')
    expect(recurring.eventSchedule).toEqual({ date: date(3), upcoming: true, time: null })
    let unavailable = true
    await page.route('**' + project + '/diary', route => unavailable
      ? route.fulfill({ status: 503, json: { code: 'unavailable' } })
      : route.continue())
    await page.goto('/')
    const dialog = page.getByRole('dialog', { name: '项目详情', exact: true })
    const card = page.getByRole('link', { name, exact: true })
    const open = async () => {
      await card.click()
      await dialog.getByRole('button', { name: /^日程/ }).click()
    }
    await open()
    const todoPanel = dialog.getByRole('region', { name: '待办事项', exact: true })
    const eventPanel = dialog.getByRole('region', { name: '事件', exact: true })
    const lists = dialog.locator('.project-schedule-list')
    await expect(todoPanel.getByRole('status')).toContainText('日程加载失败')
    await expect(todoPanel.locator('.project-count')).toHaveCount(0)
    await expect(eventPanel.locator('.project-count')).toHaveCount(0)
    unavailable = false
    await todoPanel.getByRole('button', { name: '重试' }).click()
    await expect(todoPanel.locator('.project-count')).toHaveText('4')
    await expect(eventPanel.locator('.project-count')).toHaveText('4')
    await expect(todoPanel.locator('.project-schedule-section h3')).toHaveText(['未完成', '已完成'])
    await expect(eventPanel.locator('.project-schedule-section h3')).toHaveText(['即将发生', '历史事件'])
    await expect(todoPanel.locator('.project-row-title')).toHaveText(['OEE 报表开发', '完善设备数据采集', '整理接口联调文档', '完成需求评审'])
    await expect(eventPanel.locator('.project-row-title')).toHaveText(['年度订阅续费', 'MES 阶段验收', '项目复盘会议', '系统接口评审'])
    const left = (await todoPanel.boundingBox())!, right = (await eventPanel.boundingBox())!
    expect(Math.abs(left.y - right.y)).toBeLessThan(1)
    expect(Math.abs(left.width - right.width)).toBeLessThan(1)
    expect(left.height).toBeLessThan(450)
    await expect(todoPanel.getByRole('button', { name: 'OEE 报表开发', exact: true }).locator('time')).toHaveText('今天')
    await dialog.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true }).click()
    const picker = page.getByRole('dialog', { name: '关联内容', exact: true })
    await expect(picker.getByRole('button', { name: '待办', exact: true })).toHaveAttribute('aria-pressed','true')
    await picker.getByRole('button', { name: '事件', exact: true }).click()
    await expect(picker.getByRole('button', { name: '事件', exact: true })).toHaveAttribute('aria-pressed','true')
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    await expect(picker).toHaveCount(0)
    await page.mouse.move(5,5)
    await page.screenshot({ path: testInfo.outputPath('project-schedule-light.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await open()
    await expect(todoPanel.locator('.project-count')).toHaveText('4')
    await page.screenshot({ path: testInfo.outputPath('project-schedule-dark.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    for (let i = 0; i < 16; i++) await todo('后续任务 ' + (i + 1), date(10+i))
    await open()
    await expect(todoPanel.locator('.project-row')).toHaveCount(20)
    const list = lists.first()
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
    const head = todoPanel.locator('.project-panel-heading')
    const before = await head.boundingBox()
    await list.hover()
    await page.mouse.wheel(0, 600)
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    expect(await head.boundingBox()).toEqual(before)
    expect(await lists.last().evaluate(el => el.scrollTop)).toBe(0)
    await list.focus()
    await page.keyboard.press('End')
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
    await expect(todoPanel.getByRole('button', { name: /^完成需求评审/ })).toBeInViewport()
    await page.mouse.move(5,5)
    await page.screenshot({ path: testInfo.outputPath('project-schedule-scroll.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 1280, height: 720 })
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
    await expect.poll(async () => {
      const cardBox = (await todoPanel.boundingBox())!, modalBox = (await dialog.boundingBox())!
      return cardBox.y + cardBox.height <= modalBox.y + modalBox.height - 1
    }).toBe(true)
    await list.focus()
    await page.keyboard.press('End')
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
    await expect(todoPanel.getByRole('button', { name: /^完成需求评审/ })).toBeInViewport()
    const refresh = page.waitForResponse(res => res.url().endsWith(project + '/diary') && res.ok())
    await page.clock.setFixedTime(new Date(date(1) + 'T00:01:00+08:00'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await refresh
    const yesterday = todoPanel.getByRole('button', { name: 'OEE 报表开发', exact: true }).locator('time')
    await expect(yesterday).toHaveAttribute('datetime', date(0))
    await expect(yesterday).toHaveText((date(0).slice(0, 4) === date(1).slice(0, 4) ? date(0).slice(5) : date(0)).replaceAll('-', '/'))
  } finally {
    await request.delete(project)
    for (const [path, version] of entries) await request.delete(path, { headers, data: { expectedVersion: version } })
  }
})
