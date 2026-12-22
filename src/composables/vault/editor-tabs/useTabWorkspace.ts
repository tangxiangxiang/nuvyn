import { computed, ref, toRaw } from 'vue'
import { useRouter } from 'vue-router'
import { getPost, getTree, listPosts, type PostDetail, type PostSummary, type TreeNode } from '../../../lib/api'
import { disposeMarkdownModel, renameMarkdownModel } from '../../../components/vault/monacoModelRegistry'
import type { OpenPostOptions, Tab } from '../../../components/vault/tabs'
import { makeEmptyTab, pathToUrl, TAB_HARD_LIMIT, TAB_SOFT_LIMIT } from './tabState'
import { noteDocumentUrl } from '../../../lib/note-route'
import { useI18n } from '../../useI18n'
import { scopeRootsFor } from '../../../../shared/scopeProtocol'
import {
  applyPostSummaryToWorkspace,
  createLocalPostPatchTracker,
} from './workspacePostSummary'

export function requiresCloseConfirmation(tab: Tab): boolean {
  return tab.raw !== tab.originalRaw
    || tab.revision !== tab.savedRevision
    || tab.savingRevision !== null
    || tab.saveStatus === 'external'
    || tab.externalRaw != null
    || ['error', 'offline'].includes(tab.saveStatus)
}

export function isNoteTabPath(path: string): boolean {
  return ![...scopeRootsFor('diary'), ...scopeRootsFor('ledger')]
    .some((root) => path === root || path.startsWith(`${root}/`))
}

export function previewHasUnsafeState(tab: Tab): boolean {
  return requiresCloseConfirmation(tab)
    || ['dirty', 'saving'].includes(tab.saveStatus)
    || tab.externalKind != null
}

export interface PreviewCloseBarrier {
  commit: () => void
  rollback: () => void
}

export function useTabWorkspace(options: {
  confirm: (message: string) => Promise<boolean>
  toastError: (message: string) => void
  toastInfo: (message: string) => void
  /**
   * Synchronous session persist. Called after every close / rename /
   * restore-failure that mutates `tabs.value`, so a refresh before
   * the debounce flushes the watcher cannot resurrect a closed tab.
   * Optional — callers can bind it later via the `setPersist`
   * returned in the API.
   */
  persist?: () => void
  preparePreviewClose?: (tab: Tab) => Promise<PreviewCloseBarrier | null>
  onPreviewReplaced?: (from: string, to: string) => void
}) {
  const { t } = useI18n()
  const router = useRouter()
  const tree = ref<TreeNode[]>([])
  // Tree state is shared by FileTree and its consumers. Keep
  // loading/error separate from the data so a failed refresh is never
  // represented as an empty calendar.
  const treeLoading = ref(true)
  const treeError = ref<string | null>(null)
  const posts = ref<PostSummary[]>([])
  const tabs = ref<Tab[]>([])
  const activePath = ref<string | null>(null)
  let refreshRequestId = 0
  let openGeneration = 0
  let disposed = false
  let previewPreparation: Promise<unknown> = Promise.resolve()
  const localPostPatches = createLocalPostPatchTracker()
  // The workspace holds an internal mutable slot for the persister.
  // Callers can swap it later (see `setPersist` in the API) — needed
  // because `useTabPersistence` reads `tabs` / `activePath` after the
  // workspace has constructed them, and the persister depends on
  // those refs.
  let persistRef: (() => void) | undefined = options.persist

  const activeTab = computed<Tab | null>(
    () => tabs.value.find((tab) => tab.path === activePath.value) ?? null,
  )
  const isDirty = computed(() =>
    activeTab.value ? activeTab.value.raw !== activeTab.value.originalRaw : false,
  )
  const activeSize = computed(() => {
    const path = activePath.value
    if (!path) return 0
    return posts.value.find((post) => post.path === path)?.size ?? activeTab.value?.raw.length ?? 0
  })

  function navigateTo(path: string | null, userNavigation = false) {
    const route = router.currentRoute.value
    const tab = tabs.value.find(tab => tab.path === path)
    const stableUrl = noteDocumentUrl(tab?.documentId)
    const target = path ? (stableUrl ?? pathToUrl(path)) : '/note'
    if (route.path === target && (route.hash || Object.keys(route.query).length > 0)) return
    // The router verifies document identity asynchronously. A replaced preview
    // must not reopen while its successor is still waiting for its own body.
    const release = tab && stableUrl ? router.beforeResolve(to => {
      if (to.path === target && (disposed || activeTab.value !== tab)) return false
    }) : undefined
    void (userNavigation ? router.push(target) : router.replace(target)).finally(release)
  }

  function hasDocumentRoute(): boolean {
    const name = router.currentRoute.value.name
    return name === 'note-editor' || name === 'note-path' || name === 'legacy-note'
  }

  /** Persist immediately. Best-effort — if persist is not bound
   *  (e.g. unit tests that don't care), this is a no-op. */
  function flushPersist(): void {
    if (!disposed) persistRef?.()
  }

  function setPersist(persist: () => void): void {
    persistRef = persist
  }

  function pinTab(path: string): boolean {
    const tab = tabs.value.find((candidate) => candidate.path === path)
    if (!tab || tab.mode !== 'preview' || !isNoteTabPath(path)) return false
    tab.mode = 'pinned'
    flushPersist()
    return true
  }

  function applyPostDetail(tab: Tab, post: PostDetail): void {
    tab.raw = post.raw
    tab.originalRaw = post.raw
    tab.documentId = post.metadata?.id ?? null
    tab.title = post.metadata?.title || (post.frontmatter.title as string) || post.path
    tab.serverMtime = post.mtime
    tab.loading = false
    tab.loadError = null
  }

  function makeLoadedTab(path: string, post: PostDetail): Tab {
    const tab = makeEmptyTab(path)
    if (isNoteTabPath(path)) tab.mode = 'pinned'
    applyPostDetail(tab, post)
    return tab
  }

  /** Load document data without granting it a visible or persisted tab slot. */
  function loadPostDetached(path: string): Promise<PostDetail> {
    return getPost(path)
  }

  /** Attach a previously loaded document, respecting the normal workspace cap. */
  function attachLoadedPost(path: string, post: PostDetail): boolean {
    const existing = tabs.value.find((tab) => tab.path === path)
    if (existing) {
      if ((existing.loading || existing.loadError) && requiresCloseConfirmation(existing)) {
        return false
      }
      if (existing.loading || existing.loadError) {
        const index = tabs.value.findIndex((tab) => tab.path === path)
        tabs.value.splice(index, 1, makeLoadedTab(path, post))
        disposeMarkdownModel(path)
        flushPersist()
      }
      activePath.value = path
      navigateTo(path)
      return true
    }
    if (tabs.value.length >= TAB_HARD_LIMIT) {
      options.toastError(t('editor.tab_limit', { count: TAB_HARD_LIMIT }))
      return false
    }
    if (tabs.value.length >= TAB_SOFT_LIMIT) options.toastInfo(t('editor.many_tabs'))
    tabs.value.push(makeLoadedTab(path, post))
    activePath.value = path
    navigateTo(path)
    flushPersist()
    return true
  }

  /**
   * Atomically replace existing document slots with a loaded document. The
   * first live source slot is retained; an already-loaded target tab is
   * reused so its local state and Monaco model survive.
   */
  function replaceTabsWithLoadedPost(
    replacedPaths: readonly string[],
    path: string,
    post: PostDetail | null,
  ): boolean {
    const sourcePath = replacedPaths.find((candidate) => (
      candidate !== path && tabs.value.some((tab) => tab.path === candidate)
    ))
    if (!sourcePath) return false

    const target = tabs.value.find((tab) => tab.path === path) ?? null
    if (target && (target.loading || target.loadError) && requiresCloseConfirmation(target)) {
      return false
    }
    const replacement = target && !target.loading && !target.loadError
      ? target
      : post
        ? makeLoadedTab(path, post)
        : null
    if (!replacement) return false

    // Remove a pre-existing target first, then resolve the source index again
    // by path. This preserves the source's tab slot even when the target was
    // located before it in the array.
    if (target && replacement === target) {
      const targetIndex = tabs.value.findIndex((tab) => tab.path === path)
      if (targetIndex !== -1) tabs.value.splice(targetIndex, 1)
    } else if (target) {
      tabs.value.splice(tabs.value.findIndex((tab) => tab.path === path), 1)
      disposeMarkdownModel(path)
    }

    const sourceIndex = tabs.value.findIndex((tab) => tab.path === sourcePath)
    if (sourceIndex === -1) return false
    tabs.value.splice(sourceIndex, 1, replacement)

    const removedPaths = [...new Set(replacedPaths)]
      .filter((candidate) => candidate !== sourcePath && candidate !== path)
      .map((candidate) => ({
        path: candidate,
        index: tabs.value.findIndex((tab) => tab.path === candidate),
      }))
      .filter(({ index }) => index !== -1)
      .sort((a, b) => b.index - a.index)
    for (const removed of removedPaths) {
      tabs.value.splice(removed.index, 1)
      disposeMarkdownModel(removed.path)
    }
    disposeMarkdownModel(sourcePath)

    activePath.value = path
    navigateTo(path)
    flushPersist()
    return true
  }

  async function refresh() {
    const requestId = ++refreshRequestId
    const startedAtPatchSeq = localPostPatches.currentSeq()
    treeLoading.value = true
    treeError.value = null
    try {
      const [nextTree, nextPosts] = await Promise.all([getTree(), listPosts()])
      if (requestId !== refreshRequestId) return
      let mergedTree = nextTree
      let mergedPosts = nextPosts
      for (const patch of localPostPatches.after(startedAtPatchSeq)) {
        const merged = applyPostSummaryToWorkspace(mergedTree, mergedPosts, patch.post)
        mergedTree = merged.tree
        mergedPosts = merged.posts
      }
      tree.value = mergedTree
      posts.value = mergedPosts
      localPostPatches.settleThrough(startedAtPatchSeq)
    } catch (error) {
      if (requestId === refreshRequestId) {
        treeError.value = error instanceof Error && error.message
          ? error.message
          : String(error)
      }
      throw error
    } finally {
      if (requestId === refreshRequestId) treeLoading.value = false
    }
  }

  function applyPostSummary(post: PostSummary): void {
    const snapshot = localPostPatches.record(post).post
    const next = applyPostSummaryToWorkspace(tree.value, posts.value, snapshot)
    tree.value = next.tree
    posts.value = next.posts
    const tab = tabs.value.find((candidate) => candidate.path === post.path)
    if (tab) tab.title = post.title
  }

  /**
   * Find the reactive proxy for a plain tab object inside `tabs.value`.
   * Vue's `reactive()` wraps array elements in proxies on push, so
   * writes must go through the proxy to fire effect notifications.
   * Plain-object writes bypass the proxy `set` trap and silently
   * miss downstream computed recomputations (workspaceTabs, strip
   * title, save status, etc).
   *
   * The plain object is what we hold across `await getPost(...)` —
   * comparing with `===` against stored elements doesn't work because
   * the array stores proxies, so we unwrap with `toRaw` to check
   * membership. Returns null when the tab has been spliced from the
   * array — the caller must NOT resurrect it.
   */
  function liveTabFor(plainTab: Tab): Tab | null {
    if (disposed) return null
    const live = tabs.value.find((candidate) => toRaw(candidate) === plainTab)
    return live ?? null
  }

  async function populateTab(plainTab: Tab, path: string): Promise<void> {
    try {
      const post = await loadPostDetached(path)
      const live = liveTabFor(plainTab)
      if (!live) return
      // A rename changes the request's address, not its ownership. Reload the
      // current address rather than applying the old path's body/metadata.
      if (live.path !== path) return populateTab(plainTab, live.path)
      applyPostDetail(live, post)
    } catch (error) {
      const live = liveTabFor(plainTab)
      if (!live) return
      if (live.path !== path) return populateTab(plainTab, live.path)
      live.loadError = (error as Error).message
      live.loading = false
    }
  }

  async function openPost(path: string, openOptions: OpenPostOptions = {}) {
    if (disposed) return
    const generation = ++openGeneration
    const current = () => !disposed && generation === openGeneration && (openOptions.isCurrent?.() ?? true)
    const mode = openOptions.mode === 'preview' && isNoteTabPath(path) ? 'preview' : 'pinned'
    let existing = tabs.value.find((tab) => tab.path === path)
    const verified = openOptions.routePost
    if (existing && verified?.metadata && existing.documentId !== verified.metadata.id) {
      if (requiresCloseConfirmation(existing)) {
        // The URL must not show a stale tab from a different document identity.
        // Keep that draft open and protected under its original identity.
        activePath.value = null
        return
      }
      tabs.value.splice(tabs.value.indexOf(existing), 1)
      disposeMarkdownModel(path)
      existing = undefined
    }
    if (existing) {
      if (mode === 'pinned') pinTab(path)
      activePath.value = path
      if (!openOptions.fromRoute) {
        // Double-clicking a preview can occur before its first body read.
        // The new user intent still owns navigation, even without a cached ID.
        navigateTo(path, Boolean(noteDocumentUrl(existing.documentId)) || hasDocumentRoute() || router.currentRoute.value.name === 'note')
      }
      return
    }
    let replacement: Tab | null = null
    let barrier: PreviewCloseBarrier | null = null
    if (isNoteTabPath(path) && (mode === 'preview' || openOptions.reusePreview)) {
      const preview = tabs.value.find((tab) => tab.mode === 'preview' && isNoteTabPath(tab.path))
      if (preview) {
        const previousPath = preview.path
        if (!previewHasUnsafeState(preview)) {
          const preparation = previewPreparation.then(() => (
            current() && tabs.value.includes(preview) && preview.mode === 'preview'
              ? options.preparePreviewClose?.(preview) ?? null
              : null
          ))
          previewPreparation = preparation.catch(() => {})
          try { barrier = await preparation } catch { /* retain on uncertainty */ }
        }
        if (!current()) { barrier?.rollback(); return }
        if (tabs.value.includes(preview) && preview.path === previousPath && preview.mode === 'preview') {
          if (barrier && !previewHasUnsafeState(preview)) replacement = preview
          else pinTab(preview.path)
        } else if (tabs.value.includes(preview) && preview.mode === 'preview') {
          pinTab(preview.path)
        }
        if (!replacement) { barrier?.rollback(); barrier = null }
      }
    }
    if (!current()) { barrier?.rollback(); return }
    if (!replacement && tabs.value.length >= TAB_HARD_LIMIT) {
      options.toastError(t('editor.tab_limit', { count: TAB_HARD_LIMIT }))
      return
    }
    if (!replacement && tabs.value.length >= TAB_SOFT_LIMIT) {
      options.toastInfo(t('editor.many_tabs'))
    }
    const plainTab = makeEmptyTab(path)
    if (verified) applyPostDetail(plainTab, verified)
    if (isNoteTabPath(path)) plainTab.mode = mode
    if (replacement) {
      const index = tabs.value.indexOf(replacement)
      tabs.value.splice(index, 1, plainTab)
      disposeMarkdownModel(replacement.path)
      options.onPreviewReplaced?.(replacement.path, path)
      barrier!.commit()
    } else tabs.value.push(plainTab)
    activePath.value = path
    if (!openOptions.fromRoute && !hasDocumentRoute() && router.currentRoute.value.name !== 'note') navigateTo(path)
    flushPersist()
    if (!verified) await populateTab(plainTab, path)
    const live = liveTabFor(plainTab)
    if (!live) return
    if (!openOptions.fromRoute && current() && activePath.value === live.path) {
      navigateTo(live.path, Boolean(noteDocumentUrl(live.documentId)))
    }
    flushPersist()
    if (openOptions.refresh !== false) await refresh()
  }

  async function restoreOneTab(path: string): Promise<boolean> {
    if (tabs.value.find((tab) => tab.path === path)) return true
    const plainTab = makeEmptyTab(path)
    if (isNoteTabPath(path)) plainTab.mode = 'pinned'
    tabs.value.push(plainTab)
    flushPersist()
    try {
      const post = await getPost(path)
      // Race guard: if the user closed this tab while the request was
      // pending, the plainTab has already been spliced from the
      // array. Don't resurrect it. If a NEW tab for the same path
      // has since been opened (e.g. via the file tree), the restore
      // is a no-op — the new tab stands on its own and the missing
      // toast must NOT fire for it.
      const live = liveTabFor(plainTab)
      if (!live) {
        flushPersist()
        return tabs.value.some((candidate) => candidate.path === path)
      }
      // Writes go through the reactive Proxy so dependent computeds
      // (workspaceTabs, EditorTabs re-render) actually recompute.
      live.raw = post.raw
      live.originalRaw = post.raw
      live.documentId = post.metadata?.id ?? null
      live.title = post.metadata?.title || (post.frontmatter.title as string) || path
      live.serverMtime = post.mtime
      live.loading = false
      live.loadError = null
      flushPersist()
      return true
    } catch {
      // Failure branch must NOT splice a same-path tab opened by the
      // user in the meantime — that would silently discard any
      // local edits. Compare by plain-object identity, falling back
      // to path-based membership only when our own placeholder is
      // still in the array.
      const live = liveTabFor(plainTab)
      if (live) {
        const index = tabs.value.findIndex(
          (candidate) => toRaw(candidate) === plainTab,
        )
        if (index !== -1) tabs.value.splice(index, 1)
      }
      flushPersist()
      // If a same-path tab is now open (e.g. the user reopened it
      // while our restore was in flight), the restore failure is a
      // no-op for the user — don't report "file missing" for a tab
      // they can see and edit.
      return tabs.value.some((candidate) => candidate.path === path)
    }
  }

  async function closeTab(path: string, closeOptions?: { skipDirtyCheck?: boolean }): Promise<boolean> {
    const index = tabs.value.findIndex((tab) => tab.path === path)
    if (index === -1) return true
    const tab = tabs.value[index]
    if (!closeOptions?.skipDirtyCheck && requiresCloseConfirmation(tab)) {
      const ok = await options.confirm(t('editor.discard_one', { path: tab.path }))
      if (!ok) return false
    }
    tabs.value.splice(index, 1)
    disposeMarkdownModel(path)
    if (activePath.value === path) {
      const next = hasDocumentRoute() ? null : tabs.value[index] ?? tabs.value[index - 1] ?? null
      activePath.value = next ? next.path : null
      navigateTo(activePath.value)
    }
    flushPersist()
    return true
  }

  function validClosePaths(paths: string[]): string[] {
    return paths.filter((path) => tabs.value.some((tab) => tab.path === path))
  }

  async function confirmCloseMany(paths: string[]): Promise<boolean> {
    if (paths.length === 0) return true
    const valid = validClosePaths(paths)
    if (valid.length === 0) return true
    const dirty = valid.filter((path) => {
      const tab = tabs.value.find((candidate) => candidate.path === path)
      return tab && requiresCloseConfirmation(tab)
    })
    if (dirty.length === 0) return true
    return options.confirm(
      dirty.length === 1
        ? t('editor.discard_one', { path: dirty[0] })
        : t('editor.discard_many', { count: dirty.length }),
    )
  }

  function closeManyConfirmed(paths: string[]): void {
    const valid = paths.filter((path) => tabs.value.some((tab) => tab.path === path))
    if (valid.length === 0) return
    const activeIndex = tabs.value.findIndex((tab) => tab.path === activePath.value)
    const closesActive = activePath.value !== null && valid.includes(activePath.value)
    const sorted = [...valid].sort((a, b) => {
      const aIndex = tabs.value.findIndex((tab) => tab.path === a)
      const bIndex = tabs.value.findIndex((tab) => tab.path === b)
      return bIndex - aIndex
    })
    for (const path of sorted) {
      const index = tabs.value.findIndex((tab) => tab.path === path)
      if (index !== -1) tabs.value.splice(index, 1)
      disposeMarkdownModel(path)
    }
    if (closesActive) {
      const next = hasDocumentRoute() ? null : tabs.value[activeIndex] ?? tabs.value[activeIndex - 1] ?? null
      activePath.value = next?.path ?? null
      navigateTo(activePath.value)
    }
    flushPersist()
  }

  async function closeMany(paths: string[]): Promise<boolean> {
    const confirmed = await confirmCloseMany(paths)
    if (!confirmed) return false
    closeManyConfirmed(paths)
    return true
  }

  function selectTab(path: string) {
    openGeneration += 1
    if (path === activePath.value) return
    const tab = tabs.value.find((candidate) => candidate.path === path)
    if (!tab) return
    activePath.value = path
    navigateTo(path, Boolean(noteDocumentUrl(tab.documentId)))
  }

  function reorderTabs(paths: readonly string[]): boolean {
    if (paths.length !== tabs.value.length || new Set(paths).size !== paths.length) return false
    const byPath = new Map(tabs.value.map((tab) => [tab.path, tab]))
    if (paths.some((path) => !byPath.has(path))) return false
    if (paths.every((path, index) => tabs.value[index]?.path === path)) return false
    tabs.value = paths.map((path) => byPath.get(path)!)
    flushPersist()
    return true
  }

  function renameOpenDocuments(mappings: ReadonlyArray<{ from: string; to: string }>): void {
    const bySource = new Map(
      mappings.filter(({ from, to }) => from && to && from !== to).map((item) => [item.from, item.to]),
    )
    if (bySource.size === 0) return
    for (const [fromPath, nextPath] of bySource) {
      const source = tabs.value.find((tab) => tab.path === fromPath)
      if (!source) continue
      const duplicateIndex = tabs.value.findIndex((tab) => tab !== source && tab.path === nextPath)
      if (duplicateIndex !== -1) tabs.value.splice(duplicateIndex, 1)
      renameMarkdownModel(fromPath, nextPath)
      source.path = nextPath
    }
    // Replace the array identity so shallow persistence/watch consumers record
    // non-active tab migrations too.
    tabs.value = [...tabs.value]
    const nextActive = activePath.value ? bySource.get(activePath.value) : null
    if (nextActive) {
      activePath.value = nextActive
      navigateTo(nextActive)
    }
    flushPersist()
  }

  function removeOpenDocuments(paths: readonly string[]): void {
    closeManyConfirmed([...new Set(paths)])
  }

  return {
    tree,
    treeLoading,
    treeError,
    posts,
    tabs,
    activePath,
    activeTab,
    isDirty,
    activeSize,
    refresh,
    applyPostSummary,
    openPost,
    pinTab,
    dispose: () => { disposed = true; openGeneration += 1; refreshRequestId += 1 },
    loadPostDetached,
    attachLoadedPost,
    replaceTabsWithLoadedPost,
    restoreOneTab,
    closeTab,
    closeMany,
    confirmCloseMany,
    closeManyConfirmed,
    selectTab,
    reorderTabs,
    renameOpenDocuments,
    removeOpenDocuments,
    navigateTo,
    setPersist,
  }
}
