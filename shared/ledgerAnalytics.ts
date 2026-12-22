import type { LedgerTransactionType, LedgerTransferKind } from './ledgerProtocol'

/**
 * Statistics inclusion is an analytics concern, not an accounting concern.
 * Keep this predicate free of browser, server, and persistence dependencies so
 * every read surface agrees on which transaction rows may be excluded.
 */
export function ledgerTransactionContributesToStatistics(transaction: {
  readonly type: LedgerTransactionType
  readonly transferKind?: LedgerTransferKind | null
}): boolean {
  return transaction.type === 'income'
    || transaction.type === 'expense'
    || (transaction.type === 'transfer' && transaction.transferKind === 'repayment')
}

/** Category shares use only positive net categories as their denominator. */
export function ledgerPositiveCategoryTotalMinor(
  categories: Iterable<{ readonly amountMinor: number }>,
): bigint {
  let total = 0n
  for (const { amountMinor } of categories) {
    if (!Number.isSafeInteger(amountMinor)) throw new RangeError('category amount must be a safe integer')
    if (amountMinor > 0) total += BigInt(amountMinor)
  }
  return total
}

/** Negative and zero categories have no ordinary share; their amounts remain visible. */
export function ledgerCategoryShareBasisPoints(
  amountMinor: number,
  positiveTotalMinor: bigint,
): number | null {
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError('category amount must be a safe integer')
  if (amountMinor <= 0 || positiveTotalMinor <= 0n) return null
  const basisPoints = BigInt(amountMinor) * 10_000n / positiveTotalMinor
  return Number.isSafeInteger(Number(basisPoints)) ? Number(basisPoints) : null
}

/** The rounded whole-percent label and progress width used by Ledger cards. */
export function ledgerRoundedCategorySharePercent(amountMinor: number, positiveTotalMinor: bigint): number | null {
  if (amountMinor <= 0 || positiveTotalMinor <= 0n) return null
  const percent = (BigInt(amountMinor) * 100n + positiveTotalMinor / 2n) / positiveTotalMinor
  return Math.min(100, Math.max(0, Number(percent)))
}
