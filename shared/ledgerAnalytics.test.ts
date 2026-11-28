import { describe, expect, it } from 'vitest'
import { ledgerCategoryShareBasisPoints, ledgerPositiveCategoryTotalMinor } from './ledgerAnalytics.js'

describe('Ledger category share arithmetic', () => {
  it('uses only positive net categories and leaves zero or negative amounts without a share', () => {
    const categories = [
      { amountMinor: 100 },
      { amountMinor: 100 },
      { amountMinor: -50 },
      { amountMinor: 0 },
    ]
    const total = ledgerPositiveCategoryTotalMinor(categories)

    expect(total).toBe(200n)
    expect(ledgerCategoryShareBasisPoints(100, total)).toBe(5_000)
    expect(ledgerCategoryShareBasisPoints(-50, total)).toBeNull()
    expect(ledgerCategoryShareBasisPoints(0, total)).toBeNull()
  })

  it('returns no share for all-negative, all-zero, zero-total and negative-total sets', () => {
    const negativeTotal = ledgerPositiveCategoryTotalMinor([{ amountMinor: -10 }, { amountMinor: -20 }])
    const zeroTotal = ledgerPositiveCategoryTotalMinor([{ amountMinor: 0 }, { amountMinor: 0 }])

    expect(negativeTotal).toBe(0n)
    expect(zeroTotal).toBe(0n)
    expect(ledgerCategoryShareBasisPoints(10, negativeTotal)).toBeNull()
    expect(ledgerCategoryShareBasisPoints(10, zeroTotal)).toBeNull()
  })

  it('keeps the share calculation exact for safe-integer amounts and currency exponents', () => {
    const maxMinor = Number.MAX_SAFE_INTEGER
    const total = ledgerPositiveCategoryTotalMinor([{ amountMinor: maxMinor }, { amountMinor: maxMinor }])

    expect(ledgerCategoryShareBasisPoints(maxMinor, total)).toBe(5_000)
    // Ratios are expressed in minor units, so the same ratio works for both
    // two-decimal currencies and zero-decimal currencies such as JPY.
    expect(ledgerCategoryShareBasisPoints(1_500, ledgerPositiveCategoryTotalMinor([
      { amountMinor: 1_500 }, { amountMinor: 1_500 },
    ]))).toBe(5_000)
    expect(ledgerCategoryShareBasisPoints(15, ledgerPositiveCategoryTotalMinor([
      { amountMinor: 15 }, { amountMinor: 15 },
    ]))).toBe(5_000)
  })
})
