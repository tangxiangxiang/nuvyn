import { expect, test, type APIRequestContext } from './fixtures/auth'
import { instantFromLocalDateTime } from '../src/features/ledger/time'

type LedgerSettings = {
  baseCurrency: string
  timezone: string
}

type LedgerAccount = {
  id: string
}

type LedgerCategory = {
  id: string
  archivedAt: number | null
}

type LedgerTransaction = {
  id: string
  payee: string
  type: 'income' | 'expense' | 'transfer' | 'adjustment'
  categoryId: string
}

type Viewport = {
  width: number
  height: number
}

async function ensureLedgerFixture(request: APIRequestContext, newerTransactions = 0, note = ''): Promise<LedgerTransaction> {
  const fixtureId = crypto.randomUUID()
  const openingDate = '2026-01-01'

  let settingsResponse = await request.get('/api/ledger/settings')
  expect(settingsResponse.status()).toBe(200)
  let settings = await settingsResponse.json() as LedgerSettings | null
  if (settings === null) {
    const initialize = await request.post('/api/ledger/settings', {
      data: { baseCurrency: 'CNY', timezone: 'Asia/Shanghai' },
      headers: { 'Idempotency-Key': `closure-settings-${fixtureId}` },
    })
    if (initialize.status() === 409) settingsResponse = await request.get('/api/ledger/settings')
    else {
      expect(initialize.status()).toBe(201)
      settingsResponse = await request.get('/api/ledger/settings')
    }
    expect(settingsResponse.status()).toBe(200)
    settings = await settingsResponse.json() as LedgerSettings
  }
  expect(settings).not.toBeNull()
  if (settings === null) throw new Error('Ledger Settings remained uninitialized after setup')

  const createAccount = await request.post('/api/ledger/accounts', {
    data: {
      name: `Closure geometry account ${fixtureId}`,
      type: 'bank',
      nature: 'asset',
      openingBalanceMinor: 0,
      openingDate,
      currency: settings.baseCurrency,
      note: '',
    },
    headers: { 'Idempotency-Key': `closure-account-${fixtureId}` },
  })
  if (createAccount.status() !== 201) {
    throw new Error(
      `Failed to create geometry fixture account: ${createAccount.status()} ${await createAccount.text()}`,
    )
  }
  const account = await createAccount.json() as LedgerAccount

  const categoriesResponse = await request.get('/api/ledger/categories?kind=expense&includeArchived=true')
  expect(categoriesResponse.status()).toBe(200)
  const categories = await categoriesResponse.json() as LedgerCategory[]
  let category = categories.find((candidate) => candidate.archivedAt === null)
  if (!category) {
    const createCategory = await request.post('/api/ledger/categories', {
      data: { kind: 'expense', name: `Closure geometry category ${fixtureId}` },
      headers: { 'Idempotency-Key': `closure-category-${fixtureId}` },
    })
    expect(createCategory.status()).toBe(201)
    category = await createCategory.json() as LedgerCategory
  }

  const createTransaction = await request.post('/api/ledger/transactions', {
    data: {
      type: 'expense',
      amountMinor: 123,
      accountId: account.id,
      categoryId: category.id,
      occurredAt: instantFromLocalDateTime(`${openingDate}T12:00`, settings.timezone),
      payee: `Closure geometry fixture ${fixtureId}`,
      note,
    },
    headers: { 'Idempotency-Key': `closure-transaction-${fixtureId}` },
  })
  if (createTransaction.status() !== 201) {
    throw new Error(
      `Failed to create geometry fixture transaction: ${createTransaction.status()} ${await createTransaction.text()}`,
    )
  }
  for (let index = 0; index < newerTransactions; index++) {
    const newer = await request.post('/api/ledger/transactions', {
      data: {
        type: 'expense',
        amountMinor: 123,
        accountId: account.id,
        categoryId: category.id,
        occurredAt: instantFromLocalDateTime(`${openingDate}T12:01`, settings.timezone) + index,
        payee: `Newer geometry fixture ${fixtureId}`,
        note: '',
      },
      headers: { 'Idempotency-Key': `closure-newer-transaction-${fixtureId}-${index}` },
    })
    expect(newer.status()).toBe(201)
  }
  return await createTransaction.json() as LedgerTransaction
}

async function assertDesktopGeometry(sheet: import('@playwright/test').Locator, viewport: Viewport): Promise<void> {
  const box = await sheet.boundingBox()
  expect(box).not.toBeNull()
  if (!box) return

  expect(box.width).toBeLessThanOrEqual(622)
  expect(box.width).toBeLessThan(viewport.width)
  expect(box.y).toBeGreaterThan(0)
  expect(Math.abs((box.y + box.height / 2) - viewport.height / 2)).toBeLessThanOrEqual(3)
  expect(Math.abs((box.x + box.width / 2) - viewport.width / 2)).toBeLessThanOrEqual(3)
}

async function assertMobileGeometry(sheet: import('@playwright/test').Locator, viewport: Viewport): Promise<void> {
  const box = await sheet.boundingBox()
  expect(box).not.toBeNull()
  if (!box) return

  expect(box.width).toBeGreaterThanOrEqual(viewport.width - 2)
  expect(box.width).toBeLessThanOrEqual(viewport.width + 1)
  expect(Math.abs(box.x)).toBeLessThanOrEqual(1)
  expect(box.height).toBeLessThanOrEqual(viewport.height + 1)
  expect(Math.abs(viewport.height - (box.y + box.height))).toBeLessThanOrEqual(2)
}

async function openCreateSheet(page: import('@playwright/test').Page, request: APIRequestContext): Promise<import('@playwright/test').Locator> {
  await ensureLedgerFixture(request)
  await page.goto('/ledger')
  await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
  await page.getByTestId('ledger-record-button').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveCount(1)
  await expect(dialog).toBeVisible()
  return dialog
}

test('Ledger create sheet keeps centered desktop geometry and one labelled dialog', async ({ page, request }) => {
  const viewport = { width: 1280, height: 800 }
  await page.setViewportSize(viewport)
  const dialog = await openCreateSheet(page, request)

  await expect(dialog).toHaveAccessibleName('记一笔支出')
  await expect(page.getByTestId('ledger-transaction-sheet')).toBeVisible()
  await expect(page.locator('#ledger-transaction-amount')).toBeFocused()
  await assertDesktopGeometry(page.getByTestId('ledger-transaction-sheet'), viewport)

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('ledger-record-button')).toBeFocused()
})

test('Ledger create sheet keeps full-width bottom-anchored mobile geometry', async ({ page, request }) => {
  const viewport = { width: 390, height: 844 }
  await page.setViewportSize(viewport)
  const dialog = await openCreateSheet(page, request)

  await expect(dialog).toHaveAccessibleName('记一笔支出')
  await assertMobileGeometry(page.getByTestId('ledger-transaction-sheet'), viewport)
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
})

test('transaction sheets share typography, controls and scroll styling', async ({ page, request }) => {
  const transaction = await ensureLedgerFixture(request, 0, `${'较长的交易备注。\n'.repeat(35)}备注末行`)
  await page.addInitScript(() => {
    localStorage.setItem('nuvyn.theme', localStorage.getItem('nuvyn.theme') ?? 'light')
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  const create = await openCreateSheet(page, request)
  const readStyle = (locator: import('@playwright/test').Locator, properties: string[]) => locator.evaluate(
    (element, keys) => keys.map((key) => getComputedStyle(element).getPropertyValue(key)),
    properties,
  )
  const titleKeys = ['font-size', 'font-weight', 'letter-spacing', 'line-height', 'color']
  const shellKeys = ['width', 'max-height', 'border-radius', 'border-color', 'background-image', 'backdrop-filter', 'scrollbar-width']
  const buttonKeys = ['height', 'font-size', 'font-weight', 'border-radius', 'padding-inline-start']
  const title = await readStyle(create.getByRole('heading', { level: 2 }), titleKeys)
  const shell = await readStyle(create, shellKeys)
  const button = await readStyle(create.getByRole('button', { name: '取消', exact: true }), buttonKeys)
  const close = await readStyle(create.getByRole('button', { name: '关闭记账窗口' }), buttonKeys)
  expect(shell.at(-1)).toBe('none')
  await create.locator('.ledger-date-time-picker-trigger').click()
  const date = page.locator('.ledger-date-time-dialog')
  const desktopActions = date.getByRole('button', { name: /^(取消|确认)$/ })
  await expect(desktopActions).toHaveCount(2)
  for (const action of await desktopActions.all()) {
    const height = await action.evaluate((element) => parseFloat(getComputedStyle(element).height))
    expect(height).toBeLessThanOrEqual(32)
  }
  await date.getByRole('button', { name: '取消', exact: true }).click()
  await expect(date).toBeHidden()
  await create.getByRole('button', { name: '取消', exact: true }).click()
  await expect(create).toBeHidden()

  await page.goto(`/ledger/transactions?search=${encodeURIComponent(transaction.payee)}`)
  const row = page.getByTestId(`ledger-transaction-row-${transaction.id}`)
  await row.click()
  const detail = page.getByTestId('ledger-transaction-detail-sheet')
  await expect(detail).toBeVisible()
  expect(await readStyle(detail.getByRole('heading', { level: 2 }), titleKeys)).toEqual(title)
  expect(await readStyle(detail, shellKeys)).toEqual(shell)
  expect(await readStyle(detail.getByRole('button', { name: '编辑交易' }), buttonKeys)).toEqual(button)
  expect(await readStyle(detail.getByRole('button', { name: '关闭交易详情' }), buttonKeys)).toEqual(close)
  await expect(detail.locator('.n-statistic-value__content')).toHaveCSS('color',
    await row.locator('.ledger-transaction-amount').evaluate((element) => getComputedStyle(element).color))
  await expect(detail.getByText(/备注末行/)).toBeAttached()
  await expect(detail.locator('.ledger-detail-content')).toBeFocused()
  await detail.hover()
  await detail.evaluate((element) => { element.scrollTop = 0 })
  await page.mouse.wheel(0, 120)
  await expect.poll(() => detail.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await detail.locator('.ledger-detail-content').press('End')
  await expect(detail.getByRole('button', { name: '删除记录' })).toBeInViewport()
  await expect(detail).toHaveCSS('scrollbar-width', 'none')
  await detail.getByRole('button', { name: '关闭交易详情' }).click()
  await expect(detail).toBeHidden()

  await page.evaluate(() => localStorage.setItem('nuvyn.theme', 'dark'))
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await row.click()
  await expect(detail.locator('.n-statistic-value__content')).toHaveCSS('color',
    await row.locator('.ledger-transaction-amount').evaluate((element) => getComputedStyle(element).color))
  await detail.getByRole('button', { name: '关闭交易详情' }).click()

  for (const width of [430, 320]) {
    const viewport = { width, height: 700 }
    await page.setViewportSize(viewport)
    const sheet = await openCreateSheet(page, request)
    await assertMobileGeometry(sheet, viewport)
    await sheet.locator('.ledger-date-time-picker-trigger').click()
    await expect(date).toBeVisible()
    const touchActions = date.getByRole('button', { name: /^(取消|确认)$/ })
    await expect(touchActions).toHaveCount(2)
    for (const action of await touchActions.all()) {
      await expect(action).toHaveCSS('min-height', '44px')
      await expect.poll(async () => (await action.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1)
    await date.getByRole('button', { name: '取消', exact: true }).click()
    await expect(date).toBeHidden()
    await sheet.getByRole('button', { name: '取消', exact: true }).click()
    await expect(sheet).toBeHidden()
  }
})

test('Ledger groups and selects frequently used categories across desktop, tablet and mobile', async ({ page, request }) => {
  const { categoryId } = await ensureLedgerFixture(request)
  await page.goto('/ledger')
  const record = page.getByTestId('ledger-record-button')
  const sheet = page.getByTestId('ledger-transaction-sheet')
  const categorySelect = sheet.getByRole('combobox', { name: '分类' })
  const categoryOption = page.locator(`[data-ledger-option="${categoryId}"]`)
  await record.click()
  await sheet.locator('input[name="amount"]').fill('12.50')
  const accountSelect = sheet.getByRole('combobox', { name: '账户' })
  await accountSelect.click()
  const accountGroup = page.getByText('资产账户', { exact: true })
  await expect(accountGroup).toBeVisible()
  const groupTypography = (label: Element) => {
    const { fontSize, fontWeight, color } = getComputedStyle(label)
    return { fontSize, fontWeight, color }
  }
  const accountGroupStyle = await accountGroup.evaluate(groupTypography)
  await page.getByRole('option').first().click()
  await categorySelect.click()
  await expect(page.getByText('最近常用', { exact: true })).toHaveCount(0)
  await categoryOption.click()
  await sheet.getByRole('button', { name: '保存', exact: true }).click()
  await expect(sheet).toBeHidden()

  for (const viewport of [{ width: 1280, height: 800 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    await page.reload()
    await record.click()
    await expect(categorySelect).toHaveText('')
    await categorySelect.click()
    for (const name of ['最近常用', '其他分类']) {
      const group = page.getByText(name, { exact: true })
      await expect(group).toBeVisible()
      expect(await group.evaluate(groupTypography)).toEqual(accountGroupStyle)
    }
    await expect(categoryOption).toHaveCount(1)
    await expect(categoryOption.locator('.ledger-category-select-icon')).toBeVisible()
    await categoryOption.click()
    await expect(categoryOption).toBeHidden()
    await expect(categorySelect.locator('.ledger-category-select-icon')).toBeVisible()
    await expect(categorySelect.locator('.ledger-category-select-label')).toHaveText(/\S/)
  }
})

test('Ledger detail sheet keeps centered desktop geometry and one labelled dialog', async ({ page, request }) => {
  const viewport = { width: 1280, height: 800 }
  await page.setViewportSize(viewport)
  const transaction = await ensureLedgerFixture(request)

  await page.goto('/ledger/transactions')
  await page.getByRole('textbox', { name: '搜索交易' }).fill(transaction.payee)
  const row = page.getByTestId(`ledger-transaction-row-${transaction.id}`)
  await expect(row).toBeVisible()
  await row.click()

  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveCount(1)
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAccessibleName('支出')
  await expect(page.getByTestId('ledger-transaction-detail-sheet')).toBeVisible()
  await expect(page.locator('.ledger-detail-content')).toBeFocused()
  await assertDesktopGeometry(page.getByTestId('ledger-transaction-detail-sheet'), viewport)

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(row).toBeFocused()
})

test('Ledger detail sheet keeps full-width bottom-anchored mobile geometry', async ({ page, request }) => {
  const viewport = { width: 390, height: 844 }
  await page.setViewportSize(viewport)
  const transaction = await ensureLedgerFixture(request, 10)

  await page.goto('/ledger/transactions')
  const row = page.getByTestId(`ledger-transaction-row-${transaction.id}`)
  await expect(page.getByTestId('ledger-compact-transaction-list').getByTestId(/^ledger-transaction-row-/)).toHaveCount(10)
  await expect(row).toHaveCount(0)
  await page.getByRole('textbox', { name: '搜索交易' }).fill(transaction.payee)
  await expect(row).toBeVisible()
  await row.click()

  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveCount(1)
  await expect(dialog).toHaveAccessibleName('支出')
  await assertMobileGeometry(page.getByTestId('ledger-transaction-detail-sheet'), viewport)
  await dialog.getByRole('button', { name: '关闭交易详情' }).click()
  await expect(dialog).toBeHidden()
})
