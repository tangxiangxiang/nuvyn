<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NButton, NCheckbox, NIcon, NInput, NModal, NSelect } from 'naive-ui'
import { Calendar, File, FileText, LayoutGrid, Photo, Presentation } from '@vicons/tabler'
import { isPrivateProjectReference, type ProjectPickerFilters, type ProjectPickerKind, type ProjectPickerReference } from '../../../shared/projects'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useI18n } from '../../composables/useI18n'
import { todoStatusEmojiSource } from '../diary/deadlineReminderAssets'
import { eventEmojiSource } from '../diary/eventEmoji'
import { formatAttachmentBytes } from '../../lib/attachmentFormat'
import LedgerDatePicker from '../../components/ledger/LedgerDatePicker.vue'
import LedgerRecentTransactionRow from '../../components/ledger/LedgerRecentTransactionRow.vue'
import { projectsApi } from './api'

const props = defineProps<{ projectId: string; initialKind: ProjectPickerKind; linked: ReadonlySet<string> }>()
const emit = defineEmits<{ close: []; changed: [publicChanged: boolean, privateChanged: boolean] }>()
const { t, locale } = useI18n()
const diary = inject(DiaryAccessContextKey)
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const epoch = () => diary?.session.epoch.value
const kinds = ['todo', 'note', 'event', 'ledger', 'board', 'attachment-file'] as const
const visibleKinds = computed(() => kinds.filter(kind => unlocked.value || !isPrivateProjectReference(kind)))
const kind = ref<ProjectPickerKind>(visibleKinds.value.includes(props.initialKind) ? props.initialKind : 'note')
const visible = ref(true)
const query = ref('')
const directory = ref('')
const status = ref<'open' | 'completed' | 'all'>('open')
const from = ref('')
const to = ref('')
const transactionType = ref<NonNullable<ProjectPickerFilters['transactionType']>>('all')
const attachmentType = ref<'all' | NonNullable<ProjectPickerFilters['attachmentType']>>('all')
const directories = ref<string[]>([])
const candidates = shallowRef<ProjectPickerReference[]>([])
const cursor = ref<string | null>(null)
const searching = ref(false)
const searchFailed = ref(false)
const failedAppend = ref(false)
const submitting = ref(false)
const submitFailed = ref(false)
const selected = shallowRef(new Map<string, ProjectPickerReference>())
const confirmed = shallowRef(new Set<string>())
const list = ref<HTMLElement | null>(null)
let searchRequest: AbortController | undefined
let submitRequest: AbortController | undefined
let privateSubmit: AbortController | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let disposed = false
const key = (row: ProjectPickerReference) => row.kind + ':' + row.id
const filters = computed<ProjectPickerFilters>(() => {
  if (kind.value === 'note') return { ...(directory.value ? { directory: directory.value } : {}) }
  if (kind.value === 'todo') return { status: status.value }
  if (kind.value === 'event' || kind.value === 'ledger') return {
    ...(from.value ? { from: from.value } : {}), ...(to.value ? { to: to.value } : {}),
    ...(kind.value === 'ledger' ? { transactionType: transactionType.value } : {}),
  }
  return kind.value === 'attachment-file' && attachmentType.value !== 'all' ? { attachmentType: attachmentType.value } : {}
})
const invalidRange = computed(() => !!from.value && !!to.value && from.value > to.value && (kind.value === 'event' || kind.value === 'ledger'))
const shown = computed(() => isPrivateProjectReference(kind.value) && !unlocked.value ? [] : candidates.value.filter(row =>
  !props.linked.has(key(row)) && !confirmed.value.has(key(row))))
const filterStatus = computed(() => [
  { value: 'open', label: t('projects.picker_open') }, { value: 'completed', label: t('projects.completed') }, { value: 'all', label: t('projects.everything') },
])
const directoryOptions = computed(() => [{ value: '', label: t('projects.picker_all_directories') }, ...directories.value.map(value => ({ value, label: value }))])
const transactionOptions = computed(() => [
  { value: 'all', label: t('projects.everything') }, { value: 'income', label: t('projects.picker_income') },
  { value: 'expense', label: t('projects.picker_expense') }, { value: 'transfer', label: t('projects.picker_transfer') },
  { value: 'repayment', label: t('projects.picker_repayment') }, { value: 'withdrawal', label: t('projects.picker_withdrawal') },
  { value: 'adjustment', label: t('projects.picker_adjustment') },
])
const attachmentOptions = computed(() => [
  { value: 'all', label: t('projects.everything') }, { value: 'image', label: t('projects.picker_images') },
  { value: 'pdf', label: 'PDF' }, { value: 'presentation', label: 'PPT / PPTX' }, { value: 'file', label: t('projects.picker_files') },
])
const placeholder = computed(() => t(kind.value === 'ledger' ? 'projects.ledger_search' : kind.value === 'attachment-file'
  ? 'projects.attachment_search' : 'projects.picker_search_' + kind.value))
const dateFormat = computed(() => new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'short' }))

function rowIcon(row: ProjectPickerReference) {
  if (row.attachment) {
    const mime = row.attachment.mimeType
    return mime.startsWith('image/') ? Photo : /powerpoint|presentationml/.test(mime) ? Presentation : mime === 'application/pdf' ? FileText : File
  }
  return row.kind === 'board' ? LayoutGrid : row.kind === 'note' ? FileText : Calendar
}
function emoji(row: ProjectPickerReference) {
  if (row.kind === 'todo' || row.kind === 'todo-series') return todoStatusEmojiSource(row.completed === true)
  return row.kind === 'event' ? eventEmojiSource(row.emoji ?? '') : undefined
}
function meta(row: ProjectPickerReference): string {
  return [row.directory, row.date, row.completed ? t('projects.completed') : '',
    row.attachment ? formatAttachmentBytes(row.attachment.byteSize) : '',
    (row.kind === 'note' || row.kind === 'board') && row.updatedAt !== undefined ? dateFormat.value.format(row.updatedAt) : '',
  ].filter(Boolean).join(' · ')
}
function toggle(row: ProjectPickerReference) {
  if (submitting.value || props.linked.has(key(row)) || confirmed.value.has(key(row))
    || (isPrivateProjectReference(row.kind) && !unlocked.value)) return
  const next = new Map(selected.value)
  if (next.has(key(row))) next.delete(key(row))
  else next.set(key(row), row)
  selected.value = next
  submitFailed.value = false
}
function resetSearch() {
  if (timer !== undefined) clearTimeout(timer)
  timer = undefined
  searchRequest?.abort()
  searchRequest = undefined
  candidates.value = []
  cursor.value = null
  searching.value = false
  searchFailed.value = false
  failedAppend.value = false
  if (list.value) list.value.scrollTop = 0
}
async function search(append = false) {
  if (disposed || !visible.value || invalidRange.value || (isPrivateProjectReference(kind.value) && !unlocked.value)
    || (append && (!cursor.value || searching.value))) return
  const active = new AbortController()
  searchRequest?.abort()
  searchRequest = active
  const requestedKind = kind.value
  const generation = epoch()
  const querySnapshot = query.value.trim()
  const filterSnapshot = { ...filters.value }
  const current = () => !disposed && visible.value && searchRequest === active && !active.signal.aborted
    && (!isPrivateProjectReference(requestedKind) || (unlocked.value && epoch() === generation))
  searching.value = true
  searchFailed.value = false
  try {
    let nextCursor = append ? cursor.value : null
    let result
    // Some authoritative pages may contain only already-linked or excluded
    // resources (e.g. a private filtered page). Skip a bounded number, never
    // load the entire catalog, and keep any remaining cursor accessible.
    for (let scan = 0; scan < 5; scan++) {
      result = await projectsApi.candidates(props.projectId, requestedKind, querySnapshot, filterSnapshot, nextCursor, active.signal)
      if (!current()) return
      if (result.directories) directories.value = result.directories
      nextCursor = result.cursor
      if (result.results.some(row => !props.linked.has(key(row)) && !confirmed.value.has(key(row))) || !nextCursor) break
    }
    if (!result || !current()) return
    const next = new Map((append ? candidates.value : []).map(row => [key(row), row]))
    for (const row of result.results) next.set(key(row), row)
    candidates.value = [...next.values()]
    cursor.value = result.cursor

  } catch {
    if (current()) { searchFailed.value = true; failedAppend.value = append }
  } finally {
    if (searchRequest === active) searching.value = false
  }
}
watch([visible, kind, query, filters], () => {
  resetSearch()
  if (visible.value && !invalidRange.value) {
    searching.value = true
    timer = setTimeout(() => { timer = undefined; searching.value = false; void search() }, 150)
  }
}, { immediate: true, flush: 'sync' })

function changeKind(next: ProjectPickerKind) {
  if (submitting.value || next === kind.value) return
  kind.value = next
  query.value = ''
  from.value = to.value = ''
  status.value = 'open'
  directory.value = ''
  transactionType.value = attachmentType.value = 'all'
}
function clearPrivate() {
  privateSubmit?.abort()
  selected.value = new Map([...selected.value].filter(([, row]) => !isPrivateProjectReference(row.kind)))
  confirmed.value = new Set([...confirmed.value].filter(value => !['todo:', 'todo-series:', 'event:'].some(prefix => value.startsWith(prefix))))
  submitFailed.value = false
  if (isPrivateProjectReference(kind.value)) {
    resetSearch()
    kind.value = 'note'
    query.value = ''
  }
}
const stopTeardown = subscribeDiaryTeardown(clearPrivate)
watch([unlocked, epoch], ([allowed]) => { if (!allowed) clearPrivate() }, { flush: 'sync' })
watch(() => props.linked, linked => {
  selected.value = new Map([...selected.value].filter(([id]) => !linked.has(id)))
})
async function unlock() {
  if (submitting.value) return
  visible.value = false
  await nextTick()
  try { await diary?.requestAccess() } finally { if (!disposed) visible.value = true }
}
async function submit() {
  if (disposed || submitting.value || !selected.value.size) return
  const active = new AbortController()
  submitRequest = active
  submitting.value = true
  submitFailed.value = false
  let publicChanged = false
  let privateChanged = false
  let failed = false
  let interrupted = false
  const generation = epoch()
  // Existing, idempotent link endpoints validate each original identity at commit.
  // Sequential writes cap concurrency and let a partial failure be retried safely.
  try {
    for (const [id, row] of [...selected.value]) {
      if (active.signal.aborted || disposed) break
      const privateRow = isPrivateProjectReference(row.kind)
      if (privateRow && (!unlocked.value || epoch() !== generation || !selected.value.has(id))) { interrupted = true; continue }
      const request = privateRow ? (privateSubmit = new AbortController()) : active
      try {
        if (row.attachmentCandidate) await projectsApi.linkAttachment(props.projectId, row.attachmentCandidate, request.signal)
        else await projectsApi.reference(props.projectId, row, true, request.signal)
        if (disposed || active.signal.aborted || request.signal.aborted) { if (privateRow) interrupted = true; continue }
        if (privateRow && (!unlocked.value || epoch() !== generation)) { interrupted = true; continue }
        const next = new Map(selected.value)
        next.delete(id)
        selected.value = next
        confirmed.value = new Set([...confirmed.value, id])
        if (privateRow) privateChanged = true
        else publicChanged = true
      } catch {
        if (privateRow && request.signal.aborted) interrupted = true
        else if (!active.signal.aborted) failed = true
      } finally {
        if (privateRow && privateSubmit === request) privateSubmit = undefined
      }
    }
    if (disposed || active.signal.aborted) return
    if (publicChanged || privateChanged) emit('changed', publicChanged, privateChanged)
    if (failed || interrupted || selected.value.size) {
      submitFailed.value = true
      void search()
    } else emit('close')
  } finally {
    if (submitRequest === active) { submitRequest = undefined; submitting.value = false }
  }
}
function close() { if (!submitting.value) emit('close') }
onBeforeUnmount(() => {
  disposed = true
  resetSearch()
  submitRequest?.abort()
  privateSubmit?.abort()
  selected.value = new Map()
  stopTeardown()
})
</script>

<template>
  <NModal :show="visible" preset="card" :title="t('projects.add')" :aria-label="t('projects.add')"
    :style="{ width: 'min(640px, calc(100vw - 32px))', height: 'min(560px, calc(100dvh - 32px))', display: 'flex', flexDirection: 'column' }"
    :content-style="{ display: 'flex', flexDirection: 'column', minHeight: '0', overflow: 'hidden' }"
    :closable="!submitting" :close-on-esc="!submitting" :mask-closable="!submitting" @update:show="show => { if (!show) close() }">
    <div class="resource-picker">
      <div class="picker-types">
        <NButton v-for="choice in visibleKinds" :key="choice" size="small" :secondary="kind === choice" :quaternary="kind !== choice"
          :aria-pressed="kind === choice" :disabled="submitting" @click="changeKind(choice)">{{ t(`projects.${choice}`) }}</NButton>
        <NButton v-if="!unlocked" size="small" text :disabled="submitting" @click="unlock">{{ t('home.unlock_diary') }}</NButton>
      </div>
      <div class="picker-search">
        <NInput v-model:value="query" clearable size="small" :maxlength="120" :disabled="submitting" :placeholder="placeholder"
          :input-props="{ 'aria-label': t('projects.search') }" />
        <NSelect v-if="kind === 'todo'" v-model:value="status" size="small" :options="filterStatus" :disabled="submitting"
          :aria-label="t('projects.picker_status')" />
        <NSelect v-if="kind === 'note'" v-model:value="directory" size="small" filterable :options="directoryOptions" :disabled="submitting"
          :aria-label="t('projects.picker_directory')" />
        <NSelect v-if="kind === 'ledger'" v-model:value="transactionType" size="small" :options="transactionOptions" :disabled="submitting"
          :aria-label="t('projects.picker_transaction_type')" />
        <NSelect v-if="kind === 'attachment-file'" v-model:value="attachmentType" size="small" :options="attachmentOptions" :disabled="submitting"
          :aria-label="t('projects.picker_file_type')" />
      </div>
      <div v-if="kind === 'event' || kind === 'ledger'" class="picker-date-range">
        <LedgerDatePicker v-model="from" size="small" :label="t('projects.picker_from')" :placeholder="t('projects.picker_from')" :disabled="submitting" independent />
        <LedgerDatePicker v-model="to" size="small" :label="t('projects.picker_to')" :placeholder="t('projects.picker_to')" :disabled="submitting" independent />
      </div>
      <div ref="list" class="picker-list" tabindex="0" :aria-label="t('projects.picker_resources')">
        <p v-if="invalidRange" class="picker-state" role="status">{{ t('projects.picker_invalid_range') }}</p>
        <p v-else-if="searchFailed" class="picker-state" role="status">{{ t('projects.failed') }} <NButton text @click="search(failedAppend)">{{ t('home.retry') }}</NButton></p>
        <p v-else-if="searching && !shown.length" class="picker-state" role="status">{{ t('projects.load') }}</p>
        <p v-else-if="!shown.length && !cursor" class="picker-state">{{ t('projects.no_results') }}</p>
        <ul v-if="shown.length" class="picker-results">
          <li v-for="row in shown" :key="key(row)" class="picker-row" :class="{ 'is-selected': selected.has(key(row)) }" @click="toggle(row)">
            <NCheckbox :checked="selected.has(key(row))" :disabled="submitting" :aria-label="row.title"
              @click.stop @update:checked="toggle(row)" />
            <LedgerRecentTransactionRow v-if="row.transaction" class="picker-ledger" :transaction="row.transaction" :locale="locale === 'zh' ? 'zh-CN' : 'en'"
              :aria-label="row.title" :aria-pressed="selected.has(key(row))" :aria-disabled="submitting" @click.stop @activate="toggle(row)" />
            <button v-else type="button" class="picker-target" :title="row.title" :aria-label="row.title" :aria-pressed="selected.has(key(row))"
              :disabled="submitting" @click.stop="toggle(row)">
              <img v-if="emoji(row)" :src="emoji(row)" width="20" height="20" alt="">
              <NIcon v-else :component="rowIcon(row)" :size="20" aria-hidden="true" />
              <span class="picker-info"><span class="picker-name">{{ row.title }}</span><small v-if="meta(row)">{{ meta(row) }}</small></span>
            </button>
          </li>
        </ul>
        <NButton v-if="cursor && !invalidRange" text size="small" class="picker-more" :loading="searching" :disabled="submitting" @click="search(true)">{{ t('projects.more') }}</NButton>
      </div>
      <footer class="picker-footer">
        <div class="picker-footer-status">
          <span class="picker-selected" aria-live="polite">{{ t('projects.picker_selected', { count: selected.size }) }}</span>
          <small v-if="submitFailed" role="alert">{{ t('projects.picker_partial_failure') }}</small>
        </div>
        <NButton :disabled="submitting" @click="close">{{ t('projects.cancel') }}</NButton>
        <NButton type="primary" :loading="submitting" :disabled="!selected.size || submitting" @click="submit">{{ t('projects.picker_confirm') }}</NButton>
      </footer>
    </div>
  </NModal>
</template>

<style scoped>
.resource-picker { min-height: 0; flex: 1; display: flex; flex-direction: column; gap: 10px; }
.picker-types, .picker-search, .picker-date-range, .picker-footer { flex: none; display: flex; gap: 8px; align-items: center; }
.picker-types { flex-wrap: wrap; }
.picker-search > .n-input { flex: 1; min-width: 0; }
.picker-search > .n-select { width: 150px; flex: none; }
.picker-date-range > * { flex: 1; min-width: 0; }
.picker-list { min-height: 0; flex: 1; overflow: auto; scrollbar-width: none; overscroll-behavior: contain; }
.picker-list::-webkit-scrollbar { display: none; }
.picker-results { list-style: none; margin: 0; padding: 0; }
.picker-row { display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 46px; padding: 3px 7px; border-radius: 6px; cursor: pointer; }
.picker-row:hover, .picker-row.is-selected { background: color-mix(in srgb, var(--accent) 5%, transparent); }
.picker-ledger { flex: 1; min-width: 0; }
.picker-target { display: flex; align-items: center; gap: 9px; flex: 1; min-width: 0; min-height: 40px; border: 0; background: transparent; padding: 3px 0; color: var(--text); font: inherit; text-align: start; cursor: pointer; }
.picker-target > :is(.n-icon, img) { flex: none; }
.picker-info { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.picker-name, .picker-info small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.picker-info small, .picker-state, .picker-selected { color: var(--text-muted); font-size: .8rem; }
.picker-state { padding: 10px 4px; margin: 0; }
.picker-more { margin: 6px auto; display: flex; }
.picker-footer { padding-top: 8px; border-top: 1px solid var(--border); justify-content: end; }
.picker-footer-status { flex: 1; min-width: 0; display: grid; gap: 3px; }
.picker-footer-status small { color: var(--text-muted); }
</style>
