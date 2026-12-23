import type { LedgerTransactionType, LedgerTransferKind } from './ledgerProtocol.js'

export function ledgerTransferName(kind?: LedgerTransferKind): string {
  return kind === 'repayment' ? '还款' : kind === 'withdrawal' ? '提现' : '转账'
}

export function ledgerTransactionName(type: LedgerTransactionType, payee: string | undefined, category = '', transferKind?: LedgerTransferKind, fallback?: string): string {
  if (type === 'adjustment') return fallback ?? '余额调整'
  if (type === 'transfer') return payee || fallback || ledgerTransferName(transferKind)
  return payee || category || fallback || (type === 'income' ? '收入' : '支出')
}

export function ledgerTransferAccountFlow(from: string, to: string): string {
  return `${from} → ${to}`
}
