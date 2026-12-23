// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import LedgerRecentTransactionRow from '../LedgerRecentTransactionRow.vue'

const row = { type: 'expense' as const, title: '午餐', category: '餐饮', account: '现金（已归档）',
  at: Date.parse('2026-12-22T16:05:00Z'), amountMinor: -3250, currency: 'CNY', timezone: 'Asia/Shanghai' }

describe('shared recent transaction presentation', () => {
  it('removes only the date for a recap, uses Ledger timezone, and retains click and key activation', async () => {
    const overview = mount(LedgerRecentTransactionRow, { props: { transaction: row } })
    const recap = mount(LedgerRecentTransactionRow, { props: { transaction: row, timeOnly: true } })
    expect(overview.get('.ledger-recent-info small').text()).toBe('2026年12月23日 00:05 · 餐饮 · 现金（已归档）')
    expect(recap.get('.ledger-recent-info small').text()).toBe('00:05 · 餐饮 · 现金（已归档）')
    for (const selector of ['.ledger-recent-icon', '.ledger-recent-info strong', '.ledger-recent-amount']) {
      expect(recap.get(selector).text()).toBe(overview.get(selector).text())
      expect(recap.get(selector).classes()).toEqual(overview.get(selector).classes())
    }
    expect(recap.get('.ledger-recent-amount').text()).toBe('-¥32.5')
    await recap.trigger('click')
    await recap.trigger('keydown', { key: 'Enter' })
    await recap.trigger('keydown', { key: ' ' })
    expect(recap.emitted('activate')).toHaveLength(3)
    overview.unmount()
    recap.unmount()
  })

  it.each([
    ['general', '转账', '→', 'transfer'],
    ['withdrawal', '提现', '→', 'transfer'],
    ['repayment', '还款', '↘', 'repayment'],
  ] as const)('preserves %s display semantics', (transferKind, meta, icon, kind) => {
    const wrapper = mount(LedgerRecentTransactionRow, { props: { timeOnly: true,
      transaction: { ...row, type: 'transfer', transferKind, title: '用户填写的交易对象', category: '', account: '银行卡 → 钱包', amountMinor: 10300 } } })
    expect(wrapper.get('.ledger-recent-info strong').text()).toBe('用户填写的交易对象')
    expect(wrapper.get('.ledger-recent-info small').text()).toBe(`00:05 · ${meta} · 银行卡 → 钱包`)
    expect(wrapper.get('.ledger-recent-icon').text()).toBe(icon)
    expect(wrapper.get('.ledger-recent-icon').classes()).toContain('is-' + kind)
    expect(wrapper.get('.ledger-recent-amount').classes()).toContain('is-' + kind)
    expect(wrapper.get('.ledger-recent-amount').text()).toBe('¥103')
    return wrapper.setProps({ transaction: { ...wrapper.props().transaction, title: '' } }).then(() => {
      expect(wrapper.get('.ledger-recent-info strong').text()).toBe(meta)
      wrapper.unmount()
    })
  })
})
