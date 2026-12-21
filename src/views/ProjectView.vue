<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NButton, NInput, NModal } from 'naive-ui'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
  PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX, isPrivateProjectReference,
  type Project, type ProjectReference,
} from '../../shared/projects'
import { DiaryAccessContextKey } from '../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../composables/diary/useDiaryAccessSession'
import { requestDiaryEventSearchOpen, requestDiaryTaskSearchOpen } from '../composables/diary/useDiarySearchNavigation'
import { useConfirm } from '../composables/useConfirm'
import { useI18n } from '../composables/useI18n'
import { ProjectApiError, projectsApi } from '../features/projects/api'
import { createProjectSearch, type ProjectPickerKind } from '../features/projects/search'

const { t } = useI18n()
const { confirm } = useConfirm()
const route = useRoute()
const router = useRouter()
const diary = inject(DiaryAccessContextKey)
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const diaryLocked = computed(() => diary?.session.statusResolved.value && diary.session.state.value === 'LOCKED')
const epoch = () => diary?.session.epoch.value
const id = computed(() => typeof route.params.projectId === 'string' ? route.params.projectId : null)
const project = shallowRef<Project | null>(null)
const projects = shallowRef<Project[]>([])
const publicRows = shallowRef<ProjectReference[]>([])
const diaryRows = shallowRef<ProjectReference[]>([])
const loading = ref(true)
const missing = ref(false)
const failed = ref(false)
let read: AbortController | undefined
let privateRead: AbortController | undefined
let mutation: AbortController | undefined
let privateMutation: AbortController | undefined
let disposed = false

const editOpen = ref(false)
const draftName = ref('')
const draftDescription = ref('')
const editing = ref(false)
const busy = ref(false)
const picker = ref(false)
const kind = ref<ProjectPickerKind>('note')
const query = ref('')
const candidates = shallowRef<ProjectReference[]>([])
const cursor = ref<string | null>(null)
const searching = ref(false)
const searchFailed = ref(false)
let searchRequest: AbortController | undefined
let searchTimer: ReturnType<typeof setTimeout> | undefined
const runSearch = createProjectSearch()
const key = (row: ProjectReference) => row.kind + ':' + row.id
const groupOrder = ['todo', 'note', 'board', 'event'] as const
const groups = computed(() => {
  const rows = [...publicRows.value, ...(unlocked.value ? diaryRows.value : [])]
  return groupOrder.map(kind => ({
    kind,
    rows: rows.filter(row => row.kind === kind || (kind === 'todo' && row.kind === 'todo-series'))
      .sort((a, b) => Number(a.completed === true) - Number(b.completed === true)),
  })).filter(group => group.rows.length)
})
const linked = computed(() => new Set(groups.value.flatMap(group => group.rows.map(key))))
const shownCandidates = computed(() => isPrivateProjectReference(kind.value) && !unlocked.value
  ? [] : candidates.value.filter(row => !linked.value.has(key(row))))
const pickerKinds = computed(() => groupOrder.filter(value => unlocked.value || !isPrivateProjectReference(value)))

function openEdit(existing?: Project) {
  editing.value = !!existing
  draftName.value = existing?.name ?? ''
  draftDescription.value = existing?.description ?? ''
  editOpen.value = true
}

async function load() {
  read?.abort()
  const active = new AbortController()
  read = active
  const identity = id.value
  loading.value = true
  failed.value = false
  missing.value = false
  try {
    if (identity) {
      const result = await projectsApi.detail(identity, active.signal)
      if (active.signal.aborted || id.value !== identity) return
      project.value = result.project
      publicRows.value = result.references
      void loadPrivate()
    } else {
      const result = await projectsApi.list(active.signal)
      if (!active.signal.aborted && id.value === null) projects.value = result.projects
    }
  } catch (error) {
    if (active.signal.aborted) return
    missing.value = error instanceof ProjectApiError && error.status === 404
    failed.value = !missing.value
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
  try {
    const result = await projectsApi.diary(identity, active.signal)
    if (!active.signal.aborted && id.value === identity && unlocked.value && generation === epoch()) {
      diaryRows.value = result.references
    }
  } catch {
    if (!active.signal.aborted && privateRead === active) diaryRows.value = []
  }
}

function resetSearch() {
  if (searchTimer !== undefined) clearTimeout(searchTimer)
  searchTimer = undefined
  searchRequest?.abort()
  searchRequest = undefined
  candidates.value = []
  cursor.value = null
  searching.value = false
  searchFailed.value = false
}
function clearPrivate() {
  privateRead?.abort()
  privateRead = undefined
  privateMutation?.abort()
  privateMutation = undefined
  diaryRows.value = []
  if (isPrivateProjectReference(kind.value)) {
    resetSearch()
    query.value = ''
    kind.value = 'note'
    picker.value = false
  }
}
const stopTeardown = subscribeDiaryTeardown(clearPrivate)
watch([unlocked, epoch], ([allowed]) => {
  clearPrivate()
  if (allowed) void loadPrivate()
}, { flush: 'sync' })

watch(id, () => {
  mutation?.abort()
  mutation = undefined
  busy.value = false
  clearPrivate()
  project.value = null
  publicRows.value = []
  picker.value = false
  editOpen.value = false
  void load()
}, { immediate: true, flush: 'sync' })
watch(() => [route.name, route.query.create], ([name, create]) => {
  if (name !== 'projects' || create !== '1') return
  openEdit()
  void router.replace({ name: 'projects' })
}, { immediate: true })
onBeforeUnmount(() => {
  disposed = true
  read?.abort()
  mutation?.abort()
  clearPrivate()
  resetSearch()
  stopTeardown()
})

async function mutate(action: (signal: AbortSignal) => Promise<void>, privateAction = false) {
  if (busy.value || (privateAction && !unlocked.value) || disposed) return
  const active = new AbortController()
  mutation = active
  if (privateAction) privateMutation = active
  busy.value = true
  failed.value = false
  try {
    await action(active.signal)
  } catch {
    if (!active.signal.aborted) failed.value = true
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
  const fields = { name: draftName.value.trim(), description: draftDescription.value.trim(), pinned: previous?.pinned ?? false }
  if (!fields.name) return
  void mutate(async signal => {
    if (editing.value && previous) {
      const result = await projectsApi.update(previous.id, fields, signal)
      if (!signal.aborted) project.value = result.project
    } else {
      const result = await projectsApi.create(fields, signal)
      if (!signal.aborted) await router.push({ name: 'project-detail', params: { projectId: result.project.id } })
    }
    if (!signal.aborted) editOpen.value = false
  })
}
function togglePin() {
  const current = project.value
  if (!current) return
  void mutate(async signal => {
    const result = await projectsApi.update(current.id, { ...current, pinned: !current.pinned }, signal)
    if (!signal.aborted) project.value = result.project
  })
}
async function deleteProject() {
  const current = project.value
  if (!current || !(await confirm(t('projects.confirm_delete'))) || project.value?.id !== current.id) return
  void mutate(async signal => {
    await projectsApi.delete(current.id, signal)
    if (!signal.aborted) await router.push({ name: 'projects' })
  })
}
function editReference(row: ProjectReference, add: boolean) {
  const projectId = id.value
  if (!projectId) return
  const privateAction = isPrivateProjectReference(row.kind)
  void mutate(async signal => {
    await projectsApi.reference(projectId, row, add, signal)
    if (!signal.aborted) {
      if (privateAction) await loadPrivate()
      else await load()
    }
  }, privateAction)
}

async function search(append = false) {
  const input = query.value.trim()
  const type = kind.value
  if (!picker.value || !input || (isPrivateProjectReference(type) && !unlocked.value)) return
  const active = new AbortController()
  const generation = epoch()
  searchRequest?.abort()
  searchRequest = active
  searching.value = true
  searchFailed.value = false
  try {
    const result = await runSearch(type, input, append ? cursor.value : null, active.signal)
    if (active.signal.aborted || !picker.value || (isPrivateProjectReference(type) && (!unlocked.value || generation !== epoch()))) return
    const next = new Map((append ? candidates.value : []).map(item => [key(item), item]))
    for (const item of result.results) next.set(key(item), item)
    candidates.value = [...next.values()]
    cursor.value = result.cursor
  } catch {
    if (!active.signal.aborted) searchFailed.value = true
  } finally {
    if (searchRequest === active) searching.value = false
  }
}

watch([picker, kind, query], () => {
  resetSearch()
  if (picker.value && query.value.trim()) {
    searchTimer = setTimeout(() => { void search() }, 200)
  }
}, { flush: 'sync' })

async function unlockForPicker() {
  const identity = id.value
  // The shared Diary dialog owns focus. Do not leave the picker (and its
  // modal focus trap) mounted above it while the owner enters a password.
  picker.value = false
  await nextTick()
  if (await diary?.requestAccess()) {
    if (!disposed && id.value === identity) showPicker()
  }
}

function showPicker() {
  query.value = ''
  kind.value = 'note'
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
  return row.kind === 'note'
    ? { name: 'note-editor', params: { noteId: row.id } }
    : { name: 'board-editor', params: { boardId: row.id } }
}
</script>

<template>
  <article class="project-page">
    <RouterLink class="project-back" :to="{ name: id ? 'projects' : 'home' }">
      {{ t(id ? 'projects.all' : 'home.title') }}
    </RouterLink>

    <header class="project-heading">
      <h1>{{ project?.name ?? t('projects.title') }}</h1>
      <NButton v-if="!id" size="small" secondary @click="openEdit()">{{ t('projects.create') }}</NButton>
    </header>

    <p v-if="missing" role="status">{{ t('projects.not_found') }}</p>
    <p v-else-if="failed" role="status">{{ t('projects.failed') }}</p>
    <p v-else-if="loading && !project" role="status">{{ t('projects.load') }}</p>

    <template v-if="!id && !loading">
      <ul v-if="projects.length" class="project-list">
        <li v-for="item in projects" :key="item.id">
          <RouterLink :to="{ name: 'project-detail', params: { projectId: item.id } }">{{ item.name }}</RouterLink>
        </li>
      </ul>
      <p v-else-if="!failed" class="project-muted">{{ t('projects.empty') }}</p>
    </template>

    <template v-if="project">
      <p v-if="project.description" class="project-description">{{ project.description }}</p>
      <div class="project-actions">
        <NButton size="small" secondary @click="showPicker">{{ t('projects.add') }}</NButton>
        <NButton size="small" quaternary :disabled="busy" @click="togglePin">{{ t(project.pinned ? 'projects.unpin' : 'projects.pin') }}</NButton>
        <NButton size="small" quaternary :disabled="busy" @click="openEdit(project)">{{ t('projects.edit') }}</NButton>
        <NButton size="small" type="error" quaternary :disabled="busy" @click="deleteProject">{{ t('projects.remove') }}</NButton>
      </div>
      <section v-for="group in groups" :key="group.kind" class="project-group" :data-project-group="group.kind">
        <h2>{{ t(`projects.${group.kind}`) }}</h2>
        <ul>
          <li v-for="row in group.rows" :key="key(row)" class="project-reference">
            <button v-if="isPrivateProjectReference(row.kind)" type="button" class="project-target" @click="openDiary(row)">
              {{ row.title }}<small v-if="row.completed">{{ t('projects.completed') }}</small>
            </button>
            <RouterLink v-else class="project-target" :to="sourceLocation(row)">{{ row.title }}</RouterLink>
            <NButton size="tiny" text :disabled="busy" :aria-label="`${t('projects.unlink')}: ${row.title}`" @click="editReference(row, false)">
              {{ t('projects.unlink') }}
            </NButton>
          </li>
        </ul>
      </section>
    </template>

    <NModal v-model:show="editOpen" preset="card" class="project-dialog" :title="t(editing ? 'projects.edit' : 'projects.create')">
      <form class="project-form" @submit.prevent="save">
        <label>
          {{ t('projects.name') }}
          <NInput v-model:value="draftName" :maxlength="PROJECT_NAME_MAX" :input-props="{ 'aria-label': t('projects.name') }" autofocus />
        </label>
        <label>
          {{ t('projects.description') }}
          <NInput v-model:value="draftDescription" type="textarea" :maxlength="PROJECT_DESCRIPTION_MAX" :input-props="{ 'aria-label': t('projects.description') }" />
        </label>
        <p v-if="failed" role="status">{{ t('projects.failed') }}</p>
        <div class="project-form-actions">
          <NButton @click="editOpen = false">{{ t('projects.cancel') }}</NButton>
          <NButton type="primary" attr-type="submit" :disabled="!draftName.trim() || busy" :loading="busy">{{ t('projects.save') }}</NButton>
        </div>
      </form>
    </NModal>

    <NModal v-model:show="picker" preset="card" class="project-dialog" :title="t('projects.add')">
      <div class="project-picker-kinds">
        <NButton v-for="choice in pickerKinds" :key="choice" size="small" :secondary="kind === choice" :quaternary="kind !== choice"
          :aria-pressed="kind === choice" @click="kind = choice; query = ''">{{ t(`projects.${choice}`) }}</NButton>
        <NButton v-if="diaryLocked" size="small" text @click="unlockForPicker">{{ t('home.unlock_diary') }}</NButton>
      </div>
      <NInput v-model:value="query" :maxlength="120" :placeholder="t('projects.search')" :input-props="{ 'aria-label': t('projects.search') }" />
      <p v-if="searchFailed || failed" role="status">{{ t('projects.failed') }}</p>
      <p v-else-if="query.trim() && !searching && !shownCandidates.length && !cursor" class="project-muted">{{ t('projects.no_results') }}</p>
      <ul v-if="shownCandidates.length" class="project-picker-results">
        <li v-for="row in shownCandidates" :key="key(row)">
          <NButton text :disabled="busy" @click="editReference(row, true)">{{ row.title }}</NButton>
        </li>
      </ul>
      <NButton v-if="cursor" text size="small" :loading="searching" @click="search(true)">{{ t('projects.more') }}</NButton>
    </NModal>
  </article>
</template>

<style scoped>
.project-page { max-width: 800px; margin-inline: auto; padding: clamp(24px, 5vw, 56px) clamp(16px, 4vw, 32px); }
.project-back { color: var(--text-muted); text-decoration: none; font-size: .88rem; }
.project-heading { margin: 16px 0 12px; display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.project-heading h1 { color: var(--text-h); margin: 0; font-size: clamp(1.65rem, 3.5vw, 2rem); overflow-wrap: anywhere; }
.project-description { margin: 0 0 14px; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-muted); }
.project-muted, .project-target small { color: var(--text-muted); }
.project-actions, .project-picker-kinds { display: flex; flex-wrap: wrap; gap: 6px; }
.project-picker-kinds { margin-bottom: 10px; }
.project-group { margin-top: 24px; }
.project-group h2 { margin: 0 0 7px; font-size: 1.02rem; color: var(--text-h); }
.project-group ul, .project-list, .project-picker-results { padding: 0; margin: 0; list-style: none; }
.project-reference, .project-list li { border-top: 1px solid var(--border); padding: 8px 0; }
.project-reference { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
.project-target, .project-list a { color: var(--text); background: none; border: 0; font: inherit; text-decoration: none; text-align: start; padding: 0; min-width: 0; overflow-wrap: anywhere; cursor: pointer; }
.project-target:hover, .project-list a:hover, .project-back:hover { color: var(--accent); }
.project-target small { margin-inline-start: 8px; }
.project-dialog { width: min(480px, calc(100vw - 32px)); }
.project-form { display: grid; gap: 12px; }
.project-form label { display: grid; gap: 4px; }
.project-form-actions { display: flex; justify-content: end; gap: 8px; }
.project-picker-results { padding: 8px 0; max-height: min(48vh, 360px); overflow-y: auto; scrollbar-width: none; }
.project-picker-results li { padding: 5px 0; }
.project-picker-results :deep(.n-button__content) { max-width: 100%; white-space: normal; overflow-wrap: anywhere; text-align: start; }
</style>
