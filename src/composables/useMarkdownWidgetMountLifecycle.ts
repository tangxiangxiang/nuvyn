import { onBeforeUnmount, watch, type App, type Ref } from 'vue'

interface MutationSchedule {
  schedule(scan: () => void): void
  cancel(): void
}

interface WidgetMount {
  selector: string
  hostClass: string
  create(content: string, host: HTMLDivElement): App | undefined
  /** Only mutation scans are scheduled. The first scan is always synchronous. */
  mutations?: MutationSchedule
}

function decodeMountContent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Own one observer and registry for one widget type in one article. */
export function useMarkdownWidgetMountLifecycle(articleEl: Ref<HTMLElement | null>, widget: WidgetMount) {
  const apps = new Map<HTMLDivElement, App>()
  let observer: MutationObserver | null = null

  function unmountOrphans() {
    const root = articleEl.value
    for (const [host, app] of apps) {
      if (!root || !root.contains(host)) {
        app.unmount()
        apps.delete(host)
      }
    }
  }

  function scan() {
    unmountOrphans()
    const root = articleEl.value
    if (!root) return
    for (const placeholder of root.querySelectorAll<HTMLDivElement>(widget.selector)) {
      const content = decodeMountContent(placeholder.dataset.content ?? '')
      const host = document.createElement('div')
      host.className = widget.hostClass
      placeholder.replaceWith(host)
      const app = widget.create(content, host)
      if (!app) continue
      app.mount(host)
      apps.set(host, app)
    }
  }

  function detach() {
    observer?.disconnect()
    observer = null
    widget.mutations?.cancel()
    unmountOrphans()
  }

  watch(articleEl, (el, _prev, onCleanup) => {
    if (el) {
      observer?.disconnect()
      scan()
      observer = new MutationObserver(() => {
        if (widget.mutations) widget.mutations.schedule(scan)
        else scan()
      })
      observer.observe(el, { childList: true, subtree: true })
    } else {
      detach()
    }
    onCleanup(detach)
  }, { immediate: true, flush: 'post' })

  onBeforeUnmount(() => {
    widget.mutations?.cancel()
    for (const app of apps.values()) app.unmount()
    apps.clear()
  })
}
