<script setup lang="ts">
import { ref, computed, watch, nextTick, onBeforeUnmount, onMounted } from 'vue'
import { NButton, NDropdown, NIcon, NInput, type InputInst } from 'naive-ui'
import { Search } from '@vicons/tabler'
import { useMediaQuery } from '@vueuse/core'
import type { TreeNode, PostSummary, NoteBatchPreview, NoteBatchRequest } from '../../lib/api'
import { parseTagQuery, type TagQuery } from '../../lib/tags'
import { projectFileTree, projectNoteVisibility } from './fileTreeProjection'
import NoteBatchDialog from './NoteBatchDialog.vue'
import { chooseNoteTreeEntries, restrictNoteTreeSelection } from './noteTreeSelection'
import { normalizeNoteBatchEntries } from '../../../shared/noteBatchProtocol'
import TreeRow from './TreeRow.vue'
import type { TabMode } from './tabs'
import { useConfirm } from '../../composables/useConfirm'
import { usePrompt } from '../../composables/usePrompt'
import { useToast } from '../../composables/useToast'
import { blockedMessage, isProtectedRoot } from '../../../shared/archiveProtocol'
import { applyNoteBatch, createPost, createFolder as createFolderApi, patchPost, deletePost, getNoteDeletePreview, renameFolder, deleteFolder, getRenameImpact, setNoteItemHidden } from '../../lib/api'
import { canHideNoteItem, isNoteItemHidden, noteParentPath } from '../../../shared/noteVisibility'
import { isNuvynShortcutBlocked } from '../../lib/keyboard'
import { noteTreeHideKey } from '../../features/shortcuts/catalog'
import { suggestSlug } from '../../lib/ai-api'
import { isSlugSegment, toLocalSlug } from '../../../shared/slug'
import { useScopeFilter } from '../../composables/vault/useScopeFilter'
import { getFallbackVaultFileChanges } from '../../composables/vault/context/fileChanges'
import { useOptionalVaultContext } from '../../composables/vault/context/useVaultContext'
import { useI18n } from '../../composables/useI18n'
import { useFileTreePreferences } from '../../composables/vault/useFileTreePreferences'
import { clearMetadataDraftForPath, updateMetadataDraftPath } from './metadataDraftStore'
import { classifyDiaryPath, isManagedDiaryPath } from '../../../shared/diaryProtocol'
import { NUVYN_BROWSER_STORAGE_KEYS, nuvynBoardDragMime, readDataTransfer, readStorageKey, writeStorageKey } from '../../technicalNamespace'

const props = withDefaults(defineProps<{
  tree: TreeNode[]
  posts?: PostSummary[]
  currentPath: string | null
  reloadVisibility?: () => Promise<void>
  exactPathFilter?: string | null
  exactPathFilterLabel?: string | null
  exactPathFilterActionLabel?: string | null
}>(), {
  posts: () => [],
  exactPathFilter: null,
  exactPathFilterLabel: null,
  exactPathFilterActionLabel: null,
})
const emit = defineEmits<{
  select: [path: string, mode?: TabMode]
  refresh: []
  'export-document': [path: string]
  'export-folder': [path: string]
  'import-documents': [folder: string]
  'clear-exact-path-filter': []
}>()

const { confirm } = useConfirm()
const { prompt } = usePrompt()
const toast = useToast()
const { t } = useI18n()
const { compactFileTree } = useFileTreePreferences()
const vaultContext = useOptionalVaultContext()
const lifecycle = vaultContext?.lifecycle
const publishChange = vaultContext?.fileChanges.publish ?? getFallbackVaultFileChanges().publish
const searchInputRef = ref<InputInst | null>(null)
const fileTreeRootRef = ref<HTMLElement | null>(null)
const revealedFolders = defineModel<Set<string>>('revealedFolders', { default: () => new Set() })
const changingVisibility = ref(false)
let hoveredMouseLine: Element | null = null
const noteVisibilityEnabled = computed(() => activeScope.value === 'note')
const revealAllowed = computed(() => noteVisibilityEnabled.value && !effectiveQuery.value && !exactPathFilterActive.value)
const parentsWithHiddenItems = computed(() => {
  const parents = new Set<string>()
  function visit(nodes: readonly TreeNode[]) {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue
      if (node.children.some(isNoteItemHidden)) parents.add(node.path)
      visit(node.children)
    }
  }
  visit(props.tree)
  return parents
})

function clearRevealBelow(path: string) {
  revealedFolders.value = new Set([...revealedFolders.value].filter(folder =>
    folder !== path && !folder.startsWith(path + '/')))
}

function toggleReveal(path: string) {
  if (!revealAllowed.value || !parentsWithHiddenItems.value.has(path)) return
  if (revealedFolders.value.has(path)) clearRevealBelow(path)
  else {
    revealedFolders.value = new Set([...revealedFolders.value, path])
    if (!expanded.value.has(path)) toggle(path)
  }
  focusTreeRow(path, 'folder')
}

async function toggleHidden(path: string, kind: TreeNode['kind']) {
  if (!noteVisibilityEnabled.value || changingVisibility.value || !canHideNoteItem(path)) return
  const item = visibleItems.value.find(({ node }) => node.path === path && node.kind === kind)?.node
  if (!item) return
  const hidden = !isNoteItemHidden(item)
  const parent = noteParentPath(path)
  const restoreFocus = fileTreeRootRef.value?.contains(document.activeElement) || document.activeElement === document.body
  changingVisibility.value = true
  try {
    await setNoteItemHidden(path, kind, hidden)
    if (hidden && kind === 'folder') clearRevealBelow(path)
    if (props.reloadVisibility) await props.reloadVisibility()
    else emit('refresh')
    if (restoreFocus && noteVisibilityEnabled.value) {
      if (hidden && !revealedFolders.value.has(parent)) focusTreeRow(parent, 'folder')
      else focusTreeRow(path, kind)
    }
  } catch {
    toast.error(t('file_tree.visibility_failed'))
  } finally {
    changingVisibility.value = false
  }
}

function trackVisibilityHover(event: PointerEvent) {
  hoveredMouseLine = event.pointerType === 'mouse' && event.target instanceof Element
    ? event.target.closest('.row-line')
    : null
}

function clearVisibilityHover() {
  hoveredMouseLine = null
}

function onVisibilityShortcut(event: KeyboardEvent) {
  if (!noteVisibilityEnabled.value || event.defaultPrevented || event.repeat || event.isComposing
    || event.key.toLowerCase() !== noteTreeHideKey.toLowerCase()
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || event.keyCode === 229 || contextMenu.value || batchRequest.value || selectedRows.value.size
    || touchSelection.value || changingVisibility.value || isNuvynShortcutBlocked(event)
    || document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"], .palette, .n-modal-mask, .n-drawer-mask')
    || document.activeElement?.closest('.monaco-editor, input, textarea, select, [contenteditable="true"]')) return
  // Only the actual visible row line counts. A hovered ancestor <li> also
  // contains all its expanded descendants and is not the intended target.
  if (!hoveredMouseLine?.matches(':hover') || !fileTreeRootRef.value?.contains(hoveredMouseLine)) return
  const row = hoveredMouseLine.closest<HTMLElement>('[data-tree-key]')
  if (!row?.dataset.treePath || !canHideNoteItem(row.dataset.treePath)) return
  const kind = row.dataset.treeKind
  if (kind !== 'file' && kind !== 'folder') return
  event.preventDefault()
  event.stopPropagation()
  void toggleHidden(row.dataset.treePath, kind)
}

onMounted(() => document.addEventListener('keydown', onVisibilityShortcut))
onBeforeUnmount(() => document.removeEventListener('keydown', onVisibilityShortcut))
const selectedRows = ref(new Set<string>())
const touchSelection = ref(false)
const hasCoarsePointer = useMediaQuery('(pointer: coarse)')
const selectionAnchor = ref<string | null>(null)
const batchRequest = ref<NoteBatchRequest | null>(null)
const contextMenu = ref<{ key: string; x: number; y: number } | null>(null)
const batchFailure = ref<string | null>(null)
const applyingBatch = ref(false)
const touchBatchOptions = computed(() => [
  { key: 'move', label: t('file_tree.move_selection') },
  { key: 'delete', label: t('file_tree.batch_delete') },
])
const dirtyPaths = computed(() => vaultContext?.editor?.tabs.value.filter(tab => tab.raw !== tab.originalRaw).map(tab => tab.path) ?? [])

function canSelectRow(node: Pick<TreeNode, 'path'>) {
  return !isProtectedRoot(node.path) && classifyDiaryPath(node.path) === 'outside'
}
function clearSelection() {
  selectedRows.value = new Set()
  touchSelection.value = false
  selectionAnchor.value = null
}
function selectRow(path: string, kind: TreeNode['kind'], mode: 'toggle' | 'range' | 'touch') {
  if (!canSelectRow({ path })) return
  const key = nodeKey({ path, kind })
  const selectable = visibleItems.value.filter(({ node }) => canSelectRow(node)).map(({ node }) => nodeKey(node))
  if (mode === 'touch') {
    touchSelection.value = true
    selectedRows.value = new Set([key])
  } else {
    selectedRows.value = chooseNoteTreeEntries(selectedRows.value, selectable, key, selectionAnchor.value, mode)
  }
  if (mode !== 'range' || selectionAnchor.value === null) selectionAnchor.value = key
  focusTreeRow(path, kind)
}
function selectBatchAction(key: string | number) {
  if (key === 'move' || key === 'delete') openBatch(key)
}
function openBatch(action: 'move' | 'delete') {
  const entries = normalizeNoteBatchEntries(visibleItems.value.flatMap(({ node }) =>
    selectedRows.value.has(nodeKey(node)) && canSelectRow(node) ? [{ path: node.path, kind: node.kind }] : []))
  if (!entries.length) return
  batchFailure.value = null
  batchRequest.value = { action, entries }
}

function closeContextMenu() {
  contextMenu.value = null
  document.removeEventListener('click', closeContextMenu)
  document.removeEventListener('keydown', onContextMenuKeydown, true)
}

function onContextMenuKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopImmediatePropagation()
  closeContextMenu()
}

function openContextMenu(path: string, kind: TreeNode['kind'], x: number, y: number) {
  const key = nodeKey({ path, kind })
  // Preserve batch context-menu targeting without changing the active reader path.
  if (selectedRows.value.size && !selectedRows.value.has(key) && canSelectRow({ path })) {
    selectedRows.value = new Set([key])
  }
  contextMenu.value = { key, x, y }
  void nextTick(() => {
    if (contextMenu.value?.key !== key) return
    const menu = document.querySelector<HTMLElement>('.tree-context-menu')
    if (menu) {
      const gutter = 8
      contextMenu.value = {
        key,
        x: Math.max(gutter, Math.min(x, window.innerWidth - menu.offsetWidth - gutter)),
        y: Math.max(gutter, Math.min(y, window.innerHeight - menu.offsetHeight - gutter)),
      }
    }
    document.addEventListener('click', closeContextMenu, { once: true })
    document.addEventListener('keydown', onContextMenuKeydown, true)
  })
}

onBeforeUnmount(closeContextMenu)
function closeBatch() {
  batchRequest.value = null
  const row = visibleItems.value.find(({ node }) => nodeKey(node) === focusedNodeKey.value)?.node
  if (row) focusTreeRow(row.path, row.kind)
}
async function executeBatch(plan: NoteBatchPreview, updateReferences: boolean) {
  if (applyingBatch.value) return
  applyingBatch.value = true
  batchFailure.value = null
  try {
    const result = lifecycle?.applyBatch ? await lifecycle.applyBatch(plan, updateReferences) : await applyNoteBatch(plan, updateReferences)
    for (const { from, to } of result.mappings) {
      if (to === null) clearMetadataDraftForPath(from)
      else updateMetadataDraftPath(from, to)
    }
    for (const entry of result.entries) {
      if (!entry.target) continue
      if (entry.kind === 'folder') remapExpandedFolder(entry.path, entry.target)
      const parts = entry.target.split('/').slice(0, -1)
      for (let i = 1; i <= parts.length; i++) expanded.value.add(parts.slice(0, i).join('/'))
    }
    expanded.value = new Set(expanded.value)
    saveExpanded()
    if (!lifecycle?.applyBatch) emit('refresh')
    clearSelection()
    closeBatch()
    const first = result.entries.find(entry => entry.target)
    if (first?.target) focusTreeRow(first.target, first.kind)
    toast.success(t('file_tree.batch_done'))
  } catch (error) {
    batchFailure.value = (error as Error).message
  } finally {
    applyingBatch.value = false
  }
}

function openSingleMove(source: string, kind: TreeNode['kind'], target: string | null = null) {
  if (!canSelectRow({ path: source }) || !findNode(props.tree, source, kind)) return
  batchFailure.value = null
  batchRequest.value = { action: 'move', entries: [{ path: source, kind }], ...(target === null ? {} : { destination: target }) }
}
// Presentation defense only. The server-side document mutation policy is the
// authority, but the tree should not offer an ordinary move into the reserved
// Diary namespace in the first place.
function blockDiaryDestination(path: string): boolean {
  if (classifyDiaryPath(path) === 'outside') return false
  toast.error(t('file_tree.diary_namespace_move_blocked'))
  return true
}

const STORAGE_KEY = NUVYN_BROWSER_STORAGE_KEYS.vaultExpandedPaths
const PATH_MIME = nuvynBoardDragMime('path')
const KIND_MIME = nuvynBoardDragMime('kind')
const expanded = ref<Set<string>>(new Set(loadExpanded()))

// Scope filter is owned by useScopeFilter (shared with the NavBar that
// renders the chips). We only read activeScope here — the filter is
// applied to topLevel below, and the chips live in the NavBar.
const { activeScope } = useScopeFilter()

async function suggestEnglishSlug(input: string, kind: 'file' | 'folder'): Promise<string> {
  const trimmed = input.trim()
  if (!trimmed) return ''
  const local = toLocalSlug(trimmed)
  if (local && /^[\x00-\x7F]+$/.test(trimmed)) return local
  try {
    const out = await suggestSlug({ input: trimmed, kind })
    return out.slug
  } catch (e: any) {
    if (local) return local
    toast.error(t('file_tree.ai_slug_failed', { error: e.message ?? t('common.unknown_error') }))
    return trimmed
  }
}

// Keep scope, exact-path, and query semantics in one data projection. Neither
// export scope nor matching rows are inferred from rendered DOM/expansion.
const displayTree = computed(() => noteVisibilityEnabled.value
  ? projectNoteVisibility(props.tree, revealAllowed.value ? revealedFolders.value : new Set())
  : props.tree)
const topLevel = computed(() => projectFileTree({
  tree: displayTree.value,
  posts: props.posts,
  scope: activeScope.value,
  query: parsedQuery.value,
  exactPathFilter: props.exactPathFilter,
}))
// Only ambiguous display titles pay the cost of an always-visible path hint.
// Count across visible entries before applying the search filter; a hidden
// sibling should not affect path hints on normally visible rows.
const duplicateTitles = computed<Set<string>>(() => {
  const counts = new Map<string, number>()
  const walk = (node: TreeNode) => {
    if (node.kind === 'file') {
      const title = (node.title.trim() || node.name).toLocaleLowerCase()
      counts.set(title, (counts.get(title) ?? 0) + 1)
    } else node.children.forEach(walk)
  }
  displayTree.value.forEach(walk)
  return new Set([...counts].filter(([, count]) => count > 1).map(([title]) => title))
})

// VaultView owns the filter so it survives FileTree being unmounted while the
// user visits another side-panel view. It intentionally remains session-only.
const contentText = defineModel<string>('filter', { default: '' })

const effectiveQuery = computed(() => contentText.value.trim())
const exactPathFilterActive = computed(() => props.exactPathFilter !== null)
// Phase 1.1 fix: every FileTree search now flows through the shared
// query model — no separate legacy branch for plain-text queries.
// This guarantees three things:
//   (a) The text channel is AND-tokenized (`redis cache` → both
//       tokens must match) regardless of whether `#tags` are also
//       present.
//   (b) Text tokens never search the body summary, matching the
//       pre-Phase-1 substring scope exactly.
//   (c) Bare `#` produces an empty query, so the user sees the
//       full tree while they finish typing — no silent "filter
//       for literal #" branch that would empty the result list.
const parsedQuery = computed<TagQuery>(() => parseTagQuery(contentText.value))

// Per-file match annotation, derived by re-walking the already-filtered
// tree. Each text token is assigned to its first matching field in
// this order: title, filename, directory path. Tag tokens (`#xxx` /
// `-#xxx`) are NOT annotated — the tooltip is specifically about
// text-match fields (title/filename/directory), and a separate
// "matched in tags" annotation is Phase 3 territory. Folder matches
// are not annotated — a folder kept because the user typed its name
// is a scope expansion, not a "match", and adding a tooltip there
// would be noise. The derived map is empty when there are no text
// tokens, so TreeRow's `matchInfo?` prop stays unset and Vue strips
// the `title` attribute entirely.
export interface MatchInfo {
  name?: boolean
  path?: boolean
  title?: boolean
}
const matchedFields = computed<Map<string, MatchInfo>>(() => {
  if (exactPathFilterActive.value) return new Map()
  const tokens = parsedQuery.value.textTokens
  if (tokens.length === 0) return new Map()
  const m = new Map<string, MatchInfo>()
  const walk = (node: TreeNode) => {
    if (node.kind !== 'file') {
      for (const c of node.children) walk(c)
      return
    }
    const info: MatchInfo = {}
    const nameLc = node.name.toLocaleLowerCase()
    const titleLc = node.title.toLocaleLowerCase()
    const directoryLc = node.path.split('/').slice(0, -1).join('/').toLocaleLowerCase()
    for (const needle of tokens) {
      if (titleLc.includes(needle)) info.title = true
      else if (nameLc.includes(needle)) info.name = true
      else if (directoryLc.includes(needle)) info.path = true
    }
    if (info.path || info.name || info.title) m.set(node.path, info)
  }
  for (const n of topLevel.value) walk(n)
  return m
})

// When a search is active, force every folder in the *filtered* tree to
// be expanded so the user sees the matches without clicking through.
// We don't write to `expanded` itself — that set is persisted to
// localStorage and represents the user's deliberate collapse state. The
// search-time override is layered on top via `effectiveExpanded`, and
// disappears the moment the query clears, restoring the saved layout.
const searchForcedExpanded = computed<Set<string> | null>(() => {
  if (!effectiveQuery.value && !exactPathFilterActive.value) return null
  const set = new Set<string>()
  const walk = (n: TreeNode) => {
    if (n.kind !== 'folder') return
    set.add(n.path)
    for (const c of n.children) walk(c)
  }
  for (const n of topLevel.value) walk(n)
  return set
})
const effectiveExpanded = computed<Set<string>>(() => {
  const base = expanded.value
  const over = searchForcedExpanded.value
  if (!over) return base
  const u = new Set(base)
  for (const p of over) u.add(p)
  return u
})

type VisibleTreeItem = { node: TreeNode; parentKey: string | null }
const visibleItems = computed<VisibleTreeItem[]>(() => {
  const items: VisibleTreeItem[] = []
  const walk = (nodes: TreeNode[], parentKey: string | null) => {
    for (const node of nodes) {
      items.push({ node, parentKey })
      if (node.kind === 'folder' && effectiveExpanded.value.has(node.path)) {
        walk(node.children, nodeKey(node))
      }
    }
  }
  walk(topLevel.value, null)
  return items
})
const focusedNodeKey = ref<string | null>(null)

function nodeKey(node: Pick<TreeNode, 'kind' | 'path'>): string {
  return `${node.kind}:${node.path}`
}

function setFocused(path: string, kind: 'file' | 'folder') {
  focusedNodeKey.value = `${kind}:${path}`
}

function focusTreeRow(path: string, kind: 'file' | 'folder') {
  const key = `${kind}:${path}`
  setFocused(path, kind)
  nextTick(() => {
    const rows = fileTreeRootRef.value?.querySelectorAll<HTMLElement>('[data-tree-key]') ?? []
    const row = Array.from(rows).find((candidate) => candidate.dataset.treeKey === key)
    row?.focus({ preventScroll: true })
  })
}

function onTreeKeydown(e: KeyboardEvent) {
  // The exact-path context action is a real button owned by the FileTree
  // header. Let its native Enter/Space activation reach the button instead
  // of treating the event as a treeitem command for the last focused row.
  const eventTarget = e.target instanceof HTMLElement ? e.target : null
  if (eventTarget?.closest('button, input, textarea, select, [contenteditable="true"]')) return

  if (e.key === 'Escape' && (selectedRows.value.size || touchSelection.value)) {
    e.preventDefault()
    e.stopPropagation()
    clearSelection()
    return
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    searchInputRef.value?.focus()
    return
  }
  const index = visibleItems.value.findIndex(({ node }) => nodeKey(node) === focusedNodeKey.value)
  if (index < 0) return
  const item = visibleItems.value[index]
  const node = item.node
  let target: VisibleTreeItem | undefined
  if (e.key === 'ArrowDown') target = visibleItems.value[index + 1]
  else if (e.key === 'ArrowUp') target = visibleItems.value[index - 1]
  else if (e.key === 'ArrowRight' && node.kind === 'folder') {
    if (!effectiveExpanded.value.has(node.path)) toggle(node.path)
    else target = visibleItems.value[index + 1]
  } else if (e.key === 'ArrowLeft') {
    if (node.kind === 'folder' && effectiveExpanded.value.has(node.path)) toggle(node.path)
    else if (item.parentKey) target = visibleItems.value.find(({ node: candidate }) => nodeKey(candidate) === item.parentKey)
  } else if (e.key === ' ' && (e.ctrlKey || e.metaKey || touchSelection.value)) {
    selectRow(node.path, node.kind, 'toggle')
  } else if (e.key === 'Enter') {
    if (touchSelection.value) selectRow(node.path, node.kind, 'toggle')
    else if (node.kind === 'folder') toggle(node.path)
    else emit('select', node.path, 'pinned')
  } else if (e.key.toLowerCase() === 'm' && e.altKey && (selectedRows.value.size || canSelectRow(node))) {
    if (selectedRows.value.size) openBatch('move')
    else openSingleMove(node.path, node.kind)
  } else if (e.key === 'F2') {
    void onRequestRename(node.path, node.kind)
  } else if (e.key === 'Delete') {
    if (selectedRows.value.size) openBatch('delete')
    else void onDelete(node.path, node.kind)
  } else return
  e.preventDefault()
  e.stopPropagation()
  if (target) focusTreeRow(target.node.path, target.node.kind)
}

watch([visibleItems, () => props.currentPath], ([items, currentPath]) => {
  if (focusedNodeKey.value && items.some(({ node }) => nodeKey(node) === focusedNodeKey.value)) return
  const current = items.find(({ node }) => node.kind === 'file' && node.path === currentPath)
  const fallback = current ?? items[0]
  focusedNodeKey.value = fallback ? nodeKey(fallback.node) : null
}, { immediate: true })

watch(visibleItems, items => {
  const keys = items.filter(({ node }) => canSelectRow(node)).map(({ node }) => nodeKey(node))
  selectedRows.value = restrictNoteTreeSelection(selectedRows.value, keys)
  if (selectionAnchor.value && !keys.includes(selectionAnchor.value)) selectionAnchor.value = null
})
watch(activeScope, clearSelection)

function clearContentText() {
  contentText.value = ''
}

function onQueryKeydown(e: KeyboardEvent) {
  // Esc inside the filter clears it but does not propagate, so
  // the vault's global Esc handler (which closes panels / tabs)
  // doesn't fire on the same keypress. Mirrors the same escape on
  // TagPanel's tag-filter input.
  if (e.key === 'Escape' && contentText.value) {
    e.stopPropagation()
    contentText.value = ''
  }
}

function loadExpanded(): string[] {
  try {
    const raw = readStorageKey(STORAGE_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((x: unknown) => typeof x === 'string') : []
  } catch { return [] }
}
function saveExpanded() {
  writeStorageKey(STORAGE_KEY, JSON.stringify([...expanded.value]))
}

function containsFile(nodes: readonly TreeNode[], path: string): boolean {
  for (const node of nodes) {
    if (node.kind === 'file' && node.path === path) return true
    if (node.kind === 'folder' && containsFile(node.children, path)) return true
  }
  return false
}

async function revealPath(path: string, kind: 'file' | 'folder' = 'file'): Promise<boolean> {
  if (kind === 'file' && !containsFile(props.tree, path)) return false
  const segments = path.split('/')
  let ancestor = ''
  for (let i = 0; i < segments.length - 1; i++) {
    ancestor = ancestor ? `${ancestor}/${segments[i]}` : segments[i]
    expanded.value.add(ancestor)
  }
  if (kind === 'folder') expanded.value.add(path)
  expanded.value = new Set(expanded.value)
  saveExpanded()
  focusedNodeKey.value = `${kind}:${path}`
  await nextTick()
  const rows = fileTreeRootRef.value?.querySelectorAll<HTMLElement>('[data-tree-key]') ?? []
  const row = Array.from(rows).find((candidate) => candidate.dataset.treeKey === `${kind}:${path}`)
  if (!row) return false
  row.focus()
  row.scrollIntoView?.({ block: 'nearest' })
  return true
}

defineExpose({ revealPath })

function toggle(path: string) {
  if (expanded.value.has(path)) {
    expanded.value.delete(path)
    clearRevealBelow(path)
  }
  else expanded.value.add(path)
  expanded.value = new Set(expanded.value)
  saveExpanded()
}

function remapExpandedFolder(fromPath: string, toPath: string): void {
  let changed = false
  const next = new Set<string>()
  for (const path of expanded.value) {
    if (path === fromPath || path.startsWith(`${fromPath}/`)) {
      next.add(`${toPath}${path.slice(fromPath.length)}`)
      changed = true
    } else next.add(path)
  }
  if (!changed) return
  expanded.value = next
  saveExpanded()
}

function remapFocusedNodeKey(
  key: string | null,
  fromPath: string,
  toPath: string,
  kind: 'file' | 'folder',
): string | null {
  if (!key) return key
  const separator = key.indexOf(':')
  if (separator === -1) return key
  const focusedKind = key.slice(0, separator)
  const focusedPath = key.slice(separator + 1)
  if (kind === 'file') {
    return focusedKind === 'file' && focusedPath === fromPath
      ? `file:${toPath}`
      : key
  }
  if (focusedPath !== fromPath && !focusedPath.startsWith(`${fromPath}/`)) return key
  return `${focusedKind}:${toPath}${focusedPath.slice(fromPath.length)}`
}

// Default-expand ancestors of currentPath. Archive can now contain
// classification folders, so the active archived note should be revealed too.
let scrolledDocument: string | null = null
watch([() => props.currentPath, () => props.tree], async ([p]) => {
  if (!p) { scrolledDocument = null; return }
  if (scrolledDocument === p) return
  const segs = p.split('/')
  const ancestors: string[] = []
  let acc = ''
  for (let i = 0; i < segs.length - 1; i++) {
    acc = acc ? `${acc}/${segs[i]}` : segs[i]
    ancestors.push(acc)
  }
  let changed = false
  for (const a of ancestors) if (!expanded.value.has(a)) { expanded.value.add(a); changed = true }
  if (changed) { expanded.value = new Set(expanded.value); saveExpanded() }
  await nextTick()
  if (props.currentPath !== p) return
  const rows = fileTreeRootRef.value?.querySelectorAll<HTMLElement>('[data-tree-key]') ?? []
  const current = Array.from(rows).find(row => row.dataset.treeKey === `file:${p}`)
  if (current) {
    scrolledDocument = p
    current.scrollIntoView?.({ block: 'nearest' })
  }
}, { immediate: true })

// --- drag on root (move to content root) ---
const isRootDropTarget = ref(false)
const rootDragDepth = ref(0)
function onRootDragEnter(e: DragEvent) { e.preventDefault(); rootDragDepth.value++; isRootDropTarget.value = true }
function onRootDragLeave() { rootDragDepth.value = Math.max(0, rootDragDepth.value - 1); if (rootDragDepth.value === 0) isRootDropTarget.value = false }
function onRootDragOver(e: DragEvent) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move' }
async function onRootDrop(e: DragEvent) {
  e.preventDefault()
  const src = readDataTransfer(e.dataTransfer, PATH_MIME)
  const srcKind = readDataTransfer(e.dataTransfer, KIND_MIME) === 'folder' ? 'folder' : 'file'
  isRootDropTarget.value = false
  rootDragDepth.value = 0
  if (!src) return
  if (srcKind === 'folder') {
    if (src.includes('/')) openSingleMove(src, 'folder', '')
    return
  }
  // Reject moves of protected roots (the three top-level folders are part
  // of the vault protocol and cannot be re-parented). Archive descendants
  // are ordinary movable content.
  {
    const msg = blockedMessage(src, 'move', t)
    if (msg) { toast.error(msg); return }
  }
  if (isManagedDiaryPath(src)) {
    toast.error(t('file_tree.diary_identity_locked'))
    return
  }
  const filename = src.split('/').pop()!
  const targetPath = filename
  if (targetPath === src) return
  if (blockDiaryDestination(targetPath)) return
  try {
    const moved = lifecycle
      ? await lifecycle.renameFile(src, { targetPath })
      : await patchPost(src, { targetPath })
    updateMetadataDraftPath(src, moved.path)
    if (!lifecycle) emit('refresh')
    if (props.currentPath === src && !lifecycle) emit('select', moved.path)
    toast.info(t('file_tree.moved_root'))
  } catch (err: any) {
    toast.error(t('file_tree.move_failed', { error: err.message ?? t('common.unknown_error') }))
  }
}

// --- helpers ---
// findNode now accepts an optional `kind` filter. The reason: a file and a
// folder can legitimately share the same path string (e.g. `inbox/notes.md`
// and `inbox/notes/` both surface as path='inbox/notes' in the API), and
// buildTree sorts folders first. Without the filter, a path-only lookup
// would always resolve to the folder even when the user right-clicked the
// file — so renaming the file would silently rename the folder, deleting
// the file would attempt to delete the folder, and the move cycle check
// would never fire. Callers in this file pass the kind that was emitted
// from TreeRow alongside the path.
function findNode(nodes: TreeNode[], path: string, kind?: 'file' | 'folder'): TreeNode | null {
  for (const n of nodes) {
    if (n.path === path && (kind === undefined || n.kind === kind)) return n
    if (n.kind === 'folder') {
      const found = findNode(n.children, path, kind)
      if (found) return found
    }
  }
  return null
}
function countDescendants(n: TreeNode): number {
  if (n.kind !== 'folder') return 0
  return n.children.reduce((acc, c) => acc + 1 + countDescendants(c), 0)
}
function filePaths(n: TreeNode): string[] {
  if (n.kind === 'file') return [n.path]
  return n.children.flatMap(filePaths)
}

// --- row event handlers ---
async function onSelect(p: string, mode?: TabMode) {
  // A row click is an explicit selection intent even when this path is also
  // the workspace's currentPath. A Recovery/Diff surface can share that path
  // while the formal document is inactive; the workspace owns reuse/no-op.
  emit('select', p, mode)
}
async function onToggle(p: string) { toggle(p) }

async function onRename(oldPath: string, newName: string, kind: 'file' | 'folder') {
  const safeName = toLocalSlug(newName) || newName.trim()
  // Look up the node by *both* path and kind — see findNode for why path
  // alone is ambiguous. A user right-clicking `inbox/notes.md` while the
  // folder `inbox/notes/` also exists must rename the file, not the folder.
  const node = findNode(props.tree, oldPath, kind)
  if (!node) return
  if (isManagedDiaryPath(oldPath)) {
    toast.error(t('file_tree.diary_identity_locked'))
    return
  }
  {
    const msg = blockedMessage(oldPath, 'rename', t)
    if (msg) { toast.error(msg); return }
  }
  if (!isSlugSegment(safeName)) {
    toast.error(t('common.name_invalid'))
    return
  }
  const focusedBeforeRename = focusedNodeKey.value
  try {
    if (node.kind === 'folder') {
      const parent = oldPath.split('/').slice(0, -1).join('/')
      const newPath = parent ? `${parent}/${safeName}` : safeName
      let updateReferences = false
      let referencePaths: string[] = []
      try {
        const impact = await getRenameImpact(oldPath, true, newPath)
        referencePaths = impact.sources
        if (impact.blocked?.length) {
          const first = impact.blocked[0]!
          const proceed = await confirm(t('file_tree.rename_blocked_ref', {
            path: first.source + ':' + first.line,
            reason: t('file_tree.move_blocked_reason.' + first.reason),
          }))
          if (!proceed) return
        } else {
          updateReferences = impact.count > 0
            ? await confirm(t('file_tree.rename_folder_refs', { count: impact.count }))
            : false
        }
      } catch (error) { toast.error((error as Error).message); return }
      const res = lifecycle
        ? await lifecycle.renameFolder(
            oldPath,
            newPath,
            filePaths(node),
            updateReferences,
            updateReferences ? referencePaths : [],
          )
        : updateReferences
          ? await renameFolder(oldPath, newPath, true)
          : await renameFolder(oldPath, newPath)
      remapExpandedFolder(oldPath, res.path)
      if (!lifecycle) {
        for (const updated of res.updatedReferences ?? []) {
          publishChange({ path: updated.path, kind: 'write', newRaw: updated.raw })
        }
      }
      toast.success(t('file_tree.renamed_count', { count: res.moved.length }))
      const remappedFocus = remapFocusedNodeKey(focusedBeforeRename, oldPath, res.path, 'folder')
      if (remappedFocus && remappedFocus !== focusedBeforeRename) {
        const separator = remappedFocus.indexOf(':')
        const focusedKind = remappedFocus.slice(0, separator)
        const focusedPath = remappedFocus.slice(separator + 1)
        if (focusedKind === 'file' || focusedKind === 'folder') {
          focusTreeRow(focusedPath, focusedKind)
        }
      }
      for (const oldFilePath of filePaths(node)) {
        const nextFilePath = oldFilePath === oldPath
          ? res.path
          : `${res.path}/${oldFilePath.slice(oldPath.length + 1)}`
        updateMetadataDraftPath(oldFilePath, nextFilePath)
      }
    } else {
      const parent = oldPath.split('/').slice(0, -1).join('/')
      const newPath = parent ? `${parent}/${safeName}` : safeName
      if (blockDiaryDestination(newPath)) return
      let updateReferences = false
      let referencePaths: string[] = []
      try {
        const impact = await getRenameImpact(oldPath, false, newPath)
        referencePaths = impact.sources
        if (impact.blocked?.length) {
          const first = impact.blocked[0]!
          const proceed = await confirm(t('file_tree.rename_blocked_ref', {
            path: first.source + ':' + first.line,
            reason: t('file_tree.move_blocked_reason.' + first.reason),
          }))
          if (!proceed) return
        } else {
          updateReferences = impact.count > 0
            ? await confirm(t('file_tree.rename_file_refs', { count: impact.count }))
            : false
        }
      } catch (error) { toast.error((error as Error).message); return }
      const body = updateReferences ? { name: safeName, updateReferences: true } : { name: safeName }
      const renamed = lifecycle
        ? await lifecycle.renameFile(oldPath, body, updateReferences ? referencePaths : [])
        : await patchPost(oldPath, body)
      const remappedFocus = remapFocusedNodeKey(focusedBeforeRename, oldPath, renamed.path, 'file')
      if (remappedFocus && remappedFocus !== focusedBeforeRename) {
        focusTreeRow(renamed.path, 'file')
      }
      if (!lifecycle) {
        for (const updated of renamed.updatedReferences ?? []) {
          if (updated.path !== renamed.path) publishChange({ path: updated.path, kind: 'write', newRaw: updated.raw })
        }
      }
      updateMetadataDraftPath(oldPath, node.kind === 'file' ? renamed.path : oldPath)
    }
    if (!lifecycle) emit('refresh')
  } catch (e: any) {
    toast.error(t('file_tree.rename_failed', { error: e.message }))
  }
}

async function onRequestRename(oldPath: string, kind: 'file' | 'folder') {
  const node = findNode(props.tree, oldPath, kind)
  if (!node) return
  if (isManagedDiaryPath(oldPath)) {
    toast.error(t('file_tree.diary_identity_locked'))
    return
  }
  {
    const msg = blockedMessage(oldPath, 'rename', t)
    if (msg) { toast.error(msg); return }
  }
  const title = await prompt({
    title: t(kind === 'file' ? 'file_tree.rename_file_prompt' : 'file_tree.rename_folder_prompt', { name: node.name }),
    placeholder: t('file_tree.name_placeholder'),
    initial: node.name,
    actionLabel: '✧',
    actionTitle: t('file_tree.translate_slug'),
    transform: async (value) => suggestEnglishSlug(value, kind),
  })
  if (!title) return
  await onRename(oldPath, title, kind)
}

async function onDelete(p: string, kind: 'file' | 'folder') {
  // Same disambiguation as onRename — see findNode. A path-only lookup
  // would resolve a delete on `inbox/notes` to whichever node appears
  // first in the tree (the folder), and the wrong entity would be
  // deleted (or a confirm dialog would be shown for the wrong target).
  const node = findNode(props.tree, p, kind)
  if (!node) return
  {
    const msg = blockedMessage(p, 'delete', t)
    if (msg) { toast.error(msg); return }
  }
  const count = node.kind === 'folder' ? countDescendants(node) + 1 : 1
  const preview = node.kind === 'file' && classifyDiaryPath(p) === 'outside'
    ? await getNoteDeletePreview(p).catch(() => null)
    : null
  if (node.kind === 'file' && classifyDiaryPath(p) === 'outside' && !preview) {
    toast.error(t('file_tree.delete_changed'))
    return
  }
  let cleanupAttachments = false
  const ok = await confirm(
    node.kind === 'folder'
      ? t('file_tree.delete_folder_confirm_drafts', { name: node.name, count: count - 1 })
      : t('file_tree.delete_file_confirm_drafts', { name: node.name }),
    undefined,
    preview?.hasAttachments ? { checkbox: {
      label: t('file_tree.delete_attachments'),
      detail: t('file_tree.delete_attachments_detail'),
      accept: (checked) => { cleanupAttachments = checked },
    } } : undefined,
  )
  if (!ok) return
  // Capture discard authority synchronously at the user's confirmation
  // boundary, before lifecycle waits on any save or file mutation barrier.
  const draftConfirmations = lifecycle?.captureDraftDeleteConfirmations(
    node.kind === 'folder' ? filePaths(node) : [p],
  ) ?? []
  try {
    if (node.kind === 'folder') {
      if (lifecycle) {
        await lifecycle.deleteFolder(
          p,
          filePaths(node),
          { draftPolicy: 'discard-confirmed', draftConfirmations },
        )
      }
      else await deleteFolder(p, true)
    } else {
      const noteDelete = preview ? { revision: preview.revision, cleanupAttachments } : undefined
      const result = lifecycle
        ? await lifecycle.deleteFile(p, {
          draftPolicy: 'discard-confirmed', draftConfirmations,
          ...(noteDelete ? { noteDelete } : {}),
        })
        : noteDelete ? await deletePost(p, noteDelete) : await deletePost(p)
      const attachments = result.attachments
      if (attachments?.failed || attachments?.unverified) {
        toast.info(t('file_tree.delete_attachments_incomplete', { recycled: attachments.recycled }))
      } else if (attachments?.retained) {
        toast.success(t('file_tree.delete_attachments_retained', { recycled: attachments.recycled, retained: attachments.retained }))
      } else if (attachments?.recycled) {
        toast.success(t('file_tree.delete_attachments_recycled', { recycled: attachments.recycled }))
      }
    }
    for (const deletedPath of node.kind === 'folder' ? filePaths(node) : [p]) {
      clearMetadataDraftForPath(deletedPath)
    }
    if (!lifecycle) emit('refresh')
  } catch (e: any) {
    toast.error(e.code === 'NOTE_DELETE_STALE'
      ? t('file_tree.delete_changed')
      : t('file_tree.delete_failed', { error: e.message }))
  }
}

async function onMove(srcPath: string, targetFolder: string, srcKind: 'file' | 'folder') {
  if (isManagedDiaryPath(srcPath)) {
    toast.error(t('file_tree.diary_identity_locked'))
    return
  }
  {
    const msg = blockedMessage(srcPath, 'move', t)
    if (msg) { toast.error(msg); return }
  }
  const filename = srcPath.split('/').pop()!
  const newPath = targetFolder ? `${targetFolder}/${filename}` : filename
  if (newPath === srcPath || blockDiaryDestination(newPath)) return
  if (srcKind === 'folder') {
    if (targetFolder === srcPath || targetFolder.startsWith(srcPath + '/')) {
      toast.error(t('file_tree.move_into_self'))
      return
    }
    openSingleMove(srcPath, 'folder', targetFolder)
    return
  }
  try {
    const moved = lifecycle
      ? await lifecycle.renameFile(srcPath, { targetPath: newPath })
      : await patchPost(srcPath, { targetPath: newPath })
    updateMetadataDraftPath(srcPath, moved.path)
    if (!lifecycle) emit('refresh')
    if (props.currentPath === srcPath && !lifecycle) emit('select', moved.path)
  } catch (e: any) {
    toast.error(t('file_tree.move_failed', { error: e.message ?? t('common.unknown_error') }))
  }
}

async function onCreateIn(folder: string, kind: 'file' | 'folder') {
  if (classifyDiaryPath(folder) !== 'outside') {
    toast.error(t('file_tree.diary_generic_create_disabled'))
    return
  }
  {
    const msg = blockedMessage(folder, kind === 'file' ? 'create-file' : 'create-folder', t)
    if (msg) { toast.error(msg); return }
  }
  let translatedFromTitle = ''
  let translatedSlug = ''
  const title = await prompt({
    title: t(kind === 'file' ? 'file_tree.create_file_prompt' : 'file_tree.create_folder_prompt', { folder: folder || 'inbox' }),
    placeholder: t('file_tree.name_placeholder'),
    actionLabel: '✧',
    actionTitle: t('file_tree.translate_slug'),
    transform: async (value) => {
      const sourceTitle = value.trim()
      const slug = await suggestEnglishSlug(value, kind)
      translatedFromTitle = sourceTitle
      translatedSlug = slug
      return slug
    },
  })
  if (!title) return
  const name = toLocalSlug(title)
  if (!name || !isSlugSegment(name)) {
    toast.error(t('common.name_invalid'))
    return
  }
  const path = folder ? `${folder}/${name}` : name
  const metadataTitle = title === translatedSlug && translatedFromTitle
    ? translatedFromTitle
    : title
  try {
    if (kind === 'file') {
      if (lifecycle) await lifecycle.createFile({ path, title: metadataTitle })
      else {
        await createPost({ path, title: metadataTitle })
        publishChange({ path, kind: 'write', source: 'editor-lifecycle' })
      }
    }
    else if (lifecycle) await lifecycle.createFolder(path)
    else await createFolderApi(path)
    expanded.value.add(folder)
    expanded.value = new Set(expanded.value)
    saveExpanded()
    if (!lifecycle) emit('refresh')
  } catch (e: any) { toast.error(t('common.create_failed', { error: e.message })) }
}
</script>

<template>
  <aside
    ref="fileTreeRootRef"
    class="file-tree"
    :aria-label="t('file_tree.label')"
    :class="{ 'drop-target-root': isRootDropTarget }"
    @dragenter="onRootDragEnter"
    @dragleave="onRootDragLeave"
    @dragover="onRootDragOver"
    @drop="onRootDrop"
    @keydown="onTreeKeydown"
    @pointermove="trackVisibilityHover"
    @pointerleave="clearVisibilityHover"
    @pointercancel="clearVisibilityHover"
  >
    <header>
      <!-- Filters by title, filename, and directory path. Matching is
           case-insensitive and multiple tokens compose with AND.
      -->
      <div class="search">
        <NIcon class="search-icon" aria-hidden="true"><Search /></NIcon>
        <NInput
          ref="searchInputRef"
          v-model:value="contentText"
          class="search-input-control"
          size="small"
          :bordered="false"
          type="text"
          :placeholder="t('file_tree.search')"
          :input-props="{ class: 'search-input', 'aria-label': t('file_tree.search') }"
          @keydown="onQueryKeydown"
        />
        <NButton
          v-if="contentText"
          attr-type="button"
          text
          :bordered="false"
          class="search-clear-x"
          :title="t('file_tree.clear_search')"
          :aria-label="t('file_tree.clear_search')"
          @click="clearContentText"
        >×</NButton>
        <NButton v-if="hasCoarsePointer && !selectedRows.size && !touchSelection && activeScope !== 'diary'" class="touch-select-entry" size="tiny" text :bordered="false" @click="touchSelection = true">
          {{ t('file_tree.batch_select') }}
        </NButton>
        <NDropdown v-if="touchSelection && selectedRows.size" trigger="click" :options="touchBatchOptions" @select="selectBatchAction">
          <NButton text :bordered="false" size="small" :aria-label="t('file_tree.batch_actions')">···</NButton>
        </NDropdown>
        <NButton v-if="selectedRows.size || touchSelection" class="selection-count" size="tiny" text :bordered="false" @click="clearSelection">
          {{ t('file_tree.batch_count', { count: selectedRows.size }) }} ×
        </NButton>
      </div>
    </header>
    <ul v-if="topLevel.length" class="tree" role="tree" aria-multiselectable="true">
      <TreeRow
        v-for="node in topLevel"
        :key="nodeKey(node)"
        :node="node"
        :depth="0"
        :current-path="currentPath"
        :focused-node-key="focusedNodeKey"
        :expanded-set="effectiveExpanded"
        :matched-fields="matchedFields"
        :search-active="Boolean(effectiveQuery) && !exactPathFilterActive"
        :show-path-hint="activeScope !== 'diary'"
        :compact="compactFileTree"
        :duplicate-titles="duplicateTitles"
        :selected-rows="selectedRows"
        :touch-selection="touchSelection"
        :context-menu="contextMenu"
        :hidden-items-enabled="noteVisibilityEnabled"
        :parents-with-hidden-items="revealAllowed ? parentsWithHiddenItems : undefined"
        :revealed-folders="revealedFolders"
        @toggle-hidden="toggleHidden"
        @toggle-reveal="toggleReveal"
        @choose-row="selectRow"
        @batch="openBatch"
        @clear-selection="clearSelection"
        @open-context-menu="openContextMenu"
        @close-context-menu="closeContextMenu"
        @select="(path, mode) => { clearSelection(); selectionAnchor = nodeKey({ path, kind: 'file' }); onSelect(path, mode) }"
        @toggle="path => { if (!selectedRows.size) selectionAnchor = nodeKey({ path, kind: 'folder' }); onToggle(path) }"
        @rename="onRename"
        @request-rename="onRequestRename"
        @delete="onDelete"
        @move="onMove"
        @request-move="openSingleMove"
        @create-in="onCreateIn"
        @export-document="(path) => emit('export-document', path)"
        @export-folder="(path) => emit('export-folder', path)"
        @import-documents="(folder) => emit('import-documents', folder)"
        @focus="setFocused"
      />
    </ul>
    <p v-else-if="effectiveQuery && !exactPathFilterActive" class="empty">{{ t('file_tree.no_query_match', { query: effectiveQuery }) }}</p>
    <p v-else class="empty">{{ t('file_tree.empty') }}</p>
    <NoteBatchDialog
      :request="batchRequest" :tree="tree" :dirty-paths="dirtyPaths"
      :submitting="applyingBatch" :failure="batchFailure"
      @close="closeBatch" @apply="executeBatch" @reset-error="batchFailure = null"
    />
  </aside>
</template>

<style scoped>
.selection-count { flex: none; }
.touch-select-entry { flex: none; }
</style>
