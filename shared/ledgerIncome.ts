import type { LedgerIncomeDeduction } from './ledgerProtocol.js'

export const deductionNameLimit = 120

export function isIncomeDeductions(value: unknown): value is readonly LedgerIncomeDeduction[] {
  if (!Array.isArray(value)) return false
  const ids = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 3
      || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || ids.has(item.id)
      || typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim()
      || item.name.length > deductionNameLimit
      || !Number.isSafeInteger(item.amountMinor) || item.amountMinor <= 0) return false
    ids.add(item.id)
  }
  return true
}

export function deductionTotal(deductions: readonly LedgerIncomeDeduction[]): number {
  return deductions.reduce((sum, item) => sum + item.amountMinor, 0)
}

export function validStoredIncome(net: unknown, deductions: unknown): deductions is readonly LedgerIncomeDeduction[] {
  return typeof net === 'number' && Number.isSafeInteger(net) && net > 0
    && isIncomeDeductions(deductions) && deductions.length > 0
    && Number.isSafeInteger(net + deductionTotal(deductions))
}
