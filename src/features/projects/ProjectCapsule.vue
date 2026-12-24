<script setup lang="ts">
import { RouterLink } from 'vue-router'
import type { HomeProject } from '../../../shared/projects'
import ProjectResourceCounts from './ProjectResourceCounts.vue'

defineProps<{ project: HomeProject; scheduleCount?: number }>()
const emit = defineEmits<{ activate: [event: MouseEvent] }>()
</script>

<template>
  <RouterLink :to="{ name: 'project-detail', params: { projectId: project.id } }" custom v-slot="{ href }">
    <a class="project-capsule" :href="href" :aria-label="project.name" aria-haspopup="dialog" :title="project.name"
      :data-project-id="project.id" @click="emit('activate', $event)">
      <span class="project-capsule-title">
        <strong class="home-project-name">{{ project.name }}</strong>
      </span>
      <ProjectResourceCounts :project="project" :schedule-count="scheduleCount" />
      <small v-if="project.description" class="home-project-description" :title="project.description">{{ project.description }}</small>
    </a>
  </RouterLink>
</template>

<style scoped>
.project-capsule-title { display: flex; align-items: center; gap: 5px; min-width: 0; }
.project-capsule {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: auto 1lh;
  align-items: center;
  align-content: center;
  gap: 3px 12px;
  min-height: 66px;
  font-size: .875rem;
  line-height: 1.4;
  padding: 6px 12px;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 20px;
  color: var(--text-muted);
  text-decoration: none;
}
.project-capsule:hover { background: color-mix(in srgb, var(--accent) 5%, transparent); }
.home-project-name, .home-project-description {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.home-project-name { color: var(--text-h); font-size: 1rem; font-weight: 650; }
.home-project-description { grid-column: 1 / -1; font-size: .8rem; }
</style>
