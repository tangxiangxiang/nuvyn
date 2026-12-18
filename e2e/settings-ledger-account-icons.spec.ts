import { expect, test } from './fixtures/auth'
import { ensureLedgerDashboardFixtures, getAccounts } from './helpers/ledger-live'

for (const { mode, width, height } of [
  { mode: 'light', width: 1440, height: 1000 },
  { mode: 'dark', width: 1440, height: 1000 },
  { mode: 'light', width: 430, height: 900 },
  { mode: 'dark', width: 430, height: 900 },
]) {
  test(`account icon catalog fits ${mode} at ${width}px`, async ({ page, request }, testInfo) => {
    await ensureLedgerDashboardFixtures(request)
    await page.setViewportSize({ width, height })
    await page.addInitScript((theme) => localStorage.setItem('nuvyn.theme', theme), mode)
    await page.goto('/ledger')
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode)
    await page.getByTestId('account-button').click()
    await page.getByTestId('account-settings').click()

    const settings = page.locator('.settings-modal')
    const categorySelect = settings.locator('.settings-category-select')
    if (await categorySelect.isVisible()) await categorySelect.selectOption('ledger')
    else await settings.getByRole('button', { name: '账本', exact: true }).click()
    await settings.getByRole('button', { name: /^(账户图标|Account icons)$/i }).click()
    const catalog = settings.getByRole('radiogroup', { name: '默认账户图标' })
    await expect(catalog.getByRole('radio')).toHaveCount(80)
    await expect(catalog.getByRole('radio', { name: '交通银行' }).locator('svg')).toBeVisible()
    await expect(catalog.getByRole('radio', { name: '中国银行' }).locator('svg')).toBeVisible()
    await expect(catalog.locator('img')).toHaveCount(0)
    expect(await catalog.locator('.settings-ledger-icon-label').evaluateAll((labels) =>
      labels.filter((label) => label.scrollWidth > label.clientWidth + 1).map((label) => label.textContent),
    )).toEqual([])

    await settings.screenshot({ path: testInfo.outputPath('account-icon-settings.png'), animations: 'disabled' })
    await settings.getByRole('button', { name: '编辑', exact: true }).click()
    const bank = catalog.getByRole('radio', { name: '交通银行' })
    await bank.click()
    const editor = page.getByRole('dialog', { name: '编辑图标' })
    await expect(editor.getByRole('button', { name: '恢复默认' })).toHaveCount(0)
    const iconUpload = editor.locator('input[type="file"]')
    const upload = { name: 'fixture.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path fill="#5179aa" d="M3 6h14v8H3z"/><circle fill="white" cx="7" cy="10" r="2"/></svg>',
    ) }
    await iconUpload.setInputFiles(upload)
    await expect.poll(() => editor.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await editor.getByRole('button', { name: '取消' }).click()
    await expect(bank.locator('img')).toHaveCount(0)

    await bank.click()
    if (mode === 'light' && width === 1440) {
      await iconUpload.setInputFiles({
        ...upload,
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.invalid/a.png"/></svg>'),
      })
      await expect(editor.getByRole('alert')).toContainText('不能包含外部资源')
      await expect(bank.locator('img')).toHaveCount(0)
    }
    await iconUpload.setInputFiles(upload)
    await expect(editor.locator('img')).toBeVisible()
    if (mode === 'light' && width === 1440) {
      await page.route('**/api/ledger/settings', async (route) => {
        if (route.request().method() === 'PATCH') await route.fulfill({ status: 409, json: { code: 'ledger-version-conflict' } })
        else await route.continue()
      })
      await editor.getByRole('button', { name: '保存' }).click()
      await expect(editor.getByRole('alert')).toContainText('图标未保存')
      await expect(bank.locator('img')).toHaveCount(0)
      await page.unroute('**/api/ledger/settings')
    }
    await editor.getByRole('button', { name: '保存' }).click()
    await expect(editor).toBeHidden()
    await expect(bank.locator('img')).toHaveAttribute('src', /^data:image\/svg/)
    await bank.click()
    await expect(editor.getByRole('button', { name: '恢复默认' })).toBeVisible()
    await editor.screenshot({ path: testInfo.outputPath('account-icon-editor.png'), animations: 'disabled' })
    await editor.getByRole('button', { name: '恢复默认' }).click()
    await expect(editor.locator('img')).toHaveCount(0)
    await editor.getByRole('button', { name: '保存' }).click()
    await expect(editor).toBeHidden()
    await expect(bank.locator('img')).toHaveCount(0)
    await settings.getByRole('button', { name: '完成', exact: true }).click()
    if (await catalog.evaluate((grid) => grid.scrollHeight > grid.clientHeight + 4)) {
      await catalog.getByRole('radio', { name: '养老金' }).scrollIntoViewIfNeeded()
      await settings.screenshot({ path: testInfo.outputPath('account-icon-settings-scrolled.png'), animations: 'disabled' })
    }
  })
}

test('new icon saves for a new account and can be changed without affecting other accounts', async ({ page, request }, testInfo) => {
  await ensureLedgerDashboardFixtures(request)
  const previous = await getAccounts(request)
  await page.goto('/ledger/accounts')
  await page.getByRole('button', { name: '新增账户' }).click()
  const form = page.getByTestId('ledger-account-form')
  const name = `Icon fixture ${Date.now()}`
  await form.locator('#ledger-account-name').fill(name)
  await form.getByRole('button', { name: '选择账户图标' }).click()

  const picker = page.getByRole('radiogroup', { name: '账户图标' })
  await expect(picker.getByRole('radio', { name: '钱包', exact: true })).toHaveAttribute('aria-checked', 'true')
  await picker.getByRole('radio', { name: '交通银行' }).scrollIntoViewIfNeeded()
  await page.getByRole('group', { name: '选择账户图标' }).screenshot({ path: testInfo.outputPath('account-icon-picker.png'), animations: 'disabled' })
  await picker.getByRole('radio', { name: '交通银行' }).click()
  await form.getByRole('button', { name: '创建', exact: true }).click()
  await expect(form).toBeHidden()
  const created = (await getAccounts(request)).find((account) => account.name === name)
  expect(created?.icon).toBe('custom_builtin_bocom')

  await page.goto(`/ledger/accounts/${created!.id}`)
  await page.getByRole('button', { name: '编辑账户' }).click()
  const edit = page.locator('.ledger-account-edit-modal-card')
  await edit.getByRole('button', { name: '选择账户图标' }).click()
  await expect(picker.getByRole('radio', { name: '交通银行' })).toHaveAttribute('aria-checked', 'true')
  await picker.getByRole('radio', { name: '黄金' }).click()
  await edit.getByRole('button', { name: '保存', exact: true }).click()
  await expect(edit).toBeHidden()

  const after = await getAccounts(request)
  expect(after.find((account) => account.id === created!.id)?.icon).toBe('custom_builtin_gold')
  for (const account of previous) {
    expect(after.find((item) => item.id === account.id)?.icon).toBe(account.icon)
  }
})

test('a user SVG survives reloading, archiving, and restoring in the existing recycle bin', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await page.goto('/ledger')
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await settings.getByRole('button', { name: '账本', exact: true }).click()
  await settings.getByRole('button', { name: /^(账户图标|Account icons)$/i }).click()

  // The former startup cleanup matched this name, even for legitimate uploads.
  await settings.locator('input[type="file"]').setInputFiles({
    name: '测试.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'),
  })
  const icon = settings.getByRole('radio', { name: '测试', exact: true })
  await expect(icon.locator('img')).toBeVisible()
  await icon.click()
  await expect(icon).toHaveAttribute('aria-checked', 'true')
  await icon.hover()
  await page.mouse.down()
  try {
    await expect(settings.getByRole('button', { name: '完成', exact: true })).toBeVisible()
  } finally {
    await page.mouse.up()
  }
  const editor = page.getByRole('dialog', { name: '编辑图标' })
  await expect(editor).toBeHidden()
  await expect(icon.locator('.settings-ledger-icon-delete')).toHaveCount(0)
  await icon.click()
  await expect(editor.getByText('无法移入回收站：它是新账户的默认图标。请先改用其他图标。')).toBeVisible()
  await editor.getByRole('button', { name: '取消' }).click()
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  const wallet = settings.getByRole('radio', { name: '钱包', exact: true })
  await wallet.click()
  await expect(wallet).toHaveAttribute('aria-checked', 'true')

  const ledgerSettings = await (await request.get('/api/ledger/settings')).json()
  const iconId = Object.entries(ledgerSettings.accountIcons.customIconNames).find(([, name]) => name === '测试')?.[0]
  expect(iconId).toBeTruthy()
  const created = await request.post('/api/ledger/accounts', {
    data: {
      name: '图标引用测试账户', type: 'bank', nature: 'asset', currency: ledgerSettings.baseCurrency,
      openingDate: '2026-01-01', openingBalanceMinor: 0, icon: iconId,
    },
    headers: { 'Idempotency-Key': 'ledger-account-icon-reference-fixture' },
  })
  expect(created.status(), await created.text()).toBe(201)
  const account = await created.json()
  const accountPath = `/api/ledger/accounts/${account.id}`
  const archivedAccount = await request.post(`${accountPath}/archive`, { data: { expectedVersion: account.version } })
  expect(archivedAccount.ok(), await archivedAccount.text()).toBeTruthy()

  async function reopenIconSettings() {
    await page.reload()
    await page.getByTestId('account-button').click()
    await page.getByTestId('account-settings').click()
    await settings.getByRole('button', { name: '账本', exact: true }).click()
    await settings.getByRole('button', { name: /^(账户图标|Account icons)$/i }).click()
    await expect(icon.locator('img')).toBeVisible()
    await settings.getByRole('button', { name: '编辑', exact: true }).click()
  }

  await reopenIconSettings()
  await icon.click()
  await expect(editor.getByText(/已归档账户「图标引用测试账户」/)).toBeVisible()
  await expect(icon.locator('.settings-ledger-icon-delete')).toHaveCount(0)
  const restoredAccount = await request.post(`${accountPath}/restore`, {
    data: { expectedVersion: (await archivedAccount.json()).version },
  })
  expect(restoredAccount.ok(), await restoredAccount.text()).toBeTruthy()
  const changed = await request.patch(accountPath, {
    data: { expectedVersion: (await restoredAccount.json()).version, icon: 'wallet' },
  })
  expect(changed.ok(), await changed.text()).toBeTruthy()
  await reopenIconSettings()
  await icon.locator('.settings-ledger-icon-delete').click()
  await expect(icon).toHaveCount(0)
  await settings.getByTestId('settings-ledger-account-icons-recycle-bin').click()
  const recycle = page.getByTestId('settings-ledger-account-icons-recycle-modal')
  const archived = recycle.getByRole('listitem').filter({ hasText: '测试' })
  await expect(archived.locator('img')).toBeVisible()
  await archived.getByRole('button', { name: '恢复', exact: true }).click()
  await expect(archived).toHaveCount(0)
  await recycle.getByRole('button', { name: '关闭回收站' }).click()
  await expect(icon.locator('img')).toBeVisible()
})
