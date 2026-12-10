// Shared vault layout state. TOC, links, and AI are views of one
// persistent right rail with one width and one collapsed state.
//
// The composable owns:
//   - module-level reactive refs so NavBar and VaultView share state
//   - the useStorage hydration + the load-bearing old-schema migration
//     (fileTreeOpen / fileTreeWidth -> activePanel / sidePanelWidth)
//   - the single watcher that bridges live refs -> persisted state
//   - one computed style (vaultStyle for the outer grid)
//
// Pointer-drag handling lives in `useSplitterDrag` (separate file) —
// it imports nothing here, the caller passes the width/ratio refs in.
//
// `pathToUrl` is NOT here: it is a pure string concatenation with no
// reactive dependency, so it stays as a one-liner in VaultView.vue (it's
// only used by the tabs composable's openPost/closeTab/selectTab, which
// all live in the same file).
//
// The persisted shape is unchanged; only the storage namespace migrates.
//
import { computed, effectScope, onScopeDispose, ref, watch, type EffectScope, type Ref } from 'vue'
import { useStorage } from '@vueuse/core'
import type { SidePanel } from '../../components/vault/ActivityBar.vue'
import { useScopeFilter } from './useScopeFilter'
import { NUVYN_BROWSER_STORAGE_KEYS } from '../../technicalNamespace'

export type ActivePanel = SidePanel | null
export type RightRailTab = 'toc' | 'links' | 'properties' | 'history'

export interface VaultLayout {
  activePanel: ActivePanel
  /* Whether the left activity bar and its side panel are collapsed. */
  leftSidebarCollapsed: boolean
  sidePanelWidth: number
  rightRailTab: RightRailTab
  rightRailWidth: number
  /* Whether the unified right rail is collapsed by user choice. */
  rightRailCollapsed: boolean
}

export interface UseVaultLayoutOptions {
  /** Note-only presentation owner; drawers never enter the stored layout. */
  noteTablet?: Readonly<Ref<boolean>>
  /**
   * Whether the workspace chrome should reserve its left activity/sidebar
   * tracks. Calendar Home passes its presentation state here so the layout
   * can remove the tracks instead of hiding them with a page-level CSS hack.
   */
  sidebarVisible?: Readonly<Ref<boolean>>
  /** Whether an ActivityBar grid track is part of this presentation. */
  activityBarVisible?: Readonly<Ref<boolean>>
  /** Keep the side panel presented independently of the selected Note panel. */
  forceSidePanelOpen?: Readonly<Ref<boolean>>
  /**
   * Whether the document status bar occupies the final grid row. Empty
   * workspaces can omit that row so the editor surface uses the full height.
   */
  statusBarVisible?: Readonly<Ref<boolean>>
}

const STORAGE_KEY = NUVYN_BROWSER_STORAGE_KEYS.vaultLayout
const DEFAULTS: VaultLayout = {
  activePanel: 'files',
  leftSidebarCollapsed: false,
  sidePanelWidth: 260,
  rightRailTab: 'toc',
  rightRailWidth: 380,
  rightRailCollapsed: false,
}

/* Module-level shared refs.
   NavBar (in the navbar above the router view) and VaultView (the
   router view) both call useVaultLayout(). Each call would normally
   create its own layout refs, and the two would only stay
   in sync via the round-trip through localStorage. That round-trip is
   async (useStorage's writer is next-tick), which is fine for the
   first mount but breaks reactivity: when NavBar.toggleRightRail() mutates
   its local state, VaultView's watcher doesn't see
   the change — only the localStorage-sync watcher does, and only on
   the next tick. That was the original bug: closing the AI panel in
   NavBar did not re-open the TOC in VaultView.

   By making the per-field refs module-level (the same pattern as
   `tocHeadings` in useTocState), every consumer of useVaultLayout()
   reads and writes the same Ref instances. No localStorage round-trip
   needed for runtime mutation, and watchers fire synchronously across
   consumers. localStorage is still the persistence boundary; it's
   driven by a single watcher below. */
const _activePanel = ref<ActivePanel>(DEFAULTS.activePanel)
// NavBar and VaultView each call this composable. A presentation override is
// supplied by VaultView, while the NavBar owns the toggle handler; share the
// current override source so that handler can collapse the panel without
// mutating the persisted Note panel selection.
let _forceSidePanelOpenSource: Readonly<Ref<boolean>> | null = null
const _forceSidePanelOpenVersion = ref(0)
// Remember the last panel the user had selected so the dedicated collapse
// control can restore that panel instead of always forcing Files open.
const _lastActivePanel = ref<SidePanel>(DEFAULTS.activePanel as SidePanel)
const _leftSidebarCollapsed = ref(DEFAULTS.leftSidebarCollapsed)
const _sidePanelWidth = ref(DEFAULTS.sidePanelWidth)
const _rightRailTab = ref<RightRailTab>(DEFAULTS.rightRailTab)
const _rightRailWidth = ref(DEFAULTS.rightRailWidth)
const _rightRailCollapsed = ref(DEFAULTS.rightRailCollapsed)
let _noteTabletSource: Readonly<Ref<boolean>> | null = null
const _noteTabletVersion = ref(0)
const _tabletDrawer = ref<'left' | 'right' | null>(null)
const _tabletPanel = ref<ActivePanel>('files')
const _tabletRightTab = ref<RightRailTab>('toc')

// A short-lived return target, never an additional layout preference. The
// Vault owns its lifetime so hiding/unmounting the NavBar in Zen preserves it.
type SidebarVisibility = { left: boolean; right: boolean }
const noteFocusReturn = ref<SidebarVisibility | null>(null)

// One storage writer per page. A component-owned writer would stop when the
// NavBar unmounts in Zen; the module refs would then keep changing silently
// without persisting. This is the existing layout storage, not the return snapshot.
let layoutStorageScope: EffectScope | null = null

export function __resetVaultLayoutState(): void {
  noteFocusReturn.value = null
  _noteTabletSource = null
  _noteTabletVersion.value++
  _tabletDrawer.value = null
  _tabletPanel.value = 'files'
  _tabletRightTab.value = 'toc'
  layoutStorageScope?.stop()
  layoutStorageScope = null
  _forceSidePanelOpenSource = null
  _forceSidePanelOpenVersion.value += 1
  _activePanel.value = DEFAULTS.activePanel
  _lastActivePanel.value = DEFAULTS.activePanel as SidePanel
  _leftSidebarCollapsed.value = DEFAULTS.leftSidebarCollapsed
  _sidePanelWidth.value = DEFAULTS.sidePanelWidth
  _rightRailTab.value = DEFAULTS.rightRailTab
  _rightRailWidth.value = DEFAULTS.rightRailWidth
  _rightRailCollapsed.value = DEFAULTS.rightRailCollapsed
}

export function useVaultLayout(options: UseVaultLayoutOptions = {}) {
  if (options.noteTablet) {
    const owner = options.noteTablet
    _noteTabletSource = owner
    _noteTabletVersion.value++
    onScopeDispose(() => {
      if (_noteTabletSource === owner) {
        _noteTabletSource = null
        noteFocusReturn.value = null
        _noteTabletVersion.value++
        _tabletDrawer.value = null
      }
    })
  }
  const noteTablet = computed(() => {
    _noteTabletVersion.value
    return _noteTabletSource?.value ?? false
  })
  watch(noteTablet, () => { _tabletDrawer.value = null }, { flush: 'sync' })
  const tabletDrawer = computed(() => noteTablet.value ? _tabletDrawer.value : null)
  function closeTabletDrawer(): void { _tabletDrawer.value = null }
  const { activeScope, workspaceRightPanelAvailable } = useScopeFilter()
  const sidebarVisible = options.sidebarVisible ?? ref(true)
  const activityBarVisible = options.activityBarVisible ?? ref(true)
  const forceSidePanelOpen = options.forceSidePanelOpen ?? computed(() => {
    _forceSidePanelOpenVersion.value
    return _forceSidePanelOpenSource?.value ?? false
  })
  if (options.forceSidePanelOpen) {
    const owner = options.forceSidePanelOpen
    _forceSidePanelOpenSource = owner
    _forceSidePanelOpenVersion.value += 1
    onScopeDispose(() => {
      if (_forceSidePanelOpenSource === owner) {
        _forceSidePanelOpenSource = null
        _forceSidePanelOpenVersion.value += 1
      }
    })
  }
  const statusBarVisible = options.statusBarVisible ?? ref(true)
  if (!layoutStorageScope) {
    layoutStorageScope = effectScope(true)
    layoutStorageScope.run(() => {
      // Preserve the old fileTreeOpen/fileTreeWidth storage migration.
      const layout = useStorage(STORAGE_KEY, DEFAULTS, undefined, {
        serializer: {
          read: (raw) => {
            try {
              const d = JSON.parse(raw) as Record<string, unknown>
              const ap = d.activePanel
              let active: ActivePanel = null
              if (ap === 'graph') active = 'files'
              // Recovery is no longer a persistent navigation destination.
              // Migrate the old preview's saved panel to a hidden state; the
              // temporary Unsaved Content surface is opened only from a prompt.
              else if (ap === 'recovery') active = null
              else if (ap === 'files' || ap === 'tags' || ap === 'history' || ap === null) active = ap as ActivePanel
              else if (typeof d.fileTreeOpen === 'boolean') active = d.fileTreeOpen ? 'files' : null
              const w = typeof d.sidePanelWidth === 'number'
                ? d.sidePanelWidth
                : typeof d.fileTreeWidth === 'number' ? d.fileTreeWidth : DEFAULTS.sidePanelWidth
              const legacyAiOpen = d.aiOpen === true
              const storedTab = d.rightRailTab
              const rightRailTab: RightRailTab = legacyAiOpen
                ? 'toc'
                : storedTab === 'links' || storedTab === 'properties' || storedTab === 'history' ? storedTab : 'toc'
              const rightRailWidth = typeof d.rightRailWidth === 'number'
                ? d.rightRailWidth
                : typeof d.aiPanelWidth === 'number' ? d.aiPanelWidth
                : typeof d.tocPanelWidth === 'number' ? d.tocPanelWidth
                : DEFAULTS.rightRailWidth
              return {
                activePanel: active,
                leftSidebarCollapsed: d.leftSidebarCollapsed === true,
                sidePanelWidth: w,
                rightRailTab,
                rightRailWidth: Math.max(280, Math.min(560, rightRailWidth)),
                // Missing means expanded. The navbar right-rail toggle is the
                // control that collapses the unified rail.
                rightRailCollapsed: legacyAiOpen ? false : typeof d.rightRailCollapsed === 'boolean' ? d.rightRailCollapsed : DEFAULTS.rightRailCollapsed,
              } satisfies VaultLayout
            } catch {
              return { ...DEFAULTS }
            }
          },
          write: (v) => JSON.stringify(v),
        },
      })
      _activePanel.value = layout.value.activePanel
      _lastActivePanel.value = layout.value.activePanel ?? DEFAULTS.activePanel as SidePanel
      _leftSidebarCollapsed.value = layout.value.leftSidebarCollapsed
      _sidePanelWidth.value = layout.value.sidePanelWidth
      _rightRailTab.value = layout.value.rightRailTab
      _rightRailWidth.value = layout.value.rightRailWidth
      _rightRailCollapsed.value = layout.value.rightRailCollapsed

      // Persist on any change. useStorage's deep-compare avoids noop writes
      // (e.g. when the storage value already matches), so the round-trip
      // doesn't cause re-render storms.
      watch(
        [_activePanel, _leftSidebarCollapsed, _sidePanelWidth, _rightRailTab, _rightRailWidth, _rightRailCollapsed],
        ([ap, lsc, w, tab, rw, rrc]) => {
          layout.value = { activePanel: ap, leftSidebarCollapsed: lsc, sidePanelWidth: w, rightRailTab: tab, rightRailWidth: rw, rightRailCollapsed: rrc }
        },
      )
    })
  }

  /* Exposed as a top-level ref so the template can use it for the
     side-splitter's v-show. */
  function hasDesktopSidePanel(panel: ActivePanel): boolean {
    return forceSidePanelOpen.value || panel !== null
  }
  const sidePanelOpen = computed(() => noteTablet.value
    ? tabletDrawer.value === 'left'
    : !_leftSidebarCollapsed.value && hasDesktopSidePanel(_activePanel.value),
  )
  const leftSidebarCollapsed: Ref<boolean> = _leftSidebarCollapsed
  const leftSidebarVisible = computed(() => sidebarVisible.value && (noteTablet.value
    ? tabletDrawer.value === 'left' : !leftSidebarCollapsed.value))
  const activePanel = computed({
    get: () => noteTablet.value ? _tabletPanel.value : _activePanel.value,
    set: (panel: ActivePanel) => {
      if (noteTablet.value) _tabletPanel.value = panel
      else _activePanel.value = panel
    },
  })
  const sidePanelWidth: Ref<number> = _sidePanelWidth
  const rightRailTab = computed({
    get: () => noteTablet.value ? _tabletRightTab.value : _rightRailTab.value,
    set: (tab: RightRailTab) => {
      if (noteTablet.value) _tabletRightTab.value = tab
      else _rightRailTab.value = tab
    },
  })
  const rightRailWidth: Ref<number> = _rightRailWidth
  const rightRailCollapsed: Ref<boolean> = _rightRailCollapsed
  const rightRailVisible = computed(() => workspaceRightPanelAvailable.value && (noteTablet.value
    ? tabletDrawer.value === 'right' : !rightRailCollapsed.value))

  function visibleSidebars(): SidebarVisibility {
    return { left: leftSidebarVisible.value, right: rightRailVisible.value }
  }
  function rememberVisibleSidebars(): void {
    if (noteTablet.value || activeScope.value !== 'note' || !sidebarVisible.value) return
    const visible = visibleSidebars()
    if (visible.left || visible.right) noteFocusReturn.value = visible
  }
  if (options.noteTablet) {
    watch(activeScope, () => { noteFocusReturn.value = null }, { flush: 'sync' })
    // Observe user preference changes, not suppression by Zen or by the
    // viewport. Batched observation skips the half-state of a primary click.
    watch([leftSidebarCollapsed, rightRailCollapsed], rememberVisibleSidebars)
  }

  function restorableNoteSidebars(): SidebarVisibility | null {
    const previous = noteFocusReturn.value
    return previous && (previous.left || (previous.right && workspaceRightPanelAvailable.value)) ? previous : null
  }

  function toggleNoteFocusLayout(): void {
    if (noteTablet.value || activeScope.value !== 'note') return
    const current = visibleSidebars()
    if (current.left || current.right) {
      noteFocusReturn.value = current
      leftSidebarCollapsed.value = true
      if (workspaceRightPanelAvailable.value) rightRailCollapsed.value = true
      return
    }
    const rightAvailable = workspaceRightPanelAvailable.value
    const previous = restorableNoteSidebars()
    if (previous) {
      // Restore only visibility. Do not replace a selected panel/tab,
      // open a previously closed Files pane, or reset a stored width.
      leftSidebarCollapsed.value = !previous.left
      if (rightAvailable) rightRailCollapsed.value = !previous.right
    } else {
      toggleSidePanel()
      if (rightAvailable) rightRailCollapsed.value = false
    }
  }

  function toggleNoteLayoutSidebar(side: 'left' | 'right'): void {
    rememberVisibleSidebars()
    if (side === 'left') toggleSidePanel()
    else toggleRightRail()
    rememberVisibleSidebars()
  }

  const vaultStyle = computed(() => {
    if (noteTablet.value) return {
      gridTemplateColumns: 'minmax(0, 1fr)',
      gridTemplateRows: statusBarVisible.value ? 'minmax(0, 1fr) 24px' : 'minmax(0, 1fr)',
    }
    // Rows: editor-area (fills), optionally followed by a 24px status-bar
    // that spans the full width. Empty workspaces omit that row so the
    // editor surface can use the recovered height. Columns vary depending
    // on whether the left side panel and/or unified right rail are open.
    // The splitter grid track is 1px (matches
    // .vault .splitter { width: 1px }); the actual grabbable area is
    // wider (7px) but that lives on a
    // transparent ::before that overflows the layout box.
    //
    // The left side panel is the file tree, tag panel, or history panel.
    //
    // For Note workspaces, VaultView keeps the right rail available in edit,
    // read, History, Diff, and Recovery views. Diary does not own a contextual
    // right panel, and its capability removes this track. The TOC tab gates on
    // headings itself; the Links tab does not. Side panel and rail coexist —
    // the user routinely reads with the file tree open on the left, and the
    // side+rail combined width (~580px) leaves plenty of room for the editor.
    //
    // The right rail is one track regardless of which tab is active.
    // Trailing space on `left` and leading space on `right`/`toc`
    // are load-bearing — they separate the splitter tracks from
    // `1fr` in the template literal below. Don't normalize the
    // whitespace.
    const splitterWidth = '1px'
    const activityWidth = '40px'
    const panelWidth = `${sidePanelWidth.value}px`
    const left = leftSidebarVisible.value && sidePanelOpen.value ? `${panelWidth} ${splitterWidth} ` : ''
    // Keep the stored width stable while allowing the rendered track to
    // yield space on compact Vault windows.
    const railWidth = `max(280px, min(${rightRailWidth.value}px, 560px, 38vw))`
    const rightAvailable = sidebarVisible.value && workspaceRightPanelAvailable.value
    const right = rightAvailable && !rightRailCollapsed.value ? ` ${splitterWidth} minmax(280px, ${railWidth})` : ''
    const activity = leftSidebarVisible.value && activityBarVisible.value ? `${activityWidth} ` : ''
    const grid = {
      gridTemplateColumns: `${activity}${left}1fr${right}`,
      gridTemplateRows: sidebarVisible.value && statusBarVisible.value ? '1fr 24px' : '1fr',
    }
    if (activeScope.value !== 'note' || !sidebarVisible.value || leftSidebarVisible.value || rightRailVisible.value) return grid

    // Match the center of the layout that the next click will restore.
    // Only the empty prompt uses these insets; the real grid has one track.
    // This is derived from live widths, including after resize or reload.
    const previous = restorableNoteSidebars()
    const panel = previous ? _activePanel.value : _activePanel.value ?? _lastActivePanel.value
    const activityInset = activityBarVisible.value ? activityWidth : '0px'
    return {
      ...grid,
      '--note-empty-left': (previous?.left ?? true)
        ? hasDesktopSidePanel(panel) ? `calc(${activityInset} + ${panelWidth} + ${splitterWidth})` : activityInset
        : '0px',
      '--note-empty-right': rightAvailable && (previous?.right ?? true) ? `calc(${railWidth} + ${splitterWidth})` : '0px',
    }
  })
  // Template ref to the outer .vault element lives in VaultView.vue (so
  // vue-tsc is happy with the `ref="..."` string template binding). We
  // accept it as a parameter to startDrag so this composable does not
  // have to assume a particular ref name or be the owner of the DOM node.

  function selectPanel(panel: SidePanel) {
    if (noteTablet.value) {
      _tabletPanel.value = panel
      _tabletDrawer.value = 'left'
      return
    }
    // Keyboard shortcuts and other programmatic panel selections should
    // restore the left workspace if it was collapsed from the NavBar.
    if (leftSidebarCollapsed.value) {
      leftSidebarCollapsed.value = false
      _lastActivePanel.value = panel
      activePanel.value = panel
      return
    }
    if (activePanel.value === panel) {
      _lastActivePanel.value = panel
      activePanel.value = null
      return
    }
    _lastActivePanel.value = panel
    activePanel.value = panel
  }

  function toggleSidePanel() {
    if (noteTablet.value) {
      _tabletDrawer.value = tabletDrawer.value === 'left' ? null : 'left'
      return
    }
    if (forceSidePanelOpen.value) {
      leftSidebarCollapsed.value = !leftSidebarCollapsed.value
      return
    }
    if (!leftSidebarCollapsed.value) {
      if (activePanel.value) _lastActivePanel.value = activePanel.value
      leftSidebarCollapsed.value = true
      return
    }
    leftSidebarCollapsed.value = false
    if (!activePanel.value) activePanel.value = _lastActivePanel.value
  }

  function toggleRightRail() {
    if (!workspaceRightPanelAvailable.value) return
    if (noteTablet.value) {
      _tabletDrawer.value = tabletDrawer.value === 'right' ? null : 'right'
      return
    }
    rightRailCollapsed.value = !rightRailCollapsed.value
  }

  return {
    noteTablet,
    tabletDrawer,
    closeTabletDrawer,
    rightRailVisible,
    activePanel,
    sidePanelOpen,
    leftSidebarCollapsed,
    leftSidebarVisible,
    sidePanelWidth,
    rightRailTab,
    rightRailWidth,
    rightRailCollapsed,
    workspaceRightPanelAvailable,
    vaultStyle,
    selectPanel,
    toggleSidePanel,
    toggleRightRail,
    toggleNoteFocusLayout,
    toggleNoteLayoutSidebar,
  }
}
