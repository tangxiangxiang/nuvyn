import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/auth'
import {
  createPeriodExpense,
  ensureLedgerDashboardFixtures,
  ensurePeriodNavigationFixtures,
  getAccounts,
} from './helpers/ledger-live'

const appearances = [
  { brand: 'ink', mode: 'light' },
  { brand: 'ink', mode: 'dark' },
  { brand: 'violet', mode: 'light' },
  { brand: 'violet', mode: 'dark' },
] as const

const modes = { light: /^(浅色|Light)$/, dark: /^(深色|Dark)$/ }

async function openAppearance(page: Page) {
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await expect(settings).toBeVisible()
  const categories = settings.locator('.settings-category-select')
  if (await categories.isVisible()) {
    await categories.selectOption('appearance')
  } else {
    await settings.getByRole('button', { name: /^(外观|Appearance)$/ }).click()
  }
  await expect(settings.locator('#settings-appearance-title')).toBeVisible()
  return settings
}

async function selectAppearance(page: Page, appearance: (typeof appearances)[number]) {
  const settings = await openAppearance(page)
  await page.getByTestId('appearance-display-mode').click()
  await page.locator('.n-base-select-option').filter({ hasText: modes[appearance.mode] }).click()
  await settings.getByTestId(`appearance-brand-${appearance.brand}`).click()
  await expect(page.locator('html')).toHaveAttribute('data-brand-theme', appearance.brand)
  await expect(page.locator('html')).toHaveAttribute('data-theme', appearance.mode)
  await settings.getByRole('button', { name: /^(关闭|Close)$/ }).click()
  await expect(settings).toHaveCount(0)
}

async function expectFlatPanels(page: Page, selector: string) {
  const panels = page.locator(selector)
  await expect(panels.first()).toBeVisible()
  const styles = await panels.evaluateAll(elements => elements.map(element => {
    const style = getComputedStyle(element)
    return { boxShadow: style.boxShadow, backgroundImage: style.backgroundImage }
  }))
  expect(styles.length).toBeGreaterThan(0)
  expect(styles.every(style => style.boxShadow === 'none')).toBe(true)
  expect(styles.every(style => style.backgroundImage === 'none')).toBe(true)
}

// A theme is an independent case. Keep all four routes and the reload
// assertions, without making a single test pay for sixteen route loads.
for (const appearance of appearances) {
  test(`Ledger static panels stay flat in ${appearance.brand}/${appearance.mode}`, async ({ page, request }) => {
    await ensureLedgerDashboardFixtures(request)
    const { categoryId } = await ensurePeriodNavigationFixtures(request)
    const activeAccount = (await getAccounts(request)).find(account => account.archivedAt === null)
    expect(activeAccount).toBeTruthy()
    if (!activeAccount) throw new Error('Ledger test account is unavailable')
    await createPeriodExpense(request, {
      accountId: activeAccount.id,
      categoryId,
      amountMinor: 2580,
      occurredAt: Date.now(),
      payee: `Flat panel test ${Date.now()}`,
      key: `flat-panels-${Date.now()}`,
    })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto('/ledger')

    await selectAppearance(page, appearance)
    await page.goto('/ledger')
    await expect(page.locator('html')).toHaveAttribute('data-brand-theme', appearance.brand)
    await expect(page.locator('html')).toHaveAttribute('data-theme', appearance.mode)
    await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
    await expectFlatPanels(page, '.ledger-metric-card, .ledger-dashboard-section')

    await page.goto('/ledger/accounts')
    await expect(page.locator('.ledger-account-section').first()).toBeVisible()
    await expectFlatPanels(page, '.ledger-account-section')

    await page.goto(`/ledger/accounts/${activeAccount.id}`)
    await expect(page.locator('.ledger-account-detail')).toBeVisible()
    await expectFlatPanels(page, '.ledger-detail-card')

    await page.goto('/ledger/transactions')
    await expect(page.locator('.ledger-filters')).toBeVisible()
    await expect(page.locator('.ledger-transaction-history')).toBeVisible()
    await expectFlatPanels(page, '.ledger-filters, .ledger-transaction-history')
  })
}

for (const width of [768, 430]) {
  test(`Ledger Dashboard panels stay flat at ${width}px`, async ({ page, request }) => {
    await ensureLedgerDashboardFixtures(request)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/ledger')
    await expect(page).toHaveURL(/\/ledger$/u)
    await expect(page.getByTestId('ledger-dashboard')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await expectFlatPanels(page, '.ledger-metric-card, .ledger-dashboard-section')
  })
}
