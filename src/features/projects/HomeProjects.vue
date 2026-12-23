<script setup lang="ts">
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NModal, NTooltip } from 'naive-ui'
import { Calendar, Database, FileText, LayoutGrid, Paperclip, Plus } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import type { HomeProject } from '../../../shared/projects'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { projectsApi } from './api'

const { t, locale } = useI18n()
const auth = useAuth()
const diary = inject(DiaryAccessContextKey)
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const projectIcons = [
  { kind: 'note', label: 'projects.note', icon: FileText },
  { kind: 'schedule', label: 'projects.schedule', icon: Calendar },
  { kind: 'ledger', label: 'projects.finance', icon: Database },
  { kind: 'board', label: 'projects.board', icon: LayoutGrid },
  { kind: 'attachments', label: 'projects.attachments', icon: Paperclip },
] as const
const pinned = shallowRef<HomeProject[]>([])
const ProjectDetail = defineAsyncComponent(() => import('../../views/ProjectView.vue'))
const activeProject = shallowRef<HomeProject | null>(null)
const section = ref<HTMLElement | null>(null)
const detailOpen = ref(false)
const detail = ref<{ canDismiss: () => boolean } | null>(null)
let detailChanged = false
let trigger: HTMLElement | null = null

function openProject(event: MouseEvent, project: HomeProject) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.defaultPrevented) return
  event.preventDefault()
  if (detailOpen.value) return
  trigger = event.currentTarget as HTMLElement
  detailChanged = false
  activeProject.value = project
  detailOpen.value = true
}
function closeProject() { detailOpen.value = false }
function markDetailChanged() { detailChanged = true }
function requestClose(value: boolean) {
  if (!value && (!detail.value || detail.value.canDismiss())) closeProject()
}
async function finishClose() {
  if (detailOpen.value) return
  activeProject.value = null
  const previous = trigger
  if (previous?.isConnected) previous.focus({ preventScroll: true })
  trigger = null
  const changed = detailChanged
  detailChanged = false
  if (changed) {
    await loadProjects(true)
    await nextTick()
  }
  if (!detailOpen.value && auth.state.value === 'authenticated' && !previous?.isConnected
    && document.activeElement === document.body) {
    section.value?.querySelector<HTMLElement>('[data-all-projects]')?.focus({ preventScroll: true })
  }
}
const schedule = shallowRef(new Map<string, number>())
const counter = computed(() => new Intl.NumberFormat(locale.value === 'zh' ? 'zh-CN' : 'en', { notation: 'compact' }))
let publicRequest: AbortController | undefined
let privateRequest: AbortController | undefined

function clearSchedule() {
  privateRequest?.abort()
  privateRequest = undefined
  schedule.value = new Map()
}

async function loadSchedule() {
  clearSchedule()
  if (!pinned.value.length || !unlocked.value || auth.state.value !== 'authenticated') return
  const epoch = diary?.session.epoch.value
  const request = new AbortController()
  privateRequest = request
  try {
    const { counts } = await projectsApi.homeSchedule(request.signal)
    if (!request.signal.aborted && unlocked.value && diary?.session.epoch.value === epoch
      && auth.state.value === 'authenticated') {
      schedule.value = new Map(counts.map(row => [row.projectId, row.count]))
    }
  } catch { /* A failed or locked request must not display schedule counts. */ }
}

async function loadProjects(preserve = false) {
  publicRequest?.abort()
  if (!preserve) {
    clearSchedule()
    pinned.value = []
  }
  if (auth.state.value !== 'authenticated') return
  const request = new AbortController()
  publicRequest = request
  try {
    const result = await projectsApi.home(request.signal)
    if (!request.signal.aborted) {
      pinned.value = result.projects
      void loadSchedule()
    }
  } catch { /* All Projects remains available. */ }
}

function resources(project: HomeProject) {
  return projectIcons.flatMap(resource => {
    const count = resource.kind === 'schedule'
      ? (unlocked.value ? schedule.value.get(project.id) ?? 0 : 0)
      : project.counts[resource.kind]
    return count > 0 ? [{ ...resource, count }] : []
  })
}

const stopDiaryTeardown = subscribeDiaryTeardown(clearSchedule)
watch([unlocked, () => diary?.session.epoch.value], () => void loadSchedule())
watch(() => auth.state.value, () => {
  if (auth.state.value !== 'authenticated') { detailOpen.value = false; activeProject.value = null; detailChanged = false }
  void loadProjects()
}, { flush: 'sync' })
onMounted(loadProjects)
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
        <RouterLink :to="{ name: 'projects' }" custom v-slot="{ href, navigate }">
          <NTooltip>
            <template #trigger>
              <NButton tag="a" :href="href" text size="small" :aria-label="t('projects.all')" data-all-projects @click="navigate">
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
        <RouterLink :to="{ name: 'project-detail', params: { projectId: project.id } }" custom v-slot="{ href }">
        <a :href="href" :aria-label="project.name" aria-haspopup="dialog" :title="project.name" @click="openProject($event, project)">
          <strong class="home-project-name">{{ project.name }}</strong>
          <span class="home-project-icons">
            <span v-for="{ label, icon, count } in resources(project)" :key="label" class="home-project-icon" :title="`${t(label)}: ${count}`">
              <NIcon :component="icon" :size="14" aria-hidden="true" />
              <span>{{ count < 1000 ? count : counter.format(count) }}</span>
            </span>
          </span>
          <small v-if="project.description" class="home-project-description" :title="project.description">{{ project.description }}</small>
        </a>
        </RouterLink>
      </li>
    </ul>
  </section>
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
.home-project-cards a {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: auto 1lh;
  align-items: center;
  align-content: center;
  gap: 3px 12px;
  min-height: 66px;
  padding: 6px 12px;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 20px;
  color: var(--text-muted);
  text-decoration: none;
}
.home-project-cards a:hover { background: var(--home-hover); }
.home-project-name, .home-project-description {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.home-project-name { color: var(--text-h); font-size: 1rem; font-weight: 650; }
.home-project-description { grid-column: 1 / -1; font-size: .8rem; }
.home-project-icons { display: flex; gap: 8px; }
.home-project-icon {
  display: flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
  font-size: .75rem;
  font-variant-numeric: tabular-nums;
}
</style>
