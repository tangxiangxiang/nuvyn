// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { useI18n } from '../../../composables/useI18n'
import Details from '../HomeBudgetExpenseDetails.vue'

vi.mock('../../ledger/api', () => ({ getCurrentLedgerBudgetExpenses: vi.fn(async () => null) }))

describe('Home budget detail period label', () => {
  it('displays the same exclusive end used by the budget summary', () => {
    useI18n().setLocale('zh')
    const cycle = { start: '2026-12-20', end: '2027-01-19' }
    const wrapper = mount(Details, { props: { cycle, snapshot: 'test' }, global: { stubs: { RouterLink: true, NButton: true, NIcon: true } } })
    try {
      const label = wrapper.get('[data-testid="budget-expense-detail-cycle"]')
      expect(label.text()).toBe('2026.12.20 — 2027.01.20')
      expect(label.attributes('title')).toBe('结束日期为下一周期起始日（不含当天）')
      expect(cycle.end).toBe('2027-01-19')
    } finally { wrapper.unmount() }
  })
})
