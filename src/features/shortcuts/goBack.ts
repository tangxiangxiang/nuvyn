import type { RouteLocationRaw, Router } from 'vue-router'
import { isSafeInternalRedirect } from '../../lib/auth-redirect'
import { isPhoneWorkspaceViewport } from '../../lib/workspace'

const goBackTimeoutMs = 700

/** Go back only to an actual Nuvyn workspace entry in the router's history.
 * A direct deep link has no in-app predecessor; replace it with the safe
 * fallback rather than adding a new history entry or leaving the application.
 */
export function goBackInWorkspace(router: Router, fallback: RouteLocationRaw, phone = isPhoneWorkspaceViewport()): void {
  const back = router.options.history.state.back
  if (isSafeInternalRedirect(back)) {
    const target = router.resolve(back)
    if (target.meta.workspace && !(phone && target.meta.desktopOnly)) {
      router.back()
      return
    }
  }
  if (router.resolve(fallback).fullPath !== router.currentRoute.value.fullPath) {
    void router.replace(fallback)
  }
}

const editingSelector = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .monaco-editor, .excalidraw-wysiwyg'
const overlaySelector = [
  '[role="dialog"]', '[role="alertdialog"]', '[role="menu"]', '[aria-modal="true"]',
  '.dropdown-menu', '.n-dropdown-menu', '.n-modal', '.n-modal-mask',
  '.n-drawer', '.n-drawer-mask', '.n-popover', '.n-base-select-menu',
  '.excalidraw .popover', '.excalidraw .Popover', '[data-radix-popper-content-wrapper]',
  '[data-board-material-panel]',
].join(', ')

function isEditing(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(editingSelector))
}

export function isGoBackBlocked(event: KeyboardEvent): boolean {
  return event.composedPath().some(isEditing) || isEditing(event.target)
    || isEditing(document.activeElement) || Boolean(document.querySelector(overlaySelector))
}

export function createGoBackChord(options: {
  canGoBack: () => boolean
  goBack: () => void
}) {
  let timer: ReturnType<typeof setTimeout> | null = null

  function reset(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!options.canGoBack() || event.defaultPrevented || event.repeat
      || event.isComposing || event.key === 'Process' || event.keyCode === 229
      || event.metaKey || event.ctrlKey || event.altKey || isGoBackBlocked(event)) {
      reset()
      return
    }

    const key = event.key.toLowerCase()
    if (timer !== null) {
      reset()
      if (key !== 'b') return
      event.preventDefault()
      event.stopPropagation()
      options.goBack()
      return
    }
    if (key !== 'g') return
    event.preventDefault()
    event.stopPropagation()
    timer = setTimeout(reset, goBackTimeoutMs)
  }

  return { onKeydown, reset }
}
