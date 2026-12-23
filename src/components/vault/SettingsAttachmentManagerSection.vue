<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NEmpty, NIcon, NInput, NModal, NSelect, NSpin, NTooltip } from 'naive-ui'
import { ChevronLeft, ChevronRight, File, Shape, Copy, Refresh, Upload, Link, Download, InfoCircle, ListDetails, Trash, X, Filter, LayoutGrid, List, SquareCheck } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import { NUVYN_BROWSER_STORAGE_KEYS, readStorageKey, writeStorageKey } from '../../technicalNamespace'
import { authFetch } from '../../lib/auth-session'
import { useToast } from '../../composables/useToast'
import AttachmentTrashView from './AttachmentTrashView.vue'
import { copyTextToClipboard } from './workspaceTabActions'
import {
  listAttachments,
  previewAttachmentCleanup,
  queryAttachmentReferences,
  refreshAttachmentIndex,
  refreshAttachmentReferences,
} from '../../lib/attachments-api'
import { attachmentFormatLabel, formatAttachmentBytes, meaningfulAttachmentName } from '../../lib/attachmentFormat'
import { fetchAttachmentPreview, isCanonicalVaultImagePath } from '../../lib/attachmentPreview'
import AttachmentLibraryItems from './AttachmentLibraryItems.vue'
import { canRecycleAttachment as canRecycle, isMissingAttachmentError, useAttachmentCleanup } from './useAttachmentCleanup'
import { useAttachmentSelection } from './useAttachmentSelection'
import { markdownImageReference, uploadNoteImage } from '../../lib/noteImages'
import AttachmentImagePreview from './AttachmentImagePreview.vue'
import type {
  AttachmentCleanupPreview,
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
  navigateReference: [reference: AttachmentReference, destination: 'owner' | 'source']
}>()
const { t } = useI18n()
const previewLayer = 10000
const tooltipLayer = previewLayer + 1
const toast = useToast()
const trashVisible = ref(false)
const { busy: quarantineBusy, checking: checkingCleanup, error: cleanupError, result: cleanupPreview, recycle: requestRecycle } = useAttachmentCleanup(onAttachmentMoved, async () => {
  await loadPage()
}, reconcileMissingAttachment)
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
const props = defineProps<{ initialImagePath?: string }>()
const search = ref(props.initialImagePath ?? '')
const typeFilter = ref<AttachmentResourceType | 'all'>('all')
const workspace = ref<AttachmentWorkspace | 'all'>(props.initialImagePath ? 'note' : 'all')
const filtersActive = computed(() => typeFilter.value !== 'all' || referenceFilter.value !== 'all')
const filterScopeActive = computed(() => Boolean(search.value.trim()) || workspace.value !== 'all' || filtersActive.value)
const hasMultiplePages = computed(() => Boolean(page.value && (page.value.offset > 0 || page.value.total > page.value.limit)))
const sortValues = ['created', 'modified', 'name', 'size'] as const
const storedSort = readStorageKey(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibrarySort)
const sort = ref<AttachmentSort>(sortValues.find(value => value === storedSort) ?? 'created')
const grid = ref(readStorageKey(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibraryView) !== 'list')
const filtersOpen = ref(false)
type PreviewDisclosure = 'details' | 'references'
const previewDisclosure = ref<PreviewDisclosure | null>(null)
const detailsOpen = computed(() => previewDisclosure.value === 'details')
const referencesOpen = computed(() => previewDisclosure.value === 'references')

function togglePreviewDisclosure(panel: PreviewDisclosure): void {
  previewDisclosure.value = previewDisclosure.value === panel ? null : panel
}
const { selecting, selectedKeys, clear: clearSelection, toggle: toggleSelection, selectPage: selectAll, retainPage } = useAttachmentSelection()
const pageKeys = computed(() => (page.value?.items ?? []).map(resourceKey))
const checkedItems = computed(() => (page.value?.items ?? []).filter(item => selectedKeys.value.has(resourceKey(item))))
let pageController: AbortController | undefined
let downloadController: AbortController | undefined
const downloadBusy = ref(false)
const previewDialog = computed(() => Boolean(selected.value) && !trashVisible.value)
const recyclable = computed(() => checkedItems.value.filter(canRecycle))
function isPreviewable(item: ManagedAttachment): boolean {
  return !item.archived && (item.type === 'image' || item.type === 'material')
}

const previewItems = computed(() => (page.value?.items ?? []).filter(isPreviewable))
const previewIndex = computed(() => previewItems.value.findIndex(item => resourceKey(item) === selectedKey.value))
const previewPosition = computed(() => {
  const current = page.value
  if (!current || previewIndex.value < 0 || loading.value || refreshing.value || isPageQueryStale.value) return null
  // An image-only query counts exactly the same rows as preview navigation.
  // For mixed queries we can count images only when the complete result is
  // already on screen; do not fetch every page just to draw a counter.
  if (typeFilter.value === 'image' && current.items.every(isPreviewable)) {
    const rank = current.offset + previewIndex.value + 1
    return rank <= current.total ? { rank, total: current.total } : null
  }
  return current.offset === 0 && current.items.length === current.total
    ? { rank: previewIndex.value + 1, total: previewItems.value.length }
    : null
})
const canCopyReference = computed(() => selected.value?.key.kind === 'vault-file' && selected.value.type === 'image' && isCanonicalVaultImagePath(selected.value.key.path))

const uploadIdentityMissing = computed(() => {
  const key = selected.value?.key
  if (key?.kind !== 'vault-file') return false
  const result = [cleanupPreview.value, riskPreview.value]
    .filter((preview): preview is AttachmentCleanupPreview => preview?.resource.kind === 'vault-file' && preview.resource.path === key.path)
    .sort((a, b) => b.checkedAt - a.checkedAt)[0]
  return result?.quarantineReason === 'identity-unverified'
})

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

type Direction = -1 | 1
type PreviewNeighbor = { page: AttachmentPage; key: string } | 'retry' | null
const previousNeighbor = ref<PreviewNeighbor>(null)
const nextNeighbor = ref<PreviewNeighbor>(null)
const previewPanel = ref<HTMLElement | null>(null)
const listPanel = ref<HTMLElement | null>(null)
let returnToKey = ''

function closePreview(): void {
  returnToKey = selectedKey.value
  selectedKey.value = ''
}

function restorePreviewFocus(): void {
  if (previewDialog.value) return
  const index = pageKeys.value.indexOf(returnToKey)
  returnToKey = ''
  if (index < 0) return
  const row = listPanel.value?.querySelectorAll<HTMLButtonElement>('.attachment-resource-row')[index]
  row?.scrollIntoView?.({ block: 'nearest' })
  row?.focus({ preventScroll: true })
}
let neighborController: AbortController | undefined

function neighborFor(direction: Direction) {
  return direction < 0 ? previousNeighbor : nextNeighbor
}

async function seekNeighbor(direction: Direction, pageAtStart: AttachmentPage, requestedQuery: AttachmentListQuery, signal: AbortSignal): Promise<PreviewNeighbor> {
  const limit = pageAtStart.limit
  let candidateOffset = pageAtStart.offset + direction * limit
  let total = pageAtStart.total
  while (candidateOffset >= 0 && candidateOffset < total) {
    try {
      const result = await listAttachments({ ...requestedQuery, offset: candidateOffset }, signal)
      if (signal.aborted) return null
      const candidates = result.items.filter(isPreviewable)
      const item = direction > 0 ? candidates[0] : candidates.at(-1)
      if (item) return { page: result, key: resourceKey(item) }
      total = result.total
      candidateOffset += direction * limit
    } catch {
      return signal.aborted ? null : 'retry'
    }
  }
  return null
}

function findNeighbors(): void {
  neighborController?.abort()
  previousNeighbor.value = null
  nextNeighbor.value = null
  const anchor = page.value
  if (!previewDialog.value || !anchor || previewIndex.value < 0 || isPageQueryStale.value || refreshing.value) return
  const controller = new AbortController()
  neighborController = controller
  const requestedQuery = query()
  for (const direction of [-1, 1] as const) {
    if (previewItems.value[previewIndex.value + direction]) continue
    void seekNeighbor(direction, anchor, requestedQuery, controller.signal).then(result => {
      if (!controller.signal.aborted) neighborFor(direction).value = result
    })
  }
}

function canStepPreview(direction: Direction): boolean {
  return previewIndex.value >= 0 && !quarantineBusy.value && !refreshing.value
    && !isPageQueryStale.value
    && Boolean(previewItems.value[previewIndex.value + direction] || neighborFor(direction).value)
}

function stepPreview(direction: Direction): void {
  if (!canStepPreview(direction)) return
  const adjacent = previewItems.value[previewIndex.value + direction]
  if (adjacent) {
    selectedKey.value = resourceKey(adjacent)
    void nextTick(() => previewPanel.value?.focus())
    return
  }
  const neighbor = neighborFor(direction).value
  if (neighbor === 'retry') {
    findNeighbors()
    return
  }
  if (!neighbor) return
  // Publish the next page and selection in one render. Keep the list on that
  // page when the dialog closes, rather than loading the library in advance.
  neighborController?.abort()
  previousNeighbor.value = null
  nextNeighbor.value = null
  clearSelection()
  offset.value = neighbor.page.offset
  page.value = neighbor.page
  pageQueryKey.value = currentQueryKey.value
  selectedKey.value = neighbor.key
  void nextTick(() => previewPanel.value?.focus())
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

async function downloadAttachment(): Promise<void> {
  const item = selected.value
  if (!item || downloadBusy.value) return
  const controller = new AbortController()
  downloadController = controller
  downloadBusy.value = true
  try {
    const blob = item.key.kind === 'vault-file' && !isPreviewable(item)
      ? await authFetch('/api/attachments/file-download?' + new URLSearchParams({path:item.key.path}), {signal:controller.signal}).then(response => {
        if (!response.ok) throw new Error('Attachment unavailable')
        return response.blob()
      })
      : await fetchAttachmentPreview(item, controller.signal)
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

async function recycle(items: ManagedAttachment[]): Promise<void> {
  if (isPageQueryStale.value || loadError.value || refreshing.value || previewLoading.value || uploadBusy.value) return
  await requestRecycle(items)
}

function onAttachmentMoved(item: ManagedAttachment): void {
  const key = resourceKey(item)
  if (selectedKey.value === key) selectedKey.value = ''
  const snapshot = page.value
  if (!snapshot || !snapshot.items.some(row => resourceKey(row) === key)) return

  // Only apply acknowledged moves. Cancel any earlier list response which
  // could resurrect an item while the authoritative list is being rebuilt.
  pageController?.abort()
  loadSequence += 1
  loading.value = false
  const items = snapshot.items.filter(row => resourceKey(row) !== key)
  const total = Math.max(0, snapshot.total - 1)
  const { summary } = snapshot
  const source = summary.sources[item.source]
  const bytes = item.byteSize ?? 0
  page.value = {
    ...snapshot,
    items,
    total,
    summary: {
      ...summary,
      total: Math.max(0, summary.total - 1),
      knownBytes: Math.max(0, summary.knownBytes - bytes),
      unknownByteSizeCount: Math.max(0, summary.unknownByteSizeCount - Number(item.byteSize === null)),
      unknownReferenceCount: Math.max(0, summary.unknownReferenceCount - Number(item.referenceStatus === 'unknown')),
      sources: {
        ...summary.sources,
        [item.source]: { count: Math.max(0, source.count - 1), knownBytes: Math.max(0, source.knownBytes - bytes) },
      },
    },
  }
  retainPage(items.map(resourceKey))
  if (!selectedKeys.value.size) clearSelection()
  if (snapshot.offset >= total) offset.value = Math.max(0, Math.floor((total - 1) / snapshot.limit) * snapshot.limit)
}

function onTrashChanged(): void { void loadPage() }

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

function previewFormat(item: ManagedAttachment): string {
  return attachmentFormatLabel(item) ?? t(`attachments.type.${item.type}`)
}

function formatBytes(value: number | null): string {
  return value === null ? t('attachments.size_unknown') : formatAttachmentBytes(value)
}

function formatDate(value: number | null): string {
  if (value === null) return t('attachments.not_available')
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(value)
}

function referenceLabel(status: AttachmentReferenceStatus): string {
  return t(`attachments.reference.${status}`)
}

function query(): AttachmentListQuery {
  return {
    search: search.value.trim() || undefined,
    type: typeFilter.value === 'all' ? undefined : typeFilter.value,
    workspace: workspace.value === 'all' ? undefined : workspace.value,
    sort: sort.value === 'created' ? undefined : sort.value,
    referenceStatus: referenceFilter.value === 'all' ? undefined : referenceFilter.value,
    offset: offset.value,
    limit: pageSize,
  }
}

async function loadPage(failureContext: 'query' | 'after-refresh' = 'query', requireComplete = false): Promise<boolean> {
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
    if (requireComplete && next.indexStatus.complete !== true) return false
    page.value = next
    retainPage(next.items.map(resourceKey))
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

// A missing resource can be a stale catalog row, not a successful write.
async function reconcileMissingAttachment(signal: AbortSignal): Promise<boolean> {
  if (disposed || signal.aborted) return false
  try {
    const result = await refreshAttachmentIndex(signal)
    if (disposed || signal.aborted || result.indexStatus.complete !== true) return false
    return await loadPage('after-refresh', true)
  } catch {
    return false
  }
}

async function refresh(): Promise<void> {
  if (refreshing.value || quarantineBusy.value) return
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
  }).catch(async (cause: unknown) => {
    if (sequence !== previewSequence || controller.signal.aborted) return
    if (isMissingAttachmentError(cause)) await reconcileMissingAttachment(controller.signal)
    if (sequence === previewSequence && !controller.signal.aborted) previewError.value = true
  }).finally(() => {
    if (sequence === previewSequence) previewLoading.value = false
  })
}

function referenceKindLabel(reference: AttachmentReference): string {
  return t(`attachments.reference_kind.${reference.kind}`)
}

function referenceOwnerLabel(reference: AttachmentReference): string {
  return t(reference.owner.kind === 'project' ? 'attachments.owner.project' : reference.owner.kind === 'note' ? 'attachments.owner.note' : 'attachments.owner.board')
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
  neighborController?.abort()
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
  if (!file || uploadBusy.value || quarantineBusy.value || refreshing.value) return
  uploadBusy.value = true
  try {
    await uploadNoteImage(file, undefined, { operation: 'attachment-manager-upload' })
    toast.success(t('attachments.upload_success'))
    await refresh()
    if (selected.value && referencesOpen.value) loadReferences(selected.value)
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
])
const sortOptions = computed(() => sortValues
  .map(value => ({ value, label: t(`attachments.library.sort.${value}`) })))
const referenceOptions = computed(() => [
  { label: t('attachments.filter.all_reference_states'), value: 'all' },
  { label: t('attachments.reference.referenced'), value: 'referenced' },
  { label: t('attachments.reference.unreferenced'), value: 'unreferenced' },
  { label: t('attachments.reference.unknown'), value: 'unknown' },
])

watch([search, typeFilter, workspace, sort, referenceFilter], scheduleFilterLoad)
watch(sort, value => writeStorageKey(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibrarySort, value))
watch(grid, value => writeStorageKey(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibraryView, value ? 'grid' : 'list'))
watch([page, selectedKey, isPageQueryStale, refreshing, previewDialog], findNeighbors)
watch(referencesOpen, (open) => {
  if (open) {
    if (selected.value && !references.value) loadReferences(selected.value)
    return
  }
  referenceSequence += 1
  referenceController?.abort()
  referencesLoading.value = false
  if (previewLoading.value) {
    previewSequence += 1
    previewController?.abort()
    previewLoading.value = false
  }
})
watch(trashVisible, () => { selectedKey.value = ''; clearSelection() })
watch(selectedKey, (key) => {
  referenceSequence += 1
  previewSequence += 1
  referencesLoading.value = false
  previewLoading.value = false
  referenceController?.abort()
  previewController?.abort()
  references.value = null
  riskPreview.value = null
  referencesError.value = false
  previewError.value = false
  cleanupError.value = false
  cleanupPreview.value = null
  previewDisclosure.value = null
  downloadController?.abort()
  if (!key) {
    neighborController?.abort()
    return
  }
})
onMounted(async () => {
  const path = props.initialImagePath
  if (!await loadPage() || !path || disposed || isPageQueryStale.value || selecting.value || selectedKey.value) return
  const image = page.value?.items.find(item => item.key.kind === 'vault-file' && item.key.path === path && isPreviewable(item))
  if (image) selectedKey.value = resourceKey(image)
})
onBeforeUnmount(() => {
  disposed = true
  pageController?.abort()
  neighborController?.abort()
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
        <div class="attachment-title-row">
          <h3 id="attachment-manager-title">{{ t('attachments.title') }}</h3>
          <NButton size="tiny" quaternary :disabled="quarantineBusy"
            :aria-label="t(trashVisible ? 'attachments.trash.active' : 'attachments.trash.title')" @click="trashVisible = !trashVisible">
            <span class="attachment-switch-label" aria-hidden="true">
              <span :class="{ 'is-hidden': trashVisible }">{{ t('attachments.trash.title') }}</span>
              <span :class="{ 'is-hidden': !trashVisible }">{{ t('attachments.trash.active') }}</span>
            </span>
          </NButton>
        </div>
      </div>
      <div class="attachment-header-actions" :class="{ 'is-hidden': trashVisible }" :inert="trashVisible">
        <NTooltip :z-index="tooltipLayer" :show-arrow="false" placement="bottom">
          <template #trigger>
            <NButton attr-type="button" size="medium" quaternary circle class="attachment-refresh"
              :aria-label="t('attachments.refresh')" :aria-busy="refreshing"
              :loading="refreshing" :disabled="refreshing || quarantineBusy || uploadBusy" @click="refresh">
              <template #icon><NIcon aria-hidden="true"><Refresh /></NIcon></template>
            </NButton>
          </template>
          {{ t('attachments.refresh') }}
        </NTooltip>
        <NTooltip :z-index="tooltipLayer" :show-arrow="false" placement="bottom">
          <template #trigger>
            <NButton attr-type="button" size="medium" class="btn attachment-upload" :loading="uploadBusy" :disabled="uploadBusy || quarantineBusy || refreshing" @click="uploadInput?.click()">
              <template #icon><NIcon aria-hidden="true"><Upload /></NIcon></template>
              {{ t('attachments.library.upload') }}
            </NButton>
          </template>
          {{ t('attachments.upload') }}
        </NTooltip>
      </div>
      <input ref="uploadInput" class="attachment-upload-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml,.svg" @change="uploadToNoteLibrary">
    </header>

    <AttachmentTrashView v-if="trashVisible" @changed="onTrashChanged" />

    <template v-else>

    <div class="attachment-toolbar" role="search">
      <NInput v-model:value="search" clearable maxlength="200" :disabled="quarantineBusy" :placeholder="t('attachments.search')" :aria-label="t('attachments.search')" />
    </div>
    <div class="attachment-library-controls">
      <nav class="attachment-workspaces" :aria-label="t('attachments.library.workspace')">
        <NButton v-for="option in (['all', 'note', 'board'] as const)" :key="option" size="small"
          quaternary :aria-pressed="workspace === option" :disabled="quarantineBusy" @click="workspace = option">
          {{ t(`attachments.library.${option}`) }}
        </NButton>
      </nav>
      <div class="attachment-toolbar-actions">
        <NSelect v-model:value="sort" :options="sortOptions" :disabled="quarantineBusy" :to="false" :aria-label="t('attachments.library.sort')" />
        <NTooltip :z-index="tooltipLayer">
          <template #trigger>
            <NButton attr-type="button" size="small" quaternary circle class="attachment-filters-toggle"
              :class="{ 'is-active': filtersActive }" :aria-label="t('attachments.library.filters')" :aria-expanded="filtersOpen" @click="filtersOpen = !filtersOpen">
              <template #icon><NIcon aria-hidden="true"><Filter /></NIcon></template>
            </NButton>
          </template>
          {{ t('attachments.library.filters') }}
        </NTooltip>
        <NTooltip :z-index="tooltipLayer">
          <template #trigger>
            <NButton attr-type="button" size="small" quaternary circle class="attachment-view-toggle"
              :aria-label="t(grid ? 'attachments.library.list' : 'attachments.library.grid')" @click="grid = !grid">
              <template #icon><NIcon aria-hidden="true"><component :is="grid ? List : LayoutGrid" /></NIcon></template>
            </NButton>
          </template>
          {{ t(grid ? 'attachments.library.list' : 'attachments.library.grid') }}
        </NTooltip>
        <NTooltip :z-index="tooltipLayer">
          <template #trigger>
            <NButton attr-type="button" size="small" quaternary circle class="attachment-selection-toggle"
              :aria-label="t('attachments.library.select')" :aria-pressed="selecting" :disabled="quarantineBusy" @click="selecting ? clearSelection() : selecting = true">
              <template #icon><NIcon aria-hidden="true"><SquareCheck /></NIcon></template>
            </NButton>
          </template>
          {{ t('attachments.library.select') }}
        </NTooltip>
      </div>
    </div>
    <div v-if="filtersOpen" class="attachment-toolbar">
      <NSelect v-model:value="typeFilter" :options="typeOptions" :disabled="quarantineBusy" :to="false" :aria-label="t('attachments.filter.type')" />
      <NSelect v-model:value="referenceFilter" :options="referenceOptions" :disabled="quarantineBusy" :to="false" :aria-label="t('attachments.filter.reference')" />
    </div>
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
      <NButton attr-type="button" size="small" class="btn" :loading="refreshing" :disabled="quarantineBusy || uploadBusy" @click="refresh">{{ t('attachments.retry') }}</NButton>
    </div>
    <div v-if="referenceRefreshError" class="attachment-request-message is-error" role="alert">
      <span>{{ t('attachments.reference_refresh_failed') }}</span>
      <NButton attr-type="button" size="small" class="btn" :loading="refreshing" :disabled="quarantineBusy || uploadBusy" @click="refresh">{{ t('attachments.retry') }}</NButton>
    </div>
    <div v-if="loadError && page" class="attachment-request-message is-error" role="alert">
      <span>{{ t(loadError === 'after-refresh' ? 'attachments.refresh_list_failed' : 'attachments.previous_results_error') }}</span>
      <NButton attr-type="button" size="small" class="btn" :loading="loading" @click="loadPage()">{{ t('attachments.retry') }}</NButton>
    </div>
    <div v-else-if="(loading || isPageQueryStale) && page" class="attachment-request-message" role="status">
      <span>{{ t(isPageQueryStale ? 'attachments.filters_loading_previous' : 'attachments.updating_previous') }}</span>
    </div>

    <div class="attachment-manager-content">
      <div ref="listPanel" class="attachment-list-panel" :aria-busy="loading">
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
          <NButton attr-type="button" size="small" class="btn" :loading="refreshing" :disabled="quarantineBusy || uploadBusy" @click="refresh">{{ t('attachments.retry') }}</NButton>
        </div>
        <div v-else-if="page && page.total === 0 && !isPageQueryStale && hasSourceFailure" class="attachment-state" role="status">
          <p>{{ t('attachments.no_items_partial') }}</p>
          <NButton attr-type="button" size="small" class="btn" :loading="refreshing" :disabled="quarantineBusy || uploadBusy" @click="refresh">{{ t('attachments.retry') }}</NButton>
        </div>
        <AttachmentLibraryItems v-else :items="page?.items ?? []" :grid="grid" :selecting="selecting"
          :selected-keys="selectedKeys" :disabled="isPageQueryStale || quarantineBusy"
          :key-for="resourceKey" :name-for="displayName" :size-for="formatBytes" :date-for="formatDate"
          @open="openItem" @toggle="(item, event) => toggleSelection(resourceKey(item), pageKeys, (event as MouseEvent).shiftKey)" />
        <footer v-if="page" class="attachment-pagination attachment-library-footer">
          <div v-if="checkedItems.length" class="attachment-batch" role="status">
            <span>{{ t('attachments.library.selected', { count: checkedItems.length }) }}</span>
            <NButton size="small" quaternary :disabled="quarantineBusy" @click="selectAll(pageKeys)">{{ t('attachments.library.select_page') }}</NButton>
            <NButton v-if="recyclable.length" class="attachment-recycle" size="small" quaternary :loading="quarantineBusy" :disabled="uploadBusy || refreshing" @click="recycle(checkedItems)">{{ t('attachments.trash.quarantine') }}</NButton>
            <NButton size="small" quaternary :disabled="quarantineBusy" @click="clearSelection">{{ t('attachments.library.deselect') }}</NButton>
          </div>
          <NButton v-else-if="selecting && pageKeys.length" size="small" quaternary class="attachment-select-page" @click="selectAll(pageKeys)">{{ t('attachments.library.select_page') }}</NButton>
          <span v-else>
            {{ hasMultiplePages
              ? t('attachments.range', { start: rangeStart, end: rangeEnd, total: page.total })
              : t(page.total === 1 ? 'attachments.library.count_one' : 'attachments.library.count', { count: page.total }) }}
            <template v-if="!filterScopeActive && !isPageQueryStale">
              · {{ formatBytes(page.summary.total > 0 && page.summary.total === page.summary.unknownByteSizeCount ? null : page.summary.knownBytes) }}
              <small v-if="page.summary.unknownByteSizeCount > 0 && page.summary.unknownByteSizeCount < page.summary.total">+ {{ t('attachments.summary.unknown_sizes', { count: page.summary.unknownByteSizeCount }) }}</small>
            </template>
          </span>
          <div v-if="hasMultiplePages">
            <NButton attr-type="button" size="tiny" quaternary :disabled="page.offset === 0 || loading || isPageQueryStale || quarantineBusy || Boolean(loadError)" :aria-label="t('attachments.previous_page')" @click="selectPage(page.offset - pageSize)">{{ t('attachments.previous') }}</NButton>
            <NButton attr-type="button" size="tiny" quaternary :disabled="!hasNextPage || loading || isPageQueryStale || quarantineBusy || Boolean(loadError)" :aria-label="t('attachments.next_page')" @click="selectPage(page.offset + pageSize)">{{ t('attachments.next') }}</NButton>
          </div>
        </footer>
      </div>

      <NModal :show="previewDialog" preset="card" :z-index="previewLayer" :aria-label="t('attachments.preview.title')"
        class="attachment-preview-dialog attachment-library-overlay" :closable="false" style="width: min(800px, calc(100vw - 24px))"
        :mask-closable="!quarantineBusy" :close-on-esc="!quarantineBusy"
        @after-enter="previewPanel?.focus()" @after-leave="restorePreviewFocus"
        @update:show="(open) => { if (!open && !quarantineBusy) closePreview() }">
        <template #header>
          <div class="attachment-preview-header" @keydown="previewKey">
            <div class="attachment-preview-heading">
              <span>{{ t('attachments.preview.title') }}</span>
              <h4 v-if="selected && meaningfulAttachmentName(selected)" :title="meaningfulAttachmentName(selected)">{{ meaningfulAttachmentName(selected) }}</h4>
            </div>
            <div class="attachment-preview-nav">
              <template v-if="previewIndex >= 0">
                <NButton attr-type="button" size="small" quaternary circle :aria-label="t('attachments.preview.previous')"
                  :title="t('attachments.preview.previous')" :disabled="!canStepPreview(-1)" @click="stepPreview(-1)">
                  <template #icon><NIcon aria-hidden="true"><ChevronLeft /></NIcon></template>
                </NButton>
                <span v-if="previewPosition" class="attachment-preview-position" aria-live="polite">{{ previewPosition.rank }} / {{ previewPosition.total }}</span>
                <NButton attr-type="button" size="small" quaternary circle :aria-label="t('attachments.preview.next')"
                  :title="t('attachments.preview.next')" :disabled="!canStepPreview(1)" @click="stepPreview(1)">
                  <template #icon><NIcon aria-hidden="true"><ChevronRight /></NIcon></template>
                </NButton>
              </template>
              <NButton attr-type="button" size="small" quaternary circle :aria-label="t('settings.close')"
                :title="t('settings.close')" :disabled="quarantineBusy" @click="closePreview">
                <template #icon><NIcon aria-hidden="true"><X /></NIcon></template>
              </NButton>
            </div>
          </div>
        </template>

        <div ref="previewPanel" class="attachment-detail-panel" tabindex="-1" @keydown="previewKey">
        <template v-if="selected">
          <AttachmentImagePreview v-if="isPreviewable(selected)" class="attachment-preview-media" :item="selected" />
          <div class="attachment-preview-toolbar">
            <span class="attachment-preview-file-info">{{ previewFormat(selected) }} · {{ formatBytes(selected.byteSize) }}</span>
            <div class="attachment-preview-actions">
              <NTooltip :z-index="tooltipLayer" v-if="canCopyReference">
                <template #trigger>
                  <NButton attr-type="button" size="small" quaternary circle :aria-label="t('attachments.library.copy_reference')" @click="copyReference">
                    <template #icon><NIcon aria-hidden="true"><Link /></NIcon></template>
                  </NButton>
                </template>
                {{ t('attachments.library.copy_reference') }}
              </NTooltip>
              <NTooltip :z-index="tooltipLayer" v-if="isPreviewable(selected) || selected.key.kind === 'vault-file'">
                <template #trigger>
                  <NButton attr-type="button" size="small" quaternary circle :aria-label="t('attachments.library.download')" :loading="downloadBusy" @click="downloadAttachment">
                    <template #icon><NIcon aria-hidden="true"><Download /></NIcon></template>
                  </NButton>
                </template>
                {{ t('attachments.library.download') }}
              </NTooltip>
              <NTooltip :z-index="tooltipLayer">
                <template #trigger>
                  <NButton attr-type="button" size="small" quaternary circle class="attachment-technical-toggle"
                    :aria-label="t('attachments.details')" :aria-expanded="detailsOpen" :aria-controls="detailsOpen ? 'attachment-preview-details' : undefined"
                    @click="togglePreviewDisclosure('details')">
                    <template #icon><NIcon aria-hidden="true"><InfoCircle /></NIcon></template>
                  </NButton>
                </template>
                {{ t('attachments.details') }}
              </NTooltip>
              <NTooltip :z-index="tooltipLayer">
                <template #trigger>
                  <NButton attr-type="button" size="small" quaternary circle class="attachment-references-toggle"
                    :aria-label="t('attachments.references.title')" :aria-expanded="referencesOpen" :aria-controls="referencesOpen ? 'attachment-preview-references' : undefined"
                    @click="togglePreviewDisclosure('references')">
                    <template #icon><NIcon aria-hidden="true"><ListDetails /></NIcon></template>
                  </NButton>
                </template>
                {{ t('attachments.references.title') }}
              </NTooltip>
              <NTooltip :z-index="tooltipLayer" v-if="canRecycle(selected)">
                <template #trigger>
                  <NButton attr-type="button" size="small" quaternary circle type="error" class="attachment-preview-recycle"
                    :aria-label="t('attachments.trash.quarantine')" :loading="quarantineBusy"
                    :disabled="uploadIdentityMissing || uploadBusy || refreshing || previewLoading" @click="recycle([selected])">
                    <template #icon><NIcon aria-hidden="true"><Trash /></NIcon></template>
                  </NButton>
                </template>
                {{ t('attachments.trash.quarantine') }}
              </NTooltip>
            </div>
          </div>
          <p v-if="uploadIdentityMissing" class="attachment-cleanup-note" role="status">{{ t('attachments.trash.reason.identity-unverified') }}</p>
          <section v-if="detailsOpen" id="attachment-preview-details" class="attachment-preview-disclosure" :aria-label="t('attachments.details')">
          <dl class="attachment-detail-list">
            <div><dt>{{ t('attachments.detail.name') }}</dt><dd>{{ displayName(selected) }}</dd></div>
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
          </section>
          <section v-if="referencesOpen" id="attachment-preview-references" class="attachment-reference-section attachment-preview-disclosure" :aria-label="t('attachments.references.title')">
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
              {{ t(references.currentFinding === 'in-use' ? 'attachments.references.possible_use'
                : references.currentFinding === 'unknown' ? 'attachments.references.unknown' : 'attachments.references.empty') }}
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
            <p v-if="references && !references.stale
              && (references.coverage.currentNotes !== 'complete' || references.coverage.boardReferences !== 'complete')"
              class="attachment-reference-stale" role="status">{{ t('attachments.references.incomplete') }}</p>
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
              <p v-if="riskPreview.quarantineReason && !uploadIdentityMissing">{{ t(`attachments.trash.reason.${riskPreview.quarantineReason}`) }}</p>
            </div>
          </section>
          <div v-if="checkingCleanup" class="attachment-reference-state" role="status"><NSpin size="small" />{{ t('attachments.library.checking_cleanup') }}</div>
          <div v-else-if="!referencesOpen && (previewError || cleanupError)" class="attachment-risk-result" role="alert">{{ t('attachments.risk.failed') }}</div>
          <p v-else-if="!referencesOpen && !uploadIdentityMissing && cleanupPreview?.quarantineReason" class="attachment-risk-result" role="status">{{ t(`attachments.trash.reason.${cleanupPreview.quarantineReason}`) }}</p>
        </template>
        </div>
      </NModal>
    </div>

    </template>
  </section>
</template>

<style scoped>
.attachment-title-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.attachment-switch-label { display: grid; }
.attachment-switch-label > span { grid-area: 1 / 1; }
.attachment-switch-label > .is-hidden, .attachment-header-actions.is-hidden { visibility: hidden; }
.attachment-manager { gap: 16px; height: 100%; min-height: 0; }
.attachment-manager-header { flex: 0 0 auto; align-items: flex-end; }
.attachment-manager-heading { min-width: 0; }
.attachment-header-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; }
.attachment-upload { flex: 0 0 auto; }
.attachment-upload-input { position: fixed; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.attachment-warning { display: flex; flex-wrap: wrap; gap: 4px 10px; padding: 9px 12px; border: 1px solid color-mix(in srgb, var(--settings-warning) 36%, transparent); border-radius: 8px; color: var(--settings-warning); font-size: .82rem; }
.attachment-request-message { min-width: 0; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 9px 12px; border: 1px solid var(--settings-border); border-radius: 8px; color: var(--settings-muted); font-size: .82rem; }
.attachment-request-message.is-error { border-color: color-mix(in srgb, var(--settings-danger) 36%, transparent); color: var(--settings-danger); }
.attachment-list-panel, .attachment-detail-panel { min-width: 0; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--settings-border); border-radius: 9px; background: var(--settings-card); overflow: hidden; }
:deep(.attachment-pagination) { flex-wrap: wrap; min-height: 42px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 10px; border-top: 1px solid var(--settings-border); color: var(--settings-muted); font-size: .76rem; }
:deep(.attachment-pagination > div) { display: flex; gap: 4px; }
.attachment-state, .attachment-empty { flex: 1 1 auto; min-height: 170px; display: flex; align-items: center; justify-content: center; gap: 10px; padding: 24px; color: var(--settings-muted); text-align: center; }
.attachment-state { flex-direction: column; }
.attachment-state p { margin: 0; }
.attachment-state.attachment-error { color: var(--settings-danger); }
/* The preview owns its layout; the gallery tile renderer stays unchanged. */
.attachment-preview-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.attachment-preview-heading { display: flex; align-items: baseline; flex-wrap: wrap; column-gap: 10px; min-width: 0; }
.attachment-preview-heading > span { flex: none; font-size: 1rem; font-weight: 600; }
.attachment-preview-heading h4 { min-width: 0; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--settings-muted); font-size: .8rem; font-weight: 400; }
.attachment-preview-nav, .attachment-preview-actions { display: flex; flex: none; align-items: center; gap: 4px; }
.attachment-preview-position { white-space: nowrap; color: var(--settings-muted); font-size: .76rem; font-variant-numeric: tabular-nums; }
.attachment-preview-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; flex: none; }
.attachment-preview-file-info { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--settings-muted); font-size: .76rem; }
.attachment-preview-actions [aria-expanded="true"] { background-color: color-mix(in srgb, var(--settings-accent) 10%, transparent); }
.attachment-cleanup-note { margin: 0; color: var(--settings-muted); font-size: .8rem; }
.attachment-detail-list { display: flex; flex-direction: column; margin: 0; }
.attachment-detail-list > div { min-width: 0; display: grid; grid-template-columns: minmax(90px, .75fr) minmax(0, 1.25fr); gap: 12px; padding: 9px 0; border-top: 1px solid var(--settings-border); font-size: .8rem; }
.attachment-detail-list dt { color: var(--settings-muted); }
.attachment-detail-list dd { min-width: 0; margin: 0; overflow-wrap: anywhere; color: var(--settings-text); text-align: right; }
.attachment-identity-row dd { font-family: var(--font-mono, ui-monospace, monospace); font-size: .76rem; }
.attachment-copy { align-self: flex-start; }
.attachment-reference-section { display: flex; flex-direction: column; gap: 9px; min-height: 0; }
.attachment-reference-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.attachment-reference-heading h5 { margin: 0; color: var(--settings-text); font-size: .88rem; font-weight: 600; }
.attachment-reference-heading > span { color: var(--settings-muted); font-size: .72rem; }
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
.attachment-risk-button { align-self: flex-start; }
.attachment-risk-result { padding: 9px 10px; border: 1px solid var(--settings-border); border-radius: 7px; color: var(--settings-text); font-size: .76rem; }
.attachment-risk-result p { margin: 5px 0; }
.attachment-risk-result ul { display: flex; flex-direction: column; gap: 3px; margin: 6px 0; padding-left: 18px; color: var(--settings-muted); }
.attachment-risk-result small { color: var(--settings-muted); }
.attachment-manager-content { display: flex; flex: 1; min-height: 120px; overflow: hidden; }
.attachment-list-panel { flex: 1; border: 0; background: transparent; }
.attachment-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.attachment-library-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.attachment-toolbar-actions { display: flex; flex: none; align-items: center; gap: 4px; margin-inline-start: auto; }
.attachment-toolbar-actions :deep(.n-select) { width: 170px; }
.attachment-toolbar-actions :is(.is-active, [aria-pressed="true"], [aria-expanded="true"]) { background-color: color-mix(in srgb, var(--settings-accent) 10%, transparent); }
.attachment-toolbar :deep(.n-input) { flex: 2 1 155px; width: auto; }
.attachment-toolbar :deep(.n-select) { flex: 0 1 170px; width: 170px; max-width: 100%; }
.attachment-workspaces, .attachment-batch { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.attachment-workspaces [aria-pressed="true"] { background: color-mix(in srgb, var(--settings-accent) 10%, transparent); }
.attachment-library-footer { box-sizing: border-box; flex: none; padding-block: 6px; }
.attachment-library-footer > .attachment-batch { gap: 6px 10px; }
.attachment-detail-panel {
  border: 0; background: transparent; gap: 8px; padding: 2px;
  max-height: calc(100vh - 116px); max-height: calc(100dvh - 116px);
  overflow: auto; scrollbar-width: none;
}
.attachment-detail-panel :deep(.attachment-preview-media) {
  position: relative; flex: 0 1 auto; min-height: 0; height: min(52vh, 440px); height: min(52dvh, 440px);
  border: 0; border-radius: 4px; background: color-mix(in srgb, var(--settings-muted) 5%, transparent);
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
}
.attachment-preview-media :deep(img) { position: absolute; inset: 0; width: 100%; height: 100%; max-height: 100%; object-fit: contain; }
.attachment-preview-disclosure {
  flex: 0 1 auto; min-height: 0; max-height: min(27vh, 240px); max-height: min(27dvh, 240px);
  overflow: auto; scrollbar-width: none; overscroll-behavior: contain; padding-block-start: 8px;
  border-top: 1px solid var(--settings-border);
}
.attachment-preview-disclosure .attachment-copy { margin-top: 4px; }
@media (max-width: 900px) {
  .attachment-manager { height: auto; min-height: 100%; }
  .attachment-manager-content, .attachment-list-panel { flex: 0 0 auto; width: 100%; overflow: visible; }
  .attachment-list-panel :deep(.attachment-resource-list) { overflow: visible; max-height: none; }
}
@media (max-width: 520px) {
  .attachment-detail-panel :deep(.attachment-preview-media) {
    flex: none; height: auto; max-height: min(52vh, 440px); max-height: min(52dvh, 440px);
  }
  .attachment-detail-panel :deep(.attachment-preview-media:not(:has(img))) { min-height: min(140px, 28dvh); }
  .attachment-preview-media :deep(img) {
    position: static; height: auto; max-height: min(52vh, 440px); max-height: min(52dvh, 440px);
  }
  .attachment-manager-header { flex-flow: column nowrap; align-items: stretch; gap: 8px; }
  .attachment-manager-heading { flex: 0 0 auto; }
  .attachment-manager-heading h3 { font-size: 1.1rem; }
  .attachment-header-actions { align-self: flex-end; max-width: 100%; }
  .attachment-upload { flex: 1 1 auto; min-width: 0; }
  .attachment-toolbar :deep(.n-select) { min-width: 0; }
}
</style>
