<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { NButton, NDropdown, NIcon, NInput, NModal, NSelect, useDialog, type SelectOption } from 'naive-ui'
import { Check, Table as TableIcon, X } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import { createTableCellPreview } from '../../lib/markdown'
import { copyTextToClipboard } from './workspaceTabActions'
import { rankWikiTargets } from './monacoMarkdown'
import { MARKDOWN_BADGE_TYPES } from '../../../shared/markdown/markdownBadges'
import { resolveWikiTarget } from '../../../shared/linkResolve'
import {
  TABLE_ALIGNMENTS, VISUAL_TABLE_LIMITS, escapeTableCellPipes, tableCellInlineSource,
  isStandaloneTableLink, standaloneTableBadge,
  visualTableDraftSource, type TableAlignment, type TableBadgeType, type TableDraft, type VisualTable,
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
const input = ref<HTMLElement>()
const showSource = ref(false)
const failure = ref('')
const copyStatus = ref('')
const rowMenu = ref<{ x: number; y: number }>()
const discard = shallowRef<ReturnType<typeof confirm.warning>>()
onBeforeUnmount(() => discard.value?.destroy())
const changed = computed(() => JSON.stringify(draft.value.rows) !== JSON.stringify(props.table.draft.rows)
  || JSON.stringify(draft.value.alignments) !== JSON.stringify(props.table.draft.alignments))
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
function selectCell(row: number, col: number, focus = false) {
  selected.value = { row, col }
  if (focus) void nextTick(() => surface.value?.querySelector<HTMLElement>('[data-selected-cell="true"]')?.focus())
}

type CellKind = 'plain' | 'source' | 'badge' | 'link' | 'wiki'
const edit = ref<{ kind: CellKind; source: string; label: string; target: string; badgeType: TableBadgeType }>()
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

function startEdit() {
  if (edit.value || showSource.value) return
  const source = current.value
  const inline = tableCellInlineSource(source)
  // Structured controls are only for standalone forms. Complex markup and
  // mixed cells always retain the original editable source.
  const badge = standaloneTableBadge(source)
  const wiki = /^\[\[([^\[\]|]+)(?:\|([^\[\]]*))?\]\]$/u.exec(inline)
  const link = /^\[([^\[\]]+)\]\(([^()\s]+)\)$/u.exec(inline)
  const plain = !/[\\_*~`=\[\]<>:&]/u.test(source)
  edit.value = badge
    ? { kind: 'badge', source, label: badge.label, target: '', badgeType: badge.type }
    : wiki
      ? { kind: 'wiki', source, label: wiki[2] ?? '', target: wiki[1]!, badgeType: 'default' }
      : link && isStandaloneTableLink(source)
        ? { kind: 'link', source, label: link[1]!, target: link[2]!, badgeType: 'default' }
        : { kind: plain ? 'plain' : 'source', source, label: '', target: '', badgeType: 'default' }
  editError.value = ''
  void nextTick(() => input.value?.querySelector<HTMLElement>('input, textarea')?.focus())
}
function commitCell() {
  const e = edit.value
  if (!e) return true
  if (!cellInputChanged.value) { edit.value = undefined; return true }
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
  edit.value = undefined
  editError.value = failure.value = ''
  return true
}
const cellInputChanged = ref(false)
function cancelCell() {
  edit.value = undefined
  editError.value = ''
  selectCell(selected.value.row, selected.value.col, true)
}
function openEdit() {
  cellInputChanged.value = false
  wikiQuery.value = null
  startEdit()
}
function convertBadge() {
  if (!edit.value) return
  edit.value.label = edit.value.source
  edit.value.kind = 'badge'
  cellInputChanged.value = true
}
function removeBadge() {
  if (!edit.value) return
  edit.value.source = edit.value.label.replace(/[\\_*`~=[\]<>:&]/gu, '\\$&')
  edit.value.kind = 'plain'
  cellInputChanged.value = true
}
function editAsSource() {
  if (!edit.value) return
  edit.value.source = cellInputChanged.value ? escapeTableCellPipes(cellSource.value) : current.value
  edit.value.kind = 'source'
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
    if (key.startsWith('col_')) draft.value.columnsChanged = true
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
function displayedCell(raw: string, row: number, col: number) {
  return edit.value && cellInputChanged.value && isSelected(row, col) ? escapeTableCellPipes(cellSource.value) : raw
}
function chooseCell(row: number, col: number, focus = false) {
  if (!isSelected(row, col) && !commitCell()) return false
  selectCell(row, col, focus)
  return true
}
function cellMenu(event: MouseEvent, row: number, col: number) {
  if (chooseCell(row, col)) rowMenu.value = { x: event.clientX, y: event.clientY }
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || rowMenu.value || discard.value) return
  if (edit.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancelCell()
    } else if (event.key === 'Enter' && (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
      event.preventDefault()
      event.stopPropagation()
      if (commitCell()) selectCell(selected.value.row, selected.value.col, true)
    }
    return
  }
  if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute('data-selected-cell')) return
  if (event.key === 'Enter') { event.preventDefault(); openEdit(); return }
  if (event.key === 'Tab') {
    const { row, col } = selected.value
    const width = draft.value.alignments.length
    const next = row * width + col + (event.shiftKey ? -1 : 1)
    if (next < 0 || next >= draft.value.rows.length * width) return
    event.preventDefault()
    selectCell(Math.floor(next / width), next % width, true)
  }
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
    <div class="visual-table-inner" @keydown.capture="keydown">
      <div class="visual-table-toolbar">
        <NButton v-if="!showSource && !edit" class="visual-table-touch-edit" size="small" @click="openEdit">{{ tr('edit_cell') }}</NButton>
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
          <table :aria-label="title">
            <thead>
              <tr>
                <th v-for="(cell, col) in draft.rows[0]" :key="col" scope="col"
                  :style="{ textAlign: draft.alignments[col] || undefined }" @contextmenu.prevent="cellMenu($event, 0, col)">
                  <button type="button" :tabindex="isSelected(0, col) ? 0 : -1" :data-selected-cell="isSelected(0, col)"
                    :aria-label="tr('cell', { row: 1, col: col + 1 })"
                    @click="chooseCell(0, col)" @dblclick="chooseCell(0, col) && openEdit()">
                    <span v-if="preview" v-html="htmlFor(displayedCell(cell, 0, col))" /><span v-else>{{ displayedCell(cell, 0, col) }}</span>
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in draft.rows.slice(1)" :key="index">
                <td v-for="(cell, col) in row" :key="col"
                  :style="{ textAlign: draft.alignments[col] || undefined }" @contextmenu.prevent="cellMenu($event, index + 1, col)">
                  <button type="button" :tabindex="isSelected(index + 1, col) ? 0 : -1" :data-selected-cell="isSelected(index + 1, col)"
                    :aria-label="tr('cell', { row: index + 2, col: col + 1 })"
                    @click="chooseCell(index + 1, col)" @dblclick="chooseCell(index + 1, col) && openEdit()">
                    <span v-if="preview" v-html="htmlFor(displayedCell(cell, index + 1, col))" /><span v-else>{{ displayedCell(cell, index + 1, col) }}</span>
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <NDropdown v-if="rowMenu" trigger="manual" :show="true" :x="rowMenu.x" :y="rowMenu.y" :options="operations"
          @select="operate" @clickoutside="rowMenu = undefined" @update:show="(open) => { if (!open) rowMenu = undefined }" />
        <div v-if="edit" ref="input" class="visual-table-cell-edit">
          <template v-if="edit.kind === 'badge'">
            <NInput v-model:value="edit.label" size="small" :maxlength="VISUAL_TABLE_LIMITS.source" :input-props="{ 'aria-label': tr('badge_text') }" @update:value="cellInputChanged = true" />
            <NSelect v-model:value="edit.badgeType" size="small" :aria-label="tr('badge_type')" :options="badgeOptions"
              :render-label="renderBadgeOption"
              @update:value="cellInputChanged = true" />
            <NButton text size="small" @click="removeBadge">{{ tr('remove_badge') }}</NButton>
          </template>
          <template v-else-if="edit.kind === 'link' || edit.kind === 'wiki'">
            <NInput v-model:value="edit.label" size="small" :maxlength="VISUAL_TABLE_LIMITS.source" :input-props="{ 'aria-label': tr('link_text') }" :placeholder="tr('link_text')" @update:value="cellInputChanged = true" />
            <NInput v-model:value="edit.target" size="small" :maxlength="VISUAL_TABLE_LIMITS.source" :input-props="{ 'aria-label': tr('link_target') }" :placeholder="tr('link_target')" @update:value="cellInputChanged = true" />
            <NSelect v-if="edit.kind === 'wiki'" size="small" filterable remote :value="null" :placeholder="tr('pick_note')" :aria-label="tr('pick_note')" :options="wikiOptions" @search="value => wikiQuery = value" @update:value="onWikiPick" />
          </template>
          <template v-else>
            <NInput v-model:value="edit.source" size="small" :maxlength="VISUAL_TABLE_LIMITS.source" :input-props="{ 'aria-label': tr(edit.kind === 'plain' ? 'cell_text' : 'cell_source') }" @update:value="cellInputChanged = true" />
            <NButton v-if="edit.kind === 'plain'" text size="small" @click="convertBadge">{{ tr('as_badge') }}</NButton>
          </template>
          <NButton v-if="edit.kind !== 'source'" text size="small" @click="editAsSource">{{ tr('cell_source') }}</NButton>
          <NButton text size="small" :aria-label="tr('cancel_cell')" :title="tr('cancel_cell')" @click="cancelCell"><NIcon :component="X" :size="16" aria-hidden="true" /></NButton>
          <NButton size="small" :aria-label="tr('confirm_cell')" :title="tr('confirm_cell')"
            @click="() => { if (commitCell()) selectCell(selected.row, selected.col, true) }"><NIcon :component="Check" :size="16" aria-hidden="true" /></NButton>
          <div v-if="preview" class="visual-table-cell-preview article" aria-live="polite" v-html="htmlFor(escapeTableCellPipes(cellSource))" />
          <p v-if="editError" class="visual-table-error" role="alert">{{ editError }}</p>
        </div>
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
.visual-table-scroll { overflow: auto; scrollbar-width: none; max-height: min(45dvh, 440px); }
.visual-table-scroll::-webkit-scrollbar { display: none; }
.visual-table-scroll table { border-collapse: collapse; width: 100%; font-size: .88rem; }
.visual-table-scroll :is(th, td) { padding: 0; border: 1px solid var(--border); min-width: 5rem; }
.visual-table-scroll th { background: var(--bg-soft); }
.visual-table-scroll tr:nth-child(even) { background: var(--bg-soft); }
.visual-table-scroll button {
  width: 100%; min-height: 32px; padding: 4px 8px; border: 0; background: transparent;
  color: inherit; font: inherit; text-align: inherit; cursor: pointer; overflow-wrap: anywhere;
}
.visual-table-scroll button[data-selected-cell="true"] { outline: 1px solid var(--border-strong, var(--border)); outline-offset: -2px; }
.visual-table-scroll button:focus-visible { outline: 1px solid var(--accent); outline-offset: -2px; }
.visual-table-cell-edit { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.visual-table-cell-edit :is(.n-input, .n-select) { flex: 1 1 10rem; width: auto; }
.visual-table-cell-preview { flex: 1 0 100%; min-height: 1em; overflow-wrap: anywhere; }
.visual-table-error { color: var(--error-color, var(--text)); margin: 0; }
@media (max-height: 650px) {
  .visual-table-scroll { max-height: 31dvh; }
}
</style>
