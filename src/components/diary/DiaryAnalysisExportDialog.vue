<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { NButton, NCheckbox, NModal, NRadio, NRadioGroup } from 'naive-ui'
import { DIARY_ANALYSIS_CATEGORIES, DIARY_ANALYSIS_MODES, type DiaryAnalysisCategory, type DiaryAnalysisMode } from '../../../shared/diaryAnalysis'
import { civilDate, localToday } from '../../../shared/diaryLife'
import { captureDiarySessionGeneration, isDiarySessionGenerationCurrent, subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { useI18n } from '../../composables/useI18n'
import { diaryLifeApi, DiaryLifeApiError } from '../../lib/diary-life-api'
import { downloadJson } from '../../lib/downloadJson'
import DiaryDatePicker from './DiaryDatePicker.vue'

const props = defineProps<{ open: boolean; isCurrent: () => boolean }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const labels = { diary: 'Diary', events: 'Events', todo: 'Todo' } as const
const mode = ref<DiaryAnalysisMode>('year')
const categories = ref<DiaryAnalysisCategory[]>([])
const today = ref(localToday())
const start = ref<string | null>(null)
const end = ref<string | null>(null)
const busy = ref(false)
const error = ref<'failed' | 'too_large' | 'invalid_range' | null>(null)
let request: AbortController | undefined

const nextDayTimestamp = computed(() => Temporal.PlainDate.from(today.value).add({ days: 1 })
  .toZonedDateTime(Temporal.Now.timeZoneId()).epochMilliseconds)
const validRange = computed(() => mode.value !== 'custom'
  || (civilDate(start.value) && start.value >= '0001-01-01' && civilDate(end.value) && end.value >= start.value && end.value <= today.value))

function abortExport(): void {
  request?.abort()
  request = undefined
  busy.value = false
}

function close(): void {
  abortExport()
  emit('close')
}

watch(() => props.open, open => {
  if (!open) {
    abortExport()
    return
  }
  today.value = localToday()
  mode.value = 'year'
  categories.value = [...DIARY_ANALYSIS_CATEGORIES]
  start.value = `${today.value.slice(0, 4)}-01-01`
  end.value = today.value
  error.value = null
}, { immediate: true, flush: 'sync' })

const unsubscribe = subscribeDiaryTeardown(close)
onBeforeUnmount(() => {
  unsubscribe()
  abortExport()
})

function updateCategory(category: DiaryAnalysisCategory, checked: boolean): void {
  categories.value = checked ? [...categories.value, category] : categories.value.filter(item => item !== category)
}

function isFutureDate(timestamp: number): boolean {
  return timestamp >= nextDayTimestamp.value
}

async function exportDiary(): Promise<void> {
  if (request || !props.isCurrent() || !categories.value.length || !validRange.value) return
  const controller = new AbortController()
  request = controller
  const generation = captureDiarySessionGeneration()
  const isCurrent = () => request === controller && !controller.signal.aborted && props.isCurrent()
    && isDiarySessionGenerationCurrent(generation)
  busy.value = true
  error.value = null
  try {
    const result = await diaryLifeApi.analysisExport({
      mode: mode.value,
      categories: categories.value,
      ...(mode.value === 'custom' ? { start: start.value!, end: end.value! } : {}),
    }, controller.signal)
    if (!isCurrent()) return
    const { range } = result
    const dates = range.mode === 'all' ? `all-${range.end}` : `${range.start}_${range.end}`
    downloadJson(result, `nuvyn-diary-${dates}.json`)
    close()
  } catch (err) {
    if (!isCurrent()) return
    error.value = err instanceof DiaryLifeApiError && err.status === 413 ? 'too_large'
      : err instanceof DiaryLifeApiError && err.code === 'invalid-diary-analysis-range' ? 'invalid_range' : 'failed'
  } finally {
    if (request === controller) abortExport()
  }
}
</script>

<template>
  <NModal
    :show="open"
    preset="card"
    :title="t('diary_export.title')"
    :style="{ width: 'min(440px, calc(100vw - 32px))' }"
    :closable="false"
    :aria-label="t('diary_export.title')"
    data-testid="diary-analysis-export"
    @update:show="show => { if (!show) close() }"
  >
    <form id="diary-analysis-export-form" class="diary-export-form" :aria-busy="busy" @submit.prevent="exportDiary">
      <fieldset :disabled="busy">
        <legend>{{ t('diary_export.range') }}</legend>
        <NRadioGroup v-model:value="mode" class="diary-export-options" :disabled="busy">
          <NRadio v-for="value in DIARY_ANALYSIS_MODES" :key="value" :value="value">{{ t(`diary_export.${value}`) }}</NRadio>
        </NRadioGroup>
        <div v-if="mode === 'custom' && open" class="diary-export-dates" @keydown.enter.prevent>
          <div role="group" aria-labelledby="diary-export-start">
            <span id="diary-export-start" class="diary-export-date-label">{{ t('diary_export.start') }}</span>
            <DiaryDatePicker
              v-model="start"
              :label="t('diary_export.start')"
              :placeholder="t('diary_export.start')"
              required
              :is-date-disabled="isFutureDate"
              :disabled="busy"
            />
          </div>
          <div role="group" aria-labelledby="diary-export-end">
            <span id="diary-export-end" class="diary-export-date-label">{{ t('diary_export.end') }}</span>
            <DiaryDatePicker
              v-model="end"
              :label="t('diary_export.end')"
              :placeholder="t('diary_export.end')"
              required
              :is-date-disabled="isFutureDate"
              :disabled="busy"
            />
          </div>
          <p v-if="!validRange" class="diary-export-error" role="status">{{ t('diary_export.invalid_range') }}</p>
        </div>
      </fieldset>
      <fieldset :disabled="busy">
        <legend>{{ t('diary_export.categories') }}</legend>
        <div class="diary-export-options">
          <NCheckbox
            v-for="category in DIARY_ANALYSIS_CATEGORIES"
            :key="category"
            :checked="categories.includes(category)"
            :disabled="busy"
            @update:checked="updateCategory(category, $event)"
          >{{ labels[category] }}</NCheckbox>
        </div>
      </fieldset>
      <p class="diary-export-note">{{ t('diary_export.plaintext') }}</p>
      <p v-if="error" class="diary-export-error" role="alert">{{ t(`diary_export.${error}`) }}</p>
    </form>
    <template #action>
      <div class="diary-export-actions">
        <NButton @click="close">{{ t('diary_export.cancel') }}</NButton>
        <NButton
          data-testid="diary-analysis-download"
          :aria-label="t('diary_export.action')"
          attr-type="submit"
          form="diary-analysis-export-form"
          type="primary"
          :loading="busy"
          :disabled="busy || !categories.length || !validRange"
        >{{ t('diary_export.action') }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.diary-export-form { display: grid; gap: 16px; }
.diary-export-form fieldset { padding: 0; margin: 0; border: 0; min-width: 0; }
.diary-export-form legend { padding: 0; margin-bottom: 8px; font-weight: 600; }
.diary-export-options { display: flex; flex-wrap: wrap; gap: 8px 16px; }
.diary-export-dates { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 12px; }
.diary-export-date-label { display: block; margin-bottom: 4px; }
.diary-export-dates .diary-export-error { grid-column: 1 / -1; }
.diary-export-note, .diary-export-error { margin: 0; font-size: 12px; }
.diary-export-note { color: var(--n-text-color-3, var(--vs-text-2, inherit)); }
.diary-export-error { color: var(--vs-error, var(--n-text-color)); }
.diary-export-actions { display: flex; gap: 8px; justify-content: flex-end; }
</style>
