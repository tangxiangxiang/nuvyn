// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import RightRail from '../RightRail.vue'
import { tocActiveId, tocHeadings, tocScrollTo } from '../../../composables/vault/useTocState'
import { __testing__ as markdownRendering } from '../../../composables/vault/useMarkdownRender'
const { extractHeadings: extractRenderedOutline } = markdownRendering
import type { RightRailTab } from '../../../composables/vault/useVaultLayout'
import { useI18n } from '../../../composables/useI18n'
import type { FileHistoryState } from '../../../composables/vault/useFileHistory'

const posts = [{
  path: 'inbox/english/subject', title: '英语-主语', created: '', updated: '',
  tags: [], size: 0, mtime: 0,
}, {
  path: 'literature/english/subject', title: '英语-主语', created: '', updated: '',
  tags: [], size: 0, mtime: 0,
}, {
  path: 'archive/english/subject', title: '英语-主语', created: '', updated: '',
  tags: [], size: 0, mtime: 0,
}]

function mountPanel(activeTab: RightRailTab = 'toc', isReadMode = true) {
  return mount(RightRail, {
    props: { path: 'inbox/english/subject', posts, activeTab, isReadMode },
    global: {
      stubs: {
        LinksPanel: {
          emits: ['navigate'],
          template: '<button class="stub-link" @click="$emit(\'navigate\', \'archive/target\')">引用</button>',
        },
        DocumentMetadataForm: {
          emits: ['saved'],
          props: ['readonly', 'context', 'summarySource'],
          template: '<div class="stub-metadata-form" :data-readonly="readonly" :data-context="context" :data-summary-source="summarySource">属性表单</div>',
        },
      },
    },
  })
}

describe('unified document sidebar', () => {
  beforeEach(() => {
    useI18n().setLocale('zh')
    tocHeadings.value = [
      { id: 'definition', text: '基本定义', level: 2 },
      { id: 'example', text: '例句', level: 3 },
    ]
    tocActiveId.value = 'example'
    tocScrollTo.value = vi.fn()
  })
  afterEach(() => useI18n().setLocale('zh'))

  it('renders TOC as the controlled default view', () => {
    const wrapper = mountPanel()
    expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe('目录')
    expect(wrapper.find('.toc-panel-item.active').text()).toBe('例句')
  })

  it('renders the visible outline and exposes only the active heading as current', async () => {
    tocHeadings.value = extractRenderedOutline(`
      <h1 id="intro">介绍</h1>
      <h2 id="details">详情</h2>
      <h3 id="example">例句</h3>
      <h4 id="note">补充说明</h4>
      <h5 id="deep-note">深层补充</h5>
    `)
    tocActiveId.value = 'note'
    const wrapper = mountPanel()
    expect(wrapper.findAll('.toc-panel-item').map((item) => item.text())).toEqual(['详情', '例句', '补充说明'])
    expect(wrapper.text()).not.toContain('介绍')
    expect(wrapper.text()).not.toContain('深层补充')
    expect(wrapper.find('a[href="#note"]').attributes('aria-current')).toBe('location')
    expect(wrapper.find('a[href="#details"]').attributes('aria-current')).toBeUndefined()

    tocActiveId.value = 'details'
    await nextTick()
    expect(wrapper.find('a[href="#details"]').attributes('aria-current')).toBe('location')
    expect(wrapper.find('a[href="#note"]').attributes('aria-current')).toBeUndefined()
  })

  it('renders only the Note sidebar tabs after moving AI into the app shell', () => {
    const wrapper = mountPanel()
    const labels = wrapper.findAll('[role="tab"]').map((tab) => tab.text())
    expect(labels).toEqual(['目录', '引用', '属性', '历史'])
    expect(wrapper.find('.ai-slot').exists()).toBe(false)
  })

  it('emits update:activeTab with the matching key for each tab', async () => {
    const wrapper = mountPanel()
    const tabs = wrapper.findAll('[role="tab"]')
    await tabs[0].trigger('click')
    await tabs[1].trigger('click')
    await tabs[2].trigger('click')
    await tabs[3].trigger('click')
    expect(wrapper.emitted('update:activeTab')).toEqual([['toc'], ['links'], ['properties'], ['history']])
  })

  it('reflects the controlled activeTab via aria-selected and the .active class', async () => {
    const wrapper = mountPanel('toc')
    expect(wrapper.get('[role="tab"]:nth-of-type(1)').attributes('aria-selected')).toBe('true')
    await wrapper.setProps({ activeTab: 'links' })
    expect(wrapper.get('[role="tab"]:nth-of-type(2)').attributes('aria-selected')).toBe('true')
    expect(wrapper.get('[role="tab"]:nth-of-type(2)').classes()).toContain('active')
  })

  it('navigates headings and forwards link navigation', async () => {
    const wrapper = mountPanel()
    await wrapper.find('a[href="#definition"]').trigger('click')
    expect(tocScrollTo.value).toHaveBeenCalledWith('definition')
    expect(wrapper.emitted('toc-navigate')).toEqual([[]])
    await wrapper.setProps({ activeTab: 'links' })
    await wrapper.find('.stub-link').trigger('click')
    expect(wrapper.emitted('link-navigate')).toEqual([['archive/target']])
  })

  it('does not dismiss navigation before the reader has a scroll target', async () => {
    tocScrollTo.value = null
    const wrapper = mountPanel()
    await wrapper.find('a[href="#definition"]').trigger('click')
    expect(wrapper.emitted('toc-navigate')).toBeUndefined()
  })

  it('renders the shared metadata form in the fourth tab', async () => {
    const wrapper = mountPanel('properties')
    expect(wrapper.find('.metadata-slot').exists()).toBe(true)
    expect(wrapper.find('.stub-metadata-form').exists()).toBe(true)
    expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe('属性')
  })

  it('omits the path header with or without a selected document', async () => {
    const wrapper = mountPanel('properties')
    expect(wrapper.find('.right-rail-path-header').exists()).toBe(false)
    await wrapper.setProps({ path: null })
    expect(wrapper.find('.right-rail-path-header').exists()).toBe(false)
  })

  it('passes read-only history context to the metadata form', () => {
    const wrapper = mount(RightRail, {
      props: { path: 'inbox/english/subject', posts, activeTab: 'properties', metadataReadonly: true, metadataContext: 'history' },
      global: { stubs: {
        LinksPanel: { template: '<div />' },
        RightRailHistory: { template: '<div />' },
        DocumentMetadataForm: { props: ['readonly', 'context'], template: '<div class="stub-metadata-form" :data-readonly="readonly" :data-context="context" />' },
      } },
    })
    expect(wrapper.get('.stub-metadata-form').attributes('data-readonly')).toBe('true')
    expect(wrapper.get('.stub-metadata-form').attributes('data-context')).toBe('history')
  })

  it('scrolls the active tab into the tab strip after switching', async () => {
    const scrollIntoView = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    const wrapper = mountPanel()
    await wrapper.setProps({ activeTab: 'history' })
    await nextTick()
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    wrapper.unmount()
  })

  it.each(['properties', 'history'] as RightRailTab[])('scrolls a restored %s tab on initial mount', async (activeTab) => {
    const scrollIntoView = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    const wrapper = mountPanel(activeTab)
    await nextTick()
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    wrapper.unmount()
  })

  it('renders the single-file history view in the fourth tab', () => {
    const fileHistory = {
      target: ref(null),
      commits: ref([]),
      dayGroups: ref([]),
      loading: ref(false),
      loaded: ref(false),
      error: ref(null),
      expandedDays: ref(new Set<string>()),
      selectedCommitId: ref(null),
      open: vi.fn(),
      refresh: vi.fn(),
      clear: vi.fn(),
      toggleDay: vi.fn(),
      expandNewestDay: vi.fn(),
      selectCommit: vi.fn(),
    } as unknown as FileHistoryState
    const wrapper = mount(RightRail, {
      props: { path: 'inbox/english/subject', posts, activeTab: 'history', fileHistory },
      global: { stubs: {
        LinksPanel: { template: '<div />' },
        DocumentMetadataForm: { template: '<div />' },
      } },
    })
    expect(wrapper.find('.history-slot').exists()).toBe(true)
    expect(wrapper.text()).toContain('Inbox 是草稿区')
    expect(wrapper.text()).toContain('草稿不会记录版本历史')
    expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe('历史')
  })

  it('loads history on the first click when the target exists but is not loaded yet', async () => {
    const open = vi.fn().mockResolvedValue(undefined)
    const fileHistory = {
      target: ref({ documentPath: 'literature/english/subject', documentTitle: '英语-主语' }),
      commits: ref([]),
      dayGroups: ref([]),
      loading: ref(false),
      loaded: ref(false),
      error: ref(null),
      expandedDays: ref(new Set<string>()),
      selectedCommitId: ref(null),
      open,
      refresh: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn(),
      toggleDay: vi.fn(),
      expandNewestDay: vi.fn(),
      selectCommit: vi.fn(),
    } as unknown as FileHistoryState
    const wrapper = mount(RightRail, {
      props: { path: 'literature/english/subject', posts, activeTab: 'toc', fileHistory },
      global: {
        stubs: {
          LinksPanel: { template: '<div />' },
          DocumentMetadataForm: { template: '<div />' },
          RightRailHistory: { template: '<div />' },
        },
      },
    })

    await wrapper.get('[data-tab="history"]').trigger('click')

    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith({
      documentPath: 'literature/english/subject',
      documentTitle: '英语-主语',
    })
  })

  it('shows Inbox draft policy without fetching history and resumes history outside Inbox', async () => {
    const target = ref<{ documentPath: string; documentTitle: string } | null>({
      documentPath: 'literature/english/subject',
      documentTitle: '英语-主语',
    })
    const commits = ref([{ id: 'stale-commit' }])
    const loading = ref(false)
    const loaded = ref(true)
    const error = ref<Error | null>(null)
    const selectedCommitId = ref<string | null>('stale-commit')
    const expandedDays = ref(new Set(['stale-day']))
    const clear = vi.fn(() => {
      target.value = null
      commits.value = []
      loading.value = false
      loaded.value = false
      error.value = null
      selectedCommitId.value = null
      expandedDays.value = new Set()
    })
    const open = vi.fn(async (next: { documentPath: string; documentTitle: string }) => {
      loading.value = true
      target.value = next
      await Promise.resolve()
      loading.value = false
      loaded.value = true
    })
    const fileHistory = {
      target,
      commits,
      dayGroups: ref([]),
      loading,
      loaded,
      error,
      expandedDays,
      selectedCommitId,
      open,
      refresh: vi.fn().mockResolvedValue(undefined),
      clear,
      toggleDay: vi.fn(),
      expandNewestDay: vi.fn(),
      selectCommit: vi.fn(),
    } as unknown as FileHistoryState
    const wrapper = mount(RightRail, {
      props: { path: 'inbox/english/subject', posts, activeTab: 'history', fileHistory },
      global: { stubs: {
        LinksPanel: { template: '<div />' },
        DocumentMetadataForm: { template: '<div />' },
      } },
    })

    await nextTick()
    expect(open).not.toHaveBeenCalled()
    expect(clear).toHaveBeenCalled()
    expect(wrapper.text()).toContain('Inbox 是草稿区')
    expect(wrapper.find('.right-rail-history-scroll').exists()).toBe(false)

    await wrapper.setProps({ path: 'literature/english/subject' })
    expect(open).toHaveBeenCalledWith({
      documentPath: 'literature/english/subject',
      documentTitle: '英语-主语',
    })
    await wrapper.setProps({ path: 'archive/english/subject' })
    expect(open).toHaveBeenLastCalledWith({
      documentPath: 'archive/english/subject',
      documentTitle: '英语-主语',
    })
    await wrapper.setProps({ path: 'inbox/english/subject' })
    expect(clear).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenCalledTimes(2)
    expect(commits.value).toEqual([])
  })

  it('renders empty TOC without affecting the other tabs', () => {
    tocHeadings.value = []
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('暂无目录')
    expect(wrapper.find('.links-slot').exists()).toBe(true)
    expect(wrapper.find('.ai-slot').exists()).toBe(false)
  })

  it('uses the reader empty state and never exposes reader headings in edit mode', () => {
    tocHeadings.value = [{ id: 'reader-heading', level: 2, text: 'Reader heading' }]
    const wrapper = mountPanel('toc', false)
    expect(wrapper.text()).toContain('暂无目录')
    expect(wrapper.find('.toc-panel-link').exists()).toBe(false)
    expect(wrapper.find('.right-rail-empty-action').exists()).toBe(false)
  })
})
