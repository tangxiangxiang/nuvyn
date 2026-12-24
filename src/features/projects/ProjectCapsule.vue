<script setup lang="ts">
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import { Calendar, Database, FileText, LayoutGrid, Paperclip, Pin } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import type { HomeProject } from '../../../shared/projects'
import { useI18n } from '../../composables/useI18n'
import ProjectStatusLabel from './ProjectStatusLabel.vue'

const props = defineProps<{ project: HomeProject; scheduleCount?: number; showPin?: boolean }>()
const emit = defineEmits<{ activate: [event: MouseEvent] }>()
const { t, locale } = useI18n()
const projectIcons = [
  { kind: 'note', label: 'projects.note', icon: FileText },
  { kind: 'schedule', label: 'projects.schedule', icon: Calendar },
  { kind: 'ledger', label: 'projects.finance', icon: Database },
  { kind: 'board', label: 'projects.board', icon: LayoutGrid },
  { kind: 'attachments', label: 'projects.attachments', icon: Paperclip },
] as const
const counter = computed(() => new Intl.NumberFormat(locale.value === 'zh' ? 'zh-CN' : 'en', { notation: 'compact' }))
const resources = computed(() => projectIcons.flatMap(resource => {
  const count = resource.kind === 'schedule' ? props.scheduleCount ?? 0 : props.project.counts[resource.kind]
  return count > 0 ? [{ ...resource, count }] : []
}))
</script>

<template>
  <RouterLink :to="{ name: 'project-detail', params: { projectId: project.id } }" custom v-slot="{ href }">
    <a class="project-capsule" :href="href" :aria-label="project.name" aria-haspopup="dialog" :title="project.name"
      :data-project-id="project.id" :aria-describedby="project.status !== 'active' ? 'project-status-' + project.id : undefined" @click="emit('activate', $event)">
      <span class="project-capsule-title">
        <NIcon v-if="showPin && project.status === 'active' && project.pinned" :component="Pin" :size="14" :title="t('projects.pin')" aria-hidden="true" />
        <strong class="home-project-name">{{ project.name }}</strong>
        <ProjectStatusLabel :id="'project-status-' + project.id" :status="project.status" />
      </span>
      <span class="home-project-icons">
        <span v-for="{ label, icon, count } in resources" :key="label" class="home-project-icon" :title="`${t(label)}: ${count}`">
          <NIcon :component="icon" :size="14" aria-hidden="true" />
          <span>{{ count < 1000 ? count : counter.format(count) }}</span>
        </span>
      </span>
      <small v-if="project.description" class="home-project-description" :title="project.description">{{ project.description }}</small>
    </a>
  </RouterLink>
</template>

<style scoped>
.project-capsule-title { display: flex; align-items: center; gap: 5px; min-width: 0; }
.project-capsule-title :deep(.n-icon) { flex: none; }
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
