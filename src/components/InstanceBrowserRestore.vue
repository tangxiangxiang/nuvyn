<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { NButton, NCheckbox, NInput } from 'naive-ui'
import { useI18n } from '../composables/useI18n'
import MigrationPackagePicker from './MigrationPackagePicker.vue'
import { cancelRestore, confirmRestore, InstanceMigrationError, prepareBrowserRestore, readRestoreStatus, type RestoreReview } from '../lib/instance-migration'

const props = defineProps<{ bootstrapToken?: string; handoff?: boolean }>()
const emit = defineEmits<{ 'require-token': [] }>()
const { t } = useI18n()
const isSetup = computed(() => props.bootstrapToken !== undefined)
const prefix = computed(() => isSetup.value ? 'setup-restore' : 'owner-restore')
const file = ref<File>()
const packagePassword = ref('')
const ownerPassword = ref('')
const review = ref<RestoreReview>()
const partialDomains = computed(() => {
  const counts = new Map<string, number>()
  for (const issue of review.value?.integrity?.issues ?? []) counts.set(issue.domain, (counts.get(issue.domain) ?? 0) + 1)
  return [...counts]
})
const visiblePartialIssues = computed(() => review.value?.integrity?.issues.slice(0, 100) ?? [])
const pause = ref(false)
const error = ref('')
const state = ref<'choose' | 'uploading' | 'review' | 'confirming' | 'waiting' | 'restored' | 'unknown'>('choose')
let operation: AbortController | undefined
let reviewToken: string | undefined

function errorMessage(error: unknown) {
  switch (error instanceof InstanceMigrationError ? error.code : '') {
    case 'invalid-credentials': return t('migration.owner_invalid')
    case 'bootstrap-invalid': emit('require-token'); return t('auth.bootstrap_invalid')
    case 'already-initialized': return t('auth.already_initialized')
    case 'auth-rate-limited': return t('auth.rate_limited_generic')
    case 'package-authentication-failed': return t('migration.setup_authentication_failed')
    case 'migration-package-invalid': return t('migration.setup_invalid')
    case 'invalid-package-size': return t('migration.setup_invalid_size')
    case 'cutover-control-already-used': return t('migration.restore_retained')
    case 'storage-pairing-required': case 'storage-pairing-incomplete': case 'storage-pairing-unverified':
    case 'storage-pairing-mismatched': case 'storage-pairing-package-mismatch': return t('migration.restore_pairing')
    case 'reset-windows-filesystem-unverified': return t('reset.windows_storage')
    case 'cutover-directory-not-private': case 'cutover-target-not-owned': case 'dev-reset-windows-acl-unverified':
    case 'reset-control-unverified': case 'migration-permission-denied': case 'reset-storage-owner-unverified':
      return t('migration.permission_failed')
    case 'migration-workspace-unavailable': case 'unsafe-online-workspace': return t('migration.workspace_failed')
    case 'reset-filesystem-unsupported': case 'cutover-filesystem-unsupported': case 'reset-storage-nested-mount':
    case 'cutover-target-not-renameable': return t('migration.restore_filesystem')
    case 'reset-windows-handle-unavailable': return t('migration.restore_busy_file')
    case 'reset-storage-unrecognized-entry': case 'reset-storage-unsafe-path': return t('reset.in_place_blocked')
    case 'reset-forward-recovery-required': return t('migration.restore_recovery')
    case 'restore-staged-content-changed': case 'restore-confirmation-invalid': case 'instance-generation-changed':
    case 'reset-storage-content-changed': case 'reset-storage-identity-changed': case 'reset-source-changed':
    case 'reset-source-identity-invalid': case 'restore-target-not-empty': case 'source-changed': case 'restore-target-changed':
      return t('migration.restore_changed')
    case 'insufficient-space': return t('migration.restore_space')
    case 'restore-target-master-key-mismatch': return t('migration.restore_key')
    case 'partial-package-not-restorable': return t('migration.partial_package_not_restorable')
    case 'migration-job-not-found': return t('migration.restore_expired')
    case 'migration-job-busy': case 'instance-maintenance-busy': return t('migration.setup_busy')
    default: return t('migration.restore_failed')
  }
}

async function prepare() {
  if (state.value !== 'choose' || !file.value || (isSetup.value && !props.handoff && !props.bootstrapToken)) return
  if ([...packagePassword.value].length < 12 || new TextEncoder().encode(packagePassword.value).byteLength > 1024) {
    error.value = t('migration.setup_password_rule')
    return
  }
  const request = operation = new AbortController()
  const token = props.bootstrapToken
  const password = packagePassword.value
  packagePassword.value = ''
  error.value = ''
  state.value = 'uploading'
  try {
    const prepared = await prepareBrowserRestore({ setupToken: token }, file.value, password, request.signal)
    if (request.signal.aborted) return
    review.value = prepared
    reviewToken = token
    file.value = undefined
    state.value = 'review'
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (state.value === 'uploading') state.value = 'choose'
    if (operation === request) operation = undefined
  }
}

function disposeReview() {
  const pending = review.value
  review.value = undefined
  if (pending) void cancelRestore({ setupToken: reviewToken }, pending.id).catch(() => {})
  reviewToken = undefined
  ownerPassword.value = ''
  pause.value = false
}

async function checkResult(request: AbortController, id: string) {
  state.value = 'waiting'
  const end = Date.now() + 10 * 60_000
  while (!request.signal.aborted && Date.now() < end) {
    const result = await readRestoreStatus(id, AbortSignal.any([request.signal, AbortSignal.timeout(5000)])).catch(() => undefined)
    if (request.signal.aborted) return
    if (result === 'restored') {
      review.value = undefined
      state.value = 'restored'
      window.location.replace('/login')
      return
    }
    if (result) {
      review.value = undefined
      state.value = 'choose'
      error.value = t(result === 'rolled-back' ? 'migration.restore_rolled_back' : 'migration.restore_failed')
      return
    }
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); request.signal.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, 1500)
      request.signal.addEventListener('abort', done, { once: true })
    })
  }
  if (!request.signal.aborted) state.value = 'unknown'
}

async function confirm() {
  if (state.value !== 'review' || !review.value || !pause.value || (!isSetup.value && !ownerPassword.value)) return
  const id = review.value.id
  const request = operation = new AbortController()
  const password = ownerPassword.value
  ownerPassword.value = ''
  state.value = 'confirming'
  error.value = ''
  try {
    try { await confirmRestore({ setupToken: reviewToken }, id, password, request.signal) }
    catch (cause) {
      if (request.signal.aborted) return
      if (cause instanceof InstanceMigrationError && cause.code !== 'unavailable') {
        error.value = errorMessage(cause)
        if (cause.code === 'reset-forward-recovery-required') {
          await checkResult(request, id)
          return
        }
        if (cause.code === 'migration-job-not-found' || cause.code === 'bootstrap-invalid') { disposeReview(); state.value = 'choose' }
        else state.value = 'review'
        return
      }
      // A dropped connection may follow successful confirmation. Check
      // the server outcome rather than submitting the replacement again.
    }
    await checkResult(request, id)
  } finally {
    if (operation === request) operation = undefined
  }
}

function cancel() {
  if (state.value === 'uploading') operation?.abort()
  if (state.value === 'review') { disposeReview(); state.value = 'choose' }
}
onBeforeUnmount(() => {
  operation?.abort()
  if (state.value === 'review') disposeReview()
})
</script>

<template>
  <div class="browser-restore" :class="{ 'browser-restore-wide-picker': !isSetup && (state === 'choose' || state === 'uploading') }">
    <form v-if="state === 'choose' || state === 'uploading'" :aria-busy="state === 'uploading'" @submit.prevent="prepare">
      <MigrationPackagePicker v-model="file" :input-id="`${prefix}-file`" :disabled="state === 'uploading'" @update:model-value="error = ''" />
      <label :for="`${prefix}-package`">{{ t('migration.package_password') }}</label>
      <div class="browser-restore-package-controls">
        <NInput v-model:value="packagePassword" class="browser-restore-package-password" type="password" :disabled="state === 'uploading'"
          :input-props="{ id: `${prefix}-package`, autocomplete: 'off', required: true }" />
        <div class="browser-restore-actions">
          <div v-if="$slots.back" class="browser-restore-back"><slot name="back" /></div>
          <NButton v-if="state === 'uploading'" :size="isSetup ? 'small' : 'medium'" @click="cancel">{{ t('migration.cancel') }}</NButton>
          <NButton :size="isSetup ? 'small' : 'medium'" type="primary" attr-type="submit" :loading="state === 'uploading'"
            :disabled="state === 'uploading' || !file || !packagePassword || (isSetup && !handoff && !bootstrapToken)">
            {{ t(state === 'uploading' ? 'migration.setup_verifying' : 'migration.setup_verify') }}
          </NButton>
        </div>
      </div>
    </form>
    <form v-else-if="(state === 'review' || state === 'confirming') && review?.completeness === 'complete' && review.pairing !== 'unpaired'"
      :class="{ 'browser-restore-setup-review': isSetup }" :aria-busy="state === 'confirming'" @submit.prevent="confirm">
      <div class="browser-restore-review">
        <div role="status">
          <p class="browser-restore-verified">{{ t('migration.restore_verified') }}</p>
          <p class="browser-restore-snapshot">{{ t('migration.restore_snapshot', { date: new Date(review.snapshotAt).toLocaleString() }) }}</p>
        </div>
        <p>{{ t(isSetup ? 'migration.restore_confirm_setup' : 'migration.restore_confirm_owner') }}</p>
        <p v-if="review?.inPlace">{{ t('migration.restore_forward') }}</p>
      </div>
      <template v-if="!isSetup">
        <label :for="`${prefix}-owner`">{{ t('migration.owner_password') }}</label>
        <NInput v-model:value="ownerPassword" type="password" :disabled="state === 'confirming'"
          :input-props="{ id: `${prefix}-owner`, autocomplete: 'current-password', required: true }" />
      </template>
      <NCheckbox v-model:checked="pause" :disabled="state === 'confirming'">{{ t('migration.external_writers_paused') }}</NCheckbox>
      <div class="browser-restore-actions">
        <div v-if="state === 'review' && $slots.back" class="browser-restore-back"><slot name="back" /></div>
        <div class="browser-restore-actions">
          <NButton size="small" :disabled="state === 'confirming'" @click="cancel">{{ t('migration.cancel') }}</NButton>
          <NButton size="small" :type="isSetup ? 'primary' : 'error'" attr-type="submit" :loading="state === 'confirming'"
            :disabled="state === 'confirming' || !pause || (!isSetup && !ownerPassword)">
            {{ t(isSetup ? 'migration.restore_apply' : 'migration.restore_replace') }}
          </NButton>
        </div>
      </div>
    </form>
    <section v-else-if="state === 'review' && review?.completeness === 'complete' && review.pairing === 'unpaired'" role="status">
      <p>{{ t('migration.restore_legacy_pairing') }}</p>
      <NButton @click="cancel">{{ t('migration.cancel') }}</NButton>
    </section>
    <section v-else-if="state === 'review' && review?.completeness === 'partial'" class="partial-restore-review" role="status">
      <p>{{ t('migration.restore_verified_incomplete', {
        date: new Date(review.snapshotAt).toLocaleString(),
        schema: review.schemaVersion,
        count: review.integrity?.issues.length ?? 0,
      }) }}</p>
      <p>{{ t('migration.partial_package_not_restorable') }}</p>
      <ul>
        <li v-for="[domain, count] in partialDomains" :key="domain">
          {{ t(`data_integrity.domain.${domain}`) }} · {{ count }}
        </li>
      </ul>
      <details>
        <summary>{{ t('migration.preflight_details', { count: review.integrity?.issues.length ?? 0 }) }}</summary>
        <ul>
          <li v-for="issue in visiblePartialIssues" :key="`${issue.domain}:${issue.code}:${issue.resource}`">
            {{ t(`data_integrity.issue.${issue.code}`) }} · {{ issue.resource }}
          </li>
        </ul>
      </details>
      <p v-if="(review.integrity?.issues.length ?? 0) > visiblePartialIssues.length">
        {{ t('migration.preflight_more', { count: (review.integrity?.issues.length ?? 0) - visiblePartialIssues.length }) }}
      </p>
      <NButton @click="cancel">{{ t('migration.cancel') }}</NButton>
    </section>
    <p v-else-if="state === 'waiting'" role="status">{{ t('migration.restore_waiting') }}</p>
    <p v-else-if="state === 'unknown'" role="status">{{ t('migration.restore_unknown') }}</p>
    <div v-else-if="state === 'restored'" role="status">
      <p>{{ t('migration.restore_complete') }}</p>
      <NButton tag="a" href="/login">{{ t('auth.sign_in') }}</NButton>
    </div>
    <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
    <slot v-if="state === 'review' && (review?.completeness !== 'complete' || review.pairing === 'unpaired')" name="back" />
  </div>
</template>

<style scoped>
.browser-restore { display: grid; gap: 10px; max-width: 34rem; min-width: 0; overflow-wrap: anywhere; }
.browser-restore-wide-picker { max-width: none; }
.browser-restore-package-controls { display: grid; gap: 8px; }
.browser-restore-wide-picker .browser-restore-package-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; }
.browser-restore-wide-picker .browser-restore-package-password { flex: 1 1 10rem; min-width: 0; }
.browser-restore form, .browser-restore-review { display: grid; gap: 8px; }
.browser-restore p { margin: 0; }
.browser-restore-review { margin-bottom: 4px; }
.browser-restore form.browser-restore-setup-review { gap: 12px; }
.browser-restore-verified { font-weight: 600; }
.browser-restore-snapshot { color: var(--nuvyn-text-muted); font-size: .85em; }
.partial-restore-review { display: grid; gap: 8px; }
.partial-restore-review p, .partial-restore-review ul { margin: 0; }
.browser-restore-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; }
.browser-restore-back { margin-inline-end: auto; }
</style>
