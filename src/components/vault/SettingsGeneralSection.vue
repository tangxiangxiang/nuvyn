<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { NSwitch } from 'naive-ui'
import DiaryAccessPolicyDialog from '../diary/DiaryAccessPolicyDialog.vue'
import { refreshDiaryAccessSession } from '../../composables/diary/useDiaryAccessSession'
import { captureAuthSessionGeneration } from '../../lib/auth-session'
import { useI18n } from '../../composables/useI18n'
import {
  getDiaryAccessPolicy,
  setDiaryAccessPolicy,
  type DiaryAccessMode,
} from '../../lib/diary-access-api'
const { t } = useI18n()
const accessMode = ref<DiaryAccessMode>('standard')
const policyLoaded = ref(false)
const policyLoading = ref(true)
const policySaving = ref(false)
const policyError = ref('')
const dialogTargetMode = ref<DiaryAccessMode>('protected')
const policyDialogOpen = ref(false)

onMounted(async () => {
  try {
    const policy = await getDiaryAccessPolicy()
    accessMode.value = policy.mode
    policyLoaded.value = true
  } catch {
    policyError.value = t('diary_access.policy_load_failed')
  } finally {
    policyLoading.value = false
  }
})

function requestPolicyChange(enabled: boolean): void {
  if (!policyLoaded.value || policyLoading.value || policySaving.value) return
  const target = enabled ? 'protected' : 'standard'
  if (target === accessMode.value) return
  dialogTargetMode.value = target
  policyError.value = ''
  policyDialogOpen.value = true
}

async function submitPolicyChange(password: string): Promise<void> {
  if (policySaving.value) return
  policySaving.value = true
  policyError.value = ''
  const authGeneration = captureAuthSessionGeneration()
  const isCurrent = () => authGeneration === captureAuthSessionGeneration()
  const target = dialogTargetMode.value
  try {
    let policy
    try {
      policy = await setDiaryAccessPolicy(target, password)
    } catch (error) {
      if (!isCurrent()) return
      // A lost response can follow a committed transition. Read the policy
      // before offering to retry the password submission.
      const current = await getDiaryAccessPolicy().catch(() => null)
      if (!isCurrent()) return
      if (current?.mode !== target) throw error
      policy = current
    }
    if (!isCurrent()) return
    accessMode.value = policy.mode
    policyDialogOpen.value = false
    try {
      await refreshDiaryAccessSession(policy.mode)
    } catch {
      if (isCurrent()) policyError.value = t('diary_access.policy_refresh_failed')
    }
  } catch (error) {
    if (!isCurrent()) return
    const code = error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined
    policyError.value = code === 'diary-access-invalid-password'
      ? t('diary_access.invalid_password')
      : code === 'diary-access-rate-limited'
        ? t('auth.rate_limited_generic')
        : t('diary_access.policy_change_failed')
  } finally {
    policySaving.value = false
  }
}
</script>

<template>
  <section class="settings-section" aria-labelledby="settings-general-title">
    <header class="settings-section-header">
      <div>
        <h3 id="settings-general-title">{{ t('settings.category_general') }}</h3>
      </div>
    </header>
    <div class="settings-section-body">
      <div class="settings-card settings-general-policy-card">
        <div class="settings-general-policy-row">
          <div>
            <div class="settings-field-label">{{ t('diary_access.policy_label') }}</div>
            <p class="settings-general-policy-description">{{ t('diary_access.policy_description') }}</p>
          </div>
          <NSwitch
            :value="accessMode === 'protected'"
            :loading="policyLoading || policySaving"
            :disabled="!policyLoaded || policyLoading || policySaving"
            :aria-label="t('diary_access.policy_label')"
            data-testid="diary-access-policy-switch"
            @update:value="requestPolicyChange"
          />
        </div>
        <p v-if="policyError" class="settings-general-policy-error" role="alert">{{ policyError }}</p>
      </div>
    </div>
    <DiaryAccessPolicyDialog
      :open="policyDialogOpen"
      :target-mode="dialogTargetMode"
      :busy="policySaving"
      :error="policyError"
      @submit="submitPolicyChange"
      @cancel="policyDialogOpen = false"
    />
  </section>
</template>

<style scoped>
.settings-general-policy-card { display: grid; gap: 12px; }
.settings-general-policy-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.settings-general-policy-description { margin: 4px 0 0; color: var(--text-muted); font-size: .9rem; }
.settings-general-policy-error { margin: 0; color: #b91c1c; font-size: .9rem; }
</style>
