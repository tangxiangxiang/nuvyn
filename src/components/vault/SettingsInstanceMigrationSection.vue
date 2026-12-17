<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NCheckbox, NInput, NRadioButton, NRadioGroup, type InputInst } from 'naive-ui'
import { Check } from '@vicons/tabler'
import InstanceBrowserRestore from '../InstanceBrowserRestore.vue'
import { useI18n } from '../../composables/useI18n'
import {
  cancelPreparedMigrationExport, chooseMigrationDestination, downloadPreparedMigrationExport,
  getMigrationExportEnabled, migrationExportErrorKey, getBrowserRestoreAvailability, prepareMigrationExport,
  preflightMigrationExport,
  InstanceMigrationError, type PreparedMigrationExport,
} from '../../lib/instance-migration'
import type { DataIntegrityIssue } from '../../../shared/dataIntegrity'
import type { MigrationPreflightResponse } from '../../../shared/instanceMigration'

const { t } = useI18n()
const available = ref<boolean | null>(null)
const canRestore = ref(false)
const retainedRollback = ref(false)
const availabilityError = ref('')
const ownerPassword = ref('')
const ownerPasswordInput = ref<InputInst>()
const packagePassword = ref('')
const paused = ref(false)
const busy = ref(false)
const preflight = ref<MigrationPreflightResponse>()
const reportComplete = computed(() => preflight.value?.report.complete === true && preflight.value.report.truncated === false)
const exportMode = ref<'complete' | 'partial'>()
const confirmedPartial = ref(false)
const prepared = ref<PreparedMigrationExport>()
const destinationMayBeEmpty = ref(false)
const notice = ref('')
const failed = ref(false)
const lifetime = new AbortController()
let request: AbortController | undefined
const partialResourceCount = computed(() => preflight.value?.report.issues
  .filter(issue => issue.severity === 'missing-data')
  .reduce((sum, issue) => sum + issue.occurrences, 0) ?? 0)
const visibleIssues = computed(() => preflight.value?.report.issues.slice(0, 100) ?? [])

function describeIssue(issue: DataIntegrityIssue): string {
  const key = `data_integrity.issue.${issue.code}`
  const translated = t(key)
  return translated === key ? issue.code : translated
}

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

async function runPreflight() {
  if (!available.value || busy.value) return
  const current = new AbortController()
  request = current
  busy.value = true
  preflight.value = undefined
  notice.value = ''
  failed.value = false
  exportMode.value = undefined
  confirmedPartial.value = false
  ownerPassword.value = ''
  packagePassword.value = ''
  paused.value = false
  try {
    const result = await preflightMigrationExport(current.signal)
    if (request === current) preflight.value = result
  } catch (error) {
    if (request === current && !current.signal.aborted) {
      failed.value = true
      notice.value = t(migrationExportErrorKey(error))
    }
  } finally {
    if (request === current) {
      request = undefined
      busy.value = false
    }
  }
}

function selectExportMode(mode: 'complete' | 'partial') {
  if (busy.value || !preflight.value) return
  if (mode === 'complete' && !preflight.value.completeExportAvailable) return
  if (mode === 'partial' && !preflight.value.partialExportAvailable) return
  exportMode.value = mode
  confirmedPartial.value = false
  notice.value = ''
  ownerPassword.value = ''
  packagePassword.value = ''
  paused.value = false
}

async function openCompleteExport() {
  selectExportMode('complete')
  await nextTick()
  ownerPasswordInput.value?.focus()
}

async function start() {
  if (!available.value || busy.value || !paused.value || !ownerPassword.value || !preflight.value || !exportMode.value) return
  if (exportMode.value === 'partial' && !confirmedPartial.value) return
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
  const credentials = {
    ownerPassword: ownerPassword.value,
    packagePassword: packagePassword.value,
    externalWritersPaused: true as const,
    exportMode: exportMode.value,
    ...(exportMode.value === 'partial' ? { confirmedPartialIssueIds: preflight.value.partialIssueIds } : {}),
  }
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
      if (error instanceof InstanceMigrationError && ['migration-preflight-changed', 'migration-preflight-stale'].includes(error.code)) {
        exportMode.value = undefined
        preflight.value = undefined
      }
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
    const target = await chooseMigrationDestination(job.filename)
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
  if (exportMode.value) {
    exportMode.value = undefined
    ownerPassword.value = ''
    packagePassword.value = ''
    paused.value = false
  }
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
    <div class="migration-heading">
      <div>
        <h3 id="instance-migration-title">{{ t('migration.export_title') }}</h3>
        <p class="migration-description">{{ t('migration.export_description') }}</p>
      </div>
      <NButton v-if="available && !prepared" size="small" :disabled="busy" @click="runPreflight">
        {{ preflight ? t('migration.preflight_again') : t('migration.preflight_start') }}
      </NButton>
    </div>
    <p v-if="availabilityError" role="alert">{{ availabilityError }}
      <NButton text @click="checkAvailable">{{ t('migration.retry') }}</NButton>
    </p>
    <p v-else-if="available === false">{{ t('migration.export_disabled') }}</p>
    <p v-if="busy && !preflight && !prepared" role="status">{{ t('migration.checking') }}</p>
    <div v-if="preflight && !prepared" class="migration-preflight" :aria-busy="busy">
      <p>{{ t('migration.preflight_result', { time: new Date(preflight.report.checkedAt).toLocaleString() }) }}</p>
      <p v-if="!preflight.migrationWorkspaceAvailable" role="alert">
        {{ t('migration.preflight_space_detail', {
          available: preflight.availableBytes,
          required: preflight.estimatedRequiredBytes,
        }) }}
      </p>
      <p v-if="preflight.pairing === 'unpaired'">{{ t('migration.pairing_legacy') }}</p>
      <p v-if="preflight.pairing === 'mismatched' || preflight.pairing === 'incomplete' || preflight.pairing === 'unverified'" role="alert">{{ t('migration.pairing_blocked') }}</p>
      <p v-if="!reportComplete" role="alert">{{ t('data_integrity.incomplete') }}</p>
      <ul class="migration-domains">
        <li v-for="domain in preflight.report.domains" :key="domain.domain">
          <span>{{ t(`data_integrity.domain.${domain.domain}`) }}</span>
          <span v-if="domain.status === 'clean' && reportComplete" class="migration-domain-clean">
            <Check aria-hidden="true" />
            <span class="sr-only">{{ t('data_integrity.domain_status.clean') }}</span>
          </span>
          <span v-else-if="domain.status === 'clean'">{{ t('data_integrity.domain_unverified') }}</span>
          <span v-else>{{ t(`data_integrity.domain_status.${domain.status}`, { count: domain.issueCount }) }}</span>
        </li>
      </ul>
      <details v-if="preflight.report.issues.length">
        <summary>{{ t('migration.preflight_details', { count: preflight.report.issues.reduce((sum, issue) => sum + issue.occurrences, 0) }) }}</summary>
        <ul class="migration-issues">
          <li v-for="issue in visibleIssues" :key="issue.id">
            <span>{{ describeIssue(issue) }} · {{ t(`data_integrity.status.${issue.status}`) }} · {{ issue.occurrences }}</span>
            <code>{{ issue.resource }}</code>
          </li>
        </ul>
        <p v-if="preflight.report.issues.length > visibleIssues.length">
          {{ t('migration.preflight_more', { count: preflight.report.issues.length - visibleIssues.length }) }}
        </p>
      </details>
      <div v-if="preflight.completeExportAvailable && !preflight.partialExportAvailable && !exportMode" class="instance-migration-actions">
        <NButton type="primary" :disabled="busy" @click="openCompleteExport">{{ t('migration.mode_complete') }}</NButton>
      </div>
      <NRadioGroup v-if="preflight.partialExportAvailable"
        :value="exportMode ?? ''" :disabled="busy" @update:value="value => {
          if (value === 'complete' || value === 'partial') selectExportMode(value)
        }">
        <NRadioButton v-if="preflight.completeExportAvailable" value="complete">{{ t('migration.mode_complete') }}</NRadioButton>
        <NRadioButton v-if="preflight.partialExportAvailable" value="partial">{{ t('migration.mode_partial') }}</NRadioButton>
      </NRadioGroup>
      <p v-if="exportMode === 'partial'" role="alert">{{ t('migration.partial_warning', {
        count: partialResourceCount,
      }) }}</p>
      <p v-if="!preflight.completeExportAvailable && !preflight.partialExportAvailable && preflight.migrationWorkspaceAvailable">
        {{ t('migration.integrity_blocked') }}
      </p>
    </div>
    <div v-if="available && prepared" class="migration-heading">
      <p v-if="notice" :role="failed ? 'alert' : 'status'">{{ notice }}</p>
      <div class="instance-migration-actions">
        <NButton size="small" @click="cancel">{{ t('migration.cancel') }}</NButton>
        <NButton size="small" type="primary" :loading="busy" :disabled="busy" @click="save">{{ t('migration.save_export') }}</NButton>
      </div>
    </div>
    <form v-if="available && exportMode && !prepared" :aria-busy="busy" @submit.prevent="start">
      <NCheckbox v-if="exportMode === 'partial'" v-model:checked="confirmedPartial" :disabled="busy">
        {{ t('migration.partial_confirm', { count: partialResourceCount }) }}
      </NCheckbox>
      <label for="migration-owner-password">{{ t('migration.owner_password') }}</label>
      <NInput ref="ownerPasswordInput" v-model:value="ownerPassword" type="password" :disabled="busy"
        :input-props="{ id: 'migration-owner-password', autocomplete: 'current-password', required: true }" />
      <label for="migration-package-password">{{ t('migration.package_password') }}</label>
      <NInput v-model:value="packagePassword" type="password" :disabled="busy"
        :input-props="{ id: 'migration-package-password', autocomplete: 'new-password', required: true }" />
      <NCheckbox v-model:checked="paused" :disabled="busy">{{ t('migration.external_writers_paused') }}</NCheckbox>
      <div class="instance-migration-actions">
        <NButton v-if="busy" size="small" @click="cancel">{{ t('migration.cancel') }}</NButton>
        <NButton size="small" type="primary" attr-type="submit" :loading="busy"
          :disabled="busy || !paused || !ownerPassword || !packagePassword || exportMode === 'partial' && !confirmedPartial">
          {{ t('migration.export_start') }}
        </NButton>
      </div>
    </form>
    <p v-if="notice && !prepared" :role="failed ? 'alert' : 'status'">{{ notice }}</p>
    <p v-if="destinationMayBeEmpty">{{ t('migration.empty_destination_hint') }}</p>
  </section>
  <section v-if="canRestore || retainedRollback" class="instance-migration instance-restore-section" aria-labelledby="instance-restore-title">
    <div>
      <h3 id="instance-restore-title">{{ t('migration.restore_title') }}</h3>
      <p v-if="canRestore" class="migration-description">{{ t('migration.restore_description') }}</p>
    </div>
    <InstanceBrowserRestore v-if="canRestore" />
    <p v-else>{{ t('migration.restore_retained') }}</p>
  </section>
</template>

<style scoped>
.instance-migration { max-width: 48rem; display: grid; gap: 12px; overflow-wrap: anywhere; }
.instance-migration h3, .instance-migration p { margin: 0; }
.instance-migration h3 { font-size: .94rem; font-weight: 600; }
.instance-migration .migration-description { margin-top: 4px; font-size: .85rem; color: var(--nuvyn-text-muted); }
.migration-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; }
.migration-heading > :last-child { margin-inline-start: auto; }
.migration-heading > :first-child { margin-inline-start: 0; }
.instance-restore-section { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--nuvyn-border); }
.instance-migration form { display: grid; gap: 8px; max-width: 34rem; }
.instance-migration-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.migration-preflight { display: grid; gap: 8px; }
.migration-preflight p { margin: 0; }
.migration-domains, .migration-issues { list-style: none; margin: 0; padding: 0; }
.migration-domains li { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; }
.migration-domain-clean { display: inline-flex; align-items: center; color: var(--nuvyn-positive); }
.migration-domain-clean svg { width: 15px; height: 15px; }
.migration-issues { padding-inline-start: 16px; }
.migration-issues li { display: grid; gap: 3px; padding-block: 5px; }
.migration-issues code { color: var(--nuvyn-text-muted); overflow-wrap: anywhere; }
</style>
