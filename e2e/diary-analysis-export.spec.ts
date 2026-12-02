import { copyFile, readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { DiaryAnalysisExport } from '../shared/diaryAnalysis'
import { test, expect } from './fixtures/auth'
import { setDiaryAccessLock, unlockDiary } from './helpers/diary-life'
import { selectWorkspace } from './helpers/workspace-navigation'

const exportPath = '**/api/diary/life/analysis-export'
const modal = (page: Page) => page.getByTestId('diary-analysis-export')
const downloadButton = (page: Page) => modal(page).getByTestId('diary-analysis-download')
test.use({ locale: 'en-US', timezoneId: 'Asia/Shanghai' })

async function hoverDiary(page: Page) {
  await page.mouse.move(0, 0)
  await page.getByTestId('mobile-workspace-selector').hover()
}

async function openExport(page: Page) {
  await hoverDiary(page)
  await page.keyboard.press('e')
  await expect(modal(page)).toBeVisible()
}

test('opens with the real Diary shortcut in all views and downloads scoped UTF-8 JSON', async ({ page, request }, testInfo) => {
  const locked = await request.post('/api/diary/life/analysis-export', {
    data: { mode: 'year', categories: ['diary'] }, headers: { Origin: testInfo.project.use.baseURL! },
  })
  expect(locked.status()).toBe(423)
  await page.goto('/diary')
  await unlockDiary(page)
  await setDiaryAccessLock(page, true, 'e2e-diary-access-password-strong-123')
  await expect(page.getByRole('button', { name: '解锁日程', exact: true })).toBeVisible()
  await page.keyboard.press('e')
  await expect(modal(page)).toBeHidden()

  // Seed a synthetic record through the same capability-aware client as the UI.
  await unlockDiary(page)
  const date = '2004-02-29'
  const entries = ['完成了日记导出测试。', ' 原文保留顺序和空格。 ']
  await page.evaluate(async ({ date, entries }) => {
    const modulePath = '/src/lib/diary-life-api.ts'
    const { diaryLifeApi } = await import(modulePath) as typeof import('../src/lib/diary-life-api')
    const current = await diaryLifeApi.day(date)
    await diaryLifeApi.saveDay(date, { moodId: 'happy', entries }, current.version)
  }, { date, entries })

  const input = await page.evaluateHandle(() => {
    const el = document.createElement('input')
    el.setAttribute('aria-label', 'Shortcut test input')
    document.body.appendChild(el)
    el.focus()
    return el
  })
  await hoverDiary(page)
  await page.keyboard.press('e')
  await expect(modal(page)).toBeHidden()
  await input.evaluate(el => el.remove())
  await page.keyboard.down('e')
  await expect(modal(page)).toBeVisible()
  await page.keyboard.down('e')
  await expect(page.getByTestId('diary-analysis-export')).toHaveCount(1)
  await page.keyboard.up('e')
  await expect(modal(page).getByRole('radio', { name: 'This year' })).toBeChecked()
  for (const category of ['Diary', 'Events', 'Todo']) {
    await expect(modal(page).getByRole('checkbox', { name: category })).toBeChecked()
  }
  await page.keyboard.press('Escape')
  await expect(modal(page)).toBeHidden()

  await page.getByTestId('diary-view-mode-events').click()
  await openExport(page)
  await modal(page).getByRole('button', { name: 'Cancel' }).click()
  await page.getByTestId('diary-view-mode-tasks').click()
  await openExport(page)

  await modal(page).getByText('Custom', { exact: true }).click()
  for (const name of ['Start date', 'End date']) {
    const input = modal(page).getByRole('group', { name, exact: true }).getByRole('textbox')
    await input.fill(date)
    await input.blur()
    await expect(input).toHaveValue(date)
    await expect(input).toHaveCSS('text-decoration-line', 'none')
  }
  for (const category of ['Events', 'Todo']) await modal(page).getByText(category, { exact: true }).click()
  await expect(downloadButton(page)).toBeEnabled()
  await modal(page).screenshot({ path: testInfo.outputPath('diary-analysis-export.png'), animations: 'disabled' })
  const [file] = await Promise.all([page.waitForEvent('download'), downloadButton(page).click()])
  expect(file.suggestedFilename()).toBe(`nuvyn-diary-${date}_${date}.json`)
  const filePath = (await file.path())!
  const data: DiaryAnalysisExport = JSON.parse(await readFile(filePath, 'utf8'))
  expect(data).toMatchObject({
    version: 1,
    timezone: 'Asia/Shanghai',
    range: { mode: 'custom', start: date, end: date },
    diary: [{ date, mood: 'happy', entries }],
  })
  expect(data).not.toHaveProperty('events')
  expect(data).not.toHaveProperty('todo')
  await copyFile(filePath, testInfo.outputPath('diary-analysis-example.json'))
  await expect(modal(page)).toBeHidden()
})

test('custom range date pickers stay above the export dialog and within the viewport', async ({ page }) => {
  await page.goto('/diary')
  await unlockDiary(page)
  await openExport(page)
  await modal(page).getByText('Custom', { exact: true }).click()

  const startGroup = modal(page).getByRole('group', { name: 'Start date', exact: true })
  const input = startGroup.getByRole('textbox')
  const initialValue = await input.inputValue()
  const pickerDialog = page.getByRole('dialog', { name: 'Start date', exact: true })

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 768, height: 600 },
    { width: 390, height: 600 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(viewport)
    await startGroup.getByRole('button', { name: 'Select Start date' }).click()
    await expect(pickerDialog).toBeVisible()
    await expect(pickerDialog.getByRole('button', { name: 'Cancel' })).toBeVisible()
    await expect(pickerDialog.getByRole('button', { name: 'Confirm' })).toBeVisible()
    await expect(pickerDialog.locator('.n-date-panel-month__fast-prev')).toBeVisible()
    await expect(pickerDialog.locator('.n-date-panel-month__fast-next')).toBeVisible()

    const box = await pickerDialog.boundingBox()
    expect(box).toBeTruthy()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.y).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1)
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1)

    if (viewport.width === 1440) {
      await pickerDialog.locator('.n-date-panel-month__fast-prev').click()
      await page.keyboard.press('Escape')
      await expect(pickerDialog).toBeHidden()
      await expect(modal(page)).toBeVisible()
      await expect(input).toHaveValue(initialValue)
    } else if (viewport.width === 768) {
      await pickerDialog.locator('.n-date-panel-month__fast-prev').click()
      await pickerDialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(pickerDialog).toBeHidden()
      await expect(input).toHaveValue(initialValue)
    } else {
      await pickerDialog.getByRole('button', { name: 'Confirm' }).click()
      await expect(pickerDialog).toBeHidden()
      await expect(input).toHaveValue(initialValue)
    }
  }

  await expect(modal(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(modal(page)).toBeHidden()
})

test('custom range date picker surface follows Ink and Violet light and dark themes', async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('nuvyn.theme')) localStorage.setItem('nuvyn.theme', 'light')
    if (!localStorage.getItem('nuvyn.appearance.brand')) localStorage.setItem('nuvyn.appearance.brand', 'ink')
  })
  await page.goto('/diary')
  await unlockDiary(page)

  const combinations = [
    { brand: 'ink', mode: 'light' },
    { brand: 'ink', mode: 'dark' },
    { brand: 'violet', mode: 'light' },
    { brand: 'violet', mode: 'dark' },
  ] as const

  for (const [index, combination] of combinations.entries()) {
    if (index > 0) {
      await page.evaluate(({ brand, mode }) => {
        localStorage.setItem('nuvyn.appearance.brand', brand)
        localStorage.setItem('nuvyn.theme', mode)
      }, combination)
      await page.reload()
      await unlockDiary(page)
    }
    await expect(page.locator('html')).toHaveAttribute('data-brand-theme', combination.brand)
    await expect(page.locator('html')).toHaveAttribute('data-theme', combination.mode)

    await openExport(page)
    await modal(page).getByText('Custom', { exact: true }).click()
    await modal(page).getByRole('button', { name: 'Select Start date' }).click()
    const picker = page.getByRole('dialog', { name: 'Start date', exact: true })
    await expect(picker).toBeVisible()
    const backgroundColor = await picker.evaluate(element => getComputedStyle(element).backgroundColor)
    expect(backgroundColor).not.toBe('transparent')
    expect(backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect(modal(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal(page)).toBeHidden()
  }
})

test.describe('touch pointer', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('does not expose the hidden shortcut on a touch-only viewport', async ({ page }) => {
    await page.goto('/diary')
    await unlockDiary(page)
    expect(await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)).toBe(false)
    await hoverDiary(page)
    await page.keyboard.press('e')
    await expect(modal(page)).toBeHidden()
  })
})

test('retains selection on failure, retries once, and cancels a pending export', async ({ page }) => {
  await page.goto('/diary')
  await unlockDiary(page)
  let attempts = 0
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  await page.route(exportPath, async route => {
    attempts++
    if (attempts === 1) return route.fulfill({ status: 503, json: { code: 'diary-unavailable' } })
    const response = await route.fetch()
    await hold
    await route.fulfill({ response }).catch(() => {})
  })
  await openExport(page)
  await modal(page).getByText('This month', { exact: true }).click()
  await modal(page).getByText('Events', { exact: true }).click()
  await downloadButton(page).click()
  await expect(modal(page).getByRole('alert')).toHaveText('Export failed. Please try again.')
  await expect(modal(page).getByRole('radio', { name: 'This month' })).toBeChecked()
  await expect(modal(page).getByRole('checkbox', { name: 'Events' })).not.toBeChecked()
  const downloads: string[] = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  await downloadButton(page).click()
  await expect(downloadButton(page)).toBeDisabled()
  await expect.poll(() => attempts).toBe(2)
  await page.keyboard.press('Enter')
  await modal(page).getByRole('button', { name: 'Cancel' }).click()
  release()
  await page.unrouteAll({ behavior: 'wait' })
  await expect(modal(page)).toBeHidden()
  expect(attempts).toBe(2)
  expect(downloads).toEqual([])
})

for (const action of ['leave', 'lock', 'logout'] as const) {
  test(`a late export cannot download after ${action}`, async ({ page, baseURL }) => {
    if (action === 'logout') {
      // Use a fresh auth session so logout doesn't revoke the worker fixture.
      const login = await page.request.post('/api/auth/login', {
        headers: { Origin: baseURL! },
        data: { username: 'e2e-owner', password: 'e2e-owner-password-strong-123' },
      })
      expect(login.status()).toBe(200)
    }
    await page.goto('/ledger')
    await selectWorkspace(page, 'diary')
    await unlockDiary(page)
    let release!: () => void
    let received!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    const didReceive = new Promise<void>(resolve => { received = resolve })
    await page.route(exportPath, async route => {
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      received()
      await hold
      await route.fulfill({ response }).catch(() => {})
    })
    const downloads: string[] = []
    page.on('download', file => downloads.push(file.suggestedFilename()))
    await openExport(page)
    await downloadButton(page).click()
    await didReceive
    try {
      if (action === 'leave') {
        await page.evaluate(() => history.back())
        await expect(page).toHaveURL(/\/ledger$/)
      } else if (action === 'lock') {
        await page.evaluate(async () => {
          const path = '/src/composables/diary/useDiaryAccessSession.ts'
          const { useDiaryAccessSession } = await import(path) as typeof import('../src/composables/diary/useDiaryAccessSession')
          await useDiaryAccessSession().lock()
        })
      } else {
        await page.evaluate(async () => {
          const path = '/src/composables/useAuth.ts'
          const { useAuth } = await import(path) as typeof import('../src/composables/useAuth')
          await useAuth().logout()
        })
      }
      await expect(modal(page)).toBeHidden()
    } finally {
      release()
      await page.unrouteAll({ behavior: 'wait' })
    }
    expect(downloads).toEqual([])
  })
}
