import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures, ensurePeriodNavigationFixtures, selectOptionContaining } from './helpers/ledger-live'

for (const [width, theme] of [[1440, 'light'], [430, 'dark']] as const) {
  test(`unified transaction forms and optional transfer payees at ${width}px ${theme}`, async ({ page, request }) => {
    // Covers five forms and create/copy/edit in a single authenticated journey.
    test.setTimeout(90_000)
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(value => localStorage.setItem('nuvyn.theme', value), theme)
    await ensureLedgerDashboardFixtures(request)
    const { currency } = await ensurePeriodNavigationFixtures(request)
    const suffix = crypto.randomUUID().slice(0, 6)
    async function account(name: string, type: 'bank' | 'credit_card', nature: 'asset' | 'liability') {
      const response = await request.post('/api/ledger/accounts', {
        data: { name: name + suffix, type, nature, currency, openingDate: '2026-01-01', openingBalanceMinor: 500000, note: '' },
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      })
      expect(response.status(), await response.text()).toBe(201)
      return await response.json() as { id: string; name: string }
    }
    const from = await account('工资卡-', 'bank', 'asset')
    const to = await account('生活账户-', 'bank', 'asset')
    const debt = await account('信用卡-', 'credit_card', 'liability')
    await page.goto('/ledger')
    await page.getByTestId('ledger-record-button').click()
    const sheet = page.getByTestId('ledger-transaction-sheet')
    await expect(sheet).toBeVisible()
    const sizes: { width: number; height: number; saveY: number }[] = []
    const screenshots = process.env.LEDGER_UNIFY_SCREENSHOTS
    for (const type of ['expense', 'income', 'transfer'] as const) {
      await sheet.locator(`[data-ledger-tab="${type}"]`).click()
      await expect(sheet.locator('#ledger-transaction-location')).toHaveCount(type === 'expense' ? 1 : 0)
      if (type === 'expense') await sheet.locator('#ledger-transaction-location').fill('深圳')
      await expect(sheet.locator('.ledger-deduction-button')).toHaveCount(type === 'income' ? 1 : 0)
      await expect(sheet.locator('#ledger-transaction-payee')).toBeVisible()
      await expect(sheet.getByRole('combobox', { name: '转账类型' })).toHaveCount(type === 'transfer' ? 1 : 0)
      const grids = await sheet.locator('.ledger-form-grid').evaluateAll(rows => rows.map(row =>
        Array.from(row.children, el => {
          const { left, right } = el.getBoundingClientRect()
          return { left, right }
        })
      ))
      expect(grids).toHaveLength(2)
      expect(grids.every(row => row.length === 2)).toBe(true)
      for (const column of [0, 1]) {
        expect(Math.abs(grids[0]![column]!.left - grids[1]![column]!.left)).toBeLessThanOrEqual(1)
        expect(Math.abs(grids[0]![column]!.right - grids[1]![column]!.right)).toBeLessThanOrEqual(1)
      }
      await sheet.locator('#ledger-transaction-amount').fill('1072')
      if (type === 'transfer') {
        await selectOptionContaining(page, '转出账户', from.name)
        await selectOptionContaining(page, '转入账户', to.name)
        await expect(sheet.getByRole('combobox', { name: '转账类型' })).toContainText('普通转账')
      } else {
        await selectOptionContaining(page, '账户', from.name)
        await selectOptionContaining(page, '分类', type === 'expense' ? '餐饮' : '工资')
      }
      await sheet.locator('#ledger-transaction-payee').fill(type === 'transfer' ? '公积金提取' : type === 'income' ? '工资' : '日常消费')
      await expect.poll(async () => (await sheet.boundingBox())?.height).toBeGreaterThan(0)
      const box = (await sheet.boundingBox())!
      const save = (await sheet.getByRole('button', { name: '保存', exact: true }).boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(-1)
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1)
      sizes.push({ width: box.width, height: box.height, saveY: save.y })
      if (screenshots) await page.screenshot({ path: screenshots + '/' + theme + '-' + type + '.png', animations: 'disabled' })
    }
    if (screenshots) console.log('unified form geometry', width, theme, JSON.stringify(sizes))
    for (const box of sizes.slice(1)) {
      expect(Math.abs(box.width - sizes[0]!.width)).toBeLessThanOrEqual(1)
      expect(Math.abs(box.height - sizes[0]!.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(box.saveY - sizes[0]!.saveY)).toBeLessThanOrEqual(1)
    }
    await sheet.getByRole('button', { name: '保存', exact: true }).click()
    await expect(sheet).toHaveCount(0)
    const search = async (value: string) => {
      const response = await request.get('/api/ledger/transactions', { params: { search: value, limit: '100' } })
      expect(response.status()).toBe(200)
      return (await response.json()).transactions as Array<{ id: string; payee: string; type: string }>
    }
    const made = (await search('公积金提取')).find(row => row.type === 'transfer' && row.payee === '公积金提取' && (row as { fromAccountId?: string }).fromAccountId === from.id)!
    expect(made).toBeTruthy()
    for (const value of [from.name, to.name]) expect((await search(value)).map(row => row.id)).toContain(made.id)
    await page.getByTestId('ledger-record-button').click()
    await sheet.locator('[data-ledger-tab="transfer"]').click()
    for (const [kind, name, accountName] of [['repayment', '还款', debt.name], ['withdrawal', '提现', to.name]] as const) {
      await selectOptionContaining(page, '转账类型', name)
      await selectOptionContaining(page, '转出账户', from.name)
      await selectOptionContaining(page, '转入账户', accountName)
      await expect(page.getByRole('dialog', { name: '选择转入账户' })).toHaveCount(0)
      await sheet.locator('#ledger-transaction-amount').fill('2206')
      await sheet.locator('#ledger-transaction-payee').fill(kind === 'repayment' ? '12月房贷' : '现金提取')
      await expect(sheet.getByRole('combobox', { name: '转账类型' })).toContainText(name)
      if (screenshots) await page.screenshot({ path: screenshots + '/' + theme + '-' + kind + '.png', animations: 'disabled' })
    }
    await sheet.getByRole('button', { name: '取消', exact: true }).click()
    const oldTransfer = await (await request.get('/api/ledger/transactions/' + made.id)).json()
    const historic = await request.patch('/api/ledger/transactions/' + made.id, {
      data: { expectedVersion: oldTransfer.version, location: '历史转账地点' },
    })
    expect(historic.status(), await historic.text()).toBe(200)
    await page.goto('/ledger/transactions')
    await expect(page.getByTestId(width > 600 ? 'ledger-transaction-list' : 'ledger-compact-transaction-list')).toBeVisible()
    // Earlier specs may have filled the first page; search through the real list UI.
    await page.getByRole('textbox', { name: '搜索交易' }).fill('公积金提取')
    const row = page.getByTestId('ledger-transaction-row-' + made.id)
    await expect(row).toBeVisible()
    await expect(row.getByText('公积金提取', { exact: true })).toBeVisible()
    await expect(row.getByText(from.name + ' → ' + to.name, { exact: width > 600 })).toBeVisible()
    if (screenshots) await page.screenshot({ path: screenshots + '/' + theme + '-list.png', animations: 'disabled' })
    await row.click()
    const detail = page.getByTestId('ledger-transaction-detail-sheet')
    await detail.getByRole('button', { name: '再记一笔' }).click()
    await expect(sheet.locator('#ledger-transaction-payee')).toHaveValue('公积金提取')
    await expect(sheet.locator('#ledger-transaction-location')).toHaveCount(0)
    await sheet.getByRole('button', { name: '取消', exact: true }).click()
    await expect(sheet).toHaveCount(0)
    await row.click()
    await detail.getByRole('button', { name: '编辑交易' }).click()
    const edit = page.getByTestId('ledger-transaction-edit-form')
    await expect(edit.locator('#ledger-edit-transaction-payee')).toHaveValue('公积金提取')
    await expect(edit.locator('#ledger-edit-transaction-location')).toHaveCount(0)
    await edit.locator('#ledger-edit-transaction-payee').fill('')
    await edit.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await search(from.name)).find(value => value.id === made.id)?.payee).toBe('')
    await expect(detail.locator('.ledger-detail-row').filter({ hasText: '交易对象' }).locator('strong')).toHaveText('转账')
    expect((await (await request.get('/api/ledger/transactions/' + made.id)).json()).location).toBe('历史转账地点')

  })
}
