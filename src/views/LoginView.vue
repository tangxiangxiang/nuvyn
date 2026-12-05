<script setup lang="ts">
import BrandLogo from '../components/BrandLogo.vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { NButton, NInput, type InputInst } from 'naive-ui'
import { useRoute, useRouter } from 'vue-router'
import { AuthApiError } from '../lib/auth-api'
import { resolvePostAuthPath } from '../lib/defaultWorkspace'
import { useAuth } from '../composables/useAuth'
import { useI18n } from '../composables/useI18n'
import { useToast } from '../composables/useToast'

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const { t } = useI18n()
const toast = useToast()
const expiryNoticeId = ref<number>()
const expiryAnnouncement = computed(() => toast.toasts.value.find(({ id }) => id === expiryNoticeId.value)?.message ?? '')

watch(() => route.query.reason, (reason, _, onCleanup) => {
  if (reason !== 'expired') return
  const noticeId = toast.info(t('auth.session_expired'), 8000)
  expiryNoticeId.value = noticeId
  onCleanup(() => toast.dismiss(noticeId))
}, { immediate: true })

const username = ref('')
const password = ref('')
const error = ref('')
const errorCode = ref<string | undefined>()
const usernameInput = ref<InputInst | null>(null)

const credentialError = computed(() => errorCode.value === 'invalid-credentials')

function errorText(value: unknown): string {
  errorCode.value = value instanceof AuthApiError ? value.code : undefined
  if (!(value instanceof AuthApiError)) return t('auth.unavailable')
  if (value.code === 'invalid-credentials') return t('auth.invalid_credentials')
  if (value.code === 'auth-rate-limited') {
    return value.retryAfterSeconds
      ? t('auth.rate_limited', { seconds: value.retryAfterSeconds })
      : t('auth.rate_limited_generic')
  }
  if (value.code === 'validation-error') return t('auth.validation_error')
  return t('auth.unavailable')
}

async function submit(): Promise<void> {
  if (auth.submitting.value) return
  error.value = ''
  errorCode.value = undefined
  try {
    const owner = await auth.login({ username: username.value, password: password.value })
    password.value = ''
    await router.replace(router.resolve(resolvePostAuthPath(route.query.redirect, owner)))
  } catch (cause) {
    error.value = errorText(cause)
    await nextTick()
    usernameInput.value?.focus()
  }
}

onMounted(() => usernameInput.value?.focus())
</script>

<template>
  <section class="auth-page" aria-labelledby="login-title">
    <div class="auth-page-brand" aria-label="Nuvyn">
      <BrandLogo
        class="auth-page-brand-logo"
        :width="24"
        :height="24"
        aria-hidden="true"
        data-testid="auth-logo"
      />
      <span class="auth-page-brand-wordmark">Nuvyn</span>
    </div>
    <div class="auth-card">
      <h1 id="login-title">{{ t('auth.welcome_back') }}</h1>
      <p class="auth-subtitle">{{ t('auth.sign_in_description') }}</p>
      <div class="sr-only" role="status">{{ expiryAnnouncement }}</div>

      <form class="auth-form" autocomplete="off" :aria-busy="auth.submitting.value" @submit.prevent="submit">
        <div class="auth-field">
          <label for="login-username">{{ t('auth.username') }}</label>
          <NInput
            ref="usernameInput"
            v-model:value="username"
            class="auth-control"
            type="text"
            size="medium"
            :input-props="{
              id: 'login-username',
              name: 'username',
              autocomplete: 'off',
              required: true,
              'aria-invalid': credentialError ? 'true' : undefined,
              'aria-describedby': credentialError ? 'login-error' : undefined,
            }"
            :disabled="auth.submitting.value"
            :status="credentialError ? 'error' : undefined"
          />
        </div>
        <div class="auth-field">
          <label for="login-password">{{ t('auth.password') }}</label>
          <NInput
            v-model:value="password"
            class="auth-control"
            type="password"
            size="medium"
            :input-props="{
              id: 'login-password',
              name: 'password',
              autocomplete: 'new-password',
              required: true,
              'aria-invalid': credentialError ? 'true' : undefined,
              'aria-describedby': credentialError ? 'login-error' : undefined,
            }"
            :disabled="auth.submitting.value"
            :status="credentialError ? 'error' : undefined"
          />
        </div>
        <p v-if="error" id="login-error" class="auth-error" role="alert">{{ error }}</p>
        <NButton class="auth-submit" attr-type="submit" type="primary" :disabled="auth.submitting.value">
          {{ auth.submitting.value ? t('auth.signing_in') : t('auth.sign_in') }}
        </NButton>
      </form>
    </div>
  </section>
</template>
