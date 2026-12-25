<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NInput, NModal, NRadioButton, NRadioGroup, NTooltip } from 'naive-ui'
import {
  ArrowLeft, Artboard, Calendar, ChevronRight, Database, FileText,
  Folder, LayoutGrid, Paperclip, Pencil, Pin, PinnedOff, Plus, Trash, X,
} from '@vicons/tabler'
import { RouterLink, onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import {
  HOME_PROJECT_LIMIT, PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX, PROJECT_STATUSES, isPrivateProjectReference, isProjectAttachmentKind,
  type Project, type ProjectStatus, type ProjectFinanceSummary, type ProjectReference, type ProjectPickerKind,
} from '../../shared/projects'
import { DiaryAccessContextKey } from '../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../composables/diary/useDiaryAccessSession'
import { requestDiaryEventSearchOpen, requestDiaryTaskSearchOpen } from '../composables/diary/useDiarySearchNavigation'
import { useToast } from '../composables/useToast'
import { useConfirm, type CancellableConfirm } from '../composables/useConfirm'
import { useI18n } from '../composables/useI18n'
import { attachmentFormatLabel, formatAttachmentBytes } from '../lib/attachmentFormat'
import { authFetch } from '../lib/auth-session'
import { boardAssetUrl } from '../features/board/api'
import { ProjectApiError, projectsApi } from '../features/projects/api'
import { todoStatusEmojiSource } from '../features/diary/deadlineReminderAssets'
import { eventEmojiSource } from '../features/diary/eventEmoji'
import { formatLedgerMoney, formatLedgerSignedMoney } from '../features/ledger/money'
import { ledgerTransactionPresentationKind } from '../features/ledger/presentation'
import ProjectResourcePicker from '../features/projects/ProjectResourcePicker.vue'
import ProjectNoteTree from '../features/projects/ProjectNoteTree.vue'
import ProjectFinancePanel from '../features/projects/ProjectFinancePanel.vue'
import ProjectStatusLabel from '../features/projects/ProjectStatusLabel.vue'
import { projectScheduleGroups, scheduleDate } from '../features/projects/projectSchedule'
import { useLocalToday } from '../composables/useLocalToday'

// The route page remains the deep-link entry point. Home supplies an explicit
// identity to render this same workspace inside its modal without navigation.
// The list opens only this same editor for creation, without loading a route or detail.
const props = defineProps<{ projectId?: string; createOnly?: boolean }>()
const emit = defineEmits<{ close: []; changed: []; created: [project: Project] }>()
const embedded = computed(() => props.projectId !== undefined)
// Preset cards are rendered by NModal outside the scoped view. Pass the width directly.
const projectDialogStyle = { width: 'min(480px, calc(100vw - 32px))' }
const { t, locale } = useI18n()
const { confirmCancellable } = useConfirm()
const toast = useToast()
const route = useRoute()
const router = useRouter()
const diary = inject(DiaryAccessContextKey)
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const epoch = () => diary?.session.epoch.value
const id = computed(() => props.projectId ?? (typeof route.params.projectId === 'string' ? route.params.projectId : null))
const project = shallowRef<Project | null>(null)
const projects = shallowRef<Project[]>([])
const publicRows = shallowRef<ProjectReference[]>([])
const financeSummary = shallowRef<ProjectFinanceSummary | null>(null)
const diaryRows = shallowRef<ProjectReference[]>([])
const scheduleState = ref<'loading' | 'ready' | 'failed'>('loading')
const loading = ref(true)
const missing = ref(false)
const failed = ref<'projects.failed' | 'projects.pin_limit' | 'projects.changed' | null>(null)
let read: AbortController | undefined
let privateRead: AbortController | undefined
let mutation: AbortController | undefined
let privateMutation: AbortController | undefined
let disposed = false

const editOpen = ref(false)
const draftName = ref('')
const draftDescription = ref('')
const draftStatus = ref<ProjectStatus>('active')
const editing = ref(false)
let originalDraft = { name: '', description: '', status: 'active' as ProjectStatus }
const dirtyDraft = computed(() => editOpen.value && (draftName.value !== originalDraft.name || draftDescription.value !== originalDraft.description || draftStatus.value !== originalDraft.status))
const confirmationOpen = ref(false)
let pendingConfirm: CancellableConfirm | undefined
const busy = ref(false)
const picker = ref(false)
const pickerKind = ref<ProjectPickerKind>('note')
const key = (row: ProjectReference) => row.kind + ':' + row.id
const groupOrder = ['todo', 'note', 'event', 'ledger', 'board', 'attachment-file'] as const
const modules = [
  { id: 'note', label: 'note', icon: FileText },
  { id: 'schedule', label: 'schedule', icon: Calendar },
  { id: 'finance', label: 'finance', icon: Database },
  { id: 'board', label: 'board', icon: LayoutGrid },
  { id: 'attachments', label: 'attachments', icon: Paperclip },
] as const
const tabs = [{ id: 'all', label: 'everything' }, ...modules] as const
type Category = typeof tabs[number]['id']
const category = ref<Category>('all')
const pickerKindByCategory: Record<Category, ProjectPickerKind> = {
  all: 'todo', note: 'note', schedule: 'todo', finance: 'ledger', board: 'board', attachments: 'attachment-file',
}
const rows = computed(() => [...publicRows.value, ...(unlocked.value ? diaryRows.value : [])])
const groups = computed(() => groupOrder.map(kind => ({
  kind,
  label: kind === 'todo' ? 'todo_heading' : kind === 'event' ? 'schedule' : kind === 'ledger' ? 'linked_finance' : kind === 'attachment-file' ? 'attachments' : kind,
  category: kind === 'todo' || kind === 'event' ? 'schedule' : kind === 'ledger' ? 'finance' : kind === 'attachment-file' ? 'attachments' : kind,
  rows: rows.value.filter(row => (kind === 'attachment-file' ? isProjectAttachmentKind(row.kind) : row.kind === kind) || (kind === 'todo' && row.kind === 'todo-series'))
    .sort((a, b) => Number(a.completed === true) - Number(b.completed === true)),
})))
const noteRows = computed(() => publicRows.value.filter(row => row.kind === 'note'))
const attachmentRows = computed(() => publicRows.value.filter(row => isProjectAttachmentKind(row.kind) && row.attachment))
const scheduleToday = useLocalToday(() => unlocked.value && !!id.value)
watch(scheduleToday, () => void loadPrivate())
const scheduleGroups = computed(() => {
  if (!unlocked.value || category.value !== 'schedule') return []
  const today = scheduleToday.value
  return (['todo', 'event'] as const).map(kind => {
    const group = groups.value.find(group => group.kind === kind)!
    return {
      kind, count: group.rows.length, label: kind === 'todo' ? 'projects.todo_heading' : 'projects.event',
      sections: projectScheduleGroups(kind, group.rows, today),
    }
  })
})
function scheduleDateLabel(row: ProjectReference) {
  const date = scheduleDate(row)
  if (!date) return ''
  if (row.eventSchedule?.ongoing) return t('projects.event_ongoing')
  const today = scheduleToday.value
  const day = date === today ? t('home.today') : date.slice(0, 4) === today.slice(0, 4)
    ? date.slice(5).replace('-', '/') : date.replaceAll('-', '/')
  return row.eventSchedule?.time ? day + ' · ' + row.eventSchedule.time : day
}
const financeRows = computed(() => publicRows.value.filter(row => row.kind === 'ledger' && row.transaction))
const boardRows = computed(() => publicRows.value.filter(row => row.kind === 'board')
  .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || key(a).localeCompare(key(b))))
const counts = computed(() => ({
  note: publicRows.value.filter(row => row.kind === 'note').length,
  schedule: unlocked.value && scheduleState.value === 'ready' ? diaryRows.value.length : null,
  finance: publicRows.value.filter(row => row.kind === 'ledger').length,
  board: publicRows.value.filter(row => row.kind === 'board').length,
  attachments: publicRows.value.filter(row => row.attachment?.available).length,
}))
const overviewOrder = ['todo', 'attachment-file', 'note', 'board', 'event', 'ledger'] as const
const overviewGroups = computed(() => overviewOrder.map(kind => {
  const group = groups.value.find(group => group.kind === kind)!
  const ordered = [...group.rows].sort((a, b) => {
    const byUpdate = (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    const tie = key(a).localeCompare(key(b))
    if (kind === 'todo') return (a.date ?? '9999-99-99').localeCompare(b.date ?? '9999-99-99') || byUpdate || tie
    if (kind === 'event') return (b.date ?? '').localeCompare(a.date ?? '') || byUpdate || tie
    if (kind === 'ledger') return (b.transaction?.at ?? 0) - (a.transaction?.at ?? 0) || byUpdate || tie
    if (kind === 'attachment-file') return Number(!!b.attachment?.available) - Number(!!a.attachment?.available) || byUpdate || tie
    return byUpdate || tie
  })
  return { ...group, locked: group.category === 'schedule' && !unlocked.value,
    count: kind === 'attachment-file' ? counts.value.attachments : group.rows.length, items: ordered }
}))
const ledgerLocale = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const projectDayFormat = computed(() => new Intl.DateTimeFormat(ledgerLocale.value, { month: '2-digit', day: '2-digit' }))
const projectTimeFormat = computed(() => new Intl.DateTimeFormat(ledgerLocale.value, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }))
function boardUpdateLabel(at: number) {
  const date = new Date(at)
  const label = date.getFullYear() === new Date().getFullYear()
    ? projectDayFormat.value.format(date)
    : new Intl.DateTimeFormat(ledgerLocale.value, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  return t('projects.board_updated', { date: label })
}
function updateLabel(at: number) {
  const date = new Date(at)
  const now = new Date()
  const label = date.toDateString() === now.toDateString() ? t('home.today') : projectDayFormat.value.format(date)
  return label + ' ' + projectTimeFormat.value.format(date)
}
function ledgerRowAmount(transaction: NonNullable<ProjectReference['transaction']>) {
  return transaction.type === 'income' || transaction.type === 'expense'
    ? formatLedgerSignedMoney(transaction.amountMinor, transaction.currency, ledgerLocale.value)
    : formatLedgerMoney(transaction.amountMinor, transaction.currency, ledgerLocale.value)
}
const preview = ref<{ title: string; url: string } | null>(null)
let previewRequest: AbortController | undefined
function closePreview() {
  previewRequest?.abort()
  if (preview.value) URL.revokeObjectURL(preview.value.url)
  preview.value = null
}
async function openAttachment(row: ProjectReference) {
  if (!id.value || !row.attachment?.available) return
  const image = row.attachment.mimeType.startsWith('image/')
  const url = projectsApi.attachmentUrl(id.value, row, image)
  closePreview()
  const active = new AbortController()
  previewRequest = active
  try {
    const response = await authFetch(url, { signal: active.signal, cache: 'no-store' })
    if (!response.ok) throw new Error('Attachment unavailable')
    const blob = await response.blob()
    if (active.signal.aborted) return
    if (image) {
      preview.value = { title: row.title, url: URL.createObjectURL(new Blob([blob], { type: row.attachment.mimeType })) }
    } else {
      const downloadUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = downloadUrl
      link.download = row.title
      link.click()
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 1_000)
    }
  } catch { if (!active.signal.aborted) toast.error(t('projects.failed')) }
}
const failedThumbnails = shallowRef(new Set<string>())
function markThumbnailFailed(assetId: string) {
  failedThumbnails.value = new Set([...failedThumbnails.value, assetId])
}
function rowIcon(row: ProjectReference) {
  if (isProjectAttachmentKind(row.kind)) return Paperclip
  if (row.kind === 'note') return FileText
  if (row.kind === 'board') return LayoutGrid
  if (row.kind === 'ledger') return Database
  return Calendar
}
function todoEmoji(row: ProjectReference): string | undefined {
  return row.kind === 'todo' || row.kind === 'todo-series' ? todoStatusEmojiSource(row.completed === true) : undefined
}
function overviewIsButton(row: ProjectReference) { return !!row.attachment || isPrivateProjectReference(row.kind) }
function openOverviewRow(row: ProjectReference) {
  if (row.attachment) void openAttachment(row)
  else if (isPrivateProjectReference(row.kind)) void openDiary(row)
}
const linked = computed(() => new Set(rows.value.map(key)))

function openEdit(existing?: Project) {
  failed.value = null
  editing.value = !!existing
  draftName.value = existing?.name ?? ''
  draftDescription.value = existing?.description ?? ''
  draftStatus.value = existing?.status ?? 'active'
  originalDraft = { name: draftName.value, description: draftDescription.value, status: draftStatus.value }
  editOpen.value = true
}

async function askConfirmation(message: string): Promise<boolean> {
  if (pendingConfirm || disposed) return false
  const active = confirmCancellable(message)
  pendingConfirm = active
  confirmationOpen.value = true
  try {
    return await active.promise && !disposed
  } finally {
    if (pendingConfirm === active) {
      pendingConfirm = undefined
      confirmationOpen.value = false
    }
  }
}
async function allowEditLeave(): Promise<boolean> {
  if (editOpen.value && (busy.value || confirmationOpen.value)) return false
  return !dirtyDraft.value || await askConfirmation(t('projects.discard_edit'))
}
async function requestEditClose() {
  if (await allowEditLeave()) editOpen.value = false
}
function canDismiss(): boolean {
  return !busy.value && !editOpen.value && !picker.value && !preview.value && !confirmationOpen.value
}
function requestClose() {
  if (canDismiss()) emit('close')
}
defineExpose({ canDismiss })
onBeforeRouteLeave(to => to.name === 'login' || to.name === 'setup' ? true : allowEditLeave())
onBeforeRouteUpdate((to, from) => to.params.projectId !== from.params.projectId ? allowEditLeave() : true)

async function load() {
  read?.abort()
  const active = new AbortController()
  read = active
  const identity = id.value
  loading.value = true
  failed.value = null
  missing.value = false
  try {
    if (identity) {
      const result = await projectsApi.detail(identity, active.signal)
      if (active.signal.aborted || id.value !== identity) return
      project.value = result.project
      publicRows.value = result.references
      financeSummary.value = result.financeSummary ?? null
      void loadPrivate()
    } else {
      const result = await projectsApi.list(active.signal)
      if (!active.signal.aborted && id.value === null) projects.value = result.projects
    }
  } catch (error) {
    if (active.signal.aborted) return
    missing.value = error instanceof ProjectApiError && error.status === 404
    failed.value = missing.value ? null : 'projects.failed'
  } finally {
    if (!active.signal.aborted) loading.value = false
  }
}

async function loadPrivate() {
  privateRead?.abort()
  if (!unlocked.value || !id.value || !project.value || disposed) return
  const active = new AbortController()
  const identity = id.value
  const generation = epoch()
  privateRead = active
  scheduleState.value = 'loading'
  const current = () => privateRead === active && !active.signal.aborted && id.value === identity
    && unlocked.value && generation === epoch()
  try {
    const result = await projectsApi.diary(identity, active.signal)
    if (!current()) return
    diaryRows.value = result.references
    scheduleState.value = 'ready'
  } catch {
    if (!current()) return
    diaryRows.value = []
    scheduleState.value = 'failed'
  } finally {
    if (privateRead === active) privateRead = undefined
  }
}

function clearPrivate() {
  privateRead?.abort()
  privateRead = undefined
  privateMutation?.abort()
  privateMutation = undefined
  scheduleState.value = 'loading'
  diaryRows.value = []
}
const stopTeardown = subscribeDiaryTeardown(clearPrivate)
watch([unlocked, epoch], ([allowed]) => {
  clearPrivate()
  if (allowed) void loadPrivate()
}, { flush: 'sync' })

watch(id, () => {
  closePreview()
  mutation?.abort()
  mutation = undefined
  busy.value = false
  clearPrivate()
  project.value = null
  category.value = 'all'
  failedThumbnails.value = new Set()
  publicRows.value = []
  financeSummary.value = null
  picker.value = false
  editOpen.value = false
  if (props.createOnly) openEdit()
  else void load()
}, { immediate: true, flush: 'sync' })
watch(() => [route.name, route.query.create], ([name, create]) => {
  if (embedded.value || props.createOnly || name !== 'projects' || create !== '1') return
  openEdit()
  void router.replace({ name: 'projects' })
}, { immediate: true })
onBeforeUnmount(() => {
  disposed = true
  pendingConfirm?.cancel()
  closePreview()
  read?.abort()
  mutation?.abort()
  clearPrivate()
  stopTeardown()
})

async function mutate(action: (signal: AbortSignal) => Promise<void>, privateAction = false) {
  if (busy.value || (privateAction && !unlocked.value) || disposed) return
  const active = new AbortController()
  mutation = active
  if (privateAction) privateMutation = active
  busy.value = true
  failed.value = null
  try {
    await action(active.signal)
  } catch (error) {
    if (active.signal.aborted) return
    const code = error instanceof ProjectApiError ? error.code : undefined
    failed.value = code === 'project-pin-limit' ? 'projects.pin_limit'
      : code === 'project-changed' ? 'projects.changed' : 'projects.failed'
  } finally {
    if (mutation === active) {
      busy.value = false
      mutation = undefined
    }
    if (privateMutation === active) privateMutation = undefined
  }
}

function save() {
  const previous = project.value
  const fields = { name: draftName.value.trim(), description: draftDescription.value.trim(), status: draftStatus.value }
  if (!fields.name) return
  void mutate(async signal => {
    if (editing.value && previous) {
      const result = await projectsApi.update(previous.id, { ...fields, expected: originalDraft }, signal)
      if (!signal.aborted) {
        project.value = result.project
        editOpen.value = false
        emit('changed')
      }
    } else {
      const result = await projectsApi.create({ ...fields, pinned: false }, signal)
      if (!signal.aborted) {
        editOpen.value = false
        if (props.createOnly) emit('created', result.project)
        else await router.push({ name: 'project-detail', params: { projectId: result.project.id } })
      }
    }
    if (!signal.aborted) editOpen.value = false
  })
}
function togglePin() {
  const current = project.value
  if (!current) return
  void mutate(async signal => {
    const result = await projectsApi.update(current.id, { pinned: !current.pinned }, signal)
    if (!signal.aborted) {
      project.value = result.project
      emit('changed')
    }
  })
}
async function deleteProject() {
  const current = project.value
  if (!current || !(await askConfirmation(t('projects.confirm_delete'))) || project.value?.id !== current.id) return
  void mutate(async signal => {
    await projectsApi.delete(current.id, signal)
    if (!signal.aborted) {
      emit('changed')
      if (embedded.value) {
        editOpen.value = false
        emit('close')
      } else await router.push({ name: 'projects' })
    }
  })
}
function unlinkReference(row: ProjectReference) {
  const projectId = id.value
  if (!projectId) return
  const privateAction = isPrivateProjectReference(row.kind)
  void mutate(async signal => {
    await projectsApi.reference(projectId, row, false, signal)
    if (!signal.aborted) {
      emit('changed')
      if (privateAction) await loadPrivate()
      else await load()
    }
  }, privateAction)
}

function pickerChanged(publicChanged: boolean, privateChanged: boolean) {
  emit('changed')
  if (publicChanged) void load()
  else if (privateChanged) void loadPrivate()
}

async function showPicker() {
  if (!canDismiss()) return
  const identity = id.value
  const section = category.value
  const choice = pickerKindByCategory[section]
  // All is a general resource entry. When Diary is locked, the picker uses
  // its existing public fallback; only an explicit Schedule entry asks to unlock.
  if (section === 'schedule' && !unlocked.value) {
    if (!await diary?.requestAccess() || !unlocked.value) return
  }
  if (disposed || id.value !== identity || category.value !== section || !canDismiss()) return
  pickerKind.value = choice
  picker.value = true
}


async function openDiary(row: ProjectReference) {
  if (!unlocked.value) return
  const generation = epoch()
  if (await router.push({ name: 'diary' }).catch(() => true)) return
  await nextTick()
  if (route.name !== 'diary' || !unlocked.value || generation !== epoch()) return
  if (row.kind === 'event') requestDiaryEventSearchOpen({ eventId: row.id, date: null })
  else if (row.kind === 'todo-series') requestDiaryTaskSearchOpen({ seriesId: row.id, date: null })
  else requestDiaryTaskSearchOpen({ taskId: row.id, date: null })
}

function sourceLocation(row: ProjectReference) {
  if (row.kind === 'ledger') return { name: 'ledger-transactions', query: { transactionId: row.id } }
  return row.kind === 'note'
    ? { name: 'note-editor', params: { noteId: row.id } }
    : { name: 'board-editor', params: { boardId: row.id } }
}
</script>

<template>
  <article class="project-page" :class="{ 'project-page--dialog': embedded }" :style="props.createOnly ? { display: 'contents' } : undefined">
    <template v-if="!props.createOnly">
    <nav v-if="!embedded" class="project-crumbs" :aria-label="t('projects.title')">
      <RouterLink class="project-back" :to="{ name: id ? 'projects' : 'home' }">
        <NIcon :component="ArrowLeft" :size="18" aria-hidden="true" />
        {{ t(id ? 'projects.title' : 'home.title') }}
      </RouterLink>
      <template v-if="project">
        <NIcon :component="ChevronRight" :size="14" aria-hidden="true" />
        <strong aria-current="page">{{ project.name }}</strong>
      </template>
    </nav>

    <header v-if="!id" class="project-heading">
      <h1>{{ t('projects.title') }}</h1>
      <NButton size="small" secondary @click="openEdit()">{{ t('projects.create') }}</NButton>
    </header>

    <div v-if="embedded && !project" class="project-loading-tools">
      <NButton quaternary circle :aria-label="t('projects.close')" :disabled="!canDismiss()" @click="requestClose"><NIcon :component="X" :size="21" aria-hidden="true" /></NButton>
    </div>
    <p v-if="missing" role="status">{{ t('projects.not_found') }}</p>
    <p v-else-if="failed" role="status">{{ t(failed, { count: HOME_PROJECT_LIMIT }) }}</p>
    <p v-else-if="loading && !project" role="status">{{ t('projects.load') }}</p>

    <template v-if="!id && !loading">
      <ul v-if="projects.length" class="project-list">
        <li v-for="item in projects" :key="item.id">
          <RouterLink :to="{ name: 'project-detail', params: { projectId: item.id } }">{{ item.name }}</RouterLink>
          <ProjectStatusLabel :status="item.status" />
        </li>
      </ul>
      <p v-else-if="!failed" class="project-muted">{{ t('projects.empty') }}</p>
    </template>

    <template v-if="project">
      <header class="project-header">
        <span class="project-emblem"><NIcon :component="Folder" :size="embedded ? 24 : 30" aria-hidden="true" /></span>
        <div class="project-title">
          <div class="project-title-line">
            <h1>{{ project.name }}</h1>
            <ProjectStatusLabel :status="project.status" />
          </div>
          <p v-if="project.description" class="project-description">{{ project.description }}</p>
        </div>
        <div class="project-actions">
          <NTooltip>
            <template #trigger>
              <NButton quaternary :circle="embedded" :disabled="!canDismiss()" :aria-label="t('projects.add')" @click="showPicker">
                <NIcon :component="Plus" :size="21" aria-hidden="true" />
              </NButton>
            </template>
            {{ t('projects.add') }}
          </NTooltip>
          <NTooltip>
            <template #trigger>
              <NButton quaternary :circle="embedded" :disabled="busy" :aria-label="t(project.pinned ? 'projects.unpin' : 'projects.pin')"
                :aria-pressed="project.pinned" @click="togglePin">
                <NIcon :component="project.pinned ? PinnedOff : Pin" :size="22" aria-hidden="true" />
              </NButton>
            </template>
            {{ t(project.pinned ? 'projects.unpin' : 'projects.pin') }}
          </NTooltip>
          <template v-if="embedded">
            <NTooltip>
              <template #trigger>
                <NButton quaternary circle :aria-label="t('projects.edit_project')" :disabled="!canDismiss()" @click="openEdit(project)">
                  <NIcon :component="Pencil" :size="21" aria-hidden="true" />
                </NButton>
              </template>
              {{ t('projects.edit_project') }}
            </NTooltip>
            <NTooltip>
              <template #trigger>
                <NButton quaternary circle :aria-label="t('projects.remove')" :disabled="!canDismiss()" @click="deleteProject">
                  <NIcon :component="Trash" :size="21" aria-hidden="true" />
                </NButton>
              </template>
              {{ t('projects.remove') }}
            </NTooltip>
          </template>
          <NButton v-if="embedded" quaternary circle :aria-label="t('projects.close')" :disabled="!canDismiss()" @click="requestClose">
            <NIcon :component="X" :size="21" aria-hidden="true" />
          </NButton>
        </div>
      </header>

      <nav class="project-tabs" :aria-label="t('projects.sections')">
        <button v-for="tab in tabs" :key="tab.id" class="project-tab" type="button" :aria-pressed="category === tab.id" @click="category = tab.id">
          <NIcon v-if="'icon' in tab" :component="tab.icon" :size="21" aria-hidden="true" />
          {{ t(`projects.${tab.label}`) }}
          <span v-if="tab.id !== 'all' && counts[tab.id] !== null" class="project-count">{{ counts[tab.id] }}</span>
        </button>
      </nav>

      <div class="project-scroll" :tabindex="embedded ? 0 : undefined" :aria-label="embedded ? t('projects.detail') : undefined">
      <div v-if="category === 'all'" class="project-grid project-grid--all">
        <section v-for="group in overviewGroups" :key="group.kind" class="project-panel" :data-project-group="group.kind"
          :aria-labelledby="`project-group-${group.kind}`">
          <header class="project-panel-heading">
            <h2 :id="`project-group-${group.kind}`">{{ t(`projects.${group.label}`) }}</h2>
            <span v-if="!group.locked && (group.category !== 'schedule' || scheduleState === 'ready')" class="project-count">{{ group.count }}</span>
          </header>
          <p v-if="group.category === 'schedule' && !group.locked && scheduleState !== 'ready'" class="project-muted project-empty" role="status">
            {{ t(scheduleState === 'failed' ? 'projects.schedule_failed' : 'projects.load') }}
            <NButton v-if="scheduleState === 'failed'" text size="small" @click="loadPrivate">{{ t('home.retry') }}</NButton>
          </p>
          <ul v-else-if="!group.locked && group.items.length" class="project-rows project-overview-rows" tabindex="0"
            :aria-labelledby="`project-group-${group.kind}`">
            <li v-for="row in group.items" :key="key(row)" class="project-row">
              <component :is="overviewIsButton(row) ? 'button' : RouterLink" class="project-target project-row-source"
                v-bind="overviewIsButton(row) ? { type: 'button', disabled: row.attachment?.available === false } : { to: sourceLocation(row) }"
                :title="row.title" :aria-label="row.completed ? row.title + ' · ' + t('projects.completed') : row.title" @click="openOverviewRow(row)">
                <span class="project-overview-icon" :data-module="group.kind">
                  <img v-if="todoEmoji(row)" :src="todoEmoji(row)" alt="" width="20" height="20" class="project-row-emoji" />
                  <span v-else-if="row.emoji" class="project-row-emoji" aria-hidden="true">{{ row.emoji }}</span>
                  <NIcon v-else :component="rowIcon(row)" :size="20" aria-hidden="true" />
                </span>
                <span v-if="row.completed" class="sr-only">{{ t('projects.completed') }}</span>
                <span class="project-row-title" :class="{ 'project-task-completed': row.completed }">{{ row.title }}</span>
                <span v-if="row.transaction" class="project-overview-amount" :class="`is-${ledgerTransactionPresentationKind(row.transaction)}`">{{ ledgerRowAmount(row.transaction) }}</span>
                <span v-else-if="row.attachment" class="project-attachment-meta">{{ row.attachment.available ? formatAttachmentBytes(row.attachment.byteSize) : t('projects.attachment_unavailable') }}</span>
                <time v-else-if="row.date" :datetime="row.date">{{ row.date.slice(5).replace('-', '/') }}</time>
                <time v-else-if="row.updatedAt !== undefined" :datetime="new Date(row.updatedAt).toISOString()">{{ updateLabel(row.updatedAt) }}</time>
              </component>
              <NButton size="tiny" quaternary class="project-unlink" :disabled="busy" :aria-label="t('projects.unlink') + ': ' + row.title" @click="unlinkReference(row)">
                <NIcon :component="X" :size="15" aria-hidden="true" />
              </NButton>
            </li>
          </ul>
          <p v-else-if="group.locked" class="project-muted project-empty">{{ t('projects.diary_locked') }}</p>
          <p v-else class="project-muted project-empty">{{ t(group.kind === 'todo' ? 'projects.todo_empty' : 'projects.no_content') }}</p>
        </section>
      </div>
      <div v-else-if="category === 'schedule'" class="project-grid project-grid--schedule">
        <section v-for="group in scheduleGroups" :key="group.kind" class="project-panel project-schedule-panel" :data-project-group="group.kind"
          :aria-labelledby="`project-group-${group.kind}`">
          <header class="project-panel-heading">
            <h2 :id="`project-group-${group.kind}`">{{ t(group.label) }}</h2>
            <span v-if="scheduleState === 'ready'" class="project-count">{{ group.count }}</span>
          </header>
          <p v-if="scheduleState !== 'ready'" class="project-muted project-empty" role="status">
            {{ t(scheduleState === 'failed' ? 'projects.schedule_failed' : 'projects.load') }}
            <NButton v-if="scheduleState === 'failed'" text size="small" @click="loadPrivate">{{ t('home.retry') }}</NButton>
          </p>
          <div v-else-if="group.sections.length" class="project-schedule-list" tabindex="0" :aria-labelledby="`project-group-${group.kind}`">
            <section v-for="section in group.sections" :key="section.label" class="project-schedule-section">
              <h3>{{ t(section.label) }}</h3>
              <ul class="project-rows">
                <li v-for="row in section.rows" :key="key(row)" class="project-row">
                  <button type="button" class="project-target project-row-source" :title="row.title"
                    :aria-label="row.completed ? row.title + ' · ' + t('projects.completed') : row.title" @click="openDiary(row)">
                    <img v-if="todoEmoji(row)" :src="todoEmoji(row)" alt="" width="20" height="20" class="project-row-emoji">
                    <img v-else-if="eventEmojiSource(row.emoji ?? '')" :src="eventEmojiSource(row.emoji ?? '')" alt="" width="20" height="20" class="project-row-emoji">
                    <span v-else-if="row.emoji" class="project-row-emoji" aria-hidden="true">{{ row.emoji }}</span>
                    <NIcon v-else :component="rowIcon(row)" :size="20" aria-hidden="true" />
                    <span class="project-row-title" :class="{ 'project-task-completed': row.completed }">{{ row.title }}</span>
                    <time v-if="scheduleDate(row)" :datetime="scheduleDate(row) ?? undefined">{{ scheduleDateLabel(row) }}</time>
                  </button>
                  <NButton size="tiny" quaternary class="project-unlink" :disabled="busy" :aria-label="t('projects.unlink') + ': ' + row.title" @click="unlinkReference(row)">
                    <NIcon :component="X" :size="15" aria-hidden="true" />
                  </NButton>
                </li>
              </ul>
            </section>
          </div>
          <p v-else class="project-muted project-empty">{{ t(group.kind === 'todo' ? 'projects.todo_empty' : 'projects.no_content') }}</p>
        </section>
        <section v-if="!unlocked" class="project-panel project-schedule-locked">
          <header class="project-panel-heading"><h2>{{ t('projects.schedule') }}</h2></header>
          <p class="project-muted project-empty">{{ t('projects.no_content') }}</p>
        </section>
      </div>
      <ProjectFinancePanel v-else-if="category === 'finance'" :rows="financeRows" :summary="financeSummary"
        :locale="ledgerLocale" :busy="busy" @activate="row => router.push(sourceLocation(row))" @unlink="unlinkReference" />
      <section v-else-if="category === 'board'" class="project-board-region" data-project-group="board" :aria-label="t('projects.board')">
        <ul v-if="boardRows.length" class="project-boards project-rows" tabindex="0" :aria-label="t('projects.board')">
          <li v-for="row in boardRows" :key="key(row)" class="project-board-card">
            <RouterLink class="project-board" :to="sourceLocation(row)" :title="row.title" :aria-label="row.title">
              <span class="project-board-image" aria-hidden="true">
                <img v-if="row.thumbnailAssetId && !failedThumbnails.has(row.thumbnailAssetId)" :src="boardAssetUrl(row.thumbnailAssetId)"
                  alt="" loading="lazy" @error="markThumbnailFailed(row.thumbnailAssetId)" />
                <NIcon v-else :component="Artboard" :size="28" />
              </span>
              <span class="project-board-caption">
                <span class="project-row-title">{{ row.title }}</span>
                <time v-if="row.updatedAt !== undefined" :datetime="new Date(row.updatedAt).toISOString()">{{ boardUpdateLabel(row.updatedAt) }}</time>
              </span>
            </RouterLink>
            <NButton size="tiny" quaternary class="project-unlink" :disabled="busy"
              :aria-label="t('projects.unlink') + ': ' + row.title" @click="unlinkReference(row)">
              <NIcon :component="X" :size="15" aria-hidden="true" />
            </NButton>
          </li>
        </ul>
        <p v-else class="project-panel project-muted project-empty">{{ t('projects.no_content') }}</p>
      </section>
      <section v-else-if="category === 'attachments'" class="project-attachment-region" data-project-group="attachment-file" :aria-label="t('projects.attachments')">
        <div v-if="attachmentRows.length" class="project-attachment-table">
          <div class="project-attachment-heading">
            <div class="project-attachment-columns">
              <span>{{ t('attachments.detail.name') }}</span>
              <span>{{ t('projects.attachment_type') }}</span>
              <span class="project-attachment-size">{{ t('attachments.detail.size') }}</span>
            </div>
            <span class="project-attachment-action-space" aria-hidden="true"></span>
          </div>
          <ul class="project-attachment-list project-rows" tabindex="0" :aria-label="t('attachments.list_label')">
            <li v-for="row in attachmentRows" :key="key(row)" class="project-row project-attachment-row">
              <button type="button" class="project-target project-attachment-columns project-attachment-source"
                :title="row.title" :aria-label="row.title" :aria-describedby="'project-file-type-' + key(row) + ' project-file-size-' + key(row)"
                :disabled="!row.attachment?.available" @click="openAttachment(row)">
                <span class="project-attachment-name">
                  <NIcon :component="Paperclip" :size="20" aria-hidden="true" />
                  <span class="project-row-title">{{ row.title }}</span>
                </span>
                <span :id="'project-file-type-' + key(row)" class="project-attachment-type">
                  {{ attachmentFormatLabel({ displayName: row.attachment?.name, mimeType: row.attachment?.mimeType }) ?? t('attachments.type.file') }}
                </span>
                <span :id="'project-file-size-' + key(row)" class="project-attachment-size" :title="row.attachment?.available ? undefined : t('projects.attachment_unavailable')">
                  {{ row.attachment?.available ? formatAttachmentBytes(row.attachment.byteSize) : t('projects.attachment_unavailable') }}
                </span>
              </button>
              <NButton size="tiny" quaternary class="project-unlink" :disabled="busy"
                :aria-label="t('projects.unlink') + ': ' + row.title" @click="unlinkReference(row)">
                <NIcon :component="X" :size="15" aria-hidden="true" />
              </NButton>
            </li>
          </ul>
        </div>
        <p v-else class="project-panel project-muted project-empty">{{ t('projects.no_content') }}</p>
      </section>
      <div v-else-if="category === 'note'" class="project-grid project-grid--notes">
        <div class="project-main">
          <section class="project-panel project-note-panel" data-project-group="note" :aria-label="t('projects.note')">
            <ProjectNoteTree v-if="noteRows.length" :references="noteRows" :busy="busy" @unlink="unlinkReference" />
            <p v-else class="project-muted project-empty">{{ t('projects.no_content') }}</p>
          </section>
        </div>
      </div>
      </div>
      <footer v-if="!embedded" class="project-footer">
        <NButton size="small" quaternary :disabled="busy" @click="openEdit(project)">{{ t('projects.edit') }}</NButton>
        <NButton size="small" type="error" quaternary :disabled="busy" @click="deleteProject">{{ t('projects.remove') }}</NButton>
      </footer>
    </template>

    </template>
    <NModal :show="editOpen" preset="card" :style="projectDialogStyle" :title="t(editing ? 'projects.edit' : 'projects.create')" :aria-label="t(editing ? 'projects.edit' : 'projects.create')"
      :mask-closable="!busy && !confirmationOpen" :close-on-esc="!busy && !confirmationOpen" :closable="!busy && !confirmationOpen"
      @update:show="value => { if (!value) void requestEditClose() }" @after-leave="() => { if (props.createOnly) emit('close') }">
      <form class="project-form" @submit.prevent="save">
        <label>
          {{ t('projects.name') }}
          <NInput v-model:value="draftName" :maxlength="PROJECT_NAME_MAX" :input-props="{ 'aria-label': t('projects.name') }" autofocus />
        </label>
        <label>
          {{ t('projects.description') }}
          <NInput v-model:value="draftDescription" type="textarea" :maxlength="PROJECT_DESCRIPTION_MAX" :input-props="{ 'aria-label': t('projects.description') }" />
        </label>
        <div class="project-status-field">
          <span id="project-status-label">{{ t('projects.status') }}</span>
          <NRadioGroup v-model:value="draftStatus" class="project-status-options" :disabled="busy" aria-labelledby="project-status-label"
            :theme-overrides="{ buttonColorActive: 'color-mix(in srgb, var(--nuvyn-accent) 12%, var(--nuvyn-surface-1))', buttonTextColorActive: 'var(--nuvyn-text-1)' }">
            <NRadioButton v-for="status in PROJECT_STATUSES" :key="status" :value="status">{{ t('projects.status.' + status) }}</NRadioButton>
          </NRadioGroup>
        </div>
        <p v-if="failed" role="status">{{ t(failed, { count: HOME_PROJECT_LIMIT }) }}</p>
        <div class="project-form-actions">
          <NButton :disabled="busy || confirmationOpen" @click="requestEditClose">{{ t('projects.cancel') }}</NButton>
          <NButton type="primary" attr-type="submit" :disabled="!draftName.trim() || busy" :loading="busy">{{ t('projects.save') }}</NButton>
        </div>
      </form>
    </NModal>

    <NModal :show="!!preview" preset="card" :style="projectDialogStyle" :title="preview?.title" :aria-label="preview?.title" @update:show="value => { if (!value) closePreview() }">
      <img v-if="preview" :src="preview.url" :alt="preview.title" class="project-preview-image" />
    </NModal>
    <ProjectResourcePicker v-if="picker && id" :project-id="id" :initial-kind="pickerKind" :linked="linked"
      @close="picker = false" @changed="pickerChanged" />
  </article>
</template>

<style scoped>
.project-page { max-width: 1540px; margin-inline: auto; padding: 20px clamp(24px, 5.25vw, 84px) 30px; }
.project-page--dialog {
  box-sizing: border-box; display: flex; flex-direction: column; flex: 1 1 auto;
  min-height: 0; min-width: 0; width: 100%; max-height: min(47.5rem, 85dvh); padding: 20px 24px;
}
.project-page--dialog .project-header { flex: none; margin: 0 0 12px; gap: 14px; }
.project-page--dialog .project-title { flex: 1; }
.project-page--dialog .project-title h1 { font-size: 1.5rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-page--dialog .project-emblem { width: 48px; height: 48px; }
.project-page--dialog .project-description {
  font-size: .86rem; margin-top: 3px; display: -webkit-box; -webkit-box-orient: vertical;
  -webkit-line-clamp: 2; overflow: hidden;
}
.project-page--dialog .project-actions { gap: 4px; }
.project-page--dialog .project-tabs { flex: none; margin-bottom: 12px; }
.project-page--dialog .project-tabs .project-tab { flex: 1 1 0; padding: 10px 5px; gap: 5px; }
.project-page--dialog .project-scroll {
  flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none;
}
.project-page--dialog .project-scroll::-webkit-scrollbar { display: none; }
.project-page--dialog .project-grid { gap: 12px; }
.project-page--dialog .project-panel { padding: 10px 14px 12px; }
.project-page--dialog .project-panel-heading h2 { font-size: 1.03rem; }
.project-page--dialog .project-main { gap: 10px; }
.project-loading-tools { display: flex; justify-content: flex-end; }
@media (max-width: 850px) {
  .project-page--dialog { padding-inline: 12px; }
  .project-page--dialog .project-tabs { overflow-x: auto; scrollbar-width: none; }
  .project-page--dialog .project-tabs .project-tab { flex: 0 0 auto; padding-inline: 10px; }
}
.project-crumbs, .project-back { display: flex; align-items: center; gap: 12px; }
.project-crumbs { min-height: 26px; font-size: .92rem; }
.project-crumbs strong { min-width: 0; overflow: hidden; color: var(--text-h); text-overflow: ellipsis; white-space: nowrap; }
.project-back { color: var(--text); text-decoration: none; white-space: nowrap; }
.project-back:hover, .project-list a:hover { color: var(--accent); }
.project-heading { margin: 18px 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.project-heading h1, .project-title h1 { margin: 0; color: var(--text-h); font-size: 2rem; line-height: 1.15; overflow-wrap: anywhere; }
.project-header { display: flex; align-items: center; gap: 16px; margin-block: 22px 14px; }
.project-title { min-width: 0; }
.project-title-line { display: flex; align-items: center; gap: 10px; min-width: 0; }
.project-title-line h1 { min-width: 0; }
.project-emblem { display: grid; place-items: center; width: 66px; height: 66px; flex: none; border: 1px solid var(--border); border-radius: 50%; color: var(--text-h); }
.project-description { margin: 5px 0 0; color: var(--text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
.project-actions { display: flex; align-items: center; gap: 10px; margin-inline-start: auto; flex: none; }
.project-tabs { display: flex; border-bottom: 1px solid var(--border); margin-bottom: 16px; }
.project-tabs .project-tab {
  display: flex; justify-content: center; align-items: center; gap: 9px; padding: 13px clamp(12px, 2.2vw, 34px); min-width: 0;
  color: var(--text-muted); background: none; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px;
  font: inherit; white-space: nowrap; cursor: pointer;
}
.project-tabs .project-tab:hover { color: var(--text-h); }
.project-tabs .project-tab[aria-pressed='true'] { color: var(--text-h); font-weight: 700; border-bottom-color: currentColor; }
.project-grid { display: grid; gap: 16px; align-items: stretch; }
.project-page--dialog .project-grid--notes { display: flex; flex-direction: column; max-height: 100%; min-height: 0; }
.project-grid--notes .project-main { display: flex; flex-direction: column; min-height: 0; }
.project-note-panel { display: flex; flex-direction: column; min-height: 0; }
.project-grid--schedule { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; min-height: 0; }
.project-page--dialog .project-grid--schedule { max-height: 100%; grid-template-rows: minmax(0, 1fr); gap: 16px; }
.project-schedule-locked { grid-column: 1 / -1; }
.project-schedule-panel { display: flex; flex-direction: column; min-height: 0; max-height: 100%; }
.project-schedule-panel .project-panel-heading { flex: none; margin-bottom: 9px; }
.project-schedule-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain; }
.project-schedule-list::-webkit-scrollbar { display: none; }
.project-schedule-section + .project-schedule-section { margin-top: 14px; }
.project-schedule-section h3 { margin: 7px 3px 4px; color: var(--text-muted); font-size: .8rem; font-weight: 550; }
.project-schedule-panel .project-row-source { box-sizing: border-box; gap: 10px; min-height: 42px; border-radius: 6px; }
.project-schedule-panel .project-row-source:hover { background: var(--bg-soft); color: var(--text-h); }
.project-schedule-panel .project-row-title { flex: 1; min-width: 0; }
@media (max-width: 680px) {
  .project-page--dialog .project-grid--schedule, .project-grid--schedule { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; max-height: none; }
}

.project-main { display: grid; min-width: 0; gap: 14px; grid-auto-rows: max-content; }
.project-panel { box-sizing: border-box; min-width: 0; border: 1px solid var(--border); background: var(--bg); border-radius: 12px; padding: 12px clamp(12px, 1.55vw, 22px) 14px; }
.project-panel-heading { display: flex; align-items: center; gap: 11px; min-height: 29px; margin-bottom: 4px; }
.project-panel-heading h2 { color: var(--text-h); font-size: 1.17rem; margin: 0; line-height: 1.3; }
.project-count, .project-row time { font-variant-numeric: tabular-nums; }
.project-count, .project-muted, .project-row time { color: var(--text-muted); }
.project-empty { font-size: .88rem; margin: 9px 0 2px; }
.project-rows, .project-list { padding: 0; margin: 0; list-style: none; }
.project-row { position: relative; min-width: 0; display: flex; align-items: stretch; border-bottom: 1px solid var(--border); }
.project-row:last-child { border-bottom: 0; }
.project-target, .project-list a, .project-board { color: var(--text); background: none; border: 0; font: inherit; text-decoration: none; text-align: start; }
.project-target { cursor: pointer; }
.project-row-source { display: flex; flex: 1; width: 100%; min-width: 0; gap: 10px; align-items: center; min-height: 42px; padding: 5px 4px; }
.project-row-source > .n-icon, .project-row-emoji { width: 20px; flex: none; text-align: center; }
.project-row-source:hover, .project-board:hover { color: var(--accent); }
.project-row-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-row time { margin-inline-start: auto; flex: none; white-space: nowrap; font-size: .8rem; }
.project-attachment-meta { margin-inline-start: auto; flex: none; color: var(--text-muted); font-size: .8rem; font-variant-numeric: tabular-nums; }
.project-preview-image { max-width: 100%; max-height: 65dvh; display: block; margin: auto; object-fit: contain; }
.project-task-completed { text-decoration: line-through; color: var(--text-muted); }
.project-unlink { width: 24px; align-self: center; color: var(--text-muted); opacity: 0; }
.project-row:hover .project-unlink, .project-row:focus-within .project-unlink { opacity: 1; }
.project-board-region { display: flex; flex-direction: column; min-height: 0; max-height: 100%; }
.project-boards {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px;
  align-content: start; flex: 1 1 auto; min-height: 0; overflow-y: auto;
  scrollbar-width: none; overscroll-behavior: contain; outline-offset: -1px;
}
.project-boards::-webkit-scrollbar { display: none; }
.project-board-card { position: relative; min-width: 0; border: 1px solid var(--border); border-radius: 12px; background: var(--bg); }
.project-board { display: flex; flex-direction: column; min-width: 0; border-radius: 11px; outline-offset: -1px; }
.project-board-image {
  display: grid; place-items: center; aspect-ratio: 16 / 9; min-width: 0; background: var(--bg-soft);
  border-radius: 11px 11px 0 0; color: var(--text-muted); overflow: hidden;
}
.project-board-image img { width: 100%; height: 100%; min-height: 0; object-fit: contain; }
.project-board-caption {
  box-sizing: border-box; display: flex; flex-direction: column; justify-content: center; gap: 4px; min-height: 58px;
  border-top: 1px solid var(--border); padding: 8px 13px; border-radius: 0 0 11px 11px;
}
.project-board-caption .project-row-title { font-size: .95rem; font-weight: 550; color: var(--text-h); }
.project-board-caption time { color: var(--text-muted); font-size: .8rem; font-variant-numeric: tabular-nums; }
.project-board-card:hover .project-board-caption, .project-board-card:focus-within .project-board-caption { background: var(--bg-soft); }
.project-board-card .project-unlink { position: absolute; top: 5px; right: 5px; background: var(--bg); }
.project-board-card:hover .project-unlink, .project-board-card:focus-within .project-unlink { opacity: 1; }
@media (max-width: 1050px) { .project-boards { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 680px) { .project-boards { grid-template-columns: minmax(0, 1fr); } }

.project-attachment-region { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.project-page--dialog .project-attachment-region { max-height: 100%; }
.project-attachment-table {
  display: flex; flex-direction: column; min-width: 0; min-height: 0; border: 1px solid var(--border);
  border-radius: 12px; background: var(--bg); overflow: hidden;
}
.project-attachment-heading, .project-attachment-row { display: flex; align-items: stretch; padding: 0 13px; gap: 8px; }
.project-attachment-heading {
  flex: none; min-height: 34px; background: var(--bg-soft); border-bottom: 1px solid var(--border);
  color: var(--text-muted); font-size: .82rem;
}
.project-attachment-columns {
  display: grid; grid-template-columns: minmax(0, 1fr) clamp(56px, 10%, 105px) clamp(108px, 18%, 160px);
  flex: 1; min-width: 0; align-items: center; gap: 12px;
}
.project-attachment-action-space { flex: 0 0 24px; }
.project-attachment-list { flex: 1 1 auto; min-height: 0; padding-block-end: 2px; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain; outline-offset: -1px; }
.project-attachment-list::-webkit-scrollbar { display: none; }
.project-attachment-source { min-height: 46px; padding: 5px 0; width: 100%; font-size: .95rem; outline-offset: -1px; }
.project-attachment-name { display: flex; align-items: center; gap: 10px; min-width: 0; }
.project-attachment-name .n-icon { width: 20px; flex: none; color: var(--text-muted); }
.project-attachment-type, .project-attachment-size { color: var(--text-muted); font-size: .82rem; font-variant-numeric: tabular-nums; }
.project-attachment-size { text-align: end; overflow-wrap: anywhere; }
.project-attachment-row .project-unlink { flex: 0 0 24px; }
.project-attachment-row:hover, .project-attachment-row:focus-within { background: var(--bg-soft); }
.project-attachment-source:disabled { cursor: default; color: var(--text-muted); }
@media (max-width: 680px) {
  .project-attachment-heading, .project-attachment-row { padding-inline: 8px; gap: 4px; }
  .project-attachment-columns { grid-template-columns: minmax(0, 1fr) 44px minmax(76px, 20%); gap: 6px; }
  .project-attachment-name { gap: 6px; }
}
/* The All grid reserves a stable three-row layout. Each panel keeps its heading fixed
   and scrolls its own resource list; the outer content region handles short viewports. */
.project-grid--all {
  --project-preview-row: clamp(34px, 4.3dvh, 40px);
  --project-preview-min: calc(3 * var(--project-preview-row) + 54px);
  --project-preview-gap: 16px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: repeat(3, minmax(var(--project-preview-min), 1fr));
  gap: 16px;
  min-width: 0;
  min-height: 0;
}
.project-page--dialog .project-grid--all { height: 100%; min-height: calc(3 * var(--project-preview-min) + 2 * var(--project-preview-gap)); gap: var(--project-preview-gap); }
.project-grid--all .project-panel { display: flex; flex-direction: column; min-height: 0; padding: 10px 16px; }
.project-grid--all .project-panel-heading { flex: none; gap: 8px; margin: 0 0 5px; min-height: 26px; }
.project-grid--all .project-panel-heading h2 { font-size: 1.05rem; font-weight: 650; }
.project-grid--all .project-count { font-size: .9rem; }
.project-overview-rows {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  /* Keep edge bounce from moving the list after a keyboard jump. */
  overscroll-behavior: none;
  scrollbar-width: none;
}
.project-overview-rows::-webkit-scrollbar { display: none; }
.project-grid--all .project-row { box-sizing: border-box; min-height: var(--project-preview-row); border-color: color-mix(in srgb, var(--border) 65%, transparent); }
.project-grid--all .project-row:last-child { border-bottom: 1px solid transparent; }
.project-grid--all .project-row-source { box-sizing: border-box; min-height: calc(var(--project-preview-row) - 1px); padding: 2px 3px; gap: 10px; border-radius: 6px; font-size: .92rem; }
.project-grid--all .project-row-source:hover { background: var(--bg-soft); color: var(--text-h); }
.project-grid--all .project-row-title { flex: 1; min-width: 0; color: var(--text-h); font-weight: 500; }
.project-grid--all .project-task-completed { color: var(--text-muted); }
.project-grid--all .project-row time, .project-grid--all .project-attachment-meta, .project-overview-amount { margin-inline-start: auto; flex: none; font-variant-numeric: tabular-nums; text-align: end; white-space: nowrap; font-size: .84rem; }
.project-overview-icon { flex: none; width: 30px; height: 30px; display: grid; place-items: center; border-radius: 8px; color: var(--resource-tone, var(--text-muted)); background: color-mix(in srgb, var(--resource-tone, var(--text-muted)) 9%, var(--bg)); }
.project-overview-icon[data-module='note'] { --resource-tone: light-dark(#355b9c, #92b4eb); }
.project-overview-icon[data-module='event'] { --resource-tone: light-dark(#b64358, #e297a4); }
.project-overview-icon[data-module='ledger'] { --resource-tone: light-dark(#6856ab, #b4a6e8); }
.project-overview-icon[data-module='board'] { --resource-tone: light-dark(#287f70, #83cabc); }
.project-overview-icon[data-module='todo'] { --resource-tone: light-dark(#a76b32, #ddb185); }
.project-overview-amount { color: var(--text-h); font-weight: 600; }
.project-overview-amount.is-income { color: var(--ledger-income); }
.project-overview-amount.is-expense { color: var(--ledger-expense); }
.project-overview-amount.is-repayment { color: var(--ledger-repayment); }
.project-grid--all .project-row-source:disabled { cursor: default; opacity: .7; }
.project-grid--all .project-empty { margin: 4px 0 2px; font-size: .86rem; }
@media (max-width: 680px) {
  .project-grid--all, .project-page--dialog .project-grid--all { height: auto; grid-template-columns: minmax(0, 1fr); grid-template-rows: none; grid-auto-rows: minmax(var(--project-preview-min), auto); }
}
.project-footer { margin-top: 10px; display: flex; justify-content: end; gap: 5px; }
.project-list li { border-top: 1px solid var(--border); padding: 10px 0; display: flex; align-items: center; gap: 8px; }
@media (max-width: 850px) {
  .project-panel { padding-inline: 10px; }
  .project-row-source { gap: 6px; }
}
.project-form { display: grid; gap: 12px; }
.project-form label, .project-status-field { display: grid; gap: 4px; }
.project-status-options { display: flex; }
.project-status-options :deep(.n-radio-button) { flex: 1; text-align: center; }
.project-form-actions { display: flex; justify-content: end; gap: 8px; }
</style>
