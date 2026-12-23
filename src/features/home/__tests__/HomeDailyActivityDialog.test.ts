// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { emptyHomeActivityCounts, type HomeActivityDetail } from '../../../../shared/homeActivity'
import { useI18n } from '../../../composables/useI18n'
import HomeDailyActivityDialog from '../HomeDailyActivityDialog.vue'
import { homeActivityApi } from '../activityApi'

vi.mock('../../../composables/useAuth', async () => {
  const { ref } = await import('vue')
  return { useAuth: () => ({ state: ref('authenticated') }) }
})
vi.mock('vue-router', () => ({ useRouter: () => ({}) }))
vi.mock('../activityApi', () => ({
  HomeActivityChanged: class extends Error {},
  homeActivityApi: {
    day: vi.fn(async (date: string) => ({
      date, today: '2027-02-07', counts: emptyHomeActivityCounts(), items: [], cursor: null,
    })),
  },
}))

describe('Activity recap lunar date', () => {
  it('tracks the selected civil date immediately through date navigation, including empty days', async () => {
    const { setLocale, locale } = useI18n()
    const originalLocale = locale.value
    setLocale('zh')
    const wrapper = mount(HomeDailyActivityDialog, {
      props: { date: '2027-02-06', today: '2027-02-07' },
      global: { stubs: {
        Modal: { template: '<div><slot name="header" /><slot name="header-extra" /><slot /></div>' },
        Button: { template: '<button><slot /></button>' },
        Icon: true,
        HomeActivityModuleCard: true,
        LedgerRecentTransactionRow: true,
      } },
    })
    const lunar = () => wrapper.get('.recap-lunar').text()
    async function selectFromNav(name: string) {
      await wrapper.get(`button[aria-label="${name}"]`).trigger('click')
      const dates = wrapper.emitted('date')!
      await wrapper.setProps({ date: dates[dates.length - 1]![0] as string })
    }
    try {
      await flushPromises()
      expect(lunar()).toBe('农历正月初一 · 春节')
      expect(wrapper.get('.recap-total').text()).toBe('0 次活动')
      await selectFromNav('上一日')
      expect(lunar()).toBe('农历腊月廿九 · 除夕')
      await selectFromNav('下一日')
      expect(lunar()).toBe('农历正月初一 · 春节')
      await wrapper.setProps({ date: '2027-01-01' })
      expect(lunar()).toBe('农历冬月廿四')
      await selectFromNav('上一日')
      expect(lunar()).toBe('农历冬月廿三')
      await wrapper.setProps({ date: '2023-03-22' })
      expect(lunar()).toBe('农历闰二月初一')
      await wrapper.setProps({ date: '1900-12-31' })
      expect(wrapper.find('.recap-lunar').exists()).toBe(false)
    } finally {
      wrapper.unmount()
      setLocale(originalLocale)
    }
  })
})


describe('Activity recap module shortcuts', () => {
  it('only scrolls the current outer viewport and leaves unloaded modules disabled', async () => {
    const day = vi.mocked(homeActivityApi.day)
    day.mockClear()
    const counts = { ...emptyHomeActivityCounts(), note: 1, board: 1, ledger: 1 }
    day.mockResolvedValueOnce({
      date: '2027-02-06', today: '2027-02-07', counts, cursor: 'next',
      items: [
        { kind: 'board', id: 'board', title: 'Board', at: 1 },
        { kind: 'ledger', id: 'tx', title: 'Expense', at: 1, type: 'expense', account: 'Wallet', category: 'Food', timezone: 'Asia/Shanghai', amountMinor: -100, currency: 'CNY' },
      ],
    })
    const wrapper = mount(HomeDailyActivityDialog, {
      props: { date: '2027-02-06', today: '2027-02-07' },
      global: { stubs: {
        Modal: { template: '<div><slot name="header" /><slot name="header-extra" /><slot /></div>' },
        Button: { template: '<button><slot /></button>' },
        Icon: true, HomeActivityModuleCard: true, LedgerRecentTransactionRow: true,
      } },
    })
    try {
      await flushPromises()
      const target = (kind: string) => wrapper.get<HTMLButtonElement>(`[data-recap-target="${kind}"]`)
      const card = (kind: string) => wrapper.get<HTMLElement>(`[data-recap-kind="${kind}"]`).element
      const viewport = wrapper.get<HTMLElement>('.recap-details').element
      Object.defineProperty(viewport, 'clientHeight', { value: 100 })
      vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 200, 100))
      vi.spyOn(card('board'), 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 50 - viewport.scrollTop, 200, 60))
      vi.spyOn(card('ledger'), 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 170 - viewport.scrollTop, 200, 60))
      const scrollTo = vi.fn(({ top }: ScrollToOptions) => { viewport.scrollTop = top ?? 0 })
      Object.defineProperty(viewport, 'scrollTo', { value: scrollTo })
      expect(target('note').element.disabled).toBe(true)
      await target('board').trigger('click')
      expect(scrollTo).not.toHaveBeenCalled()
      await target('ledger').trigger('click')
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 120, behavior: 'instant' })
      await target('ledger').trigger('click')
      expect(scrollTo).toHaveBeenCalledTimes(1)
      await target('board').trigger('click')
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' })
      expect(day).toHaveBeenCalledTimes(1)
      await wrapper.setProps({ date: '2027-02-05' })
      await flushPromises()
      expect(wrapper.find('.recap-category').exists()).toBe(false)
      expect(wrapper.find('[data-recap-kind="ledger"]').exists()).toBe(false)
      expect(scrollTo).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
    }
  })
})

describe('Activity recap request ownership', () => {
  it('ignores a retired date response and aborts a pending read on unmount', async () => {
    const day = vi.mocked(homeActivityApi.day)
    const response = (date: string, count: number): HomeActivityDetail => ({
      date, today: '2027-02-07', counts: { ...emptyHomeActivityCounts(), board: count },
      items: Array.from({ length: count }, (_, index) => ({ kind: 'board', id: String(index), title: 'Board', at: index })),
      cursor: null,
    })
    let oldSignal: AbortSignal | undefined
    let finalSignal: AbortSignal | undefined
    let finishOld!: (value: HomeActivityDetail) => void
    let finishFinal!: (value: HomeActivityDetail) => void
    day.mockImplementationOnce((_date, _cursor, signal) => {
      oldSignal = signal
      return new Promise(resolve => { finishOld = resolve })
    }).mockResolvedValueOnce(response('2027-02-05', 1))
      .mockImplementationOnce((_date, _cursor, signal) => {
        finalSignal = signal
        return new Promise(resolve => { finishFinal = resolve })
      })
    const onCounts = vi.fn()
    const wrapper = mount(HomeDailyActivityDialog, {
      props: { onCounts, date: '2027-02-06', today: '2027-02-07' },
      global: { stubs: {
        Modal: { template: '<div><slot name="header" /><slot name="header-extra" /><slot /></div>' },
        Button: { template: '<button><slot /></button>' },
        Icon: true, HomeActivityModuleCard: true, LedgerRecentTransactionRow: true,
      } },
    })
    await wrapper.setProps({ date: '2027-02-05' })
    await flushPromises()
    expect(oldSignal?.aborted).toBe(true)
    expect(wrapper.get('.recap-category strong').text()).toBe('1')
    finishOld(response('2027-02-06', 5))
    await flushPromises()
    expect(wrapper.get('.recap-category strong').text()).toBe('1')
    expect(onCounts).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ date: '2027-02-04' })
    wrapper.unmount()
    expect(finalSignal?.aborted).toBe(true)
    finishFinal(response('2027-02-04', 3))
    await flushPromises()
    expect(onCounts).toHaveBeenCalledTimes(1)
  })
})
