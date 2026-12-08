import { createApp, unref, type MaybeRef, type Ref } from 'vue'
import MarkMap from '../components/MarkMap.vue'
import { useMarkdownWidgetMountLifecycle } from './useMarkdownWidgetMountLifecycle'
import type { Theme } from './useTheme'

export function useMarkmapMount(
  articleEl: Ref<HTMLElement | null>,
  renderTheme?: MaybeRef<Theme | undefined>,
  offlineExport = false,
) {
  useMarkdownWidgetMountLifecycle(articleEl, {
    selector: '.markmap-mount:not([data-markmap-mounted])',
    hostClass: 'markmap-widget-host',
    create: (content) => createApp(MarkMap, { content, renderTheme: unref(renderTheme), offlineExport }),
  })
}
