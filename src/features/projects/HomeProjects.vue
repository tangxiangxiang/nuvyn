<script setup lang="ts">
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NInput, NModal, NSelect, NTooltip } from 'naive-ui'
import { LayoutGrid, Pin, Plus, X } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import { HOME_PROJECT_LIMIT, PROJECT_STATUSES, type HomeProject, type Project, type ProjectStatus } from '../../../shared/projects'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { projectsApi } from './api'
import ProjectCapsule from './ProjectCapsule.vue'
import ProjectResourceCounts from './ProjectResourceCounts.vue'
import ProjectStatusLabel from './ProjectStatusLabel.vue'

const { t } = useI18n()
const auth = useAuth()
const diary = inject(DiaryAccessContextKey)
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const projects = shallowRef<HomeProject[]>([])
const pinned = computed(() => projects.value.filter(project => project.status === 'active' && project.pinned).slice(0, HOME_PROJECT_LIMIT))
const homeLoading = ref(true)
const homeFailed = ref(false)
const homeReady = ref(false)
const listOpen = ref(false)
const listLoading = ref(false)
const listFailed = ref(false)
const listQuery = ref('')
const listStatus = ref<ProjectStatus | 'all'>('active')
const statusOptions = computed(() => [
  { label: t('projects.all_statuses'), value: 'all' },
  ...PROJECT_STATUSES.map(status => ({ label: t('projects.status.' + status), value: status })),
])
const listScroll = ref<HTMLElement | null>(null)
const createOpen = ref(false)
let fromList = false
let listOffset = 0
let listFocusId: string | null = null
let allLoaded = false
let nextProject: HomeProject | null = null
const listRows = computed(() => {
  const q = listQuery.value.trim().toLocaleLowerCase()
  return projects.value.filter(project =>
    (listStatus.value === 'all' || project.status === listStatus.value)
    && (!q || [project.name, project.description].some(text => text.toLocaleLowerCase().includes(q))))
})
function resetListScroll() {
  if (listScroll.value) listScroll.value.scrollTop = 0
}
watch([listQuery, listStatus], resetListScroll)
const ProjectDetail = defineAsyncComponent(() => import('../../views/ProjectView.vue'))
const activeProject = shallowRef<HomeProject | null>(null)
const section = ref<HTMLElement | null>(null)
const detailOpen = ref(false)
const detail = ref<{ canDismiss: () => boolean } | null>(null)
let detailChanged = false
let trigger: HTMLElement | null = null

function openProject(event: MouseEvent, project: HomeProject, inList = false) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.defaultPrevented) return
  event.preventDefault()
  if (detailOpen.value || nextProject || (inList && listLoading.value)) return
  if (inList) {
    if (createOpen.value) return
    fromList = true
    listOffset = listScroll.value?.scrollTop ?? 0
    listFocusId = project.id
    nextProject = project
    listOpen.value = false
  } else {
    fromList = false
    trigger = event.currentTarget as HTMLElement
    showProject(project)
  }
}
function showProject(project: HomeProject) {
  detailChanged = false
  activeProject.value = project
  detailOpen.value = true
}
function openList(event: MouseEvent) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.defaultPrevented) return
  event.preventDefault()
  if (detailOpen.value || nextProject || listOpen.value) return
  trigger = event.currentTarget as HTMLElement
  listQuery.value = ''
  listStatus.value = 'active'
  listOffset = 0
  listFocusId = null
  listOpen.value = true
  void loadProjects(true, true)
}
function requestListClose(value: boolean) {
  if (!value && !createOpen.value) listOpen.value = false
}
function restoreListPosition() {
  if (!listOpen.value || !listScroll.value) return
  listScroll.value.scrollTop = listOffset
  if (listFocusId) {
    const target = listScroll.value.querySelector<HTMLElement>(`[data-project-id="${listFocusId}"]`)
    const focusTarget = target ?? listScroll.value
    focusTarget.focus({ preventScroll: true })
  }
}
function finishListClose() {
  if (listOpen.value) return
  if (nextProject) {
    const project = nextProject
    nextProject = null
    showProject(project)
  } else {
    trigger?.focus({ preventScroll: true })
    trigger = null
    listQuery.value = ''
  }
}
function closeProject() { detailOpen.value = false }
function markDetailChanged() { detailChanged = true }
function requestClose(value: boolean) {
  if (!value && (!detail.value || detail.value.canDismiss())) closeProject()
}
async function finishClose() {
  if (detailOpen.value) return
  activeProject.value = null
  const changed = detailChanged
  detailChanged = false
  if (fromList && auth.state.value === 'authenticated') {
    fromList = false
    listOpen.value = true
    if (changed) {
      await loadProjects(true, true, true)
      const target = projects.value.find(project => project.id === listFocusId)
      // If editing changed the project's status, follow it to the new filter.
      if (target && listStatus.value !== 'all' && target.status !== listStatus.value) {
        listStatus.value = target.status
        listOffset = 0
      }
      await nextTick()
      restoreListPosition()
      if (listScroll.value) {
        const row = listScroll.value.querySelector<HTMLElement>(`[data-project-id="${listFocusId}"]`)?.closest('tr')
        if (row) {
          const bounds = listScroll.value.getBoundingClientRect()
          const rowBounds = row.getBoundingClientRect()
          const headerHeight = listScroll.value.querySelector('thead')?.getBoundingClientRect().height ?? 0
          if (rowBounds.top < bounds.top + headerHeight) listScroll.value.scrollTop += rowBounds.top - bounds.top - headerHeight
          else if (rowBounds.bottom > bounds.bottom) listScroll.value.scrollTop += rowBounds.bottom - bounds.bottom
        }
      }
    }
  } else {
    const previous = trigger
    if (changed) await loadProjects(true, allLoaded, true)
    await nextTick()
    if (!detailOpen.value && auth.state.value === 'authenticated') {
      if (previous?.isConnected) previous.focus({ preventScroll: true })
      else section.value?.querySelector<HTMLElement>('[data-all-projects]')?.focus({ preventScroll: true })
    }
    trigger = null
  }
}
async function onCreated(project: Project) {
  await loadProjects(true, true, true)
  if (listStatus.value !== 'all' && project.status !== listStatus.value) listStatus.value = project.status
}
const schedule = shallowRef(new Map<string, number>())
let publicRequest: AbortController | undefined
let privateRequest: AbortController | undefined

function clearSchedule() {
  privateRequest?.abort()
  privateRequest = undefined
  schedule.value = new Map()
}

async function loadSchedule() {
  clearSchedule()
  if (!projects.value.length || !unlocked.value || auth.state.value !== 'authenticated') return
  const epoch = diary?.session.epoch.value
  const request = new AbortController()
  privateRequest = request
  try {
    const { counts } = await projectsApi.homeSchedule(request.signal, allLoaded)
    if (!request.signal.aborted && unlocked.value && diary?.session.epoch.value === epoch
      && auth.state.value === 'authenticated') {
      schedule.value = new Map(counts.map(row => [row.projectId, row.count]))
    }
  } catch { /* A failed or locked request must not display schedule counts. */ }
}

async function loadProjects(preserve = false, all = false, refreshHome = !all || !homeReady.value || homeLoading.value) {
  publicRequest?.abort()
  publicRequest = undefined
  if (!preserve) {
    clearSchedule()
    projects.value = []
    allLoaded = false
    homeReady.value = false
    homeFailed.value = listFailed.value = false
    homeLoading.value = true
    listLoading.value = false
  }
  if (auth.state.value !== 'authenticated') return
  const request = new AbortController()
  publicRequest = request
  if (refreshHome) homeLoading.value = true
  if (all) listLoading.value = true
  else listLoading.value = false
  const current = () => publicRequest === request && !request.signal.aborted && auth.state.value === 'authenticated'
  try {
    const result = await projectsApi.home(request.signal, all)
    if (current()) {
      projects.value = result.projects
      allLoaded = all
      homeReady.value = true
      homeFailed.value = false
      if (all) listFailed.value = false
      void loadSchedule()
    }
  } catch {
    if (current()) {
      if (all) listFailed.value = true
      if (refreshHome) homeFailed.value = true
    }
  } finally {
    if (current()) {
      publicRequest = undefined
      homeLoading.value = listLoading.value = false
    }
  }
}

function retryHome() {
  void loadProjects(true, allLoaded, true)
}

const stopDiaryTeardown = subscribeDiaryTeardown(clearSchedule)
watch([unlocked, () => diary?.session.epoch.value], () => void loadSchedule(), { flush: 'sync' })
watch(() => auth.state.value, () => {
  if (auth.state.value !== 'authenticated') { detailOpen.value = false; activeProject.value = null; detailChanged = false; listOpen.value = false; createOpen.value = false; nextProject = null; fromList = false }
  void loadProjects()
}, { flush: 'sync' })
onMounted(() => void loadProjects())
onBeforeUnmount(() => {
  publicRequest?.abort()
  clearSchedule()
  stopDiaryTeardown()
})
</script>

<template>
  <section ref="section" class="home-projects" :class="{ 'home-panel': pinned.length > 0 }" aria-labelledby="home-projects-title">
    <header class="home-panel-heading">
      <h2 id="home-projects-title">
        {{ t('projects.title') }}
      </h2>
      <div class="home-project-actions">
        <span v-if="homeFailed" class="home-project-state" role="alert">
          {{ t(homeReady ? 'projects.home_stale' : 'projects.failed') }}
          <NButton text size="small" :loading="homeLoading" :disabled="homeLoading" @click="retryHome">{{ t('home.retry') }}</NButton>
        </span>
        <span v-else-if="homeLoading && !homeReady" class="home-project-state" role="status">{{ t('projects.load') }}</span>
        <span v-else-if="homeReady && !pinned.length" class="home-project-state" role="status">{{ t('projects.no_pinned') }}</span>
        <RouterLink :to="{ name: 'projects' }" custom v-slot="{ href }">
          <NTooltip>
            <template #trigger>
              <NButton tag="a" :href="href" text size="small" :aria-label="t('projects.all')" data-all-projects aria-haspopup="dialog" @click="openList">
                <NIcon :component="LayoutGrid" :size="17" aria-hidden="true" />
              </NButton>
            </template>
            {{ t('projects.all') }}
          </NTooltip>
        </RouterLink>
      </div>
    </header>
    <ul v-if="pinned.length" class="home-project-cards">
      <li v-for="project in pinned" :key="project.id">
        <ProjectCapsule :project="project" :schedule-count="unlocked ? schedule.get(project.id) : undefined"
          @activate="openProject($event, project)" />
      </li>
    </ul>
  </section>
  <NModal :show="listOpen" preset="card" :aria-label="t('projects.all')"
    :style="{ width: 'min(840px, calc(100vw - 32px))', maxHeight: '75dvh' }"
    :content-style="{ padding: '0', display: 'flex', flexDirection: 'column', minHeight: '0' }"
    :bordered="false" :closable="false" :mask-closable="!createOpen" :close-on-esc="!createOpen"
    @update:show="requestListClose" @after-leave="finishListClose" @after-enter="restoreListPosition">
    <div class="project-list-dialog">
      <header class="project-list-heading">
        <h2>{{ t('projects.title') }}</h2>
        <div class="project-list-actions">
          <NTooltip><template #trigger>
            <NButton quaternary circle :aria-label="t('projects.create')" @click="createOpen = true"><NIcon :component="Plus" :size="18" /></NButton>
          </template>{{ t('projects.create') }}</NTooltip>
          <NTooltip><template #trigger>
            <NButton quaternary circle :aria-label="t('projects.close_list')" @click="requestListClose(false)"><NIcon :component="X" :size="20" /></NButton>
          </template>{{ t('projects.close_list') }}</NTooltip>
        </div>
      </header>
      <div class="project-list-filters">
        <NInput v-model:value="listQuery" clearable :placeholder="t('projects.search_projects')"
          :input-props="{ 'aria-label': t('projects.search_projects') }" />
        <NSelect v-model:value="listStatus" :options="statusOptions" :aria-label="t('projects.status_filter')" />
      </div>
      <div ref="listScroll" class="project-list-scroll" tabindex="0" :aria-label="t('projects.all')">
        <p v-if="listLoading && !allLoaded" role="status">{{ t('projects.load') }}</p>
        <div v-if="listFailed" role="alert">{{ t(allLoaded ? 'projects.home_stale' : 'projects.failed') }}
          <NButton text :loading="listLoading" :disabled="listLoading" @click="loadProjects(true, true)">{{ t('home.retry') }}</NButton>
        </div>
        <table v-if="allLoaded" class="project-list-table" :aria-label="t('projects.all')">
          <colgroup><col class="project-name-col" /><col class="project-resources-col" /><col class="project-status-col" /></colgroup>
          <thead><tr>
            <th scope="col">{{ t('projects.project_name') }}</th>
            <th scope="col">{{ t('projects.linked_resources') }}</th>
            <th scope="col">{{ t('projects.status') }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="project in listRows" :key="project.id" :data-pinned="project.status === 'active' && project.pinned"
              @click="openProject($event, project, true)">
              <td>
                <RouterLink :to="{ name: 'project-detail', params: { projectId: project.id } }" custom v-slot="{ href }">
                  <a class="project-table-link" :href="href" :aria-label="project.name" :data-project-id="project.id"
                    aria-haspopup="dialog" :title="project.name">
                    <span class="project-table-name">
                      <span class="project-table-pin" aria-hidden="true">
                        <NIcon v-if="project.status === 'active' && project.pinned" :component="Pin" :size="14" :title="t('projects.pin')" />
                      </span>
                      <strong>{{ project.name }}</strong>
                    </span>
                    <small v-if="project.description" :title="project.description">{{ project.description }}</small>
                  </a>
                </RouterLink>
              </td>
              <td><ProjectResourceCounts :project="project" :schedule-count="unlocked ? schedule.get(project.id) : undefined" aligned /></td>
              <td><ProjectStatusLabel :status="project.status" show-active /></td>
            </tr>
          </tbody>
        </table>
        <p v-if="allLoaded && !listRows.length" role="status">{{ t(projects.length ? 'projects.no_projects_found' : 'projects.empty') }}</p>
      </div>
    </div>
  </NModal>
  <ProjectDetail v-if="createOpen" create-only @created="onCreated" @close="createOpen = false" />
  <NModal :show="detailOpen" preset="card" class="home-project-modal" :aria-label="t('projects.detail')"
    :style="{ width: 'min(1240px, calc(100vw - 48px))', height: 'min(760px, 85dvh)' }"
    :content-style="{ padding: '0', display: 'flex', flexDirection: 'column', minHeight: '0' }"
    :bordered="false" :closable="false" @update:show="requestClose" @after-leave="finishClose">
    <ProjectDetail v-if="activeProject" ref="detail" :key="activeProject.id" :project-id="activeProject.id"
      @close="closeProject" @changed="markDetailChanged" />
  </NModal>
</template>

<style scoped>
.home-projects:not(.home-panel) { padding-inline: 2px; }
.home-projects { container-type: inline-size; }
.home-projects:not(.home-panel) header { margin-bottom: 0; }
.home-projects h2 { white-space: nowrap; }
.home-project-actions { display: flex; align-items: center; gap: 8px; }
.home-project-state { font-size: .8rem; color: var(--text-muted); }
.home-project-actions :deep(a) { min-width: 28px; min-height: 28px; justify-content: center; color: var(--text-muted); }
.home-project-cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.home-project-cards li { min-width: 0; }
@container (width < 52.5rem) {
  .home-project-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .home-project-cards li:nth-child(n + 3) { display: none; }
}
@container (width < 35rem) {
  .home-project-cards { grid-template-columns: minmax(0, 1fr); }
  .home-project-cards li:nth-child(n + 2) { display: none; }
}
.project-list-dialog { display: flex; flex-direction: column; gap: 12px; padding: 16px 20px; min-height: 0; }
.project-list-heading { display: flex; align-items: center; justify-content: space-between; }
.project-list-heading h2 { font-size: .95rem; font-weight: 680; letter-spacing: -.01em; margin: 0; color: var(--text-h); }
.project-list-actions { display: flex; gap: 4px; color: var(--text-muted); }
.project-list-scroll { min-height: 0; overflow-y: auto; overflow-x: clip; scrollbar-width: none; overscroll-behavior: contain; padding: 0 1px 4px; }
.project-list-scroll::-webkit-scrollbar { display: none; }
.project-list-scroll p, .project-list-scroll [role="status"] { color: var(--text-muted); margin: 8px 0; }
.project-list-filters { display: grid; grid-template-columns: minmax(0, 1fr) 148px; gap: 10px; }
.project-list-table { table-layout: fixed; width: 100%; margin: 0; border-collapse: separate; border-spacing: 0; font-size: .875rem; text-align: left; }
.project-name-col { width: 45%; }
.project-resources-col { width: 41%; }
.project-status-col { width: 14%; }
.project-list-table th { position: sticky; top: 0; z-index: 1; background: var(--n-color, var(--bg)); color: var(--text-muted); font-size: .78rem; font-weight: 500; padding: 7px 10px; border: 0; border-bottom: 1px solid var(--border); }
.project-list-table td { padding: 6px 10px; height: 48px; box-sizing: border-box; border: 0; border-bottom: 1px solid var(--border); vertical-align: middle; color: var(--text-muted); }
.project-list-table tbody tr { cursor: pointer; }
.project-list-table tbody tr:last-child td { border-bottom: 0; }
.project-list-table tbody tr:hover, .project-list-table tbody tr:focus-within { background: color-mix(in srgb, var(--accent) 5%, transparent); }
.project-list-table th:last-child, .project-list-table td:last-child { text-align: center; padding-inline: 4px; }
.project-table-link { display: grid; gap: 2px; min-width: 0; color: var(--text-h); text-decoration: none; line-height: 1.35; }
.project-table-name { display: flex; align-items: center; gap: 5px; min-width: 0; }
.project-table-pin { width: 14px; flex: none; display: grid; place-items: center; color: var(--text-muted); }
.project-table-name strong, .project-table-link small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.project-table-name strong { font-weight: 600; }
.project-table-link small { color: var(--text-muted); font-size: .75rem; padding-inline-start: 19px; }
.project-table-link:focus-visible { outline-offset: 2px; border-radius: 3px; }
@media (max-width: 760px) {
  .project-list-dialog { padding-inline: 12px; }
  .project-name-col { width: 39%; }
  .project-resources-col { width: 45%; }
  .project-status-col { width: 16%; }
  .project-list-table th, .project-list-table td { padding-inline: 6px; }
}
</style>
