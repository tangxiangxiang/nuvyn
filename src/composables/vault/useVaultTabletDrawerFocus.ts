import { nextTick, onBeforeUnmount, onMounted, watch, type Ref } from 'vue'
import { useFocusTrap } from '../useFocusTrap'

/** Handles focus and keyboard ownership; drawer visibility belongs to useVaultLayout. */
export function useVaultTabletDrawerFocus(
  tabletDrawer: Readonly<Ref<'left' | 'right' | null>>,
  noteTabletLayout: Readonly<Ref<boolean>>,
  closeTabletDrawer: () => void,
  tabletLeftRef: Readonly<Ref<HTMLElement | null>>,
  tabletRightRef: Readonly<Ref<HTMLElement | null>>,
) {
  const tabletFocusTrap = useFocusTrap()
  watch(tabletDrawer, async (drawer, previous) => {
    if (!drawer) {
      if (previous) await tabletFocusTrap.deactivate()
      return
    }
    // Capture the actual NavBar trigger before the panel takes keyboard focus.
    // Safari does not consistently focus a button when it is tapped.
    const triggerSelector = noteTabletLayout.value
      ? '[data-testid="compact-note-actions"]'
      : drawer === 'left' ? '[data-testid="left-panel-toggle"]' : '.right-rail-toggle'
    document.querySelector<HTMLElement>(triggerSelector)?.focus()
    tabletFocusTrap.activate()
    await nextTick()
    if (tabletDrawer.value !== drawer) return
    const root = drawer === 'left' ? tabletLeftRef.value : tabletRightRef.value
    const modal = document.activeElement?.closest('[aria-modal="true"]')
    if (modal && !root?.contains(modal)) return
    root?.querySelector<HTMLElement>('button, input, [tabindex="0"]')?.focus()
  }, { flush: 'sync' })

  function onTabletDrawerKeydown(event: KeyboardEvent): void {
    if (!tabletDrawer.value || event.defaultPrevented) return
    const eventTarget = event.target instanceof Element ? event.target : null
    const activeElement = document.activeElement instanceof Element ? document.activeElement : null
    // Teleported modals such as export, search, and confirmation dialogs own
    // Escape while they are open. Do not let the underlying drawer consume it.
    if (eventTarget?.closest('[aria-modal="true"]') || activeElement?.closest('[aria-modal="true"]')) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeTabletDrawer()
      return
    }
    if (!eventTarget) return
    const root = tabletDrawer.value === 'left' ? tabletLeftRef.value : tabletRightRef.value
    const insideDrawer = Boolean(root?.contains(eventTarget))
    const onTrigger = Boolean(eventTarget.closest(
      '.left-panel-toggle, .right-rail-toggle, [data-testid="compact-note-actions"]',
    ))
    if (!insideDrawer && !onTrigger) return
    if (event.key === 'Tab' && insideDrawer) {
      tabletFocusTrap.onTab(() => root, event)
    }
  }
  onMounted(() => document.addEventListener('keydown', onTabletDrawerKeydown))
  onBeforeUnmount(() => document.removeEventListener('keydown', onTabletDrawerKeydown))

  return onTabletDrawerKeydown
}
