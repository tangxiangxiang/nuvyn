<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NEmpty, NInput, NModal, NSpin } from 'naive-ui'
import { useConfirm } from '../../composables/useConfirm'
import { useI18n } from '../../composables/useI18n'
import { useToast } from '../../composables/useToast'
import { formatAttachmentBytes as size } from '../../lib/attachmentFormat'
import { emptyAttachmentTrash, listAttachmentTrash, previewEmptyAttachmentTrash, purgeAttachment, restoreAttachment } from '../../lib/attachments-api'
import type { AttachmentTrashEmptyBatch, AttachmentTrashItem, AttachmentTrashPage, ManagedAttachment } from '../../../shared/attachmentProtocol'
import AttachmentImagePreview from './AttachmentImagePreview.vue'

const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()
const toast = useToast()
const { confirmCancellable } = useConfirm()
let cancelConfirm: (() => void) | undefined
let emptyPreviewController: AbortController | undefined
let disposed = false
const search = ref('')
const offset = ref(0)
const appliedSearch = ref('')
const page = ref<AttachmentTrashPage | null>(null)
const selectedId = ref('')
const loading = ref(false)
const failed = ref(false)
const restoring = ref(false)
const purging = ref(false)
const emptying = ref(false)
const busy = computed(() => restoring.value || purging.value || emptying.value)
let sequence = 0
let controller: AbortController | null = null
let searchTimer: ReturnType<typeof setTimeout> | undefined
const selected = computed(() => page.value?.items.find((item) => item.id === selectedId.value))

function previewItem(item: AttachmentTrashItem): ManagedAttachment {
  const key = item.kind === 'board-asset' ? { kind: 'asset', id: item.resourceId } as const : { kind: 'vault-file', path: item.path } as const
  return { key, source: item.kind === 'board-asset' ? 'board-asset' : 'vault-file', type: 'image',
    displayName: item.path.split('/').at(-1) ?? item.path, mimeType: item.mimeType, byteSize: item.byteSize,
    createdAt: null, modifiedAt: item.recycledAt, referenceStatus: 'unknown' }
}
function date(time: number): string { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(time) }
async function load(nextOffset = offset.value): Promise<void> {
  controller?.abort()
  const current = ++sequence
  controller = new AbortController()
  loading.value = true
  failed.value = false
  try {
    const term = search.value.trim()
    const result = await listAttachmentTrash(term, nextOffset, controller.signal)
    if (current !== sequence) return
    page.value = result
    appliedSearch.value = term
    offset.value = nextOffset
    if (!result.items.some((item) => item.id === selectedId.value)) selectedId.value = ''
  } catch { if (current === sequence) failed.value = true }
  finally { if (current === sequence) loading.value = false }
}
async function restore(): Promise<void> {
  const item = selected.value
  if (!item || busy.value || loading.value || item.state !== 'trashed') return
  restoring.value = true
  try {
    await restoreAttachment(item.id)
    toast.success(t('attachments.trash.restored'))
    await load(0)
    emit('changed')
  } catch { toast.error(t('attachments.trash.failed')); await load() }
  finally { restoring.value = false }
}
async function purge(): Promise<void> {
  const item = selected.value
  if (!item || busy.value || loading.value || item.state !== 'trashed') return
  purging.value = true
  try {
    const confirmation = confirmCancellable(t('attachments.trash.purge.confirm'),
      t('attachments.trash.purge.warning'), { confirmLabel: t('attachments.trash.purge'), destructive: true })
    cancelConfirm = confirmation.cancel
    const approved = await confirmation.promise
    cancelConfirm = undefined
    if (!approved || disposed || selected.value?.id !== item.id) return
    await purgeAttachment(item.id)
    if (disposed) return
    toast.success(t('attachments.trash.purged'))
    await load(0)
    emit('changed')
  } catch (cause) {
    if (disposed) return
    const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
    const key = code === 'ATTACHMENT_TRASH_IN_USE' ? 'attachments.trash.purge.in_use'
      : code === 'ATTACHMENT_TRASH_REFERENCES_UNVERIFIED' ? 'attachments.trash.purge.unverified'
        : code === 'ATTACHMENT_PURGE_PENDING' ? 'attachments.trash.purge.pending'
          : 'attachments.trash.purge.failed'
    toast.error(t(key))
    await load()
    emit('changed')
  } finally { purging.value = false }
}
async function emptyTrash(): Promise<void> {
  if (busy.value || loading.value || failed.value || !page.value?.overallTotal) return
  emptying.value = true
  const controller = new AbortController()
  emptyPreviewController = controller
  let result: AttachmentTrashEmptyBatch | undefined
  try {
    const plan = await previewEmptyAttachmentTrash(controller.signal)
    if (disposed) return
    if (!plan.readyCount) {
      toast.info(t('attachments.trash.empty.no_candidates'))
      await load(0)
      return
    }
    const confirmation = confirmCancellable(t('attachments.trash.empty.confirm'),
      [t('attachments.trash.empty.scope', { count: plan.count, ready: plan.readyCount }), t('attachments.trash.purge.warning')].join('\n'), {
        confirmLabel: t('attachments.trash.empty.action'), destructive: true,
      })
    cancelConfirm = confirmation.cancel
    const approved = await confirmation.promise
    cancelConfirm = undefined
    if (!approved || disposed) return
    let batch = 0
    let remaining = plan.count
    while (!controller.signal.aborted) {
      const next = await emptyAttachmentTrash(plan.token, batch, controller.signal)
      if (disposed) return
      if (!Number.isSafeInteger(next.remaining) || next.remaining < 0 || next.remaining > remaining
        || (next.nextBatch !== null && (next.nextBatch !== batch + 1 || next.remaining === 0 || next.remaining >= remaining))) {
        throw new Error('Invalid recycle bin batch receipt')
      }
      result = next
      remaining = next.remaining
      if (next.nextBatch === null) break
      batch = next.nextBatch
    }
    if (!result || disposed) return
    selectedId.value = ''
    const { nextBatch: _nextBatch, ...counts } = result
    const kept = counts.retained + counts.skipped + counts.failed + counts.pending
    if (counts.remaining > 0) toast.info(t('attachments.trash.empty.stopped', counts))
    else if (kept) toast.info(t('attachments.trash.empty.partial', counts))
    else toast.success(t('attachments.trash.empty.deleted', { count: result.deleted }))
    await load(0)
    emit('changed')
  } catch (cause) {
    if (disposed) return
    const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
    if (result) {
      const { nextBatch: _nextBatch, ...counts } = result
      toast.error(t('attachments.trash.empty.interrupted', counts))
    } else toast.error(t(code === 'ATTACHMENT_TRASH_STALE' ? 'attachments.trash.empty.stale' : 'attachments.trash.empty.failed'))
    await load(0)
    emit('changed')
  } finally { emptyPreviewController = undefined; emptying.value = false }
}

watch(search, () => {
  sequence += 1
  controller?.abort()
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { void load(0) }, 180)
})
onMounted(() => { void load() })
onBeforeUnmount(() => {
  disposed = true
  cancelConfirm?.()
  emptyPreviewController?.abort()
  sequence += 1
  controller?.abort()
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<template>
  <section class="attachment-trash" :aria-label="t('attachments.trash.title')">
    <div class="trash-toolbar">
      <NInput v-model:value="search" clearable :placeholder="t('attachments.search')" :aria-label="t('attachments.search')" />
      <NButton size="medium" quaternary type="error" :loading="emptying"
        :disabled="busy || loading || failed || !page?.overallTotal" @click="emptyTrash">{{ t('attachments.trash.empty.action') }}</NButton>
    </div>
    <div v-if="loading" role="status"><NSpin size="small" /></div>
    <div v-if="failed" role="alert">{{ t('attachments.trash.failed') }} <NButton size="small" @click="load()">{{ t('attachments.retry') }}</NButton></div>
    <div v-if="page && !failed" class="trash-content">
      <NEmpty v-if="!loading && page.total === 0" class="trash-empty" :description="t('attachments.trash.empty')" />
      <div v-else class="trash-list" role="list">
        <button v-for="item in page.items" :key="item.id" type="button" role="listitem" :aria-pressed="selectedId === item.id" :disabled="loading || busy" @click="selectedId = item.id">
          <strong :title="item.path">{{ item.path.split('/').at(-1) }}</strong><small>{{ date(item.recycledAt) }} · {{ size(item.byteSize) }}</small>
        </button>
      </div>
      <NModal :show="Boolean(selected)" preset="card" :z-index="10000" class="attachment-library-overlay" :title="selected?.path.split('/').at(-1)"
        style="width: min(680px, calc(100vw - 24px))" :closable="!busy" :mask-closable="!busy" :close-on-esc="!busy"
        @update:show="(open) => { if (!open && !busy) selectedId = '' }">
        <div v-if="selected" class="trash-detail">
        <AttachmentImagePreview :item="previewItem(selected)" />
        <p class="trash-path">{{ selected.path }}</p>
        <p>{{ t('attachments.trash.date') }}: {{ date(selected.recycledAt) }}</p>
        <p>{{ size(selected.byteSize) }}</p>
        <p v-if="selected.state !== 'trashed'">{{ t('attachments.trash.pending') }}</p>
        <div class="trash-actions">
          <NButton size="small" :loading="restoring" :disabled="loading || busy || selected.state !== 'trashed'" @click="restore">{{ t('attachments.trash.restore') }}</NButton>
          <NButton size="small" quaternary type="error" :loading="purging" :disabled="loading || busy || selected.state !== 'trashed'" @click="purge">{{ t('attachments.trash.purge') }}</NButton>
        </div>
        </div>
      </NModal>
    </div>
    <footer v-if="page && !failed" class="attachment-pagination">
      <span>
        {{ page.offset > 0 || page.total > page.limit
          ? t('attachments.range', { start: page.total ? page.offset + 1 : 0, end: Math.min(page.total, page.offset + page.limit), total: page.total })
          : t(page.total === 1 ? 'attachments.library.count_one' : 'attachments.library.count', { count: page.total }) }}
        <template v-if="!appliedSearch && !search.trim()">· {{ size(page.knownBytes) }}</template>
      </span>
      <div v-if="page.offset > 0 || page.total > page.limit">
        <NButton size="tiny" quaternary :disabled="offset === 0 || loading || busy" @click="load(Math.max(0, offset - page.limit))">{{ t('attachments.previous') }}</NButton>
        <NButton size="tiny" quaternary :disabled="offset + page.limit >= page.total || loading || busy" @click="load(offset + page.limit)">{{ t('attachments.next') }}</NButton>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.attachment-trash { display: flex; flex: 1; min-width: 0; min-height: 0; flex-direction: column; }
.trash-toolbar { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; margin-bottom: 16px; }
.trash-toolbar > :last-child { justify-self: end; }
.trash-content { display: flex; min-height: 0; flex: 1; flex-direction: column; gap: 12px; }
.trash-empty { margin: auto; }
.trash-list { overflow: auto; scrollbar-width: none; }
.trash-list, .trash-detail { min-width: 0; }
.trash-list button { display: flex; flex-direction: column; gap: 6px; width: 100%; padding: 12px; text-align: start; background: transparent; color: var(--settings-text); border: 0; border-bottom: 1px solid var(--settings-border); cursor: pointer; }
.trash-list button[aria-pressed="true"] { background: var(--settings-card); }
.trash-list strong, .trash-path { overflow-wrap: anywhere; }
.trash-list small { color: var(--settings-muted); }
.trash-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.attachment-pagination { margin-top: auto; flex-shrink: 0; }
@media (max-width: 900px) {
  .trash-list { overflow: visible; }
}

</style>
