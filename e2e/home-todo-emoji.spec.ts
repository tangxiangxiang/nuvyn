import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { expect, test } from './fixtures/auth'
import { NUVYN_DIARY_ACCESS_CAPABILITY_HEADER } from '../shared/technicalNamespace'

const zone = 'Asia/Shanghai'
const life = '/api/diary/life'
const clipboard = '/emoji/plan-clipboard.svg'
const party = '/emoji/party-popper.svg'
test.use({ locale: 'zh-CN', timezoneId: zone, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Upcoming and Diary render bundled Fluent Todo and Event artwork', async ({ page, request, baseURL }) => {
  const origin = { Origin: baseURL! }
  const setup = await request.post('/api/diary/access/initialize', { headers: origin })
  expect(setup.ok(), await setup.text()).toBe(true)
  const access = await setup.json()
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
  const day = Temporal.Now.plainDateISO(zone)
  const dueDate = day.add({ days: 4 }).toString()
  const entries = new Map<string, number>()
  const save = async (path: string, data: object) => {
    const response = await request.put(life + path, { data: { ...data, expectedVersion: 0 }, headers })
    expect(response.ok(), await response.text()).toBe(true)
    entries.set(path, 1)
  }
  try {
    const event = (title: string, emoji: string, type: string, offset: number) => {
      const target = day.add({ days: offset })
      const birthday = type === 'birthday'
      const date = (birthday ? target.with({ year: 2000 }) : target).toString()
      return {
        title, emoji, type, description: '', startDate: date, endDate: date, startTime: null, endTime: null,
        dateRule: { calendar: 'gregory' }, recurrence: birthday ? 'yearly' : 'none', allDay: true, showCountdown: false, isPrimary: false,
        ...(birthday ? { birthday: { birthGregorianYear: 2000 } } : {}),
      }
    }
    await save('/events/' + randomUUID(), event('朋友', '🎂', 'birthday', 2))
    await save('/events/' + randomUUID(), event('安排周末徒步', '🎯', 'milestone', 3))
    const pending = '整理旅行清单'
    const completed = '确认出行时间'
    await save('/tasks/' + randomUUID(), { title: pending, description: '', startDate: null, dueDate, dueTime: null })
    const done = '/tasks/' + randomUUID()
    await save(done, { title: completed, description: '', startDate: null, dueDate, dueTime: null })
    const result = await request.post(life + done + '/complete', { data: { expectedVersion: 1 }, headers })
    expect(result.ok(), await result.text()).toBe(true)
    entries.set(done, 2)

    const loaded = page.waitForResponse(res => res.url().endsWith('/home-upcoming') && res.ok())
    if (access.mode === 'protected') await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    else await page.goto('/')
    await loaded
    const upcoming = page.getByRole('region', { name: '即将发生', exact: true })
    const task = upcoming.getByRole('button', { name: new RegExp(pending) })
    const birthday = upcoming.getByRole('button', { name: /朋友.*生日/ })
    const eventRow = upcoming.getByRole('button', { name: /安排周末徒步/ })
    await expect(birthday.locator('img')).toHaveAttribute('src', '/emoji/event-birthday.svg')
    await expect(eventRow.locator('img')).toHaveAttribute('src', '/emoji/event-goal.svg')
    await expect(task.locator('img')).toHaveAttribute('src', clipboard)
    await expect(upcoming.getByText(completed, { exact: true })).toHaveCount(0)
    for (const row of [birthday, eventRow, task]) {
      const img = row.locator('img')
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
      expect((await img.boundingBox())?.width).toBe(16)
      expect((await img.boundingBox())?.height).toBe(16)
    }
    const captures = process.env.NUVYN_TODO_EMOJI_SCREENSHOTS
    if (captures) await page.screenshot({ path: `${captures}/upcoming-todo-emoji.png` })

    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await task.click()
    await expect(page).toHaveURL('/diary')
    const openToggle = page.getByRole('checkbox', { name: `完成待办：${pending}`, exact: true })
    const doneToggle = page.getByRole('checkbox', { name: `恢复待办：${completed}`, exact: true })
    await expect(openToggle.locator('img')).toHaveAttribute('src', clipboard)
    await expect(doneToggle.locator('img')).toHaveAttribute('src', party)
    await expect(openToggle).toHaveAttribute('aria-checked', 'false')
    await expect(doneToggle).toHaveAttribute('aria-checked', 'true')
    const cell = page.locator(`.diary-life-calendar [data-date="${dueDate}"]`)
    await expect(cell.locator('.life-task-marker')).toHaveAttribute('src', clipboard)
    if (captures) await page.screenshot({ path: `${captures}/diary-todo-emoji.png` })

    await page.getByRole('button', { name: `编辑待办：${pending}`, exact: true }).click()
    await expect(page.locator('.diary-task-editor-heading img')).toHaveAttribute('src', clipboard)
  } finally {
    for (const [path, version] of entries) {
      const response = await request.delete(life + path, { data: { expectedVersion: version }, headers })
      expect(response.ok(), await response.text()).toBe(true)
    }
  }
})
