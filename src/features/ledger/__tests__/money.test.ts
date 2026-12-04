// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { evaluateLedgerAmountExpression, formatLedgerCalendarAmountCandidates, formatLedgerCompactMoney, formatLedgerMoney, formatLedgerSignedMoney, formatLedgerWholeMoney, parseLedgerMoney } from '../money'

describe('Ledger money presentation boundary', () => {
  it.each([
    ['CNY', '38', 3800],
    ['JPY', '38', 38],
    ['KWD', '38', 38000],
  ])('parses %s using shared currency exponent metadata', (currency, input, expected) => {
    expect(parseLedgerMoney(input, currency)).toBe(expected)
  })

  it('rejects invalid and over-precise input without floating point rounding', () => {
    expect(() => parseLedgerMoney('', 'CNY')).toThrow()
    expect(() => parseLedgerMoney('38.001', 'CNY')).toThrow()
    expect(() => parseLedgerMoney('38.0001', 'KWD')).toThrow()
    expect(() => parseLedgerMoney('1.1', 'JPY')).toThrow()
  })

  it('formats normal currency amounts without insignificant fractional zeros', () => {
    expect(formatLedgerMoney(0, 'CNY')).toBe('¥0')
    expect(formatLedgerMoney(100, 'CNY')).toBe('¥1')
    expect(formatLedgerMoney(10_000, 'CNY')).toBe('¥100')
    expect(formatLedgerMoney(100_200, 'CNY')).toBe('¥1,002')
    expect(formatLedgerMoney(120_050, 'CNY')).toBe('¥1,200.5')
    expect(formatLedgerMoney(34_766_590, 'CNY')).toBe('¥347,665.9')
    expect(formatLedgerMoney(1472, 'CNY')).toBe('¥14.72')
    expect(formatLedgerMoney(1, 'CNY')).toBe('¥0.01')
    expect(formatLedgerMoney(10, 'CNY')).toBe('¥0.1')
    expect(formatLedgerMoney(-220_600, 'CNY')).toBe('-¥2,206')
    expect(formatLedgerSignedMoney(240_000, 'CNY')).toBe('+¥2,400')
    expect(formatLedgerMoney(38, 'JPY')).toBe('JP¥38')
    expect(formatLedgerMoney(38_000, 'KWD')).toBe('KWD 38')
    expect(formatLedgerMoney(12_300, 'KWD')).toBe('KWD 12.3')
    expect(formatLedgerMoney(12_301, 'KWD')).toBe('KWD 12.301')
    expect(formatLedgerMoney(1_234_567, 'CLF')).toContain('123.4567')
  })

  it('rounds calendar labels to whole major units and hides sub-unit movements', () => {
    expect(formatLedgerCalendarAmountCandidates(240_000, 'CNY', 'en-US')[0]).toBe('2,400')
    expect(formatLedgerCalendarAmountCandidates(-12_850, 'CNY', 'en-US')[0]).toBe('-129')
    expect(formatLedgerCalendarAmountCandidates(-420_032, 'CNY', 'en-US')[0]).toBe('-4,200')
    expect(formatLedgerCalendarAmountCandidates(1_580_000, 'CNY', 'en-US')[0]).toBe('15,800')
    expect(formatLedgerCalendarAmountCandidates(12_849, 'CNY', 'en-US')[0]).toBe('128')
    expect(formatLedgerCalendarAmountCandidates(12_850, 'CNY', 'en-US')[0]).toBe('129')
    expect(formatLedgerCalendarAmountCandidates(-12_850, 'CNY', 'en-US')[0]).toBe('-129')
    expect(formatLedgerCalendarAmountCandidates(1, 'CNY', 'en-US')).toEqual([])
    expect(formatLedgerCalendarAmountCandidates(99, 'CNY', 'en-US')).toEqual([])
    expect(formatLedgerCalendarAmountCandidates(-99, 'CNY', 'en-US')).toEqual([])
    expect(formatLedgerCalendarAmountCandidates(100, 'CNY', 'en-US')[0]).toBe('1')
    expect(formatLedgerCalendarAmountCandidates(-100, 'CNY', 'en-US')[0]).toBe('-1')
    expect(formatLedgerCalendarAmountCandidates(0, 'CNY', 'en-US')).toEqual([])
    expect(formatLedgerCalendarAmountCandidates(38, 'JPY', 'en-US')[0]).toBe('38')
    expect(formatLedgerCalendarAmountCandidates(499, 'KWD', 'en-US')).toEqual([])
    expect(formatLedgerCalendarAmountCandidates(500, 'KWD', 'en-US')).toEqual([])
    expect(formatLedgerCalendarAmountCandidates(999, 'KWD', 'en-US')).toEqual([])
    expect(formatLedgerCalendarAmountCandidates(-999, 'KWD', 'en-US')).toEqual([])
    expect(formatLedgerCalendarAmountCandidates(1_000, 'KWD', 'en-US')[0]).toBe('1')
    expect(formatLedgerCalendarAmountCandidates(-1_000, 'KWD', 'en-US')[0]).toBe('-1')
    expect(formatLedgerCalendarAmountCandidates(1_500, 'KWD', 'en-US')[0]).toBe('2')
    expect(() => formatLedgerCalendarAmountCandidates(Number.MAX_SAFE_INTEGER + 1, 'CNY')).toThrow(RangeError)
  })

  it('offers ungrouped then K/M/B candidates with up to two useful decimals', () => {
    const medium = formatLedgerCalendarAmountCandidates(1_580_000, 'CNY', 'en-US')
    expect(medium.slice(0, 2)).toEqual(['15,800', '15800'])
    expect(medium).toContain('15.8K')
    expect(medium).toContain('16K')
    expect(formatLedgerCalendarAmountCandidates(128_000, 'CNY', 'en-US')).toContain('1.28K')
    expect(formatLedgerCalendarAmountCandidates(420_000, 'CNY', 'en-US')).toContain('4.2K')
    expect(formatLedgerCalendarAmountCandidates(10_000_000, 'CNY', 'en-US')).toContain('100K')
    expect(formatLedgerCalendarAmountCandidates(125_000_000, 'CNY', 'en-US')).toContain('1.25M')
    expect(formatLedgerCalendarAmountCandidates(12_800_000, 'CNY', 'en-US')).toContain('128K')
    expect(formatLedgerCalendarAmountCandidates(50_000, 'CNY', 'en-US')).toContain('0.5K')
    expect(formatLedgerCalendarAmountCandidates(-61_200, 'CNY', 'en-US')).toContain('-0.61K')
    expect(formatLedgerCalendarAmountCandidates(Number.MAX_SAFE_INTEGER, 'CNY', 'en-US')
      .some(candidate => candidate.endsWith('B'))).toBe(true)
    expect(medium.every(candidate => !/[kmbt]/.test(candidate))).toBe(true)
    expect(medium.every(candidate => !/\.(?:\d{3,})[KMB]$/.test(candidate))).toBe(true)
  })

  it('rounds compact money values to whole major units', () => {
    expect(formatLedgerWholeMoney(12_649, 'CNY')).toBe('¥126')
    expect(formatLedgerWholeMoney(12_650, 'CNY')).toBe('¥127')
    expect(formatLedgerWholeMoney(-1, 'CNY')).toBe('-¥0')
  })

  it('uses short units when a rounded amount would be wide', () => {
    expect(formatLedgerCompactMoney(12_650, 'CNY')).toBe('¥127')
    expect(formatLedgerCompactMoney(126_500, 'CNY')).toBe('¥1.3k')
    expect(formatLedgerCompactMoney(28_426_688, 'CNY')).toBe('¥284.3k')
  })

  it.each([
    ['CNY', 1, '¥0.01'],
    ['CNY', -1, '-¥0.01'],
    ['CNY', 49, '¥0.49'],
    ['CNY', -49, '-¥0.49'],
    ['USD', 1, 'US$0.01'],
    ['KWD', -49, '-KWD 0.049'],
  ])('keeps non-zero sub-unit amounts exact for %s', (currency, minor, expected) => {
    expect(formatLedgerCompactMoney(minor, currency)).toBe(expected)
  })

  it('keeps zero-decimal currencies free of invented fractions', () => {
    expect(formatLedgerCompactMoney(1, 'JPY')).toBe('¥1')
  })

  it('preserves every digit for large safe minor amounts without decimal Number conversion', () => {
    const maxSafeMinor = Number.MAX_SAFE_INTEGER
    const digitsOnly = (value: string): string => value.replace(/[^\d.]/g, '')

    expect(digitsOnly(formatLedgerMoney(maxSafeMinor, 'CNY', 'en-US'))).toBe('90071992547409.91')
    expect(digitsOnly(formatLedgerMoney(maxSafeMinor, 'JPY', 'en-US'))).toBe('9007199254740991')
    expect(digitsOnly(formatLedgerMoney(maxSafeMinor, 'KWD', 'en-US'))).toBe('9007199254740.991')
  })

  it('keeps editing decimals fixed and independent from display formatting', () => {
    expect(parseLedgerMoney('38.00', 'CNY')).toBe(3800)
    expect(evaluateLedgerAmountExpression('12.5+3.2', 'CNY')).toMatchObject({
      amountMinor: 1570,
      normalized: '15.70',
    })
  })
})

describe('Ledger amount expressions', () => {
  it.each([
    ['20-5.28', 'CNY', 1472, '14.72'],
    ['12.5+3.2', 'CNY', 1570, '15.70'],
    ['100-20-5', 'CNY', 7500, '75.00'],
    ['10+5-2.5', 'CNY', 1250, '12.50'],
    ['1.005+0.001', 'KWD', 1006, '1.006'],
    ['100-20', 'JPY', 80, '80'],
    ['.5+1.', 'CNY', 150, '1.50'],
  ])('evaluates %s exactly in %s minor units', (expression, currency, amountMinor, normalized) => {
    expect(evaluateLedgerAmountExpression(expression, currency)).toEqual({
      status: 'complete',
      amountMinor,
      normalized,
    })
  })

  it.each(['', '20-', '20+.', '20-.'])('keeps incomplete input editable: %s', (expression) => {
    expect(evaluateLedgerAmountExpression(expression, 'CNY')).toEqual({ status: 'incomplete' })
  })

  it.each(['1.234', '1++2', '1--2', '1+-2', '2*3', '3/2', '(1+2)', '1  +2'])('rejects unsupported or malformed input: %s', (expression) => {
    expect(evaluateLedgerAmountExpression(expression, 'CNY')).toEqual({ status: 'invalid' })
  })

  it('returns complete negative and zero results for the form to reject as transaction amounts', () => {
    expect(evaluateLedgerAmountExpression('5-20', 'CNY')).toMatchObject({ status: 'complete', amountMinor: -1500 })
    expect(evaluateLedgerAmountExpression('20-20', 'CNY')).toMatchObject({ status: 'complete', amountMinor: 0 })
  })

  it('rejects results that exceed the safe minor-unit range', () => {
    expect(evaluateLedgerAmountExpression('90071992547409.91+0.01', 'CNY')).toEqual({ status: 'invalid' })
  })
})
