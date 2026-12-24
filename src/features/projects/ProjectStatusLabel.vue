<script setup lang="ts">
import type { ProjectStatus } from '../../../shared/projects'
import { useI18n } from '../../composables/useI18n'

defineProps<{ status: ProjectStatus; showActive?: boolean }>()
const { t } = useI18n()
</script>

<template>
  <span v-if="showActive || status !== 'active'" class="project-status-label">{{ t('projects.status.' + status) }}</span>
</template>

<style scoped>
.project-status-label {
  flex: none;
  color: var(--text-muted);
  font-size: .78rem;
  font-weight: 400;
  white-space: nowrap;
}
</style>
