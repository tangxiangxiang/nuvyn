<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NEmpty, NIcon, NInput, NModal, NSelect, NSpin } from 'naive-ui'
import { ArrowLeft, File, Photo, Shape, Copy, Upload } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import { useToast } from '../../composables/useToast'
import AttachmentTrashView from './AttachmentTrashView.vue'
import { copyTextToClipboard } from './workspaceTabActions'
import {
  listAttachmentAudit,
  listAttachmentTrash,
  listAttachments,
  previewAttachmentCleanup,
  queryAttachmentReferences,
  refreshAttachmentIndex,
  refreshAttachmentReferences,
} from '../../lib/attachments-api'
import { fetchAttachmentPreview, isCanonicalVaultImagePath } from '../../lib/attachmentPreview'
import AttachmentLibraryItems from './AttachmentLibraryItems.vue'
import { canRecycleAttachment as canRecycle, useAttachmentCleanup } from './useAttachmentCleanup'
import { useAttachmentSelection } from './useAttachmentSelection'
import { markdownImageReference, uploadNoteImage } from '../../lib/noteImages'
import AttachmentImagePreview from './AttachmentImagePreview.vue'
import type {
  AttachmentAuditEntry,
  AttachmentCleanupPreview,
  AttachmentIndexStatus,
  AttachmentListQuery,
  AttachmentPage,
  AttachmentReferenceStatus,
  AttachmentReferencePage,
  AttachmentReference,
  AttachmentResourceType,
  AttachmentWorkspace,
  AttachmentSort,
  ManagedAttachment,
} from '../../../shared/attachmentProtocol'

const emit = defineEmits<{
  back: []
  navigateReference: [reference: AttachmentReference, destination: 'owner' | 'source']
}>()
const { t } = useI18n()
const toast = useToast()
const trashVisible = ref(false)
const trashBytes = ref<number | null>(null)
const { busy: quarantineBusy, checking: checkingCleanup, error: cleanupError, result: cleanupPreview, recycle: requestRecycle } = useAttachmentCleanup(async (count) => {
  if (count) {
    selectedKey.value = ''
    clearSelection()
    offset.value = 0
  }
  await loadPage()
  if (maintenance.value) void loadAudit()
})
let disposed = false
const page = ref<AttachmentPage | null>(null)
const loading = ref(false)
const refreshing = ref(false)
const loadError = ref<'query' | 'after-refresh' | null>(null)
const refreshError = ref(false)
const referenceRefreshError = ref(false)
const references = ref<AttachmentReferencePage | null>(null)
const referencesLoading = ref(false)
const referencesError = ref(false)
const riskPreview = ref<AttachmentCleanupPreview | null>(null)
const previewLoading = ref(false)
const previewError = ref(false)
const pageQueryKey = ref<string | null>(null)
const search = ref('')
const typeFilter = ref<AttachmentResourceType | 'all'>('all')
const workspace = ref<AttachmentWorkspace | 'all'>('all')
const sort = ref<AttachmentSort>('name')
const grid = ref(true)
const maintenance = ref(false)
const filtersOpen = ref(false)
const detailsOpen = ref(false)
const referencesOpen = ref(false)
const { selecting, selectedKeys, clear: clearSelection, toggle: toggleSelection, selectPage: selectAll } = useAttachmentSelection()
const pageKeys = computed(() => (page.value?.items ?? []).map(resourceKey))
const checkedItems = computed(() => (page.value?.items ?? []).filter(item => selectedKeys.value.has(resourceKey(item))))
let pageController: AbortController | undefined
let downloadController: AbortController | undefined
const downloadBusy = ref(false)
const previewDialog = computed(() => Boolean(selected.value) && !trashVisible.value)
const recyclable = computed(() => checkedItems.value.filter(canRecycle))
const previewItems = computed(() => (page.value?.items ?? []).filter(item => item.type === 'image' || item.type === 'material'))
const previewIndex = computed(() => previewItems.value.findIndex(item => resourceKey(item) === selectedKey.value))
const canCopyReference = computed(() => selected.value?.key.kind === 'vault-file' && selected.value.type === 'image' && isCanonicalVaultImagePath(selected.value.key.path))

function openItem(item: ManagedAttachment, event: MouseEvent): void {
  if (selecting.value || event.ctrlKey || event.metaKey || event.shiftKey) toggleSelection(resourceKey(item), pageKeys.value, event.shiftKey)
  else selectedKey.value = resourceKey(item)
}

function exitSelection(event: KeyboardEvent): void {
  if (!selecting.value || previewDialog.value || quarantineBusy.value) return
  event.preventDefault()
  event.stopPropagation()
  clearSelection()
}

function stepPreview(direction: -1 | 1): void {
  if (quarantineBusy.value) return
  const next = previewItems.value[previewIndex.value + direction]
  if (previewIndex.value >= 0 && next) selectedKey.value = resourceKey(next)
}

function previewKey(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || event.target instanceof HTMLElement && event.target.matches('input, textarea, select, [contenteditable]')) return
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    stepPreview(event.key === 'ArrowLeft' ? -1 : 1)
  }
}

async function copyReference(): Promise<void> {
  const item = selected.value
  if (!canCopyReference.value || item?.key.kind !== 'vault-file') return
  const copied = await copyTextToClipboard(markdownImageReference(displayName(item), `@/${item.key.path}`))
  toast[copied ? 'success' : 'error'](t(copied ? 'attachments.copied' : 'attachments.copy_failed'))
}

async function downloadImage(): Promise<void> {
  const item = selected.value
  if (!item || downloadBusy.value) return
  const controller = new AbortController()
  downloadController = controller
  downloadBusy.value = true
  try {
    const blob = await fetchAttachmentPreview(item, controller.signal)
    if (disposed || controller.signal.aborted) return
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = displayName(item)
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1_000)
  } catch {
    if (!disposed && !controller.signal.aborted) toast.error(t('attachments.preview.failed'))
  } finally {
    if (downloadController === controller) downloadBusy.value = false
  }
}
const referenceFilter = ref<AttachmentReferenceStatus | 'all'>('all')
const offset = ref(0)
const selectedKey = ref('')
const pageSize = 30
let loadSequence = 0
let referenceSequence = 0
let previewSequence = 0
let referenceController: AbortController | null = null
let previewController: AbortController | null = null
let searchTimer: ReturnType<typeof setTimeout> | undefined
const uploadInput = ref<HTMLInputElement | null>(null)
const uploadBusy = ref(false)
const auditEntries = ref<AttachmentAuditEntry[]>([])
const auditLoading = ref(false)
const auditFailed = ref(false)

async function loadTrashStorage(): Promise<void> {
  try {
    const result = await listAttachmentTrash()
    if (!disposed) trashBytes.value = result.knownBytes
  } catch { if (!disposed) trashBytes.value = null }
}

async function recycle(items: ManagedAttachment[]): Promise<void> {
  if (isPageQueryStale.value || loadError.value || refreshing.value || previewLoading.value) return
  await requestRecycle(items)
}

function onTrashChanged(): void { void loadPage(); if (maintenance.value) void loadAudit() }

const currentQueryKey = computed(() => JSON.stringify(query()))
const isPageQueryStale = computed(() => Boolean(page.value && pageQueryKey.value !== currentQueryKey.value))
const selected = computed(() => page.value?.items.find((item) => resourceKey(item) === selectedKey.value) ?? null)
const hasSourceFailure = computed(() => Object.values(page.value?.indexStatus.sources ?? {}).some((source) => source.state === 'failed'))
const allSourcesFailed = computed(() => Object.values(page.value?.indexStatus.sources ?? {}).every((source) => source.state === 'failed'))
const isInitialFailure = computed(() => loadError.value !== null && !page.value)
const hasNextPage = computed(() => Boolean(page.value && page.value.offset + page.value.limit < page.value.total))
const rangeStart = computed(() => page.value?.total ? page.value.offset + 1 : 0)
const rangeEnd = computed(() => Math.min((page.value?.offset ?? 0) + (page.value?.limit ?? pageSize), page.value?.total ?? 0))

function markReferencesStale(): void {
  if (!references.value) return
  references.value = {
    ...references.value,
    currentFinding: 'unknown',
    stale: true,
    coverage: {
      ...references.value.coverage,
      currentNotes: 'unknown',
      boardReferences: 'unknown',
    },
  }
}

function resourceKey(item: ManagedAttachment): string {
  switch (item.key.kind) {
    case 'asset': return `asset:${item.key.id}`
    case 'vault-file': return `vault-file:${item.key.path}`
    case 'board-material': return `board-material:${item.key.id}`
  }
}

function resourceIdentity(item: ManagedAttachment): string {
  return item.key.kind === 'vault-file' ? item.key.path : item.key.id
}

function displayName(item: ManagedAttachment): string {
  return item.displayName || t(`attachments.library.unnamed.${item.type}`)
}

function resourceIcon(item: ManagedAttachment) {
  if (item.type === 'image') return Photo
  if (item.type === 'material') return Shape
  return File
}

function formatBytes(value: number | null): string {
  if (value === null) return t('attachments.size_unknown')
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: size >= 10 ? 1 : 2 }).format(size)} ${units[index]}`
}

function formatDate(value: number | null): string {
  if (value === null) return t('attachments.not_available')
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(value)
}

function selectedSourceLabel(item: ManagedAttachment): string {
  return t(`attachments.source.${item.source}`)
}

function sourceLabel(item: ManagedAttachment): string {
  return selectedSourceLabel(item)
}

function typeLabel(item: ManagedAttachment): string {
  return t(`attachments.type.${item.type}`)
}

function referenceLabel(status: AttachmentReferenceStatus): string {
  return t(`attachments.reference.${status}`)
}

function indexStatusLabel(status: AttachmentIndexStatus | undefined): string {
  if (!status?.ready) return t('attachments.index_not_ready')
  if (status.refreshing) return t('attachments.refreshing')
  return status.complete ? t('attachments.index_complete') : t('attachments.index_partial')
}

function query(): AttachmentListQuery {
  return {
    search: search.value.trim() || undefined,
    type: typeFilter.value === 'all' ? undefined : typeFilter.value,
    workspace: workspace.value === 'all' ? undefined : workspace.value,
    sort: sort.value === 'name' ? undefined : sort.value,
    referenceStatus: referenceFilter.value === 'all' ? undefined : referenceFilter.value,
    offset: offset.value,
    limit: pageSize,
  }
}

async function loadPage(failureContext: 'query' | 'after-refresh' = 'query'): Promise<boolean> {
  pageController?.abort()
  const controller = new AbortController()
  pageController = controller
  const current = ++loadSequence
  const requestedQuery = query()
  loading.value = true
  loadError.value = null
  try {
    const next = await listAttachments(requestedQuery, controller.signal)
    if (current !== loadSequence) return false
    page.value = next
    pageQueryKey.value = JSON.stringify(requestedQuery)
    if (selectedKey.value && !next.items.some((item) => resourceKey(item) === selectedKey.value)) {
      selectedKey.value = ''
    }
    return true
  } catch {
    if (current === loadSequence) loadError.value = failureContext
    return false
  } finally {
    if (current === loadSequence) loading.value = false
  }
}

async function loadAudit(): Promise<void> {
  auditLoading.value = true
  auditFailed.value = false
  try {
    auditEntries.value = await listAttachmentAudit(20)
  } catch {
    auditFailed.value = true
  } finally {
    auditLoading.value = false
  }
}

async function refresh(): Promise<void> {
  if (refreshing.value) return
  refreshing.value = true
  refreshError.value = false
  referenceRefreshError.value = false
  markReferencesStale()
  const [catalogResult, referenceResult] = await Promise.allSettled([
    refreshAttachmentIndex(),
    refreshAttachmentReferences(),
  ])
  if (catalogResult.status === 'rejected') refreshError.value = true
  if (referenceResult.status === 'rejected') {
    referenceRefreshError.value = true
    markReferencesStale()
  }
  if (catalogResult.status === 'fulfilled') await loadPage('after-refresh')
  if (referenceResult.status === 'fulfilled') {
    references.value = null
    if (selected.value) void loadReferences(selected.value)
  }
  refreshing.value = false
}

function loadReferences(item: ManagedAttachment, offset = 0): void {
  referenceController?.abort()
  const controller = new AbortController()
  referenceController = controller
  const sequence = ++referenceSequence
  referencesLoading.value = true
  referencesError.value = false
  riskPreview.value = null
  previewError.value = false
  void queryAttachmentReferences(item.key, { offset, limit: 30, signal: controller.signal }).then((result) => {
    if (sequence !== referenceSequence || controller.signal.aborted) return
    references.value = offset === 0 || !references.value
      ? result
      : { ...result, references: [...references.value.references, ...result.references] }

  }).catch(() => {
    if (sequence === referenceSequence && !controller.signal.aborted) {
      referencesError.value = true
      markReferencesStale()
    }
  }).finally(() => {
    if (sequence === referenceSequence) referencesLoading.value = false
  })
}

function loadMoreReferences(): void {
  if (!selected.value || !references.value?.nextOffset || referencesLoading.value) return
  loadReferences(selected.value, references.value.nextOffset)
}

function retryReferences(): void {
  if (selected.value && referencesOpen.value) loadReferences(selected.value)
}

function runRiskPreview(): void {
  if (!selected.value) return
  previewController?.abort()
  const controller = new AbortController()
  previewController = controller
  const sequence = ++previewSequence
  previewLoading.value = true
  previewError.value = false
  riskPreview.value = null
  void previewAttachmentCleanup(selected.value.key, controller.signal).then((result) => {
    if (sequence === previewSequence && !controller.signal.aborted) riskPreview.value = result
  }).catch(() => {
    if (sequence === previewSequence && !controller.signal.aborted) previewError.value = true
  }).finally(() => {
    if (sequence === previewSequence) previewLoading.value = false
  })
}

function referenceKindLabel(reference: AttachmentReference): string {
  return t(`attachments.reference_kind.${reference.kind}`)
}

function referenceOwnerLabel(reference: AttachmentReference): string {
  return t(reference.owner.kind === 'note' ? 'attachments.owner.note' : 'attachments.owner.board')
}

function referenceViaLabel(reference: AttachmentReference): string {
  const via = reference.via?.map((item) => item.title || item.id).filter(Boolean) ?? []
  return via.length ? t('attachments.reference_via', { path: via.join(' → ') }) : ''
}

function referenceSourceLabel(reference: AttachmentReference): string {
  if (reference.owner.kind !== 'note' || !reference.navigable || !reference.sourcePath) return ''
  const sourcePath = reference.sourcePath.replace(/\.md$/iu, '')
  if (sourcePath === reference.owner.id.replace(/\.md$/iu, '')) return ''
  const source = reference.via?.find((item) => item.kind === 'include'
    && item.id.replace(/\.md$/iu, '') === sourcePath)
  if (!source) return ''
  const sourceTitle = source.title
  return sourceTitle || sourcePath.split('/').at(-1) || sourcePath
}

function riskLevelLabel(preview: AttachmentCleanupPreview): string {
  return t(`attachments.risk.${preview.riskLevel}`)
}

function riskReasonLabel(reason: AttachmentCleanupPreview['riskReasons'][number]): string {
  return t(`attachments.risk_reason.${reason}`)
}

function scheduleFilterLoad(): void {
  offset.value = 0
  clearSelection()
  selectedKey.value = ''
  pageController?.abort()
  // Invalidate an in-flight response as soon as the controls change, rather
  // than letting it briefly masquerade as the result for the new filters.
  loadSequence += 1
  loading.value = false
  loadError.value = null
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { void loadPage() }, 180)
}

function selectPage(nextOffset: number): void {
  clearSelection()
  selectedKey.value = ''
  offset.value = Math.max(0, nextOffset)
  void loadPage()
}

async function copyIdentity(): Promise<void> {
  if (!selected.value) return
  const copied = await copyTextToClipboard(selected.value.key.kind === 'vault-file'
    ? selected.value.key.path
    : selected.value.key.id)
  toast[copied ? 'success' : 'error'](t(copied ? 'attachments.copied' : 'attachments.copy_failed'))
}

async function uploadToNoteLibrary(event: Event): Promise<void> {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || uploadBusy.value) return
  uploadBusy.value = true
  try {
    await uploadNoteImage(file, undefined, { operation: 'attachment-manager-upload' })
    toast.success(t('attachments.upload_success'))
    await refresh()
    if (selected.value && referencesOpen.value) loadReferences(selected.value)
    if (maintenance.value) await loadAudit()
  } catch {
    toast.error(t('attachments.upload_failed'))
  } finally {
    uploadBusy.value = false
  }
}

const typeOptions = computed(() => [
  { label: t('attachments.filter.all_types'), value: 'all' },
  { label: t('attachments.type.image'), value: 'image' },
  { label: t('attachments.type.file'), value: 'file' },
  { label: t('attachments.type.material'), value: 'material' },
])
const sortOptions = computed(() => (['name', 'created', 'modified', 'size'] as const)
  .map(value => ({ value, label: t(`attachments.library.sort.${value}`) })))
const referenceOptions = computed(() => [
  { label: t('attachments.filter.all_reference_states'), value: 'all' },
  { label: t('attachments.reference.referenced'), value: 'referenced' },
  { label: t('attachments.reference.unreferenced'), value: 'unreferenced' },
  { label: t('attachments.reference.unknown'), value: 'unknown' },
])

watch([search, typeFilter, workspace, sort, referenceFilter], scheduleFilterLoad)
watch(maintenance, (open) => { if (open) { void loadAudit(); void loadTrashStorage() } })
watch(referencesOpen, (open) => { if (open && selected.value && !references.value) loadReferences(selected.value) })
watch(trashVisible, () => { selectedKey.value = ''; clearSelection(); maintenance.value = false })
watch(selectedKey, (key) => {
  referenceController?.abort()
  previewController?.abort()
  references.value = null
  riskPreview.value = null
  referencesError.value = false
  previewError.value = false
  cleanupError.value = false
  cleanupPreview.value = null
  detailsOpen.value = false
  referencesOpen.value = false
  downloadController?.abort()
  if (!key) return
})
onMounted(() => { void loadPage() })
onBeforeUnmount(() => {
  disposed = true
  pageController?.abort()
  downloadController?.abort()
  loadSequence += 1
  referenceSequence += 1
  previewSequence += 1
  referenceController?.abort()
  previewController?.abort()
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<template>
  <section class="settings-section attachment-manager" aria-labelledby="attachment-manager-title" :aria-busy="loading || refreshing || isPageQueryStale" @keydown.esc="exitSelection">
    <header class="settings-section-header attachment-manager-header">
      <div class="attachment-manager-heading">
        <NButton attr-type="button" size="small" quaternary class="attachment-back" @click="emit('back')">
          <template #icon><NIcon aria-hidden="true"><ArrowLeft /></NIcon></template>
          {{ t('attachments.back_to_settings') }}
        </NButton>
        <div class="attachment-title-row">
          <h3 id="attachment-manager-title">{{ t('attachments.title') }}</h3>
          <NButton size="tiny" quaternary :disabled="quarantineBusy" @click="trashVisible = !trashVisible">{{ t(trashVisible ? 'attachments.trash.active' : 'attachments.trash.title') }}</NButton>
        </div>
      </div>
      <NButton attr-type="button" size="medium" v-if="!trashVisible" class="btn attachment-upload" :loading="uploadBusy" :disabled="uploadBusy" @click="uploadInput?.click()">
        <template #icon><NIcon aria-hidden="true"><Upload /></NIcon></template>
        {{ t('attachments.upload') }}
      </NButton>
      <input ref="uploadInput" class="attachment-upload-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml,.svg" @change="uploadToNoteLibrary">
    </header>

    <AttachmentTrashView v-if="trashVisible" @changed="onTrashChanged" @storage="trashBytes = $event" />

    <template v-else>

    <nav class="attachment-workspaces" :aria-label="t('attachments.library.workspace')">
      <NButton v-for="option in (['all', 'note', 'board'] as const)" :key="option" size="small"
        quaternary :aria-pressed="workspace === option" :disabled="quarantineBusy" @click="workspace = option">
        {{ t(`attachments.library.${option}`) }}
      </NButton>
      <span :title="t('attachments.library.diary_restricted')"><NButton size="small" quaternary disabled>Diary</NButton></span>
    </nav>
    <div class="attachment-toolbar" role="search">
      <NInput v-model:value="search" clearable maxlength="200" :disabled="quarantineBusy" :placeholder="t('attachments.search_placeholder')" :aria-label="t('attachments.search')" />
      <NSelect v-model:value="sort" :options="sortOptions" :disabled="quarantineBusy" :to="false" :aria-label="t('attachments.library.sort')" />
      <NButton size="small" quaternary :aria-expanded="filtersOpen" @click="filtersOpen = !filtersOpen">{{ t('attachments.library.filters') }}</NButton>
      <NButton size="small" quaternary @click="grid = !grid">{{ t(grid ? 'attachments.library.list' : 'attachments.library.grid') }}</NButton>
      <NButton size="small" quaternary :aria-pressed="selecting" :disabled="quarantineBusy" @click="selecting ? clearSelection() : selecting = true">{{ t('attachments.library.select') }}</NButton>
    </div>
    <div v-if="filtersOpen" class="attachment-toolbar">
      <NSelect v-model:value="typeFilter" :options="typeOptions" :disabled="quarantineBusy" :to="false" :aria-label="t('attachments.filter.type')" />
      <NSelect v-model:value="referenceFilter" :options="referenceOptions" :disabled="quarantineBusy" :to="false" :aria-label="t('attachments.filter.reference')" />
    </div>
    <div v-if="checkedItems.length" class="attachment-batch" role="status">
      <span>{{ t('attachments.library.selected', { count: checkedItems.length }) }}</span>
      <NButton size="small" quaternary :disabled="quarantineBusy" @click="selectAll(pageKeys)">{{ t('attachments.library.select_page') }}</NButton>
      <NButton v-if="recyclable.length" class="attachment-recycle" size="small" quaternary :loading="quarantineBusy" @click="recycle(checkedItems)">{{ t('attachments.trash.quarantine') }}</NButton>
      <NButton size="small" quaternary :disabled="quarantineBusy" @click="clearSelection">{{ t('attachments.library.deselect') }}</NButton>
    </div>
    <NButton v-else-if="selecting && pageKeys.length" size="small" quaternary class="attachment-select-page" @click="selectAll(pageKeys)">{{ t('attachments.library.select_page') }}</NButton>

    <div v-if="!isPageQueryStale && page?.noteLinksComplete === false" class="attachment-warning" role="status">
      {{ t('attachments.library.note_links_partial') }}
    </div>
    <div v-if="hasSourceFailure" class="attachment-warning" role="status">
      {{ t('attachments.partial_warning') }}
      <span v-for="source in ['board-asset', 'vault-file', 'board-material'] as const" :key="source">
        <template v-if="page?.indexStatus.sources[source].state === 'failed'">{{ t(`attachments.source.${source}`) }}</template>
      </span>
    </div>

    <div v-if="refreshError" class="attachment-request-message is-error" role="alert">
      <span>{{ t('attachments.refresh_failed') }}</span>
      <NButton attr-type="button" size="small" class="btn" :loading="refreshing" @click="refresh">{{ t('attachments.retry') }}</NButton>
    </div>
    <div v-if="referenceRefreshError" class="attachment-request-message is-error" role="alert">
      <span>{{ t('attachments.reference_refresh_failed') }}</span>
      <NButton attr-type="button" size="small" class="btn" :loading="refreshing" @click="refresh">{{ t('attachments.retry') }}</NButton>
    </div>
    <div v-if="loadError && page" class="attachment-request-message is-error" role="alert">
      <span>{{ t(loadError === 'after-refresh' ? 'attachments.refresh_list_failed' : 'attachments.previous_results_error') }}</span>
      <NButton attr-type="button" size="small" class="btn" :loading="loading" @click="loadPage()">{{ t('attachments.retry') }}</NButton>
    </div>
    <div v-else-if="(loading || isPageQueryStale) && page" class="attachment-request-message" role="status">
      <span>{{ t(isPageQueryStale ? 'attachments.filters_loading_previous' : 'attachments.updating_previous') }}</span>
    </div>

    <div class="attachment-manager-content">
      <div class="attachment-list-panel" :aria-busy="loading">
        <div v-if="loading && !page" class="attachment-state"><NSpin size="small" /><span>{{ t('attachments.loading') }}</span></div>
        <div v-else-if="isInitialFailure" class="attachment-state attachment-error" role="alert">
          <p>{{ t(loadError === 'after-refresh' ? 'attachments.refresh_list_failed' : 'attachments.load_failed') }}</p>
          <NButton attr-type="button" size="small" class="btn" @click="loadPage()">{{ t('attachments.retry') }}</NButton>
        </div>
        <div v-else-if="page && page.total === 0 && isPageQueryStale" class="attachment-empty" aria-hidden="true"></div>
        <div v-else-if="page && page.total === 0 && !hasSourceFailure" class="attachment-empty">
          <NEmpty :description="search || typeFilter !== 'all' || workspace !== 'all' || referenceFilter !== 'all' ? t('attachments.no_matches') : t('attachments.empty')" />
        </div>
        <div v-else-if="page && page.total === 0 && !isPageQueryStale && allSourcesFailed" class="attachment-state attachment-error" role="alert">
          <p>{{ t('attachments.no_sources_available') }}</p>
          <NButton attr-type="button" size="small" class="btn" :loading="refreshing" @click="refresh">{{ t('attachments.retry') }}</NButton>
        </div>
        <div v-else-if="page && page.total === 0 && !isPageQueryStale && hasSourceFailure" class="attachment-state" role="status">
          <p>{{ t('attachments.no_items_partial') }}</p>
          <NButton attr-type="button" size="small" class="btn" :loading="refreshing" @click="refresh">{{ t('attachments.retry') }}</NButton>
        </div>
        <AttachmentLibraryItems v-else :items="page?.items ?? []" :grid="grid" :selecting="selecting"
          :selected-keys="selectedKeys" :disabled="isPageQueryStale || quarantineBusy"
          :key-for="resourceKey" :name-for="displayName" :size-for="formatBytes" :date-for="formatDate"
          @open="openItem" @toggle="(item, event) => toggleSelection(resourceKey(item), pageKeys, (event as MouseEvent).shiftKey)" />
        <footer v-if="page" class="attachment-pagination">
          <span>{{ t('attachments.range', { start: rangeStart, end: rangeEnd, total: page.total }) }} · {{ t('attachments.summary.storage') }} {{ formatBytes(page.summary.knownBytes) }} <small v-if="page.summary.unknownByteSizeCount">+ {{ t('attachments.summary.unknown_sizes', { count: page.summary.unknownByteSizeCount }) }}</small></span>
          <div>
            <NButton attr-type="button" size="tiny" quaternary :disabled="page.offset === 0 || loading || isPageQueryStale || quarantineBusy || Boolean(loadError)" :aria-label="t('attachments.previous_page')" @click="selectPage(page.offset - pageSize)">{{ t('attachments.previous') }}</NButton>
            <NButton attr-type="button" size="tiny" quaternary :disabled="!hasNextPage || loading || isPageQueryStale || quarantineBusy || Boolean(loadError)" :aria-label="t('attachments.next_page')" @click="selectPage(page.offset + pageSize)">{{ t('attachments.next') }}</NButton>
          </div>
        </footer>
      </div>

      <NModal :show="previewDialog" preset="card" :z-index="10000" :title="t('attachments.preview.title')"
        class="attachment-preview-dialog attachment-library-overlay" :closable="!quarantineBusy" style="width: min(760px, calc(100vw - 24px))" :mask-closable="!quarantineBusy" :close-on-esc="!quarantineBusy"
        @update:show="(open) => { if (!open && !quarantineBusy) selectedKey = '' }">
        <div class="attachment-detail-panel" @keydown="previewKey">
        <template v-if="selected">
          <div class="attachment-detail-heading">
            <NIcon aria-hidden="true"><component :is="resourceIcon(selected)" /></NIcon>
            <div><h4>{{ displayName(selected) }}</h4><p>{{ typeLabel(selected) }} · {{ sourceLabel(selected) }}</p></div>
          </div>
          <div v-if="previewIndex >= 0" class="attachment-preview-actions">
            <NButton size="small" quaternary :disabled="previewIndex === 0 || quarantineBusy" @click="stepPreview(-1)">{{ t('attachments.previous') }}</NButton>
            <NButton size="small" quaternary :disabled="previewIndex >= previewItems.length - 1 || quarantineBusy" @click="stepPreview(1)">{{ t('attachments.next') }}</NButton>
          </div>
          <AttachmentImagePreview v-if="selected.type === 'image' || selected.type === 'material'" :item="selected" />
          <div class="attachment-preview-actions">
            <NButton v-if="canCopyReference" size="small" quaternary @click="copyReference">{{ t('attachments.library.copy_reference') }}</NButton>
            <NButton v-if="selected.type !== 'file' && !selected.archived" size="small" quaternary :loading="downloadBusy" @click="downloadImage">{{ t('attachments.library.download') }}</NButton>
            <NButton v-if="canRecycle(selected)" size="small" quaternary :loading="quarantineBusy" @click="recycle([selected])">{{ t('attachments.trash.quarantine') }}</NButton>
          </div>
          <details :open="detailsOpen" @toggle="detailsOpen = ($event.currentTarget as HTMLDetailsElement).open">
          <summary class="attachment-technical-toggle">{{ t('attachments.details') }}</summary>
          <dl class="attachment-detail-list">
            <div><dt>{{ t('attachments.detail.size') }}</dt><dd>{{ formatBytes(selected.byteSize) }}</dd></div>
            <div><dt>{{ t('attachments.detail.mime') }}</dt><dd>{{ selected.mimeType ?? t('attachments.not_available') }}</dd></div>
            <div><dt>{{ t('attachments.detail.created') }}</dt><dd>{{ formatDate(selected.createdAt) }}</dd></div>
            <div><dt>{{ t('attachments.detail.modified') }}</dt><dd>{{ formatDate(selected.modifiedAt) }}</dd></div>
            <div><dt>{{ t('attachments.detail.reference') }}</dt><dd>{{ referenceLabel(selected.referenceStatus) }}</dd></div>
            <div v-if="selected.knownReferenceCount !== undefined"><dt>{{ t('attachments.detail.known_references') }}</dt><dd>{{ selected.knownReferenceCount }}</dd></div>
            <div v-if="selected.archived"><dt>{{ t('attachments.detail.archive_state') }}</dt><dd>{{ t('attachments.archived') }}</dd></div>
            <div class="attachment-identity-row"><dt>{{ selected.key.kind === 'vault-file' ? t('attachments.detail.path') : t('attachments.detail.id') }}</dt><dd>{{ resourceIdentity(selected) }}</dd></div>
          </dl>
          <NButton attr-type="button" size="small" class="btn attachment-copy" @click="copyIdentity">
            <template #icon><NIcon aria-hidden="true"><Copy /></NIcon></template>
            {{ t('attachments.copy_identity') }}
          </NButton>
          </details>
          <details :open="referencesOpen" @toggle="referencesOpen = ($event.currentTarget as HTMLDetailsElement).open" class="attachment-reference-section">
            <summary class="attachment-references-toggle">{{ t('attachments.references.title') }}</summary>
            <template v-if="referencesOpen">
            <header class="attachment-reference-heading">
              <h5>{{ t('attachments.references.title') }}</h5>
              <span v-if="references">{{ t('attachments.references.count', { count: references.referenceCount, owners: references.ownerCount }) }}</span>
            </header>
            <div v-if="referencesLoading && !references" class="attachment-reference-state" role="status">
              <NSpin size="small" /><span>{{ t('attachments.references.loading') }}</span>
            </div>
            <div v-else-if="referencesError && !references" class="attachment-reference-state is-error" role="alert">
              <span>{{ t('attachments.references.failed') }}</span>
              <NButton attr-type="button" size="tiny" quaternary @click="retryReferences">{{ t('attachments.retry') }}</NButton>
            </div>
            <div v-if="referencesError && references" class="attachment-reference-state is-error" role="status">
              <span>{{ t('attachments.references.failed') }}</span>
              <NButton attr-type="button" size="tiny" quaternary @click="retryReferences">{{ t('attachments.retry') }}</NButton>
            </div>
            <div v-if="references?.stale" class="attachment-reference-stale" role="status">
              {{ t('attachments.references.stale') }}
            </div>
            <div v-if="references && references.referenceCount === 0" class="attachment-reference-state">
              {{ t(references.currentFinding === 'unknown' ? 'attachments.references.unknown' : 'attachments.references.empty') }}
            </div>
            <div v-if="references && references.referenceCount > 0" class="attachment-reference-list">
              <div
                v-for="(reference, index) in references.references"
                :key="`${reference.owner.kind}:${reference.owner.id}:${reference.kind}:${reference.sourcePath ?? ''}:${reference.line ?? index}`"
                class="attachment-reference-item"
              >
                <button
                  type="button"
                  class="attachment-reference-row"
                  :disabled="!reference.navigable"
                  :title="reference.owner.title ?? reference.owner.id"
                  @click="emit('navigateReference', reference, 'owner')"
                >
                  <NIcon class="attachment-reference-icon" aria-hidden="true"><component :is="reference.owner.kind === 'note' ? File : Shape" /></NIcon>
                  <span class="attachment-reference-main">
                    <strong>{{ reference.owner.title || reference.owner.id }}</strong>
                    <small>{{ referenceOwnerLabel(reference) }} · {{ referenceKindLabel(reference) }} · {{ t(`attachments.relation.${reference.relation}`) }}</small>
                    <small v-if="referenceViaLabel(reference)" class="attachment-reference-via">{{ referenceViaLabel(reference) }}</small>
                  </span>
                  <span v-if="reference.navigable" class="attachment-reference-arrow" aria-hidden="true">→</span>
                </button>
                <button
                  v-if="referenceSourceLabel(reference)"
                  type="button"
                  class="attachment-reference-source"
                  @click="emit('navigateReference', reference, 'source')"
                >{{ t('attachments.references.view_source', { source: referenceSourceLabel(reference) }) }}</button>
              </div>
              <NButton
                v-if="references.nextOffset !== null"
                attr-type="button"
                size="small"
                quaternary
                class="attachment-reference-more"
                :loading="referencesLoading"
                @click="loadMoreReferences"
              >{{ t('attachments.references.more') }}</NButton>
            </div>
            <p v-if="references" class="attachment-reference-coverage">
              {{ t('attachments.references.coverage') }} ·
              {{ t(references.coverage.currentNotes === 'complete'
                ? 'attachments.coverage.complete'
                : references.coverage.currentNotes === 'partial'
                  ? 'attachments.coverage.partial'
                  : 'attachments.coverage.unknown') }}
              <span v-if="references.coverage.protectedDiary === 'restricted'"> · {{ t('attachments.coverage.diary_restricted') }}</span>
            </p>
            <NButton attr-type="button" size="small" class="btn attachment-risk-button" :loading="previewLoading" @click="runRiskPreview">
              {{ t('attachments.risk.check') }}
            </NButton>
            <div v-if="previewError" class="attachment-risk-result is-error" role="alert">{{ t('attachments.risk.failed') }}</div>
            <div v-else-if="riskPreview" class="attachment-risk-result" role="status">
              <strong>{{ riskLevelLabel(riskPreview) }}</strong>
              <p>{{ t(`attachments.finding.${riskPreview.currentFinding}`) }}</p>
              <ul>
                <li v-for="reason in riskPreview.riskReasons" :key="reason">{{ riskReasonLabel(reason) }}</li>
              </ul>
              <small>{{ t('attachments.risk.no_delete') }}</small>
              <p v-if="riskPreview.quarantineReason">{{ t(`attachments.trash.reason.${riskPreview.quarantineReason}`) }}</p>
            </div>
            </template>
          </details>
          <div v-if="checkingCleanup" class="attachment-reference-state" role="status"><NSpin size="small" />{{ t('attachments.library.checking_cleanup') }}</div>
          <div v-else-if="!referencesOpen && (previewError || cleanupError)" class="attachment-risk-result" role="alert">{{ t('attachments.risk.failed') }}</div>
          <p v-else-if="!referencesOpen && cleanupPreview?.quarantineReason" class="attachment-risk-result" role="status">{{ t(`attachments.trash.reason.${cleanupPreview.quarantineReason}`) }}</p>
        </template>
        </div>
      </NModal>
    </div>

    </template>
    <details v-if="!trashVisible" class="attachment-audit" @toggle="maintenance = ($event.currentTarget as HTMLDetailsElement).open">
      <summary>{{ t('attachments.library.maintenance') }}</summary>
      <div v-if="maintenance" class="attachment-maintenance-body">
      <div class="attachment-preview-actions">
        <strong>{{ indexStatusLabel(page?.indexStatus) }}</strong>
        <span>{{ t('attachments.trash.storage') }} {{ formatBytes(trashBytes) }}</span>
        <NButton size="small" class="attachment-refresh" quaternary :loading="refreshing" :disabled="quarantineBusy" @click="refresh">{{ t('attachments.refresh') }}</NButton>
      </div>
      <h4>{{ t('attachments.audit.title') }}</h4>
      <div v-if="auditLoading" class="attachment-audit-state" role="status"><NSpin size="small" />{{ t('attachments.audit.loading') }}</div>
      <div v-else-if="auditFailed" class="attachment-audit-state is-error" role="alert">{{ t('attachments.audit.failed') }}</div>
      <div v-else-if="auditEntries.length === 0" class="attachment-audit-state">{{ t('attachments.audit.empty') }}</div>
      <ol v-else class="attachment-audit-list">
        <li v-for="entry in auditEntries" :key="entry.id" class="attachment-audit-item">
          <div>
            <strong>{{ t(`attachments.audit.operation.${entry.operation}`) }}</strong>
            <small>{{ t(`attachments.audit.workspace.${entry.sourceWorkspace}`) }} → {{ t(`attachments.audit.workspace.${entry.targetWorkspace}`) }}</small>
          </div>
          <code :title="entry.resourceId">{{ entry.resourceId }}</code>
          <span :class="entry.result === 'success' ? 'is-success' : 'is-failure'">
            {{ t(`attachments.audit.${entry.result}`) }}<template v-if="entry.failureCategory"> · {{ t(`attachments.audit.failure.${entry.failureCategory}`) }}</template>
          </span>
          <time :datetime="new Date(entry.occurredAt).toISOString()">{{ formatDate(entry.occurredAt) }}</time>
        </li>
      </ol>
      <small class="attachment-audit-retention">{{ t('attachments.audit.retention') }}</small>
      <p class="attachment-reference-note">{{ t('attachments.reference_note') }}</p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.attachment-title-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.attachment-manager { gap: 16px; height: 100%; min-height: 0; }
.attachment-manager-header { flex: 0 0 auto; align-items: flex-end; }
.attachment-manager-heading { min-width: 0; }
.attachment-back { margin: -8px 0 8px -8px; color: var(--settings-muted); }
.attachment-refresh { flex: 0 0 auto; }
.attachment-upload { flex: 0 0 auto; }
.attachment-upload-input { position: fixed; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.attachment-toolbar { display: grid; grid-template-columns: minmax(180px, 1.8fr) repeat(3, minmax(130px, 1fr)); gap: 10px; }
.attachment-warning { display: flex; flex-wrap: wrap; gap: 4px 10px; padding: 9px 12px; border: 1px solid color-mix(in srgb, var(--settings-warning) 36%, transparent); border-radius: 8px; color: var(--settings-warning); font-size: .82rem; }
.attachment-request-message { min-width: 0; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 9px 12px; border: 1px solid var(--settings-border); border-radius: 8px; color: var(--settings-muted); font-size: .82rem; }
.attachment-request-message.is-error { border-color: color-mix(in srgb, var(--settings-danger) 36%, transparent); color: var(--settings-danger); }
.attachment-list-panel, .attachment-detail-panel { min-width: 0; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--settings-border); border-radius: 9px; background: var(--settings-card); overflow: hidden; }
.attachment-pagination { min-height: 42px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 10px; border-top: 1px solid var(--settings-border); color: var(--settings-muted); font-size: .76rem; }
.attachment-pagination > div { display: flex; gap: 4px; }
.attachment-state, .attachment-empty { flex: 1 1 auto; min-height: 170px; display: flex; align-items: center; justify-content: center; gap: 10px; padding: 24px; color: var(--settings-muted); text-align: center; }
.attachment-state { flex-direction: column; }
.attachment-state p { margin: 0; }
.attachment-state.attachment-error { color: var(--settings-danger); }
.attachment-detail-heading { min-width: 0; display: flex; align-items: flex-start; gap: 12px; }
.attachment-detail-heading > .n-icon { flex: 0 0 auto; margin-top: 2px; color: var(--settings-accent); font-size: 22px; }
.attachment-detail-heading h4 { margin: 0; overflow-wrap: anywhere; font-size: 1rem; font-weight: 600; }
.attachment-detail-heading p { margin: 5px 0 0; color: var(--settings-muted); font-size: .8rem; }
.attachment-detail-list { display: flex; flex-direction: column; margin: 0; }
.attachment-detail-list > div { min-width: 0; display: grid; grid-template-columns: minmax(90px, .75fr) minmax(0, 1.25fr); gap: 12px; padding: 9px 0; border-top: 1px solid var(--settings-border); font-size: .8rem; }
.attachment-detail-list dt { color: var(--settings-muted); }
.attachment-detail-list dd { min-width: 0; margin: 0; overflow-wrap: anywhere; color: var(--settings-text); text-align: right; }
.attachment-identity-row dd { font-family: var(--font-mono, ui-monospace, monospace); font-size: .76rem; }
.attachment-copy { align-self: flex-start; }
.attachment-reference-section { display: flex; flex-direction: column; gap: 9px; min-height: 0; border-top: 1px solid var(--settings-border); padding-top: 12px; }
.attachment-reference-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.attachment-reference-heading h5 { margin: 0; color: var(--settings-text); font-size: .88rem; font-weight: 600; }
.attachment-reference-heading > span, .attachment-reference-coverage { color: var(--settings-muted); font-size: .72rem; }
.attachment-reference-state { min-height: 42px; display: flex; align-items: center; justify-content: center; gap: 8px; color: var(--settings-muted); font-size: .8rem; text-align: center; }
.attachment-reference-state.is-error, .attachment-risk-result.is-error { color: var(--settings-danger); }
.attachment-reference-list { display: flex; flex-direction: column; gap: 5px; }
.attachment-reference-item { display: flex; flex-direction: column; gap: 3px; }
.attachment-reference-row { width: 100%; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 8px; border: 1px solid var(--settings-border); border-radius: 7px; background: transparent; color: var(--settings-text); text-align: left; cursor: pointer; }
.attachment-reference-row:hover:not(:disabled) { background: color-mix(in srgb, var(--settings-accent) 9%, transparent); }
.attachment-reference-row:disabled { cursor: default; }
.attachment-reference-icon { flex: 0 0 auto; color: var(--settings-muted); }
.attachment-reference-main { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 3px; }
.attachment-reference-main strong, .attachment-reference-main small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.attachment-reference-main strong { font-size: .8rem; font-weight: 550; }
.attachment-reference-main small { color: var(--settings-muted); font-size: .7rem; }
.attachment-reference-main .attachment-reference-via { color: var(--settings-accent); }
.attachment-reference-source { align-self: flex-start; padding: 1px 6px; border: 0; background: transparent; color: var(--settings-accent); font-size: .7rem; cursor: pointer; }
.attachment-reference-source:hover { text-decoration: underline; }
.attachment-reference-stale { padding: 7px 9px; border-radius: 6px; background: color-mix(in srgb, var(--settings-warning) 9%, transparent); color: var(--settings-warning); font-size: .74rem; }
.attachment-reference-arrow { flex: 0 0 auto; color: var(--settings-accent); }
.attachment-reference-more { align-self: center; }
.attachment-reference-coverage { margin: 0; }
.attachment-risk-button { align-self: flex-start; }
.attachment-risk-result { padding: 9px 10px; border: 1px solid var(--settings-border); border-radius: 7px; color: var(--settings-text); font-size: .76rem; }
.attachment-risk-result p { margin: 5px 0; }
.attachment-risk-result ul { display: flex; flex-direction: column; gap: 3px; margin: 6px 0; padding-left: 18px; color: var(--settings-muted); }
.attachment-risk-result small { color: var(--settings-muted); }
.attachment-reference-note { flex: 0 0 auto; margin: 0; color: var(--settings-muted); font-size: .76rem; }
.attachment-manager-content { display: flex; flex: 1; min-height: 120px; overflow: hidden; }
.attachment-list-panel { flex: 1; border: 0; background: transparent; }
.attachment-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.attachment-toolbar :deep(.n-input) { flex: 2 1 155px; width: auto; }
.attachment-toolbar :deep(.n-select) { flex: 0 1 170px; width: 170px; max-width: 100%; }
.attachment-workspaces, .attachment-batch, .attachment-preview-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.attachment-workspaces [aria-pressed="true"] { background: color-mix(in srgb, var(--settings-accent) 10%, transparent); }
.attachment-select-page { align-self: start; }
.attachment-detail-panel { border: 0; background: transparent; gap: 10px; max-height: 68vh; overflow: auto; padding: 2px; }
.attachment-detail-panel summary { cursor: pointer; }
.attachment-detail-panel :deep(.attachment-image-preview img) { max-height: min(42vh, 520px); }
.attachment-maintenance-body, .attachment-detail-panel { scrollbar-width: none; }
.attachment-maintenance-body { overflow: auto; max-height: 30vh; }
@media (max-width: 900px) {
  .attachment-manager { height: auto; min-height: 100%; }
  .attachment-manager-content, .attachment-list-panel { flex: 0 0 auto; width: 100%; overflow: visible; }
  .attachment-list-panel :deep(.attachment-resource-list), .attachment-maintenance-body { overflow: visible; max-height: none; }
}
@media (max-width: 520px) {
  .attachment-manager-header { flex-flow: column nowrap; align-items: stretch; gap: 8px; }
  .attachment-manager-heading { flex: 0 0 auto; }
  .attachment-manager-heading h3 { font-size: 1.1rem; }
  .attachment-upload { align-self: flex-end; max-width: 100%; }
  .attachment-toolbar :deep(.n-select) { min-width: 0; }
}
.attachment-pagination { flex-wrap: wrap; }
</style>
