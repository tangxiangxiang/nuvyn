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
    await expect(catalog.getByRole('radio')).toHaveCount(60)
    await expect(catalog.getByRole('radio', { name: '交通银行' }).locator('svg')).toBeVisible()
    await expect(catalog.getByRole('radio', { name: '中国银行' }).locator('img')).toHaveAttribute('src', '/account-icons/boc.svg')
    await expect.poll(() => catalog.locator('img').evaluateAll((images) =>
      images.every((img) => (img as HTMLImageElement).naturalWidth > 0),
    )).toBe(true)
    expect(await catalog.locator('.settings-ledger-icon-label').evaluateAll((labels) =>
      labels.filter((label) => label.scrollWidth > label.clientWidth + 1).map((label) => label.textContent),
    )).toEqual([])

    await settings.screenshot({ path: testInfo.outputPath('account-icon-settings.png'), animations: 'disabled' })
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
