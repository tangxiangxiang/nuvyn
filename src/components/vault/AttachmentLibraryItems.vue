<script setup lang="ts">
import { File, Photo, Shape } from '@vicons/tabler'
import { NIcon } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { attachmentFormatLabel, meaningfulAttachmentName } from '../../lib/attachmentFormat'
import type { ManagedAttachment } from '../../../shared/attachmentProtocol'
import AttachmentImagePreview from './AttachmentImagePreview.vue'

defineProps<{
  items: ManagedAttachment[]
  grid: boolean
  selecting: boolean
  selectedKeys: ReadonlySet<string>
  disabled: boolean
  keyFor: (item: ManagedAttachment) => string
  nameFor: (item: ManagedAttachment) => string
  sizeFor: (bytes: number | null) => string
  dateFor: (timestamp: number | null) => string
}>()
defineEmits<{ open: [item: ManagedAttachment, event: MouseEvent]; toggle: [item: ManagedAttachment, event: Event] }>()
const { t } = useI18n()
</script>

<template>
  <div class="attachment-resource-list" :class="{ 'is-grid': grid }" role="list" :aria-label="t('attachments.list_label')">
    <div v-for="item in items" :key="keyFor(item)" class="library-item" :class="{ 'is-selected': selectedKeys.has(keyFor(item)) }" role="listitem">
      <input v-if="selecting" type="checkbox" :aria-label="nameFor(item)" :checked="selectedKeys.has(keyFor(item))" :disabled="disabled" @click="$emit('toggle', item, $event)">
      <button class="attachment-resource-row" type="button" :disabled="disabled" :aria-label="nameFor(item)" @click="$emit('open', item, $event)">
        <span class="library-art">
          <AttachmentImagePreview v-if="grid && (item.type === 'image' || item.type === 'material') && !item.archived" :item="item" compact lazy />
          <NIcon v-else aria-hidden="true"><component :is="item.type === 'image' ? Photo : item.type === 'material' ? Shape : File" /></NIcon>
        </span>
        <span v-if="grid" class="library-grid-metadata">
          <strong v-if="meaningfulAttachmentName(item)" :title="nameFor(item)">{{ nameFor(item) }}</strong>
          <small>{{ attachmentFormatLabel(item) ?? t(`attachments.type.${item.type}`) }} · {{ sizeFor(item.byteSize) }}</small>
        </span>
        <template v-else>
          <strong :title="nameFor(item)">{{ nameFor(item) }}</strong>
          <small class="library-source">{{ t(`attachments.source.${item.source}`) }} · {{ t(`attachments.type.${item.type}`) }}</small>
          <small>{{ sizeFor(item.byteSize) }}</small>
          <small class="library-date">{{ dateFor(item.modifiedAt) }}</small>
        </template>
      </button>
    </div>
  </div>
</template>

<style scoped>
.attachment-resource-list { flex: 1 1 auto; min-height: 0; overflow: auto; scrollbar-width: none; padding: 2px; }
.is-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 122px), 1fr)); align-content: start; gap: 12px; }
.library-item { min-width: 0; position: relative; display: flex; align-items: stretch; }
.is-grid .library-item { max-width: 156px; }
.library-item input { position: absolute; inset-inline-end: 8px; top: 50%; transform: translateY(-50%); z-index: 1; margin: 0; accent-color: var(--settings-accent); }
.is-grid .library-item input { top: auto; inset-block-end: 8px; transform: none; }
.library-item.is-selected .attachment-resource-row { background: color-mix(in srgb, var(--settings-accent) 10%, transparent); }
.attachment-resource-row { flex: 1; min-width: 0; display: grid; grid-template-columns: auto minmax(0, 1fr) minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 12px; padding: 8px; padding-inline-end: 28px; border: 0; border-bottom: 1px solid var(--settings-border); background: transparent; color: var(--settings-text); font: inherit; text-align: start; cursor: pointer; }
.attachment-resource-row:hover { background: color-mix(in srgb, var(--settings-accent) 7%, transparent); }
.attachment-resource-row:focus-visible { outline: 2px solid var(--settings-accent); outline-offset: -2px; }
.is-grid .attachment-resource-row { grid-template-columns: minmax(0, 1fr); align-content: start; gap: 5px; padding: 6px; border-bottom: 0; border-radius: 6px; }
.library-grid-metadata { display: grid; min-width: 0; gap: 3px; padding: 0 20px 1px 2px; }
.library-art { display: grid; place-items: center; }
.is-grid .library-art {
  position: relative; width: 100%; aspect-ratio: 1; min-width: 0; min-height: 0;
  font-size: 28px; border-radius: 4px; overflow: hidden;
  background: color-mix(in srgb, var(--settings-muted) 6%, transparent);
}
.is-grid .library-art :deep(.attachment-image-preview) { position: absolute; inset: 9px; width: auto; height: auto; }
.is-grid .library-art :deep(img) { position: absolute; inset: 0; width: 100%; height: 100%; max-height: 100%; object-fit: contain; }
.attachment-resource-row strong, .attachment-resource-row small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.attachment-resource-row strong { font-size: .84rem; }
.attachment-resource-row small { color: var(--settings-muted); font-size: .75rem; }
@media (max-width: 560px) {
  .attachment-resource-row { grid-template-columns: auto minmax(0, 1fr) auto; }
  .library-source, .library-date { display: none; }
}
</style>
