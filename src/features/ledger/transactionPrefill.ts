import type {
  LedgerTransactionDto,
  LedgerTransferFeeMode,
  LedgerTransferKind,
  LedgerTransferTransactionDto,
} from '../../../shared/ledgerProtocol'
import { deductionTotal } from '../../../shared/ledgerIncome'
import { deductionDrafts, newDeductionId, type DeductionDraft } from './incomeDeductions'
import { ledgerDecimalFromMinor } from './money'

type IncomeExpense = Extract<LedgerTransactionDto, { type: 'income' | 'expense' }>

type TransferFormAmounts = {
  readonly amount: string
  readonly transferFeeAmount: string
  readonly transferFeeMode: LedgerTransferFeeMode | null
}

type PrefillFields = {
  readonly amount: string
  readonly location: string
  readonly payee: string
  readonly note: string
}

export type LedgerTransactionPrefill = PrefillFields & (
  | { readonly type: 'income' | 'expense'; readonly deductions?: DeductionDraft[]; readonly accountId: string; readonly categoryId: string }
  | TransferFormAmounts & {
    readonly type: 'transfer'
    readonly transferKind: LedgerTransferKind
    readonly fromAccountId: string
    readonly toAccountId: string
  }
)

export function readLedgerTransferGroup(
  source: LedgerTransferTransactionDto,
  group: readonly LedgerTransactionDto[],
): { parent: LedgerTransferTransactionDto; companion: IncomeExpense } | null {
  if (!source.groupId) return null
  const members = group.filter((item) => item.groupId === source.groupId)
  if (members.length !== 2) return null
  const parent = members.find((item) => item.id === source.id)
  const companion = members.find((item) => item.id !== source.id)
  if (parent?.type !== 'transfer' || parent.deletedAt !== null
    || (parent.transferKind !== 'repayment' && parent.transferKind !== 'withdrawal')
    || (companion?.type !== 'expense' && companion?.type !== 'income')
    || companion.deletedAt !== null || companion.accountId !== parent.fromAccountId
    || (companion.type === 'income' && parent.transferKind !== 'repayment')) return null
  return { parent, companion }
}

export function ledgerTransferFormAmounts(
  parent: LedgerTransferTransactionDto,
  companion: IncomeExpense | null,
  currency: string,
): TransferFormAmounts {
  const requestedAmount = parent.transferKind === 'withdrawal' && parent.feeMode === 'deducted' && companion?.type === 'expense'
    ? parent.amountMinor + companion.amountMinor
    : parent.amountMinor
  return {
    amount: ledgerDecimalFromMinor(requestedAmount, currency),
    transferFeeAmount: companion
      ? ledgerDecimalFromMinor(companion.type === 'income' ? -companion.amountMinor : companion.amountMinor, currency)
      : '',
    transferFeeMode: parent.feeMode ?? (parent.transferKind === 'withdrawal' ? (companion ? 'extra' : 'deducted') : null),
  }
}

function textFields(transaction: IncomeExpense | LedgerTransferTransactionDto) {
  return { location: transaction.location ?? '', payee: transaction.payee, note: transaction.note }
}

export function createLedgerTransactionPrefill(
  source: LedgerTransactionDto,
  group: readonly LedgerTransactionDto[],
  currency: string,
): LedgerTransactionPrefill | null {
  if (source.deletedAt !== null || source.type === 'adjustment') return null
  if (source.type !== 'transfer') {
    if (source.groupId !== undefined) return null
    const items = source.type === 'income' ? source.deductions : undefined
    return {
      ...textFields(source),
      type: source.type,
      amount: ledgerDecimalFromMinor(source.amountMinor + deductionTotal(items ?? []), currency),
      ...(items ? { deductions: deductionDrafts(items, currency).map(row => ({ ...row, id: newDeductionId() })) } : {}),
      accountId: source.accountId,
      categoryId: source.categoryId,
    }
  }

  const linked = readLedgerTransferGroup(source, group)
  if (!linked && (source.groupId !== undefined || source.bundle || source.feeMode)) return null
  const parent = linked?.parent ?? source
  return {
    ...textFields(parent),
    ...ledgerTransferFormAmounts(parent, linked?.companion ?? null, currency),
    type: 'transfer',
    transferKind: parent.transferKind,
    fromAccountId: parent.fromAccountId,
    toAccountId: parent.toAccountId,
  }
}
