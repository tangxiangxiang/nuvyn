<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { NButton, NCheckbox, NInput, NModal } from 'naive-ui'
import type { StorageEnrollmentStatus } from '../../../shared/dataIntegrity'
import { downloadEnrollmentBackup, enrollOwnerStorage } from '../../lib/owner-enrollment'
import { useI18n } from '../../composables/useI18n'

defineProps<{ storage: StorageEnrollmentStatus }>()
const emit = defineEmits<{ close: []; done: [] }>()
const { t } = useI18n()
const owner = ref('')
const secret = ref('')
const repeat = ref('')
const paused = ref(false)
const consent = ref(false)
const saved = ref(false)
const file = ref<File>()
const backup = ref<{ id: string; bytes: number }>()
const busy = ref(false)
const error = ref('')
const controller = new AbortController()
const valid = computed(() => owner.value && paused.value && consent.value && !busy.value
  && (backup.value ? saved.value && file.value?.size === backup.value.bytes
    : secret.value === repeat.value && secret.value !== owner.value && [...secret.value].length >= 12
      && new TextEncoder().encode(secret.value).length <= 1024))
function select(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  saved.value = false
}
async function submit() {
  if (!valid.value) return
  error.value = ''
  busy.value = true
  const { signal } = controller
  try {
    if (!backup.value) {
      backup.value = await downloadEnrollmentBackup(owner.value, secret.value, signal)
      // Final enrollment needs a fresh password entry and explicit approval.
      owner.value = secret.value = repeat.value = ''
      paused.value = consent.value = false
    } else if (file.value) {
      await enrollOwnerStorage(backup.value.id, owner.value, file.value, signal)
      if (!signal.aborted) emit('done')
    }
  } catch (failure) {
    if (signal.aborted || failure instanceof DOMException && failure.name === 'AbortError') return
    const code = failure instanceof Error ? failure.message : ''
    error.value = code === 'invalid-credentials' ? 'migration.owner_invalid'
      : code === 'download-too-large' ? 'migration.download_too_large'
      : code === 'storage-enrollment-plan-stale' || code === 'source-changed' ? 'data_integrity.enrollment.stale'
      : code === 'storage-enrollment-backup-mismatch' ? 'data_integrity.enrollment.mismatch'
      : 'data_integrity.enrollment.failed'
    if (code === 'storage-enrollment-plan-stale' || code === 'source-changed') {
      backup.value = file.value = undefined
      saved.value = false
    }
  } finally { busy.value = false }
}
onBeforeUnmount(() => {
  controller.abort()
  owner.value = secret.value = repeat.value = ''
  file.value = undefined
})
</script>

<template>
  <NModal show preset="card" :z-index="10000" :style="{ width: 'min(470px, 94vw)' }"
    :title="t('data_integrity.enrollment.title')" :mask-closable="false" :closable="!busy"
    :close-on-esc="!busy" @update:show="!$event && emit('close')">
    <form class="enrollment-form" @submit.prevent="submit">
      <p>{{ t('data_integrity.enrollment.explainer') }}</p>
      <div>{{ t('data_integrity.enrollment.vault') }} <code>{{ storage.vault }}</code></div>
      <div>{{ t('data_integrity.enrollment.database') }} <code>{{ storage.database }}</code></div>
      <NCheckbox v-model:checked="consent" :disabled="busy">
        {{ t(backup ? 'data_integrity.enrollment.consent' : 'data_integrity.enrollment.backup_consent') }}
      </NCheckbox>
      <NCheckbox v-model:checked="paused" :disabled="busy">{{ t('migration.external_writers_paused') }}</NCheckbox>
      <label>{{ t('migration.owner_password') }}
        <NInput v-model:value="owner" type="password" :disabled="busy" :input-props="{ autocomplete: 'current-password' }" />
      </label>
      <template v-if="!backup">
        <label>{{ t('data_integrity.cleanup.password') }}
          <NInput v-model:value="secret" type="password" :disabled="busy" :input-props="{ autocomplete: 'new-password' }" />
        </label>
        <label>{{ t('data_integrity.cleanup.repeat') }}
          <NInput v-model:value="repeat" type="password" :disabled="busy" :input-props="{ autocomplete: 'new-password' }" />
        </label>
      </template>
      <template v-else>
        <label>{{ t('data_integrity.enrollment.select') }}
          <input type="file" accept=".nuvyn-enrollment-backup" :disabled="busy" @change="select">
        </label>
        <NCheckbox v-model:checked="saved" :disabled="busy || !file">{{ t('data_integrity.cleanup.saved') }}</NCheckbox>
        <p v-if="file && file.size !== backup.bytes" role="alert">{{ t('data_integrity.enrollment.mismatch') }}</p>
      </template>
      <p v-if="error" role="alert">{{ t(error) }}</p>
      <div class="enrollment-actions">
        <NButton :disabled="busy" @click="emit('close')">{{ t('common.cancel') }}</NButton>
        <NButton type="primary" attr-type="submit" :loading="busy" :disabled="!valid">
          {{ t(backup ? 'data_integrity.enrollment.establish' : 'data_integrity.enrollment.download') }}
        </NButton>
      </div>
    </form>
  </NModal>
</template>

<style scoped>
.enrollment-form { display: grid; gap: 12px; max-height: 68dvh; overflow: auto; overflow-wrap: anywhere; scrollbar-width: none; }
.enrollment-form > *, input { min-width: 0; max-width: 100%; }
.enrollment-form p { margin: 0; }
.enrollment-actions { display: flex; justify-content: end; gap: 8px; flex-wrap: wrap; }
</style>
