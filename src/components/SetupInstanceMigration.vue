<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NInput } from 'naive-ui'
import { useI18n } from '../composables/useI18n'
import InstanceBrowserRestore from './InstanceBrowserRestore.vue'
import MigrationPackagePicker from './MigrationPackagePicker.vue'
import { checkSetupPackage, getBrowserRestoreAvailability, InstanceMigrationError, type PackageVerification } from '../lib/instance-migration'

const props = defineProps<{ bootstrapToken: string; handoff?: boolean }>()
const emit = defineEmits<{ 'require-token': [] }>()
const { t } = useI18n()
const file = ref<File>()
const password = ref('')
const busy = ref(false)
const verification = ref<PackageVerification>()
const error = ref('')
const partialDomains = computed(() => {
  const counts = new Map<string, number>()
  for (const issue of verification.value?.integrity?.issues ?? []) counts.set(issue.domain, (counts.get(issue.domain) ?? 0) + 1)
  return [...counts]
})
let active: AbortController | undefined

const retainedRollback = ref(false)
const managed = ref<boolean | null>(null)
const lifetime = new AbortController()
onMounted(async () => {
  try {
    const status = await getBrowserRestoreAvailability({ setupToken: '' }, lifetime.signal)
    if (lifetime.signal.aborted) return
    retainedRollback.value = status.retainedRollback
    managed.value = status.enabled
  } catch { if (!lifetime.signal.aborted) managed.value = false }
  if (managed.value === false && props.handoff) emit('require-token')
})

function clearVerification() {
  verification.value = undefined
  error.value = ''
}

async function verify(token: string) {
  if (!file.value || !token || busy.value) return
  verification.value = undefined
  error.value = ''
  if ([...password.value].length < 12 || new TextEncoder().encode(password.value).byteLength > 1024) {
    error.value = t('migration.setup_password_rule')
    return
  }
  const request = new AbortController()
  active = request
  busy.value = true
  try {
    const key = password.value
    password.value = ''
    const result = await checkSetupPackage(file.value, token, key, request.signal)
    if (!request.signal.aborted) verification.value = result
  } catch (cause) {
    if (request.signal.aborted) return
    switch (cause instanceof InstanceMigrationError ? cause.code : '') {
      case 'bootstrap-invalid': error.value = t('auth.bootstrap_invalid'); break
      case 'auth-rate-limited': error.value = t('auth.rate_limited_generic'); break
      case 'already-initialized': error.value = t('auth.already_initialized'); break
      case 'insufficient-space': error.value = t('migration.restore_space'); break
      case 'migration-workspace-unavailable': error.value = t('migration.workspace_failed'); break
      case 'migration-online-disabled': error.value = t('migration.setup_disabled'); break
      case 'migration-job-busy': error.value = t('migration.setup_busy'); break
      case 'package-authentication-failed': error.value = t('migration.setup_authentication_failed'); break
      case 'invalid-package-size': error.value = t('migration.setup_invalid_size'); break
      case 'migration-package-invalid': error.value = t('migration.setup_invalid'); break
      default: error.value = t('migration.setup_failed')
    }
  } finally {
    busy.value = false
    active = undefined
  }
}

onBeforeUnmount(() => { lifetime.abort(); active?.abort() })
</script>

<template>
  <InstanceBrowserRestore v-if="managed" :bootstrap-token="bootstrapToken" :handoff="handoff" @require-token="emit('require-token')">
    <template v-if="$slots.back" #back><slot name="back" /></template>
  </InstanceBrowserRestore>
  <template v-else-if="managed === null">
    <p role="status" class="auth-help">{{ t('migration.checking_import') }}</p>
    <slot name="back" />
  </template>
  <form v-else-if="managed === false" class="auth-form migration-setup" :aria-busy="busy" @submit.prevent="verify(bootstrapToken)">
    <p v-if="retainedRollback" role="status">{{ t('migration.restore_retained') }}</p>
    <p class="auth-help">{{ t('migration.setup_description') }}</p>
    <MigrationPackagePicker v-model="file" class="auth-field" input-id="migration-setup-file" :disabled="busy" @update:model-value="clearVerification" />
    <div class="auth-field">
      <label for="migration-setup-password">{{ t('migration.package_password') }}</label>
      <NInput v-model:value="password" type="password" :disabled="busy"
        :input-props="{ id: 'migration-setup-password', autocomplete: 'off', required: true }" />
    </div>
    <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
    <template v-if="verification?.completeness === 'complete'">
      <p role="status">{{ t('migration.setup_verified') }}</p>
      <p v-if="verification.pairing === 'unpaired'">{{ t('migration.restore_legacy_pairing') }}</p>
    </template>
    <section v-else-if="verification?.completeness === 'partial'" role="status">
      <p>{{ t('migration.setup_verified_partial', { count: verification.integrity?.issues.length ?? 0 }) }}</p>
      <ul>
        <li v-for="[domain, count] in partialDomains" :key="domain">
          {{ t(`data_integrity.domain.${domain}`) }} · {{ count }}
        </li>
      </ul>
    </section>
    <div class="migration-setup-actions">
      <div v-if="$slots.back" class="migration-setup-back"><slot name="back" /></div>
      <NButton v-if="busy" size="small" @click="active?.abort()">{{ t('migration.cancel') }}</NButton>
      <NButton size="small" type="primary" attr-type="submit" :loading="busy" :disabled="busy || !file || !password || !bootstrapToken">
        {{ t(busy ? 'migration.setup_verifying' : 'migration.setup_verify') }}
      </NButton>
    </div>
    <details v-if="!retainedRollback">
      <summary>{{ t('migration.setup_offline') }}</summary>
      <p class="auth-help">{{ t('migration.setup_stop') }}</p>
      <code>npm run migration:offline -- apply-restore --input /backup/instance.nuvyn --staging /private/restore-work --vault /vault/private/instance --data /data/private/instance --stopped-isolated-target-confirmed</code>
    </details>
  </form>
</template>

<style scoped>
.migration-setup { overflow-wrap: anywhere; }
.migration-setup p { margin: 0; }
.migration-setup details code { display: block; margin-block-start: 6px; }
.migration-setup-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; }
.migration-setup-back { margin-inline-end: auto; }
</style>
