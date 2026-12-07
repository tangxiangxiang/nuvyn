<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NModal, NRadio, NRadioGroup } from 'naive-ui'
import { FileImport, Plus, X } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import { applyNoteImport, previewNoteImport } from '../../lib/noteImport'
import {
  NOTE_BUNDLE_UPLOAD_BYTES, NOTE_IMPORT_LIMITS, noteImportFilenameIssue,
  type NoteBundleIssue, type NoteImportPreview, type NoteImportResult, type NoteImportStrategy,
} from '../../../shared/noteImportProtocol'

const props = defineProps<{ show: boolean; folder: string }>()
const emit = defineEmits<{ close: []; afterLeave: []; complete: [result: NoteImportResult] }>()
const { t } = useI18n()
const input = ref<HTMLInputElement>()
const files = shallowRef<Array<{ id: number; file: File }>>([])
let nextId = 0
const strategy = ref<NoteImportStrategy>('keep-both')
const preview = shallowRef<NoteImportPreview | null>(null)
const checking = ref(false)
const submitting = ref(false)
const dragging = ref(false)
const error = ref('')
const bundleIssue = shallowRef<NoteBundleIssue>()
const outcomeUnknown = ref(false)
const selectionError = ref('')
let preflight: AbortController | undefined
let preflightTail = Promise.resolve()
let preflightSequence = 0
let dialogGeneration = 0
let disposed = false
let dragDepth = 0

const conflictCount = ref(0)
const editsLocked = computed(() => submitting.value || outcomeUnknown.value)
const isBundle = (file: File): boolean => /\.zip$/iu.test(file.name)
const choosingBundle = computed(() => files.value.length === 1 && isBundle(files.value[0]!.file))
const localIssues = computed(() => files.value.map(({ file }) => isBundle(file)
  ? (file.size > NOTE_BUNDLE_UPLOAD_BYTES ? 'bundle-too-large' : undefined)
  : noteImportFilenameIssue(file.name) ?? (file.size > NOTE_IMPORT_LIMITS.fileBytes ? 'too-large' : undefined)))
const warnings = computed(() => [...new Set(preview.value?.entries.flatMap(entry => entry.warnings) ?? [])])

function check(keepMessage = false) {
  const sequence = ++preflightSequence
  preview.value = null
  if (!keepMessage) {
    error.value = ''
    bundleIssue.value = undefined
  }
  checking.value = false
  if (!props.show || !files.value.length || localIssues.value.some(Boolean)) return
  const selectedFiles = files.value.map(item => item.file)
  const selectedStrategy = strategy.value
  const folder = props.folder
  checking.value = true

  // Selection can change faster than a multipart request settles. Let the
  // current request leave the server's upload slot before sending the latest.
  preflightTail = preflightTail.then(async () => {
    if (sequence !== preflightSequence || disposed || !props.show) return
    const controller = new AbortController()
    preflight = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)])
    try {
      const data = await previewNoteImport(folder, selectedFiles, selectedStrategy, signal)
      if (sequence === preflightSequence && !signal.aborted) {
        preview.value = data
        conflictCount.value = data.bundle ? Number(data.bundle.conflict) : data.entries.filter(entry => entry.conflict).length
      }
    } catch (cause) {
      if (sequence === preflightSequence && !controller.signal.aborted) {
        bundleIssue.value = readBundleIssue(cause)
        error.value = errorKey(cause, choosingBundle.value ? 'bundle-invalid' : 'preview-failed', bundleIssue.value)
      }
    } finally {
      if (sequence === preflightSequence) checking.value = false
      preflight = undefined
    }
  })
}

watch(files, () => {
  conflictCount.value = 0
  void check()
})
watch(strategy, () => void check())
watch(() => props.show, show => {
  dialogGeneration++
  if (show) return
  preflightSequence++
  preflight?.abort()
  files.value = []
  strategy.value = 'keep-both'
  preview.value = null
  error.value = ''
  bundleIssue.value = undefined
  outcomeUnknown.value = false
  selectionError.value = ''
  dragDepth = 0
  dragging.value = false
})
onBeforeUnmount(() => { disposed = true; preflight?.abort() })

function add(incoming: readonly File[]) {
  if (editsLocked.value) return
  const existing = files.value.map(item => item.file)
  const combined = [...existing, ...incoming]
  const bundleCount = combined.filter(isBundle).length
  if (bundleCount > 0 && combined.length !== 1) {
    selectionError.value = 'bundle-selection'
    return
  }
  if (!bundleCount && (combined.length > NOTE_IMPORT_LIMITS.files || combined.reduce((sum, file) => sum + file.size, 0) > NOTE_IMPORT_LIMITS.totalBytes)) {
    selectionError.value = 'resource-limit'
    return
  }
  selectionError.value = ''
  if (incoming.length) files.value = [...files.value, ...incoming.map(file => ({ id: ++nextId, file }))]
}

function selected(event: Event) {
  const element = event.target as HTMLInputElement
  add(Array.from(element.files ?? []))
  element.value = ''
}

function remove(id: number) {
  selectionError.value = ''
  files.value = files.value.filter(item => item.id !== id)
}

function containsFiles(event: DragEvent) {
  return event.dataTransfer?.types.includes('Files')
}
function dragEnter(event: DragEvent) {
  if (!containsFiles(event) || editsLocked.value) return
  dragDepth++
  dragging.value = true
}
function dragLeave() {
  dragDepth = Math.max(0, dragDepth - 1)
  dragging.value = dragDepth > 0
}
function dragOver(event: DragEvent) {
  if (event.dataTransfer) event.dataTransfer.dropEffect = editsLocked.value ? 'none' : 'copy'
}
function drop(event: DragEvent) {
  dragDepth = 0
  dragging.value = false
  if (editsLocked.value) return
  const transfer = event.dataTransfer
  if (Array.from(transfer?.items ?? []).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
    selectionError.value = 'unsupported-format'
    return
  }
  add(Array.from(transfer?.files ?? []))
}

function readBundleIssue(cause: unknown): NoteBundleIssue | undefined {
  if (!choosingBundle.value) return
  const failure = cause as { code?: unknown; body?: { details?: Partial<NoteBundleIssue> } } | null
  const issue = failure?.body?.details
  if (!issue) return
  const { kind, resource, attribute } = issue
  if (kind === 'integrity') {
    if (failure?.code !== 'bundle-integrity-failed') return
  } else if ((kind !== 'svg' && kind !== 'raster') || failure?.code !== 'invalid-bundle-image') return
  if (typeof resource !== 'string' || resource.length > 1024 || !/^(?:vault|boards)\//u.test(resource)
    || resource.split('/').some(segment => !segment || segment.startsWith('.'))
    || /[<>:\\\p{Cc}\p{Cf}]/u.test(resource)) return
  return {
    kind,
    resource,
    ...(kind === 'svg' && typeof attribute === 'string' && /^[a-zA-Z][a-zA-Z0-9-]{0,63}$/u.test(attribute)
      ? { attribute } : {}),
  }
}

function errorKey(cause: unknown, fallback: string, issue?: NoteBundleIssue): string {
  const code = (cause as { code?: unknown } | null)?.code
  switch (code) {
    case 'invalid-bundle-zip': return 'bundle-zip'
    case 'invalid-bundle-manifest': return 'bundle-manifest'
    case 'unsupported-bundle-version': return 'bundle-version'
    case 'bundle-integrity-failed': return 'bundle-integrity'
    case 'invalid-bundle-image': return issue?.kind === 'svg' ? 'bundle-svg' : 'bundle-image'
    case 'invalid-bundle-text': return 'bundle-text'
    case 'invalid-bundle-destination': return 'invalid-folder'
    case 'bundle-destination-collision': return 'bundle-conflict'
    case 'invalid-bundle-path':
    case 'invalid-bundle-dependencies':
    case 'unreferenced-bundle-resource':
    case 'unverifiable-bundle-rewrite':
    case 'ambiguous-bundle-navigation':
    case 'conflicting-bundle-resource-use': return 'bundle-invalid'
    case 'resource-limit': return choosingBundle.value ? 'bundle-too-large' : 'resource-limit'
  }
  return typeof code === 'string' && ['busy', 'stale', 'invalid-folder', 'recovery-required', 'write-failed', 'execution-limit'].includes(code)
    ? code : fallback
}
async function submit() {
  const plan = preview.value
  if (!plan?.token || checking.value || submitting.value) return
  const generation = dialogGeneration
  const folder = props.folder
  submitting.value = true
  error.value = ''
  bundleIssue.value = undefined
  try {
    const result = await applyNoteImport({ ...plan, token: plan.token }, files.value.map(item => item.file), AbortSignal.timeout(90_000))
    if (!disposed && props.show && generation === dialogGeneration && folder === props.folder) emit('complete', result)
  } catch (cause) {
    if (disposed || !props.show || generation !== dialogGeneration || folder !== props.folder) return
    bundleIssue.value = readBundleIssue(cause)
    const code = errorKey(cause, 'result-unknown', bundleIssue.value)
    outcomeUnknown.value = code === 'result-unknown' || (code === 'busy' && outcomeUnknown.value)
    error.value = outcomeUnknown.value ? 'result-unknown' : code
    if (code === 'stale') check(true)
    else if (choosingBundle.value && (code.startsWith('bundle-') || code === 'invalid-folder')) preview.value = null
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t(preview?.bundle?.projectFolder ? 'folder_bundle.import_title' : 'note_import.title')"
    class="note-import-dialog"
    content-class="note-import-scroll"
    :aria-label="t('note_import.title')"
    data-testid="note-import-dialog"
    :closable="!submitting"
    :mask-closable="!submitting"
    :close-on-esc="!submitting"
    @update:show="value => { if (!value && !submitting) emit('close') }"
    @after-leave="emit('afterLeave')"
  >
    <div class="note-import-form">
      <input ref="input" type="file" hidden multiple accept=".md,.MD,.zip,.ZIP" :disabled="editsLocked" @change="selected">
      <div
        class="note-import-files"
        :class="{ 'is-drop-target': dragging }"
        data-testid="note-import-drop"
        @dragenter.prevent="dragEnter"
        @dragleave.prevent="dragLeave"
        @dragover.prevent="dragOver"
        @drop.prevent="drop"
      >
        <button v-if="!files.length" type="button" class="note-import-empty" @click="input?.click()">
          <NIcon aria-hidden="true" size="25"><FileImport /></NIcon>
          <span>{{ t('note_import.choose') }}</span>
          <small>.md / .zip</small>
        </button>
        <template v-else>
          <ul class="note-import-list" :aria-label="t('note_import.files')">
            <li v-for="(item, index) in files" :key="item.id" class="note-import-file">
              <div class="note-import-file-label">
                <span class="note-import-name" :title="item.file.name">{{ item.file.name }}</span>
                <small v-if="localIssues[index] || preview?.entries[index]?.issue" class="note-import-error">
                  {{ t('note_import.' + (localIssues[index] || preview?.entries[index]?.issue)) }}
                </small>
                <small v-else-if="preview?.entries[index]?.conflict || (preview?.entries[index]?.path && preview.entries[index]?.path?.split('/').pop() + '.md' !== item.file.name)" class="note-import-path">
                  {{ preview?.entries[index]?.path ? preview.entries[index]?.path?.split('/').pop() + '.md' : t('note_import.skipped') }}
                </small>
              </div>
              <NButton
                size="small" quaternary :disabled="editsLocked"
                :aria-label="t('note_import.remove', { name: item.file.name })"
                @click="remove(item.id)"
              ><NIcon aria-hidden="true"><X /></NIcon></NButton>
            </li>
          </ul>
          <NButton v-if="!choosingBundle" size="small" text :disabled="editsLocked" @click="input?.click()">
            <template #icon><NIcon aria-hidden="true"><Plus /></NIcon></template>
            {{ t('note_import.add') }}
          </NButton>
        </template>
      </div>
      <div class="note-import-target">
        <span>{{ t('note_import.target') }}</span>
        <span :title="folder">{{ folder }}</span>
      </div>
      <div v-if="files.length" class="note-import-caption" aria-live="polite">
        <template v-if="checking">{{ t(choosingBundle ? 'note_import.bundle-checking' : 'note_import.checking') }}</template>
        <template v-else-if="preview?.bundle">
          <strong>{{ preview.bundle.title }}</strong><br>
          {{ t(preview.bundle.projectFolder ? 'folder_bundle.summary' : 'note_import.bundle-summary',
            { count: preview.bundle.documentCount, directories: Math.max(0, (preview.bundle.directoryCount ?? 0) - 1), resources: preview.bundle.resourceCount }) }}
          <template v-if="preview.bundle.projectFolder && !preview.bundle.skipped">
            <br><span :title="preview.bundle.projectFolder">{{ preview.bundle.projectFolder }}</span>
          </template>
          <template v-if="preview.bundle.externalImages || preview.bundle.missingNavigation">
            <br>{{ t('note_import.bundle-limits') }}
          </template>
          <template v-if="preview.bundle.degradedNavigation">
            <br>{{ t('note_import.bundle-navigation', { count: preview.bundle.degradedNavigation }) }}
          </template>
        </template>
        <template v-else>{{ t('note_import.selected', { count: files.length }) }}</template>
      </div>
      <section v-if="conflictCount" class="note-import-conflicts">
        <div>{{ t('note_import.conflicts', { count: conflictCount }) }}</div>
        <NRadioGroup v-model:value="strategy" :disabled="editsLocked" :aria-label="t('note_import.conflict_strategy')">
          <NRadio value="keep-both">{{ t('note_import.keep_both') }}</NRadio>
          <NRadio value="skip">{{ t(preview?.bundle || choosingBundle ? 'note_import.bundle-skip' : 'note_import.skip') }}</NRadio>
        </NRadioGroup>
        <div v-if="!preview?.bundle?.projectFolder" class="note-import-caption">{{ preview ? t('note_import.expected', { count: preview.createCount }) : t('note_import.checking') }}</div>
      </section>
      <ul v-if="warnings.length" class="note-import-warnings">
        <li v-for="warning in warnings" :key="warning">{{ t('note_import.' + warning) }}</li>
      </ul>
      <div v-if="selectionError || error" class="note-import-error" role="alert">
        {{ t('note_import.' + (selectionError || error)) }}
        <template v-if="!selectionError && bundleIssue">
          <div class="note-import-issue-path">{{ t('note_import.bundle-resource', { path: bundleIssue.resource }) }}</div>
          <div v-if="bundleIssue.attribute">{{ t('note_import.bundle-attribute', { attribute: bundleIssue.attribute }) }}</div>
        </template>
        <NButton v-if="error && !preview?.token && !checking && error !== 'recovery-required'" text size="small" @click="check()">
          {{ t('note_import.retry') }}
        </NButton>
      </div>
    </div>
    <template #footer>
      <div class="note-import-actions">
        <NButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</NButton>
        <NButton type="primary" :loading="submitting" :disabled="!preview?.token || checking || submitting || error === 'recovery-required'" @click="submit">
          {{ t('note_import.import') }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
:global(.note-import-dialog.n-card) {
  width: min(480px, calc(100vw - 28px));
  max-height: calc(100dvh - 28px);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
:global(.note-import-dialog .note-import-scroll) {
  min-height: 0;
  overflow: auto;
  scrollbar-width: none;
  overscroll-behavior: contain;
}
.note-import-form { display: grid; gap: 12px; }
.note-import-issue-path { overflow-wrap: anywhere; }
.note-import-files {
  min-width: 0;
  border: 1px dashed var(--vs-border, var(--n-border-color));
  border-radius: 8px;
  padding: 10px;
}
.note-import-files.is-drop-target { border-color: var(--vs-primary); background: var(--vs-hover); }
.note-import-empty {
  width: 100%;
  min-height: 108px;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.note-import-empty:hover { background: var(--vs-hover); }
.note-import-empty:focus-visible { outline: 2px solid var(--vs-primary); outline-offset: 1px; }
.note-import-empty small, .note-import-caption, .note-import-path, .note-import-warnings {
  color: var(--vs-text-2, var(--n-text-color));
  font-size: 12px;
}
.note-import-list { margin: 0 0 6px; padding: 0; max-height: min(28dvh, 208px); overflow: auto; scrollbar-width: none; }
.note-import-file, .note-import-target { min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.note-import-file { min-height: 32px; }
.note-import-file-label { min-width: 0; display: grid; }
.note-import-name, .note-import-path, .note-import-target > :last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note-import-target > :first-child { flex-shrink: 0; color: var(--vs-text-2, var(--n-text-color)); }
.note-import-conflicts { display: grid; gap: 5px; }
.note-import-conflicts :deep(.n-radio-group) { display: flex; flex-wrap: wrap; gap: 8px 14px; }
.note-import-error { color: var(--vs-danger, var(--n-text-color)); overflow-wrap: anywhere; }
.note-import-error > button { margin-inline-start: 6px; }
.note-import-warnings { margin: 0; padding-inline-start: 16px; }
.note-import-actions { display: flex; justify-content: flex-end; gap: 8px; }
</style>
