import { ArrowDown, ArrowDownRight, ArrowRight, ArrowUp } from '@vicons/tabler'

/** The same semantic icons in Ledger and its compact read-only projections. */
export function transactionTypeIcon(type: string) {
  if (type === 'income') return ArrowUp
  if (type === 'expense') return ArrowDown
  if (type === 'repayment') return ArrowDownRight
  return ArrowRight
}
