import { expect, test, type Page } from '@playwright/test'
import { instantFromLocalDateTime, localDateTimeInputFromInstant } from '../src/features/ledger/time'

const temporalMatrix = [
  { browserTimezone: 'UTC', ledgerTimezone: 'UTC', value: '2026-01-01T00:30' },
  { browserTimezone: 'UTC', ledgerTimezone: 'Asia/Shanghai', value: '2026-03-08T02:30' },
  { browserTimezone: 'America/New_York', ledgerTimezone: 'Asia/Shanghai', value: '2026-03-08T02:30' },
  { browserTimezone: 'Asia/Shanghai', ledgerTimezone: 'America/New_York', value: '2026-03-08T03:30' },
]
const dstLedgerTimezone = 'America/New_York'

async function assertWallClock(page: Page, value: string): Promise<void> {
  await expect(page.getByTestId('ledger-temporal-date-only').locator('input')).toHaveValue(value.slice(0, 10))
  await expect(page.getByTestId('ledger-temporal-date-only-model')).toHaveText(value.slice(0, 10))
  await expect(page.getByTestId('ledger-temporal').locator('input')).toHaveValue(value.replace('T', ' '))
  await expect(page.getByTestId('ledger-temporal-model')).toHaveText(value)
  await page.getByTestId('ledger-temporal-validate').click()
}

async function assertTemporalBridge(page: Page, value: string, ledgerTimezone: string, roundTrip: string): Promise<void> {
  await assertWallClock(page, value)
  await expect(page.getByTestId('ledger-temporal-error')).toHaveCount(0)
  await expect(page.getByTestId('ledger-temporal-instant')).toHaveText(String(instantFromLocalDateTime(value, ledgerTimezone)))
  await expect(page.getByTestId('ledger-temporal-roundtrip')).toHaveText(roundTrip)
}

test('Ledger date and wall-clock controls stay stable across the browser/Ledger timezone matrix', async ({ browser }) => {
  for (const { browserTimezone, ledgerTimezone, value } of temporalMatrix) {
    const context = await browser.newContext({ timezoneId: browserTimezone, viewport: { width: 900, height: 700 } })
    try {
      const page = await context.newPage()
      const roundTrip = localDateTimeInputFromInstant(instantFromLocalDateTime(value, ledgerTimezone), ledgerTimezone)
      await page.goto(`/e2e/ledger-temporal/?timezone=${encodeURIComponent(ledgerTimezone)}&value=${encodeURIComponent(value)}&date=${encodeURIComponent(value.slice(0, 10))}`)
      await assertTemporalBridge(page, value, ledgerTimezone, roundTrip)
    } finally { await context.close() }
  }
})

test('Ledger browser bridge rejects new DST gaps and overlaps without changing wall-clock input', async ({ browser }) => {
  const context = await browser.newContext({ timezoneId: 'Asia/Shanghai', viewport: { width: 900, height: 700 } })
  try {
    const page = await context.newPage()
    for (const value of ['2026-03-08T02:30', '2026-11-01T01:30']) {
      await page.goto(`/e2e/ledger-temporal/?timezone=${encodeURIComponent(dstLedgerTimezone)}&value=${value}`)
      await assertWallClock(page, value)
      await expect(page.getByTestId('ledger-temporal-error')).toHaveText('invalid')
      await expect(page.getByTestId('ledger-temporal-instant')).toBeEmpty()
      await expect(page.getByTestId('ledger-temporal-roundtrip')).toBeEmpty()
      await expect(page.getByTestId('ledger-temporal-model')).toHaveText(value)
    }
    // The two existing instants in an overlap are both legitimate edited
    // records, and must retain their exact original UTC precision.
    for (const original of [1793511045678, 1793514645678]) {
      const value = '2026-11-01T01:30'
      await page.goto(`/e2e/ledger-temporal/?timezone=${encodeURIComponent(dstLedgerTimezone)}&value=${value}&original=${original}`)
      await assertWallClock(page, value)
      await expect(page.getByTestId('ledger-temporal-error')).toHaveCount(0)
      await expect(page.getByTestId('ledger-temporal-instant')).toHaveText(String(original))
      await expect(page.getByTestId('ledger-temporal-roundtrip')).toHaveText(value)
    }
  } finally { await context.close() }
})
