import { createApp, unref, type MaybeRef, type Ref } from 'vue'
import Mermaid from '../components/Mermaid.vue'
import { useMarkdownWidgetMountLifecycle } from './useMarkdownWidgetMountLifecycle'
import type { Theme } from './useTheme'

const MUTATION_DEBOUNCE_MS = 60

export function useMermaidMount(
  articleEl: Ref<HTMLElement | null>,
  renderTheme?: MaybeRef<Theme | undefined>,
  offlineExport = false,
) {
  let timer: ReturnType<typeof setTimeout> | null = null
  function cancel() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  useMarkdownWidgetMountLifecycle(articleEl, {
    selector: '.mermaid-mount:not([data-mermaid-mounted])',
    hostClass: 'mermaid-widget-host',
    create(code, host) {
      // Mermaid uses temporary DOM during layout. Refuse resource-bearing
      // source before mounting an offline export, not after a request.
      if (offlineExport && /(?:https?|ftp|data|blob):|\/\/|<\s*(?:img|image|iframe)\b|@import|url\(/iu.test(code)) {
        const failure = document.createElement('span')
        failure.className = 'markdown-resource-error'
        host.append(failure)
        return
      }
      return createApp(Mermaid, { code, renderTheme: unref(renderTheme) })
    },
    mutations: {
      schedule(scan) {
        cancel()
        timer = setTimeout(() => {
          timer = null
          scan()
        }, MUTATION_DEBOUNCE_MS)
      },
      cancel,
    },
  })
}
