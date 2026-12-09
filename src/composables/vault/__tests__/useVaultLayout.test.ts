// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { __resetVaultLayoutState, useVaultLayout } from '../useVaultLayout'

import { useScopeFilter } from '../useScopeFilter'

const STORAGE_KEY = 'nuvyn.vault.layout'

function setup(options: Parameters<typeof useVaultLayout>[0] = {}) {
  let layout!: ReturnType<typeof useVaultLayout>
  const wrapper = mount(defineComponent({
    setup() {
      layout = useVaultLayout(options)
      return () => h('div')
    },
  }))
  return { layout, wrapper }
}

describe('useVaultLayout', () => {
  beforeEach(() => {
    useScopeFilter().activeScope.value = 'note'
    localStorage.clear()
    __resetVaultLayoutState()
  })

  afterEach(() => localStorage.clear())

  it('shares mutually exclusive tablet drawers without persisting desktop changes', async () => {
    const tablet = ref(false)
    const owner = setup({ noteTablet: tablet })
    const navbar = setup().layout
    owner.layout.sidePanelWidth.value = 310
    owner.layout.rightRailWidth.value = 440
    owner.layout.selectPanel('tags')
    await nextTick()
    const stored = localStorage.getItem(STORAGE_KEY)
    const columns = owner.layout.vaultStyle.value.gridTemplateColumns
    tablet.value = true
    expect(navbar.leftSidebarVisible.value).toBe(false)
    expect(navbar.rightRailVisible.value).toBe(false)
    expect(owner.layout.vaultStyle.value.gridTemplateColumns).toBe('minmax(0, 1fr)')
    navbar.toggleSidePanel()
    expect(owner.layout.tabletDrawer.value).toBe('left')
    owner.layout.selectPanel('history')
    expect(owner.layout.activePanel.value).toBe('history')
    navbar.toggleRightRail()
    owner.layout.rightRailTab.value = 'properties'
    expect(owner.layout.tabletDrawer.value).toBe('right')
    expect(navbar.leftSidebarVisible.value).toBe(false)
    navbar.closeTabletDrawer()
    await nextTick()
    expect(localStorage.getItem(STORAGE_KEY)).toBe(stored)
    tablet.value = false
    expect(owner.layout.rightRailTab.value).toBe('toc')
    expect(owner.layout.activePanel.value).toBe('tags')
    expect(owner.layout.vaultStyle.value.gridTemplateColumns).toBe(columns)
    tablet.value = true
    expect(navbar.tabletDrawer.value).toBeNull()
    owner.wrapper.unmount()
    expect(navbar.noteTablet.value).toBe(false)
  })

  it('preserves collapsed desktop panels and clears drawers on scope or viewport exit', () => {
    const tablet = ref(false)
    const { layout } = setup({ noteTablet: tablet })
    layout.leftSidebarCollapsed.value = true
    layout.rightRailCollapsed.value = true
    tablet.value = true
    layout.toggleSidePanel()
    expect(layout.leftSidebarVisible.value).toBe(true)
    expect(layout.leftSidebarCollapsed.value).toBe(true)
    layout.toggleRightRail()
    expect(layout.rightRailVisible.value).toBe(true)
    expect(layout.rightRailCollapsed.value).toBe(true)
    tablet.value = false
    expect(layout.tabletDrawer.value).toBeNull()
    expect(layout.leftSidebarVisible.value).toBe(false)
    expect(layout.rightRailVisible.value).toBe(false)
  })

  it('restores visibility without reopening a panel or resetting the rail tab and widths', async () => {
    const { layout, wrapper } = setup({ noteTablet: ref(false) })
    layout.activePanel.value = null
    layout.rightRailTab.value = 'history'
    layout.sidePanelWidth.value = 300
    layout.rightRailWidth.value = 440
    layout.toggleNoteLayoutSidebar('right')
    layout.toggleNoteFocusLayout()
    await nextTick()
    expect(layout.leftSidebarVisible.value).toBe(false)
    expect(layout.rightRailVisible.value).toBe(false)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).not.toHaveProperty('noteFocusReturn')
    layout.toggleNoteFocusLayout()
    expect(layout.leftSidebarVisible.value).toBe(true)
    expect(layout.rightRailVisible.value).toBe(false)
    expect(layout.activePanel.value).toBeNull()
    expect(layout.rightRailTab.value).toBe('history')
    expect([layout.sidePanelWidth.value, layout.rightRailWidth.value]).toEqual([300, 440])
    wrapper.unmount()
  })

  it('discards a return target at a Workspace boundary and never changes Diary panel preferences', () => {
    const { layout, wrapper } = setup({ noteTablet: ref(false) })
    layout.toggleNoteLayoutSidebar('left')
    layout.toggleNoteFocusLayout()
    const { selectScope } = useScopeFilter()
    selectScope('diary')
    expect(layout.workspaceRightPanelAvailable.value).toBe(false)
    layout.toggleNoteFocusLayout()
    expect(layout.leftSidebarCollapsed.value).toBe(true)
    expect(layout.rightRailVisible.value).toBe(false)
    selectScope('note')
    layout.toggleNoteFocusLayout()
    expect(layout.leftSidebarVisible.value).toBe(true)
    expect(layout.rightRailVisible.value).toBe(true)
    wrapper.unmount()
  })

  it('continues persisting layout edits when the navbar that hydrated it unmounts', async () => {
    const navbar = setup()
    const vault = setup({ noteTablet: ref(false) })
    navbar.layout.toggleNoteFocusLayout()
    await nextTick()
    navbar.wrapper.unmount()
    vault.layout.toggleNoteFocusLayout()
    await nextTick()
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({
      leftSidebarCollapsed: false, rightRailCollapsed: false,
    })
    vault.wrapper.unmount()
  })

  it('starts with one visible 380px right rail on the TOC tab', () => {
    const { layout } = setup()
    expect(layout.rightRailTab.value).toBe('toc')
    expect(layout.rightRailWidth.value).toBe(380)
    expect(layout.rightRailCollapsed.value).toBe(false)
    expect(layout.vaultStyle.value.gridTemplateColumns).toBe('40px 260px 1px 1fr 1px minmax(280px, max(280px, min(380px, 560px, 38vw)))')
  })

  it('omits Diary rail tracks and ignores toggles while preserving Note state', () => {
    const { layout } = setup()
    layout.rightRailTab.value = 'history'
    layout.rightRailWidth.value = 420
    const noteColumns = layout.vaultStyle.value.gridTemplateColumns
    useScopeFilter().activeScope.value = 'diary'
    expect(layout.workspaceRightPanelAvailable.value).toBe(false)
    expect(layout.vaultStyle.value.gridTemplateColumns).toBe('40px 260px 1px 1fr')
    layout.toggleRightRail()
    expect(layout.rightRailCollapsed.value).toBe(false)
    expect(layout.rightRailTab.value).toBe('history')
    useScopeFilter().activeScope.value = 'note'
    expect(layout.vaultStyle.value.gridTemplateColumns).toBe(noteColumns)
    expect(layout.rightRailWidth.value).toBe(420)
  })

  it('migrates legacy file tree and TOC width fields', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      fileTreeOpen: false,
      fileTreeWidth: 312,
      tocPanelWidth: 404,
    }))
    const { layout } = setup()
    expect(layout.activePanel.value).toBeNull()
    expect(layout.sidePanelWidth.value).toBe(312)
    expect(layout.rightRailWidth.value).toBe(404)
    expect(layout.rightRailTab.value).toBe('toc')
  })

  it('migrates a legacy AI selection to the Note directory tab', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      activePanel: 'files',
      aiOpen: true,
      aiPanelWidth: 470,
      rightRailCollapsed: true,
    }))
    const { layout } = setup()
    expect(layout.rightRailTab.value).toBe('toc')
    expect(layout.rightRailWidth.value).toBe(470)
    expect(layout.rightRailCollapsed.value).toBe(false)
  })

  it('clamps migrated right rail width to the supported range', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ rightRailWidth: 999 }))
    expect(setup().layout.rightRailWidth.value).toBe(560)
  })

  it('right-rail toggle only opens and collapses without changing the selected tab', () => {
    const { layout } = setup()
    layout.rightRailCollapsed.value = true
    layout.toggleRightRail()
    expect(layout.rightRailCollapsed.value).toBe(false)
    expect(layout.rightRailTab.value).toBe('toc')

    layout.rightRailTab.value = 'links'
    layout.toggleRightRail()
    expect(layout.rightRailTab.value).toBe('links')
    expect(layout.rightRailCollapsed.value).toBe(true)

    layout.toggleRightRail()
    expect(layout.rightRailCollapsed.value).toBe(false)
  })

  it('collapses and restores the last selected side panel', () => {
    const { layout } = setup()
    expect(layout.activePanel.value).toBe('files')
    expect(layout.leftSidebarVisible.value).toBe(true)

    layout.toggleSidePanel()
    expect(layout.activePanel.value).toBe('files')
    expect(layout.leftSidebarCollapsed.value).toBe(true)
    expect(layout.leftSidebarVisible.value).toBe(false)
    expect(layout.sidePanelOpen.value).toBe(false)
    expect(layout.vaultStyle.value.gridTemplateColumns).toBe('1fr 1px minmax(280px, max(280px, min(380px, 560px, 38vw)))')

    layout.toggleSidePanel()
    expect(layout.activePanel.value).toBe('files')
    expect(layout.leftSidebarCollapsed.value).toBe(false)
    expect(layout.leftSidebarVisible.value).toBe(true)

    layout.selectPanel('tags')
    layout.toggleSidePanel()
    expect(layout.activePanel.value).toBe('tags')
    layout.toggleSidePanel()
    expect(layout.activePanel.value).toBe('tags')
  })

  it('omits the ActivityBar track and forces the shared side panel without changing Note selection', () => {
    const activityBarVisible = ref(false)
    const forceSidePanelOpen = ref(true)
    let layout!: ReturnType<typeof useVaultLayout>
    let navLayout!: ReturnType<typeof useVaultLayout>
    const wrapper = mount(defineComponent({
      setup() {
        layout = useVaultLayout({ activityBarVisible, forceSidePanelOpen })
        navLayout = useVaultLayout()
        return () => h('div')
      },
    }))

    layout.selectPanel('tags')
    layout.selectPanel('tags')
    expect(layout.activePanel.value).toBeNull()
    expect(layout.sidePanelOpen.value).toBe(true)
    expect(layout.vaultStyle.value.gridTemplateColumns).toBe('260px 1px 1fr 1px minmax(280px, max(280px, min(380px, 560px, 38vw)))')

    navLayout.toggleSidePanel()
    expect(layout.leftSidebarCollapsed.value).toBe(true)
    expect(layout.activePanel.value).toBeNull()
    expect(layout.sidePanelOpen.value).toBe(false)
    expect(layout.vaultStyle.value.gridTemplateColumns).not.toContain('40px')

    navLayout.toggleSidePanel()
    expect(layout.leftSidebarCollapsed.value).toBe(false)
    expect(layout.activePanel.value).toBeNull()
    expect(layout.sidePanelOpen.value).toBe(true)

    forceSidePanelOpen.value = false
    navLayout.toggleSidePanel()
    navLayout.toggleSidePanel()
    expect(layout.activePanel.value).toBe('tags')
    expect(layout.sidePanelOpen.value).toBe(true)
    wrapper.unmount()
  })

  it('removes the right rail tracks when collapsed', () => {
    const { layout } = setup()
    layout.rightRailCollapsed.value = true
    expect(layout.vaultStyle.value.gridTemplateColumns).toBe('40px 260px 1px 1fr')
  })

  it('removes all workspace chrome tracks when the sidebar is hidden', () => {
    const sidebarVisible = ref(false)
    let layout!: ReturnType<typeof useVaultLayout>
    const wrapper = mount(defineComponent({
      setup() {
        layout = useVaultLayout({ sidebarVisible })
        return () => h('div')
      },
    }))

    expect(layout.vaultStyle.value.gridTemplateColumns).toBe('1fr')
    expect(layout.vaultStyle.value.gridTemplateRows).toBe('1fr')

    sidebarVisible.value = true
    expect(layout.vaultStyle.value.gridTemplateColumns).toContain('40px')
    wrapper.unmount()
  })

  it('removes the status-bar row when the workspace has no document', () => {
    const statusBarVisible = ref(false)
    let layout!: ReturnType<typeof useVaultLayout>
    const wrapper = mount(defineComponent({
      setup() {
        layout = useVaultLayout({ statusBarVisible })
        return () => h('div')
      },
    }))

    expect(layout.vaultStyle.value.gridTemplateRows).toBe('1fr')

    statusBarVisible.value = true
    expect(layout.vaultStyle.value.gridTemplateRows).toBe('1fr 24px')
    wrapper.unmount()
  })

  it('persists only the unified right rail fields', async () => {
    const { layout } = setup()
    layout.rightRailTab.value = 'links'
    layout.rightRailWidth.value = 420
    await nextTick()
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(stored.rightRailTab).toBe('links')
    expect(stored.rightRailWidth).toBe(420)
    expect(stored).not.toHaveProperty('aiOpen')
    expect(stored).not.toHaveProperty('aiPanelWidth')
    expect(stored).not.toHaveProperty('tocPanelWidth')
  })

  it('persists the left sidebar collapsed state', async () => {
    const { layout } = setup()
    layout.toggleSidePanel()
    await nextTick()
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({
      activePanel: 'files',
      leftSidebarCollapsed: true,
    })
  })

  it('restores the single-file history tab from persisted layout', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ rightRailTab: 'history' }))
    const { layout } = setup()
    expect(layout.rightRailTab.value).toBe('history')
  })

  it('hides the retired persistent recovery panel while retaining old layouts', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ activePanel: 'recovery' }))
    const { layout } = setup()
    expect(layout.activePanel.value).toBeNull()
    expect(layout.sidePanelOpen.value).toBe(false)
  })

  it('shares the selected tab across consumers', () => {
    const first = setup().layout
    const second = setup().layout
    first.rightRailTab.value = 'history'
    expect(second.rightRailTab.value).toBe('history')
  })

  it('drops unknown fields from persisted layout (forward-compat with old previewOpen)', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      rightRailTab: 'toc',
      rightRailWidth: 380,
      rightRailCollapsed: false,
      previewOpen: true, // legacy field from before Preview was removed
    }))
    __resetVaultLayoutState()
    const { layout } = setup()
    // No crash; the legacy field is simply ignored.
    expect(layout.rightRailTab.value).toBe('toc')
    expect(layout.rightRailWidth.value).toBe(380)
    // And it never re-emerges when the layout is rewritten. The
    // persistence watcher only fires on real mutations, so toggle a tab
    // and await a tick to flush the rewrite.
    layout.rightRailTab.value = 'links'
    await nextTick()
    expect(localStorage.getItem(STORAGE_KEY)!).not.toContain('previewOpen')
  })
})
