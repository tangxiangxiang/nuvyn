import { computed, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { OpenPostOptions } from '../../../components/vault/tabs'

export function useRouteSync(options: {
  activePath: Ref<string | null>
  activeDocumentId?: () => string | null | undefined
  openPost: (path: string, options?: OpenPostOptions) => Promise<void>
  onRouteIntent?: (path: string | null) => void
}) {
  const route = useRoute()
  const router = useRouter()
  // Search carries explicit, one-shot browsing intent. Consume it immediately
  // so a refresh of the same URL becomes a normal retained document open.
  function takeMode(): 'preview' | undefined {
    const history = router.options.history
    if (history.state.nuvynTabMode !== 'preview') return undefined
    history.replace(history.location, { ...history.state, nuvynTabMode: null })
    return 'preview'
  }
  const initialMode = takeMode()
  const routeProblem = computed(() => route.meta.noteProblem)
  const routePath = computed<string | null>(() => {
    if (route.meta.notePost) return route.meta.notePost.path
    if (routeProblem.value || route.meta.noteFolder) return null
    const pathMatch = (route.params.pathMatch as string[] | undefined) ?? []
    return pathMatch.length ? pathMatch.join('/') : null
  })

  function routeOpenOptions(mode?: 'preview'): OpenPostOptions {
    return {
      ...(mode ? { mode } : {}),
      ...(route.meta.notePost ? { routePost: route.meta.notePost, fromRoute: true } : {}),
    }
  }

  watch(() => route.fullPath, () => {
    const path = routePath.value
    if (route.name === 'note' || routeProblem.value || route.meta.noteFolder) options.activePath.value = null
    options.onRouteIntent?.(path)
    const mode = takeMode()
    const expectedId = route.meta.notePost?.metadata?.id
    if (path && (path !== options.activePath.value || (expectedId && expectedId !== options.activeDocumentId?.()))) {
      void options.openPost(path, routeOpenOptions(mode))
    }
  }, { flush: 'sync' })

  return { routePath, routeProblem, routeOpenOptions, initialMode, isBlankNoteRoute: () => route.name === 'note' || Boolean(route.meta.noteFolder) }
}
