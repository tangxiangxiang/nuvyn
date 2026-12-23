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

/** Same rule as v86 SQL, for immutable replay receipts and pending v1 browser intents. */
export function appendLegacyLedgerLocation(note: string, location: string): string {
  if (!location) return note
  const line = '交易地点：' + location
  if (('\n' + note + '\n').includes('\n' + line + '\n')) return note
  return note + (note && !note.endsWith('\n') ? '\n' : '') + line
}
