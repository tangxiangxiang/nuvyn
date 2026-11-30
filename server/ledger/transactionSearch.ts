import { parseDecimalToMinor } from '../../shared/ledgerCurrency.js'
import type { LedgerTransaction } from './domain.js'

const typeTerms = {
  income: '收入',
  expense: '支出',
  repayment: '还款',
  withdrawal: '提现',
  general: '转账',
  adjustment: '余额调整',
} as const

export type LedgerSearchType = keyof typeof typeTerms

export function transactionSearchTypes(search: string): LedgerSearchType[] {
  if (!search) return []
  return (Object.keys(typeTerms) as LedgerSearchType[]).filter((type) => typeTerms[type].includes(search))
}

/** Rebates are stored as grouped income but have expense search semantics. */
export function transactionSearchType(row: LedgerTransaction): LedgerSearchType {
  if (row.type === 'transfer') return row.transferKind
  if (row.type === 'income' && row.groupId !== undefined) return 'expense'
  return row.type
}

const amountPattern = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/

export function transactionAmountSearchMinor(search: string | undefined, currency: string): number | undefined {
  const match = search === undefined ? null : amountPattern.exec(search)
  if (!match) return undefined
  const sign = match[1] === '-' ? '-' : ''
  const integer = match[2].replaceAll(',', '')
  const decimal = match[3] === undefined ? '' : `.${match[3]}`
  try {
    return Math.abs(parseDecimalToMinor(`${sign}${integer}${decimal}`, currency))
  } catch {
    return undefined
  }
}
