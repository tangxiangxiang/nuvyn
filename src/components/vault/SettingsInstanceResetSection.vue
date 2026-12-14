<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NCheckbox, NInput, NModal } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { cancelPreparedMigrationExport, chooseMigrationDestination, downloadPreparedMigrationExport,
  InstanceMigrationError, prepareMigrationExport } from '../../lib/instance-migration'
import {
  cancelInstanceReset, checkResetOutcome, confirmInstanceReset, downloadResetBackup, getInstanceResetStatus,
  activateDevelopmentReset, cancelDevelopmentReset, prepareDevelopmentReset, type ResetAvailability, type ResetBackup,
} from '../../lib/instance-reset'

const { t } = useI18n()
const lifetime = new AbortController()
const availability = ref<ResetAvailability>()
const open = ref(false)
const busy = ref(false)
const awaitingResult = ref(false)
const development = computed(() => availability.value?.mode === 'development')
const extraExport = ref(false)
const developmentId = ref('')
const backup = ref<ResetBackup>()
const file = ref<File>()
const ownerPassword = ref('')
const packagePassword = ref('')
const repeat = ref('')
const confirmation = ref('')
const acknowledged = ref(false)
const paused = ref(false)
const saved = ref(false)
const error = ref('')
const validExportPassword = computed(() => [...packagePassword.value].length >= 12
  && new TextEncoder().encode(packagePassword.value).length <= 1024
  && packagePassword.value === repeat.value && packagePassword.value !== ownerPassword.value)
const valid = computed(() => Boolean(ownerPassword.value && paused.value && !busy.value && !awaitingResult.value && (
  development.value ? confirmation.value === 'RESET' && (!extraExport.value || validExportPassword.value)
    : backup.value ? acknowledged.value && saved.value && confirmation.value === 'RESET' && file.value?.size === backup.value.bytes
      : validExportPassword.value
)))
const unavailableMessage = computed(() => {
  switch (availability.value?.code) {
    case 'reset-unsupported-storage': return 'reset.unsupported'
    case 'reset-setup-token-required': return 'reset.setup_token'
    case 'cutover-control-already-used': return 'reset.retained'
    case 'storage-pairing-required': return 'reset.unpaired'
    default: return 'reset.unavailable'
  }
})

function clear() {
  backup.value = file.value = undefined
  ownerPassword.value = packagePassword.value = repeat.value = confirmation.value = error.value = ''
  developmentId.value = ''
  paused.value = acknowledged.value = saved.value = extraExport.value = false
}
function close() {
  if (busy.value || awaitingResult.value) return
  if (backup.value) void cancelInstanceReset(backup.value.id).catch(() => {})
  clear()
  open.value = false
}
function select(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  saved.value = false
}
function errorLabel(failure: unknown) {
  const code = failure instanceof InstanceMigrationError ? failure.code : ''
  if (code === 'invalid-credentials') return 'migration.owner_invalid'
  if (code === 'download-too-large') return 'migration.download_too_large'
  if (code === 'reset-backup-mismatch') return 'reset.mismatch'
  if (code === 'reset-plan-stale' || code === 'reset-source-changed') return 'reset.stale'
  return 'reset.failed'
}
async function pollResult(id: string) {
  busy.value = true
  error.value = ''
  try {
    for (let attempt = 0; attempt < 30 && !lifetime.signal.aborted; ++attempt) {
      const result = await checkResetOutcome(id, AbortSignal.any([lifetime.signal, AbortSignal.timeout(3000)]))
        .catch(() => undefined)
      if (result === 'reset') {
        window.location.assign('/setup')
        return
      }
      if (result === 'failed' || result === 'rolled-back') {
        awaitingResult.value = false
        clear()
        error.value = 'reset.unchanged'
        return
      }
      await new Promise<void>(resolve => setTimeout(resolve, 1000))
    }
    if (!lifetime.signal.aborted) error.value = 'reset.status_unknown'
  } finally { busy.value = false }
}

async function submit() {
  if (!valid.value) return
  const current = backup.value
  busy.value = true
  error.value = ''
  try {
    if (development.value) {
      if (extraExport.value) {
        const destination = await chooseMigrationDestination('nuvyn-before-reset.nuvyn')
        const job = await prepareMigrationExport({ ownerPassword: ownerPassword.value, packagePassword: packagePassword.value,
          externalWritersPaused: true, exportMode: 'complete' }, lifetime.signal)
        try { await downloadPreparedMigrationExport(job, destination, lifetime.signal) }
        catch (failure) {
          await cancelPreparedMigrationExport(job).catch(() => {})
          throw failure
        }
      }
      const id = await prepareDevelopmentReset(ownerPassword.value, lifetime.signal)
      developmentId.value = id
      try { await activateDevelopmentReset(id, lifetime.signal) }
      catch (failure) {
        if (failure instanceof InstanceMigrationError && failure.code !== 'dev-reset-in-progress') {
          await cancelDevelopmentReset(id).catch(() => {})
          throw failure
        }
        if (lifetime.signal.aborted) return
        // We already have the operation ID and received the cookie. Never
        // transmit activation again on an ambiguous network disconnect.
      }
      awaitingResult.value = true
      ownerPassword.value = packagePassword.value = repeat.value = ''
      await pollResult(id)
      return
    }
    if (!current) {
      backup.value = await downloadResetBackup(ownerPassword.value, packagePassword.value, lifetime.signal)
      ownerPassword.value = packagePassword.value = repeat.value = ''
      paused.value = false
      return
    }
    try {
      await confirmInstanceReset(current, file.value!, ownerPassword.value, lifetime.signal)
    } catch (failure) {
      if (failure instanceof InstanceMigrationError && failure.code !== 'reset-restart-required') throw failure
      if (lifetime.signal.aborted) return
      // A lost connection is not permission to send a second reset.
    }
    awaitingResult.value = true
    ownerPassword.value = ''
    await pollResult(current.id)
  } catch (failure) {
    if (lifetime.signal.aborted || failure instanceof DOMException && failure.name === 'AbortError') return
    const label = errorLabel(failure)
    if (label === 'reset.stale') clear()
    error.value = label
  } finally { busy.value = false }
}

onMounted(async () => {
  try { availability.value = await getInstanceResetStatus(lifetime.signal) }
  catch { if (!lifetime.signal.aborted) availability.value = { available: false } }
})
onBeforeUnmount(() => {
  if (backup.value && !awaitingResult.value && !busy.value) void cancelInstanceReset(backup.value.id).catch(() => {})
  lifetime.abort()
  clear()
})
</script>

<template>
  <section class="reset-section">
    <div>
      <h3>{{ t('reset.restore_initial') }}</h3>
      <p>{{ t('reset.teaser') }}</p>
    </div>
    <NButton type="error" size="small" :disabled="!availability?.available" @click="open = true">
      {{ t('reset.action') }}
    </NButton>
    <dl v-if="availability?.storage" class="reset-storage">
      <dt>{{ t('reset.current_vault_path') }}</dt><dd>{{ availability.storage.vault }}</dd>
      <dt>{{ t('reset.current_data_path') }}</dt><dd>{{ availability.storage.data }}</dd>
    </dl>
    <p v-if="availability && !availability.available" class="reset-unavailable">
      {{ t(unavailableMessage) }}
      <a v-if="availability.code === 'reset-unsupported-storage'"
        href="https://github.com/tangxiangxiang/nuvyn/blob/main/docs/deployment/docker.md"
        target="_blank" rel="noopener noreferrer">{{ t('reset.deployment_guide') }}</a>
    </p>
  </section>
  <NModal v-if="open" show preset="card" :z-index="10000"
    :style="{ width: 'min(470px, 94vw)' }" :title="t('reset.title')" :aria-label="t('reset.title')" :mask-closable="false"
    :closable="!busy && !awaitingResult" :close-on-esc="!busy && !awaitingResult" @update:show="!$event && close()">
    <form class="reset-form" @submit.prevent="submit">
      <p>{{ t(awaitingResult ? 'reset.restarting' : 'reset.effect') }}</p>
      <template v-if="!awaitingResult">
        <label>{{ t('migration.owner_password') }}
          <NInput v-model:value="ownerPassword" type="password" :disabled="busy" :input-props="{ autocomplete: 'current-password' }" />
        </label>
        <NCheckbox v-model:checked="paused" :disabled="busy">{{ t('migration.external_writers_paused') }}</NCheckbox>
        <template v-if="development">
          <p>{{ t('reset.development_checkpoint') }}</p>
          <label>{{ t('reset.type_confirmation') }}
            <NInput v-model:value="confirmation" :disabled="busy" :input-props="{ autocomplete: 'off', spellcheck: false }" />
          </label>
          <NCheckbox v-model:checked="extraExport" :disabled="busy">{{ t('reset.development_extra_export') }}</NCheckbox>
        </template>
        <template v-if="development ? extraExport : !backup">
          <label>{{ t('data_integrity.cleanup.password') }}
            <NInput v-model:value="packagePassword" type="password" :disabled="busy" :input-props="{ autocomplete: 'new-password' }" />
          </label>
          <label>{{ t('data_integrity.cleanup.repeat') }}
            <NInput v-model:value="repeat" type="password" :disabled="busy" :input-props="{ autocomplete: 'new-password' }" />
          </label>
        </template>
        <template v-else-if="!development">
          <label>{{ t('reset.select_backup') }}
            <input type="file" :disabled="busy" @change="select">
          </label>
          <p v-if="file && backup && file.size !== backup.bytes" role="alert">{{ t('reset.mismatch') }}</p>
          <NCheckbox v-model:checked="saved" :disabled="busy || !file">{{ t('data_integrity.cleanup.saved') }}</NCheckbox>
          <NCheckbox v-model:checked="acknowledged" :disabled="busy">{{ t('reset.acknowledge') }}</NCheckbox>
          <label>{{ t('reset.type_confirmation') }}
            <NInput v-model:value="confirmation" :disabled="busy" :input-props="{ autocomplete: 'off', spellcheck: false }" />
          </label>
        </template>
      </template>
      <p v-if="error" role="alert">{{ t(error) }}</p>
      <div class="reset-actions">
        <template v-if="!awaitingResult">
          <NButton :disabled="busy" @click="close">{{ t('common.cancel') }}</NButton>
          <NButton :type="backup || development ? 'error' : 'primary'" attr-type="submit" :loading="busy" :disabled="!valid">
            {{ t(backup || development ? 'reset.action' : 'reset.download') }}
          </NButton>
        </template>
        <NButton v-else-if="backup || developmentId" :loading="busy" @click="pollResult(backup?.id || developmentId)">{{ t('reset.check_status') }}</NButton>
      </div>
    </form>
  </NModal>
</template>

<style scoped>
.reset-section { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: flex-start; gap: 8px 14px; }
.reset-section h3, .reset-section p, .reset-form p { margin: 0; }
.reset-section p { opacity: .75; margin-top: 4px; }
.reset-storage, .reset-unavailable { grid-column: 1 / -1; }
.reset-storage { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px; }
.reset-storage dd { margin: 0; overflow-wrap: anywhere; opacity: .75; }
.reset-form { display: grid; gap: 12px; max-height: 68dvh; overflow: auto; overflow-wrap: anywhere; scrollbar-width: none; }
.reset-form > *, input { min-width: 0; max-width: 100%; }
.reset-actions { display: flex; justify-content: end; gap: 8px; flex-wrap: wrap; }
</style>
