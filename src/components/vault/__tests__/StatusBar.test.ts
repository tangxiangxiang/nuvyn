// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DocumentSavePresentation } from '../../../composables/vault/editor-tabs/savePresentation'
import { useI18n } from '../../../composables/useI18n'
import StatusBar from '../StatusBar.vue'

function save(overrides: Partial<DocumentSavePresentation> = {}): DocumentSavePresentation {
  return {
    status: 'idle',
    dirty: false,
    inFlight: false,
    hasNewerChanges: false,
    retryable: false,
    attention: false,
    ...overrides,
  }
}

function mountBar(presentation: DocumentSavePresentation) {
  return mount(StatusBar, {
    props: {
      path: 'inbox/test',
      save: presentation,
      documentState: 'ready',
      size: 10,
      focusWidth: false,
    },
  })
}

describe('StatusBar save presentation', () => {
  beforeEach(() => useI18n().setLocale('en'))

  it('distinguishes saving from saving with newer unsaved changes', () => {
    const saving = mountBar(save({ status: 'saving', dirty: true, inFlight: true }))
    expect(saving.get('.sb-status').attributes('data-status')).toBe('saving')
    expect(saving.get('.sb-status').text()).toBe('Saving…')

    const savingDirty = mountBar(save({
      status: 'saving-dirty',
      dirty: true,
      inFlight: true,
      hasNewerChanges: true,
    }))
    expect(savingDirty.get('.sb-status').attributes('data-status')).toBe('saving-dirty')
    expect(savingDirty.get('.sb-status').text()).toContain('newer changes pending')
    expect(savingDirty.find('.sb-status-retry').exists()).toBe(false)
    expect(savingDirty.find('[aria-label="Copy current document content"]').exists()).toBe(true)
  })

  it.each(['error', 'offline'] as const)('keeps retry available for %s', (status) => {
    const wrapper = mountBar(save({ status, dirty: true, retryable: true, attention: true }))
    const retry = wrapper.get('.sb-status-retry')
    expect(retry.attributes('data-status')).toBe(status)
    expect(retry.attributes('aria-label')).toBe('Save failed, click to retry')
    if (status === 'error') expect(retry.attributes('title')).toBe('Save failed. Click to retry saving')
  })

  it('preserves all external-conflict actions', async () => {
    const wrapper = mountBar(save({ status: 'external', dirty: true, attention: true }))
    for (const label of [
      'View local and disk differences',
      'Use disk version',
      'Keep local version and overwrite disk',
    ]) {
      expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(true)
    }
  })

  it('hides the unavailable disk action for a deleted document', () => {
    const wrapper = mount(StatusBar, {
      props: {
        path: 'inbox/test',
        save: save({ status: 'external', attention: true }),
        documentState: 'ready',
        size: 10,
        focusWidth: false,
        externalKind: 'deleted',
      },
    })
    expect(wrapper.find('[aria-label="Use disk version"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="View local and disk differences"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Keep local version and overwrite disk"]').exists()).toBe(true)
  })

  it('does not offer a misleading diff while the disk version is unreadable', () => {
    const wrapper = mount(StatusBar, {
      props: {
        path: 'inbox/test',
        save: save({ status: 'external', attention: true }),
        documentState: 'ready',
        size: 10,
        focusWidth: false,
        externalKind: 'unreadable',
      },
    })
    expect(wrapper.find('[aria-label="View local and disk differences"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Use disk version"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Keep local version and overwrite disk"]').exists()).toBe(true)
  })

  it('announces the complete status atomically and uses presentation data-status', () => {
    const wrapper = mountBar(save({ status: 'saved' }))
    expect(wrapper.get('.sb-left').attributes('aria-live')).toBe('polite')
    expect(wrapper.get('.sb-left').attributes('aria-atomic')).toBe('true')
    expect(wrapper.get('.sb-status').attributes('data-status')).toBe('saved')
  })
})

describe('StatusBar reading actions', () => {
  it('keeps editor width behavior and swaps in localized, stable reading controls', async () => {
    useI18n().setLocale('en')
    const bar = mountBar(save())
    await bar.get('.sb-focus-width').trigger('click')
    expect(bar.emitted('toggle-focus-width')).toHaveLength(1)
    await bar.setProps({
      readingMode: true, readingNeighbors: { previous: null, next: { path: 'literature/ch2', title: 'Chapter 2' } },
    })
    expect(bar.find('.sb-focus-width').exists()).toBe(false)
    const previous = bar.get('[data-reading-direction="previous"]')
    const next = bar.get('[data-reading-direction="next"]')
    expect(previous.attributes('disabled')).toBeDefined()
    expect(next.attributes('aria-label')).toBe('Next note: Chapter 2')
    expect(next.attributes('title')).toBe('Next note: Chapter 2')
    await previous.trigger('click')
    await next.trigger('click')
    expect(bar.emitted('navigate-reading')).toEqual([['next']])
    expect(bar.text()).toContain('Markdown')
    expect(bar.text()).toContain('10 B')
    useI18n().setLocale('zh')
    await bar.vm.$nextTick()
    expect(next.attributes('title')).toBe('下一篇：Chapter 2')
    await bar.setProps({ readingNeighbors: null })
    expect(bar.find('.sb-reading-actions').exists()).toBe(false)
    useI18n().setLocale('en')
    bar.unmount()
  })
})

describe('StatusBar committed and loading presentation', () => {
  it.each([
    ['en', 'Saved', 'Loading…', 'Could not load document', 'Save failed'],
    ['zh', '已保存', '正在加载…', '加载失败', '保存失败'],
  ] as const)('localizes clean, pending, unsuccessful and special views in %s', async (locale, saved, loading, loadError, saveError) => {
    useI18n().setLocale(locale)
    const wrapper = mountBar(save({ status: 'idle' }))
    const status = () => wrapper.get('.sb-status')
    expect(status().text()).toBe(saved)
    expect(status().attributes('data-status')).toBe('saved')
    const idleMarkup = status().html()
    expect(status().find('svg').exists()).toBe(true)
    await wrapper.setProps({ save: save({ status: 'saved' }) })
    expect(status().html()).toBe(idleMarkup)
    for (const [documentState, label] of [['loading', loading], ['load-error', loadError], ['none', '—']] as const) {
      await wrapper.setProps({ documentState })
      expect(status().text()).toBe(label)
      expect(status().attributes('data-status')).not.toBe('saved')
    }
    await wrapper.setProps({ documentState: 'ready', save: save({ status: 'error', dirty: true, retryable: true }) })
    expect(status().text()).toBe(saveError)
    expect(status().attributes('title')).toContain(saveError)
    await wrapper.setProps({ path: null, documentState: 'load-error' })
    expect(status().text()).toBe(loadError)
    wrapper.unmount()
    useI18n().setLocale('en')
  })

  it('defines every StatusBar translation key in English and Chinese', () => {
    const source = readFileSync('src/components/vault/StatusBar.vue', 'utf8')
    const keys = [...new Set([...source.matchAll(/'(status\.[a-z_]+)'/g)].map(match => match[1]!))]
    for (const locale of ['zh', 'en'] as const) {
      for (const key of keys) expect(useI18n().t(key, { status: 'example', title: 'example' }, locale), key).not.toBe(key)
    }
  })
})
