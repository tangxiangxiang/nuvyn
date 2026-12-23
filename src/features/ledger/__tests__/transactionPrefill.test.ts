import { describe, expect, it } from 'vitest'
import type { LedgerExpenseTransactionDto, LedgerTransferTransactionDto } from '../../../../shared/ledgerProtocol'
import { createLedgerTransactionPrefill } from '../transactionPrefill'

const expense: LedgerExpenseTransactionDto = {
  type: 'expense', amountMinor: 3800, accountId: 'bank', categoryId: 'food',
  id: 'source', excludedFromStatistics: true, occurredAt: 1, createdAt: 2, updatedAt: 3,
  deletedAt: null, version: 4, location: '上海', payee: '便利店', note: '日常',
}
const transfer: LedgerTransferTransactionDto = {
  type: 'transfer', transferKind: 'general', amountMinor: 15_000,
  fromAccountId: 'bank', toAccountId: 'wallet',
  id: 'transfer', excludedFromStatistics: false, occurredAt: 1, createdAt: 2, updatedAt: 3,
  deletedAt: null, version: 4, location: '上海', payee: '', note: '划转',
}

describe('transaction prefill', () => {
  it('repeats gross income and deductions with fresh line identities', () => {
    const source = { ...expense, type: 'income' as const, deductions: [{ id: 'old', name: 'Tax', amountMinor: 200 }] }
    const draft = createLedgerTransactionPrefill(source, [], 'CNY')
    expect(draft).toMatchObject({ type: 'income', amount: '40.00', deductions: [{ id: expect.any(String), name: 'Tax', amount: '2.00' }] })
    expect(draft?.type === 'income' && draft.deductions?.[0]?.id).not.toBe('old')
  })

  it.each(['expense', 'income'] as const)('copies only the editable %s fields', (type) => {
    const source = Object.freeze({ ...expense, type })
    expect(createLedgerTransactionPrefill(source, [], 'CNY')).toEqual({
      type, amount: '38.00', accountId: 'bank', categoryId: 'food', location: '上海',
      payee: '便利店', note: '日常',
    })
    expect(source).toEqual({ ...expense, type })
  })

  it.each([
    ['general', null],
    ['repayment', null],
    ['withdrawal', 'deducted'],
  ] as const)('copies an ungrouped %s without a fee', (transferKind, mode) => {
    expect(createLedgerTransactionPrefill({ ...transfer, transferKind }, [], 'CNY')).toEqual({
      type: 'transfer', transferKind, amount: '150.00', fromAccountId: 'bank', toAccountId: 'wallet',
      transferFeeAmount: '', transferFeeMode: mode, location: '上海', payee: '', note: '划转',
    })
  })

  it.each([
    { kind: 'repayment', mode: undefined, principal: 150_000, fee: 30_000, amount: '1500.00', charge: '300.00', expectedMode: null },
    { kind: 'repayment', mode: undefined, principal: 180_000, fee: -1, amount: '1800.00', charge: '-0.01', expectedMode: null },
    { kind: 'withdrawal', mode: 'extra', principal: 10_000, fee: 200, amount: '100.00', charge: '2.00', expectedMode: 'extra' },
    { kind: 'withdrawal', mode: 'deducted', principal: 9800, fee: 200, amount: '100.00', charge: '2.00', expectedMode: 'deducted' },
    { kind: 'withdrawal', mode: undefined, principal: 10_000, fee: 200, amount: '100.00', charge: '2.00', expectedMode: 'extra' },
  ] as const)('copies $kind $mode with fee $fee from the group snapshot', (input) => {
    const parent = Object.freeze({
      ...transfer, groupId: 'group', transferKind: input.kind, feeMode: input.mode,
      amountMinor: input.principal, note: '最新备注',
    })
    const companion = Object.freeze({
      ...expense, groupId: 'group', amountMinor: Math.abs(input.fee),
      type: input.fee < 0 ? 'income' as const : 'expense' as const,
    })
    const group = Object.freeze([companion, parent])
    const source = { ...parent, amountMinor: 123, note: '旧备注', bundle: { chargeMinor: 456, totalMinor: 579 } }
    expect(createLedgerTransactionPrefill(source, group, 'CNY')).toEqual({
      type: 'transfer', transferKind: input.kind, amount: input.amount, fromAccountId: 'bank', toAccountId: 'wallet',
      transferFeeAmount: input.charge, transferFeeMode: input.expectedMode, location: '上海', payee: '', note: '最新备注',
    })
    expect(group).toEqual([companion, parent])
  })

  it('rejects deleted, adjustment, companion and incomplete group records', () => {
    const parent = { ...transfer, transferKind: 'repayment' as const, groupId: 'group' }
    const companion = { ...expense, groupId: 'group' }
    for (const source of [
      { ...expense, deletedAt: 9 },
      { ...expense, type: 'adjustment' as const, adjustmentCalculatedBalanceMinor: 10, adjustmentTargetBalanceMinor: 19 },
      companion,
      { ...transfer, bundle: { chargeMinor: 1, totalMinor: 15_001 } },
    ]) {
      expect(createLedgerTransactionPrefill(source, [parent, companion], 'CNY')).toBeNull()
    }
    for (const group of [
      [], [companion], [parent], [parent, { ...companion, groupId: 'other' }],
      [parent, { ...companion, deletedAt: 9 }], [{ ...parent, deletedAt: 9 }, companion],
      [parent, companion, { ...companion, id: 'second-companion' }],
    ]) {
      expect(createLedgerTransactionPrefill(parent, group, 'CNY')).toBeNull()
    }
  })

  it.each([
    ['JPY', 38, '38'],
    ['KWD', 3801, '3.801'],
    ['CNY', Number.MAX_SAFE_INTEGER, '90071992547409.91'],
  ] as const)('uses %s minor-unit precision for %s', (currency, amountMinor, amount) => {
    expect(createLedgerTransactionPrefill({ ...expense, amountMinor }, [], currency)?.amount).toBe(amount)
  })
})
