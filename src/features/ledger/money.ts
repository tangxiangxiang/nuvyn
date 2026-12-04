import {
  currencyExponentFor,
  formatMinorToDecimal,
  parseDecimalToMinor,
} from '../../../shared/ledgerCurrency'

export { currencyExponentFor }

/** Parse the decimal string users understand at the UI boundary. */
export function parseLedgerMoney(value: string, currency: string): number {
  return parseDecimalToMinor(value.trim(), currency)
}

export type LedgerAmountExpressionResult =
  | { status: 'complete'; amountMinor: number; normalized: string }
  | { status: 'incomplete' }
  | { status: 'invalid' }

/**
 * Evaluate a simple + / - amount expression without passing through floating
 * point arithmetic. Each operand is parsed using the currency's minor unit,
 * and the running total is kept as a BigInt until its safe-number boundary is
 * checked.
 */
export function evaluateLedgerAmountExpression(
  expression: string,
  currency: string,
): LedgerAmountExpressionResult {
  const value = expression.trim()
  if (!value) return { status: 'incomplete' }
  if (/[^\d.+-]/.test(value) || /[+-]{2,}/.test(value) || /^[+-]/.test(value)) {
    return { status: 'invalid' }
  }
  if (/[+-]$/.test(value) || /[+-]\.$/.test(value)) {
    return { status: 'incomplete' }
  }

  const parts = value.split(/([+-])/)
  const operands = parts.filter((_, index) => index % 2 === 0)
  const operators = parts.filter((_, index) => index % 2 === 1)
  if (operands.length !== operators.length + 1 || operands.some((operand) => !operand)) {
    return { status: 'invalid' }
  }

  let total = 0n
  try {
    for (let index = 0; index < operands.length; index += 1) {
      const operand = operands[index]!
      if (operand === '.') {
        if (index === operands.length - 1) return { status: 'incomplete' }
        return { status: 'invalid' }
      }
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(operand)) {
        return { status: 'invalid' }
      }
      const normalizedOperand = operand.startsWith('.')
        ? `0${operand}`
        : operand.endsWith('.') ? operand.slice(0, -1) : operand
      const minor = parseLedgerMoney(normalizedOperand, currency)
      const signedMinor = BigInt(minor)
      if (index === 0) total = signedMinor
      else total += operators[index - 1] === '+' ? signedMinor : -signedMinor
    }
  } catch {
    return { status: 'invalid' }
  }

  if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < -BigInt(Number.MAX_SAFE_INTEGER)) {
    return { status: 'invalid' }
  }
  const amountMinor = Number(total)
  return {
    status: 'complete',
    amountMinor,
    normalized: ledgerDecimalFromMinor(amountMinor, currency),
  }
}

export function ledgerDecimalFromMinor(value: number, currency: string): string {
  return formatMinorToDecimal(value, currency)
}

/**
 * Formatting is presentation only. Financial calculations remain integer
 * minor-unit values from the server. Intl receives the exact integer portion
 * as a BigInt so a large safe minor amount never makes a lossy Number round
 * trip before it reaches the screen.
 */
export function formatLedgerMoney(
  minor: number,
  currency: string,
  locale = 'zh-CN',
): string {
  const exponent = currencyExponentFor(currency)
  if (!Number.isSafeInteger(minor)) {
    throw new RangeError('minor amount must be a safe integer')
  }

  const negative = minor < 0
  const magnitude = BigInt(negative ? -minor : minor)
  const digits = magnitude.toString()
  const padded = exponent === 0 ? digits : digits.padStart(exponent + 1, '0')
  const integerDigits = exponent === 0 ? padded : padded.slice(0, -exponent)
  const fractionDigits = exponent === 0 ? '' : padded.slice(-exponent)
  const significantFractionDigits = fractionDigits.replace(/0+$/, '')
  const decimal = negative
    ? `-${integerDigits}${significantFractionDigits ? `.${significantFractionDigits}` : ''}`
    : `${integerDigits}${significantFractionDigits ? `.${significantFractionDigits}` : ''}`

  try {
    const formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'symbol',
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    })
    const integerMagnitude = BigInt(integerDigits)
    // BigInt has no negative zero. Use -1n only to obtain the locale's
    // negative-sign/currency pattern for values such as -0.01, then replace
    // its integer token with the localized zero token.
    const patternValue = negative
      ? integerMagnitude === 0n ? -1n : -integerMagnitude
      : integerMagnitude
    const parts = formatter.formatToParts(patternValue)
    const localizedZero = integerMagnitude === 0n
      ? formatter.formatToParts(0n).find((part) => part.type === 'integer')?.value
      : undefined
    const localizedFraction = significantFractionDigits
      ? new Intl.NumberFormat(locale, {
        useGrouping: false,
        minimumIntegerDigits: significantFractionDigits.length,
        maximumFractionDigits: 0,
      }).format(BigInt(significantFractionDigits))
      : ''
    return parts.map((part) => {
      if ((part.type === 'decimal' || part.type === 'fraction') && !localizedFraction) return ''
      if (part.type === 'fraction') return localizedFraction
      if (part.type === 'integer' && localizedZero !== undefined) return localizedZero
      return part.value
    }).join('')
  } catch {
    return `${currency} ${decimal}`
  }
}

/** Format a money value rounded to whole major currency units for compact UI. */
export function formatLedgerWholeMoney(
  minor: number,
  currency: string,
  locale = 'zh-CN',
): string {
  const exponent = currencyExponentFor(currency)
  if (!Number.isSafeInteger(minor)) {
    throw new RangeError('minor amount must be a safe integer')
  }
  if (exponent === 0) return formatLedgerMoney(minor, currency, locale)

  const negative = minor < 0
  const magnitude = BigInt(negative ? -minor : minor)
  const unit = 10n ** BigInt(exponent)
  const integerMagnitude = magnitude / unit
  const roundedMagnitude = magnitude % unit * 2n >= unit
    ? integerMagnitude + 1n
    : integerMagnitude

  try {
    const formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'symbol',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    })
    // Preserve a negative sign when a small negative amount rounds to zero.
    const patternValue = negative
      ? roundedMagnitude === 0n ? -1n : -roundedMagnitude
      : roundedMagnitude
    const parts = formatter.formatToParts(patternValue)
    const localizedZero = roundedMagnitude === 0n
      ? formatter.formatToParts(0n).find((part) => part.type === 'integer')?.value
      : undefined
    return parts.map((part) => (
      part.type === 'integer' && localizedZero !== undefined ? localizedZero : part.value
    )).join('')
  } catch {
    return `${currency} ${negative ? '-' : ''}${roundedMagnitude.toString()}`
  }
}

/** Format a rounded money value with a short unit for space-constrained UI. */
export function formatLedgerCompactMoney(
  minor: number,
  currency: string,
): string {
  const exponent = currencyExponentFor(currency)
  if (!Number.isSafeInteger(minor)) {
    throw new RangeError('minor amount must be a safe integer')
  }

  const negative = minor < 0
  const magnitude = BigInt(negative ? -minor : minor)
  const unit = 10n ** BigInt(exponent)
  // Never turn a real sub-unit movement into a misleading zero. The compact
  // formatter may round whole major units, but values such as -¥0.01 remain
  // exact and retain the currency exponent.
  if (magnitude > 0n && magnitude < unit) return formatLedgerMoney(minor, currency)
  const integerMagnitude = magnitude / unit
  const roundedMagnitude = magnitude % unit * 2n >= unit
    ? integerMagnitude + 1n
    : integerMagnitude

  try {
    // en-US makes the compact threshold useful for narrow screens (1k rather
    // than waiting until 10,000 for zh-CN's first compact unit). The currency
    // still uses its narrow symbol, so CNY remains ¥1k and USD remains $1k.
    const formatter = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      notation: 'compact',
      compactDisplay: 'short',
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
    })
    // Preserve a negative sign when a small negative amount rounds to zero.
    const patternValue = negative
      ? roundedMagnitude === 0n ? -1n : -roundedMagnitude
      : roundedMagnitude
    const parts = formatter.formatToParts(patternValue)
    const localizedZero = roundedMagnitude === 0n
      ? formatter.formatToParts(0n).find((part) => part.type === 'integer')?.value
      : undefined
    return parts.map((part) => {
      if (part.type === 'integer' && localizedZero !== undefined) return localizedZero
      if (part.type === 'compact' && part.value === 'K') return 'k'
      return part.value
    }).join('')
  } catch {
    return formatLedgerWholeMoney(minor, currency)
  }
}

/** Calendar labels ordered from full precision to compact width candidates. */
export function formatLedgerCalendarAmountCandidates(
  minor: number,
  currency: string,
  locale = 'zh-CN',
): string[] {
  const exponent = currencyExponentFor(currency)
  if (!Number.isSafeInteger(minor)) throw new RangeError('minor amount must be a safe integer')

  const negative = minor < 0
  const magnitude = BigInt(negative ? -minor : minor)
  if (magnitude === 0n) return []

  const unit = 10n ** BigInt(exponent)
  if (magnitude < unit) return []

  // Round the minor-unit value to the nearest whole major unit without a
  // floating-point conversion. Applying the sign afterward makes negative
  // half values round away from zero as well.
  const rounded = (magnitude + unit / 2n) / unit
  const sign = negative ? '-' : ''
  const formatInteger = (value: bigint, useGrouping: boolean) => new Intl.NumberFormat(locale, {
    useGrouping,
    maximumFractionDigits: 0,
  }).format(value)
  const candidates = new Set<string>([
    `${sign}${formatInteger(rounded, true)}`,
    `${sign}${formatInteger(rounded, false)}`,
  ])
  const scales = [
    { value: 1_000n, suffix: 'K' },
    { value: 1_000_000n, suffix: 'M' },
    { value: 1_000_000_000n, suffix: 'B' },
  ]
  const initialScaleIndex = scales.reduce(
    (index, scale, candidateIndex) => rounded >= scale.value ? candidateIndex : index,
    0,
  )
  const decimalSeparator = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    .formatToParts(1.1)
    .find(part => part.type === 'decimal')?.value ?? '.'

  function compactAtPrecision(precision: number): string {
    const factor = 10n ** BigInt(precision)
    let scaleIndex = initialScaleIndex
    let scale = scales[scaleIndex]!
    let compact = (rounded * factor + scale.value / 2n) / scale.value

    // Promote values that round to 1,000 of the current suffix.
    while (compact >= 1_000n * factor && scaleIndex < scales.length - 1) {
      scale = scales[++scaleIndex]!
      compact = (rounded * factor + scale.value / 2n) / scale.value
    }

    const whole = compact / factor
    const rawFraction = precision
      ? (compact % factor).toString().padStart(precision, '0').replace(/0+$/, '')
      : ''
    const localizedFraction = rawFraction
      ? new Intl.NumberFormat(locale, {
        useGrouping: false,
        minimumIntegerDigits: rawFraction.length,
        maximumFractionDigits: 0,
      }).format(BigInt(rawFraction))
      : ''
    return `${sign}${formatInteger(whole, false)}${localizedFraction ? `${decimalSeparator}${localizedFraction}` : ''}${scale.suffix}`
  }

  for (const precision of [2, 1, 0]) candidates.add(compactAtPrecision(precision))

  return [...candidates]
}

export function formatLedgerSignedMoney(
  minor: number,
  currency: string,
  locale = 'zh-CN',
): string {
  if (minor === 0) return formatLedgerMoney(0, currency, locale)
  return `${minor > 0 ? '+' : '-'}${formatLedgerMoney(Math.abs(minor), currency, locale)}`
}
