import { deductionTotal } from '../../../shared/ledgerIncome'
import type { LedgerIncomeDeduction } from '../../../shared/ledgerProtocol'
import { evaluateLedgerAmountExpression, ledgerDecimalFromMinor } from './money'

export type DeductionDraft = { id: string; name: string; amount: string }

export function newDeductionId(): string {
  return crypto.getRandomValues(new Uint32Array(4)).join('-')
}

export function deductionDrafts(items: readonly LedgerIncomeDeduction[], currency: string): DeductionDraft[] {
  return items.map(({ id, name, amountMinor }) => ({ id, name, amount: ledgerDecimalFromMinor(amountMinor, currency) }))
}

export function evaluateIncome(grossAmountMinor: number, rows: readonly DeductionDraft[], currency: string) {
  const deductions: LedgerIncomeDeduction[] = []
  for (const row of rows) {
    const result = evaluateLedgerAmountExpression(row.amount, currency)
    if (result.status !== 'complete' || result.amountMinor <= 0) {
      return { error: '每项扣减金额必须大于 0。', total: null, payload: null }
    }
    deductions.push({ id: row.id, name: row.name.trim(), amountMinor: result.amountMinor })
  }
  const total = deductionTotal(deductions)
  if (!Number.isSafeInteger(total)) return { error: '扣减合计超出金额范围。', total: null, payload: null }
  const amountMinor = grossAmountMinor - total
  return {
    total,
    error: deductions.some(item => !item.name) ? '请填写扣减名称。' : amountMinor <= 0 ? '实际到账金额必须大于 0。' : '',
    payload: { grossAmountMinor, deductions, amountMinor },
  }
}
