// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import NavBar from '../NavBar.vue'
import { VaultViewModeKey, type VaultViewMode } from '../../composables/vault/viewMode'
import { useI18n } from '../../composables/useI18n'
import { useTheme } from '../../composables/useTheme'
import { useScopeFilter } from '../../composables/vault/useScopeFilter'
import { __resetVaultLayoutState } from '../../composables/vault/useVaultLayout'
import { AppShellContextKey } from '../../composables/appShellContext'
import { CalendarEvent, ListCheck, MoodSmile } from '@vicons/tabler'

function installWorkspaceCompactMediaQuery(initialMatches: boolean) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  const queries = new Map<string, { matches: boolean; listeners: Set<(event: MediaQueryListEvent) => void>; query: MediaQueryList }>()
  let compact = initialMatches
  let phone = false
  const matches = (media: string) => media === '(max-width: 600px)' ? phone : media === '(max-width: 1199px)' ? compact : false
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((media: string) => {
      const existing = queries.get(media)
      if (existing) return existing.query
      const listeners = new Set<(event: MediaQueryListEvent) => void>()
      const query = {
        matches: matches(media),
        media,
        addEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener)),
        removeEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener)),
      } as unknown as MediaQueryList
      queries.set(media, { matches: query.matches, listeners, query })
      return query
    }),
  })

  return {
    resize(compactMatches: boolean, phoneMatches = false) {
      compact = compactMatches
      phone = phoneMatches
      for (const [media, state] of queries) {
        const next = matches(media)
        if (next === state.matches) continue
        state.matches = next
        Object.defineProperty(state.query, 'matches', { configurable: true, value: next })
        for (const listener of state.listeners) listener({ matches: next } as MediaQueryListEvent)
      }
    },
    restore() {
      if (originalDescriptor) Object.defineProperty(window, 'matchMedia', originalDescriptor)
      else Reflect.deleteProperty(window, 'matchMedia')
    },
  }
}

function makeViewModeApi(initial: VaultViewMode = 'edit') {
  const mode = ref<VaultViewMode>(initial)
  return {
    mode,
    set: (m: VaultViewMode) => { mode.value = m },
    toggle: vi.fn(() => { mode.value = mode.value === 'edit' ? 'read' : 'edit' }),
  }
}

function dispatchPointerEvent(
  target: Element,
  type: string,
  values: Record<string, string | number>,
) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(event, key, { configurable: true, value })
  }
  target.dispatchEvent(event)
}

function installSvgAnimationMock(options: { supportsBeginElement?: boolean } = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'animateMotion')
  const prototype = Object.getPrototypeOf(element) as object
  const originalBegin = Object.getOwnPropertyDescriptor(prototype, 'beginElement')
  const originalEnd = Object.getOwnPropertyDescriptor(prototype, 'endElement')
  const beginElement = vi.fn()
  Object.defineProperty(prototype, 'beginElement', {
    configurable: true,
    value: options.supportsBeginElement === false ? undefined : beginElement,
  })
  Object.defineProperty(prototype, 'endElement', { configurable: true, value: vi.fn() })

  return {
    beginElement,
    restore() {
      if (originalBegin) Object.defineProperty(prototype, 'beginElement', originalBegin)
      else Reflect.deleteProperty(prototype, 'beginElement')
      if (originalEnd) Object.defineProperty(prototype, 'endElement', originalEnd)
      else Reflect.deleteProperty(prototype, 'endElement')
    },
  }
}

function mountNavBar(
  initial: VaultViewMode = 'edit',
  zenModeBrandEntry?: { canEnter: () => boolean; enter: () => boolean },
  attachTo?: HTMLElement,
) {
  const api = makeViewModeApi(initial)
  const zenModeBrandTransitioning = ref(false)
  const provided: Record<symbol, unknown> = { [VaultViewModeKey as symbol]: api }
  if (zenModeBrandEntry) {
    provided[AppShellContextKey as symbol] = {
      settingsRequestTick: ref(0),
      diaryCalendarVisible: ref(false),
      zenModeBrandEntry: ref(zenModeBrandEntry),
      zenModeBrandTransitioning,
    }
  }
  const wrapper = mount(NavBar, {
    attachTo,
    props: { isVault: true },
    global: { provide: provided, stubs: { transition: false } },
  })
  return { wrapper, api, zenModeBrandTransitioning }
}

function clearWorkspacePickerTeleports(): void {
  document.body.querySelectorAll('.workspace-switcher-modal').forEach((modal) => {
    modal.closest('.n-modal-container, .v-binder-follower-container')?.remove()
  })
}

describe('NavBar — view-toggle button', () => {
  beforeEach(() => {
    useScopeFilter().activeScope.value = 'note'
    vi.clearAllMocks()
    useI18n().setLocale('en')
    useTheme().set('light')
    __resetVaultLayoutState()
  })
  afterEach(() => {
    clearWorkspacePickerTeleports()
    useI18n().setLocale('zh')
  })

  it('renders a view-toggle button', () => {
    const { wrapper } = mountNavBar()
    expect(wrapper.find('[data-testid="view-toggle"]').exists()).toBe(true)
  })

  it('places the theme toggle before the view toggle', () => {
    const { wrapper } = mountNavBar()
    expect(wrapper.findAll('.nav-actions > button').map((button) => (
      ['nav-search', 'global-ai-trigger', 'theme-toggle', 'view-toggle', 'note-layout-toggle']
        .find((className) => button.classes().includes(className))
    ))).toEqual([
      'nav-search',
      'global-ai-trigger',
      'theme-toggle',
      'view-toggle',
      'note-layout-toggle',
    ])
  })

  it('does not render a logout action in the top-right chrome', () => {
    const { wrapper } = mountNavBar()
    expect(wrapper.find('[data-testid="logout-button"]').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/log out/i)
  })

  it('keeps the top chrome busy without rendering a logout button', () => {
    const api = makeViewModeApi()
    const wrapper = mount(NavBar, {
      props: { isVault: true, logoutBusy: true },
      global: { provide: { [VaultViewModeKey as symbol]: api } },
    })
    expect(wrapper.find('.navbar').attributes('inert')).toBeDefined()
    expect(wrapper.find('.navbar').attributes('aria-busy')).toBe('true')
    expect(wrapper.find('[data-testid="logout-button"]').exists()).toBe(false)
  })

  it('clicking the button calls viewModeApi.toggle()', async () => {
    const { wrapper, api } = mountNavBar()
    await wrapper.find('[data-testid="view-toggle"]').trigger('click')
    expect(api.toggle).toHaveBeenCalledOnce()
  })

  it('shows the read icon in edit mode (offering "switch to read")', () => {
    const { wrapper } = mountNavBar('edit')
    expect(wrapper.find('[data-testid="view-toggle"]').attributes('aria-label')).toBe('Switch to read')
  })

  it('shows the edit icon in read mode (offering "switch to edit")', () => {
    const { wrapper } = mountNavBar('read')
    expect(wrapper.find('[data-testid="view-toggle"]').attributes('aria-label')).toBe('Switch to edit')
  })

  it('hides the view toggle on Vault Home until a document is open', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/note', name: 'note', component: { template: '<div />' } },
        { path: '/note/:pathMatch(.*)*', name: 'note-path', component: { template: '<div />' } },
      ],
    })
    await router.push('/note')
    await router.isReady()

    const api = makeViewModeApi()
    const wrapper = mount(NavBar, {
      props: { isVault: true },
      global: {
        plugins: [router],
        provide: { [VaultViewModeKey as symbol]: api },
      },
    })

    expect(wrapper.find('[data-testid="view-toggle"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="note-layout"]').exists()).toBe(true)

    await router.push('/note/inbox/kept-note')
    await nextTick()
    expect(wrapper.find('[data-testid="view-toggle"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('places the account entry in the navbar actions and forwards settings', async () => {
    const { wrapper } = mountNavBar()

    expect(wrapper.find('.nav-actions [data-testid="account-button"]').exists()).toBe(true)
    expect(wrapper.find('.nav-actions [data-testid="account-button"]').element.closest('.activity-bar')).toBeNull()

    await wrapper.find('[data-testid="account-button"]').trigger('click')
    await wrapper.find('[data-testid="account-settings"]').trigger('click')

    expect(wrapper.emitted('open-settings')).toHaveLength(1)
  })

  it('preserves search, theme, and panel action semantics and ARIA state', async () => {
    const { wrapper } = mountNavBar()
    const search = wrapper.get('.nav-search')
    const theme = wrapper.get('.theme-toggle')
    const layout = wrapper.get('[data-testid="note-layout"]')

    expect(search.attributes('aria-label')).toBe('Search')
    await search.trigger('click')
    expect(wrapper.emitted('open-search')).toHaveLength(1)

    expect(theme.attributes('aria-label')).toContain('Dark')
    await theme.trigger('click')
    expect(useTheme().theme.value).toBe('dark')
    expect(theme.attributes('aria-label')).toContain('Light')

    expect(layout.attributes('data-layout')).toBe('full')
    await layout.trigger('click')
    expect(layout.attributes('data-layout')).toBe('focus')
    await layout.trigger('click')
    expect(layout.attributes('data-layout')).toBe('full')
  })
})

describe('NavBar — workspace picker', () => {
  beforeEach(() => {
    useI18n().setLocale('en')
    useScopeFilter().activeScope.value = 'note'
  })
  afterEach(() => {
    clearWorkspacePickerTeleports()
    useI18n().setLocale('zh')
  })

  it('opens a centered workspace picker with a 2×2 set of named choices', async () => {
    const { wrapper } = mountNavBar()
    const trigger = wrapper.get('[data-testid="mobile-workspace-selector"]')

    expect(trigger.text()).toBe('笔记')
    expect(trigger.attributes('aria-haspopup')).toBe('dialog')
    await trigger.trigger('click')
    await flushPromises()

    const dialog = document.body.querySelector('.workspace-switcher-modal')
    const cards = [...document.body.querySelectorAll<HTMLButtonElement>('.workspace-switcher-card')]
    expect(dialog).not.toBeNull()
    expect(cards.map((card) => card.textContent?.trim())).toEqual(['笔记', '日程', '账本', '白板'])
    expect(cards.filter((card) => card.getAttribute('aria-current') === 'page').map((card) => card.textContent?.trim()))
      .toEqual(['笔记'])
    expect(cards[0]?.classList.contains('is-active')).toBe(true)
    wrapper.unmount()
  })

  it('closes when the current workspace is selected without navigating again', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/note', name: 'note', component: { template: '<div />' } }],
    })
    await router.push('/note')
    const push = vi.spyOn(router, 'push')
    const wrapper = mount(NavBar, {
      props: { workspaceKind: 'vault' },
      global: { plugins: [router] },
    })
    const trigger = wrapper.get('[data-testid="mobile-workspace-selector"]')

    await trigger.trigger('click')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-workspace="note"]')?.click()
    await flushPromises()

    expect(push).not.toHaveBeenCalled()
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(router.currentRoute.value.name).toBe('note')
    wrapper.unmount()
  })

  it('shows Diary controls after unlocking and offers locking from the account menu', async () => {
    const appShell = {
      settingsRequestTick: ref(0),
      diaryViewMode: ref<'diary' | 'events' | 'tasks'>('diary'),
      diaryViewToggleCommand: ref(vi.fn()),
    }
    const wrapper = mount(NavBar, {
      props: { workspaceKind: 'diary', diaryUnlocked: false },
      global: { provide: { [AppShellContextKey as symbol]: appShell }, stubs: { transition: false } },
    })

    expect(wrapper.find('[data-testid="global-ai-trigger"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="diary-view-mode-diary"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="diary-event-list-toggle"]').exists()).toBe(false)

    await wrapper.setProps({ diaryUnlocked: true })

    expect(wrapper.find('[data-testid="global-ai-trigger"]').exists()).toBe(false)
    expect(wrapper.findAll('.diary-view-toggle')).toHaveLength(3)
    expect(wrapper.find('[data-testid="diary-event-list-toggle"]').exists()).toBe(false)

    await wrapper.get('[data-testid="account-button"]').trigger('click')
    await wrapper.get('[data-testid="account-lock-diary"]').trigger('click')

    expect(wrapper.emitted('lock-diary')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows three independent Diary view buttons and selects the requested mode', async () => {
    const diaryViewMode = ref<'diary' | 'events' | 'tasks'>('diary')
    const selectView = vi.fn()
    const appShell = {
      settingsRequestTick: ref(0),
      diaryViewMode,
      diaryViewToggleCommand: ref(selectView),
    }
    const wrapper = mount(NavBar, {
      props: { workspaceKind: 'diary', diaryUnlocked: true },
      global: { provide: { [AppShellContextKey as symbol]: appShell }, stubs: { transition: false } },
    })
    const diary = wrapper.get('[data-testid="diary-view-mode-diary"]')
    const events = wrapper.get('[data-testid="diary-view-mode-events"]')
    const tasks = wrapper.get('[data-testid="diary-view-mode-tasks"]')
    expect(wrapper.find('[data-testid="global-ai-trigger"]').exists()).toBe(false)
    expect(wrapper.findAll('.diary-view-toggle')).toHaveLength(3)
    expect(wrapper.findComponent(MoodSmile).exists()).toBe(true)
    expect(wrapper.findComponent(CalendarEvent).exists()).toBe(true)
    expect(wrapper.findComponent(ListCheck).exists()).toBe(true)
    expect(diary.attributes('aria-label')).toBe('日记视图')
    expect(events.attributes('aria-label')).toBe('事件视图')
    expect(tasks.attributes('aria-label')).toBe('待办视图')
    expect(diary.attributes('aria-pressed')).toBe('true')
    expect(events.attributes('aria-pressed')).toBe('false')

    await events.trigger('click')
    expect(selectView).toHaveBeenCalledWith('events')
    diaryViewMode.value = 'events'
    await nextTick()
    expect(diary.attributes('aria-pressed')).toBe('false')
    expect(events.attributes('aria-pressed')).toBe('true')

    await tasks.trigger('click')
    expect(selectView).toHaveBeenLastCalledWith('tasks')
    diaryViewMode.value = 'tasks'
    await nextTick()
    expect(tasks.attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })

  it('uses the Ledger workspace card to open the canonical Ledger route', async () => {
    const api = makeViewModeApi()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/note', name: 'note', component: { template: '<div />' } },
        { path: '/ledger', name: 'ledger', component: { template: '<div />' } },
      ],
    })
    await router.push('/note')
    await router.isReady()

    const wrapper = mount(NavBar, {
      props: { isVault: true },
      global: {
        plugins: [router],
        provide: { [VaultViewModeKey as symbol]: api },
      },
    })

    await wrapper.get('[data-testid="mobile-workspace-selector"]').trigger('click')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-workspace="ledger"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(router.currentRoute.value.name).toBe('ledger')
  })

  it('keeps the shared workspace chrome on the Ledger route', async () => {
    const api = makeViewModeApi()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/note', name: 'note', component: { template: '<div />' } },
        { path: '/ledger', name: 'ledger', component: { template: '<div />' } },
      ],
    })
    await router.push('/ledger')
    await router.isReady()

    const wrapper = mount(NavBar, {
      props: { isVault: true },
      global: {
        plugins: [router],
        provide: { [VaultViewModeKey as symbol]: api },
      },
    })

    expect(wrapper.find('.navbar').classes()).toContain('is-vault')
    expect(wrapper.get('[data-testid="mobile-workspace-selector"]').text()).toBe('账本')
    expect(wrapper.find('.nav-search').exists()).toBe(false)
    expect(wrapper.find('[data-testid="view-toggle"]').exists()).toBe(false)
    expect(wrapper.find('.right-rail-toggle').exists()).toBe(false)
    expect(wrapper.find('[data-testid="account-button"]').exists()).toBe(true)

    await wrapper.get('[data-testid="mobile-workspace-selector"]').trigger('click')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-workspace="note"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(router.currentRoute.value.name).toBe('note')
    expect(useScopeFilter().activeScope.value).toBe('note')
    wrapper.unmount()
  })

  it('hides global search when Ledger passes its explicit workspace kind', () => {
    const wrapper = mount(NavBar, {
      props: { workspaceKind: 'ledger' },
    })

    expect(wrapper.find('.nav-search').exists()).toBe(false)
    wrapper.unmount()
  })

  it('only renders the workspace picker trigger in workspace chrome', () => {
    const api = makeViewModeApi()
    const wrapper = mount(NavBar, {
      props: { isVault: false },
      global: {
        provide: { [VaultViewModeKey as symbol]: api },
      },
    })

    expect(wrapper.find('.workspace-navigation').exists()).toBe(false)
    expect(wrapper.find('.mobile-workspace-selector').exists()).toBe(false)
  })

  it('renders Board as current and switches to Note from the shared picker', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/board', name: 'board', component: { template: '<div />' } },
        { path: '/note', name: 'note', component: { template: '<div />' } },
      ],
    })
    await router.push('/board')
    await router.isReady()

    const wrapper = mount(NavBar, {
      props: { workspaceKind: 'board' },
      global: { plugins: [router] },
    })

    expect(wrapper.find('.navbar').classes()).toContain('is-workspace')
    expect(wrapper.get('[data-testid="mobile-workspace-selector"]').text()).toBe('白板')
    expect(wrapper.find('[data-testid="global-ai-trigger"]').exists()).toBe(false)
    await wrapper.get('[data-testid="mobile-workspace-selector"]').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[data-workspace="board"]')?.getAttribute('aria-current')).toBe('page')
    expect(wrapper.find('[data-testid="view-toggle"]').exists()).toBe(false)
    expect(wrapper.find('.left-panel-toggle').exists()).toBe(false)
    await wrapper.find('.nav-search').trigger('click')
    expect(wrapper.emitted('open-search')).toHaveLength(1)
    document.body.querySelector<HTMLButtonElement>('[data-workspace="note"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(router.currentRoute.value.name).toBe('note')
    expect(useScopeFilter().activeScope.value).toBe('note')
    wrapper.unmount()
  })
})

describe('NavBar — brand constellation', () => {
  async function advanceAnimation(ms: number) {
    await vi.advanceTimersByTimeAsync(ms)
    await nextTick()
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    useTheme().set('light')
  })

  it('opens after hovering the brand for three seconds', async () => {
    const { wrapper } = mountNavBar()
    const brand = wrapper.find('.brand')

    await brand.trigger('pointerenter', { pointerType: 'mouse' })
    vi.advanceTimersByTime(2999)
    await nextTick()
    expect(wrapper.find('.brand-constellation').exists()).toBe(false)

    vi.advanceTimersByTime(1)
    await nextTick()
    expect(wrapper.find('.brand-constellation').exists()).toBe(true)
    expect(wrapper.find('.brand-decoration').attributes('data-phase')).toBe('black')
    expect(wrapper.find('.brand-decoration-mark').exists()).toBe(false)
    expect(wrapper.findAll('.brand-network-node')).toHaveLength(0)
    expect(wrapper.find('.brand').element.tagName).toBe('BUTTON')
  })

  it('keeps the product-specific brand button as the home route action', async () => {
    const api = makeViewModeApi()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/note', name: 'note', component: { template: '<div />' } },
      ],
    })
    await router.push('/note')
    await router.isReady()
    const wrapper = mount(NavBar, {
      props: { isVault: true },
      global: {
        plugins: [router],
        provide: { [VaultViewModeKey as symbol]: api },
      },
    })

    await wrapper.get('.brand').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('home')
    wrapper.unmount()
  })

  it('closes when the pointer leaves the brand', async () => {
    const { wrapper } = mountNavBar()
    const brand = wrapper.find('.brand')

    await brand.trigger('pointerenter', { pointerType: 'mouse' })
    vi.advanceTimersByTime(3000)
    await nextTick()
    await brand.trigger('pointerleave', { pointerType: 'mouse' })

    expect(wrapper.find('.brand-constellation').exists()).toBe(false)
  })

  it('still allows pointerleave to cancel a running eligible virtue journey', async () => {
    const smil = installSvgAnimationMock({ supportsBeginElement: false })
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => true, enter })
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3800)
      expect(wrapper.find('.brand-network-virtue-primary').text()).toBe('勇气')
      await wrapper.get('.brand').trigger('pointerleave', { pointerType: 'mouse' })
      expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      expect(enter).not.toHaveBeenCalled()
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it.each(['Escape', 'blur'])('cleans the body cursor class on %s', async (event) => {
    const { wrapper } = mountNavBar()
    await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
    vi.advanceTimersByTime(3000)
    await nextTick()
    expect(document.body.classList.contains('brand-constellation-active')).toBe(true)
    if (event === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    else window.dispatchEvent(new Event('blur'))
    expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    wrapper.unmount()
  })

  it('cleans the body cursor class when the document becomes hidden', async () => {
    const { wrapper } = mountNavBar()
    await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
    vi.advanceTimersByTime(3000)
    await nextTick()
    expect(document.body.classList.contains('brand-constellation-active')).toBe(true)

    const originalHidden = document.hidden
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    Object.defineProperty(document, 'hidden', { configurable: true, value: originalHidden })
    wrapper.unmount()
  })

  it('cleans the body cursor class when the route changes', async () => {
    const api = makeViewModeApi()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/note', component: { template: '<div />' } },
      ],
    })
    const wrapper = mount(NavBar, {
      props: { isVault: true },
      global: {
        plugins: [router],
        provide: { [VaultViewModeKey as symbol]: api },
      },
    })
    await router.push('/')
    await router.isReady()
    await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
    vi.advanceTimersByTime(3000)
    await nextTick()
    expect(document.body.classList.contains('brand-constellation-active')).toBe(true)

    await router.push('/note')
    await nextTick()
    expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    wrapper.unmount()
  })

  it('cleans the body cursor class on unmount and before the delay fires', async () => {
    const { wrapper } = mountNavBar()
    await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
    wrapper.unmount()
    vi.advanceTimersByTime(3000)
    expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
  })

  it('forms Courage from the first point, then delivers each virtue on arrival before entering Zen Mode', async () => {
    useI18n().setLocale('zh')
    const smil = installSvgAnimationMock()
    const enter = vi.fn(() => true)
    const canEnter = vi.fn(() => true)
    const { wrapper, zenModeBrandTransitioning } = mountNavBar('edit', { canEnter, enter })
    try {
      await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3000)
      const journey = wrapper.get('.brand-journey')
      const core = wrapper.get('.brand-journey-core').element
      expect(journey.attributes('data-phase')).toBe('black')
      expect(wrapper.find('.brand-journey-round').exists()).toBe(false)
      expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
      expect(wrapper.get('.brand-journey-core').classes()).toContain('is-hidden')
      expect(wrapper.find('.brand-network').exists()).toBe(false)
      await advanceAnimation(299)
      expect(wrapper.find('.brand-journey-round').exists()).toBe(false)
      await advanceAnimation(1)
      expect(journey.attributes('data-phase')).toBe('appearing')
      expect(wrapper.get('.brand-journey-round').attributes('data-virtue')).toBe('courage')
      expect(wrapper.get('.brand-journey-round').attributes('data-virtue-color')).toBe('#6270AC')
      expect(smil.beginElement).not.toHaveBeenCalled()
      await advanceAnimation(400)
      expect(journey.attributes('data-phase')).toBe('moving')
      expect(smil.beginElement).toHaveBeenCalledOnce()
      expect(wrapper.get('.brand-journey-flight').classes()).toContain('is-moving')
      expect(wrapper.findAll('.brand-journey-glow circle')).toHaveLength(2)
      expect(wrapper.get('.brand-journey-glow-inner').attributes('filter')).toBe('url(#brand-point-glow-inner)')
      expect(wrapper.get('.brand-journey-glow-outer').attributes('filter')).toBe('url(#brand-point-glow-outer)')
      expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
      const firstMotion = wrapper.get('animateMotion')
      expect(firstMotion.attributes('dur')).toBe('900ms')
      expect(firstMotion.attributes('calcMode')).toBe('spline')
      expect(firstMotion.attributes('keySplines')).toBe('0.45 0 0.35 1')
      expect(firstMotion.attributes('path')).toBe('M 0 0 L 0 355')
      await advanceAnimation(599)
      expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
      await advanceAnimation(1)
      expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
      expect(wrapper.get('.brand-journey-core').classes()).toContain('is-forming')
      await advanceAnimation(300)
      firstMotion.element.dispatchEvent(new Event('endEvent'))
      await nextTick()
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('勇气')
      expect(wrapper.get('.brand-network-virtue-subtitle').text()).toBe('Courage')
      expect(journey.attributes('data-phase')).toBe('forming')
      expect(wrapper.get('.brand-journey-flight').classes()).toContain('is-forming')
      firstMotion.element.dispatchEvent(new Event('endEvent'))
      await advanceAnimation(600)
      expect(wrapper.find('.brand-journey-round').exists()).toBe(false)
      expect(wrapper.get('.brand-journey-core').classes()).toContain('is-steady')
      await advanceAnimation(699)
      expect(smil.beginElement).toHaveBeenCalledOnce()
      await advanceAnimation(1)

      const virtues = [
        'courage', 'honesty', 'reflection', 'humility', 'kindness',
        'patience', 'restraint', 'focus', 'clarity',
      ]
      const colors = [
        '#6270AC', '#6977B7', '#7280C2', '#7D89CD', '#8992D6',
        '#969CE0', '#A5A8E9', '#B3B3F1', '#C4C1FA',
      ]
      const chineseWords = ['勇气', '诚实', '自省', '谦逊', '善意', '耐心', '克制', '专注', '清明']
      const englishWords = ['Courage', 'Honesty', 'Reflection', 'Humility', 'Kindness', 'Patience', 'Restraint', 'Focus', 'Clarity']
      for (let index = 1; index < chineseWords.length; index += 1) {
        const round = wrapper.get('.brand-journey-round')
        expect(wrapper.findAll('.brand-journey-point')).toHaveLength(1)
        expect(round.attributes('data-virtue')).toBe(virtues[index])
        expect(round.attributes('data-virtue-color')).toBe(colors[index])
        expect(wrapper.get('.brand-network-virtue-primary').text()).toBe(chineseWords[index - 1])
        await advanceAnimation(250)
        const motion = wrapper.get('animateMotion')
        expect(motion.attributes('dur')).toBe('850ms')
        expect(smil.beginElement).toHaveBeenCalledTimes(index + 1)
        // Travel does not advance the word; only this round's arrival does.
        await advanceAnimation(850)
        expect(wrapper.get('.brand-network-virtue-primary').text()).toBe(chineseWords[index - 1])
        motion.element.dispatchEvent(new Event('endEvent'))
        await nextTick()
        expect(wrapper.findAll('.brand-network-virtue')).toHaveLength(1)
        motion.element.dispatchEvent(new Event('endEvent'))
        firstMotion.element.dispatchEvent(new Event('endEvent'))
        await advanceAnimation(300)
        expect(wrapper.findAll('.brand-network-virtue')).toHaveLength(1)
        expect(wrapper.get('.brand-network-virtue-primary').text()).toBe(chineseWords[index])
        expect(wrapper.get('.brand-network-virtue-subtitle').text()).toBe(englishWords[index])
        expect(wrapper.get('.brand-journey-core').element).toBe(core)
        expect(enter).not.toHaveBeenCalled()
        if (index < chineseWords.length - 1) await advanceAnimation(500)
      }

      expect(smil.beginElement).toHaveBeenCalledTimes(9)
      const finalWord = wrapper.find('.brand-network-virtue[data-word="brand.virtue.clarity"]')
      expect(finalWord.get('.brand-network-virtue-primary').text()).toBe('清明')
      expect(wrapper.get('.brand-journey-core').classes()).toContain('is-steady')
      expect(wrapper.findAll('.brand-journey-rim circle').map((arc) => arc.attributes('stroke'))).toEqual(colors)
      await advanceAnimation(499)
      expect(enter).not.toHaveBeenCalled()
      expect(journey.attributes('data-phase')).toBe('final')
      await advanceAnimation(1)
      expect(journey.attributes('data-phase')).toBe('merging')
      expect(wrapper.get('.brand-journey-rim').classes()).toContain('is-unified')
      expect(wrapper.find('.brand-journey-point').exists()).toBe(false)
      await advanceAnimation(900)
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('归一')
      expect(wrapper.get('.brand-network-virtue-subtitle').text()).toBe('Oneness')
      expect(wrapper.get('.brand-journey-rim').classes()).toContain('is-fracturing')
      expect(wrapper.findAll('.brand-journey-rim circle')).toHaveLength(9)
      expect(wrapper.get('.brand-journey-core').classes()).toContain('is-fracturing')
      expect(smil.beginElement).toHaveBeenCalledTimes(9)
      await advanceAnimation(1499)
      expect(enter).not.toHaveBeenCalled()
      expect(wrapper.find('.brand-constellation').exists()).toBe(true)
      await advanceAnimation(1)
      expect(enter).toHaveBeenCalledOnce()
      expect(zenModeBrandTransitioning.value).toBe(true)
      await wrapper.get('.brand').trigger('pointerleave', { pointerType: 'mouse' })
      expect(zenModeBrandTransitioning.value).toBe(true)
      await advanceAnimation(600)
      await flushPromises()
      expect(canEnter).toHaveBeenCalled()
      expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      expect(enter).toHaveBeenCalledOnce()
      expect(zenModeBrandTransitioning.value).toBe(false)
    } finally {
      wrapper.unmount()
      smil.restore()
      useI18n().setLocale('zh')
    }
  })

  it('keeps both languages together regardless of the application locale', async () => {
    useI18n().setLocale('en')
    const smil = installSvgAnimationMock()
    const { wrapper } = mountNavBar('edit', { canEnter: () => true, enter: vi.fn(() => true) })
    try {
      await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3700)
      expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
      await advanceAnimation(600)
      expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
      await advanceAnimation(300)
      wrapper.get('animateMotion').element.dispatchEvent(new Event('endEvent'))
      await advanceAnimation(1550)
      expect(wrapper.get('.brand-journey-round').attributes('data-virtue')).toBe('honesty')
      expect(wrapper.find('.brand-network-virtue-primary').text()).toBe('勇气')
      expect(wrapper.find('.brand-network-virtue-subtitle').text()).toBe('Courage')
      useI18n().setLocale('zh')
      await advanceAnimation(850)
      wrapper.get('animateMotion').element.dispatchEvent(new Event('endEvent'))
      await advanceAnimation(300)
      expect(wrapper.findAll('.brand-network-virtue')).toHaveLength(1)
      expect(wrapper.find('.brand-network-virtue-primary').text()).toBe('诚实')
      expect(wrapper.find('.brand-network-virtue-subtitle').text()).toBe('Honesty')
      expect(wrapper.text()).not.toContain('Nine Virtues')
    } finally {
      wrapper.unmount()
      smil.restore()
      useI18n().setLocale('zh')
    }
  })

  it('cancels the Oneness hold without a delayed or inherited entry', async () => {
    const smil = installSvgAnimationMock({ supportsBeginElement: false })
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => true, enter })
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(5850)
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('归一')
      expect(wrapper.find('.brand-journey-point').exists()).toBe(false)
      window.dispatchEvent(new Event('blur'))
      await advanceAnimation(30000)
      expect(enter).not.toHaveBeenCalled()
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3700)
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('勇气')
      expect(wrapper.get('.brand-network-virtue-subtitle').text()).toBe('Courage')
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it('cleans up the transition if the window blurs during the Zen reveal', async () => {
    const smil = installSvgAnimationMock({ supportsBeginElement: false })
    const enter = vi.fn(() => true)
    const canEnter = vi.fn(() => true)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const { wrapper, zenModeBrandTransitioning } = mountNavBar('edit', { canEnter, enter }, container)
    try {
      await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(7350)
      expect(container.querySelector('.brand-network-virtue-primary')?.textContent).toBe('归一')
      expect(container.querySelector('.brand-constellation')?.classList.contains('brand-constellation-leave-active')).toBe(true)
      expect(enter).toHaveBeenCalledOnce()
      expect(zenModeBrandTransitioning.value).toBe(true)

      window.dispatchEvent(new Event('blur'))
      await nextTick()
      await advanceAnimation(600)
      await flushPromises()
      expect(enter).toHaveBeenCalledOnce()
      expect(zenModeBrandTransitioning.value).toBe(false)
      expect(container.querySelector('.brand-constellation')).toBeNull()
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    } finally {
      wrapper.unmount()
      container.remove()
      smil.restore()
    }
  })

  it('restores the normal layout when Zen entry fails after the Oneness hold', async () => {
    const smil = installSvgAnimationMock({ supportsBeginElement: false })
    const enter = vi.fn(() => false)
    const { wrapper, zenModeBrandTransitioning } = mountNavBar('edit', { canEnter: () => true, enter })
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(7350)
      expect(enter).toHaveBeenCalledOnce()
      expect(zenModeBrandTransitioning.value).toBe(false)
      expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      await advanceAnimation(500)
      await flushPromises()
      expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it.each(['visibilitychange', 'unmount'] as const)('releases the final handoff on %s', async (reason) => {
    const smil = installSvgAnimationMock({ supportsBeginElement: false })
    const enter = vi.fn(() => true)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const { wrapper, zenModeBrandTransitioning } = mountNavBar('edit', { canEnter: () => true, enter }, container)
    const originalHidden = document.hidden
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(7350)
      expect(enter).toHaveBeenCalledOnce()
      expect(zenModeBrandTransitioning.value).toBe(true)

      if (reason === 'visibilitychange') {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        document.dispatchEvent(new Event('visibilitychange'))
        await advanceAnimation(500)
        expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      } else {
        wrapper.unmount()
      }

      expect(zenModeBrandTransitioning.value).toBe(false)
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, value: originalHidden })
      wrapper.unmount()
      container.remove()
      smil.restore()
    }
  })

  it('clears the final handoff when the route changes beneath the curtain', async () => {
    const smil = installSvgAnimationMock({ supportsBeginElement: false })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/note', component: { template: '<div />' } },
        { path: '/other', component: { template: '<div />' } },
      ],
    })
    await router.push('/note')
    await router.isReady()
    const zenModeBrandTransitioning = ref(false)
    const zenModeActive = ref(false)
    const wrapper = mount(NavBar, {
      props: { isVault: true },
      global: {
        plugins: [router],
        provide: {
          [VaultViewModeKey as symbol]: makeViewModeApi(),
          [AppShellContextKey as symbol]: {
            settingsRequestTick: ref(0),
            diaryCalendarVisible: ref(false),
            zenModeBrandEntry: ref({
              canEnter: () => true,
              enter: () => {
                zenModeActive.value = true
                return true
              },
            }),
            zenModeBrandTransitioning,
          },
        },
      },
    })
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(7350)
      expect(zenModeActive.value).toBe(true)
      expect(zenModeBrandTransitioning.value).toBe(true)

      await router.push('/other')
      await nextTick()
      expect(zenModeBrandTransitioning.value).toBe(false)
      await advanceAnimation(500)
      expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it.each([0, 300, 700, 3000])('cancels the journey %i ms after opening without delayed progression', async (elapsed) => {
    const smil = installSvgAnimationMock()
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => true, enter })
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3000 + elapsed)
      window.dispatchEvent(new Event('blur'))
      await nextTick()
      const launches = smil.beginElement.mock.calls.length
      await advanceAnimation(30000)
      expect(smil.beginElement).toHaveBeenCalledTimes(launches)
      expect(enter).not.toHaveBeenCalled()
      expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it.each(['eligibility loss', 'unmount'])('cleans a running journey after %s', async (reason) => {
    const smil = installSvgAnimationMock()
    const eligible = ref(true)
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => eligible.value, enter })
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3700)
      expect(smil.beginElement).toHaveBeenCalledOnce()
      if (reason === 'eligibility loss') eligible.value = false
      else wrapper.unmount()
      await nextTick()
      await advanceAnimation(30000)
      expect(smil.beginElement).toHaveBeenCalledOnce()
      expect(enter).not.toHaveBeenCalled()
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    } finally {
      if (reason !== 'unmount') wrapper.unmount()
      smil.restore()
    }
  })

  it('ignores a late particle endEvent from a cancelled animation after a new run starts', async () => {
    const smil = installSvgAnimationMock()
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => true, enter })
    try {
      const brand = wrapper.get('.brand')
      await brand.trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3700)
      const oldMotion = wrapper.get('animateMotion').element

      window.dispatchEvent(new Event('blur'))
      await nextTick()
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
      oldMotion.dispatchEvent(new Event('endEvent'))
      expect(enter).not.toHaveBeenCalled()
      await advanceAnimation(600)

      await brand.trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3700)
      expect(smil.beginElement).toHaveBeenCalledTimes(2)
      oldMotion.dispatchEvent(new Event('endEvent'))
      expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
      expect(wrapper.get('.brand-journey').attributes('data-phase')).toBe('moving')

      wrapper.get('animateMotion').element.dispatchEvent(new Event('endEvent'))
      await nextTick()
      expect(wrapper.find('.brand-network-virtue-primary').text()).toBe('勇气')
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it.each(['light', 'dark'] as const)('keeps the desktop constellation geometric decoration in %s theme', async (theme) => {
    useTheme().set(theme)
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => false, enter })
    await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
    vi.advanceTimersByTime(3000)
    await nextTick()
    expect(wrapper.get('.brand-decoration').attributes('data-phase')).toBe('black')
    await advanceAnimation(300)
    expect(wrapper.find('.brand-decoration-core').exists()).toBe(true)
    expect(wrapper.find('.brand-decoration-point').exists()).toBe(true)
    expect(wrapper.findAll('.brand-network-node')).toHaveLength(0)
    expect(wrapper.find('image[href="/brain.svg"]').exists()).toBe(false)
    expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
    await advanceAnimation(2200)
    expect(wrapper.find('.brand-constellation').exists()).toBe(false)
    expect(enter).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('never enters Zen if decoration gains eligibility during its finite playback', async () => {
    const eligible = ref(false)
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => eligible.value, enter })
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3000)
      eligible.value = true
      await advanceAnimation(2500)
      expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      expect(enter).not.toHaveBeenCalled()
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('does not allow the logo image to open native context menus or start a drag', async () => {
    const { wrapper } = mountNavBar()
    const brand = wrapper.get('.brand')
    const logo = brand.get('.brand-logo')
    expect(logo.attributes('draggable')).toBe('false')

    // The browser may fire contextmenu after pointercancel has cleared its
    // state, or target the image rather than the surrounding button.
    dispatchPointerEvent(logo.element, 'pointerdown', {
      pointerType: 'touch', pointerId: 58, clientX: 18, clientY: 18,
    })
    dispatchPointerEvent(logo.element, 'pointercancel', { pointerType: 'touch', pointerId: 58 })
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    logo.element.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)

    const drag = new Event('dragstart', { bubbles: true, cancelable: true })
    logo.element.dispatchEvent(drag)
    expect(drag.defaultPrevented).toBe(true)
    const select = new Event('selectstart', { bubbles: true, cancelable: true })
    logo.element.dispatchEvent(select)
    expect(select.defaultPrevented).toBe(true)

    // Suppressing the browser menu must not change a deliberate Zen long
    // press into home navigation or prevent the usual three-second gesture.
    dispatchPointerEvent(brand.element, 'pointerdown', {
      pointerType: 'touch', pointerId: 59, clientX: 18, clientY: 18,
    })
    await advanceAnimation(3000)
    expect(wrapper.find('.brand-constellation').exists()).toBe(true)
    wrapper.unmount()
  })

  it('cancels an unfinished touch long press when the finger moves or is cancelled', async () => {
    const { wrapper } = mountNavBar()
    const brand = wrapper.find('.brand')

    dispatchPointerEvent(brand.element, 'pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 20, clientY: 30 })
    dispatchPointerEvent(brand.element, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 33, clientY: 30 })
    vi.advanceTimersByTime(3000)
    await nextTick()
    expect(wrapper.find('.brand-constellation').exists()).toBe(false)

    dispatchPointerEvent(brand.element, 'pointerdown', { pointerType: 'touch', pointerId: 8, clientX: 20, clientY: 30 })
    dispatchPointerEvent(brand.element, 'pointercancel', { pointerType: 'touch', pointerId: 8 })
    vi.advanceTimersByTime(3000)
    await nextTick()
    expect(wrapper.find('.brand-constellation').exists()).toBe(false)
    wrapper.unmount()
  })

  it('lets a short touch continue to click and consumes the click after a recognized long press', async () => {
    const { wrapper } = mountNavBar()
    const brand = wrapper.find('.brand')

    dispatchPointerEvent(brand.element, 'pointerdown', { pointerType: 'touch', pointerId: 9, clientX: 20, clientY: 30 })
    vi.advanceTimersByTime(2999)
    dispatchPointerEvent(brand.element, 'pointerup', { pointerType: 'touch', pointerId: 9 })
    vi.advanceTimersByTime(1)
    await nextTick()
    expect(wrapper.find('.brand-constellation').exists()).toBe(false)

    dispatchPointerEvent(brand.element, 'pointerdown', { pointerType: 'touch', pointerId: 10, clientX: 20, clientY: 30 })
    vi.advanceTimersByTime(3000)
    await nextTick()
    expect(wrapper.find('.brand-constellation').exists()).toBe(true)
    dispatchPointerEvent(brand.element, 'pointerup', { pointerType: 'touch', pointerId: 10 })
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    brand.element.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(wrapper.find('.brand-constellation').exists()).toBe(true)
    wrapper.unmount()
  })

  it.each([
    { name: 'Ledger', path: '/ledger', scope: 'ledger' as const, diaryCalendarVisible: false },
    { name: 'Diary Calendar', path: '/note', scope: 'diary' as const, diaryCalendarVisible: true },
    { name: 'Vault blank page', path: '/note', scope: 'note' as const, diaryCalendarVisible: false },
  ])('closes a released touch constellation after its decorative animation on $name', async ({ path, scope, diaryCalendarVisible }) => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/ledger', component: { template: '<div />' } },
        { path: '/note', component: { template: '<div />' } },
      ],
    })
    await router.push(path)
    await router.isReady()
    useScopeFilter().activeScope.value = scope
    const wrapper = mount(NavBar, {
      // The legacy Vault prop lets the real /ledger route select its Ledger
      // presentation while keeping this test's mount prop type uniform.
      props: { isVault: true, diaryUnlocked: diaryCalendarVisible },
      global: {
        plugins: [router],
        stubs: { transition: false },
        provide: {
          [VaultViewModeKey as symbol]: makeViewModeApi(),
          [AppShellContextKey as symbol]: {
            settingsRequestTick: ref(0),
            diaryCalendarVisible: ref(diaryCalendarVisible),
            zenModeBrandEntry: ref({ canEnter: () => false, enter: vi.fn(() => true) }),
          },
        },
      },
    })
    const brand = wrapper.get('.brand')
    const originalPath = router.currentRoute.value.fullPath
    try {
      dispatchPointerEvent(brand.element, 'pointerdown', { pointerType: 'touch', pointerId: 31, clientX: 20, clientY: 30 })
      await vi.advanceTimersByTimeAsync(3000)
      await nextTick()
      expect(wrapper.find('.brand-constellation').exists()).toBe(true)
      expect(document.body.classList.contains('brand-constellation-active')).toBe(true)

      // The touch contact ends as soon as recognition succeeds; the visible
      // constellation's source remains touch until its own completion.
      dispatchPointerEvent(brand.element, 'pointerup', { pointerType: 'touch', pointerId: 31 })
      expect(wrapper.find('.brand-constellation').exists()).toBe(true)
      await advanceAnimation(2500)
      await flushPromises()

      expect(wrapper.find('.brand-constellation').exists()).toBe(false)
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
      expect(router.currentRoute.value.fullPath).toBe(originalPath)

      dispatchPointerEvent(brand.element, 'pointerdown', { pointerType: 'touch', pointerId: 32, clientX: 20, clientY: 30 })
      await vi.advanceTimersByTimeAsync(3000)
      await nextTick()
      expect(wrapper.find('.brand-constellation').exists()).toBe(true)
    } finally {
      wrapper.unmount()
      expect(document.body.classList.contains('brand-constellation-active')).toBe(false)
      useScopeFilter().activeScope.value = 'note'
    }
  })

  it('keeps click suppression separate from the touch animation and clears stale suppression on the next pointer sequence', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/note', component: { template: '<div />' } },
      ],
    })
    await router.push('/note')
    await router.isReady()
    const wrapper = mount(NavBar, {
      props: { isVault: true },
      global: {
        plugins: [router],
        stubs: { transition: false },
        provide: {
          [VaultViewModeKey as symbol]: makeViewModeApi(),
          [AppShellContextKey as symbol]: {
            settingsRequestTick: ref(0),
            diaryCalendarVisible: ref(false),
            zenModeBrandEntry: ref({ canEnter: () => false, enter: vi.fn(() => true) }),
          },
        },
      },
    })
    const brand = wrapper.get('.brand')
    try {
      dispatchPointerEvent(brand.element, 'pointerdown', { pointerType: 'touch', pointerId: 41, clientX: 20, clientY: 30 })
      await vi.advanceTimersByTimeAsync(3000)
      dispatchPointerEvent(brand.element, 'pointerup', { pointerType: 'touch', pointerId: 41 })
      const compatibilityClick = new MouseEvent('click', { bubbles: true, cancelable: true })
      brand.element.dispatchEvent(compatibilityClick)
      expect(compatibilityClick.defaultPrevented).toBe(true)
      expect(router.currentRoute.value.fullPath).toBe('/note')
      expect(wrapper.find('.brand-constellation').exists()).toBe(true)

      // A new normal pointer interaction cannot inherit suppression if the
      // browser did not emit a compatibility click for the prior long press.
      dispatchPointerEvent(brand.element, 'pointerdown', { pointerType: 'mouse', pointerId: 42 })
      brand.element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      await flushPromises()
      expect(router.currentRoute.value.fullPath).toBe('/')
    } finally {
      wrapper.unmount()
    }
  })

  it('recovers when SMIL beginElement exists but the particle endEvent is missing', async () => {
    const smil = installSvgAnimationMock()
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => true, enter })
    try {
      await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3700)
      expect(smil.beginElement).toHaveBeenCalledTimes(1)
      await advanceAnimation(1079)
      expect(wrapper.get('.brand-journey').attributes('data-phase')).toBe('moving')
      expect(smil.beginElement).toHaveBeenCalledOnce()
      await advanceAnimation(1)
      expect(wrapper.get('.brand-journey').attributes('data-phase')).toBe('forming')
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('勇气')
      await advanceAnimation(1300)
      expect(wrapper.get('.brand-journey-round').attributes('data-virtue')).toBe('honesty')
      await advanceAnimation(250)
      expect(smil.beginElement).toHaveBeenCalledTimes(2)
      await advanceAnimation(1029)
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('勇气')
      await advanceAnimation(1)
      await advanceAnimation(300)
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('诚实')
      // The remaining rounds recover separately, rather than launching in
      // parallel or letting a missing endEvent stall the whole entrance.
      await advanceAnimation(18700)
      await flushPromises()
      expect(smil.beginElement).toHaveBeenCalledTimes(9)
      expect(enter).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it('falls back from Courage to Clarity when SMIL beginElement is unavailable', async () => {
    const smil = installSvgAnimationMock({ supportsBeginElement: false })
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => true, enter })
    try {
      await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3700)
      expect(wrapper.find('.brand-network-virtue-primary').text()).toBe('勇气')
      expect(wrapper.find('.brand-journey-round').exists()).toBe(false)
      await advanceAnimation(750)
      expect(wrapper.find('.brand-network-virtue[data-word="brand.virtue.clarity"] .brand-network-virtue-primary').text()).toBe('清明')
      await advanceAnimation(3500)
      await flushPromises()
      expect(enter).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it('uses the simplified journey if beginning the SVG motion throws', async () => {
    const smil = installSvgAnimationMock()
    smil.beginElement.mockImplementation(() => { throw new Error('SVG animation unavailable') })
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter: () => true, enter })
    try {
      await wrapper.get('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      await advanceAnimation(3700)
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('勇气')
      expect(wrapper.find('animateMotion').exists()).toBe(false)
      await advanceAnimation(750)
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('清明')
      await advanceAnimation(3500)
      expect(enter).toHaveBeenCalledOnce()
      await advanceAnimation(30000)
      expect(enter).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
      smil.restore()
    }
  })

  it('starts constellation completion without animation events under reduced motion', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const query = {
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => query),
    })
    const canEnter = vi.fn(() => true)
    const enter = vi.fn(() => true)
    const { wrapper } = mountNavBar('edit', { canEnter, enter })

    try {
      await wrapper.find('.brand').trigger('pointerenter', { pointerType: 'mouse' })
      vi.advanceTimersByTime(3000)
      await nextTick()
      await nextTick()
      expect(wrapper.get('.brand-journey').attributes('data-phase')).toBe('black')
      expect(wrapper.find('.brand-network-virtue').exists()).toBe(false)
      await advanceAnimation(300)
      expect(wrapper.find('.brand-network-virtue-primary').text()).toBe('勇气')
      expect(wrapper.find('animateMotion').exists()).toBe(false)
      vi.advanceTimersByTime(449)
      await nextTick()
      expect(wrapper.find('.brand-network-virtue-primary').text()).toBe('勇气')
      vi.advanceTimersByTime(1)
      await nextTick()
      await nextTick()
      expect(wrapper.find('.brand-network-virtue-primary').text()).toBe('清明')
      vi.advanceTimersByTime(599)
      await nextTick()
      expect(wrapper.find('.brand-constellation').exists()).toBe(true)
      vi.advanceTimersByTime(1)
      await nextTick()
      await advanceAnimation(0)
      expect(wrapper.get('.brand-network-virtue-primary').text()).toBe('归一')
      expect(wrapper.get('.brand-network-virtue-subtitle').text()).toBe('Oneness')
      expect(wrapper.get('.brand-journey-rim').classes()).not.toContain('is-fracturing')
      await advanceAnimation(1499)
      expect(enter).not.toHaveBeenCalled()
      await advanceAnimation(1)
      expect(canEnter).toHaveBeenCalled()
    } finally {
      wrapper.unmount()
      if (originalDescriptor) Object.defineProperty(window, 'matchMedia', originalDescriptor)
      else Reflect.deleteProperty(window, 'matchMedia')
    }
  })
})

describe('NavBar — workspace picker responsive availability', () => {
  beforeEach(() => {
    useI18n().setLocale('en')
    useScopeFilter().activeScope.value = 'note'
  })
  afterEach(() => {
    clearWorkspacePickerTeleports()
    useI18n().setLocale('zh')
  })

  it.each([false, true])('uses the phone logo to go Home with Zen eligibility %s', async (canEnterZen) => {
    const media = installWorkspaceCompactMediaQuery(true)
    media.resize(true, true)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/note', name: 'note', component: { template: '<div />' } },
      ],
    })
    await router.push('/note')
    await router.isReady()
    const enter = vi.fn(() => true)
    const wrapper = mount(NavBar, {
      props: { isVault: true },
      global: {
        plugins: [router],
        provide: {
          [AppShellContextKey as symbol]: {
            settingsRequestTick: ref(0),
            diaryCalendarVisible: ref(false),
            zenModeBrandEntry: ref({ canEnter: () => canEnterZen, enter }),
          },
        },
      },
    })
    try {
      await wrapper.get('button.brand').trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/')
      expect(enter).not.toHaveBeenCalled()
      await wrapper.get('.mobile-workspace-selector').trigger('click')
      await flushPromises()
      expect(document.body.querySelectorAll('.workspace-switcher-card')).toHaveLength(4)
      expect(document.body.querySelector('.workspace-switcher-card[aria-current="page"]')).toBeNull()
    } finally {
      wrapper.unmount()
      media.restore()
    }
  })

  it('keeps exactly four workspace cards at every viewport', async () => {
    const media = installWorkspaceCompactMediaQuery(true)
    const { wrapper } = mountNavBar()
    const assertWorkspacePicker = () => {
      expect(wrapper.find('.mobile-workspace-selector').text()).toBe('笔记')
      expect(wrapper.findAll('.scope-chip, .workspace-board-link')).toHaveLength(0)
    }
    assertWorkspacePicker()
    media.resize(false)
    await nextTick()
    assertWorkspacePicker()
    await wrapper.get('.mobile-workspace-selector').trigger('click')
    await flushPromises()
    expect(document.body.querySelectorAll('.workspace-switcher-card')).toHaveLength(4)
    media.resize(true)
    await nextTick()
    expect(document.body.querySelectorAll('.workspace-switcher-card')).toHaveLength(4)
    media.resize(true, true)
    await nextTick()
    expect(document.body.querySelectorAll('.workspace-switcher-card')).toHaveLength(4)
    expect(document.body.querySelector('[data-testid="workspace-switcher-home"]')).toBeNull()
    media.resize(false)
    await nextTick()
    expect(document.body.querySelectorAll('.workspace-switcher-card')).toHaveLength(4)

    wrapper.unmount()
    media.restore()
  })
})
