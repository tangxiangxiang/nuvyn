<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { CalendarEvent, ListCheck, Notebook, LayoutBoard } from '@vicons/tabler'
import { RouterLink, useRouter } from 'vue-router'
import { dayDistance } from '../../shared/diaryLife'
import type { HomeRecentItem, HomeUpcomingItem } from '../../shared/homeActivity'
import { DiaryAccessContextKey } from '../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../composables/diary/useDiaryAccessSession'
import {
  requestDiaryEventSearchOpen, requestDiaryTaskSearchOpen,
} from '../composables/diary/useDiarySearchNavigation'
import { useI18n } from '../composables/useI18n'
import { useAuth } from '../composables/useAuth'
import { eventEmojiSource } from '../features/diary/eventEmoji'
import HomeBudgetExpenses from '../features/home/HomeBudgetExpenses.vue'
import HomeActivityCalendar from '../features/home/HomeActivityCalendar.vue'
import HomeCollections from '../features/projects/HomeCollections.vue'
import HomeCat from '../features/home/HomeCat.vue'
import { readHomeRecent } from '../features/home/recent'
import '../features/home/homePanels.css'
import { DiaryLifeApiError, diaryLifeApi } from '../lib/diary-life-api'

const diary = inject(DiaryAccessContextKey)
const router = useRouter()
const { t, locale } = useI18n()
const auth = useAuth()
const upcoming = shallowRef<HomeUpcomingItem[]>([])
const recent = shallowRef<HomeRecentItem[]>([])
const icons = { task: ListCheck, event: CalendarEvent, note: Notebook, board: LayoutBoard }
const today = ref(Temporal.Now.plainDateISO().toString())
const upcomingToday = ref(today.value)
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const upcomingLoading = ref(false)
const upcomingFailed = ref(false)
const upcomingReady = ref(false)
const recentLoading = ref(false)
const recentFailed = ref(false)
const diaryUnlocked = computed(() => diary?.session.isUnlocked.value === true)
const locked = computed(() => diary?.session.statusResolved.value && diary.session.state.value === 'LOCKED')
let upcomingRequest: AbortController | undefined
let upcomingTimer: number | undefined
let recentRequest: AbortController | undefined
let mounted = false

function clearDiary(): void {
  window.clearTimeout(upcomingTimer)
  upcomingTimer = undefined
  upcomingRequest?.abort()
  upcomingRequest = undefined
  upcoming.value = []
  upcomingReady.value = false
  upcomingLoading.value = false
  upcomingFailed.value = false
}

async function loadUpcoming(): Promise<void> {
  if (!mounted || !diaryUnlocked.value || auth.state.value !== 'authenticated' || upcomingRequest) return
  window.clearTimeout(upcomingTimer)
  const active = new AbortController()
  const epoch = diary?.session.epoch.value
  upcomingRequest = active
  upcomingLoading.value = true
  upcomingFailed.value = false
  const current = () => mounted && upcomingRequest === active && !active.signal.aborted
    && auth.state.value === 'authenticated' && diaryUnlocked.value && diary?.session.epoch.value === epoch
  try {
    const result = await diaryLifeApi.homeUpcoming(active.signal)
    if (current()) {
      upcomingToday.value = result.today
      upcoming.value = result.items
      upcomingReady.value = true
      if (Number.isFinite(result.refreshAfterMs) && result.refreshAfterMs > 0) {
        upcomingTimer = window.setTimeout(refreshUpcomingWhenVisible, result.refreshAfterMs)
      }
    }
  } catch (error) {
    if (current()) {
      upcoming.value = []
      upcomingReady.value = false
      upcomingFailed.value = !(error instanceof DiaryLifeApiError) || error.status !== 423
    }
  } finally {
    if (current()) {
      upcomingRequest = undefined
      upcomingLoading.value = false
    }
  }
}

function refreshUpcomingWhenVisible(): void {
  if (!document.hidden) void loadUpcoming()
}

async function loadRecent(): Promise<void> {
  if (!mounted || auth.state.value !== 'authenticated') return
  recentRequest?.abort()
  const active = new AbortController()
  recentRequest = active
  recentLoading.value = true
  recentFailed.value = false
  try {
    const items = await readHomeRecent(active.signal)
    if (!active.signal.aborted) recent.value = items
  } catch {
    if (!active.signal.aborted) recentFailed.value = true
  } finally {
    if (!active.signal.aborted) recentLoading.value = false
  }
}

const stopDiaryTeardown = subscribeDiaryTeardown(clearDiary)

watch([diaryUnlocked, () => diary?.session.epoch.value], ([unlocked]) => {
  clearDiary()
  if (unlocked) void loadUpcoming()
}, { flush: 'sync' })
watch(() => auth.state.value, (state) => {
  if (state === 'authenticated') { void loadUpcoming(); void loadRecent() }
  else {
    clearDiary()
    recentRequest?.abort()
    recent.value = []
  }
}, { flush: 'sync' })
onMounted(() => {
  mounted = true
  void loadUpcoming()
  void loadRecent()
  window.addEventListener('focus', refreshUpcomingWhenVisible)
  document.addEventListener('visibilitychange', refreshUpcomingWhenVisible)
})
onBeforeUnmount(() => {
  mounted = false
  recentRequest?.abort()
  clearDiary()
  window.removeEventListener('focus', refreshUpcomingWhenVisible)
  document.removeEventListener('visibilitychange', refreshUpcomingWhenVisible)
  stopDiaryTeardown()
})

function shortDate(date: string): string {
  return Temporal.PlainDate.from(date).toLocaleString(language.value, { month: 'short', day: 'numeric' })
}
function upcomingDateLabel(date: string): string {
  const year = date.slice(0, 4) === upcomingToday.value.slice(0, 4) ? undefined : 'numeric'
  return Temporal.PlainDate.from(date).toLocaleString(language.value, { month: '2-digit', day: '2-digit', year })
}
function upcomingOffsetLabel(date: string): string {
  const days = dayDistance(upcomingToday.value, date)
  return days === 0 ? t('home.today') : days === 1 ? t('home.upcoming_tomorrow') : t('home.upcoming_in_days', { days })
}
function recentTime(value: number): string {
  const date = Temporal.Instant.fromEpochMilliseconds(value).toZonedDateTimeISO(Temporal.Now.timeZoneId()).toPlainDate().toString()
  return date === today.value
    ? `${t('home.today')} ${new Intl.DateTimeFormat(language.value, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(value)}`
    : shortDate(date)
}
async function enterDiary(open: () => void): Promise<void> {
  if (!diaryUnlocked.value) return
  const epoch = diary?.session.epoch.value
  if (await router.push({ name: 'diary' }).catch(() => true)) return
  await nextTick()
  if (router.currentRoute.value.name === 'diary' && diaryUnlocked.value && diary?.session.epoch.value === epoch) open()
}

function openUpcoming(item: HomeUpcomingItem): void {
  void enterDiary(() => {
    if (item.kind === 'event') requestDiaryEventSearchOpen({ eventId: item.id, date: item.date, occurrenceDate: item.occurrenceDate })
    else if (item.occurrenceDate) requestDiaryTaskSearchOpen({ seriesId: item.id, date: item.date, occurrenceDate: item.occurrenceDate })
    else requestDiaryTaskSearchOpen({ taskId: item.id, date: item.date })
  })
}

function openActivityDate(date: string): void {
  void router.push({ name: 'diary', query: { date } })
}
</script>

<template>
  <article class="home-page" aria-labelledby="home-title">
    <header class="home-page-heading">
      <h1 id="home-title" class="sr-only">HOME</h1>
      <HomeCat />
    </header>

    <HomeCollections />
    <HomeActivityCalendar :today="today" @locate="openActivityDate" />

    <div class="home-overview">
      <section class="home-panel" aria-labelledby="home-upcoming-title">
        <header class="home-panel-heading">
          <h2 id="home-upcoming-title">
            {{ t('home.upcoming') }}<small v-if="locale === 'zh'" aria-hidden="true">UPCOMING</small>
          </h2>
        </header>
        <ul v-if="diaryUnlocked && upcoming.length" class="home-overview-list">
          <li v-for="item in upcoming" :key="`${item.kind}:${item.id}:${item.occurrenceDate ?? ''}`">
            <button class="home-overview-row" type="button" @click="openUpcoming(item)">
              <span class="home-overview-icon" aria-hidden="true">
                <img v-if="item.kind === 'event' && eventEmojiSource(item.emoji)" :src="eventEmojiSource(item.emoji)" alt="" width="16" height="16">
                <span v-else-if="item.kind === 'event' && item.emoji">{{ item.emoji }}</span>
                <NIcon v-else :component="icons[item.kind]" :size="16" />
              </span>
              <span class="home-overview-name">{{ item.title }}</span>
              <span class="home-upcoming-when">
                <time :datetime="item.date">{{ upcomingDateLabel(item.date) }}</time>
                <span>{{ upcomingOffsetLabel(item.date) }}</span>
              </span>
            </button>
          </li>
        </ul>
        <NButton v-else-if="locked" text size="small" @click="diary?.requestAccess()">{{ t('home.unlock_diary') }}</NButton>
        <p v-else-if="diaryUnlocked && upcomingLoading" class="home-state" role="status">{{ t('home.upcoming_loading') }}</p>
        <div v-else-if="diaryUnlocked && upcomingFailed" class="home-state home-upcoming-error">
          <span role="alert">{{ t('home.upcoming_failed') }}</span>
          <NButton text size="small" @click="loadUpcoming">{{ t('home.retry') }}</NButton>
        </div>
        <p v-else-if="diaryUnlocked && upcomingReady" class="home-state">{{ t('home.upcoming_empty') }}</p>
      </section>

      <section class="home-panel" aria-labelledby="home-recent-title">
        <header class="home-panel-heading">
          <h2 id="home-recent-title">
            {{ t('home.recent') }}<small v-if="locale === 'zh'" aria-hidden="true">RECENT</small>
          </h2>
        </header>
        <ul v-if="recent.length" class="home-overview-list">
          <li v-for="item in recent" :key="`${item.kind}:${item.id}`">
            <RouterLink
              class="home-overview-row"
              :to="item.kind === 'note' ? { name: 'note-editor', params: { noteId: item.id } } : { name: 'board-editor', params: { boardId: item.id } }"
            >
              <span class="home-overview-icon">
                <NIcon :component="icons[item.kind]" :size="16" aria-hidden="true" />
                <span class="sr-only">{{ t(`home.${item.kind}`) }}</span>
              </span>
              <span class="home-overview-name">{{ item.title }}</span>
              <time :datetime="new Date(item.openedAt).toISOString()">{{ recentTime(item.openedAt) }}</time>
            </RouterLink>
          </li>
        </ul>
        <p v-else-if="!recentLoading && !recentFailed" class="home-state">{{ t('home.recent_empty') }}</p>
        <NButton v-if="recentFailed" text size="small" @click="loadRecent">{{ t('home.retry') }}</NButton>
      </section>
    </div>

    <HomeBudgetExpenses />
  </article>
</template>

<style scoped>
.home-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--home-panel-gap);
  width: min(100%, 1320px);
  box-sizing: border-box;
  margin: 0 auto;
  padding: 20px clamp(18px, 2.5vw, 32px) 28px;
}
.home-page-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.home-overview-list { margin: 0; padding: 0; list-style: none; }
.home-overview-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  min-height: 32px;
  padding: 5px 4px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text);
  text-align: start;
  text-decoration: none;
  font: inherit;
  font-size: .85rem;
  cursor: pointer;
}
.home-overview-row:hover { background: var(--home-hover); color: var(--text-h); }
.home-overview-icon { display: inline-grid; place-items: center; flex: 0 0 20px; height: 20px; color: var(--text-muted); }
.home-overview-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-overview-row time { flex: none; color: var(--text-muted); font-size: .75rem; font-variant-numeric: tabular-nums; }
.home-upcoming-when { display: inline-flex; flex: none; gap: 10px; align-items: baseline; color: var(--text-muted); font-size: .75rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
.home-upcoming-error { display: flex; align-items: center; gap: 8px; }
.home-state { margin: 0; padding: 6px 4px; color: var(--text-muted); font-size: .81rem; }
</style>
