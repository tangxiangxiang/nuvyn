<script setup lang="ts">
import { ref, watch } from 'vue'
import { NButton, NIcon, NInput, NModal, NTimePicker, type InputInst, type InputProps } from 'naive-ui'
import { Clock, X } from '@vicons/tabler'

const props = withDefaults(defineProps<{
  modelValue: string | null
  label: string
  placeholder?: string
  clearable?: boolean
  disabled?: boolean
  status?: InputProps['status']
}>(), {
  placeholder: undefined,
  clearable: false,
  disabled: false,
  status: undefined,
})

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()
const show = ref(false)
const panelOpen = ref(false)
const inputValue = ref(props.modelValue ?? '')
const draftTime = ref('')
const input = ref<InputInst | null>(null)

watch(() => props.modelValue, value => {
  inputValue.value = value ?? ''
})

watch(() => props.disabled, disabled => {
  if (disabled) closePicker()
})

function isValidTime(value: string): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match) return false
  return Number(match[1]) <= 23 && Number(match[2]) <= 59
}

function openPicker(): void {
  if (props.disabled || show.value) return
  draftTime.value = props.modelValue ?? ''
  panelOpen.value = true
  show.value = true
}

function closePicker(): void {
  if (!show.value) return
  panelOpen.value = false
  show.value = false
}

function restorePickerFocus(): void {
  const element = input.value?.inputElRef
  if (element?.isConnected && element.getClientRects().length && !props.disabled) input.value?.focus()
}

function updateModalShow(value: boolean): void {
  if (value) show.value = true
  else closePicker()
}

function updateInputValue(value: string): void {
  if (props.disabled) return
  inputValue.value = value
  if (value === '') {
    if (props.clearable) emit('update:modelValue', null)
    return
  }
  if (isValidTime(value)) emit('update:modelValue', value)
}

function restoreInputValue(): void {
  if (!inputValue.value && props.clearable) return
  if (!isValidTime(inputValue.value)) inputValue.value = props.modelValue ?? ''
}

function updateDraft(value: string | null): void {
  if (!props.disabled && value && isValidTime(value)) draftTime.value = value
}

function confirmTime(): void {
  if (!isValidTime(draftTime.value) || props.disabled) return
  inputValue.value = draftTime.value
  emit('update:modelValue', draftTime.value)
  closePicker()
}

function clearTime(): void {
  if (props.disabled) return
  inputValue.value = ''
  emit('update:modelValue', null)
}

function handleDialogKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !show.value) return
  event.preventDefault()
  event.stopPropagation()
  closePicker()
}
</script>

<template>
  <div class="diary-time-picker-control" :aria-label="props.label">
    <NInput
      ref="input"
      class="diary-time-picker-input"
      :value="inputValue"
      :placeholder="props.placeholder ?? `请选择${props.label}`"
      :status="props.status"
      :disabled="props.disabled"
      :input-props="{ 'aria-label': props.label, 'aria-invalid': props.status === 'error' ? 'true' : undefined, inputmode: 'text' }"
      @blur="restoreInputValue"
      @update:value="updateInputValue"
    >
      <template #suffix>
        <span class="diary-time-picker-suffix">
          <button
            v-if="props.clearable && props.modelValue"
            type="button"
            class="diary-time-picker-clear"
            :aria-label="`清除${props.label}`"
            :disabled="props.disabled"
            @click.stop="clearTime"
          >
            <NIcon :size="15" aria-hidden="true"><X /></NIcon>
          </button>
          <button
            type="button"
            class="diary-time-picker-trigger"
            :aria-label="`选择${props.label}`"
            aria-haspopup="dialog"
            :disabled="props.disabled"
            @click.stop="openPicker"
          >
            <NIcon :size="16" aria-hidden="true"><Clock /></NIcon>
          </button>
        </span>
      </template>
    </NInput>

    <NModal :show="show" @update:show="updateModalShow" @after-leave="restorePickerFocus">
      <section
        class="diary-time-picker-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="`选择${props.label}`"
        @keydown.capture="handleDialogKeydown"
      >
        <div class="diary-time-picker-panel-shell">
          <NTimePicker
            class="diary-time-picker-panel"
            :formatted-value="draftTime || null"
            format="HH:mm"
            value-format="HH:mm"
            :show="panelOpen"
            :to="false"
            :actions="[]"
            :input-readonly="true"
            :show-icon="false"
            :clearable="false"
            :disabled="props.disabled"
            :aria-label="`选择${props.label}`"
            @update:show="panelOpen = $event"
            @update:formatted-value="updateDraft"
          />
        </div>
        <div class="diary-time-picker-actions">
          <NButton attr-type="button" @click="closePicker">取消</NButton>
          <NButton attr-type="button" type="primary" :disabled="!isValidTime(draftTime) || props.disabled" @click="confirmTime">确认</NButton>
        </div>
      </section>
    </NModal>
  </div>
</template>

<style scoped>
.diary-time-picker-control { width: 100%; min-width: 0; }
.diary-time-picker-input { width: 100%; }
.diary-time-picker-panel-shell {
  /* Keep the picker popover above the actions in normal reading order. */
  height: 270px;
}
.diary-time-picker-suffix { display: inline-flex; align-items: center; gap: 8px; }
.diary-time-picker-clear,
.diary-time-picker-trigger {
  display: inline-grid;
  width: 24px;
  height: 24px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted, #6b7280);
  cursor: pointer;
}
.diary-time-picker-clear:hover,
.diary-time-picker-trigger:hover { background: color-mix(in srgb, var(--text) 7%, transparent); }
.diary-time-picker-clear:focus-visible,
.diary-time-picker-trigger:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.diary-time-picker-clear:disabled,
.diary-time-picker-trigger:disabled { cursor: not-allowed; opacity: .5; }
.diary-time-picker-dialog {
  width: min(400px, calc(100% - 24px));
  max-height: calc(100dvh - 24px);
  overflow: visible;
  border: 1px solid var(--border, #8884);
  border-radius: 16px;
  background: var(--bg, #fff);
  box-shadow: 0 18px 48px rgb(24 31 52 / 18%);
}
.diary-time-picker-dialog :deep(.diary-time-picker-panel) { width: 100%; }
.diary-time-picker-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 12px 14px 14px;
  border-top: 1px solid var(--border, #8883);
}
.diary-time-picker-actions :deep(.n-button) { min-width: 0; }
@media (max-width: 600px) {
  .diary-time-picker-dialog {
    align-self: flex-end;
    width: 100%;
    margin: auto 0 0;
    border-radius: 16px 16px 0 0;
  }
  .diary-time-picker-actions { padding-bottom: max(14px, env(safe-area-inset-bottom)); }
  .diary-time-picker-actions :deep(.n-button) { min-height: 44px; }
}
</style>
