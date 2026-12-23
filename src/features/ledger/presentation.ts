import type {
  LedgerCashflowSummary,
  LedgerTransactionDto,
  LedgerTransactionType,
  LedgerTransferKind,
} from '../../../shared/ledgerProtocol'

export type LedgerTransactionPresentationKind =
  | 'income'
  | 'expense'
  | 'repayment'
  | 'transfer'
  | 'adjustment'

export function ledgerTransactionPresentationKind(
  transaction: { type: LedgerTransactionType; transferKind?: LedgerTransferKind },
): LedgerTransactionPresentationKind {
  if (transaction.type === 'transfer' && transaction.transferKind === 'repayment') return 'repayment'
  return transaction.type
}

export function ledgerTransactionDisplayMinor(transaction: LedgerTransactionDto): number {
  if (transaction.type === 'expense') return -transaction.amountMinor
  if (transaction.type === 'transfer') return transaction.bundle?.totalMinor ?? transaction.amountMinor
  return transaction.amountMinor
}

/** Cash direction in a logical account history. Atomic rows have no bundle. */
export function ledgerAccountTransactionDisplayMinor(
  transaction: LedgerTransactionDto,
  accountId: string,
): number {
  if (transaction.type !== 'transfer') return ledgerTransactionDisplayMinor(transaction)
  return transaction.fromAccountId === accountId
    ? -ledgerTransactionDisplayMinor(transaction)
    : transaction.amountMinor
}

function assertSafeMinor(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} must be a safe integer`)
}

function checkedAddMinor(left: number, right: number): number {
  assertSafeMinor(left, 'leftMinor')
  assertSafeMinor(right, 'rightMinor')
  const result = left + right
  assertSafeMinor(result, 'minor amount sum')
  return result
}

function checkedSubMinor(left: number, right: number): number {
  assertSafeMinor(left, 'leftMinor')
  assertSafeMinor(right, 'rightMinor')
  const result = left - right
  assertSafeMinor(result, 'minor amount difference')
  return result
}

export function ledgerPresentationOutflowMinor(
  summary: Pick<LedgerCashflowSummary, 'expenseMinor' | 'repaymentMinor'>,
): number {
  return checkedAddMinor(summary.expenseMinor, summary.repaymentMinor)
}

export function ledgerPresentationBalanceMinor(
  summary: Pick<LedgerCashflowSummary, 'incomeMinor' | 'expenseMinor' | 'repaymentMinor'>,
): number {
  return checkedSubMinor(summary.incomeMinor, ledgerPresentationOutflowMinor(summary))
}
