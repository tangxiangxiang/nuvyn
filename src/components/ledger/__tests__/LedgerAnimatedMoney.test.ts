// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { NNumberAnimation as NumberAnimation } from 'naive-ui'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import LedgerAnimatedMoney from '../LedgerAnimatedMoney.vue'

describe('LedgerAnimatedMoney', () => {
  it('starts core metric animations from zero without a delayed reset', () => {
    const wrapper = mount(LedgerAnimatedMoney, {
      props: { minor: 996_200, currency: 'CNY', animateOnMount: true },
    })
    const animation = wrapper.findComponent(NumberAnimation)

    expect(animation.props('from')).toBe(0)
    expect(animation.props('to')).toBe(9962)

    wrapper.unmount()
  })

  it('formats static record values exactly without using number animation', async () => {
    const staticWrapper = mount(LedgerAnimatedMoney, {
      props: {
        minor: -3_800,
        currency: 'CNY',
        signed: true,
        animateOnMount: false,
        animateOnChange: false,
      },
    })
    expect(staticWrapper.findComponent(NumberAnimation).exists()).toBe(false)
    expect(staticWrapper.text()).toContain('-¥38')

    await staticWrapper.setProps({ minor: -13_000 })
    expect(staticWrapper.findComponent(NumberAnimation).exists()).toBe(false)
    expect(staticWrapper.text()).toContain('-¥130')
    staticWrapper.unmount()
  })

  it('can hide fractions for compact displays', () => {
    const wrapper = mount(LedgerAnimatedMoney, {
      props: {
        minor: -12_650,
        currency: 'CNY',
        signed: true,
        hideFraction: true,
        animateOnMount: true,
      },
    })

    expect(wrapper.text()).toBe('-¥127')
    expect(wrapper.findComponent(NumberAnimation).exists()).toBe(false)
    wrapper.unmount()
  })

  it('uses short units for large compact amounts while keeping the full value as a label', async () => {
    const wrapper = mount(LedgerAnimatedMoney, {
      props: {
        minor: 28_426_688,
        currency: 'CNY',
        hideFraction: true,
        animateOnMount: false,
        animateOnChange: false,
      },
    })

    expect(wrapper.text()).toBe('¥284.3k')
    const trigger = wrapper.get('[role="button"]')
    expect(trigger.attributes('aria-label')).toBe('金额 ¥284,266.88')
    expect(trigger.attributes('title')).toBe('¥284,266.88')

    await trigger.trigger('click')
    await nextTick()
    expect(document.body.textContent).toContain('完整金额：¥284,266.88')
    wrapper.unmount()
  })

  it.each(['Enter', ' '])('opens the full amount Popover with %s', async (key) => {
    const wrapper = mount(LedgerAnimatedMoney, {
      props: {
        minor: 28_426_688,
        currency: 'CNY',
        hideFraction: true,
        animateOnMount: false,
        animateOnChange: false,
      },
    })

    const trigger = wrapper.get('[role="button"]')
    await trigger.trigger('keydown', { key })
    await nextTick()

    expect(document.body.textContent).toContain('完整金额：¥284,266.88')
    wrapper.unmount()
  })

  it('preserves update animations when only mount animation is disabled', async () => {
    const animatedWrapper = mount(LedgerAnimatedMoney, {
      props: { minor: 120_000, currency: 'CNY', animateOnMount: false },
    })
    await animatedWrapper.setProps({ minor: 130_000 })
    const animatedAnimation = animatedWrapper.findComponent(NumberAnimation)
    expect(animatedAnimation.props('from')).toBe(1200)
    expect(animatedAnimation.props('to')).toBe(1300)
    animatedWrapper.unmount()
  })

  it.each([
    [100, 0],
    [120, 1],
    [101, 2],
    [1, 2],
  ])('uses the displayed fractional precision for animated value %s', (minor, precision) => {
    const wrapper = mount(LedgerAnimatedMoney, {
      props: { minor, currency: 'CNY', animateOnMount: true },
    })

    expect(wrapper.findComponent(NumberAnimation).props('precision')).toBe(precision)
    wrapper.unmount()
  })

  it('switches to the exact shared display string when the number animation finishes', async () => {
    const wrapper = mount(LedgerAnimatedMoney, {
      props: { minor: Number.MAX_SAFE_INTEGER, currency: 'CNY', animateOnMount: true },
    })
    const animation = wrapper.findComponent(NumberAnimation)

    expect(animation.exists()).toBe(true)
    expect(animation.props('precision')).toBe(2)
    const onFinish = animation.props('onFinish') as (() => void) | undefined
    onFinish?.()
    await nextTick()

    expect(wrapper.findComponent(NumberAnimation).exists()).toBe(false)
    expect(wrapper.text()).toBe('¥90,071,992,547,409.91')
    wrapper.unmount()
  })
})
