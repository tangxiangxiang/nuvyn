// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { emptyHomeActivityCounts } from '../../../../shared/homeActivity'
import { useI18n } from '../../../composables/useI18n'
import HomeDailyActivityDialog from '../HomeDailyActivityDialog.vue'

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
