// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import type { LedgerExpenseTransactionDto, LedgerTransferTransactionDto, LedgerTransactionDto } from '../../../../shared/ledgerProtocol'
import { useI18n } from '../../../composables/useI18n'
import LedgerFinanceDayDialog from '../LedgerFinanceDayDialog.vue'
import LedgerTransactionDetailSheet from '../LedgerTransactionDetailSheet.vue'

const { listLedgerTransactions, getTransactionGroup } = vi.hoisted(() => ({
  listLedgerTransactions: vi.fn(), getTransactionGroup: vi.fn(),
}))
vi.mock('../../../features/ledger/api', () => ({ listLedgerTransactions }))
vi.mock('../../../features/ledger/ledgerStore', async () => {
  const { ref } = await import('vue')
  return {
    useLedgerStore: () => ({
      accounts: ref([{ id: 'bank', name: '扣款账户' }, { id: 'loan', name: '贷款账户' }]),
      categories: ref([{ id: 'food', name: '餐饮' }]),
      settings: ref(null),
      getTransactionGroup,
    }),
  }
})

it('discards a stale date page when an earlier record is inserted during pagination', async () => {
  const row = (id: string) => ({
    type: 'expense', id, accountId: 'bank', categoryId: 'food', payee: id,
    amountMinor: 100, occurredAt: Date.UTC(2026, 11, 10), note: '',
  })
  listLedgerTransactions.mockResolvedValueOnce({ transactions: [row('a')], page: { total: 2, revision: 1 } })
    .mockResolvedValueOnce({ transactions: [row('a'), row('b')], page: { total: 3, revision: 2 } })
    .mockResolvedValueOnce({ transactions: [row('new'), row('a'), row('b')], page: { total: 3, revision: 2 } })
  const wrapper = mount(LedgerFinanceDayDialog, {
    props: { open: true, date: '2026-12-10', timezone: 'UTC', currency: 'CNY', summary: null },
    global: { stubs: { teleport: true } },
  })
  try {
    await flushPromises()
    expect(wrapper.findAll('[data-transaction-id]').map(node => node.attributes('data-transaction-id')))
      .toEqual(['new', 'a', 'b'])
  } finally { wrapper.unmount() }
})

it('shows the owner’s example as five rows while retaining the server summary and original inspection target', async () => {
  const { locale, setLocale } = useI18n()
  const previousLocale = locale.value
  setLocale('zh')
  const base = {
    occurredAt: Date.UTC(2026, 11, 10, 4, 30), note: '', excludedFromStatistics: false,
    deletedAt: null, version: 1, createdAt: 1, updatedAt: 1,
  }
  const repayment: LedgerTransferTransactionDto = {
    ...base, id: 'repayment', groupId: 'group', type: 'transfer', transferKind: 'repayment',
    amountMinor: 165_768, bundle: { chargeMinor: 6535, totalMinor: 172_303 },
    fromAccountId: 'bank', toAccountId: 'loan', payee: '还款',
  }
  const expenses: LedgerExpenseTransactionDto[] = [
    { id: 'lunch', payee: '中餐', amountMinor: 1000 },
    { id: 'pastry', payee: '酱香饼', amountMinor: 500 },
    { id: 'orange', payee: '橙子', amountMinor: 1150 },
  ].map(item => ({ ...base, ...item, type: 'expense', accountId: 'bank', categoryId: 'food' }))
  listLedgerTransactions.mockResolvedValue({ transactions: [repayment, ...expenses], page: { total: 4 } })

  const wrapper = mount(LedgerFinanceDayDialog, {
    props: {
      open: true, date: '2026-12-10', timezone: 'Asia/Shanghai', currency: 'CNY',
      summary: { date: '2026-12-10', incomeMinor: 0, expenseMinor: 9185, repaymentMinor: 165_768 },
    },
    global: { stubs: { teleport: true } },
  })
  try {
    await flushPromises()
    const summary = wrapper.get('[data-testid="ledger-finance-day-summary"]')
    expect(summary.findAll('strong').map(node => node.text())).toEqual(['¥0', '¥91.85', '¥1,657.68'])
    expect(summary.get('.is-repayment span').text()).toBe('还款')
    expect(wrapper.get('.ledger-finance-day-list-heading span').text()).toBe('5')
    const rows = wrapper.findAll('.ledger-finance-day-transaction')
    expect(rows.map(row => row.get('.ledger-finance-day-transaction-copy strong').text()))
      .toEqual(['还款', '还款利息', '中餐', '酱香饼', '橙子'])
    expect(rows.map(row => row.get('.ledger-finance-day-transaction-amount').text()))
      .toEqual(['¥1,657.68', '−¥65.35', '−¥10', '−¥5', '−¥11.5'])
    expect(rows[1]?.get('small').text()).toContain('扣款账户')
    expect(rows[1]?.get('small').text()).not.toContain('贷款账户')
    expect(rows[1]?.get('small').text()).toContain('12:30')
    await rows[0]!.trigger('click')
    await rows[1]!.trigger('click')
    expect(wrapper.emitted('inspect')).toEqual([[repayment], [repayment]])

    // Changing dates must recompute rows from the newly loaded logical transactions.
    setLocale('en')
    const discounted = {
      ...repayment, id: 'discounted', excludedFromStatistics: true,
      bundle: { chargeMinor: -1, totalMinor: 165_767 },
    }
    const withoutBundle = { ...repayment, id: 'standard', bundle: undefined }
    const zeroCharge = { ...repayment, id: 'zero', bundle: { chargeMinor: 0, totalMinor: 165_768 } }
    listLedgerTransactions.mockResolvedValueOnce({
      transactions: [discounted, zeroCharge, withoutBundle], page: { total: 3 },
    })
    await wrapper.setProps({ date: '2026-12-11' })
    await flushPromises()
    expect(wrapper.get('.ledger-finance-day-list-heading span').text()).toBe('4')
    const discountRows = wrapper.findAll('[data-transaction-id="discounted"]')
    expect(discountRows).toHaveLength(2)
    expect(discountRows.map(row => row.classes('is-statistics-excluded'))).toEqual([true, false])
    expect(discountRows[0]!.get('strong').text()).toBe('还款')
    expect(discountRows[0]!.get('small').text()).toContain('Repayment principal')
    expect(discountRows[1]!.get('strong').text()).toBe('Repayment discount')
    expect(discountRows[1]!.get('.is-expense').text()).toBe('+¥0.01')
    expect(wrapper.findAll('[data-repayment-charge]')).toHaveLength(1)
    for (const excludedFromStatistics of [false, true]) {
      const item = { ...discounted, excludedFromStatistics, bundle: { ...discounted.bundle, chargeExcludedFromStatistics: true } }
      listLedgerTransactions.mockResolvedValueOnce({ transactions: [item], page: { total: 1 } })
      await wrapper.setProps({ date: excludedFromStatistics ? '2026-12-13' : '2026-12-12' })
      await flushPromises()
      expect(wrapper.findAll('.ledger-finance-day-transaction').map(row => row.classes('is-statistics-excluded')))
        .toEqual([excludedFromStatistics, true])
    }
  } finally {
    wrapper.unmount()
    setLocale(previousLocale)
  }
})


it.each([
  { language: 'zh', bundle: { chargeMinor: 6535, totalMinor: 172_303 }, atomicDiscount: false, label: '利息', expected: '¥65.35' },
  { language: 'en', bundle: undefined, atomicDiscount: true, label: 'Discount', expected: '¥0.01' },
  { language: 'zh', bundle: { chargeMinor: 0, totalMinor: 165_768 }, atomicDiscount: false, label: null, expected: null },
  { language: 'en', bundle: undefined, atomicDiscount: false, label: null, expected: null },
] as const)('uses precise detail labels for $language, bundle $bundle and atomic discount $atomicDiscount', async ({
  language, bundle, atomicDiscount, label, expected,
}) => {
  const { locale, setLocale } = useI18n()
  const previousLocale = locale.value
  setLocale(language)
  const parent: LedgerTransferTransactionDto = {
    id: 'parent', groupId: atomicDiscount ? 'group' : undefined, type: 'transfer', transferKind: 'repayment',
    amountMinor: 165_768, bundle, fromAccountId: 'bank', toAccountId: 'loan', payee: '还款',
    occurredAt: Date.UTC(2026, 11, 10, 4, 30), note: '', excludedFromStatistics: false,
    deletedAt: null, version: 1, createdAt: 1, updatedAt: 1,
  }
  getTransactionGroup.mockResolvedValueOnce([
    parent,
    { ...parent, id: 'companion', type: 'income', amountMinor: 1, accountId: parent.fromAccountId, categoryId: 'rebate' },
  ])
  const wrapper = mount(LedgerTransactionDetailSheet, {
    props: { open: true, transaction: parent },
    global: { stubs: { teleport: true } },
  })
  try {
    await flushPromises()
    const fields = wrapper.findAll('.ledger-detail-row').filter(row => /^(利息|优惠|Interest|Discount)$/.test(row.get('span').text()))
    expect(fields.map(row => [row.get('span').text(), row.get('strong').text()])).toEqual(label ? [[label, expected]] : [])
  } finally {
    wrapper.unmount()
    getTransactionGroup.mockReset()
    setLocale(previousLocale)
  }
})


it.each([
  ['income', '', null],
  ['income', undefined, null],
  ['income', '深圳', null],
  ['income', '  ', null],
  ['expense', '', '未填写'],
  ['expense', '广州', '广州'],
  ['transfer', '', null],
  ['transfer', '历史转账地点', null],
  ['adjustment', '历史调整地点', null],
] as const)('shows the appropriate location for %s (%s)', async (type, location, expected) => {
  const common = { id: 'location-detail', amountMinor: 100, location, occurredAt: Date.UTC(2026, 0, 1),
    note: '原备注', excludedFromStatistics: false, deletedAt: null, version: 1, createdAt: 1, updatedAt: 1 }
  const transaction: LedgerTransactionDto = type === 'transfer'
    ? { ...common, type, transferKind: 'general', fromAccountId: 'bank', toAccountId: 'loan', payee: '原对象' }
    : type === 'adjustment'
      ? { ...common, type, accountId: 'bank', adjustmentCalculatedBalanceMinor: 0, adjustmentTargetBalanceMinor: 100 }
      : { ...common, type, accountId: 'bank', categoryId: 'food', payee: '原对象' }
  const wrapper = mount(LedgerTransactionDetailSheet, {
    props: { open: true, transaction }, global: { stubs: { teleport: true } },
  })
  try {
    await flushPromises()
    const rows = wrapper.findAll('.ledger-detail-row')
    const locationRows = rows.filter(row => row.get('span').text() === '交易地点')
    expect(locationRows.map(row => row.get('strong').text())).toEqual(expected === null ? [] : [expected])
    expect(rows.find(row => row.get('span').text() === '备注')?.get('strong').text()).toBe('原备注')
  } finally {
    wrapper.unmount()
  }
})
