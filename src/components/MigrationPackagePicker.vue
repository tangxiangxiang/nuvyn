<script setup lang="ts">
import { NButton, NUpload, type UploadFileInfo } from 'naive-ui'
import { useI18n } from '../composables/useI18n'

const props = defineProps<{ inputId: string; disabled?: boolean }>()
const file = defineModel<File>()
const { t } = useI18n()

function choose({ file: selected }: { file: UploadFileInfo }) {
  if (!props.disabled && selected.file) file.value = selected.file
}
</script>

<template>
  <div class="migration-package-picker">
    <label :id="`${inputId}-label`" :for="inputId">{{ t('migration.setup_file') }}</label>
    <NUpload accept=".nuvyn" :disabled="disabled" :default-upload="false" :show-file-list="false"
      :file-list="[]" :trigger-style="{ display: 'block' }" :input-props="{ id: inputId, disabled }" @change="choose">
      <NButton :id="`${inputId}-choose`" block class="migration-package-picker-button" attr-type="button" :disabled="disabled"
        :aria-labelledby="`${inputId}-choose ${inputId}-label`" :title="file?.name">
        <span :id="`${inputId}-name`" class="migration-package-picker-name">{{ file?.name ?? t('migration.choose_file') }}</span>
      </NButton>
    </NUpload>
  </div>
</template>

<style scoped>
.migration-package-picker { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; min-width: 0; }
.migration-package-picker.auth-field { gap: 5px; }
.migration-package-picker-button { justify-content: flex-start; min-width: 0; }
.migration-package-picker-button :deep(.n-button__content) { min-width: 0; }
.migration-package-picker-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
