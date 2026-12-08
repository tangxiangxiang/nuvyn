// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LedgerAccountBalanceTrendPoint } from '../../../../shared/ledgerProtocol'
import type { Theme } from '../../useTheme'
import { useAccountBalanceChart } from '../useAccountBalanceChart'

const { init } = vi.hoisted(() => ({
  init: vi.fn((element: HTMLElement) => ({
    getDom: () => element,
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
  })),
}))
vi.mock('echarts/core', () => ({ init, use: vi.fn() }))

class Observer {
  static observers: Observer[] = []
  readonly observe = vi.fn()
  readonly disconnect = vi.fn()

  readonly resize: () => void

  constructor(resize: () => void) {
    this.resize = resize
    Observer.observers.push(this)
  }
}

function points(values: (number | null)[]): LedgerAccountBalanceTrendPoint[] {
  return values.map((balanceMinor, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, timestamp: i, balanceMinor }))
}

const cleanup: (() => void)[] = []
let width: number
const animation = { cancel: vi.fn(), addEventListener: vi.fn() }

function setup() {
  const data = ref<readonly LedgerAccountBalanceTrendPoint[]>([])
  const account = ref({ currency: 'CNY', currencyExponent: 2, nature: 'liability' as const })
  const theme = ref<Theme>('light')
  const hostKey = ref(0)
  const wrapper = mount(defineComponent({
    setup() {
      const plot = ref<HTMLElement | null>(null)
      const reveal = ref<HTMLElement | null>(null)
      const chart = useAccountBalanceChart(data, account, theme, plot, reveal)
      return () => chart.balanceTrendIsEmpty.value ? h('p', 'empty') : h('section', { key: hostKey.value },
        h('div', { ref: reveal },
          h('div', { ref: plot, style: {
            '--ledger-liability': theme.value === 'light' ? '#b42318' : '#fed7d7',
          } }),
        ))
    },
  }), { attachTo: document.body })
  const dispose = () => {
    const index = cleanup.indexOf(dispose)
    if (index !== -1) {
      cleanup.splice(index, 1)
      wrapper.unmount()
    }
  }
  cleanup.push(dispose)
  return { wrapper, data, theme, hostKey, dispose }
}

describe('useAccountBalanceChart', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Observer.observers = []
    vi.stubGlobal('ResizeObserver', Observer)
    width = 400
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: () => animation })
    cleanup.push(() => {
      if (previous) Object.defineProperty(HTMLElement.prototype, 'animate', previous)
      else Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    })
  })

  afterEach(() => {
    for (const teardown of cleanup.slice().reverse()) teardown()
    cleanup.length = 0
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('updates theme and container width on the same chart and preserves server samples and formatters', async () => {
    const { wrapper, data, theme, dispose } = setup()
    data.value = points([null, -357, 0, 120050, 100000, 800, 600, 500, 600, 700, 800, 900, 1000, 100])
    await flushPromises()
    expect(init).toHaveBeenCalledTimes(1)
    const instance = init.mock.results[0]!.value
    const observer = Observer.observers[0]!
    expect(observer.observe).toHaveBeenCalledExactlyOnceWith(wrapper.get('section').element)
    const [options, optionsFlags] = instance.setOption.mock.lastCall!
    expect(optionsFlags).toEqual({ notMerge: true })
    expect(options.series[0]).toMatchObject({ data: data.value.map((point) => point.balanceMinor), smooth: false, connectNulls: false })
    expect(options.tooltip.formatter([{ dataIndex: 0 }])).toBe('')
    expect(options.tooltip.formatter([{ dataIndex: 1 }])).toBe('<strong>2026-12-02</strong><br/>余额：-¥3.57')
    expect(options.tooltip.formatter({ dataIndex: 3 })).toBe('<strong>2026-12-04</strong><br/>余额：¥1,200.5')
    expect(options.xAxis.axisLabel.formatter('2026-12-02', 1)).toBe('')
    expect(options.xAxis.axisLabel.formatter('2026-12-14', 13)).toBe('2026-12-14')

    theme.value = 'dark'
    await flushPromises()
    expect(init).toHaveBeenCalledTimes(1)
    expect(instance.setOption.mock.lastCall![0].series[0].lineStyle.color).toBe('#fed7d7')
    width = 512
    observer.resize()
    expect(instance.resize).toHaveBeenCalledTimes(1)
    expect(instance.getDom().style.width).toBe('512px')
    dispose()
    expect(observer.disconnect).toHaveBeenCalledTimes(1)
    expect(animation.cancel).toHaveBeenCalledTimes(1)
    expect(instance.dispose).toHaveBeenCalledTimes(1)
    observer.resize()
    expect(instance.resize).toHaveBeenCalledTimes(1)
  })

  it('replays for fresh data and DOM, disposes on empty, and never initializes at zero width', async () => {
    const { wrapper, data, hostKey } = setup()
    width = 0
    data.value = points([0])
    await flushPromises()
    expect(init).not.toHaveBeenCalled()

    width = 300
    data.value = points([null, 130])
    await flushPromises()
    const first = init.mock.results[0]!.value
    expect(first.setOption.mock.lastCall![0].series[0].showSymbol).toBe(true)

    hostKey.value++
    data.value = points([202, 303])
    await flushPromises()
    expect(init).toHaveBeenCalledTimes(2)
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(Observer.observers[0]!.disconnect).toHaveBeenCalledTimes(1)
    const second = init.mock.results[1]!.value
    expect(second.getDom()).not.toBe(first.getDom())
    expect(second.setOption.mock.lastCall![0].series[0].showSymbol).toBe(false)

    data.value = points([null, null])
    await flushPromises()
    expect(wrapper.text()).toBe('empty')
    expect(init).toHaveBeenCalledTimes(2)
    expect(second.dispose).toHaveBeenCalledTimes(1)
    expect(Observer.observers[1]!.disconnect).toHaveBeenCalledTimes(1)
  })

  it('removes the same window fallback listener on exit and mounts a new instance on return', async () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const first = setup()
    first.data.value = points([170])
    await flushPromises()
    expect(init).toHaveBeenCalledTimes(1)
    const listener = add.mock.calls.find(([name]) => name === 'resize')?.[1]
    expect(listener).toBeDefined()
    const original = init.mock.results[0]!.value
    window.dispatchEvent(new Event('resize'))
    expect(original.resize).toHaveBeenCalledTimes(1)
    first.dispose()
    expect(remove).toHaveBeenCalledWith('resize', listener)
    expect(original.dispose).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('resize'))
    expect(original.resize).toHaveBeenCalledTimes(1)

    const reopened = setup()
    reopened.data.value = points([199])
    await flushPromises()
    expect(init).toHaveBeenCalledTimes(2)
    expect(init.mock.results[1]!.value.getDom()).not.toBe(original.getDom())
  })
})
