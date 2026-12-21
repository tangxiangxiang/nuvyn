<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { NButton, NIcon, NTooltip } from 'naive-ui'
import { ArrowUpRight, Folder, Plus } from '@vicons/tabler'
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
  <section class="home-projects" :class="{ 'home-panel': pinned.length > 0 }" aria-labelledby="home-projects-title">
    <header class="home-panel-heading">
      <h2 id="home-projects-title">
        {{ t('collections.title') }}<small v-if="locale === 'zh'" aria-hidden="true">COLLECTIONS</small>
      </h2>
      <div class="home-project-actions">
        <RouterLink :to="{ name: 'collections', query: { create: '1' } }" custom v-slot="{ href, navigate }">
          <NTooltip>
            <template #trigger>
              <NButton tag="a" :href="href" text size="small" :aria-label="t('collections.create')" @click="navigate">
                <NIcon :component="Plus" :size="18" aria-hidden="true" />
              </NButton>
            </template>
            {{ t('collections.create') }}
          </NTooltip>
        </RouterLink>
        <RouterLink :to="{ name: 'collections' }" custom v-slot="{ href, navigate }">
          <NTooltip>
            <template #trigger>
              <NButton tag="a" :href="href" text size="small" :aria-label="t('collections.all')" @click="navigate">
                <NIcon :component="ArrowUpRight" :size="18" aria-hidden="true" />
              </NButton>
            </template>
            {{ t('collections.all') }}
          </NTooltip>
        </RouterLink>
      </div>
    </header>
    <ul v-if="pinned.length" class="home-project-cards">
      <li v-for="project in pinned" :key="project.id">
        <RouterLink :to="{ name: 'collection-detail', params: { projectId: project.id } }" :aria-label="project.name">
          <NIcon :component="Folder" :size="19" aria-hidden="true" />
          <span class="home-project-text">
            <strong>{{ project.name }}</strong>
            <small v-if="project.description">{{ project.description }}</small>
          </span>
        </RouterLink>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.home-projects:not(.home-panel) { padding-inline: 2px; }
.home-projects:not(.home-panel) header { margin-bottom: 0; }
.home-projects h2 { white-space: nowrap; }
.home-project-actions { display: flex; gap: 8px; }
.home-project-actions :deep(a) { min-width: 28px; min-height: 28px; justify-content: center; color: var(--text-muted); }
.home-project-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.home-project-cards li { min-width: 0; }
.home-project-cards a {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  height: 46px;
  padding: 5px 9px;
  box-sizing: border-box;
  border-radius: 8px;
  color: var(--text-muted);
  text-decoration: none;
}
.home-project-cards a:hover { background: var(--home-hover); }
.home-project-text { display: grid; min-width: 0; line-height: 1.45; }
.home-project-text > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-project-text strong { color: var(--text-h); font-size: .87rem; font-weight: 650; }
.home-project-text small { font-size: .75rem; }
</style>
