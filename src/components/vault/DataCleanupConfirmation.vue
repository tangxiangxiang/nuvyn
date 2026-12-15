<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { NButton, NCheckbox, NInput, NModal } from 'naive-ui'
import {
  CLEANUP_APPLY, CLEANUP_BACKUP, DATA_REPAIR_MAX_BACKUP_BYTES, DATA_REPAIR_APPLY_PATH,
  DATA_REPAIR_BACKUP_PATH, type CleanupPlan, type NoteRepairCandidate,
} from '../../../shared/dataIntegrity'
import { repairRequest } from '../../lib/data-integrity'
import { saveVerifiedDownload } from '../../lib/instance-migration'
import { MIGRATION_ENVELOPE_BYTES } from '../../../shared/instanceMigration'
import { useI18n } from '../../composables/useI18n'

const props = defineProps<{ plan: CleanupPlan; candidates?: NoteRepairCandidate[] }>()
const emit = defineEmits<{ close: []; done: [number] }>()
const { t } = useI18n()
const owner = ref('')
const secret = ref('')
const repeat = ref('')
const paused = ref(false)
const consent = ref(false)
const downloaded = ref(false)
const saved = ref(false)
const file = ref<File>()
const error = ref('')
const busy = ref(false)
const commit = ref(props.candidates?.[0]?.commitSha)
const controller = new AbortController()
const valid = computed(() => owner.value && paused.value && consent.value && !busy.value &&
  (downloaded.value ? saved.value && file.value : secret.value === repeat.value && secret.value !== owner.value
    && [...secret.value].length >= 12 && new TextEncoder().encode(secret.value).length <= 1024))
function selectFile(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  saved.value = false
}

async function submit() {
  if (!valid.value) return
  const { signal } = controller
  busy.value = true
  error.value = ''
  const input = { planId: props.plan.id, ownerPassword: owner.value, confirmed: true,
    externalWritersPaused: true, commitSha: commit.value }
  try {
    if (!downloaded.value) {
      const response = await repairRequest(commit.value ? DATA_REPAIR_BACKUP_PATH : CLEANUP_BACKUP,
        { ...input, backupPassword: secret.value }, signal)
      const length = response.headers.get('Content-Length') ?? ''
      const bytes = Number(length)
      if (!/^\d+$/.test(length) || bytes > DATA_REPAIR_MAX_BACKUP_BYTES + MIGRATION_ENVELOPE_BYTES) {
        await response.body?.cancel()
        throw new Error('data-repair-backup-mismatch')
      }
      const filename = 'nuvyn-' + props.plan.id + '.nuvyn-repair'
      await saveVerifiedDownload(response, { bytes, filename }, undefined, signal)
      signal.throwIfAborted()
      downloaded.value = true
      secret.value = repeat.value = ''
    } else {
      if (!file.value || file.value.size > DATA_REPAIR_MAX_BACKUP_BYTES + 8192) throw new Error('data-repair-backup-mismatch')
      const bytes = new Uint8Array(await file.value.arrayBuffer())
      let raw = ''
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
      const response = await repairRequest(commit.value ? DATA_REPAIR_APPLY_PATH : CLEANUP_APPLY,
        { ...input, backupSaved: true, savedBackup: btoa(raw) }, signal)
      const result = await response.json()
      if (!signal.aborted) emit('done', result.removed ?? 0)
    }
  } catch (err) {
    const code = err instanceof Error ? err.message : ''
    error.value = code === 'data-repair-backup-mismatch' ? 'mismatch'
      : code.startsWith('data-repair-plan-') ? 'expired' : 'failed'
  } finally { busy.value = false }
}
onBeforeUnmount(() => {
  controller.abort()
  owner.value = secret.value = repeat.value = ''
  file.value = undefined
})
</script>

<template>
  <NModal show :z-index="10000" preset="card" class="cleanup-confirm" :style="{ width: 'min(450px, 94vw)' }"
    :title="t(commit ? 'data_integrity.cleanup.recover' : 'data_integrity.cleanup.title')"
    :mask-closable="false" :closable="!busy" :close-on-esc="!busy" @update:show="!$event && emit('close')">
    <form class="cleanup-form" :aria-busy="busy" @submit.prevent="submit">
      <template v-if="candidates">
        <label v-for="candidate in candidates" :key="candidate.commitSha">
          <input v-model="commit" type="radio" :value="candidate.commitSha" :disabled="busy || downloaded">
          {{ new Date(candidate.capturedAt).toLocaleString() }} · {{ candidate.commitSha.slice(0, 8) }}
          <span v-if="candidate.commitSha === commit">{{ candidate.preview.slice(0, 240) }}</span>
        </label>
      </template>
      <div v-else class="cleanup-plan-summary">
        <span v-if="plan.legacyDiaryNotes">{{ t('data_integrity.cleanup.legacy_diary_notes', { count: plan.legacyDiaryNotes }) }}</span>
        <span v-if="plan.notes > (plan.legacyDiaryNotes ?? 0)">{{ t('data_integrity.cleanup.missing_notes', { count: plan.notes - (plan.legacyDiaryNotes ?? 0) }) }}</span>
        <span v-if="plan.images">{{ t('data_integrity.cleanup.foreign_images', { count: plan.images }) }}</span>
      </div>
      <NCheckbox v-model:checked="consent" :disabled="busy">
        {{ t(commit ? 'data_integrity.cleanup.restore_consent' : 'data_integrity.cleanup.consent') }}
      </NCheckbox>
      <NCheckbox v-model:checked="paused" :disabled="busy">{{ t('migration.external_writers_paused') }}</NCheckbox>
      <label>{{ t('migration.owner_password') }}
        <NInput v-model:value="owner" type="password" :disabled="busy" :input-props="{ autocomplete: 'current-password' }" />
      </label>
      <template v-if="!downloaded">
        <label>{{ t('data_integrity.cleanup.password') }}
          <NInput v-model:value="secret" type="password" :disabled="busy" :input-props="{ autocomplete: 'new-password' }" />
        </label>
        <label>{{ t('data_integrity.cleanup.repeat') }}
          <NInput v-model:value="repeat" type="password" :disabled="busy" :input-props="{ autocomplete: 'new-password' }" />
        </label>
      </template>
      <template v-else>
        <label>{{ t('data_integrity.cleanup.verify') }}
          <input type="file" :disabled="busy" @change="selectFile">
        </label>
        <NCheckbox v-model:checked="saved" :disabled="busy || !file">{{ t('data_integrity.cleanup.saved') }}</NCheckbox>
      </template>
      <p v-if="error" class="auth-error" role="alert">{{ t('data_integrity.cleanup.' + error) }}</p>
      <div class="cleanup-form-actions">
        <NButton :disabled="busy" @click="emit('close')">{{ t('common.cancel') }}</NButton>
        <NButton type="primary" attr-type="submit" :disabled="!valid" :loading="busy">
          {{ t('data_integrity.cleanup.' + (!downloaded ? 'download' : commit ? 'recover' : 'apply')) }}
        </NButton>
      </div>
    </form>
  </NModal>
</template>

<style scoped>
.cleanup-form { display: grid; gap: 12px; max-height: 68dvh; overflow: auto; overflow-wrap: anywhere; scrollbar-width: none; }
.cleanup-form > *, input { min-width: 0; max-width: 100%; }
.cleanup-form p { margin: 0; }
.cleanup-form > label { display: grid; gap: 5px; }
.cleanup-plan-summary { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: .85rem; color: var(--nuvyn-text-muted); }
.cleanup-form-actions { display: flex; justify-content: end; gap: 8px; flex-wrap: wrap; }
</style>
