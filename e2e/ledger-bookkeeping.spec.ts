import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, getAccounts, getTransactions } from './helpers/ledger-live'
import type { LedgerBookkeepingDraft } from '../shared/ledgerBookkeeping'
import type { LedgerTransactionDto, LedgerTransactionPageDto } from '../shared/ledgerProtocol'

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
    const button = page.getByTestId('global-ai-trigger')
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

test('AI repayment keeps the resolved principal and requires manual entry when amounts conflict', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const { currency } = await ensurePeriodNavigationFixtures(request)
  const suffix = crypto.randomUUID()
  const createAccount = async (account: { name: string; type: 'bank' | 'credit_card'; nature: 'asset' | 'liability' }) => {
    const name = `${account.name}-${suffix}`
    const created = await request.post('/api/ledger/accounts', {
      data: { ...account, name, openingBalanceMinor: 500_000, openingDate: '2026-01-01', currency, note: '' },
      headers: { 'Idempotency-Key': `bookkeeping-repayment-${account.type}-${suffix}` },
    })
    expect(created.status(), await created.text()).toBe(201)
    return { id: (await created.json() as { id: string }).id, name }
  }
  const [bank, credit] = await Promise.all([
    createAccount({ name: '工商银行', type: 'bank', nature: 'asset' }),
    createAccount({ name: '招商银行信用卡', type: 'credit_card', nature: 'liability' }),
  ])
  const balances = async () => {
    const accounts = await getAccounts(request)
    const balanceOf = (id: string) => accounts.find(account => account.id === id)!.currentBalanceMinor
    return [balanceOf(bank.id), balanceOf(credit.id)] as const
  }
  const cases = [
    { text: '用工行还招行信用卡本金1200元、利息25元、总扣款1200元', principal: null, note: '' },
    { text: '用工行还招行信用卡本金1200元，利息25元', principal: '1200.00', principalMinor: 120_000, debitMinor: 122_500, note: '' },
    { text: '用工行还招行信用卡，利息25元，一共扣款1200元。上月出差垫付。', principal: '1175.00', principalMinor: 117_500, debitMinor: 120_000, note: '上月出差垫付' },
  ] as const
  let writeCount = 0
  page.on('request', value => {
    if (value.method() === 'POST' && new URL(value.url()).pathname === '/api/ledger/transactions') writeCount++
  })
  await page.route('**/api/ledger/bookkeeping', async route => {
    const { text } = route.request().postDataJSON()
    const current = cases.find(item => item.text === text)
    expect(current).toBeDefined()
    const repayment: LedgerBookkeepingDraft = {
      ...draft, type: 'repayment', amount: current!.principal, fee: '25.00',
      fromAccountId: bank.id, toAccountId: credit.id, payee: '不应保存的模型交易对象', note: current!.note, location: '',
    }
    await route.fulfill({ json: repayment })
  })

  await page.goto('/ledger')
  const sheet = page.getByTestId('ledger-transaction-sheet')
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  const save = sheet.getByRole('button', { name: '保存', exact: true })
  for (const current of cases) {
    const before = await balances()
    const writesBefore = writeCount
    await page.getByTestId('global-ai-trigger').click()
    await dialog.getByRole('textbox', { name: '交易描述' }).fill(current.text)
    await dialog.getByRole('button', { name: '识别' }).click()
    await expect(sheet.getByRole('combobox', { name: '转账类型' })).toContainText('还款')
    await expect(sheet.getByRole('combobox', { name: '转出账户' })).toContainText(bank.name)
    await expect(sheet.getByRole('combobox', { name: '转入账户' })).toContainText(credit.name)
    const amountInput = sheet.locator('input[name="amount"]')
    await expect(amountInput).toHaveValue(current.principal ?? '')
    await expect(sheet.locator('input[name="feeAmount"]')).toHaveValue('25.00')
    await expect(sheet.locator('input[name="payee"]')).toHaveValue('')
    await expect(sheet.locator('textarea[name="note"]')).toHaveValue(current.note)
    expect(writeCount).toBe(writesBefore)
    expect(await balances()).toEqual(before)

    if (current.principal === null) {
      await save.click()
      // The required input is blocked by native browser validation before the form submits.
      await expect(amountInput).toBeFocused()
      expect(await amountInput.evaluate(input => (input as HTMLInputElement).validity.valueMissing)).toBe(true)
      expect(writeCount).toBe(writesBefore)
      expect(await balances()).toEqual(before)
      await sheet.getByRole('button', { name: '关闭记账窗口' }).click()
    } else {
      const saved = page.waitForResponse(value =>
        value.request().method() === 'POST' && new URL(value.url()).pathname === '/api/ledger/transactions')
      await save.click()
      const result = await saved
      expect(result.status(), await result.text()).toBe(201)
      expect(result.request().postDataJSON()).toMatchObject({
        type: 'transfer', transferKind: 'repayment', fromAccountId: bank.id, toAccountId: credit.id,
        amountMinor: current.principalMinor, feeMinor: 2_500, payee: '', note: current.note,
      })
      expect(result.request().postDataJSON()).not.toHaveProperty('feeMode')
      const savedTransaction = await result.json() as LedgerTransactionDto
      expect(savedTransaction).toMatchObject({ payee: '', note: current.note })
      expect(savedTransaction.groupId).toBeTruthy()
      const group = await request.get(`/api/ledger/transactions?groupId=${savedTransaction.groupId}`)
      expect(group.status(), await group.text()).toBe(200)
      expect((await group.json() as LedgerTransactionPageDto).transactions).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'expense', amountMinor: 2_500, payee: `${credit.name}还款利息` }),
      ]))
      expect(writeCount).toBe(writesBefore + 1)
      expect(await balances()).toEqual([before[0] - current.debitMinor, before[1] - current.principalMinor])
    }
    await expect(sheet).toHaveCount(0)
  }
})

test('AI withdrawal keeps the manual fee default and requires a choice for a conflicting mode', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const { currency } = await ensurePeriodNavigationFixtures(request)
  const suffix = crypto.randomUUID()
  const createAccount = async (type: 'wallet' | 'bank', name: string, openingBalanceMinor: number) => {
    const response = await request.post('/api/ledger/accounts', {
      data: { type, name: `${name}-${suffix}`, nature: 'asset', currency, openingBalanceMinor, openingDate: '2026-01-01', note: '' },
      headers: { 'Idempotency-Key': `bookkeeping-withdrawal-${type}-${suffix}` },
    })
    expect(response.status(), await response.text()).toBe(201)
    return (await response.json() as { id: string }).id
  }
  const [wallet, bank] = await Promise.all([
    createAccount('wallet', '微信零钱', 500_000),
    createAccount('bank', '工商银行', 0),
  ])
  const text = '今天10.31 微信提现1000到工商银行，手续费10'
  let feeMode: LedgerBookkeepingDraft['feeMode'] = 'unresolved'
  let writes = 0
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/ledger/transactions') writes++
  })
  await page.route('**/api/ledger/bookkeeping', route => {
    const withdrawal: LedgerBookkeepingDraft = {
      ...draft, type: 'withdrawal', amount: '1000.00', fee: '10.00', feeMode, fromAccountId: wallet, toAccountId: bank,
      date: '2026-12-08', time: '10:31', payee: '', note: '', location: '',
    }
    return route.fulfill({ json: withdrawal })
  })

  await page.goto('/ledger')
  const sheet = page.getByTestId('ledger-transaction-sheet')
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  const recognize = async (description: string) => {
    await page.getByTestId('global-ai-trigger').click()
    await dialog.getByRole('textbox', { name: '交易描述' }).fill(description)
    await dialog.getByRole('button', { name: '识别' }).click()
    await expect(sheet.getByRole('combobox', { name: '转账类型' })).toContainText('提现')
  }
  const save = sheet.getByRole('button', { name: '保存', exact: true })
  await recognize('微信提现1000到工商银行，手续费10，到账990元，但说另扣')
  await expect(sheet.getByRole('button', { name: '选择手续费方式', exact: true })).toBeVisible()
  await expect(sheet.locator('.ledger-received-amount')).toHaveCount(0)
  await save.click()
  await expect(page.getByText('请选择手续费方式。', { exact: true })).toBeVisible()
  expect(writes).toBe(0)
  await sheet.getByRole('button', { name: '关闭记账窗口' }).click()
  await expect(sheet).toHaveCount(0)

  feeMode = null
  await recognize(text)
  await expect(sheet.getByRole('button', { name: '修改手续费方式：从提现金额中扣除' })).toBeVisible()
  await expect(sheet.locator('input[name="amount"]')).toHaveValue('1000.00')
  await expect(sheet.locator('input[name="feeAmount"]')).toHaveValue('10.00')
  await expect(sheet.getByTestId('ledger-transaction-occurred-at').locator('input')).toHaveValue('2026-12-08 10:31')
  await expect(sheet.locator('input[name="payee"]')).toHaveValue('')
  await expect(sheet.locator('textarea[name="note"]')).toHaveValue('')
  await expect(sheet.locator('.ledger-received-amount')).toContainText('990')
  expect(writes).toBe(0)

  const saved = page.waitForResponse(value =>
    value.request().method() === 'POST' && new URL(value.url()).pathname === '/api/ledger/transactions')
  await save.click()
  const result = await saved
  expect(result.status(), await result.text()).toBe(201)
  expect(result.request().postDataJSON()).toMatchObject({
    type: 'transfer', transferKind: 'withdrawal', fromAccountId: wallet, toAccountId: bank,
    amountMinor: 100_000, feeMinor: 1_000, feeMode: 'deducted', payee: '', note: '',
  })
  expect(await result.json()).toMatchObject({ amountMinor: 99_000, payee: '' })
  const accounts = await getAccounts(request)
  expect(accounts.find(account => account.id === wallet)?.currentBalanceMinor).toBe(400_000)
  expect(accounts.find(account => account.id === bank)?.currentBalanceMinor).toBe(99_000)
  expect(writes).toBe(1)
})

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
  const button = page.getByTestId('global-ai-trigger')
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
  await page.getByTestId('global-ai-trigger').click()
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
  await page.getByTestId('global-ai-trigger').click()
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  await dialog.getByRole('textbox', { name: '交易描述' }).fill('调整余额至明确金额')
  await dialog.getByRole('button', { name: '识别' }).click()
  await page.getByTestId('ledger-transaction-sheet').getByRole('button', { name: '保存' }).click()
  const recovery = page.getByTestId('ledger-recovery')
  await expect(recovery).toBeVisible()
  await expect(page.getByTestId('global-ai-trigger')).toBeDisabled()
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
  const button = page.getByTestId('global-ai-trigger')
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
    await page.getByTestId('global-ai-trigger').tap()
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

test('one toolbar entry reuses the transaction sheet on each Ledger subpage without redirecting', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  const account = (await getAccounts(request)).find(item => item.archivedAt === null)!
  const paths = ['/ledger', '/ledger/transactions', '/ledger/accounts', `/ledger/accounts/${account.id}`, '/ledger/calendar']
  const financeRequests: string[] = []
  page.on('request', value => {
    const path = new URL(value.url()).pathname
    if (/^\/api\/ai\/(?:ledger|finance|chat)/.test(path)) financeRequests.push(path)
  })
  await page.route('**/api/ledger/bookkeeping', route => route.fulfill({ json: { ...draft, accountId: account.id } }))
  for (const path of paths) {
    await page.goto(path)
    const trigger = page.getByTestId('global-ai-trigger')
    await expect(trigger).toHaveCount(1)
    await expect(page.getByTestId('ledger-bookkeeping-button')).toHaveCount(0)
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'AI 记账' })
    await expect(dialog).toBeVisible()
    await expect(page).toHaveURL(url => url.pathname === path)
    await expect(page.getByTestId('global-ai-panel')).toBeHidden()
    await expect(page.locator('.ai-finance-memory-dialog,.ai-finance-skills-dialog')).toHaveCount(0)
    await trigger.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click() })
    await expect(dialog).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await trigger.click()
    await dialog.getByRole('textbox', { name: '交易描述' }).fill(description)
    await dialog.getByRole('button', { name: '识别' }).click()
    const sheet = page.getByTestId('ledger-transaction-sheet')
    await expect(sheet).toHaveCount(1)
    await expect(sheet.locator('#ledger-transaction-amount')).toHaveValue('14.72')
    await expect(page).toHaveURL(url => url.pathname === path)
    await sheet.getByRole('button', { name: '关闭记账窗口' }).click()
    await expect(sheet).toHaveCount(0)
  }
  expect(financeRequests).toEqual([])
})

test('toolbar respects no active accounts and an open manual form', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await page.goto('/ledger')
  const trigger = page.getByTestId('global-ai-trigger')
  await expect(trigger).toBeEnabled()
  await expect(page.getByRole('link', { name: '交易记录' })).toBeVisible()
  await expect(page.getByTestId('ledger-dashboard-accounts').getByRole('link', { name: '查看全部' })).toHaveAttribute('href', '/ledger/accounts')
  await page.getByTestId('ledger-record-button').click()
  const sheet = page.getByTestId('ledger-transaction-sheet')
  await expect(sheet).toBeVisible()
  await expect(trigger).toBeDisabled()
  await sheet.getByRole('button', { name: '关闭记账窗口' }).click()
  await expect(trigger).toBeEnabled()

  await page.route('**/api/ledger/accounts?*', route => route.fulfill({ json: [] }))
  await page.route('**/api/ledger/accounts', route => route.fulfill({ json: [] }))
  await page.reload()
  await expect(page.getByTestId('ledger-no-active-account')).toBeVisible()
  await expect(trigger).toBeDisabled()
  await expect(page.getByRole('dialog', { name: 'AI 记账' })).toHaveCount(0)
})
