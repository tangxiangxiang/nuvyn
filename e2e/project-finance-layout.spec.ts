import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { expect, test } from './fixtures/auth'
import { ensurePeriodNavigationFixtures } from './helpers/ledger-live'
import { formatLedgerMoney, formatLedgerSignedMoney } from '../src/features/ledger/money'
import type { LedgerAccountDto, LedgerTransactionDto } from '../shared/ledgerProtocol'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Project Finance shows authoritative linked totals and date-grouped scrolling transaction rows', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000)
  const { categoryId, currency, timezone } = await ensurePeriodNavigationFixtures(request)
  const today = Temporal.Now.plainDateISO(timezone)
  const slug = randomUUID().slice(0, 8)
  const name = 'MES 财务示例'
  const created = await request.post('/api/projects', { data: { name, description: '工作项目', pinned: true } })
  expect(created.status()).toBe(201)
  const id = (await created.json()).project.id
  const project = '/api/projects/' + id
  const accounts: LedgerAccountDto[] = [], transactions: LedgerTransactionDto[] = []
  const account = async (title: string) => {
    const response = await request.post('/api/ledger/accounts', { headers: { 'Idempotency-Key': randomUUID() }, data: {
      name: title + ' ' + slug, type: 'bank', nature: 'asset', openingBalanceMinor: 1_000_000,
      openingDate: today.subtract({ days: 60 }).toString(), currency, note: '',
    } })
    expect(response.status(), await response.text()).toBe(201)
    const value = await response.json() as LedgerAccountDto
    accounts.push(value)
    return value
  }
  const at = (days: number, hour: number) => today.subtract({ days }).toZonedDateTime({
    timeZone: timezone, plainTime: Temporal.PlainTime.from({ hour, minute: 15 }),
  }).epochMilliseconds
  const save = async (payee: string, fields: object, link = true) => {
    const response = await request.post('/api/ledger/transactions', { headers: { 'Idempotency-Key': randomUUID() }, data: { payee, note: '', ...fields } })
    expect(response.status(), await response.text()).toBe(201)
    const row = await response.json() as LedgerTransactionDto
    transactions.push(row)
    if (link) expect((await request.put(project + '/references/ledger/' + row.id)).status()).toBe(204)
    return row
  }
  const money = (minor: number) => formatLedgerMoney(minor, currency, 'zh-CN')
  const net = (minor: number) => formatLedgerSignedMoney(minor, currency, 'zh-CN')
  try {
    const bank = await account('项目工资卡'), wallet = await account('项目零钱')
    const incomeCategories = await (await request.get('/api/ledger/categories?kind=income')).json()
    const incomeCategory = incomeCategories.find((row: { archivedAt: number | null }) => row.archivedAt === null)
    expect(incomeCategory).toBeTruthy()
    await save('项目报销', { type: 'income', accountId: bank.id, categoryId: incomeCategory.id, amountMinor: 32000,
      grossAmountMinor: 33000, deductions: [{ id: 'tax', name: '扣款', amountMinor: 1000 }], occurredAt: at(1, 14) })
    const expense = (payee: string, amountMinor: number, days: number, hour: number, link = true) =>
      save(payee, { type: 'expense', accountId: bank.id, categoryId, amountMinor, occurredAt: at(days, hour) }, link)
    await expense('开发工具订阅', 9900, 1, 9)
    await save('项目资金划转', { type: 'transfer', transferKind: 'general', fromAccountId: bank.id, toAccountId: wallet.id, amountMinor: 100000, occurredAt: at(5, 15) })
    await expense('测试服务器', 10000, 5, 11)
    const proxy = await expense('代理工具', 1990, 10, 16)
    await expense('无关支出', 500000, 1, 8, false)
    await page.goto('/')
    const dialog = page.getByRole('dialog', { name: '项目详情', exact: true })
    const card = page.getByRole('link', { name, exact: true })
    const open = async () => {
      await card.click()
      await dialog.getByRole('button', { name: /^财务/ }).click()
    }
    await open()
    const finance = dialog.getByRole('region', { name: '财务', exact: true })
    const totals = finance.locator('.project-finance-summary dd')
    const list = finance.locator('.project-finance-list')
    const rows = finance.locator('.ledger-recent-row')
    await expect(totals).toHaveText([money(32000), money(21890), net(10110)])
    await expect(rows).toHaveCount(5)
    await expect(finance.locator('.project-finance-day')).toHaveCount(3)
    await expect(finance.locator('.ledger-recent-info strong')).toHaveText(['项目报销','开发工具订阅','项目资金划转','测试服务器','代理工具'])
    await expect(finance.locator('.ledger-recent-info small').first()).toContainText('14:15 ·')
    await expect(finance.locator('.ledger-recent-info small').first()).not.toContainText('年')
    await expect(finance.getByText('无关支出')).toHaveCount(0)
    await expect(finance.getByRole('heading', { name: '关联财务', exact: true })).toHaveCount(0)
    const add = dialog.getByRole('navigation', { name: '项目分类' }).getByRole('button', { name: '关联财务', exact: true })
    await add.click()
    const picker = page.getByRole('dialog', { name: '关联内容', exact: true })
    await expect(picker.getByRole('button', { name: '财务', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    await expect(picker).toHaveCount(0)
    await page.mouse.move(4,4)
    await page.screenshot({ path: testInfo.outputPath('project-finance-light.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await open()
    await expect(totals).toHaveText([money(32000), money(21890), net(10110)])
    await page.screenshot({ path: testInfo.outputPath('project-finance-dark.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    for (let i = 0; i < 14; i++) await expense('更多关联支出 ' + (i + 1), 100, 11+i, 12)
    await open()
    await expect(rows).toHaveCount(19)
    await expect(totals).toHaveText([money(32000), money(23290), net(8710)])
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
    const summary = finance.locator('.project-finance-summary')
    const before = await summary.boundingBox()
    const outerBefore = await dialog.locator('.project-scroll').evaluate(el => el.scrollTop)
    await list.hover()
    await page.mouse.wheel(0, 700)
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    expect(await summary.boundingBox()).toEqual(before)
    expect(await dialog.locator('.project-scroll').evaluate(el => el.scrollTop)).toBe(outerBefore)
    await list.focus()
    await page.keyboard.press('End')
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
    await expect(finance.getByRole('button', { name: '查看更多关联支出 14交易详情' })).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('project-finance-scroll.png'), animations: 'disabled' })
    await finance.getByRole('button', { name: '解除关联: 代理工具', exact: true }).focus()
    await finance.getByRole('button', { name: '解除关联: 代理工具', exact: true }).click()
    await expect(totals).toHaveText([money(32000), money(21300), net(10700)])
    expect((await request.get('/api/ledger/transactions/' + proxy.id)).ok()).toBe(true)
  } finally {
    await request.delete(project)
    for (const tx of transactions) {
      const path = '/api/ledger/transactions/' + tx.id
      const original = await request.get(path)
      if (original.ok()) await request.delete(path, { data: { expectedVersion: (await original.json()).version } })
    }
    const recycled = await (await request.get('/api/ledger/transactions/recycle-bin?limit=100')).json()
    for (const entry of recycled.entries ?? []) {
      if (transactions.some(tx => tx.id === entry.transaction.id)) {
        await request.delete('/api/ledger/transactions/' + entry.transaction.id + '/permanent', { data: {
          batchId: entry.batchId, expectedVersion: entry.transaction.version,
        } })
      }
    }
    for (const account of accounts) {
      const path = '/api/ledger/accounts/' + account.id
      const current = await request.get(path)
      if (current.ok()) await request.delete(path, { data: { expectedVersion: (await current.json()).version } })
    }
  }
})
