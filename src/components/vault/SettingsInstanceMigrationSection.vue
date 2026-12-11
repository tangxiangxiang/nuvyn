<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NCheckbox, NInput } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import {
  chooseMigrationDestination, downloadMigrationExport, getMigrationExportEnabled, migrationExportErrorKey,
} from '../../lib/instance-migration'

const { t } = useI18n()
const available = ref<boolean | null>(null)
const availabilityError = ref(false)
const ownerPassword = ref('')
const packagePassword = ref('')
const paused = ref(false)
const busy = ref(false)
const notice = ref('')
const failed = ref(false)
const lifetime = new AbortController()
let request: AbortController | undefined

async function checkAvailable() {
  available.value = null
  availabilityError.value = false
  try {
    const enabled = await getMigrationExportEnabled(lifetime.signal)
    if (!lifetime.signal.aborted) available.value = enabled
  } catch {
    if (!lifetime.signal.aborted) availabilityError.value = true
  }
}

async function start() {
  if (!available.value || busy.value || !paused.value || !ownerPassword.value) return
  notice.value = ''
  failed.value = false
  if ([...packagePassword.value].length < 12 || new TextEncoder().encode(packagePassword.value).length > 1024
    || packagePassword.value === ownerPassword.value) {
    failed.value = true
    notice.value = t('migration.password_rule')
    return
  }
  const current = new AbortController()
  request = current
  busy.value = true
  const credentials = { ownerPassword: ownerPassword.value, packagePassword: packagePassword.value, externalWritersPaused: true as const }
  ownerPassword.value = ''
  packagePassword.value = ''
  paused.value = false
  try {
    const target = await chooseMigrationDestination()
    current.signal.throwIfAborted()
    await downloadMigrationExport(credentials, target, current.signal)
    if (!current.signal.aborted) notice.value = t('migration.download_ready')
  } catch (error) {
    if (!current.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
      failed.value = true
      notice.value = t(migrationExportErrorKey(error))
    }
  } finally {
    credentials.ownerPassword = ''
    credentials.packagePassword = ''
    if (request === current) {
      request = undefined
      busy.value = false
    }
  }
}

function cancel() {
  request?.abort()
  notice.value = t('migration.cancelled')
}

onMounted(checkAvailable)
onBeforeUnmount(() => {
  lifetime.abort()
  request?.abort()
})
</script>

<template>
  <section class="instance-migration" aria-labelledby="instance-migration-title">
    <h3 id="instance-migration-title">{{ t('migration.export_title') }}</h3>
    <p>{{ t('migration.export_description') }}</p>
    <p v-if="availabilityError" role="alert">{{ t('migration.unavailable') }}
      <NButton text @click="checkAvailable">{{ t('migration.retry') }}</NButton>
    </p>
    <p v-else-if="available === false">{{ t('migration.export_disabled') }}</p>
    <form v-else-if="available" :aria-busy="busy" @submit.prevent="start">
      <label for="migration-owner-password">{{ t('migration.owner_password') }}</label>
      <NInput v-model:value="ownerPassword" type="password" :disabled="busy"
        :input-props="{ id: 'migration-owner-password', autocomplete: 'current-password', required: true }" />
      <label for="migration-package-password">{{ t('migration.package_password') }}</label>
      <NInput v-model:value="packagePassword" type="password" :disabled="busy"
        :input-props="{ id: 'migration-package-password', autocomplete: 'new-password', required: true }" />
      <NCheckbox v-model:checked="paused" :disabled="busy">{{ t('migration.external_writers_paused') }}</NCheckbox>
      <div class="instance-migration-actions">
        <NButton type="primary" attr-type="submit" :loading="busy" :disabled="busy || !paused || !ownerPassword || !packagePassword">
          {{ t('migration.export_start') }}
        </NButton>
        <NButton v-if="busy" @click="cancel">{{ t('migration.cancel') }}</NButton>
      </div>
    </form>
    <p v-if="notice" :role="failed ? 'alert' : 'status'">{{ notice }}</p>
  </section>
</template>

<style scoped>
.instance-migration { max-width: 34rem; overflow-wrap: anywhere; }
.instance-migration form { display: grid; gap: 8px; }
.instance-migration-actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
