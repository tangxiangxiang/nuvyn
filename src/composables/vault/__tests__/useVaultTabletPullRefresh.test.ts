// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { useVaultTabletPullRefresh } from '../useVaultTabletPullRefresh'

function gesture(type: string, y: number, x = 10, identifiers = [1]) {
  const points = identifiers.map(identifier => ({ identifier, clientX: x, clientY: y }))
  const touches = { length: points.length, item: (i: number) => points[i] ?? null }
  const event = new Event(type, { bubbles: true, composed: true, cancelable: true })
  Object.defineProperties(event, { touches: { value: touches }, changedTouches: { value: touches } })
  return event
}

function fixture() {
  const enabled = ref(true)
  const busy = ref(false)
  const scrollTop = ref(0)
  const refresh = vi.fn(async () => {})
  const failed = vi.fn()
  let pull!: ReturnType<typeof useVaultTabletPullRefresh>
  const wrapper = mount(defineComponent({
    setup() {
      const root = ref<HTMLElement | null>(null)
      pull = useVaultTabletPullRefresh(root, enabled, busy, () => scrollTop.value, refresh, failed)
      return () => h('section', { ref: root }, [
        h('div', { class: 'editor-area' }, [
          h('div', { class: 'reading-pane' }, [h('span', 'Note'), h('button', 'Control')]),
          h('div', { class: 'monaco-host' }, h('textarea')),
        ]),
      ])
    },
  }))
  const reader = wrapper.get('.reading-pane').element
  const monaco = wrapper.get('textarea').element
  function send(target: Element, type: string, y: number, x = 10, ids = [1]) {
    const event = gesture(type, y, x, ids)
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  function pullDown(target = reader) {
    send(target, 'touchstart', 10)
    send(target, 'touchmove', 90)
    send(target, 'touchend', 90)
  }
  return { wrapper, reader, monaco, pull, send, pullDown, enabled, busy, scrollTop, refresh, failed }
}

it('preserves threshold, indicator, preventDefault and in-flight refresh ownership', async () => {
  const f = fixture()
  try {
    let finish!: () => void
    f.refresh.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    expect(f.send(f.reader, 'touchstart', 10)).toBe(false)
    expect(f.send(f.reader, 'touchmove', 23)).toBe(false)
    expect(f.send(f.reader, 'touchmove', 24)).toBe(true)
    expect(f.send(f.reader, 'touchmove', 85)).toBe(true)
    expect(f.pull.tabletPullRefreshReady.value).toBe(false)
    f.send(f.reader, 'touchend', 85)
    expect(f.refresh).not.toHaveBeenCalled()

    f.send(f.reader, 'touchstart', 10)
    f.send(f.reader, 'touchmove', 86)
    expect(f.pull.tabletPullRefreshReady.value).toBe(true)
    f.send(f.reader, 'touchend', 86)
    expect(f.pull.tabletPullRefreshing.value).toBe(true)
    f.pullDown()
    expect(f.refresh).toHaveBeenCalledTimes(1)
    finish()
    await flushPromises()
    expect(f.pull.tabletPullRefreshOffset.value).toBe('0px')
    expect(f.pull.tabletPullRefreshing.value).toBe(false)
    f.refresh.mockRejectedValueOnce(new Error('offline'))
    f.pullDown()
    await flushPromises()
    expect(f.failed).toHaveBeenCalledTimes(1)
    expect(f.pull.tabletPullRefreshing.value).toBe(false)
  } finally { f.wrapper.unmount() }
})

it('cancels on touchcancel, visibility, second finger, horizontal motion and layout change', () => {
  const f = fixture()
  try {
    for (const cancel of [
      () => f.send(f.reader, 'touchcancel', 90),
      () => document.dispatchEvent(new Event('visibilitychange')),
      () => f.send(f.reader, 'touchmove', 100, 10, [1, 2]),
      () => f.send(f.reader, 'touchmove', 50, 130),
      () => { f.enabled.value = false; f.send(f.reader, 'touchmove', 100); f.enabled.value = true },
    ]) {
      f.send(f.reader, 'touchstart', 10)
      f.send(f.reader, 'touchmove', 90)
      cancel()
      f.send(f.reader, 'touchend', 90)
      expect(f.pull.tabletPullRefreshDistance.value).toBe(0)
    }
    expect(f.refresh).not.toHaveBeenCalled()
  } finally { f.wrapper.unmount() }
})

it('leaves normal scroll and interactive targets alone and releases listeners on remount', async () => {
  const f = fixture()
  f.reader.scrollTop = 1
  f.pullDown()
  f.reader.scrollTop = 0
  f.scrollTop.value = 1
  f.pullDown(f.monaco)
  f.pullDown(f.wrapper.get('button').element)
  f.busy.value = true
  f.pullDown()
  expect(f.refresh).not.toHaveBeenCalled()
  f.busy.value = false
  f.wrapper.unmount()
  f.pullDown()
  expect(f.refresh).not.toHaveBeenCalled()

  const next = fixture()
  try {
    next.pullDown(next.monaco)
    await flushPromises()
    expect(next.refresh).toHaveBeenCalledTimes(1)
    expect(f.refresh).not.toHaveBeenCalled()
  } finally { next.wrapper.unmount() }
})
