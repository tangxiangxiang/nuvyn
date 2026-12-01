<script setup lang="ts">
import { computed } from 'vue'
import type { TodoDayVisualState } from '../../features/diary/deadlineVisualState'
import { shouldAnimateTodoDayMarker, todoDayMarkerAssets, type TodoDayMarkerAssets } from '../../features/diary/deadlineReminderAssets'
import DiaryAnimatedEmoji from './DiaryAnimatedEmoji.vue'
import SharedMonthCalendar from '../calendar/SharedMonthCalendar.vue'

const props = defineProps<{
  today: string
  selectedDate: string | null
  month: string
  revision: number
  viewMode: 'diary' | 'events' | 'tasks'
  markers: Record<string, { source?: string; emoji?: string; count?: number; hasEntries?: boolean; hasAttachments?: boolean; hasTasks?: boolean; todoDayState?: TodoDayVisualState }>
}>()
const emit = defineEmits<{ select: [date: string, keyboardActivated: boolean]; month: [date: string] }>()

interface TodoMarkerPresentation extends TodoDayMarkerAssets {
  state: TodoDayVisualState
  animate: boolean
}

const todoMarkers = computed<Record<string, TodoMarkerPresentation>>(() => {
  const result: Record<string, TodoMarkerPresentation> = {}
  for (const [date, marker] of Object.entries(props.markers)) {
    const state = marker.todoDayState
    if (!state || state === 'none') continue
    const assets = todoDayMarkerAssets(state)
    if (!assets) continue
    result[date] = {
      ...assets,
      state,
      animate: shouldAnimateTodoDayMarker(date, props.month, props.today),
    }
  }
  return result
})

function todoMarkerAlt(state: TodoDayVisualState): string {
  if (state === 'due-soon') return '即将截止待办'
  if (state === 'overdue') return '逾期待办'
  if (state === 'completed') return '当天待办已全部完成'
  if (state === 'completed-late') return '当天待办已全部完成（含逾期完成）'
  return state === 'pending' ? '有未完成待办' : ''
}
</script>

<template>
  <SharedMonthCalendar
    calendar-class="diary-life-calendar"
    modal-id="diary-lunar-calendar-modal"
    month-picker-test-id="diary-calendar-month-picker"
    :today="today"
    :selected-date="selectedDate"
    :month="month"
    :revision="revision"
    :context-key="viewMode"
    @select="(date, keyboardActivated) => emit('select', date, keyboardActivated)"
    @month="emit('month', $event)"
  >
    <template #day-marker="{ date }">
      <span
        v-if="props.markers[date] || todoMarkers[date]"
        class="life-marker"
        :class="{ 'life-marker--with-task': Boolean(todoMarkers[date]) }"
      >
        <img v-if="props.markers[date]?.source" :class="{ 'life-event-marker': Boolean(props.markers[date]?.emoji) }" :src="props.markers[date]?.source" alt="">
        <span v-else-if="props.markers[date]?.emoji" class="life-event-marker">{{ props.markers[date]?.emoji }}</span>
        <span v-else-if="props.markers[date]?.hasEntries || props.markers[date]?.hasAttachments" class="life-entry-marker">•</span>
        <small v-if="(props.markers[date]?.count ?? 0) > 1">+{{ props.markers[date]!.count! - 1 }}</small>
        <DiaryAnimatedEmoji
          v-if="todoMarkers[date]"
          class="life-task-marker"
          :class="{ 'life-task-marker--completed-late': todoMarkers[date]?.state === 'completed-late' }"
          :data-todo-day-state="todoMarkers[date]?.state"
          :animated-src="todoMarkers[date]?.animatedSrc ?? null"
          :static-src="todoMarkers[date]!.staticSrc"
          :animate="todoMarkers[date]?.animate ?? false"
          :alt="todoMarkerAlt(todoMarkers[date]!.state)"
        />
      </span>
    </template>
  </SharedMonthCalendar>
</template>

<style scoped>
.life-marker {
  display: flex;
  min-width: 0;
  max-width: 100%;
  height: 21px;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 2px;
  font-size: 21px;
}

.life-marker img {
  width: 21px;
  height: 21px;
  object-fit: contain;
}

.life-marker .life-event-marker {
  flex: none;
  line-height: 1;
}

.life-marker .life-task-marker {
  width: 21px;
  height: 21px;
  flex: none;
}

.life-marker .life-task-marker--completed-late {
  filter: grayscale(1);
}

.life-marker small {
  font-size: 10px;
  opacity: .65;
}

.life-entry-marker {
  color: var(--accent);
  font-size: 22px;
  line-height: 1;
}

@media (max-width: 420px) {
  .life-marker { font-size: 18px; }
  .life-marker img { width: 18px; height: 18px; }
  .life-marker .life-task-marker { width: 18px; height: 18px; }
  .life-marker--with-task small { display: none; }
}
</style>
