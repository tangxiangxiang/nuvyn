<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NInput, type InputInst } from 'naive-ui'
import { useFocusTrap } from '../../composables/useFocusTrap'
import { useI18n } from '../../composables/useI18n'
import type { DiaryAccessMode } from '../../lib/diary-access-api'

const props = defineProps<{
  open: boolean
  targetMode: DiaryAccessMode
  busy?: boolean
  error?: string
}>()

const emit = defineEmits<{
  submit: [password: string]
  cancel: []
}>()

const { t } = useI18n()
const trap = useFocusTrap()
const modalRef = ref<HTMLElement | null>(null)
const passwordRef = ref<InputInst | null>(null)
const password = ref('')
const confirmation = ref('')
const validationError = ref('')
const protecting = () => props.targetMode === 'protected'

function clearFields(): void {
  password.value = ''
  confirmation.value = ''
  validationError.value = ''
}

function close(): void {
  if (props.busy) return
  clearFields()
  emit('cancel')
}

function submit(): void {
  if (props.busy || !password.value) return
  if (protecting() && password.value !== confirmation.value) {
    validationError.value = t('diary_access.policy_password_mismatch')
    return
  }
  validationError.value = ''
  emit('submit', password.value)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  } else if (event.key === 'Tab') {
    trap.onTab(() => modalRef.value, event)
  }
}

watch(() => props.open, async (open) => {
  if (open) {
    clearFields()
    trap.activate()
    await nextTick()
    passwordRef.value?.focus()
  } else {
    clearFields()
    void trap.deactivate()
  }
}, { immediate: true })

onBeforeUnmount(() => { void trap.deactivate() })
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="diary-access-policy-backdrop"
      role="presentation"
      @click.self="close"
      @keydown="onKeydown"
    >
      <form
        ref="modalRef"
        class="diary-access-policy-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="diary-access-policy-title"
        :aria-busy="busy || undefined"
        @submit.prevent="submit"
      >
        <h2 id="diary-access-policy-title">
          {{ t(protecting() ? 'diary_access.policy_protect_title' : 'diary_access.policy_standard_title') }}
        </h2>
        <p v-if="!protecting()" class="diary-access-policy-warning">
          {{ t('diary_access.policy_standard_warning') }}
        </p>
        <label for="diary-access-policy-password">
          {{ t(protecting() ? 'diary_access.policy_new_password' : 'diary_access.policy_current_password') }}
        </label>
        <NInput
          ref="passwordRef"
          v-model:value="password"
          type="password"
          size="medium"
          class="diary-access-policy-control"
          :input-props="{
            id: 'diary-access-policy-password',
            autocomplete: protecting() ? 'new-password' : 'current-password',
            minlength: 12,
            maxlength: 256,
            required: true,
          }"
          :disabled="busy"
        />
        <template v-if="protecting()">
          <label for="diary-access-policy-confirm">{{ t('diary_access.confirm_password') }}</label>
          <NInput
            v-model:value="confirmation"
            type="password"
            size="medium"
            class="diary-access-policy-control"
            :input-props="{
              id: 'diary-access-policy-confirm',
              autocomplete: 'new-password',
              minlength: 12,
              maxlength: 256,
              required: true,
            }"
            :disabled="busy"
          />
        </template>
        <p v-if="validationError || error" class="diary-access-policy-error" role="alert">
          {{ validationError || error }}
        </p>
        <div class="diary-access-policy-actions">
          <NButton attr-type="button" size="medium" :disabled="busy" @click="close">
            {{ t('common.cancel') }}
          </NButton>
          <NButton
            attr-type="submit"
            type="primary"
            size="medium"
            :disabled="busy || !password || (protecting() && !confirmation)"
          >
            {{ t('common.confirm') }}
          </NButton>
        </div>
      </form>
    </div>
  </Teleport>
</template>

<style scoped>
.diary-access-policy-backdrop { position: fixed; inset: 0; z-index: 10000; display: grid; place-items: center; padding: 20px; background: rgb(0 0 0 / 0.42); }
.diary-access-policy-dialog { box-sizing: border-box; width: min(420px, 100%); display: grid; gap: 10px; padding: 24px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); box-shadow: 0 16px 48px rgb(0 0 0 / 0.28); }
.diary-access-policy-dialog h2 { margin: 0; color: var(--text-h); font-size: 1.15rem; }
.diary-access-policy-warning { margin: 0 0 4px; color: var(--text-muted); font-size: .9rem; }
.diary-access-policy-control { width: 100%; }
.diary-access-policy-control :deep(.n-input) { width: 100%; min-height: 40px; border-color: var(--border); border-radius: 5px; background: var(--bg-soft); }
.diary-access-policy-control :deep(.n-input__input-el) { color: var(--text-h); }
.diary-access-policy-error { margin: 2px 0 0; color: #b91c1c; }
.diary-access-policy-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
@media (max-width: 600px) { .diary-access-policy-backdrop { align-items: end; padding: 0; } .diary-access-policy-dialog { width: 100%; border-radius: 8px 8px 0 0; } }
</style>
