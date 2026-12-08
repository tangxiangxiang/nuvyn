// @vitest-environment jsdom
import { appendFileSync } from 'node:fs'
import { mount } from '@vue/test-utils'
import { createApp, defineComponent, h, nextTick, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMermaidMount } from '../useMermaidMount'
import { useMarkmapMount } from '../useMarkmapMount'

const { trace } = vi.hoisted(() => ({ trace: [] as unknown[] }))
vi.mock('vue', async (original) => {
  const vue = await original<typeof import('vue')>()
  return {
    ...vue,
    createApp: vi.fn(vue.createApp),
  }
})

vi.mock('../../components/Mermaid.vue', () => ({
  default: defineComponent({
    props: ['code', 'renderTheme'],
    setup(props) {
      onMounted(() => trace.push(['mount', 'mermaid', props.code, props.renderTheme, Date.now()]))
      onBeforeUnmount(() => trace.push(['unmount', 'mermaid', props.code]))
      return () => h('div', { class: 'mermaid-test' })
    },
  }),
}))
vi.mock('../../components/MarkMap.vue', () => ({
  default: defineComponent({
    props: ['content', 'renderTheme', 'offlineExport'],
    setup(props) {
      onMounted(() => trace.push(['mount', 'markmap', props.content, props.renderTheme, props.offlineExport, Date.now()]))
      onBeforeUnmount(() => trace.push(['unmount', 'markmap', props.content]))
      return () => h('div', { class: 'markmap-test' })
    },
  }),
}))

class Observer {
  static live: Observer[] = []
  private root: Node | null = null
  private readonly callback: MutationCallback

  constructor(callback: MutationCallback) {
    this.callback = callback
    Observer.live.push(this)
    trace.push(['observer', Observer.live.length])
  }

  observe(root: Node, options: MutationObserverInit) {
    this.root = root
    trace.push(['observe', (root as HTMLElement).id, options])
  }

  disconnect() {
    trace.push(['disconnect', (this.root as HTMLElement | null)?.id])
    this.root = null
  }

  static deliver(root: Node) {
    for (const observer of Observer.live) {
      if (observer.root === root) observer.callback([], observer as unknown as MutationObserver)
    }
  }
}

function article(id: string) {
  const root = document.createElement('article')
  root.id = id
  document.body.append(root)
  return root
}

function placeholder(root: HTMLElement, widget: 'mermaid' | 'markmap', content?: string, mounted = false) {
  const node = document.createElement('div')
  node.className = `${widget}-mount`
  if (content !== undefined) node.dataset.content = content
  if (mounted) node.setAttribute(`data-${widget}-mounted`, '')
  root.append(node)
  return node
}

function owner(root: HTMLElement | null, offline = false) {
  const current = shallowRef(root)
  const wrapper = mount(defineComponent({
    setup() {
      // Same registration order as RenderedMarkdown.
      useMarkmapMount(current, 'dark', offline)
      useMermaidMount(current, 'dark', offline)
      return () => h('div')
    },
  }))
  return { wrapper, current }
}

beforeEach(() => {
  trace.length = 0
  Observer.live = []
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(0)
  vi.stubGlobal('MutationObserver', Observer)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('Markdown widget mount consumers', () => {
  it('traces initial mounting, scoped orphan cleanup, mutation scheduling and root replacement', async () => {
    const a = article('a')
    const b = article('b')
    const ignored = placeholder(a, 'markmap', 'ignored', true)
    placeholder(a, 'markmap', 'map%20a')
    placeholder(a, 'markmap', '%zz')
    placeholder(a, 'mermaid', 'diagram%20a')
    placeholder(a, 'mermaid')
    const { current, wrapper } = owner(a)
    expect(a.querySelectorAll('.markmap-widget-host')).toHaveLength(2)
    expect(a.querySelectorAll('.mermaid-widget-host')).toHaveLength(2)
    expect(ignored.parentElement).toBe(a)
    expect(Observer.live).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
    const initialApps = vi.mocked(createApp).mock.calls.length
    Observer.deliver(a)
    vi.advanceTimersByTime(60)
    expect(vi.mocked(createApp).mock.calls).toHaveLength(initialApps)

    // Replace v-html for the same element: orphan unmount precedes new mount.
    a.replaceChildren()
    placeholder(a, 'markmap', 'fresh-map')
    const superseded = placeholder(a, 'mermaid', 'superseded')
    Observer.deliver(a)
    expect(a.querySelectorAll('.markmap-widget-host')).toHaveLength(1)
    expect(a.querySelectorAll('.mermaid-widget-host')).toHaveLength(0)
    vi.advanceTimersByTime(59)
    expect(superseded.parentElement).toBe(a)
    superseded.remove()
    placeholder(a, 'mermaid', 'fresh-diagram')
    Observer.deliver(a)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(59)
    expect(a.querySelectorAll('.mermaid-widget-host')).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(a.querySelectorAll('.mermaid-widget-host')).toHaveLength(1)
    const orphanMap = trace.findIndex((event) => JSON.stringify(event) === JSON.stringify(['unmount', 'markmap', 'map a']))
    const freshMap = trace.findIndex((event) => JSON.stringify(event) === JSON.stringify(['mount', 'markmap', 'fresh-map', 'dark', false, 60]))
    expect(orphanMap).toBeGreaterThanOrEqual(0)
    expect(freshMap).toBeGreaterThan(orphanMap)

    placeholder(a, 'mermaid', 'abandoned')
    Observer.deliver(a)
    placeholder(b, 'markmap', 'map-b')
    placeholder(b, 'mermaid', 'diagram-b')
    current.value = b
    await nextTick()
    expect(a.isConnected).toBe(true)
    expect(a.querySelectorAll('.mermaid-test,.markmap-test')).toHaveLength(0)
    expect(b.querySelectorAll('.mermaid-test,.markmap-test')).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)

    current.value = null
    await nextTick()
    expect(b.querySelectorAll('.mermaid-test,.markmap-test')).toHaveLength(0)
    a.replaceChildren()
    placeholder(a, 'mermaid', 'reopened')
    current.value = a
    await nextTick()
    placeholder(a, 'mermaid', 'destroyed')
    Observer.deliver(a)
    expect(vi.getTimerCount()).toBe(1)
    wrapper.unmount()
    vi.advanceTimersByTime(60)
    expect(a.querySelector('.mermaid-test')).toBeNull()
    expect(trace.filter((event) => JSON.stringify(event) === JSON.stringify(['unmount', 'mermaid', 'reopened']))).toHaveLength(1)
    expect(trace.some((event) => /"mount".*"(abandoned|destroyed|superseded)"/.test(JSON.stringify(event)))).toBe(false)
    if (process.env.NUVYN_WIDGET_TRACE) appendFileSync(process.env.NUVYN_WIDGET_TRACE, JSON.stringify(trace) + '\n')
  })

  it('keeps separate instance state and rejects offline Mermaid resources before creating an app', () => {
    const a = article('offline')
    const b = article('live')
    for (const input of ['https://example.invalid/img', 'ftp://example.invalid/img', 'data:image/png;base64,x',
      'blob:x', '//example.invalid', '<img>', '<image>', '<iframe>', '@import test', 'url(x)']) {
      placeholder(a, 'mermaid', encodeURIComponent(input))
    }
    placeholder(a, 'mermaid', 'safe')
    placeholder(a, 'markmap', 'offline%20map')
    placeholder(b, 'mermaid', 'url(x)')
    const offline = owner(a, true)
    const live = owner(b)
    expect(a.querySelectorAll('.mermaid-widget-host .markdown-resource-error')).toHaveLength(10)
    expect(a.querySelectorAll('.mermaid-test')).toHaveLength(1)
    expect(trace).toContainEqual(['mount', 'markmap', 'offline map', 'dark', true, 0])
    expect(b.querySelectorAll('.mermaid-test')).toHaveLength(1)
    expect(vi.mocked(createApp).mock.calls.filter(([, props]) => props?.code === 'url(x)')).toHaveLength(1)
    expect(Observer.live).toHaveLength(4)
    offline.wrapper.unmount()
    expect(b.querySelectorAll('.mermaid-test')).toHaveLength(1)
    live.wrapper.unmount()
    if (process.env.NUVYN_WIDGET_TRACE) appendFileSync(process.env.NUVYN_WIDGET_TRACE, JSON.stringify(trace) + '\n')
  })
})
