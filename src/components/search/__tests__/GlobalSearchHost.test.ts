// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import GlobalSearchHost from '../GlobalSearchHost.vue'
import { boardMetadataSource } from '../../../features/board/metadataSource'
import { documentSearchSource } from '../../../lib/documentSearchSource'
import { clearSearchReveal, requestSearchReveal, searchRevealIntent } from '../../../composables/useSearchReveal'
import { clearDiarySearchOpen, diarySearchOpenIntent } from '../../../composables/diary/useDiarySearchNavigation'
import {
  boardSearchRevealRequest,
  clearBoardSearchReveal,
} from '../../../features/board/boardSearchReveal'
const api = vi.hoisted(() => ({ searchBoardContent: vi.fn(), listBoards: vi.fn(), listPosts: vi.fn() }))
const diarySearch = vi.hoisted(() => vi.fn())
const diaryEventSearch = vi.hoisted(() => vi.fn())
const diaryTaskSearch = vi.hoisted(() => vi.fn())
const diarySessionState = vi.hoisted(() => ({ unlocked: true, accessRef: null as null | { value: boolean }, teardown: null as null | (() => void) }))
vi.mock('../../../features/board/api', () => api)
vi.mock('../../../lib/api', () => ({ listPosts: api.listPosts }))
vi.mock('../../../lib/diary-life-api', () => ({ diaryLifeApi: { search: diarySearch, searchEvents: diaryEventSearch } }))
vi.mock('../../../lib/diary-tasks-api', () => ({ diaryTasksApi: { searchTasks: diaryTaskSearch } }))
vi.mock('../../../composables/diary/useDiaryAccessSession', async () => {
  const { ref } = await import('vue')
  const isUnlocked = ref(diarySessionState.unlocked)
  diarySessionState.accessRef = isUnlocked
  return {
    useDiaryAccessSession: () => ({ isUnlocked }),
    subscribeDiaryTeardown: (listener: () => void) => {
      diarySessionState.teardown = listener
      return () => { diarySessionState.teardown = null }
    },
  }
})

const mountedHosts = new Set<ReturnType<typeof mount>>()
function mountHost(router: Router) {
  const wrapper = mount(GlobalSearchHost, { global: { plugins: [router] } })
  mountedHosts.add(wrapper)
  return wrapper
}
function unmountHost(wrapper: ReturnType<typeof mount>) {
  mountedHosts.delete(wrapper)
  wrapper.unmount()
}
async function flushSearchDebounce() {
  await flushPromises()
  await vi.advanceTimersByTimeAsync(250)
  await flushPromises()
}

describe('App-level GlobalSearchHost', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.clearAllMocks()
    boardMetadataSource.invalidate()
    documentSearchSource.invalidate()
    clearDiarySearchOpen()
    clearBoardSearchReveal()
    diarySearch.mockReset()
    diaryEventSearch.mockReset()
    diaryTaskSearch.mockReset()
    diarySessionState.unlocked = true
    if (diarySessionState.accessRef) diarySessionState.accessRef.value = true
  })

  afterEach(() => {
    mountedHosts.forEach(wrapper => wrapper.unmount())
    mountedHosts.clear()
    boardMetadataSource.invalidate()
    documentSearchSource.invalidate()
    clearSearchReveal()
    clearDiarySearchOpen()
    clearBoardSearchReveal()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('navigates a Board result to the thin Board Editor route from Board workspace', async () => {
    api.searchBoardContent.mockResolvedValue({ items: [
      { boardId: 'atlas', title: 'Project Atlas', match: 'title', revision: 0, updatedAt: 1 },
    ] })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/board',
          name: 'board',
          component: { template: '<div />' },
          meta: { workspace: true, chromeStyle: 'workspace' },
        },
        { path: '/board/:boardId', name: 'board-editor', component: { template: '<div />' } },
      ],
    })
    await router.push('/board')
    await router.isReady()
    requestSearchReveal({ path: 'inbox/old', text: 'old body query' })
    const wrapper = mountHost(router)

    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'atlas'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()

    const result = document.body.querySelector<HTMLElement>('[role="option"]')
    expect(result?.textContent).toContain('Project Atlas')
    result?.click()
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('board-editor')
    expect(router.currentRoute.value.params.boardId).toBe('atlas')
    expect(searchRevealIntent.value).toBeNull()
    unmountHost(wrapper)
  })

  it('keeps global search available in an open Board and creates a reveal only for body results', async () => {
    api.searchBoardContent
      .mockResolvedValueOnce({ items: [
        { boardId: 'atlas', title: 'Project Atlas', match: 'body', revision: 8, updatedAt: 10, elementId: 'text-8', snippet: 'Deadlock basics' },
      ] })
      .mockResolvedValueOnce({ items: [
        { boardId: 'atlas', title: 'Project Atlas', match: 'title', revision: 8, updatedAt: 10 },
      ] })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/board/:boardId',
          name: 'board-editor',
          component: { template: '<div />' },
          meta: { workspace: true, workspaceKind: 'board', chromeStyle: 'immersive' },
        },
      ],
    })
    await router.push('/board/atlas')
    await router.isReady()
    const wrapper = mountHost(router)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true }))
    await flushPromises()
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).toBeTruthy()
    const input = dialog.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'deadlock'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    document.body.querySelector<HTMLElement>('[role="option"]')?.click()
    await flushPromises()

    expect(boardSearchRevealRequest.value).toMatchObject({
      boardId: 'atlas', elementId: 'text-8', revision: 8,
    })
    expect(router.currentRoute.value.fullPath).toBe('/board/atlas')

    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const titleDialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    const titleInput = titleDialog.querySelector<HTMLInputElement>('.palette-input input')!
    titleInput.value = 'Project Atlas'
    titleInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    document.body.querySelector<HTMLElement>('[role="option"]')?.click()
    await flushPromises()

    expect(boardSearchRevealRequest.value).toBeNull()
    expect(router.currentRoute.value.fullPath).toBe('/board/atlas')
    unmountHost(wrapper)
  })

  it('clears a body reveal request when Board navigation is cancelled', async () => {
    api.searchBoardContent.mockResolvedValue({ items: [
      { boardId: 'blocked-board', title: 'Blocked Board', match: 'body', revision: 2, updatedAt: 4, elementId: 'text-2' },
    ] })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/board', name: 'board', component: { template: '<div />' },
          meta: { workspace: true, workspaceKind: 'board', chromeStyle: 'workspace' },
        },
        { path: '/board/:boardId', name: 'board-editor', component: { template: '<div />' } },
      ],
    })
    router.beforeEach((to) => to.name === 'board-editor' ? false : true)
    await router.push('/board')
    await router.isReady()
    const wrapper = mountHost(router)
    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'blocked'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    document.body.querySelector<HTMLElement>('[role="option"]')?.click()
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('board')
    expect(boardSearchRevealRequest.value).toBeNull()
    unmountHost(wrapper)
  })

  it('creates a transient reveal intent before navigating a body result', async () => {
    api.listPosts.mockResolvedValue([{
      path: 'inbox/engineering-guide', title: 'Engineering Guide', created: '', updated: '', tags: [], size: 0, mtime: 1,
    }])
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ content: 'Transaction isolation levels explained here.' }),
    })))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/note', name: 'note', component: { template: '<div />' },
          meta: { workspace: true, workspaceKind: 'vault', chromeStyle: 'workspace' },
        },
        { path: '/note/:pathMatch(.*)*', name: 'note-path', component: { template: '<div />' } },
      ],
    })
    let intentAtNavigation: typeof searchRevealIntent.value = null
    router.beforeEach((to) => {
      if (to.name === 'note-path') intentAtNavigation = searchRevealIntent.value
      return true
    })
    await router.push('/note')
    await router.isReady()
    const wrapper = mountHost(router)

    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'transaction isolation'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    await vi.waitFor(() => expect(document.body.querySelector('.palette-snippet')?.textContent).toContain('Transaction isolation'))
    expect(document.body.querySelector('[role="option"]')?.textContent).toContain('Engineering Guide')
    document.body.querySelector<HTMLElement>('[role="option"]')?.click()
    await flushPromises()

    expect(intentAtNavigation).toMatchObject({ path: 'inbox/engineering-guide', text: 'transaction isolation' })
    expect(router.currentRoute.value.name).toBe('note-path')
    expect(searchRevealIntent.value).toEqual(intentAtNavigation)
    unmountHost(wrapper)
  })

  it('clears a stale reveal before navigating a metadata result', async () => {
    const noteId = '350e8400-e29b-41d4-a716-446655440000'
    api.listPosts.mockResolvedValue([{
      path: 'inbox/redis', documentId: noteId, title: 'Redis Guide', created: '', updated: '', tags: [], size: 0, mtime: 1,
    }])
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ content: '' }) })))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/note', name: 'note', component: { template: '<div />' },
          meta: { workspace: true, workspaceKind: 'vault', chromeStyle: 'workspace' },
        },
        { path: '/note/:noteId', name: 'note-editor', component: { template: '<div />' } },
      ],
    })
    let intentAtNavigation: typeof searchRevealIntent.value = null
    router.beforeEach((to) => {
      if (to.name === 'note-editor') intentAtNavigation = searchRevealIntent.value
      return true
    })
    await router.push('/note')
    await router.isReady()
    requestSearchReveal({ path: 'inbox/old', text: 'stale query' })
    const wrapper = mountHost(router)

    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'Redis'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    const result = document.body.querySelector<HTMLElement>('[role="option"]')
    expect(result?.textContent).toContain('Redis Guide')
    result?.click()
    await flushPromises()

    expect(intentAtNavigation).toBeNull()
    expect(router.currentRoute.value.name).toBe('note-editor')
    expect(router.currentRoute.value.params.noteId).toBe(noteId)
    expect(searchRevealIntent.value).toBeNull()
    unmountHost(wrapper)
  })

  it('loads Document results on the Vault workspace route', async () => {
    api.listPosts.mockResolvedValue([{
      path: 'inbox/atlas', title: 'Project Atlas', created: '', updated: '', tags: [], size: 0, mtime: 1,
    }])
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{
        path: '/:workspace',
        name: 'workspace',
        component: { template: '<div />' },
        meta: { workspace: true, chromeStyle: 'workspace' },
      }],
    })
    await router.push('/note')
    await router.isReady()
    const wrapper = mountHost(router)

    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'atlas'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()

    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(1)
    expect(document.body.querySelector('[role="option"]')?.textContent).toContain('Project Atlas')
    expect(api.searchBoardContent).not.toHaveBeenCalled()
    expect(api.listPosts).toHaveBeenCalledOnce()
    unmountHost(wrapper)
  })

  it('does not mix Document results into the Board workspace', async () => {
    api.searchBoardContent.mockResolvedValue({ items: [] })
    api.listPosts.mockResolvedValue([{
      path: 'inbox/atlas', title: 'Project Atlas', created: '', updated: '', tags: [], size: 0, mtime: 1,
    }])
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{
        path: '/:workspace',
        name: 'workspace',
        component: { template: '<div />' },
        meta: { workspace: true, chromeStyle: 'workspace' },
      }],
    })
    await router.push('/board')
    await router.isReady()
    const wrapper = mountHost(router)

    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'atlas'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    expect(document.body.querySelector('.palette-empty')?.textContent).toContain('No matching results')

    expect(document.body.querySelector('[role="option"]')).toBeNull()
    expect(api.searchBoardContent).toHaveBeenCalledOnce()
    expect(api.listPosts).not.toHaveBeenCalled()
    unmountHost(wrapper)
  })

  it('does not open the global search on Ledger workspace', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{
        path: '/:workspace',
        name: 'workspace',
        component: { template: '<div />' },
        meta: { workspace: true, chromeStyle: 'workspace' },
      }],
    })
    await router.push('/ledger')
    await router.isReady()
    const wrapper = mountHost(router)

    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()

    expect(document.body.querySelector('.palette')).toBeNull()
    unmountHost(wrapper)
  })

  it('searches Diary only while unlocked and opens a result through a transient navigation intent', async () => {
    diarySearch.mockResolvedValueOnce({ items: [], nextCursor: 'after-1000' }).mockResolvedValueOnce({
      items: [{ date: '2025-08-12', entryId: 'entry-uuid', snippet: '回忆到南瓜饼', match: 'entry' }],
      nextCursor: null,
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/diary', name: 'diary', component: { template: '<div />' }, meta: { workspace: true, workspaceKind: 'diary', chromeStyle: 'workspace' } }],
    })
    await router.push('/diary')
    await router.isReady()
    const wrapper = mountHost(router)
    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = '南瓜饼'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()

    expect(api.searchBoardContent).not.toHaveBeenCalled()
    expect(api.listPosts).not.toHaveBeenCalled()
    expect(diarySearch).toHaveBeenCalledWith('南瓜饼', 20, null, expect.any(AbortSignal))
    expect(diarySearch).toHaveBeenLastCalledWith('南瓜饼', 20, 'after-1000', expect.any(AbortSignal))
    expect(document.body.querySelector('.palette-item')?.textContent).toContain('回忆到南瓜饼')
    document.body.querySelector<HTMLElement>('[role="option"]')?.click()
    await flushPromises()

    expect(diarySearchOpenIntent.value).toMatchObject({ date: '2025-08-12', entryId: 'entry-uuid' })
    expect(document.body.querySelector('.palette')).toBeNull()
    unmountHost(wrapper)
  })

  it('clears private Diary results immediately when the access session locks', async () => {
    diarySearch.mockResolvedValue({ items: [{ date: '2026-11-15', snippet: 'private diary snippet', match: 'entry', entryIndex: 0 }], nextCursor: null })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/diary', name: 'diary', component: { template: '<div />' }, meta: { workspace: true, workspaceKind: 'diary', chromeStyle: 'workspace' } }],
    })
    await router.push('/diary')
    await router.isReady()
    const wrapper = mountHost(router)
    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'private'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    expect(document.body.querySelector('.palette-item')?.textContent).toContain('private diary snippet')

    diarySessionState.accessRef!.value = false
    await flushPromises()
    expect(document.body.querySelector('.palette')).toBeNull()
    expect(document.body.textContent).not.toContain('private diary snippet')
    expect(diarySearchOpenIntent.value).toBeNull()
    unmountHost(wrapper)
  })

  it.each(['lock', 'close'] as const)('aborts an ongoing Diary continuation on %s', async (action) => {
    let finish!: (page: { items: unknown[]; nextCursor: string | null }) => void
    diarySearch.mockResolvedValueOnce({ items: [], nextCursor: 'next' })
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/diary', name: 'diary', component: { template: '<div />' }, meta: { workspace: true, workspaceKind: 'diary', chromeStyle: 'workspace' } }],
    })
    await router.push('/diary')
    await router.isReady()
    const wrapper = mountHost(router)
    const host = wrapper.vm as unknown as { show: () => void; hide: () => void }
    host.show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = 'private'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    expect(diarySearch).toHaveBeenCalledTimes(2)
    const signal: AbortSignal = diarySearch.mock.calls[1]![3]
    expect(signal.aborted).toBe(false)

    if (action === 'lock') diarySessionState.accessRef!.value = false
    else host.hide()
    expect(signal.aborted).toBe(true)
    finish({ items: [{ date: '2026-11-15', snippet: 'stale private content' }], nextCursor: 'not-requested' })
    await flushPromises()
    expect(diarySearch).toHaveBeenCalledTimes(2)
    expect(document.body.querySelector('.palette')).toBeNull()
    expect(document.body.textContent).not.toContain('stale private content')
    unmountHost(wrapper)
  })

  it('groups Event and Todo hits and creates precise Diary navigation intents', async () => {
    diarySearch.mockResolvedValue({ items: [], nextCursor: null })
    diaryEventSearch.mockResolvedValueOnce({ items: [], nextCursor: 'later-event' }).mockResolvedValueOnce({ items: [{
      id: 'event-uuid', title: '买下第一套房', emoji: '🏠', type: 'milestone', targetDate: '2025-08-16',
      subtitle: '人生时刻 · 2025-08-16', snippet: '', match: 'title',
    }], nextCursor: null })
    diaryTaskSearch.mockResolvedValueOnce({ items: [], nextCursor: 'later-task' }).mockResolvedValueOnce({ items: [{
      id: 'task-uuid', kind: 'one-off', targetDate: '2025-08-20', title: '联系中介', completedAt: null,
      snippet: '', match: 'title',
    }], nextCursor: null })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/diary', name: 'diary', component: { template: '<div />' }, meta: { workspace: true, workspaceKind: 'diary', chromeStyle: 'workspace' } }],
    })
    await router.push('/diary')
    await router.isReady()
    const wrapper = mountHost(router)
    ;(wrapper.vm as unknown as { show: () => void }).show()
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('.palette-input input')!
    input.value = '买房'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushSearchDebounce()
    expect([...document.body.querySelectorAll('.palette-section-label')].map(label => label.textContent)).toEqual(['事件', '待办'])
    expect(diaryEventSearch).toHaveBeenLastCalledWith('买房', 20, 'later-event', expect.any(AbortSignal))
    expect(diaryTaskSearch).toHaveBeenLastCalledWith('买房', 20, 'later-task', expect.any(AbortSignal))

    document.body.querySelector<HTMLElement>('[role="option"]')?.click()
    await flushPromises()
    expect(diarySearchOpenIntent.value).toMatchObject({ kind: 'event', eventId: 'event-uuid', date: '2025-08-16' })
    expect(document.body.querySelector('.palette')).toBeNull()
    unmountHost(wrapper)
  })
})
