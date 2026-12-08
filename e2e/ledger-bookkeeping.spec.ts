import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts, getTransactions } from './helpers/ledger-live'
import type { LedgerBookkeepingDraft } from '../shared/ledgerBookkeeping'

const description = '汽车充电预扣20元，退回5.28元'
const draft: LedgerBookkeepingDraft = {
  type: 'expense', amount: '14.72', accountId: null, categoryId: null, fromAccountId: null,
  toAccountId: null, fee: null, feeMode: null, date: null, time: null, needsDateTime: false,
  payee: '汽车充电', location: '科创路充电站', note: '充电退款',
}

for (const width of [1280, 430]) {
  test(`AI bookkeeping opens the existing form at ${width}px without writing before save`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 850 })
    const { categoryId } = await ensurePeriodNavigationFixtures(request)
    await ensureLedgerDashboardFixtures(request)
    const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
    const initial = await getTransactions(request)
    const initialMatches = initial.transactions.filter(item => item.type === 'expense' && item.amountMinor === 1472).length
    let recognizeCount = 0
    let writeCount = 0

    await page.route('**/api/ledger/bookkeeping', async route => {
      recognizeCount += 1
      expect(route.request().postDataJSON()).toEqual({ text: description })
      await route.fulfill({ json: { ...draft, accountId: account.id, categoryId } })
    })
    page.on('request', value => {
      if (value.method() === 'POST' && new URL(value.url()).pathname === '/api/ledger/transactions') writeCount++
    })

    await page.goto('/ledger')
    const button = page.getByTestId('ledger-bookkeeping-button')
    await button.click()
    const dialog = page.getByRole('dialog', { name: 'AI 记账' })
    const rect = await dialog.boundingBox()
    expect(rect).not.toBeNull()
    expect(rect!.x).toBeGreaterThanOrEqual(0)
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(width + 1)
    await dialog.getByRole('textbox', { name: '交易描述' }).fill(description)
    await dialog.getByRole('button', { name: '识别' }).click()
    const sheet = page.getByTestId('ledger-transaction-sheet')
    await expect(sheet.locator('#ledger-transaction-amount')).toHaveValue('14.72')
    await expect(sheet).toContainText(account.name)
    await expect(sheet.locator('#ledger-transaction-location')).toHaveValue('科创路充电站')
    await expect(sheet.locator('#ledger-transaction-payee')).toHaveValue('汽车充电')
    await expect(sheet.locator('#ledger-transaction-note')).toHaveValue('充电退款')
    await expect(sheet.locator('input:focus, textarea:focus')).toHaveCount(0)
    await expect(dialog).toHaveCount(0)
    await sheet.getByRole('button', { name: '关闭记账窗口' }).click()
    await expect(sheet).toHaveCount(0)
    expect(writeCount).toBe(0)
    expect((await getTransactions(request)).transactions.map(item => item.id)).toEqual(initial.transactions.map(item => item.id))

    await button.click()
    await dialog.getByRole('textbox', { name: '交易描述' }).fill(description)
    await dialog.getByRole('button', { name: '识别' }).click()
    await expect(sheet.locator('#ledger-transaction-amount')).toHaveValue('14.72')
    await sheet.getByRole('button', { name: '保存' }).click()
    await expect(sheet).toHaveCount(0)
    expect(recognizeCount).toBe(2)
    expect(writeCount).toBe(1)
    const saved = await getTransactions(request)
    expect(saved.transactions.filter(item => item.type === 'expense' && item.amountMinor === 1472)).toHaveLength(initialMatches + 1)
  })
}

test('duplicate requests, a late cancelled result, and provider failure cannot open a stale draft', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  let count = 0
  let release!: () => void
  let routeFinished!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const finished = new Promise<void>(resolve => { routeFinished = resolve })
  await page.route('**/api/ledger/bookkeeping', async route => {
    count++
    if (count === 1) {
      await pending
      await route.fulfill({ json: draft }).catch(() => {})
      routeFinished()
    } else {
      await route.fulfill({ status: 503, json: { code: 'ledger-bookkeeping-unconfigured' } })
    }
  })
  await page.goto('/ledger')
  const button = page.getByTestId('ledger-bookkeeping-button')
  await button.click()
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  await dialog.getByRole('textbox', { name: '交易描述' }).fill(description)
  const form = dialog.locator('form')
  await form.evaluate(element => {
    const submit = () => element.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }))
    submit()
    submit()
  })
  await expect.poll(() => count).toBe(1)
  await dialog.getByRole('button', { name: '关闭 AI 记账' }).click()
  release()
  await finished
  await expect(page.getByTestId('ledger-transaction-sheet')).toHaveCount(0)

  await button.click()
  await dialog.getByRole('textbox', { name: '交易描述' }).fill(description)
  await dialog.getByRole('button', { name: '识别' }).click()
  await expect(dialog.getByRole('alert')).toContainText('配置默认模型')
  await expect(dialog.getByRole('textbox', { name: '交易描述' })).toHaveValue(description)
  await dialog.getByRole('button', { name: '手动记账' }).click()
  await expect(page.getByTestId('ledger-transaction-sheet').locator('#ledger-transaction-amount')).toHaveValue('')
  expect(count).toBe(2)
})

test('an adjustment opens the same sheet and commits through the account adjustment API', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
  const target = account.currentBalanceMinor === 30000 ? 310 : 300
  await page.route('**/api/ledger/bookkeeping', route => route.fulfill({ json: {
    ...draft, type: 'adjustment', amount: String(target), accountId: account.id, note: '',
  } }))
  await page.goto('/ledger')
  await page.getByTestId('ledger-bookkeeping-button').click()
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  await dialog.getByRole('textbox', { name: '交易描述' }).fill(`把现金余额调整到${target}元`)
  await dialog.getByRole('button', { name: '识别' }).click()
  const sheet = page.getByTestId('ledger-transaction-sheet')
  await expect(sheet).toContainText('目标余额')
  await expect(sheet).toContainText('当前余额')
  const committed = page.waitForResponse(url => url.request().method() === 'POST' && url.url().endsWith('/adjust'))
  await sheet.getByRole('button', { name: '保存' }).click()
  const result = await committed
  expect(result.status()).toBe(201)
  expect(result.request().headers()['idempotency-key']).toBeTruthy()
  await expect(sheet).toHaveCount(0)
  expect((await getAccounts(request)).find(item => item.id === account.id)?.currentBalanceMinor).toBe(target * 100)
})

test('a lost adjustment response replays the same intent without a second transaction', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
  const targetMinor = account.currentBalanceMinor + 100
  const before = (await getTransactions(request)).transactions.filter(item => item.type === 'adjustment').length
  const sent: Array<{ key: string | undefined; body: unknown }> = []
  // Simulate a lost response after the real API has committed.
  await page.route('**/api/ledger/accounts/*/adjust', async route => {
    sent.push({ key: route.request().headers()['idempotency-key'], body: route.request().postDataJSON() })
    if (sent.length === 1) {
      const result = await route.fetch()
      expect(result.status()).toBe(201)
      await route.abort('failed')
    } else {
      await route.continue()
    }
  })
  await page.route('**/api/ledger/bookkeeping', route => route.fulfill({ json: {
    ...draft, type: 'adjustment', amount: (targetMinor / 100).toFixed(2), accountId: account.id, note: '',
  } }))
  await page.goto('/ledger')
  await page.getByTestId('ledger-bookkeeping-button').click()
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  await dialog.getByRole('textbox', { name: '交易描述' }).fill('调整余额至明确金额')
  await dialog.getByRole('button', { name: '识别' }).click()
  await page.getByTestId('ledger-transaction-sheet').getByRole('button', { name: '保存' }).click()
  const recovery = page.getByTestId('ledger-recovery')
  await expect(recovery).toBeVisible()
  await recovery.getByRole('button', { name: '用同一内容重试' }).click()
  await expect(recovery).toHaveCount(0)
  expect(sent).toHaveLength(2)
  expect(sent[0]!.key).toBeTruthy()
  expect(sent[1]).toEqual(sent[0])
  expect((await getAccounts(request)).find(item => item.id === account.id)?.currentBalanceMinor).toBe(targetMinor)
  expect((await getTransactions(request)).transactions.filter(item => item.type === 'adjustment')).toHaveLength(before + 1)
})

test('AI bookkeeping focuses the first missing required desktop field without opening a picker', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 850 })
  const { categoryId } = await ensurePeriodNavigationFixtures(request)
  await ensureLedgerDashboardFixtures(request)
  const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
  let current = { ...draft, accountId: account.id, categoryId }
  await page.route('**/api/ledger/bookkeeping', route => route.fulfill({ json: current }))
  await page.goto('/ledger')
  const button = page.getByTestId('ledger-bookkeeping-button')
  const sheet = page.getByTestId('ledger-transaction-sheet')
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  const cases: Array<[Partial<LedgerBookkeepingDraft>, string]> = [
    [{ amount: null, accountId: null, categoryId: null, needsDateTime: true }, '#ledger-transaction-amount'],
    [{ accountId: null, categoryId: null, needsDateTime: true }, '[role="combobox"][aria-label="账户"]'],
    [{ categoryId: null, needsDateTime: true }, '[role="combobox"][aria-label="分类"]'],
    [{ needsDateTime: true }, '[data-testid="ledger-transaction-occurred-at"]'],
    [{ type: 'transfer' }, '[role="combobox"][aria-label="转出账户"]'],
    [{ type: 'adjustment', accountId: null }, '[role="combobox"][aria-label="账户"]'],
  ]
  for (const [fields, selector] of cases) {
    current = { ...draft, accountId: account.id, categoryId, ...fields }
    await button.click()
    await dialog.getByRole('textbox', { name: '交易描述' }).fill(description)
    await dialog.getByRole('button', { name: '识别' }).click()
    await expect.poll(() => sheet.locator(selector).evaluate(control => control.contains(document.activeElement)), { message: `Expected initial focus on ${selector}` }).toBe(true)
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await sheet.getByRole('button', { name: '关闭记账窗口' }).click()
    await expect(sheet).toHaveCount(0)
  }

  await page.getByTestId('ledger-record-button').click()
  await expect(sheet.locator('#ledger-transaction-amount')).toBeFocused()
})

test('AI draft on a touch viewport does not focus missing amount or open a picker', async ({ browser, request, baseURL }) => {
  await ensureLedgerDashboardFixtures(request)
  const storageState = await request.storageState()
  const page = await browser.newPage({ viewport: { width: 430, height: 850 }, hasTouch: true, storageState, baseURL })
  try {
    await page.route('**/api/ledger/bookkeeping', route => route.fulfill({ json: { ...draft, amount: null } }))
    await page.goto('/ledger')
    await page.getByTestId('ledger-bookkeeping-button').tap()
    const dialog = page.getByRole('dialog', { name: 'AI 记账' })
    await dialog.getByRole('textbox', { name: '交易描述' }).fill(description)
    await dialog.getByRole('button', { name: '识别' }).tap()
    const sheet = page.getByTestId('ledger-transaction-sheet')
    await expect(sheet.locator('#ledger-transaction-amount')).toHaveValue('')
    await expect(sheet.locator('input:focus, textarea:focus')).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(1)
  } finally {
    await page.close()
  }
})
