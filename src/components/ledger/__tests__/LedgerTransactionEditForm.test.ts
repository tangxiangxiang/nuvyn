// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LedgerTransactionDto } from '../../../../shared/ledgerProtocol'
import LedgerTransactionEditForm from '../LedgerTransactionEditForm.vue'

const patchTransaction = vi.hoisted(() => vi.fn())
vi.mock('../../../features/ledger/ledgerStore', async () => {
  const { ref } = await import('vue')
  return { useLedgerStore: () => ({
    accounts: ref([{ id: 'archived', archivedAt: 1 }, { id: 'active', archivedAt: null }]),
    activeAccounts: ref([]), categories: ref([]), activeCategories: ref([]),
    settings: ref({ baseCurrency: 'CNY', timezone: 'UTC' }),
    patchTransaction,
  }) }
})

const common = { id: 'tx', amountMinor: 100, occurredAt: Date.UTC(2026, 0, 1),
  excludedFromStatistics: false, location: '历史地点', payee: '原交易对象', note: '原备注', deletedAt: null, version: 2, createdAt: 1, updatedAt: 2 }
const cases: Array<[LedgerTransactionDto, string]> = [
  [{ ...common, type: 'income', accountId: 'archived', categoryId: 'salary', deductions: [{ id: 'tax', name: '个税', amountMinor: 20 }] }, '交易对象和备注'],
  [{ ...common, type: 'expense', accountId: 'archived', categoryId: 'food' }, '交易地点、交易对象和备注'],
  [{ ...common, type: 'transfer', transferKind: 'general', fromAccountId: 'active', toAccountId: 'archived' }, '交易对象和备注'],
]
const wrappers: VueWrapper[] = []
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); vi.clearAllMocks() })

describe('Ledger archived-account edit notice', () => {
  it.each(cases)('matches the visible and writable fields for %o', async (transaction, fields) => {
    patchTransaction.mockResolvedValue(transaction)
    const wrapper = mount(LedgerTransactionEditForm, { props: { transaction } })
    wrappers.push(wrapper)
    expect(wrapper.get('.ledger-form-info').text()).toBe(`关联账户已归档；当前只能修改${fields}。恢复账户后才能修改财务字段。`)
    expect(wrapper.find('.ledger-readonly-fields').exists()).toBe(true)
    expect(wrapper.find('input[name="amount"]').exists()).toBe(false)
    expect(wrapper.find('.ledger-deduction-button').exists()).toBe(false)
    expect(wrapper.find('input[name="location"]').exists()).toBe(transaction.type === 'expense')
    if (transaction.type === 'expense') await wrapper.get('input[name="location"]').setValue('新地点')
    await wrapper.get('input[name="payee"]').setValue('新对象')
    await wrapper.get('textarea[name="note"]').setValue('新备注')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(patchTransaction).toHaveBeenCalledExactlyOnceWith(transaction.id, {
      expectedVersion: transaction.version,
      ...(transaction.type === 'expense' ? { location: '新地点' } : {}),
      payee: '新对象', note: '新备注',
    })
  })
})
