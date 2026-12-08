import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

/** Owns the pull session and listeners. The page decides when refresh is available and what it refreshes. */
export function useVaultTabletPullRefresh(
  surfaceRoot: Readonly<Ref<HTMLElement | null>>,
  available: Readonly<Ref<boolean>>,
  treeLoading: Readonly<Ref<boolean>>,
  getEditorScrollTop: () => number,
  refresh: () => Promise<unknown>,
  onError: () => void,
) {
  const tabletPullRefreshDistance = ref(0)
  const tabletPullRefreshing = ref(false)
  const TABLET_PULL_REFRESH_THRESHOLD = 76
  const TABLET_PULL_REFRESH_CANCEL_SLOP = 14
  let tabletPullTouchId: number | null = null
  let tabletPullStartX = 0
  let tabletPullStartY = 0
  let tabletRefreshSurface: HTMLElement | null = null

  const tabletPullRefreshReady = computed(() => tabletPullRefreshDistance.value >= TABLET_PULL_REFRESH_THRESHOLD)
  const tabletPullRefreshOffset = computed(() => `${Math.min(54, tabletPullRefreshDistance.value * 0.62)}px`)
  function pullRefreshPath(event: Event): Element[] {
    const root = surfaceRoot.value
    if (!root) return []
    return event.composedPath().filter((node): node is Element => (
      node instanceof Element && (node === root || root.contains(node))
    ))
  }

  function pullRefreshElement(path: readonly Element[], selector: string): Element | undefined {
    return path.find((element) => element.matches(selector))
  }

  function clearTabletPullGesture(): void {
    tabletPullTouchId = null
    tabletPullRefreshDistance.value = 0
  }

  function touchWithId(list: TouchList, identifier: number): Touch | undefined {
    for (let index = 0; index < list.length; index++) {
      const touch = list.item(index)
      if (touch?.identifier === identifier) return touch
    }
    return undefined
  }

  function onTabletPullTouchStart(event: TouchEvent): void {
    if (!available.value
      || tabletPullRefreshing.value
      || treeLoading.value
      || event.touches.length !== 1) return

    const path = pullRefreshPath(event)
    const blocked = pullRefreshElement(path, [
      '.note-tablet-backdrop',
      '.workspace-left-navigation',
      '.workspace-right-navigation',
      '[role="dialog"]',
      '.n-modal',
      '.n-popover',
      '.n-dropdown',
    ].join(','))
    if (blocked) return

    const calendar = pullRefreshElement(path, '.diary-calendar-content') as HTMLElement | undefined
    const readingPane = pullRefreshElement(path, '.reading-pane') as HTMLElement | undefined
    const monacoHost = pullRefreshElement(path, '.monaco-host') as HTMLElement | undefined
    const editorArea = pullRefreshElement(path, '.editor-area')
    const surface = readingPane ?? monacoHost ?? calendar ?? editorArea
    if (!surface) return

    const inMonaco = monacoHost !== undefined
    const inCalendar = calendar !== undefined
    const interactiveTarget = pullRefreshElement(path, 'a,button,input,textarea,select,[contenteditable="true"]')
    if (interactiveTarget && !inMonaco && !inCalendar) return
    if (readingPane && readingPane.scrollTop > 0) return
    if (calendar && calendar.scrollTop > 0) return
    if (inMonaco && getEditorScrollTop() > 0) return

    const touch = event.touches.item(0)
    if (!touch) return
    tabletPullTouchId = touch.identifier
    tabletPullStartX = touch.clientX
    tabletPullStartY = touch.clientY
    tabletPullRefreshDistance.value = 0
  }

  function onTabletPullTouchMove(event: TouchEvent): void {
    if (tabletPullTouchId === null) return
    if (!available.value) {
      clearTabletPullGesture()
      return
    }
    if (event.touches.length !== 1) {
      clearTabletPullGesture()
      return
    }

    const touch = touchWithId(event.touches, tabletPullTouchId)
    if (!touch) return
    const deltaX = touch.clientX - tabletPullStartX
    const deltaY = touch.clientY - tabletPullStartY
    if (deltaY < 0 || Math.abs(deltaX) > Math.max(TABLET_PULL_REFRESH_CANCEL_SLOP, deltaY * 0.8)) {
      clearTabletPullGesture()
      return
    }

    tabletPullRefreshDistance.value = deltaY
    if (deltaY >= TABLET_PULL_REFRESH_CANCEL_SLOP && event.cancelable) event.preventDefault()
  }

  async function refreshTabletVault(): Promise<void> {
    if (!available.value || tabletPullRefreshing.value || treeLoading.value) return
    tabletPullRefreshing.value = true
    tabletPullRefreshDistance.value = TABLET_PULL_REFRESH_THRESHOLD
    try {
      // This refreshes the Vault tree and the Diary calendar projection. Open
      // editor buffers remain untouched, so pending edits and Diary sessions
      // retain their existing save and access boundaries.
      await refresh()
    } catch {
      onError()
    } finally {
      tabletPullRefreshing.value = false
      tabletPullRefreshDistance.value = 0
    }
  }

  function onTabletPullTouchEnd(event: TouchEvent): void {
    if (tabletPullTouchId === null) return
    const touch = touchWithId(event.changedTouches, tabletPullTouchId)
    if (!touch) return
    const shouldRefresh = tabletPullRefreshDistance.value >= TABLET_PULL_REFRESH_THRESHOLD
      && available.value
    clearTabletPullGesture()
    if (shouldRefresh) void refreshTabletVault()
  }

  function onTabletPullTouchCancel(): void {
    clearTabletPullGesture()
  }

  onMounted(() => {
    tabletRefreshSurface = surfaceRoot.value?.querySelector<HTMLElement>('.editor-area') ?? null
    if (!tabletRefreshSurface) return
    tabletRefreshSurface.addEventListener('touchstart', onTabletPullTouchStart, { passive: true })
    tabletRefreshSurface.addEventListener('touchmove', onTabletPullTouchMove, { passive: false })
    tabletRefreshSurface.addEventListener('touchend', onTabletPullTouchEnd, { passive: true })
    tabletRefreshSurface.addEventListener('touchcancel', onTabletPullTouchCancel, { passive: true })
    document.addEventListener('visibilitychange', onTabletPullTouchCancel)
  })

  onBeforeUnmount(() => {
    tabletRefreshSurface?.removeEventListener('touchstart', onTabletPullTouchStart)
    tabletRefreshSurface?.removeEventListener('touchmove', onTabletPullTouchMove)
    tabletRefreshSurface?.removeEventListener('touchend', onTabletPullTouchEnd)
    tabletRefreshSurface?.removeEventListener('touchcancel', onTabletPullTouchCancel)
    tabletRefreshSurface = null
    document.removeEventListener('visibilitychange', onTabletPullTouchCancel)
    clearTabletPullGesture()
  })

  return { tabletPullRefreshDistance, tabletPullRefreshing, tabletPullRefreshReady, tabletPullRefreshOffset }
}
