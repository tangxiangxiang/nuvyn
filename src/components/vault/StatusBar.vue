<script setup lang="ts">
import { computed, type Component } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { ChevronLeft, ChevronRight, CircleCheck, CircleDot, CircleX, Loader, WifiOff } from '@vicons/tabler'
import type { DocumentSavePresentation } from '../../composables/vault/editor-tabs/savePresentation'
import type { NoteReadingNeighbors } from './fileTreeProjection'
import type { ExternalChangeKind } from './tabs'
import { useI18n } from '../../composables/useI18n'

const props = defineProps<{
  path: string | null
  save: DocumentSavePresentation
  documentState: 'ready' | 'loading' | 'load-error' | 'none'
  size: number
  focusWidth: boolean
  readingMode?: boolean
  readingNeighbors?: NoteReadingNeighbors | null
  externalKind?: ExternalChangeKind | null
}>()
const emit = defineEmits<{
  'toggle-focus-width': []
  'navigate-reading': [direction: keyof NoteReadingNeighbors]
  'retry-save': []
  'copy-content': []
  'external-diff': []
  'external-disk': []
  'external-local': []
}>()
const { t } = useI18n()

const readingActions = computed(() => (['previous', 'next'] as const).map(direction => {
  const target = props.readingNeighbors?.[direction]
  const previous = direction === 'previous'
  return {
    direction,
    icon: previous ? ChevronLeft : ChevronRight,
    disabled: !target,
    label: target
      ? t(previous ? 'status.previous_note_target' : 'status.next_note_target', { title: target.title })
      : t(previous ? 'status.previous_note' : 'status.next_note'),
  }
}))

// Status icon. Each presentation status maps to a public Tabler component
// (or no glyph for states without a document).
// Clean idle and explicitly saved share a visual state only after load.
const displayStatus = computed(() => {
  // A rejected document route has no verified path to display.
  if (props.documentState === 'load-error') return 'load-error'
  if (!props.path || props.documentState === 'none') return null
  if (props.documentState !== 'ready') return props.documentState
  return props.save.status === 'idle' ? 'saved' : props.save.status
})

const statusIcon = computed<Component | null>(() => {
  switch (displayStatus.value) {
    case 'loading': return Loader
    case 'load-error': return CircleX
    case 'dirty':    return CircleDot
    case 'saving':   return Loader
    case 'saving-dirty': return Loader
    case 'saved':    return CircleCheck
    case 'error':    return CircleX
    case 'offline':  return WifiOff
    case 'external': return CircleDot
    default:         return null
  }
})

const statusLabel = computed(() => {
  switch (displayStatus.value) {
    case 'loading': return t('status.loading_document')
    case 'load-error': return t('status.load_error')
    case 'saving': return t('status.saving')
    case 'saving-dirty': return t('status.saving_dirty')
    case 'dirty': return t('status.unsaved')
    case 'saved': return t('status.saved')
    case 'error': return t('status.error')
    case 'offline': return t('status.offline')
    case 'external': return t('status.external')
    default: return '—'
  }
})

const sizeLabel = computed(() => {
  if (!props.size) return ''
  if (props.size < 1024) return `${props.size} B`
  return `${(props.size / 1024).toFixed(1)} KB`
})

// Path segments for the center group. Drops the .md extension from
// the leaf segment — it's an internal storage detail, not part of
// the document's identity. Rendered inline with `›`
// separators in a single text run so a single `text-overflow:
// ellipsis` on the wrapper handles long-path truncation.
const pathLabel = computed(() => {
  if (!props.path) return null
  const segs = props.path.split('/')
  const last = segs.length - 1
  if (last >= 0 && segs[last].endsWith('.md')) segs[last] = segs[last].slice(0, -3)
  return segs.join(' › ')
})
</script>

<template>
  <footer class="status-bar" :aria-label="t('status.label')">
    <div class="sb-left" aria-live="polite" aria-atomic="true">
      <!-- aria-live="polite" so screen readers hear the save state
           change ("Unsaved" → "Saving…" → "Saved") without being
           interrupted. aria-atomic="true" re-announces the whole
           status instead of just the diff. -->
      <NButton
        v-if="documentState === 'ready' && save.retryable"
        attr-type="button"
        text
        :bordered="false"
        class="sb-item sb-status sb-status-retry"
        :data-status="displayStatus ?? undefined"
        :title="t('status.retry_title', { status: statusLabel })"
        :aria-label="t('status.retry')"
        @click="emit('retry-save')"
      >
        <NIcon v-if="statusIcon" class="sb-status-glyph" aria-hidden="true">
          <component :is="statusIcon" />
        </NIcon>
        {{ statusLabel }}
      </NButton>
      <span
        v-else
        class="sb-item sb-status"
        :data-status="displayStatus ?? undefined"
        :title="displayStatus === 'error' || displayStatus === 'load-error' ? statusLabel : undefined"
      >
        <NIcon v-if="statusIcon" class="sb-status-glyph" aria-hidden="true">
          <component :is="statusIcon" />
        </NIcon>
        {{ statusLabel }}
      </span>
    </div>
    <!-- Center group carries the document path (formerly the
         breadcrumb row above the editor). It owns the flexible
         middle of the footer so the left save-status and the right
         size/format metadata never get squeezed. The chain
         ellipsizes from the right edge when the path is longer
         than the available width. -->
    <div class="sb-center" :aria-label="t('status.path')">
      <span v-if="pathLabel" class="sb-path" :title="pathLabel">{{ pathLabel }}</span>
      <span v-else class="sb-path sb-path-empty">—</span>
    </div>
    <div class="sb-right">
      <template v-if="save.status === 'external' && externalKind !== 'deleted' && externalKind !== 'unreadable'">
        <NButton attr-type="button" text :bordered="false" class="sb-copy-content" :title="t('status.external_diff')" :aria-label="t('status.external_diff')" @click="emit('external-diff')">⇄</NButton>
        <NButton attr-type="button" text :bordered="false" class="sb-copy-content" :title="t('status.use_disk')" :aria-label="t('status.use_disk')" @click="emit('external-disk')">↓</NButton>
        <NButton attr-type="button" text :bordered="false" class="sb-copy-content" :title="t('status.keep_local')" :aria-label="t('status.keep_local')" @click="emit('external-local')">↑</NButton>
      </template>
      <template v-else-if="save.status === 'external' && externalKind === 'deleted'">
        <NButton attr-type="button" text :bordered="false" class="sb-copy-content" :title="t('status.external_diff')" :aria-label="t('status.external_diff')" @click="emit('external-diff')">&#8644;</NButton>
        <NButton attr-type="button" text :bordered="false" class="sb-copy-content" :title="t('status.keep_local')" :aria-label="t('status.keep_local')" @click="emit('external-local')">&#8593;</NButton>
      </template>
      <template v-else-if="save.status === 'external'">
        <NButton attr-type="button" text :bordered="false" class="sb-copy-content" :title="t('status.use_disk')" :aria-label="t('status.use_disk')" @click="emit('external-disk')">&#8595;</NButton>
        <NButton attr-type="button" text :bordered="false" class="sb-copy-content" :title="t('status.keep_local')" :aria-label="t('status.keep_local')" @click="emit('external-local')">&#8593;</NButton>
      </template>
      <NButton
        v-if="save.dirty || save.attention"
        attr-type="button"
        text
        :bordered="false"
        class="sb-copy-content"
        :aria-label="t('status.copy_content')"
        :title="t('status.copy_content')"
        @click="emit('copy-content')"
      >⧉</NButton>
      <div v-if="readingNeighbors" class="sb-reading-actions">
        <NButton
          v-for="action in readingActions"
          :key="action.direction"
          attr-type="button"
          text
          :bordered="false"
          class="sb-reading-nav"
          :data-reading-direction="action.direction"
          :aria-label="action.label"
          :title="action.label"
          :disabled="action.disabled"
          @click="emit('navigate-reading', action.direction)"
        >
          <NIcon :component="action.icon" :size="14" aria-hidden="true" />
        </NButton>
      </div>
      <NButton
        v-else-if="!readingMode"
        attr-type="button"
        text
        :bordered="false"
        class="sb-focus-width"
        :class="{ active: focusWidth }"
        :aria-pressed="focusWidth"
        :aria-label="t('status.toggle_focus')"
        :title="t(focusWidth ? 'status.full_width' : 'status.focus_width')"
        @click="emit('toggle-focus-width')"
      >⇔</NButton>
      <span class="sb-item">{{ t('status.markdown') }}</span>
      <span class="sb-item sb-size">{{ sizeLabel }}</span>
    </div>
  </footer>
</template>

<style scoped>
/* Center group owns the flexible middle of the footer. `min-width: 0`
   is the critical bit — without it, flex children refuse to shrink
   below their intrinsic content width and overflow the footer.
   The .sb-path inline block inside lets text-overflow:ellipsis
   actually clip the run; flex containers themselves don't honor it. */
.sb-center {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0 12px;
  font-size: 0.75rem;
  color: var(--vs-text-2, #aaa);
  user-select: none;
  overflow: hidden;
  display: flex;
  align-items: center;
}
.sb-path {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.sb-path-empty {
  font-style: italic;
  color: var(--vs-text-3, #888);
}
.sb-status-retry {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.sb-status-glyph {
  display: inline-flex;
  align-items: center;
  vertical-align: -2px;
  margin-right: 3px;
  color: currentColor;
}
.sb-status-glyph :deep(svg) { display: block; }
/* Keep the right-hand controls still across B/KB labels and empty sizes. */
.sb-size {
  flex: 0 0 9ch;
  text-align: end;
  font-variant-numeric: tabular-nums;
}
.sb-reading-actions { display: inline-flex; align-items: center; }
.sb-focus-width, .sb-copy-content, .sb-reading-nav {
  width: 22px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--vs-text-3, #888);
  font: inherit;
  cursor: pointer;
}
.sb-reading-nav:disabled { opacity: 0.45; cursor: default; }
.sb-reading-nav:not(:disabled):hover,
.sb-focus-width:hover { background: var(--vs-hover-bg); color: var(--vs-text-1); }
.sb-focus-width.active { color: var(--vs-accent); }
</style>
