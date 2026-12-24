<script setup lang="ts">
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import { Calendar, Database, FileText, LayoutGrid, Paperclip } from '@vicons/tabler'
import type { HomeProject } from '../../../shared/projects'
import { useI18n } from '../../composables/useI18n'

const props = defineProps<{ project: HomeProject; scheduleCount?: number; aligned?: boolean }>()
const { t, locale } = useI18n()
const projectIcons = [
  { kind: 'note', label: 'projects.note', icon: FileText },
  { kind: 'schedule', label: 'projects.schedule', icon: Calendar },
  { kind: 'ledger', label: 'projects.finance', icon: Database },
  { kind: 'board', label: 'projects.board', icon: LayoutGrid },
  { kind: 'attachments', label: 'projects.attachments', icon: Paperclip },
] as const
const counter = computed(() => new Intl.NumberFormat(locale.value === 'zh' ? 'zh-CN' : 'en', { notation: 'compact' }))
const resources = computed(() => projectIcons.flatMap((resource, index) => {
  const count = resource.kind === 'schedule' ? props.scheduleCount ?? 0 : props.project.counts[resource.kind]
  return count > 0 ? [{ ...resource, count, column: index + 1 }] : []
}))
</script>

<template>
  <span class="home-project-icons" :class="{ 'is-aligned': aligned }">
    <span v-for="{ label, icon, count, column } in resources" :key="label" class="home-project-icon"
      :style="aligned ? { gridColumn: column } : undefined" :title="`${t(label)}: ${count}`">
      <NIcon :component="icon" :size="14" aria-hidden="true" />
      <span>{{ count < 1000 ? count : counter.format(count) }}</span>
    </span>
  </span>
</template>

<style scoped>
.home-project-icons { display: flex; gap: 8px; }
.home-project-icons.is-aligned { display: grid; width: min(100%, 208px); grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; align-items: center; }
.home-project-icon {
  display: flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
  font-size: .75rem;
  line-height: 14px;
  font-variant-numeric: tabular-nums;
}
.is-aligned .home-project-icon { min-width: 0; }
.home-project-icon :deep(.n-icon) { flex: none; display: grid; place-items: center; }
.home-project-icon :deep(svg) { display: block; }
.is-aligned .home-project-icon span { overflow: hidden; text-overflow: ellipsis; }
</style>
