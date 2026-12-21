<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { NButton } from 'naive-ui'
import { RouterLink } from 'vue-router'
import type { Project } from '../../../shared/projects'
import { useI18n } from '../../composables/useI18n'
import { projectsApi } from './api'

const { t } = useI18n()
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
  <div class="home-projects">
    <section v-if="pinned.length" aria-labelledby="home-projects-title">
      <h2 id="home-projects-title">{{ t('projects.title') }}</h2>
      <ul>
        <li v-for="project in pinned" :key="project.id">
          <RouterLink :to="{ name: 'project-detail', params: { projectId: project.id } }">{{ project.name }}</RouterLink>
        </li>
      </ul>
    </section>
    <div class="home-project-actions">
      <RouterLink :to="{ name: 'projects', query: { create: '1' } }" custom v-slot="{ href, navigate }">
        <NButton tag="a" :href="href" text size="small" @click="navigate">{{ t('projects.create') }}</NButton>
      </RouterLink>
      <RouterLink :to="{ name: 'projects' }" custom v-slot="{ href, navigate }">
        <NButton tag="a" :href="href" text size="small" @click="navigate">{{ t('projects.all') }}</NButton>
      </RouterLink>
    </div>
  </div>
</template>

<style scoped>
.home-projects { margin-bottom: 24px; }
.home-projects h2 { margin: 0 0 10px; font-size: 1.02rem; color: var(--text-h); }
.home-projects ul { padding: 0; margin: 0 0 10px; list-style: none; }
.home-projects li { border-top: 1px solid var(--border); }
.home-projects li a { display: block; padding: 8px 0; color: var(--text); overflow-wrap: anywhere; text-decoration: none; }
.home-projects li a:hover { color: var(--accent); }
.home-project-actions { display: flex; gap: 18px; flex-wrap: wrap; }
.home-project-actions :deep(a) { color: var(--text-muted); }
</style>
