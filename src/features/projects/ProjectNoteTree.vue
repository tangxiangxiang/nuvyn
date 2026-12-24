<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ChevronDown, ChevronRight, FileText, Folder, X } from '@vicons/tabler'
import { RouterLink } from 'vue-router'
import type { ProjectReference } from '../../../shared/projects'
import { useI18n } from '../../composables/useI18n'
import { buildProjectNoteTree, type ProjectNoteTreeNode } from './projectNoteTree'

const props = defineProps<{ references: ProjectReference[]; busy: boolean }>()
const emit = defineEmits<{ unlink: [reference: ProjectReference] }>()
const { t } = useI18n()
const collapsed = ref(new Set<string>())
const tree = computed(() => buildProjectNoteTree(props.references))
const visible = computed(() => {
  const rows: { node: ProjectNoteTreeNode; depth: number }[] = []
  const visit = (nodes: ProjectNoteTreeNode[], depth: number) => {
    for (const node of nodes) {
      rows.push({ node, depth })
      if (node.kind === 'folder' && !collapsed.value.has(node.path)) visit(node.children, depth + 1)
    }
  }
  visit(tree.value, 0)
  return rows
})
function toggle(path: string) {
  if (collapsed.value.has(path)) collapsed.value.delete(path)
  else collapsed.value.add(path)
}
</script>

<template>
  <ul class="project-note-tree" tabindex="0" :aria-label="t('projects.note')">
    <li v-for="{ node, depth } in visible" :key="node.kind === 'folder' ? 'folder:' + node.path : 'note:' + node.reference.id"
      class="project-note-tree-row" :data-depth="depth" :style="{ '--note-depth': depth }">
      <button v-if="node.kind === 'folder'" type="button" class="project-note-tree-target"
        :aria-expanded="!collapsed.has(node.path)" :title="node.name" @click="toggle(node.path)">
        <NIcon :component="collapsed.has(node.path) ? ChevronRight : ChevronDown" :size="16" aria-hidden="true" />
        <NIcon :component="Folder" :size="17" aria-hidden="true" />
        <span class="project-note-tree-name">{{ node.name }}</span>
        <span class="project-note-tree-count">{{ node.count }}</span>
      </button>
      <template v-else>
        <RouterLink class="project-note-tree-target" :to="{ name: 'note-editor', params: { noteId: node.reference.id } }" :title="node.reference.title" :aria-label="node.reference.title">
          <span class="project-note-tree-spacer" aria-hidden="true" />
          <NIcon :component="FileText" :size="17" aria-hidden="true" />
          <span class="project-note-tree-name">{{ node.reference.title }}</span>
        </RouterLink>
        <NButton size="tiny" quaternary class="project-note-tree-unlink" :disabled="busy"
          :aria-label="t('projects.unlink') + ': ' + node.reference.title" @click="emit('unlink', node.reference)">
          <NIcon :component="X" :size="15" aria-hidden="true" />
        </NButton>
      </template>
    </li>
  </ul>
</template>

<style scoped>
.project-note-tree { flex: 1 1 auto; min-height: 0; min-width: 0; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain; list-style: none; margin: 0; padding: 0; }
.project-note-tree::-webkit-scrollbar { display: none; }
.project-note-tree-row { min-width: 0; display: flex; align-items: center; border-radius: 6px; padding-inline-start: min(calc(var(--note-depth) * 20px), 35%); }
.project-note-tree-row:hover { background: var(--bg-soft); }
.project-note-tree-target { box-sizing: border-box; display: flex; flex: 1; min-width: 0; min-height: 39px; align-items: center; gap: 8px; padding: 4px 8px; color: var(--text); background: none; border: 0; font: inherit; text-decoration: none; text-align: start; cursor: pointer; border-radius: 6px; }
.project-note-tree-target > .n-icon { flex: none; color: var(--text-muted); }
.project-note-tree-name { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--text-h); }
.project-note-tree-count { flex: none; color: var(--text-muted); font-size: .8rem; font-variant-numeric: tabular-nums; }
.project-note-tree-spacer { flex: none; width: 16px; }
.project-note-tree-unlink { flex: none; width: 24px; margin-inline-end: 3px; opacity: 0; color: var(--text-muted); }
.project-note-tree-row:hover .project-note-tree-unlink, .project-note-tree-row:focus-within .project-note-tree-unlink { opacity: 1; }
</style>
