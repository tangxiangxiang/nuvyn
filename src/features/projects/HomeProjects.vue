<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { NButton, NIcon, NTooltip } from 'naive-ui'
import { ArrowUpRight, ChevronRight, Folder, Plus } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import type { Project } from '../../../shared/projects'
import { useI18n } from '../../composables/useI18n'
import { projectsApi } from './api'

const { t, locale } = useI18n()
const projects = shallowRef<Project[]>([])
const pinned = computed(() => projects.value.filter(project => project.pinned))
const request = new AbortController()
onMounted(async () => {
  try {
    const result = await projectsApi.list(request.signal)
    if (!request.signal.aborted) projects.value = result.projects
  } catch { /* All Projects remains available for retry. */ }
})
onBeforeUnmount(() => request.abort())
</script>

<template>
  <section class="home-projects home-panel" aria-labelledby="home-projects-title">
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
              <NButton tag="a" :href="href" text size="small" :aria-label="t('projects.all')" @click="navigate">
                <NIcon :component="ArrowUpRight" :size="18" aria-hidden="true" />
              </NButton>
            </template>
            {{ t('projects.all') }}
          </NTooltip>
        </RouterLink>
      </div>
    </header>
    <ul v-if="pinned.length" class="home-project-cards">
      <li v-for="project in pinned" :key="project.id">
        <RouterLink :to="{ name: 'project-detail', params: { projectId: project.id } }" :aria-label="project.name">
          <NIcon :component="Folder" :size="19" aria-hidden="true" />
          <span class="home-project-text">
            <strong>{{ project.name }}</strong>
            <small v-if="project.description">{{ project.description }}</small>
          </span>
          <NIcon :component="ChevronRight" :size="15" aria-hidden="true" />
        </RouterLink>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.home-page .home-projects { padding-block: 9px; }
.home-projects:not(:has(ul)) header { margin-bottom: 0; }
.home-projects h2 { white-space: nowrap; }
.home-project-actions { display: flex; gap: 8px; }
.home-project-actions :deep(a) { min-width: 28px; min-height: 28px; justify-content: center; color: var(--text-muted); }
.home-project-cards {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(130px, max-content);
  gap: 8px;
  margin: 0;
  padding: 2px;
  list-style: none;
  overflow-x: auto;
  scrollbar-width: none;
  scroll-snap-type: x proximity;
  overscroll-behavior-inline: contain;
}
.home-project-cards::-webkit-scrollbar { display: none; }
.home-project-cards li { min-width: 0; max-width: 245px; scroll-snap-align: start; }
.home-project-cards a {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 4px 10px;
  box-sizing: border-box;
  border: 1px solid var(--home-divider);
  border-radius: 8px;
  color: var(--text-muted);
  text-decoration: none;
}
.home-project-cards a:hover { background: var(--home-hover); border-color: var(--home-panel-border); }
.home-project-text { display: grid; min-width: 0; line-height: 1.45; }
.home-project-text > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-project-text strong { color: var(--text-h); font-size: .87rem; font-weight: 650; }
.home-project-text small { font-size: .75rem; }
@media (min-width: 701px) {
  .home-projects { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 14px; }
  .home-page .home-projects > header { display: contents; }
  .home-projects h2 { grid-column: 1; grid-row: 1; }
  .home-project-actions { grid-column: 3; grid-row: 1; }
  .home-project-cards { grid-column: 2; grid-row: 1; }
}
@media (max-width: 600px) {
  .home-project-cards li { max-width: min(220px, 68vw); }
}
</style>
