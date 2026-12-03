import type { IntegrityIssue } from '../../../shared/knowledgeIntegrity'
import { nextTick, watch, type Ref, type WatchStopHandle } from 'vue'
import {
  consumeSearchReveal,
  searchRevealIntent,
} from '../useSearchReveal'

export interface SearchRevealEditor {
  revealText(text: string): boolean
  revealIntegrityReference?(source: IntegrityIssue['source'], isCurrent: () => boolean): Promise<boolean>
}

export interface SearchRevealTab {
  path: string
  loading: boolean
  loadError: string | null
  documentId?: string | null
}

export function watchSearchRevealHandoff(options: {
  activePath: Readonly<Ref<string | null>>
  activeTab: Readonly<Ref<SearchRevealTab | null>>
  editorPane: Ref<SearchRevealEditor | null>
  isReadMode: Readonly<Ref<boolean>>
  isOrdinaryPresentation: Readonly<Ref<boolean>>
  onIntegrityLocationStale?: () => void
}): WatchStopHandle {
  let trackedIntentId: number | null = null
  let enteredTarget = false

  return watch(
    () => [
      searchRevealIntent.value?.id,
      options.activePath.value,
      options.activeTab.value?.path,
      options.activeTab.value?.loading,
      options.activeTab.value?.loadError,
      options.editorPane.value,
      options.isReadMode.value,
      options.isOrdinaryPresentation.value,
    ],
    async () => {
      const pending = searchRevealIntent.value
      if (!pending) {
        trackedIntentId = null
        enteredTarget = false
        return
      }
      if (pending.id !== trackedIntentId) {
        trackedIntentId = pending.id
        enteredTarget = false
      }

      const activePath = options.activePath.value
      if (activePath === pending.path) enteredTarget = true
      else if (enteredTarget) {
        consumeSearchReveal(pending.id)
        trackedIntentId = null
        enteredTarget = false
        return
      } else {
        // The route may still be leaving the source Note for this target.
        return
      }

      const tab = options.activeTab.value
      if (!tab || tab.path !== pending.path || tab.loading) return
      if (tab.loadError) {
        if (pending.integritySource) options.onIntegrityLocationStale?.()
        consumeSearchReveal(pending.id)
        return
      }

      // Reveal is an editor-only presentation intent. Consume it once the
      // target document has loaded in Read Mode or another non-document view.
      if (options.isReadMode.value || !options.isOrdinaryPresentation.value) {
        consumeSearchReveal(pending.id)
        return
      }

      await nextTick()
      if (searchRevealIntent.value?.id !== pending.id) return

      const currentTab = options.activeTab.value
      if (options.activePath.value !== pending.path || !currentTab || currentTab.path !== pending.path) return
      if (currentTab.loading) return
      if (currentTab.loadError || options.isReadMode.value || !options.isOrdinaryPresentation.value) {
        consumeSearchReveal(pending.id)
        return
      }

      const editor = options.editorPane.value
      if (!editor) return
      if (pending.integritySource) {
        const source = pending.integritySource
        const isCurrent = () => searchRevealIntent.value?.id === pending.id
          && options.activePath.value === source.path && options.editorPane.value === editor
          && !options.isReadMode.value && options.isOrdinaryPresentation.value
        const found = (!source.documentId || currentTab.documentId === source.documentId)
          && await editor.revealIntegrityReference?.(source, isCurrent)
        if (!isCurrent()) return
        if (!found) options.onIntegrityLocationStale?.()
      } else {
        editor.revealText(pending.text)
      }
      consumeSearchReveal(pending.id)
    },
    { flush: 'post' },
  )
}
