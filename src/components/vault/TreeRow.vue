<script setup lang="ts">
import { isFolderBundleExcludedPath } from '../../../shared/folderBundleProtocol'
import { ref, computed, nextTick, onBeforeUnmount } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import {
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  FileExport,
  FileImport,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  ListCheck,
  Pencil,
  Trash,
} from '@vicons/tabler'
import type { TreeNode } from '../../lib/api'
import { useI18n } from '../../composables/useI18n'
import {
  canModify,
  canMove,
  canCreateFileChild,
} from '../../../shared/archiveProtocol'
import { classifyDiaryPath, isManagedDiaryPath } from '../../../shared/diaryProtocol'
import { isNoteImportNamespace } from '../../../shared/noteImportProtocol'
import { isSlugSegment } from '../../../shared/slug'
import { canHideNoteItem, isNoteItemHidden } from '../../../shared/noteVisibility'
import { noteTreeHideKey } from '../../features/shortcuts/catalog'
import type { MatchInfo } from './FileTree.vue'
import type { TabMode } from './tabs'
import { nuvynBoardDragMime, readDataTransfer } from '../../technicalNamespace'

const PATH_MIME = nuvynBoardDragMime('path')
const KIND_MIME = nuvynBoardDragMime('kind')

const props = withDefaults(defineProps<{
  node: TreeNode
  depth: number
  currentPath: string | null
  focusedNodeKey: string | null
  expandedSet: Set<string>
  searchActive?: boolean
  showPathHint?: boolean
  compact?: boolean
  duplicateTitles?: Set<string>
  selectedRows?: ReadonlySet<string>
  touchSelection?: boolean
  hiddenItemsEnabled?: boolean
  parentsWithHiddenItems?: ReadonlySet<string>
  revealedFolders?: ReadonlySet<string>
  contextMenu?: { key: string; x: number; y: number } | null
  // Path → per-file match annotation from FileTree's search filter.
  // The whole map (not just this row's entry) is passed so the
  // recursive child rows can look up their own paths without
  // threading individual matchInfo props through the recursion.
  // Files kept only because an ancestor folder matched by name are
  // absent from the map, and the lookup correctly returns undefined
  // for them.
  matchedFields?: Map<string, MatchInfo>
}>(), {
  showPathHint: true,
  contextMenu: null,
})

const emit = defineEmits<{
  select: [path: string, mode?: TabMode]
  'choose-row': [path: string, kind: TreeNode['kind'], mode: 'toggle' | 'range' | 'touch']
  batch: [action: 'move' | 'delete']
  'clear-selection': []
  'open-context-menu': [path: string, kind: 'file' | 'folder', x: number, y: number]
  'close-context-menu': []
  toggle: [path: string]
  'toggle-hidden': [path: string, kind: TreeNode['kind']]
  'toggle-reveal': [path: string]
  // `kind` is carried alongside `oldPath` / `path` so the parent can pick the
  // exact TreeNode from the (path-keyed) server tree. When a file and a
  // folder happen to share a path string (e.g. `inbox/notes.md` and
  // `inbox/notes/` both surface as path='inbox/notes'), looking up by path
  // alone is ambiguous: buildTree sorts folders first, so a path-only
  // lookup would always resolve to the folder even when the user right-
  // clicked the file. Without the kind, renaming the file would silently
  // rename the folder instead.
  rename: [oldPath: string, newName: string, kind: 'file' | 'folder']
  'request-rename': [path: string, kind: 'file' | 'folder']
  delete: [path: string, kind: 'file' | 'folder']
  'request-move': [path: string, kind: 'file' | 'folder']
  move: [srcPath: string, targetFolder: string, srcKind: 'file' | 'folder']
  'create-in': [folder: string, kind: 'file' | 'folder']
  'export-document': [path: string]
  'export-folder': [path: string]
  'import-documents': [folder: string]
  focus: [path: string, kind: 'file' | 'folder']
}>()

const { t } = useI18n()
const treeItemRef = ref<HTMLElement | null>(null)

const isHidden = computed(() => props.hiddenItemsEnabled && isNoteItemHidden(props.node))
const isFolder = computed(() => props.node.kind === 'folder')
const rowKey = computed(() => props.node.kind + ':' + props.node.path)
const isContextMenuTarget = computed(() => props.contextMenu?.key === rowKey.value)
const menuVisible = computed(() => isContextMenuTarget.value)
const isBatchRow = computed(() => canModify(props.node.path) && classifyDiaryPath(props.node.path) === 'outside')
const isBatchSelected = computed(() => props.selectedRows?.has(props.node.kind + ':' + props.node.path) === true)
const inBatchMode = computed(() => Boolean(props.selectedRows?.size || props.touchSelection))
const isActive = computed(() => !isFolder.value && props.node.path === props.currentPath)
const isExpanded = computed(() => isFolder.value && props.expandedSet.has(props.node.path))
// Narrow the discriminated union for the children list. The computed
// re-reads `props.node.kind` so TS sees the type guard fire here (the
// outer `isFolder` computed is a closure value, not a narrowing aid).
// Inside the template the v-if="isFolder && isExpanded" guards the
// <ul>, so the array is non-empty only when the kind is 'folder'.
const childNodes = computed(() =>
  props.node.kind === 'folder' ? props.node.children : [],
)
const parentPath = computed(() => {
  const parts = props.node.path.split('/')
  parts.pop()
  return parts.join('/')
})
const dropTargetPath = computed(() => isFolder.value ? props.node.path : parentPath.value)
const canReceiveDrop = computed(() => classifyDiaryPath(dropTargetPath.value) === 'outside')
const displayTitle = computed(() => props.node.kind === 'file' && props.node.title.trim()
  ? props.node.title.trim()
  : props.node.name)
const isDuplicate = computed(() => props.node.kind === 'file' &&
  props.duplicateTitles?.has(displayTitle.value.toLocaleLowerCase()))
const revealPath = computed(() => props.showPathHint && !isFolder.value && isDuplicate.value)
const visiblePath = computed(() => isDuplicate.value && !props.searchActive && !isActive.value
  ? (parentPath.value ? `${parentPath.value}/` : '/')
  : props.node.path)
// Three independent write-permission flags. Only the three reserved root
// entries are protected; descendants, including archive content, use ordinary
// user-content CRUD rules. Diary's date identity is a presentation guard on
// rename/move only; managed Diary delete remains an ordinary allowed action.
const canModifyRow = computed(() => canModify(props.node.path))
const canRenameRow = computed(() => canModifyRow.value && !isManagedDiaryPath(props.node.path))
const canDeleteRow = computed(() => canModifyRow.value)
// canMoveRow is the shared protected-root policy plus the Diary presentation
// guard. The server remains the authority for the mutation policy.
const canMoveRow = computed(() => canMove(props.node.path) && !isManagedDiaryPath(props.node.path))
const canMoveFolder = computed(() => isFolder.value && canMoveRow.value && classifyDiaryPath(props.node.path) === 'outside')
const canDragRow = computed(() => !inBatchMode.value && (isFolder.value ? canMoveFolder.value : canMoveRow.value))
const canCreateInRow = computed(() => isFolder.value && classifyDiaryPath(props.node.path) === 'outside')
const canCreateFileChildRow = computed(() => canCreateInRow.value && canCreateFileChild(props.node.path))
const canImportInRow = computed(() => isFolder.value && isNoteImportNamespace(props.node.path)
  && props.node.path.split('/').every(isSlugSegment))

// Native browser tooltip on the filename button. Only emitted for
// files that matched the search query themselves (not for files kept
// because an ancestor folder matched by name — those are absent from
// the map, and Vue strips the attribute when the computed returns
// undefined). Folders are never annotated: a folder kept because its
// name matched is a scope expansion, not a "match", and a tooltip
// would just say "folder name" which is already visible on screen.
const matchTooltip = computed<string | undefined>(() => {
  const m = props.matchedFields?.get(props.node.path)
  if (!m) return undefined
  const fields: string[] = []
  // User-facing labels are "filename" (not "name") so the tooltip
  // matches the field the user thinks in terms of; "node.name" is the
  // internal TreeNode property name.
  if (m.name) fields.push(t('file_tree.field_filename'))
  if (m.path) fields.push(t('file_tree.field_path'))
  if (m.title) fields.push(t('file_tree.field_title'))
  if (!fields.length) return undefined
  return t('file_tree.matched_in', { fields: fields.join(', ') })
})

// --- drag state ---
const isDragging = ref(false)
const isDropTarget = ref(false)
const dragDepth = ref(0)
let expandTimer: ReturnType<typeof setTimeout> | null = null

function clearExpandTimer() {
  if (expandTimer) clearTimeout(expandTimer)
  expandTimer = null
}

function onDragStart(e: DragEvent) {
  // dragstart bubbles. Without this stopPropagation(), starting a drag on a
  // child row would also fire onDragStart on every ancestor row, and each
  // ancestor would overwrite the dataTransfer's path with its own. The user
  // would see a drag that looks correct (drag image = the row they grabbed)
  // but a drop on any folder would try to move the *outermost* ancestor
  // (e.g. dragging inbox/test/foo.md appears to the user as "moving
  // foo.md into inbox/" but actually moves the locked `inbox` folder, which
  // isProtectedRoot() then rejects with a confusing toast). Stop the event
  // here so only the row the user actually grabbed sets the drag payload.
  e.stopPropagation()
  // Protected roots and the reserved Diary folders cannot be re-parented.
  if (!canDragRow.value) { e.preventDefault(); return }
  if (!e.dataTransfer) return
  e.dataTransfer.setData(PATH_MIME, props.node.path)
  // Carry the source kind in the payload too. Path is not enough to
  // disambiguate a file from a folder when they share a name (see
  // emit signature comment above); the defensive drop handler reads this
  // back to route files and folders through the correct lifecycle.
  e.dataTransfer.setData(KIND_MIME, props.node.kind)
  e.dataTransfer.effectAllowed = 'move'
  isDragging.value = true
}
function onDragEnd() {
  clearExpandTimer()
  isDragging.value = false
  isDropTarget.value = false
  dragDepth.value = 0
}

function onDragEnter(e: DragEvent) {
  e.preventDefault()
  e.stopPropagation()
  if (!canReceiveDrop.value) {
    isDropTarget.value = false
    clearExpandTimer()
    return
  }
  dragDepth.value++
  isDropTarget.value = true
  if (isFolder.value && !isExpanded.value && !expandTimer) {
    expandTimer = setTimeout(() => {
      emit('toggle', props.node.path)
      expandTimer = null
    }, 600)
  }
}
function onDragLeave() {
  dragDepth.value = Math.max(0, dragDepth.value - 1)
  if (dragDepth.value === 0) {
    isDropTarget.value = false
    clearExpandTimer()
  }
}
function onDragOver(e: DragEvent) {
  e.preventDefault()
  e.stopPropagation()
  if (e.dataTransfer) e.dataTransfer.dropEffect = canReceiveDrop.value ? 'move' : 'none'
  if (!canReceiveDrop.value) isDropTarget.value = false
}
function onDrop(e: DragEvent) {
  e.preventDefault()
  e.stopPropagation()
  const src = readDataTransfer(e.dataTransfer, PATH_MIME)
  if (!src) return
  // Read the source kind back from the drag payload (set in onDragStart).
  // Default to 'file' if a future caller forgets to set the kind, so the
  // move still routes to the file API instead of silently 404'ing on a
  // missing path.
  const srcKind = (readDataTransfer(e.dataTransfer, KIND_MIME) === 'folder' ? 'folder' : 'file') as 'file' | 'folder'
  isDropTarget.value = false
  dragDepth.value = 0
  clearExpandTimer()
  // Keep emitting a blocked drop so FileTree can provide the same user-facing
  // message as synthetic/custom payloads. No API call can occur because
  // FileTree performs the final-path namespace guard before lifecycle.renameFile.
  emit('move', src, isFolder.value ? props.node.path : parentPath.value, srcKind)
}

// --- context menu ---
const menuRef = ref<HTMLElement | null>(null)
let holdTimer: ReturnType<typeof setTimeout> | undefined
let hold: { id: number; x: number; y: number } | undefined
let touchMenuOpened = false

function endFolderHold() {
  clearTimeout(holdTimer)
  hold = undefined
}

function startFolderHold(event: PointerEvent) {
  if (event.pointerType !== 'touch' || !event.isPrimary || inBatchMode.value || !canImportInRow.value
    || (event.target as Element | null)?.closest('input, textarea')) return
  endFolderHold()
  touchMenuOpened = false
  hold = { id: event.pointerId, x: event.clientX, y: event.clientY }
  holdTimer = setTimeout(() => {
    if (!hold) return
    touchMenuOpened = true
    showMenu(new MouseEvent('contextmenu', { clientX: hold.x, clientY: hold.y }))
    endFolderHold()
  }, 500)
}

function moveFolderHold(event: PointerEvent) {
  if (hold?.id === event.pointerId && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10) endFolderHold()
}

function suppressHoldClick(event: MouseEvent) {
  if (!touchMenuOpened) return
  touchMenuOpened = false
  if ('pointerType' in event && event.pointerType !== 'touch') return
  event.preventDefault()
  event.stopPropagation()
}

function showMenu(e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()
  if (hold) {
    touchMenuOpened = true
    endFolderHold()
  }
  if (menuVisible.value) return
  const point = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : treeItemRef.value?.getBoundingClientRect()
  emit('open-context-menu', props.node.path, props.node.kind, point?.x ?? 0, point?.y ?? 0)
}

onBeforeUnmount(() => {
  clearExpandTimer()
  endFolderHold()
})
function menuAction(fn: () => void) {
  emit('close-context-menu')
  fn()
}

function focusTreeItemAfterActivation() {
  treeItemRef.value?.focus({ preventScroll: true })
}

function onRowKeydown(event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  event.stopPropagation()
  showMenu(new MouseEvent('contextmenu'))
  nextTick(() => menuRef.value?.querySelector<HTMLElement>('button')?.focus())
}

function activateRow(event?: MouseEvent) {
  if (event?.ctrlKey || event?.metaKey || event?.shiftKey || props.touchSelection) {
    if (isBatchRow.value) emit('choose-row', props.node.path, props.node.kind, event?.shiftKey ? 'range' : 'toggle')
    return
  }
  if (inBatchMode.value) emit('clear-selection')
  if (isFolder.value) emit('toggle', props.node.path)
  else emit('select', props.node.path, event?.detail === 0 ? 'pinned' : 'preview')
  focusTreeItemAfterActivation()
}

function pinRow() {
  if (!isFolder.value && !inBatchMode.value) emit('select', props.node.path, 'pinned')
}

</script>

<template>
  <li
    ref="treeItemRef"
    class="tree-row"
    :class="{ active: isActive, expanded: isExpanded, folder: isFolder, 'top-level': depth === 0, dragging: isDragging, 'drop-target': isDropTarget, 'context-menu-target': isContextMenuTarget, 'row-hidden-note': isHidden }"
    :style="{ '--depth': depth }"
    :data-tree-path="node.path"
    :data-tree-kind="node.kind"
    :data-tree-key="`${node.kind}:${node.path}`"
    role="treeitem"
    :aria-level="depth + 1"
    :aria-expanded="isFolder ? isExpanded : undefined"
    :aria-selected="inBatchMode ? isBatchSelected : !isFolder ? isActive : undefined"
    :aria-label="!isFolder ? `${displayTitle}, ${node.path}` : node.name"
    :tabindex="focusedNodeKey === `${node.kind}:${node.path}` ? 0 : -1"
    :draggable="canDragRow"
    @dragstart="onDragStart"
    @dragend="onDragEnd"
    @dragenter="onDragEnter"
    @dragleave="onDragLeave"
    @dragover="onDragOver"
    @drop="onDrop"
    @contextmenu="showMenu"
    @keydown="onRowKeydown"
    @focus="emit('focus', node.path, node.kind)"
  >
    <!-- .row-line is the *row's visible content* — chevron + icon +
         name (or the rename input). It is a sibling of .tree-children,
         NOT a parent. The hover/active background lives on .row-line
         via ::before; without this split, hovering an expanded folder
         row would paint the gray ::before across the entire <li>,
         which contains the .tree-children <ul> below — and since the
         child rows are transparent, the gray bleeds through and the
         whole "folder + children" panel reads as one hovered block.
         Splitting the line out confines the highlight to the line
         itself; the children area stays neutral until the user
         actually hovers a child row. -->
    <div
      class="row-line"
      @click.capture="suppressHoldClick"
      @pointerdown="startFolderHold"
      @pointermove="moveFolderHold"
      @pointerup="endFolderHold"
      @pointercancel="endFolderHold"
      @pointerleave="endFolderHold"
      @click="activateRow"
      @dblclick.stop="pinRow"
    >
      <span
        v-if="isFolder"
        class="chevron"
        :class="{ expanded: isExpanded }"
        :aria-hidden="true"
        @click.stop="activateRow"
      ><NIcon aria-hidden="true"><ChevronRight /></NIcon></span>
      <span v-else class="chevron-spacer" />

      <NIcon class="row-icon" :class="{ 'row-selection-icon': isBatchSelected }" aria-hidden="true">
        <Check v-if="isBatchSelected" />
        <Folder v-else-if="isFolder" />
        <FileText v-else />
      </NIcon>

      <!-- Button, not anchor. A folder row toggles (not navigates) and
           a file row opens in the same SPA (not a new tab). Using an
           anchor with href="#" would pollute browser history on every
           click and confuse screen readers announcing "link" for what
           is really an activation.
           The native `title` is bound to `matchTooltip`: when the
           file matched the search query by name/title/summary, the
           tooltip names which fields matched; when the file is in
           the tree for another reason (folder-name match, or no
           query active), the attribute is omitted entirely. -->
      <div class="row-label" :title="[displayTitle, node.path, matchTooltip].filter(Boolean).join('\n')">
        <span v-if="!isFolder" class="row-title">{{ displayTitle }}</span>
        <NButton
          attr-type="button"
          text
          :bordered="false"
          :focusable="false"
          class="row-name"
          :class="{ 'row-file-name-hidden': !isFolder }"
          :title="matchTooltip"
          :aria-label="!isFolder ? `${displayTitle}, ${node.path}` : displayTitle"
          @click.stop="activateRow"
        >
          <span class="row-name-text">{{ node.name }}</span>
        </NButton>
        <span v-if="revealPath" class="row-path-hint">{{ visiblePath }}</span>
      </div>
      <span v-if="isDropTarget" class="drop-hint">{{ t('file_tree.move_here') }}</span>
    </div>

    <Teleport to="body">
      <div
        v-if="menuVisible"
        ref="menuRef"
        class="tree-context-menu"
        :style="{ left: (contextMenu?.x ?? 0) + 'px', top: (contextMenu?.y ?? 0) + 'px' }"
        @click.stop
        >
        <!-- create-in is allowed for ordinary folders and protected roots except diary/;
             Archive descendants remain ordinary user content. The Diary
             exception is a presentation guard; D2 server policy is authority.
             Render the create buttons first so the most-common action on
             a folder is the first thing under the cursor. -->
        <template v-if="inBatchMode">
          <NButton v-if="selectedRows?.size" attr-type="button" text :bordered="false" @click="menuAction(() => emit('batch', 'move'))">{{ t('file_tree.move_selection') }}</NButton>
          <NButton v-if="selectedRows?.size" attr-type="button" text :bordered="false" class="danger" @click="menuAction(() => emit('batch', 'delete'))">{{ t('file_tree.batch_delete') }}</NButton>
          <NButton attr-type="button" text :bordered="false" @click="menuAction(() => emit('clear-selection'))">{{ t('file_tree.batch_clear') }}</NButton>
        </template>
        <template v-else>
        <template v-if="isFolder && canCreateInRow">
          <div class="tree-menu-label">{{ t('file_tree.create') }}</div>
          <NButton v-if="canCreateFileChildRow" attr-type="button" text :bordered="false" @click="menuAction(() => emit('create-in', node.path, 'file'))"><NIcon class="menu-icon" aria-hidden="true"><FilePlus /></NIcon>{{ t('file_tree.new_file') }}</NButton>
          <NButton attr-type="button" text :bordered="false" @click="menuAction(() => emit('create-in', node.path, 'folder'))"><NIcon class="menu-icon" aria-hidden="true"><FolderPlus /></NIcon>{{ t('file_tree.new_folder') }}</NButton>
        </template>
        <div v-if="canRenameRow || isBatchRow" class="tree-menu-label">{{ t('file_tree.organize') }}</div>
        <NButton v-if="isBatchRow" attr-type="button" text :bordered="false" @click="menuAction(() => emit('choose-row', node.path, node.kind, 'touch'))"><NIcon class="menu-icon" aria-hidden="true"><ListCheck /></NIcon>{{ t('file_tree.batch_select') }}</NButton>
        <NButton v-if="canRenameRow" attr-type="button" text :bordered="false" @click="menuAction(() => emit('request-rename', node.path, node.kind))"><NIcon class="menu-icon" aria-hidden="true"><Pencil /></NIcon>{{ t('file_tree.rename') }}<kbd>F2</kbd></NButton>
        <NButton v-if="isBatchRow" attr-type="button" text :bordered="false" @click="menuAction(() => { focusTreeItemAfterActivation(); emit('request-move', node.path, node.kind) })"><NIcon class="menu-icon" aria-hidden="true"><Folder /></NIcon>{{ t(isFolder ? 'file_tree.move_folder' : 'file_tree.move_document') }}<kbd>Alt+M</kbd></NButton>
        <NButton v-if="hiddenItemsEnabled && canHideNoteItem(node.path)" attr-type="button" text :bordered="false" @click="menuAction(() => emit('toggle-hidden', node.path, node.kind))"><NIcon class="menu-icon" aria-hidden="true"><Eye v-if="isHidden" /><EyeOff v-else /></NIcon>{{ t(isHidden ? 'file_tree.unhide' : 'file_tree.hide') }}<kbd>{{ noteTreeHideKey }}</kbd></NButton>
        <NButton v-if="isFolder && parentsWithHiddenItems?.has(node.path)" attr-type="button" text :bordered="false" @click="menuAction(() => emit('toggle-reveal', node.path))"><NIcon class="menu-icon" aria-hidden="true"><EyeOff v-if="revealedFolders?.has(node.path)" /><Eye v-else /></NIcon>{{ t(revealedFolders?.has(node.path) ? 'file_tree.stop_show_hidden' : 'file_tree.show_hidden') }}</NButton>
        <template v-if="canImportInRow">
          <div class="tree-menu-label">{{ t('file_tree.import_export') }}</div>
          <NButton attr-type="button" text :bordered="false" @click="menuAction(() => { focusTreeItemAfterActivation(); emit('import-documents', node.path) })"><NIcon class="menu-icon" aria-hidden="true"><FileImport /></NIcon>{{ t('note_import.title') }}</NButton>
          <NButton v-if="!isFolderBundleExcludedPath(node.path)" attr-type="button" text :bordered="false" @click="menuAction(() => { focusTreeItemAfterActivation(); emit('export-folder', node.path) })"><NIcon class="menu-icon" aria-hidden="true"><FileExport /></NIcon>{{ t('file_tree.export_folder_zip') }}</NButton>
        </template>
        <div v-if="!isFolder" class="tree-menu-label">{{ t('file_tree.document') }}</div>
        <NButton v-if="!isFolder" attr-type="button" text :bordered="false" @click="menuAction(() => { treeItemRef?.focus({ preventScroll: true }); emit('export-document', node.path) })"><NIcon class="menu-icon" aria-hidden="true"><FileExport /></NIcon>{{ t(isManagedDiaryPath(node.path) ? 'file_tree.export_pdf' : 'file_tree.export_document') }}</NButton>
        <div v-if="canDeleteRow" class="tree-menu-label">{{ t('file_tree.danger') }}</div>
        <NButton v-if="canDeleteRow" attr-type="button" text :bordered="false" class="danger" @click="menuAction(() => emit('delete', node.path, node.kind))"><NIcon class="menu-icon" aria-hidden="true"><Trash /></NIcon>{{ t('file_tree.delete') }}<kbd>Delete</kbd></NButton>
        </template>
      </div>
    </Teleport>

    <ul v-if="isFolder && isExpanded" class="tree-children">
      <TreeRow
        v-for="child in childNodes"
        :key="`${child.kind}:${child.path}`"
        :node="child"
        :depth="depth + 1"
        :current-path="currentPath"
        :focused-node-key="focusedNodeKey"
        :expanded-set="expandedSet"
        :matched-fields="matchedFields"
        :search-active="searchActive"
        :show-path-hint="showPathHint"
        :compact="compact"
        :duplicate-titles="duplicateTitles"
        :selected-rows="selectedRows"
        :touch-selection="touchSelection"
        :context-menu="contextMenu"
        :hidden-items-enabled="hiddenItemsEnabled"
        :parents-with-hidden-items="parentsWithHiddenItems"
        :revealed-folders="revealedFolders"
        @toggle-hidden="(p, kind) => emit('toggle-hidden', p, kind)"
        @toggle-reveal="(p) => emit('toggle-reveal', p)"
        @choose-row="(path, kind, mode) => emit('choose-row', path, kind, mode)"
        @batch="action => emit('batch', action)"
        @clear-selection="emit('clear-selection')"
        @select="(p, mode) => emit('select', p, mode)"
        @toggle="(p) => emit('toggle', p)"
        @rename="(oldP, n, kind) => emit('rename', oldP, n, kind)"
        @request-rename="(p, kind) => emit('request-rename', p, kind)"
        @delete="(p, kind) => emit('delete', p, kind)"
        @open-context-menu="(p, kind, x, y) => emit('open-context-menu', p, kind, x, y)"
        @close-context-menu="emit('close-context-menu')"
        @request-move="(p, kind) => emit('request-move', p, kind)"
        @move="(src, folder, srcKind) => emit('move', src, folder, srcKind)"
        @create-in="(folder, kind) => emit('create-in', folder, kind)"
        @export-document="(p) => emit('export-document', p)"
        @export-folder="(p) => emit('export-folder', p)"
        @import-documents="(folder) => emit('import-documents', folder)"
        @focus="(p, kind) => emit('focus', p, kind)"
      />
    </ul>
  </li>
</template>

<style scoped>
.row-hidden-note > .row-line :is(.row-icon, .row-label) {
  opacity: 0.66;
}
.row-hidden-note:is(.active, :focus-visible) > .row-line :is(.row-icon, .row-label) {
  opacity: 1;
}
</style>
