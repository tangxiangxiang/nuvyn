<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { NButton, NDropdown, NIcon, NInput, NModal, NPopover, NSelect, useDialog, type SelectOption } from 'naive-ui'
import { Table as TableIcon } from '@vicons/tabler'
import { useEventListener } from '@vueuse/core'
import { useI18n } from '../../composables/useI18n'
import { createTableCellPreview } from '../../lib/markdown'
import { copyTextToClipboard } from './workspaceTabActions'
import { rankWikiTargets } from './monacoMarkdown'
import { TABLE_ALIGNMENTS, markdownTableAlignmentClass, type TableAlignment } from '../../../shared/markdown/tableAlignment'
import { MARKDOWN_BADGE_TYPES } from '../../../shared/markdown/markdownBadges'
import { resolveWikiTarget } from '../../../shared/linkResolve'
import {
  VISUAL_TABLE_LIMITS, escapeTableCellPipes, tableCellInlineSource,
  isStandaloneTableLink, standaloneTableBadge,
  visualTableDraftSource, type TableBadgeType, type TableDraft, type VisualTable,
} from '../../lib/noteVisualTable'

const props = defineProps<{
  table: VisualTable
  path: string
  linkTargets: { path: string; title: string; hidden?: boolean }[]
  serialize: (draft: TableDraft, structural: boolean) => string | null
  apply: (draft: TableDraft, structural: boolean) => boolean
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const confirm = useDialog()
const title = computed(() => t('visual_table.title'))
const tr = (key: string, params?: Record<string, number>) => t('visual_table.' + key, params)
const draft = ref<TableDraft & { rowOrigins: (number | null)[] }>({
  rows: props.table.draft.rows.map(row => [...row]),
  alignments: [...props.table.draft.alignments],
  rowOrigins: props.table.draft.rows.map((_, index) => index),
})
const structural = ref(false)
const selected = ref({ row: 0, col: 0 })
const surface = ref<HTMLElement>()
const popupContent = ref<HTMLElement>()
const popupAnchor = ref<{ x: number; y: number }>()
const columnsLayout = shallowRef<{ shares: number[]; minWidth: number }>()
const composingCell = ref(false)
const showSource = ref(false)
const failure = ref('')
const copyStatus = ref('')
const rowMenu = ref<{ x: number; y: number }>()
const discard = shallowRef<ReturnType<typeof confirm.warning>>()
onBeforeUnmount(() => discard.value?.destroy())
const changed = computed(() => JSON.stringify(draft.value.rows) !== JSON.stringify(props.table.draft.rows)
  || JSON.stringify(draft.value.alignments) !== JSON.stringify(props.table.draft.alignments))
const rowGroups = computed(() => [[0], draft.value.rows.slice(1).map((_, index) => index + 1)])
const current = computed(() => draft.value.rows[selected.value.row]?.[selected.value.col] ?? '')
const preview = shallowRef<(source: string) => string>()
const rendered = new Map<string, string>()
const linkTitles = computed(() => new Map(props.linkTargets.map(target => [target.path, target.title])))
const paths = computed(() => props.linkTargets.map(target => target.path))
void createTableCellPreview(props.table.references, ref => {
  const target = resolveWikiTarget(ref, props.path, paths.value)
  return { target, ...(target ? { alias: linkTitles.value.get(target) } : {}) }
}).then(render => { preview.value = render }).catch(() => { /* plain text while unavailable */ })

function htmlFor(raw: string) {
  const render = preview.value
  if (!render) return ''
  const source = tableCellInlineSource(raw)
  const cached = rendered.get(source)
  if (cached !== undefined) return cached
  const html = render(source)
  if (rendered.size > VISUAL_TABLE_LIMITS.cells * 2) rendered.clear()
  rendered.set(source, html)
  return html
}
function selectedCell() {
  return surface.value?.querySelector<HTMLTableCellElement>('td[data-active-cell], th[data-active-cell]')
}
function focusSelection() {
  selectedCell()?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
}
function selectCell(row: number, col: number, focus = false) {
  selected.value = { row, col }
  if (focus) void nextTick(focusSelection)
}
function positionPopup() {
  if (!edit.value || edit.value.kind === 'plain') {
    popupAnchor.value = undefined
    return
  }
  const cell = selectedCell()?.getBoundingClientRect()
  const viewport = surface.value?.getBoundingClientRect()
  if (!cell || !viewport) return
  // Anchor to the visible edge of a scrolled cell, keeping the popover
  // inside the dialog's table viewport even when the cell is clipped.
  popupAnchor.value = {
    x: Math.min(viewport.right, Math.max(cell.left, viewport.left)),
    y: Math.min(viewport.bottom, Math.max(cell.bottom, viewport.top)),
  }
}
useEventListener(window, 'resize', positionPopup)

type CellKind = 'plain' | 'source' | 'badge' | 'link' | 'wiki'
type CellEdit = { kind: CellKind; source: string; label: string; target: string; badgeType: TableBadgeType }
const edit = ref<CellEdit>()
const editError = ref('')
const cellSource = computed(() => {
  const e = edit.value
  if (!e) return ''
  if (e.kind === 'badge') return ':badge[' + e.label.replace(/[\\[\]]/gu, '\\$&') + ']' + (e.badgeType === 'default' ? '' : '{' + e.badgeType + '}')
  if (e.kind === 'link') return '[' + e.label + '](' + e.target + ')'
  if (e.kind === 'wiki') return '[[' + e.target + (e.label ? '|' + e.label : '') + ']]'
  return e.source
})
const cellChanged = computed(() => !!edit.value && escapeTableCellPipes(cellSource.value.trim()) !== current.value)
const wikiQuery = ref<string | null>(null)
const wikiOptions = computed(() => rankWikiTargets(props.linkTargets.filter(target => !target.hidden), wikiQuery.value ?? edit.value?.target.split('#')[0] ?? '', [], props.path)
  .slice(0, 15).map(target => ({ label: target.title, value: target.path })))

function newCellEdit(source: string): CellEdit {
  const inline = tableCellInlineSource(source)
  // Structured controls are only for standalone forms. Complex markup and
  // mixed cells always retain the original editable source.
  const badge = standaloneTableBadge(source)
  const wiki = /^\[\[([^\[\]|]+)(?:\|([^\[\]]*))?\]\]$/u.exec(inline)
  const link = /^\[([^\[\]]+)\]\(([^()\s]+)\)$/u.exec(inline)
  const plain = !/[\\_*~`=\[\]<>:&]/u.test(source)
  return badge
    ? { kind: 'badge', source, label: badge.label, target: '', badgeType: badge.type }
    : wiki
      ? { kind: 'wiki', source, label: wiki[2] ?? '', target: wiki[1]!, badgeType: 'default' }
      : link && isStandaloneTableLink(source)
        ? { kind: 'link', source, label: link[1]!, target: link[2]!, badgeType: 'default' }
        : { kind: plain ? 'plain' : 'source', source, label: '', target: '', badgeType: 'default' }
}
const currentKind = computed(() => newCellEdit(current.value).kind)
function commitCell() {
  const e = edit.value
  if (!e) return true
  if (composingCell.value) return false
  if (!cellInputChanged.value) { resetCellEdit(); return true }
  if (e.kind === 'badge' && !e.label.trim()
    || e.kind === 'link' && (!e.label.trim() || !/^[^()\s<>]+$/u.test(e.target) || !isStandaloneTableLink(escapeTableCellPipes(cellSource.value)))
    || e.kind === 'wiki' && (!e.target.trim() || /[\[\]|]/u.test(e.target) || /[\[\]]/u.test(e.label))
    || /[\r\n\0]/u.test(cellSource.value)) {
    editError.value = tr('invalid_cell')
    return false
  }
  const { row, col } = selected.value
  // Entering edit mode without a substantive input change must never
  // normalize otherwise equivalent spelling, such as {default} on a badge.
  draft.value.rows[row]![col] = escapeTableCellPipes(cellSource.value.trim())
  resetCellEdit()
  failure.value = ''
  return true
}
const cellInputChanged = ref(false)
function resetCellEdit() {
  edit.value = undefined
  editError.value = ''
  composingCell.value = false
  popupAnchor.value = undefined
}
function cancelCell() {
  resetCellEdit()
  void nextTick(focusSelection)
}
function holdColumnWidths() {
  if (columnsLayout.value) return
  const area = surface.value?.querySelector<HTMLElement>('.table-scroll')
  const widths = Array.from(area?.querySelectorAll('thead th') ?? [], cell => cell.getBoundingClientRect().width)
  const total = widths.reduce((sum, width) => sum + width, 0)
  if (!area || !total || widths.length !== draft.value.alignments.length) return
  // Retain the measured proportions across short edits; insert/remove/move
  // columns starts from natural table sizing again. Wider tables keep
  // their usable scroll width, while ordinary tables can resize.
  columnsLayout.value = {
    shares: widths.map(width => width / total),
    minWidth: total > area.clientWidth + 1 ? total : 0,
  }
}
async function openEdit(mode: 'auto' | 'source' | 'new-badge' = 'auto') {
  if (edit.value || showSource.value) return
  rowMenu.value = undefined
  holdColumnWidths()
  cellInputChanged.value = mode === 'new-badge'
  wikiQuery.value = null
  const next = newCellEdit(current.value)
  if (mode === 'source') next.kind = 'source'
  if (mode === 'new-badge') {
    next.kind = 'badge'
    next.label = current.value
  }
  edit.value = next
  if (next.kind === 'plain') {
    await nextTick()
    if (edit.value?.kind === 'plain') surface.value?.querySelector<HTMLInputElement>('.visual-table-inline')?.focus({ preventScroll: true })
  } else {
    positionPopup()
    await nextTick()
    if (edit.value && edit.value.kind !== 'plain') popupContent.value?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true })
  }
}
function removeBadge() {
  const badge = standaloneTableBadge(current.value)
  if (!badge) return
  holdColumnWidths()
  const { row, col } = selected.value
  draft.value.rows[row]![col] = escapeTableCellPipes(badge.label.replace(/[\\_*`~=[\]<>:&]/gu, '\\$&'))
  failure.value = ''
  void nextTick(focusSelection)
}
function onWikiPick(path: string) {
  if (!edit.value) return
  const anchor = edit.value.target.indexOf('#')
  edit.value.target = path + (anchor < 0 ? '' : edit.value.target.slice(anchor))
  cellInputChanged.value = true
}

const operations = computed(() => {
  const { row, col } = selected.value
  const rows = draft.value.rows.length
  const cols = draft.value.alignments.length
  const isFull = (r: number, c: number) => r > VISUAL_TABLE_LIMITS.rows || c > VISUAL_TABLE_LIMITS.columns || r * c > VISUAL_TABLE_LIMITS.cells
  return [
    { key: 'row_above', label: tr('row_above'), disabled: row === 0 || isFull(rows + 1, cols) },
    { key: 'row_below', label: tr('row_below'), disabled: isFull(rows + 1, cols) },
    { key: 'row_up', label: tr('row_up'), disabled: row <= 1 },
    { key: 'row_down', label: tr('row_down'), disabled: row === 0 || row >= rows - 1 },
    { key: 'row_delete', label: tr('row_delete'), disabled: row === 0 },
    { type: 'divider' as const, key: 'divider' },
    { key: 'col_left', label: tr('col_left'), disabled: isFull(rows, cols + 1) },
    { key: 'col_right', label: tr('col_right'), disabled: isFull(rows, cols + 1) },
    { key: 'col_move_left', label: tr('col_move_left'), disabled: col === 0 },
    { key: 'col_move_right', label: tr('col_move_right'), disabled: col >= cols - 1 },
    { key: 'col_delete', label: tr('col_delete'), disabled: cols <= 1 },
    { key: 'align', label: tr('alignment'), children: TABLE_ALIGNMENTS.map(value => ({ key: 'align:' + value, label: tr('align_' + (value || 'default')) })) },
  ]
})
const cellOperations = computed(() => {
  const kind = currentKind.value
  const label = kind === 'badge' ? 'edit_badge' : kind === 'wiki' || kind === 'link' ? 'edit_link' : 'edit_cell'
  return [
    { key: 'cell:edit', label: tr(label) },
    ...(kind === 'plain' && current.value.trim() ? [{ key: 'cell:badge', label: tr('as_badge') }] : []),
    ...(kind === 'badge' ? [{ key: 'cell:remove_badge', label: tr('remove_badge') }] : []),
    ...(kind !== 'plain' && kind !== 'source' ? [{ key: 'cell:source', label: tr('cell_source') }] : []),
    { type: 'divider' as const, key: 'cell-divider' },
    { key: 'rows', label: tr('row_actions'), children: operations.value.filter(item => item.key.startsWith('row_')) },
    { key: 'columns', label: tr('column_actions'), children: operations.value.filter(item => item.key.startsWith('col_')) },
    ...operations.value.filter(item => item.key === 'align'),
  ]
})
function onCellOperation(key: string | number) {
  if (typeof key !== 'string' || !key.startsWith('cell:')) {
    operate(key)
    return
  }
  rowMenu.value = undefined
  if (!commitCell()) return
  if (key === 'cell:remove_badge') removeBadge()
  else if (key === 'cell:badge') void openEdit('new-badge')
  else void openEdit(key === 'cell:source' ? 'source' : 'auto')
}
function move<T>(values: T[], index: number, next: number) {
  const value = values.splice(index, 1)[0]!
  values.splice(next, 0, value)
}
function operate(key: string | number) {
  rowMenu.value = undefined
  if (typeof key !== 'string' || !commitCell()) return
  if (operations.value.some(operation => operation.key === key && 'disabled' in operation && operation.disabled)) return
  let { row, col } = selected.value
  const { rows, alignments, rowOrigins } = draft.value
  if (key.startsWith('align:')) alignments[col] = key.slice(6) as TableAlignment
  else {
    structural.value = true
    if (key.startsWith('col_')) {
      draft.value.columnsChanged = true
      columnsLayout.value = undefined
    }
    if (key === 'row_above' || key === 'row_below') {
      row += Number(key === 'row_below')
      rows.splice(row, 0, alignments.map(() => ''))
      rowOrigins.splice(row, 0, null)
    }
    if (key === 'row_up' || key === 'row_down') {
      const next = row + (key === 'row_up' ? -1 : 1)
      move(rows, row, next)
      move(rowOrigins, row, next)
      row = next
    }
    if (key === 'row_delete') {
      rows.splice(row, 1)
      rowOrigins.splice(row, 1)
      row = Math.min(row, rows.length - 1)
    }
    if (key === 'col_left' || key === 'col_right') {
      col += Number(key === 'col_right')
      alignments.splice(col, 0, '')
      for (const cells of rows) cells.splice(col, 0, '')
    }
    if (key === 'col_move_left' || key === 'col_move_right') {
      const next = col + (key === 'col_move_left' ? -1 : 1)
      move(alignments, col, next)
      for (const cells of rows) move(cells, col, next)
      col = next
    }
    if (key === 'col_delete') {
      alignments.splice(col, 1)
      for (const cells of rows) cells.splice(col, 1)
      col = Math.min(col, alignments.length - 1)
    }
  }
  failure.value = ''
  selectCell(row, col, true)
}
const isSelected = (row: number, col: number) => selected.value.row === row && selected.value.col === col
const showBadgePreview = computed(() => edit.value?.kind === 'badge' && cellInputChanged.value)
function chooseCell(row: number, col: number, focus = false) {
  if (!isSelected(row, col) && !commitCell()) return false
  selectCell(row, col, focus)
  return true
}
function onCellClick(event: MouseEvent, row: number, col: number) {
  if (!chooseCell(row, col)) return
  if (event.target instanceof Element && event.target.closest('a')) void openEdit()
}
function cellMenu(event: MouseEvent, row: number, col: number) {
  if (!commitCell()) return
  selectCell(row, col)
  rowMenu.value = { x: event.clientX, y: event.clientY }
}
function openKeyboardMenu() {
  const box = selectedCell()?.getBoundingClientRect()
  if (box) rowMenu.value = { x: box.left, y: box.bottom }
}
function stepCell(step: number) {
  const { row, col } = selected.value
  const width = draft.value.alignments.length
  const next = row * width + col + step
  if (next < 0 || next >= draft.value.rows.length * width) return false
  selectCell(Math.floor(next / width), next % width)
  void nextTick(() => {
    selectedCell()?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    void openEdit()
  })
  return true
}
function leavesPopup(target: EventTarget | null, backward: boolean) {
  if (!(target instanceof HTMLElement) || !popupContent.value?.contains(target)) return false
  const items = [...popupContent.value.querySelectorAll<HTMLElement>('input, [tabindex]')]
    .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.matches(':disabled'))
  const edge = backward ? items[0] : items.at(-1)
  return !!edge && (edge === target || edge.contains(target))
}
function keydown(event: KeyboardEvent) {
  if (composingCell.value || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || discard.value) return
  if (rowMenu.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      rowMenu.value = undefined
      void nextTick(focusSelection)
    }
    return
  }
  if (edit.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancelCell()
    } else if (event.key === 'Enter' && (event.target instanceof HTMLInputElement && !event.target.closest('.n-select'))) {
      event.preventDefault()
      event.stopPropagation()
      if (commitCell()) void nextTick(focusSelection)
    } else if (event.key === 'Tab' && (edit.value.kind === 'plain' || leavesPopup(event.target, event.shiftKey))) {
      event.preventDefault()
      event.stopPropagation()
      if (commitCell() && !stepCell(event.shiftKey ? -1 : 1)) void nextTick(focusSelection)
    }
    return
  }
  if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute('data-selected-cell')) return
  if (event.key === 'Enter') { event.preventDefault(); void openEdit() }
  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
    event.preventDefault()
    openKeyboardMenu()
  }
  if (event.key === 'Tab' && stepCell(event.shiftKey ? -1 : 1)) event.preventDefault()
}
const source = computed(() => props.serialize(draft.value, structural.value) ?? visualTableDraftSource(draft.value, props.table.newline))
async function copy() {
  copyStatus.value = tr(await copyTextToClipboard(source.value) ? 'copied' : 'copy_failed')
}
function requestClose() {
  if (!changed.value && (!edit.value || !cellInputChanged.value || !cellChanged.value)) { emit('close'); return }
  if (discard.value) return
  discard.value = confirm.warning({
    title: tr('discard_title'),
    content: tr('discard'),
    positiveText: tr('discard_title'),
    negativeText: t('common.cancel'),
    onAfterLeave: () => { discard.value = undefined },
    onPositiveClick: () => emit('close'),
  })
}
function toggleSource() {
  if (!commitCell()) return
  showSource.value = !showSource.value
  copyStatus.value = ''
}
function apply() {
  if (!commitCell()) return
  if (props.apply(draft.value, structural.value)) emit('close')
  else { failure.value = tr('cannot_apply'); showSource.value = true }
}
const badgeOptions = MARKDOWN_BADGE_TYPES.map(value => ({ label: value, value }))
function renderBadgeOption(option: SelectOption) {
  return h('span', { class: 'nuvyn-badge nuvyn-badge-' + option.value }, String(option.label))
}
</script>

<template>
  <NModal :show="true" preset="card" class="visual-table-dialog"
    :title="title" :mask-closable="false" :close-on-esc="!edit && !rowMenu && !discard"
    @update:show="(value) => { if (!value) requestClose() }" @after-enter="selectCell(0, 0, true)">
    <template #header>
      <span class="visual-table-heading"><NIcon :component="TableIcon" :size="18" aria-hidden="true" />{{ title }}</span>
    </template>
    <div class="visual-table-inner" @keydown.capture="keydown" @compositionstart="composingCell = true" @compositionend="composingCell = false">
      <div class="visual-table-toolbar">
        <NButton v-if="!showSource && !edit" class="visual-table-touch-edit" size="small" @click="openEdit()">{{ tr('edit_cell') }}</NButton>
        <NDropdown v-if="!showSource" :options="operations" @select="operate">
          <NButton size="small">{{ tr('operations') }}</NButton>
        </NDropdown>
        <NButton size="small" text :aria-pressed="showSource" @click="toggleSource">{{ tr(showSource ? 'visual' : 'source') }}</NButton>
      </div>
      <p v-if="failure" class="visual-table-error" role="alert">{{ failure }}</p>
      <template v-if="showSource">
        <NInput :value="source" type="textarea" readonly :rows="7" :input-props="{ 'aria-label': tr('source') }" />
        <NButton size="small" @click="copy">{{ tr('copy') }}</NButton>
        <span role="status">{{ copyStatus }}</span>
      </template>
      <template v-else>
        <div ref="surface" class="visual-table-scroll article">
          <div class="table-scroll" @scroll.passive="positionPopup">
            <table :aria-label="title" :style="columnsLayout ? { tableLayout: 'fixed', width: '100%', minWidth: columnsLayout.minWidth ? columnsLayout.minWidth + 'px' : '100%' } : undefined">
              <colgroup v-if="columnsLayout">
                <col v-for="(share, index) in columnsLayout.shares" :key="index" :style="{ width: share * 100 + '%' }">
              </colgroup>
              <component :is="groupIndex === 0 ? 'thead' : 'tbody'" v-for="(group, groupIndex) in rowGroups" :key="groupIndex">
                <tr v-for="row in group" :key="row">
                  <component :is="row === 0 ? 'th' : 'td'" v-for="(cell, col) in draft.rows[row]" :key="col"
                    :scope="row === 0 ? 'col' : undefined"
                    :class="markdownTableAlignmentClass(draft.alignments[col] ?? '')"
                    :data-active-cell="isSelected(row, col) || undefined"
                    @click="onCellClick($event, row, col)" @dblclick="chooseCell(row, col) && openEdit()"
                    @contextmenu.prevent="cellMenu($event, row, col)">
                    <button type="button" :tabindex="isSelected(row, col) ? 0 : -1" :data-selected-cell="isSelected(row, col)"
                      :class="{ 'is-editing': isSelected(row, col) && (edit?.kind === 'plain' || showBadgePreview) }"
                      :aria-label="tr('cell', { row: row + 1, col: col + 1 })">
                      <span v-if="preview" v-html="htmlFor(cell)" /><span v-else>{{ cell }}</span>
                    </button>
                    <input v-if="isSelected(row, col) && edit?.kind === 'plain'"
                      class="visual-table-inline" type="text" :value="edit.source" :maxlength="VISUAL_TABLE_LIMITS.source"
                      :aria-label="tr('cell_text')" :aria-invalid="!!editError"
                      @input="edit.source = ($event.target as HTMLInputElement).value; cellInputChanged = true">
                    <div v-if="isSelected(row, col) && showBadgePreview" class="visual-table-live-badge"
                      v-html="htmlFor(escapeTableCellPipes(cellSource))" />
                  </component>
                </tr>
              </component>
            </table>
          </div>
        </div>
        <NDropdown v-if="rowMenu" trigger="manual" placement="bottom-start" :animated="false" :show="true" :x="rowMenu.x" :y="rowMenu.y" :options="cellOperations"
          @select="onCellOperation" @clickoutside="rowMenu = undefined" @update:show="(open) => { if (!open) rowMenu = undefined }" />
        <NPopover v-if="edit && edit.kind !== 'plain' && popupAnchor" trigger="manual" :show="true"
          :x="popupAnchor.x" :y="popupAnchor.y" placement="bottom-start" :animated="false" :show-arrow="false">
          <div ref="popupContent" class="visual-table-cell-popup" role="group"
            :aria-label="tr(edit.kind === 'badge' ? 'edit_badge' : edit.kind === 'source' ? 'cell_source' : 'edit_link')"
            @keydown.capture="keydown" @compositionstart="composingCell = true" @compositionend="composingCell = false">
            <template v-if="edit.kind === 'badge'">
              <NInput v-model:value="edit.label" size="small" :maxlength="VISUAL_TABLE_LIMITS.source"
                :placeholder="tr('badge_text')" :input-props="{ 'aria-label': tr('badge_text') }" @update:value="cellInputChanged = true" />
              <NSelect v-model:value="edit.badgeType" size="small" :aria-label="tr('badge_type')" :options="badgeOptions"
                :render-label="renderBadgeOption" @update:value="cellInputChanged = true" />
            </template>
            <template v-else-if="edit.kind === 'link' || edit.kind === 'wiki'">
              <NInput v-model:value="edit.label" size="small" :maxlength="VISUAL_TABLE_LIMITS.source" :input-props="{ 'aria-label': tr('link_text') }" :placeholder="tr('link_text')" @update:value="cellInputChanged = true" />
              <NInput v-model:value="edit.target" size="small" :maxlength="VISUAL_TABLE_LIMITS.source" :input-props="{ 'aria-label': tr('link_target') }" :placeholder="tr('link_target')" @update:value="cellInputChanged = true" />
              <NSelect v-if="edit.kind === 'wiki'" size="small" filterable remote :value="null" :placeholder="tr('pick_note')" :aria-label="tr('pick_note')" :options="wikiOptions" @search="value => wikiQuery = value" @update:value="onWikiPick" />
            </template>
            <template v-else>
              <NInput v-model:value="edit.source" size="small" :maxlength="VISUAL_TABLE_LIMITS.source"
                :input-props="{ 'aria-label': tr('cell_source') }" @update:value="cellInputChanged = true" />
              <div v-if="preview" class="visual-table-cell-preview article" aria-live="polite" v-html="htmlFor(escapeTableCellPipes(cellSource))" />
            </template>
            <p v-if="editError" class="visual-table-error" role="alert">{{ editError }}</p>
          </div>
        </NPopover>
      </template>
    </div>
    <template #footer>
      <div class="visual-table-footer">
        <NButton size="small" @click="requestClose">{{ t('common.cancel') }}</NButton>
        <NButton size="small" type="primary" @click="apply">{{ t('common.confirm') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
:global(.visual-table-dialog) { width: min(900px, calc(100vw - 32px)); max-height: calc(100dvh - 24px); }
:global(.visual-table-dialog > .n-card__content) { min-height: 0; overflow: auto; scrollbar-width: none; }
:global(.visual-table-dialog > .n-card__content::-webkit-scrollbar) { display: none; }
.visual-table-touch-edit { display: none; }
@media (pointer: coarse) {
  .visual-table-touch-edit { display: inline-flex; }
}
.visual-table-heading { display: inline-flex; align-items: center; gap: 8px; }
.visual-table-inner { display: grid; gap: 12px; }
.visual-table-toolbar, .visual-table-footer { display: flex; gap: 8px; justify-content: flex-end; }
.visual-table-scroll { color: var(--vs-text-1); }
.visual-table-scroll .table-scroll { margin: 0; max-height: min(45dvh, 440px); overflow-y: auto; scrollbar-width: none; }
.visual-table-scroll .table-scroll::-webkit-scrollbar { display: none; }
.visual-table-scroll :is(th, td) { position: relative; min-width: 5rem; }
.visual-table-scroll button {
  display: block; width: 100%; min-height: 1.45em; padding: 0; border: 0; background: transparent;
  color: inherit; font: inherit; text-align: inherit; cursor: text; overflow-wrap: anywhere;
}
.visual-table-scroll button:focus { outline: none; }
.visual-table-scroll button.is-editing { visibility: hidden; }
.visual-table-scroll [data-active-cell] { outline: 1px solid var(--vs-border); outline-offset: -2px; }
.visual-table-scroll [data-active-cell]:focus-within { outline-color: var(--nuvyn-accent-focus); }
.visual-table-inline, .visual-table-live-badge {
  position: absolute; inset: 0; box-sizing: border-box; width: 100%; height: 100%;
  border: 0; border-radius: 0; outline: none; background: transparent;
  padding: inherit; font: inherit; text-align: inherit; color: inherit;
}
.visual-table-live-badge { pointer-events: none; overflow: hidden; }
.visual-table-cell-popup { display: grid; gap: 8px; width: min(18rem, calc(100vw - 48px)); }
.visual-table-cell-preview { min-height: 1em; overflow-wrap: anywhere; }
.visual-table-error { color: var(--error-color, var(--text)); margin: 0; }
@media (max-height: 650px) {
  .visual-table-scroll .table-scroll { max-height: 31dvh; }
}
</style>
