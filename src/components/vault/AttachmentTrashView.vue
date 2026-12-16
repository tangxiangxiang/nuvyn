<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NEmpty, NInput, NModal, NSpin } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { useToast } from '../../composables/useToast'
import { formatAttachmentBytes as size } from '../../lib/attachmentFormat'
import { listAttachmentTrash, restoreAttachment } from '../../lib/attachments-api'
import type { AttachmentTrashItem, AttachmentTrashPage, ManagedAttachment } from '../../../shared/attachmentProtocol'
import AttachmentImagePreview from './AttachmentImagePreview.vue'

const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()
const toast = useToast()
const search = ref('')
const offset = ref(0)
const appliedSearch = ref('')
const page = ref<AttachmentTrashPage | null>(null)
const selectedId = ref('')
const loading = ref(false)
const failed = ref(false)
const busy = ref(false)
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
  busy.value = true
  try {
    await restoreAttachment(item.id)
    toast.success(t('attachments.trash.restored'))
    await load(0)
    emit('changed')
  } catch { toast.error(t('attachments.trash.failed')); await load() }
  finally { busy.value = false }
}
watch(search, () => {
  sequence += 1
  controller?.abort()
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { void load(0) }, 180)
})
onMounted(() => { void load() })
onBeforeUnmount(() => { sequence += 1; controller?.abort(); if (searchTimer) clearTimeout(searchTimer) })
</script>

<template>
  <section class="attachment-trash" :aria-label="t('attachments.trash.title')">
    <NInput v-model:value="search" clearable :placeholder="t('attachments.search')" :aria-label="t('attachments.search')" />
    <div v-if="loading" role="status"><NSpin size="small" /></div>
    <div v-if="failed" role="alert">{{ t('attachments.trash.failed') }} <NButton size="small" @click="load()">{{ t('attachments.retry') }}</NButton></div>
    <NEmpty v-else-if="page?.total === 0" :description="t('attachments.trash.empty')" />
    <div v-if="page && !failed" class="trash-content">
      <div class="trash-list" role="list">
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
        <NButton size="small" :loading="busy" :disabled="loading || busy || selected.state !== 'trashed'" @click="restore">{{ t('attachments.trash.restore') }}</NButton>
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
.attachment-trash { display: flex; flex: 1; min-width: 0; min-height: 0; flex-direction: column; gap: 10px; }
.trash-content { display: flex; min-height: 0; flex: 1; flex-direction: column; gap: 12px; }
.trash-list { overflow: auto; scrollbar-width: none; }
.trash-list, .trash-detail { min-width: 0; }
.trash-list button { display: flex; flex-direction: column; gap: 6px; width: 100%; padding: 12px; text-align: start; background: transparent; color: var(--settings-text); border: 0; border-bottom: 1px solid var(--settings-border); cursor: pointer; }
.trash-list button[aria-pressed="true"] { background: var(--settings-card); }
.trash-list strong, .trash-path { overflow-wrap: anywhere; }
.trash-list small { color: var(--settings-muted); }
.attachment-pagination { margin-top: auto; flex-shrink: 0; }
@media (max-width: 900px) {
  .trash-list { overflow: visible; }
}

</style>
