<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NCalendar, NDatePicker } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { calendarDateFromFields, calendarMonthFromFields, calendarSupplementalDates, naiveCalendarValueForMonth } from './calendarAdapter'
import { lunarDayLabel, lunarMonthLabel, solarToLunarDetails, type LunarCalendarDetails } from '../../../shared/lunarCalendar'
import LunarCalendarModal from './LunarCalendarModal.vue'

const PIXEL_WHEEL_MONTH_THRESHOLD = 220
const LINE_WHEEL_MONTH_THRESHOLD = 6
const WHEEL_GESTURE_GAP_MS = 120
const WHEEL_TAIL_MAX_DELTA = 24
const WHEEL_RESTART_MIN_INCREASE = 12
const props = defineProps<{
  today: string
  selectedDate: string | null
  month: string
  revision: number
  timezone?: string
  contextKey?: string
  calendarClass?: string
  modalId?: string
  monthPickerTestId?: string
  dateLabels?: Record<string, string>
}>()
const emit = defineEmits<{ select: [date: string, keyboardActivated: boolean]; month: [date: string] }>()
const { locale } = useI18n()
const visibleMonth = ref(props.month)
const lunarDateDetailsCache = new Map<string, LunarCalendarDetails | null>()
const activeLunarModalDate = ref<string | null>(null)
const activeLunarTrigger = ref<HTMLButtonElement | null>(null)
const calendarContext = computed(() => `${props.month}:${props.revision}:${props.contextKey ?? ''}`)
const supplementalWeeks = computed(() => {
  const dates = calendarSupplementalDates(visibleMonth.value, locale.value)
  return Array.from({ length: dates.length / 7 }, (_, index) => dates.slice(index * 7, index * 7 + 7))
})
const activeLunarModalDetails = computed(() => activeLunarModalDate.value
  ? lunarDateDetails(activeLunarModalDate.value)
  : null)
const lunarModalId = computed(() => props.modalId ?? 'shared-lunar-calendar-modal')
defineSlots<{
  'day-marker'?: (props: { date: string; day: number }) => unknown
}>()
const calendarShellClass = computed(() => [
  'shared-month-calendar-shell',
  props.calendarClass,
  { 'has-supplemental': supplementalWeeks.value.length > 0 },
])

// Match the firstDayOfWeek of the zhCN and enUS locales in NuvynUiRoot.
const weekdays = computed(() => locale.value === 'zh'
  ? ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
  : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
const dateFor = (year: number, month: number, date: number) => calendarDateFromFields({ year, month, date }) ?? ''
function lunarDateDetails(date: string): LunarCalendarDetails | null {
  if (lunarDateDetailsCache.has(date)) return lunarDateDetailsCache.get(date) ?? null
  if (lunarDateDetailsCache.size >= 420) lunarDateDetailsCache.clear()
  const details = solarToLunarDetails(date)
  lunarDateDetailsCache.set(date, details)
  return details
}

function lunarDateLabel(date: string): string {
  const lunar = lunarDateDetails(date)
  if (!lunar) return ''
  return lunar.day === 1
    ? `${lunar.isLeapMonth ? '闰' : ''}${lunarMonthLabel(lunar.month)}`
    : lunarDayLabel(lunar.day)
}

function closeLunarModal(restoreFocus = false) {
  const trigger = activeLunarTrigger.value
  const date = activeLunarModalDate.value
  activeLunarModalDate.value = null
  activeLunarTrigger.value = null
  if (restoreFocus && date) {
    void nextTick(() => {
      if (trigger?.isConnected) {
        trigger.focus()
        return
      }
      const replacement = [...document.querySelectorAll<HTMLButtonElement>('.life-date-lunar')]
        .find(button => button.closest('.life-date')?.getAttribute('data-date') === date)
      replacement?.focus()
    })
  }
}

function openLunarModal(date: string, event: MouseEvent) {
  const trigger = event.currentTarget
  if (!(trigger instanceof HTMLButtonElement)) return
  activeLunarModalDate.value = date
  activeLunarTrigger.value = trigger
}

function selectCalendarDate(date: string, event: MouseEvent) {
  closeLunarModal()
  selectDate(date, event)
}

watch(calendarContext, () => closeLunarModal())
watch(() => props.month, month => { visibleMonth.value = month })
const calendarRef = ref<InstanceType<typeof NCalendar> | null>(null)
const calendarPickerRevision = ref(0)
const calendarKey = computed(() => `${props.revision}-${calendarPickerRevision.value}`)
const initialMonthTimestamp = computed(() => {
  const [year, month] = props.month.split('-').map(Number)
  return naiveCalendarValueForMonth({ year: year!, month: month! }) ?? Date.now()
})
let touchStart: { x: number; y: number; pageCanScrollVertically: boolean } | null = null
let suppressCalendarClick = false
let suppressCalendarClickTimer: ReturnType<typeof setTimeout> | null = null
let wheelDistance = 0
let wheelPeak = 0
let wheelDirection = 0
let wheelMode = -1
let lastWheelAt = -Infinity
let wheelTail: { peak: number; low: number } | null = null

onBeforeUnmount(() => {
  if (suppressCalendarClickTimer) clearTimeout(suppressCalendarClickTimer)
  closeLunarModal()
})

function navigateMonthByGesture(offset: number) {
  if (offset > 0) calendarRef.value?.handleNextClick()
  else calendarRef.value?.handlePrevClick()
}

function onTouchStart(event: TouchEvent) {
  if (suppressCalendarClick) {
    suppressCalendarClick = false
    if (suppressCalendarClickTimer) clearTimeout(suppressCalendarClickTimer)
    suppressCalendarClickTimer = null
  }
  if (event.touches.length !== 1) {
    touchStart = null
    return
  }
  const touch = event.touches[0]!
  const page = (event.currentTarget as HTMLElement).closest<HTMLElement>('.calendar-layout')
  touchStart = {
    x: touch.clientX,
    y: touch.clientY,
    pageCanScrollVertically: Boolean(page && page.scrollHeight > page.clientHeight + 1),
  }
}

function onTouchMove(event: TouchEvent) {
  if (!touchStart || touchStart.pageCanScrollVertically || event.touches.length !== 1) return
  const touch = event.touches[0]!
  const deltaX = touch.clientX - touchStart.x
  const deltaY = touch.clientY - touchStart.y
  if (Math.abs(deltaY) > 10 && Math.abs(deltaY) > Math.abs(deltaX)) event.preventDefault()
}

function onTouchEnd(event: TouchEvent) {
  const start = touchStart
  touchStart = null
  const touch = event.changedTouches[0]
  if (!start || start.pageCanScrollVertically || !touch) return
  const deltaX = touch.clientX - start.x
  const deltaY = touch.clientY - start.y
  if (Math.abs(deltaY) < 80 || Math.abs(deltaY) < Math.abs(deltaX) * 1.25) return
  suppressCalendarClick = true
  suppressCalendarClickTimer = setTimeout(() => {
    suppressCalendarClick = false
    suppressCalendarClickTimer = null
  }, 500)
  navigateMonthByGesture(deltaY < 0 ? 1 : -1)
}

function onCalendarClickCapture(event: MouseEvent) {
  if (!suppressCalendarClick || event.detail === 0) return
  suppressCalendarClick = false
  if (suppressCalendarClickTimer) clearTimeout(suppressCalendarClickTimer)
  suppressCalendarClickTimer = null
  event.preventDefault()
  event.stopPropagation()
}

function onWheel(event: WheelEvent) {
  const mode = event.deltaMode
  const distance = Math.abs(event.deltaY)
  if (event.ctrlKey || distance <= Math.abs(event.deltaX)) return
  event.preventDefault()

  const direction = Math.sign(event.deltaY)
  const idle = event.timeStamp - lastWheelAt >= WHEEL_GESTURE_GAP_MS
  lastWheelAt = event.timeStamp
  if (idle || mode !== wheelMode) {
    wheelDistance = 0
    wheelPeak = 0
    wheelTail = null
    wheelDirection = direction
    wheelMode = mode
  } else if (direction !== wheelDirection) {
    if (wheelTail && distance < WHEEL_RESTART_MIN_INCREASE) return
    wheelDistance = 0
    wheelPeak = 0
    wheelTail = null
    wheelDirection = direction
  }

  if (wheelTail) {
    // A fresh push can start before the previous gesture's momentum has stopped.
    wheelTail.low = Math.min(wheelTail.low, distance)
    const hasDecayed = wheelTail.low <= Math.min(WHEEL_TAIL_MAX_DELTA, wheelTail.peak / 2)
    const accelerates = distance >= Math.max(wheelTail.low * 2, wheelTail.low + WHEEL_RESTART_MIN_INCREASE)
    if (!hasDecayed || !accelerates) {
      if (distance > wheelTail.peak) wheelTail = { peak: distance, low: distance }
      return
    }
    wheelTail = null
  }

  const pixelMode = mode === WheelEvent.DOM_DELTA_PIXEL
  const threshold = pixelMode ? PIXEL_WHEEL_MONTH_THRESHOLD
    : mode === WheelEvent.DOM_DELTA_LINE ? LINE_WHEEL_MONTH_THRESHOLD : 1
  wheelDistance += distance
  wheelPeak = Math.max(wheelPeak, distance)
  if (wheelDistance < threshold) return

  if (pixelMode) wheelTail = { peak: wheelPeak, low: distance }
  wheelDistance = 0
  wheelPeak = 0
  navigateMonthByGesture(direction)
}

function onPanelChange(value: { year: number; month: number }) {
  const month = calendarMonthFromFields(value)
  if (!month) return
  const firstDay = dateFor(month.year, month.month, 1)
  if (firstDay) {
    visibleMonth.value = firstDay
    emit('month', firstDay)
  }
}

function calendarMonthValue(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

function isDateInCalendarMonth(date: string, month: string): boolean {
  return date.slice(0, 7) === month.slice(0, 7)
}

function dateCellClass(date: string, month: string) {
  return {
    today: date === props.today,
    selected: props.selectedDate === date,
    'is-adjacent-month': !isDateInCalendarMonth(date, month),
  }
}

function calendarMonthLabel(year: number, month: number): string {
  return new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, 1)))
}

function onMonthPickerUpdate(value: string | null) {
  const match = /^(\d{4})-(\d{2})$/.exec(value ?? '')
  if (!match) return
  const year = Number(match[1])
  const month = Number(match[2])
  const firstDay = dateFor(year, month, 1)
  if (!firstDay || firstDay.slice(0, 7) === props.month.slice(0, 7)) return
  calendarPickerRevision.value += 1
  visibleMonth.value = firstDay
  emit('month', firstDay)
}

function selectDate(date: string, event: MouseEvent) {
  // Escape can turn focus left by a pointer click into a visible focus ring.
  if (event.detail > 0 && event.currentTarget instanceof HTMLButtonElement) {
    event.currentTarget.blur()
  }
  emit('select', date, event.detail === 0)
}
</script>

<template>
  <LunarCalendarModal
    :id="lunarModalId"
    :show="activeLunarModalDate !== null"
    :date="activeLunarModalDate ?? ''"
    :details="activeLunarModalDetails"
    :today="today"
    :timezone="timezone"
    @close="closeLunarModal(true)"
  />
  <div
    :class="calendarShellClass"
    @touchstart.passive="onTouchStart"
    @touchmove="onTouchMove"
    @touchend.passive="onTouchEnd"
    @touchcancel="touchStart = null"
    @click.capture="onCalendarClickCapture"
    @wheel="onWheel"
  >
    <NCalendar
      :key="calendarKey"
      ref="calendarRef"
      class="shared-month-calendar"
      :default-value="initialMonthTimestamp"
      @panel-change="onPanelChange"
    >
    <template #header="{ year, month }">
      <div class="life-month-control">
        <strong class="life-month-label" :data-month="calendarMonthValue(year, month)">{{ calendarMonthLabel(year, month) }}</strong>
        <NDatePicker
          class="life-month-picker"
          type="month"
          format="yyyy-MM"
          value-format="yyyy-MM"
          :bordered="false"
          input-readonly
          :formatted-value="calendarMonthValue(year, month)"
          aria-label="选择日历月份"
          :data-testid="monthPickerTestId ?? 'shared-month-calendar-picker'"
          @update:formatted-value="onMonthPickerUpdate"
        />
      </div>
      <div class="life-weekdays">
        <span v-for="label in weekdays" :key="label">{{ label }}</span>
      </div>
    </template>
    <template #default="{ year, month, date }">
      <div
        class="life-date"
        :class="dateCellClass(dateFor(year, month, date), visibleMonth)"
        :data-date="dateFor(year, month, date)"
        :data-in-current-month="isDateInCalendarMonth(dateFor(year, month, date), visibleMonth)"
      >
        <button
          type="button"
          class="life-date-action"
          :aria-label="dateLabels?.[dateFor(year, month, date)] ?? dateFor(year, month, date)"
          :title="dateLabels?.[dateFor(year, month, date)]"
          :aria-pressed="selectedDate === dateFor(year, month, date)"
          @click.stop="selectCalendarDate(dateFor(year, month, date), $event)"
        >
          <span class="life-date-content" aria-hidden="true">
            <span class="life-date-heading">
              <span class="life-date-lunar-placeholder">{{ lunarDateLabel(dateFor(year, month, date)) }}</span>
              <span class="life-date-badge"><span class="life-date-number">{{ date }}</span></span>
            </span>
            <span class="life-marker-slot">
              <slot name="day-marker" :date="dateFor(year, month, date)" :day="date" />
            </span>
          </span>
        </button>
        <button
          v-if="lunarDateDetails(dateFor(year, month, date))"
          type="button"
          class="life-date-lunar"
          :aria-label="`${dateFor(year, month, date)}，农历${lunarDateLabel(dateFor(year, month, date))}，查看历法详情`"
          aria-haspopup="dialog"
          :aria-expanded="activeLunarModalDate === dateFor(year, month, date)"
          :aria-controls="activeLunarModalDate === dateFor(year, month, date) ? lunarModalId : undefined"
          @click.stop="openLunarModal(dateFor(year, month, date), $event)"
        >{{ lunarDateLabel(dateFor(year, month, date)) }}</button>
      </div>
    </template>
    </NCalendar>
    <div v-for="(week, weekIndex) in supplementalWeeks" :key="weekIndex" class="shared-month-calendar-supplement">
      <div
        v-for="date in week"
        :key="date"
        class="life-date shared-month-calendar-supplement-cell"
        :class="dateCellClass(date, visibleMonth)"
        :data-date="date"
        :data-in-current-month="isDateInCalendarMonth(date, visibleMonth)"
      >
        <button
          type="button"
          class="life-date-action"
          :aria-label="dateLabels?.[date] ?? date"
          :title="dateLabels?.[date]"
          :aria-pressed="selectedDate === date"
          @click.stop="selectCalendarDate(date, $event)"
        >
          <span class="life-date-content" aria-hidden="true">
            <span class="life-date-heading">
              <span class="life-date-lunar-placeholder">{{ lunarDateLabel(date) }}</span>
              <span class="life-date-badge"><span class="life-date-number">{{ Number(date.slice(-2)) }}</span></span>
            </span>
            <span class="life-marker-slot"><slot name="day-marker" :date="date" :day="Number(date.slice(-2))" /></span>
          </span>
        </button>
        <button
          v-if="lunarDateDetails(date)"
          type="button"
          class="life-date-lunar"
          :aria-label="`${date}，农历${lunarDateLabel(date)}，查看历法详情`"
          aria-haspopup="dialog"
          :aria-expanded="activeLunarModalDate === date"
          :aria-controls="activeLunarModalDate === date ? lunarModalId : undefined"
          @click.stop="openLunarModal(date, $event)"
        >{{ lunarDateLabel(date) }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shared-month-calendar-shell {
  --calendar-grid-line: color-mix(in srgb, var(--nuvyn-border) 65%, transparent);
  --calendar-header-row-height: 102px;
  --calendar-cell-min-height: 80px;
  /* Preserve the compact desktop proportions, then grow both axes on wider windows. */
  --calendar-width: clamp(800px, calc(60vw - 64px), 1240px);
  --calendar-cell-max-height: calc(var(--calendar-width) / 10);
  --calendar-shell-min-height: calc(var(--calendar-header-row-height) + 6 * var(--calendar-cell-min-height));
  --calendar-shell-max-height: calc(var(--calendar-header-row-height) + 6 * var(--calendar-cell-max-height));
  display: grid;
  flex: 1 1 0;
  align-self: center;
  width: min(100%, var(--calendar-width));
  min-width: 0;
  min-height: var(--calendar-shell-min-height);
  max-height: var(--calendar-shell-max-height);
  grid-template-columns: repeat(7, minmax(0, 1fr));
  grid-template-rows: var(--calendar-header-row-height) repeat(6, minmax(var(--calendar-cell-min-height), 1fr));
  margin-inline: auto;
  touch-action: pan-x pan-y;
}

@container (width > 1400px) {
  .shared-month-calendar-shell {
    position: relative;
    /* Use part of the surplus after reserving the calendar's full height and breathing room. */
    inset-block-start: clamp(
      0px,
      (100cqh - var(--calendar-shell-max-height) - 64px) / 2,
      min(36px, (100cqw - 1400px) / 8)
    );
  }
}

.shared-month-calendar {
  display: contents;
  color: var(--text);
}

.shared-month-calendar :deep(.n-calendar-header) {
  position: relative;
  grid-column: 1 / -1;
  align-self: start;
  width: 100%;
  height: 98px;
  flex: 0 0 98px;
  padding: 0;
}

.shared-month-calendar :deep(.n-calendar-header__title) {
  display: grid;
  grid-template-rows: 72px 26px;
  align-self: stretch;
  width: 100%;
  color: var(--text);
}

.life-month-control {
  position: relative;
  z-index: 1;
  display: grid;
  align-self: start;
  justify-self: center;
  place-items: center;
  width: 250px;
  max-width: calc(100% - 88px);
  height: 56px;
  border-radius: 8px;
  transition: background-color .14s ease;
}

.life-month-label {
  align-self: center;
  justify-self: center;
  font-size: 26px;
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.life-month-picker {
  position: absolute;
  inset: 0;
  width: 100%;
  opacity: 0;
  cursor: pointer;
}

.life-month-picker :deep(.n-input) {
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  box-shadow: none;
  text-align: center;
}

.life-month-picker :deep(.n-input__border),
.life-month-picker :deep(.n-input__state-border),
.life-month-picker :deep(.n-input__suffix) {
  display: none;
}

.life-month-picker :deep(.n-input__input-el) {
  height: 56px;
  padding: 0;
  color: var(--text);
  font: inherit;
  font-size: 26px;
  font-weight: 600;
  line-height: 56px;
  text-align: center;
  cursor: pointer;
}

.life-month-control:hover,
.life-month-control:focus-within {
  background: color-mix(in srgb, var(--accent) 5%, transparent);
}

.life-month-control:focus-within .life-month-label {
  color: var(--accent);
}

.life-weekdays {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  align-items: center;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-align: center;
}

.shared-month-calendar :deep(.n-calendar-header__extra) {
  position: absolute;
  inset: 6px 0 auto;
  justify-content: center;
  pointer-events: none;
}

.shared-month-calendar :deep(.n-calendar-header__extra .n-button-group) {
  display: grid;
  width: 100%;
  grid-template-columns: repeat(7, minmax(0, 1fr));
}

.shared-month-calendar :deep(.n-calendar-header__extra .n-button) {
  width: 44px;
  height: 44px;
  margin: 0;
  padding: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  justify-self: center;
  pointer-events: auto;
}

.shared-month-calendar :deep(.n-calendar-header__extra .n-button:nth-child(2)),
.shared-month-calendar :deep(.n-calendar-header__extra .n-button__border),
.shared-month-calendar :deep(.n-calendar-header__extra .n-button__state-border) {
  display: none;
}

.shared-month-calendar :deep(.n-calendar-header__extra .n-button:last-child) {
  grid-column: 7;
}

.shared-month-calendar :deep(.n-calendar-header__extra .n-button:hover) {
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  color: var(--text);
}

.shared-month-calendar :deep(.n-calendar-header__extra .n-button:focus-visible) {
  outline: 2px solid var(--nuvyn-accent-focus);
  outline-offset: -2px;
}

.shared-month-calendar :deep(.n-calendar-dates) {
  display: contents;
  border: 0;
}

.shared-month-calendar :deep(.n-calendar-cell),
.shared-month-calendar :deep(.n-calendar-cell:hover),
.shared-month-calendar :deep(.n-calendar-cell--selected) {
  position: relative;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.shared-month-calendar :deep(.n-calendar-cell:has(.life-date.today)) {
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}

.shared-month-calendar :deep(.n-calendar-cell::before) {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  border-right: 1px solid var(--calendar-grid-line);
  border-bottom: 1px solid var(--calendar-grid-line);
  content: '';
  pointer-events: none;
}

.shared-month-calendar :deep(.n-calendar-cell:nth-child(-n + 7)::before) {
  border-top: 1px solid var(--calendar-grid-line);
}

.shared-month-calendar :deep(.n-calendar-cell:nth-child(7n + 1)::before) {
  border-left: 1px solid var(--calendar-grid-line);
}

.shared-month-calendar :deep(.n-calendar-cell:first-child::before) {
  border-top-left-radius: 12px;
}

.shared-month-calendar :deep(.n-calendar-cell:nth-child(7)::before) {
  border-top-right-radius: 12px;
}

.shared-month-calendar :deep(.n-calendar-cell:nth-last-child(7)::before) {
  border-bottom-left-radius: 12px;
}

.shared-month-calendar :deep(.n-calendar-cell:last-child::before) {
  border-bottom-right-radius: 12px;
}

.shared-month-calendar-shell.has-supplemental .shared-month-calendar :deep(.n-calendar-cell:nth-last-child(-n + 7)::before) {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}

.shared-month-calendar-supplement {
  display: contents;
}

.shared-month-calendar-supplement-cell {
  position: relative;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: transparent;
}

.shared-month-calendar-supplement-cell::before {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  border-right: 1px solid var(--calendar-grid-line);
  border-bottom: 1px solid var(--calendar-grid-line);
  content: '';
  pointer-events: none;
}

.shared-month-calendar-supplement-cell:nth-child(7n + 1)::before {
  border-left: 1px solid var(--calendar-grid-line);
}

.shared-month-calendar-supplement:last-child .shared-month-calendar-supplement-cell:first-child::before {
  border-bottom-left-radius: 12px;
}

.shared-month-calendar-supplement:last-child .shared-month-calendar-supplement-cell:last-child::before {
  border-bottom-right-radius: 12px;
}

.shared-month-calendar-supplement-cell.today {
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}

.shared-month-calendar-supplement-cell:hover {
  background: color-mix(in srgb, var(--accent) 4%, transparent);
}

.life-date.is-adjacent-month {
  color: var(--text-muted);
  opacity: .7;
}

.shared-month-calendar :deep(.n-calendar-date),
.shared-month-calendar :deep(.n-calendar-cell__bar) {
  display: none;
}

.life-date {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1;
  cursor: pointer;
}

.life-date-action {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1;
  cursor: pointer;
}

.life-date-content {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template-rows: 20px minmax(0, 1fr);
  padding: 8px 10px;
  box-sizing: border-box;
  pointer-events: none;
}

.life-date-heading {
  display: flex;
  min-width: 0;
  height: 20px;
  align-items: flex-start;
  justify-content: space-between;
  gap: 4px;
}

.life-date-lunar-placeholder,
.life-date-lunar {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
  white-space: nowrap;
}

.life-date-lunar {
  position: absolute;
  z-index: 2;
  top: 8px;
  left: 10px;
  display: block;
  max-width: calc(100% - 34px);
  padding: 0;
  border: 0;
  background: transparent;
  font-family: inherit;
  text-align: left;
  appearance: none;
  cursor: pointer;
}

.life-date-lunar:hover {
  color: var(--text);
}

.life-date-lunar:focus-visible {
  outline: 2px solid var(--nuvyn-accent-focus);
  outline-offset: 2px;
  border-radius: 2px;
}

.life-date-badge {
  position: relative;
  display: grid;
  place-items: center;
  min-width: 18px;
  height: 20px;
  flex: none;
  box-sizing: border-box;
  line-height: 18px;
}

.life-date-badge::before {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 28px;
  height: 28px;
  box-sizing: border-box;
  transform: translate(-50%, -50%);
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  content: '';
}

.life-date-action:focus-visible {
  outline: none;
}

.life-date-action:is(:focus-visible, [data-diary-keyboard-return]:focus) .life-date-badge::before {
  outline: 2px solid var(--nuvyn-accent-focus);
  outline-offset: -2px;
}

.life-date.selected .life-date-badge::before {
  border-color: color-mix(in srgb, var(--accent) 26%, transparent);
  background: color-mix(in srgb, var(--accent) 13%, transparent);
}

.life-date.today:not(.selected) .life-date-badge::before {
  background: transparent;
}

.life-date.today.selected .life-date-badge::before {
  border-color: transparent;
  background: transparent;
}

@media (hover: hover) and (pointer: fine) {
  .life-date:hover:not(.today):not(.selected) .life-date-badge::before {
    background: color-mix(in srgb, var(--nuvyn-surface-2) 35%, transparent);
  }
}

.life-date-number {
  position: relative;
  white-space: nowrap;
}

.life-date.selected .life-date-number {
  color: var(--accent);
  font-weight: 650;
}

.life-date.today .life-date-number {
  color: var(--text);
  font-weight: 400;
}

.life-date.is-adjacent-month .life-date-number {
  color: var(--text-muted);
  font-weight: 400;
}

.life-marker-slot {
  position: relative;
  display: grid;
  width: 100%;
  height: 100%;
  min-height: 0;
  place-items: center;
}

@media (max-width: 900px) {
  .shared-month-calendar-shell {
    --calendar-cell-min-height: 68px;
    --calendar-shell-max-height: 678px;
  }
}

@media (max-width: 600px) {
  .shared-month-calendar-shell {
    --calendar-header-row-height: 80px;
    --calendar-shell-max-height: 656px;
    grid-template-rows: var(--calendar-header-row-height) repeat(6, minmax(var(--calendar-cell-min-height), 1fr));
  }
  .shared-month-calendar :deep(.n-calendar-header) { height: 72px; flex-basis: 72px; }
  .shared-month-calendar :deep(.n-calendar-header__title) { grid-template-rows: 48px 24px; }
  .life-month-control { width: 200px; height: 40px; }
  .life-month-label { font-size: 22px; }
  .life-month-picker :deep(.n-input),
  .life-month-picker :deep(.n-input__input-el) { height: 40px; }
  .life-month-picker :deep(.n-input__input-el) { font-size: 22px; line-height: 40px; }
  .shared-month-calendar :deep(.n-calendar-header__extra) { inset: 0 0 auto; }
  .shared-month-calendar :deep(.n-calendar-header__extra .n-button) { width: 40px; height: 40px; }
  .life-date-content { padding-inline: 4px; }
  .life-date-heading { gap: 0; }
  .life-date-lunar-placeholder,
  .life-date-lunar { font-size: 10px; line-height: 16px; }
  .life-date-lunar { left: 4px; }
  .life-date-badge { min-width: 16px; height: 18px; font-size: 14px; line-height: 16px; }
}

@media (max-width: 360px) {
  .life-date-content { padding-inline: 2px; }
  .life-date-lunar-placeholder,
  .life-date-lunar { font-size: 8px; }
  .life-date-lunar { left: 2px; }
  .life-date-badge { min-width: 14px; font-size: 12px; }
}
</style>
