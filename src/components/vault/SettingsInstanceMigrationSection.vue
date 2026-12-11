<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NCheckbox, NInput } from 'naive-ui'
import InstanceBrowserRestore from '../InstanceBrowserRestore.vue'
import { useI18n } from '../../composables/useI18n'
import {
  cancelPreparedMigrationExport, chooseMigrationDestination, downloadPreparedMigrationExport,
  getMigrationExportEnabled, migrationExportErrorKey, getBrowserRestoreAvailability, prepareMigrationExport,
  InstanceMigrationError, type PreparedMigrationExport,
} from '../../lib/instance-migration'

const { t } = useI18n()
const available = ref<boolean | null>(null)
const canRestore = ref(false)
const retainedRollback = ref(false)
const availabilityError = ref('')
const ownerPassword = ref('')
const packagePassword = ref('')
const paused = ref(false)
const busy = ref(false)
const prepared = ref<PreparedMigrationExport>()
const destinationMayBeEmpty = ref(false)
const notice = ref('')
const failed = ref(false)
const lifetime = new AbortController()
let request: AbortController | undefined

async function checkAvailable() {
  available.value = null
  availabilityError.value = ''
  try {
    const enabled = await getMigrationExportEnabled(lifetime.signal)
    if (!lifetime.signal.aborted) available.value = enabled
  } catch (error) {
    if (!lifetime.signal.aborted) availabilityError.value = error instanceof InstanceMigrationError && error.code !== 'unavailable'
      ? t(migrationExportErrorKey(error)) : t('migration.unavailable')
  }
}

async function start() {
  if (!available.value || busy.value || !paused.value || !ownerPassword.value) return
  notice.value = ''
  failed.value = false
  destinationMayBeEmpty.value = false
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
    const job = await prepareMigrationExport(credentials, current.signal)
    if (current.signal.aborted) void cancelPreparedMigrationExport(job).catch(() => {})
    else {
      prepared.value = job
      notice.value = t('migration.save_ready')
    }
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

function discardPrepared() {
  const job = prepared.value
  prepared.value = undefined
  if (job) void cancelPreparedMigrationExport(job).catch(() => {})
}

async function save() {
  if (!prepared.value || busy.value) return
  const job = prepared.value
  const current = new AbortController()
  request = current
  busy.value = true
  failed.value = false
  notice.value = ''
  destinationMayBeEmpty.value = false
  let picked = false
  try {
    // This is a new user gesture, after the server has verified the package.
    const target = await chooseMigrationDestination()
    picked = Boolean(target)
    current.signal.throwIfAborted()
    await downloadPreparedMigrationExport(job, target, current.signal)
    notice.value = t('migration.download_ready')
  } catch (error) {
    destinationMayBeEmpty.value = picked && !lifetime.signal.aborted
    if (!current.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
      failed.value = true
      notice.value = t(migrationExportErrorKey(error))
    } else if (!lifetime.signal.aborted) notice.value = t('migration.cancelled')
  } finally {
    discardPrepared()
    if (request === current) {
      request = undefined
      busy.value = false
    }
  }
}

function cancel() {
  request?.abort()
  discardPrepared()
  notice.value = t('migration.cancelled')
}

onMounted(() => {
  void checkAvailable()
  void getBrowserRestoreAvailability({}, lifetime.signal).then(status => {
    if (!lifetime.signal.aborted) {
      canRestore.value = status.enabled
      retainedRollback.value = status.retainedRollback
    }
  }).catch(() => {})
})
onBeforeUnmount(() => {
  lifetime.abort()
  request?.abort()
  discardPrepared()
})
</script>

<template>
  <section class="instance-migration" aria-labelledby="instance-migration-title">
    <h3 id="instance-migration-title">{{ t('migration.export_title') }}</h3>
    <p>{{ t('migration.export_description') }}</p>
    <p v-if="availabilityError" role="alert">{{ availabilityError }}
      <NButton text @click="checkAvailable">{{ t('migration.retry') }}</NButton>
    </p>
    <p v-else-if="available === false">{{ t('migration.export_disabled') }}</p>
    <div v-else-if="available && prepared" class="instance-migration-actions">
      <NButton type="primary" :loading="busy" :disabled="busy" @click="save">{{ t('migration.save_export') }}</NButton>
      <NButton @click="cancel">{{ t('migration.cancel') }}</NButton>
    </div>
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
    <p v-if="destinationMayBeEmpty">{{ t('migration.empty_destination_hint') }}</p>
  </section>
  <section v-if="canRestore || retainedRollback" class="instance-migration instance-restore-section" aria-labelledby="instance-restore-title">
    <h3 id="instance-restore-title">{{ t('migration.restore_title') }}</h3>
    <InstanceBrowserRestore v-if="canRestore" />
    <p v-else>{{ t('migration.restore_retained') }}</p>
  </section>
</template>

<style scoped>
.instance-migration { max-width: 34rem; overflow-wrap: anywhere; }
.instance-restore-section { margin-top: 24px; }
.instance-migration form { display: grid; gap: 8px; }
.instance-migration-actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
