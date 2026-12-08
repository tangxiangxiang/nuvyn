// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { useVaultTabletDrawerFocus } from '../useVaultTabletDrawerFocus'

it('keeps trigger restoration, modal priority, stale nextTick and document listener cleanup', async () => {
  const drawer = ref<'left' | 'right' | null>(null)
  const compact = ref(true)
  const close = vi.fn(() => { drawer.value = null })
  const root = document.createElement('div')
  document.body.append(root)
  const wrapper = mount(defineComponent({
    setup() {
      const tabletLeftRef = ref<HTMLElement | null>(null)
      const tabletRightRef = ref<HTMLElement | null>(null)
      const onTabletDrawerKeydown = useVaultTabletDrawerFocus(drawer, compact, close, tabletLeftRef, tabletRightRef)
      return () => h('section', [
        h('button', { 'data-testid': 'compact-note-actions' }, 'Tablet'),
        h('button', { 'data-testid': 'left-panel-toggle' }, 'Desktop'),
        h('div', { ref: tabletLeftRef, onKeydown: onTabletDrawerKeydown, style: { display: drawer.value === 'left' ? '' : 'none' } }, h('button', { id: 'left' }, 'Files')),
        h('div', { ref: tabletRightRef, onKeydown: onTabletDrawerKeydown, style: { display: drawer.value === 'right' ? '' : 'none' } }, [h('button', { id: 'right' }, 'TOC'), h('button', { id: 'last' }, 'Last')]),
        h('div', { 'aria-modal': 'true' }, h('button', { id: 'modal' }, 'Modal')),
      ])
    },
  }), { attachTo: root })
  const key = (target: EventTarget) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }))
  drawer.value = 'left'
  drawer.value = 'right'
  await flushPromises()
  expect(document.activeElement?.id).toBe('right')
  const first = wrapper.get('#right').element as HTMLElement
  const last = wrapper.get('#last').element as HTMLElement
  for (const node of [first, last]) Object.defineProperty(node, 'offsetParent', { get: () => root })
  const tab = (from: Element, shiftKey = false) => from.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Tab', bubbles: true, cancelable: true, shiftKey,
  }))
  expect(tab(first, true)).toBe(false)
  expect(document.activeElement).toBe(last)
  expect(tab(last)).toBe(false)
  expect(document.activeElement).toBe(first)
  ;(wrapper.get('#modal').element as HTMLElement).focus()
  key(wrapper.get('#modal').element)
  expect(close).not.toHaveBeenCalled()
  expect(drawer.value).toBe('right')
  ;(wrapper.get('#right').element as HTMLElement).focus()
  key(wrapper.get('#right').element)
  await flushPromises()
  expect(drawer.value).toBeNull()
  expect(document.activeElement?.getAttribute('data-testid')).toBe('compact-note-actions')
  compact.value = false
  drawer.value = 'left'
  await flushPromises()
  drawer.value = null
  await flushPromises()
  expect(document.activeElement?.getAttribute('data-testid')).toBe('left-panel-toggle')
  expect(close).toHaveBeenCalledTimes(1)
  wrapper.unmount()
  drawer.value = 'left'
  key(document)
  expect(close).toHaveBeenCalledTimes(1)
  root.remove()
})
