<script setup lang="ts">
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NInput, NModal, NTooltip } from 'naive-ui'
import { LayoutGrid, Plus, X } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import { HOME_PROJECT_LIMIT, type HomeProject } from '../../../shared/projects'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { projectsApi } from './api'
import ProjectCapsule from './ProjectCapsule.vue'

const { t, locale } = useI18n()
const auth = useAuth()
const diary = inject(DiaryAccessContextKey)
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const projects = shallowRef<HomeProject[]>([])
const pinned = computed(() => projects.value.filter(project => project.pinned).slice(0, HOME_PROJECT_LIMIT))
const listOpen = ref(false)
const listLoading = ref(false)
const listFailed = ref(false)
const listQuery = ref('')
const listScroll = ref<HTMLElement | null>(null)
const createOpen = ref(false)
let fromList = false
let listOffset = 0
let listFocusId: string | null = null
let allLoaded = false
let nextProject: HomeProject | null = null
const listGroups = computed(() => {
  const q = listQuery.value.trim().toLocaleLowerCase()
  const matches = projects.value.filter(project => !q || [project.name, project.description].some(text => text.toLocaleLowerCase().includes(q)))
  return [
    { label: 'projects.pinned_group', projects: matches.filter(project => project.pinned) },
    { label: 'projects.other_group', projects: matches.filter(project => !project.pinned) },
  ].filter(group => group.projects.length)
})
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
      await loadProjects(true, true)
      await nextTick()
      restoreListPosition()
    }
  } else {
    const previous = trigger
    if (changed) await loadProjects(true, allLoaded)
    await nextTick()
    if (!detailOpen.value && auth.state.value === 'authenticated') {
      if (previous?.isConnected) previous.focus({ preventScroll: true })
      else section.value?.querySelector<HTMLElement>('[data-all-projects]')?.focus({ preventScroll: true })
    }
    trigger = null
  }
}
async function onCreated() {
  await loadProjects(true, true)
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

async function loadProjects(preserve = false, all = false) {
  publicRequest?.abort()
  if (!preserve) {
    clearSchedule()
    projects.value = []
    allLoaded = false
  }
  if (auth.state.value !== 'authenticated') return
  const request = new AbortController()
  publicRequest = request
  if (all) { listLoading.value = true; listFailed.value = false }
  try {
    const result = await projectsApi.home(request.signal, all)
    if (!request.signal.aborted) {
      projects.value = result.projects
      allLoaded = all
      void loadSchedule()
    }
  } catch {
    if (!request.signal.aborted && all) listFailed.value = true
  } finally {
    if (publicRequest === request) listLoading.value = false
  }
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
        {{ t('projects.title') }}<small v-if="locale === 'zh'" aria-hidden="true">PROJECTS</small>
      </h2>
      <div class="home-project-actions">
        <RouterLink :to="{ name: 'projects', query: { create: '1' } }" custom v-slot="{ href, navigate }">
          <NTooltip>
            <template #trigger>
              <NButton tag="a" :href="href" text size="small" :aria-label="t('projects.create')" @click="navigate">
                <NIcon :component="Plus" :size="18" aria-hidden="true" />
              </NButton>
            </template>
            {{ t('projects.create') }}
          </NTooltip>
        </RouterLink>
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
    :style="{ width: 'min(640px, calc(100vw - 32px))', maxHeight: '75dvh' }"
    :content-style="{ padding: '0', display: 'flex', flexDirection: 'column', minHeight: '0' }"
    :bordered="false" :closable="false" :mask-closable="!createOpen" :close-on-esc="!createOpen"
    @update:show="requestListClose" @after-leave="finishListClose" @after-enter="restoreListPosition">
    <div class="project-list-dialog">
      <header class="project-list-heading">
        <h2>{{ t('projects.title') }}<small v-if="locale === 'zh'" aria-hidden="true">PROJECTS</small></h2>
        <div class="project-list-actions">
          <NTooltip><template #trigger>
            <NButton quaternary circle :aria-label="t('projects.create')" @click="createOpen = true"><NIcon :component="Plus" :size="18" /></NButton>
          </template>{{ t('projects.create') }}</NTooltip>
          <NTooltip><template #trigger>
            <NButton quaternary circle :aria-label="t('projects.close_list')" @click="requestListClose(false)"><NIcon :component="X" :size="20" /></NButton>
          </template>{{ t('projects.close_list') }}</NTooltip>
        </div>
      </header>
      <NInput v-model:value="listQuery" clearable :placeholder="t('projects.search_projects')"
        :input-props="{ 'aria-label': t('projects.search_projects') }" />
      <div ref="listScroll" class="project-list-scroll" tabindex="0" :aria-label="t('projects.all')">
        <p v-if="listLoading && !allLoaded" role="status">{{ t('projects.load') }}</p>
        <div v-else-if="listFailed" role="status">{{ t('projects.failed') }}
          <NButton text @click="loadProjects(true, true)">{{ t('home.retry') }}</NButton>
        </div>
        <template v-else>
          <section v-for="group in listGroups" :key="group.label" class="project-list-group">
            <h3>{{ t(group.label) }}</h3>
            <ul>
              <li v-for="project in group.projects" :key="project.id">
                <ProjectCapsule :project="project" show-pin :schedule-count="unlocked ? schedule.get(project.id) : undefined"
                  @activate="openProject($event, project, true)" />
              </li>
            </ul>
          </section>
          <p v-if="!listGroups.length" role="status">{{ t(listQuery.trim() ? 'projects.no_projects_found' : 'projects.empty') }}</p>
        </template>
      </div>
    </div>
  </NModal>
  <ProjectDetail v-if="createOpen" create-only @created="onCreated" @close="createOpen = false" />
  <NModal :show="detailOpen" preset="card" class="home-project-modal" :aria-label="t('projects.detail')"
    :style="{ width: 'min(1100px, calc(100vw - 32px))', maxHeight: '85dvh' }"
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
.home-project-actions { display: flex; gap: 8px; }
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
.project-list-heading h2 { display: flex; align-items: baseline; gap: 8px; font-size: .95rem; font-weight: 680; letter-spacing: -.01em; margin: 0; color: var(--text-h); }
.project-list-heading small { font-size: .67rem; color: var(--text-muted); font-weight: 600; letter-spacing: .09em; }
.project-list-actions { display: flex; gap: 4px; color: var(--text-muted); }
.project-list-scroll { min-height: 0; overflow-y: auto; overflow-x: clip; scrollbar-width: none; overscroll-behavior: contain; padding: 1px 1px 4px; }
.project-list-scroll::-webkit-scrollbar { display: none; }
.project-list-scroll p, .project-list-scroll [role="status"] { color: var(--text-muted); margin: 8px 0; }
.project-list-group + .project-list-group { margin-top: 16px; }
.project-list-group h3 { font-size: .8rem; font-weight: 500; color: var(--text-muted); margin: 0 0 8px; }
.project-list-group ul { display: grid; gap: 8px; list-style: none; padding: 0; margin: 0; }
.project-list-group li { min-width: 0; }
</style>
