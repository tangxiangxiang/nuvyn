import { describe, expect, it } from 'vitest'
import type { LedgerTransactionDto } from '../../../../shared/ledgerProtocol'
import {
  ledgerAccountTransactionDisplayMinor,
  ledgerPresentationBalanceMinor,
  ledgerPresentationOutflowMinor,
  ledgerTransactionDisplayMinor,
  ledgerTransactionPresentationKind,
} from '../presentation'

const transfer = (transferKind: 'general' | 'repayment' | 'withdrawal'): Extract<LedgerTransactionDto, { type: 'transfer' }> => ({
  id: `transfer-${transferKind}`,
  type: 'transfer',
  excludedFromStatistics: false,
  transferKind,
  amountMinor: 3_000,
  fromAccountId: 'asset',
  toAccountId: 'liability',
  payee: '',
  note: '',
  occurredAt: 1,
  deletedAt: null,
  version: 1,
  createdAt: 1,
  updatedAt: 1,
})

describe('Ledger presentation metrics', () => {
  it('classifies only repayment transfers as repayment', () => {
    expect(ledgerTransactionPresentationKind(transfer('repayment'))).toBe('repayment')
    expect(ledgerTransactionPresentationKind(transfer('general'))).toBe('transfer')
    expect(ledgerTransactionPresentationKind(transfer('withdrawal'))).toBe('transfer')
  })

  it('derives UI outflow and balance in safe minor units', () => {
    const summary = { incomeMinor: 10_000, expenseMinor: 2_000, repaymentMinor: 3_000 }
    expect(ledgerPresentationOutflowMinor(summary)).toBe(5_000)
    expect(ledgerPresentationBalanceMinor(summary)).toBe(5_000)
  })

  it.each([
    { kind: 'repayment', principal: 150_000, charge: 30_000, total: 180_000 },
    { kind: 'repayment', principal: 180_000, charge: -1, total: 179_999 },
    { kind: 'repayment', principal: 150_000, charge: 0, total: 150_000 },
    { kind: 'withdrawal', principal: 10_000, charge: 200, total: 10_200 },
    { kind: 'withdrawal', principal: 9_800, charge: 200, total: 10_000 },
    { kind: 'general', principal: 10_000, charge: 0, total: 10_000 },
  ] as const)('formats $kind with principal $principal and charge $charge', ({ kind, principal, charge, total }) => {
    const parent = { ...transfer(kind), amountMinor: principal }
    const logical = charge === 0 ? parent : { ...parent, bundle: { chargeMinor: charge, totalMinor: total } }
    expect(ledgerTransactionDisplayMinor(logical)).toBe(total)
    expect(ledgerAccountTransactionDisplayMinor(logical, 'asset')).toBe(-total)
    expect(ledgerAccountTransactionDisplayMinor(logical, 'liability')).toBe(principal)
    expect(ledgerAccountTransactionDisplayMinor(parent, 'asset')).toBe(-principal)
  })

  it.each([{ type: 'income', signed: 3_000 }, { type: 'expense', signed: -3_000 }] as const)(
    'preserves the cash direction of standalone $type',
    ({ type, signed }) => {
      const { id, amountMinor, payee, note, occurredAt, deletedAt, version, createdAt, updatedAt } = transfer('general')
      const transaction = {
        id, type, amountMinor, payee, note, occurredAt, deletedAt, version, createdAt, updatedAt,
        excludedFromStatistics: false, accountId: 'asset', categoryId: 'category',
      }
      expect(ledgerAccountTransactionDisplayMinor(transaction, 'asset')).toBe(signed)
    },
  )

  it('rejects unsafe presentation arithmetic', () => {
    expect(() => ledgerPresentationOutflowMinor({
      expenseMinor: Number.MAX_SAFE_INTEGER,
      repaymentMinor: 1,
    })).toThrow('minor amount sum must be a safe integer')
  })
})
