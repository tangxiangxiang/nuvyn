<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NInput, NModal, NSpin } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { InstanceMigrationError } from '../../lib/instance-migration'
import {
  activateInstanceReset, checkResetOutcome, getInstanceResetStatus, InstanceResetStorageError,
  prepareInstanceReset, type ResetAvailability,
} from '../../lib/instance-reset'

const { t } = useI18n()
const lifetime = new AbortController()
const availability = ref<ResetAvailability>()
const open = ref(false)
const busy = ref(false)
const awaitingResult = ref(false)
const operation = ref('')
const ownerPassword = ref('')
const confirmation = ref('')
const error = ref('')
const blocked = ref<InstanceResetStorageError>()
const valid = computed(() => ownerPassword.value.length > 0 && confirmation.value === 'RESET' && !busy.value)
const unavailableMessage = computed(() => {
  if (availability.value?.code === 'reset-unsupported-storage') return 'reset.unsupported'
  if (availability.value?.code === 'storage-pairing-required') return 'reset.unpaired'
  return 'reset.unavailable'
})

function close() {
  if (busy.value || awaitingResult.value) return
  ownerPassword.value = confirmation.value = error.value = ''
  blocked.value = undefined
  open.value = false
}
function errorLabel(failure: unknown) {
  const code = failure instanceof InstanceMigrationError ? failure.code : ''
  if (code === 'invalid-credentials') return 'migration.owner_invalid'
  if (code === 'reset-windows-filesystem-unverified') return 'reset.windows_storage'
  if (code === 'dev-reset-windows-acl-unverified') return 'reset.windows_control'
  if (code === 'reset-windows-handle-unavailable') return 'migration.restore_busy_file'
  if (code === 'reset-storage-unrecognized-entry' || code === 'reset-storage-unsafe-path') return 'reset.in_place_blocked'
  if (code === 'reset-note-bundle-entry-missing') return 'reset.bundle_missing'
  if (code === 'reset-note-bundle-entry-unverifiable' || code === 'reset-storage-content-changed') return 'reset.bundle_unverified'
  if (code === 'reset-plan-stale' || code === 'reset-source-changed') return 'reset.stale'
  return 'reset.failed'
}
async function pollResult() {
  if (!operation.value) return
  busy.value = true
  error.value = ''
  try {
    for (let attempt = 0; attempt < 30 && !lifetime.signal.aborted; ++attempt) {
      const result = await checkResetOutcome(operation.value, AbortSignal.any([lifetime.signal, AbortSignal.timeout(3000)]))
        .catch(() => undefined)
      if (result === 'reset') {
        window.location.assign('/setup')
        return
      }
      await new Promise<void>(resolve => setTimeout(resolve, 1000))
    }
    if (!lifetime.signal.aborted) error.value = 'reset.status_unknown'
  } finally { busy.value = false }
}
async function submit() {
  if (!valid.value || awaitingResult.value) return
  busy.value = true
  error.value = ''
  blocked.value = undefined
  try {
    const id = await prepareInstanceReset(ownerPassword.value, lifetime.signal)
    operation.value = id
    ownerPassword.value = ''
    try { await activateInstanceReset(id, lifetime.signal) }
    catch (failure) {
      if (failure instanceof InstanceMigrationError && failure.code !== 'reset-restart-required') {
        operation.value = ''
        throw failure
      }
      if (lifetime.signal.aborted) return
      // A lost response cannot justify resending a destructive command.
    }
    awaitingResult.value = true
    await pollResult()
  } catch (failure) {
    if (!lifetime.signal.aborted) {
      error.value = errorLabel(failure)
      blocked.value = failure instanceof InstanceResetStorageError ? failure : undefined
    }
  } finally { busy.value = false }
}

onMounted(async () => {
  try { availability.value = await getInstanceResetStatus(lifetime.signal) }
  catch { if (!lifetime.signal.aborted) availability.value = { available: false } }
})
onBeforeUnmount(() => {
  lifetime.abort()
  ownerPassword.value = ''
})
</script>

<template>
  <section class="reset-section">
    <div>
      <h3>{{ t('reset.restore_initial') }}</h3>
      <p>{{ t('reset.teaser') }}</p>
    </div>
    <NButton type="error" secondary size="small" :disabled="!availability?.available" @click="open = true">
      {{ t('reset.action') }}
    </NButton>
    <p v-if="availability && !availability.available" class="reset-unavailable" role="status">{{ t(unavailableMessage) }}</p>
  </section>
  <NModal v-if="open" show preset="card" :z-index="10000"
    :style="{ width: 'min(470px, 94vw)' }" :title="t('reset.title')" :aria-label="t('reset.title')" :mask-closable="false"
    :closable="!busy && !awaitingResult" :close-on-esc="!busy && !awaitingResult" @update:show="!$event && close()">
    <form class="reset-form" :aria-busy="busy" @submit.prevent="submit">
      <div v-if="awaitingResult && busy" class="reset-restart-status" role="status">
        <NSpin :size="18" aria-hidden="true" />
        <p>{{ t('reset.restarting') }}</p>
      </div>
      <template v-if="!awaitingResult">
        <p>{{ t('reset.in_place_effect') }}</p>
        <label>{{ t('migration.owner_password') }}
          <NInput v-model:value="ownerPassword" type="password" :disabled="busy" :input-props="{ autocomplete: 'current-password' }" />
        </label>
        <label>{{ t('reset.type_confirmation') }}
          <NInput v-model:value="confirmation" :disabled="busy" :input-props="{ autocomplete: 'off', spellcheck: false }" />
        </label>
      </template>
      <p v-if="error" class="auth-error" role="alert">{{ t(error) }}</p>
      <details v-if="blocked">
        <summary>{{ t('reset.blocked_count', { count: blocked.count }) }}</summary>
        <ul class="reset-blocked-paths">
          <li v-for="entry in blocked.paths" :key="entry.store + '/' + entry.path"><code>{{ entry.store }}/{{ entry.path }}</code></li>
        </ul>
        <small v-if="blocked.count > blocked.paths.length">{{ t('reset.blocked_sample', { count: blocked.paths.length }) }}</small>
      </details>
      <div v-if="!awaitingResult || !busy" class="reset-actions">
        <template v-if="!awaitingResult">
          <NButton :disabled="busy" @click="close">{{ t('common.cancel') }}</NButton>
          <NButton type="error" attr-type="submit" :loading="busy" :disabled="!valid">{{ t('reset.action') }}</NButton>
        </template>
        <NButton v-else @click="pollResult">{{ t('reset.check_status') }}</NButton>
      </div>
    </form>
  </NModal>
</template>

<style scoped>
.reset-section { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; max-width: 48rem; gap: 8px 12px; }
.reset-section h3, .reset-section p, .reset-form p { margin: 0; }
.reset-section h3 { font-size: .94rem; font-weight: 600; }
.reset-section p { color: var(--nuvyn-text-muted); margin-top: 4px; font-size: .85rem; }
.reset-unavailable { flex-basis: 100%; }
.reset-form { display: flex; flex-direction: column; gap: 12px; }
.reset-form label { display: flex; flex-direction: column; gap: 5px; }
.reset-restart-status { display: flex; align-items: center; gap: 10px; padding-block: 4px; }
.reset-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.reset-blocked-paths { max-block-size: 9rem; overflow: auto; overflow-wrap: anywhere; scrollbar-width: none; }
</style>
