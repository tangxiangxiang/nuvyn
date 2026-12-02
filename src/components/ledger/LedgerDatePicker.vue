<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NDatePicker, NIcon, NModal, type DatePickerInst, type DatePickerProps } from 'naive-ui'
import { Calendar } from '@vicons/tabler'
import { calendarDateFromNaivePickerTimestamp } from '../../features/ledger/naiveTemporal'

type LedgerIsDateDisabled = NonNullable<DatePickerProps['isDateDisabled']>
type LedgerDatePickerType = 'date' | 'week' | 'month' | 'year'

const props = withDefaults(defineProps<{
  modelValue: string
  label: string
  type?: LedgerDatePickerType
  format?: string
  size?: DatePickerProps['size']
  testId?: string
  disabled?: boolean
  independent?: boolean
  required?: boolean
  placeholder?: string
  isDateDisabled?: LedgerIsDateDisabled
}>(), {
  type: 'date',
  format: 'yyyy-MM-dd',
  size: 'medium',
  testId: undefined,
  disabled: false,
  independent: false,
  required: false,
  placeholder: undefined,
  isDateDisabled: undefined,
})

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const picker = ref<DatePickerInst | null>(null)
const show = ref(false)
const independentShow = ref(false)
const draftDate = ref('')
const panelValue = computed(() => localDateTimestamp(draftDate.value))
const formattedValue = computed(() => props.independent && independentShow.value ? draftDate.value || null : props.modelValue || null)

watch(() => props.disabled, disabled => {
  if (disabled) {
    show.value = false
    independentShow.value = false
  }
})

function localDateTimestamp(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(12, 0, 0, 0)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return date.getTime()
}

function isSelectableDate(value: string): boolean {
  const timestamp = localDateTimestamp(value)
  if (timestamp === null) return false
  const date = new Date(timestamp)
  const isDateDisabled = props.isDateDisabled as ((timestamp: number, detail: { type: 'date'; year: number; month: number; date: number }) => boolean) | undefined
  return !isDateDisabled?.(timestamp, {
    type: 'date',
    year: date.getFullYear(),
    month: date.getMonth(),
    date: date.getDate(),
  })
}

function updateValue(value: string | null): void {
  const nextDate = value ?? ''
  if (!props.independent) {
    emit('update:modelValue', nextDate)
    return
  }
  if (nextDate && isSelectableDate(nextDate)) draftDate.value = nextDate
}

function openPicker(): void {
  if (props.disabled) return
  if (props.independent) {
    draftDate.value = props.modelValue
    independentShow.value = true
  } else {
    show.value = true
  }
}

function updatePickerShow(value: boolean): void {
  // NDatePicker requests opening when its input is focused or clicked. Keep
  // that field editable, but let only the explicit calendar button open it.
  if (!value) show.value = false
}

function updateDraft(value: string | null, timestamp: number | null): void {
  if (props.disabled) return
  const nextDate = typeof timestamp === 'number' && Number.isFinite(timestamp)
    ? calendarDateFromNaivePickerTimestamp(timestamp)
    : value ?? ''
  if (nextDate && !isSelectableDate(nextDate)) return
  draftDate.value = nextDate
}

function confirmDate(): void {
  if (!isSelectableDate(draftDate.value) || props.disabled) return
  emit('update:modelValue', draftDate.value)
  independentShow.value = false
}

function cancelDate(): void {
  independentShow.value = false
}

defineExpose({
  focus: () => picker.value?.focus(),
  blur: () => picker.value?.blur(),
})
</script>

<template>
  <div class="ledger-date-picker-control">
    <NDatePicker
      ref="picker"
      class="ledger-date-picker"
      :size="props.size"
      :type="props.type"
      :format="props.format"
      value-format="yyyy-MM-dd"
      :formatted-value="formattedValue"
      :clearable="false"
      :disabled="props.disabled"
      :placeholder="props.placeholder"
      :is-date-disabled="props.isDateDisabled"
      :aria-label="props.label"
      :input-props="{ 'aria-label': props.label, 'aria-required': props.required ? 'true' : undefined }"
      :data-testid="props.testId"
      :show="props.independent ? false : show"
      @update:formatted-value="updateValue"
      @update:show="updatePickerShow"
    />
    <div class="ledger-date-picker-actions">
      <button
        type="button"
        class="ledger-date-picker-action"
        :aria-label="`选择${props.label}`"
        :disabled="props.disabled"
        aria-haspopup="dialog"
        @click.stop="openPicker"
      >
        <NIcon :size="16" aria-hidden="true"><Calendar /></NIcon>
      </button>
    </div>
    <NModal v-if="props.independent" v-model:show="independentShow">
      <section class="ledger-date-picker-dialog ledger-scroll-area ledger-scroll-scope" role="dialog" aria-modal="true" :aria-label="props.label">
        <NDatePicker
          class="ledger-date-picker-panel"
          panel
          :type="props.type"
          :format="props.format"
          value-format="yyyy-MM-dd"
          :actions="[]"
          :value="panelValue"
          :disabled="props.disabled"
          :is-date-disabled="props.isDateDisabled"
          :clearable="false"
          @update:formatted-value="updateDraft"
        />
        <div class="ledger-date-picker-dialog-actions">
          <NButton attr-type="button" @click="cancelDate">取消</NButton>
          <NButton attr-type="button" type="primary" :disabled="!draftDate || props.disabled" @click="confirmDate">确认</NButton>
        </div>
      </section>
    </NModal>
  </div>
</template>

<style scoped>
.ledger-date-picker-control { position: relative; width: 100%; min-width: 0; }
.ledger-date-picker { width: 100%; }
.ledger-date-picker :deep(.n-date-picker-icon) { display: none; }
.ledger-date-picker :deep(.n-input__input-el) { padding-right: 24px; }
.ledger-date-picker-actions {
  position: absolute;
  z-index: 1;
  top: 50%;
  right: 7px;
  display: flex;
  align-items: center;
  gap: 3px;
  transform: translateY(-50%);
}
.ledger-date-picker-action {
  display: inline-grid;
  width: 28px;
  height: 28px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted, #6b7280);
  cursor: pointer;
}
.ledger-date-picker-action:hover:not(:disabled) { background: color-mix(in srgb, var(--text) 7%, transparent); }
.ledger-date-picker-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.ledger-date-picker-action:disabled { cursor: not-allowed; opacity: .5; }
.ledger-date-picker-dialog {
  width: min(400px, calc(100% - 24px));
  max-height: calc(100dvh - 24px);
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--bg);
}
.ledger-date-picker-dialog :deep(.ledger-date-picker-panel) {
  width: 100%;
  box-sizing: border-box;
  grid-template-columns: minmax(0, 1fr);
}
.ledger-date-picker-dialog :deep(.n-date-panel-weekdays),
.ledger-date-picker-dialog :deep(.n-date-panel-dates) {
  grid-template-columns: repeat(7, minmax(0, 1fr));
  margin-inline: 0;
}
.ledger-date-picker-dialog-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 14px 14px;
}
@media (max-width: 600px) {
  .ledger-date-picker-dialog {
    align-self: flex-end;
    width: 100%;
    margin: auto 0 0;
    border-radius: 16px 16px 0 0;
  }
  .ledger-date-picker-dialog-actions {
    padding-bottom: max(14px, env(safe-area-inset-bottom));
  }
  .ledger-date-picker-dialog-actions :deep(.n-button) { min-height: 44px; }
}
</style>
