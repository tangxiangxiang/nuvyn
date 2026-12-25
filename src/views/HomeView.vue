<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NTooltip } from 'naive-ui'
import { useMediaQuery } from '@vueuse/core'
import { workspacePhoneRouteQuery } from '../lib/workspace'
import { CalendarEvent, Notebook, LayoutBoard, PlaylistAdd } from '@vicons/tabler'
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
import { todoStatusEmojiSource } from '../features/diary/deadlineReminderAssets'
import HomeBudgetExpenses from '../features/home/HomeBudgetExpenses.vue'
import HomeActivityCalendar from '../features/home/HomeActivityCalendar.vue'
import HomeProjects from '../features/projects/HomeProjects.vue'
import HomeCat from '../features/home/HomeCat.vue'
import { readHomeRecent } from '../features/home/recent'
import '../features/home/homePanels.css'
import { DiaryLifeApiError, diaryLifeApi } from '../lib/diary-life-api'

const diary = inject(DiaryAccessContextKey)
const router = useRouter()
const phoneHome = useMediaQuery(workspacePhoneRouteQuery)
const { t, locale } = useI18n()
const auth = useAuth()
const upcoming = shallowRef<HomeUpcomingItem[]>([])
const recent = shallowRef<HomeRecentItem[]>([])
const icons = { event: CalendarEvent, note: Notebook, board: LayoutBoard }
const today = ref(Temporal.Now.plainDateISO().toString())
const upcomingToday = ref(today.value)
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const upcomingLoading = ref(false)
const upcomingPaging = ref(false)
const upcomingMoreFailed = ref(false)
const upcomingHasMore = ref(false)
const upcomingScroll = ref<HTMLUListElement>()
let upcomingCursor: string | null = null
let upcomingRefreshQueued = false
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
let dateTimer: number | undefined

function clearDiary(): void {
  window.clearTimeout(upcomingTimer)
  upcomingTimer = undefined
  upcomingRequest?.abort()
  upcomingRequest = undefined
  upcoming.value = []
  upcomingReady.value = false
  upcomingCursor = null
  upcomingHasMore.value = upcomingPaging.value = upcomingMoreFailed.value = false
  upcomingRefreshQueued = false
  if (upcomingScroll.value) upcomingScroll.value.scrollTop = 0
  upcomingLoading.value = false
  upcomingFailed.value = false
}

async function loadUpcoming(mode: 'refresh' | 'more' = 'refresh'): Promise<void> {
  if (!mounted || !diaryUnlocked.value || auth.state.value !== 'authenticated') return
  if (upcomingRequest) {
    if (mode === 'refresh' && upcomingPaging.value) upcomingRefreshQueued = true
    return
  }
  const cursor = upcomingCursor
  const more = mode === 'more'
  if (more && (upcomingFailed.value || !upcomingHasMore.value || !cursor)) return
  const active = upcomingRequest = new AbortController()
  const epoch = diary?.session.epoch.value
  upcomingPaging.value = more
  upcomingLoading.value = true
  if (more) upcomingMoreFailed.value = false
  const current = () => mounted && upcomingRequest === active && !active.signal.aborted
    && auth.state.value === 'authenticated' && diaryUnlocked.value && diary?.session.epoch.value === epoch
  let reset = false
  try {
    let result
    try {
      result = await diaryLifeApi.homeUpcoming(active.signal, cursor ?? undefined, !more)
    } catch (error) {
      if (!current() || !(error instanceof DiaryLifeApiError) || error.code !== 'home-upcoming-changed') throw error
      // Retry exactly once, without the old cursor. Never append to a stale list.
      reset = true
      result = await diaryLifeApi.homeUpcoming(active.signal)
    }
    if (!current()) return
    if (!cursor || reset) {
      if (upcomingToday.value !== result.today && upcomingScroll.value) upcomingScroll.value.scrollTop = 0
      upcoming.value = result.items
    } else if (more) {
      upcoming.value = [...upcoming.value, ...result.items]
    }
    upcomingFailed.value = upcomingMoreFailed.value = false
    upcomingToday.value = result.today
    upcomingCursor = result.cursor
    upcomingHasMore.value = result.hasMore
    upcomingReady.value = true
    window.clearTimeout(upcomingTimer)
    upcomingTimer = window.setTimeout(refreshUpcomingWhenVisible, result.refreshAfterMs)
  } catch (error) {
    if (!current()) return
    if (error instanceof DiaryLifeApiError && error.status === 423) clearDiary()
    else if (more && !reset) upcomingMoreFailed.value = true
    else {
      // An invalidated prefix cannot be retained; an ordinary network failure
      // may retain the last good list, but it must be visibly marked as stale.
      if (!upcoming.value.length || reset) {
        upcoming.value = []
        upcomingCursor = null
        upcomingHasMore.value = upcomingReady.value = false
      }
      upcomingFailed.value = true
      upcomingMoreFailed.value = false
      // A failed timer refresh has consumed its normal schedule. Retry at a
      // low frequency while visible, using the same access/lifecycle guards.
      window.clearTimeout(upcomingTimer)
      upcomingTimer = window.setTimeout(refreshUpcomingWhenVisible, 60_000)
    }
  } finally {
    if (current()) {
      upcomingRequest = undefined
      upcomingPaging.value = upcomingLoading.value = false
      if (upcomingRefreshQueued) {
        upcomingRefreshQueued = false
        refreshUpcomingWhenVisible()
      }
    }
  }
}

function refreshUpcomingWhenVisible(): void {
  if (!document.hidden) void loadUpcoming()
}

// Wake at the next local midnight; a bounded, inexpensive clock check also
// catches wall-clock/time-zone changes while the page remains in the foreground.
function syncDate(): void {
  window.clearTimeout(dateTimer)
  if (!mounted || phoneHome.value || document.hidden) return
  const now = Temporal.Now.zonedDateTimeISO()
  today.value = now.toPlainDate().toString()
  const midnight = now.add({ days: 1 }).startOfDay()
  dateTimer = window.setTimeout(syncDate, Math.min(60_000, midnight.epochMilliseconds - now.epochMilliseconds))
}

function onResume(): void {
  syncDate()
  refreshUpcomingWhenVisible()
}

async function loadRecent(): Promise<void> {
  if (!mounted || phoneHome.value || auth.state.value !== 'authenticated') return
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

watch(phoneHome, (phone) => {
  if (phone) {
    recentRequest?.abort()
    recentRequest = undefined
    recent.value = []
    recentLoading.value = recentFailed.value = false
    window.clearTimeout(dateTimer)
  } else {
    syncDate()
    void loadRecent()
  }
}, { flush: 'sync' })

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
  syncDate()
  window.addEventListener('focus', onResume)
  document.addEventListener('visibilitychange', onResume)
})
onBeforeUnmount(() => {
  mounted = false
  recentRequest?.abort()
  clearDiary()
  window.clearTimeout(dateTimer)
  window.removeEventListener('focus', onResume)
  document.removeEventListener('visibilitychange', onResume)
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

</script>

<template>
  <article class="home-page" :lang="locale" aria-labelledby="home-title">
    <h1 id="home-title" class="sr-only">HOME</h1>
    <header v-if="!phoneHome" class="home-page-heading">
      <HomeCat />
    </header>

    <HomeProjects v-if="!phoneHome" />
    <HomeActivityCalendar v-if="!phoneHome" :today="today" />

    <div class="home-overview">
      <section class="home-panel" aria-labelledby="home-upcoming-title">
        <header class="home-panel-heading">
          <h2 id="home-upcoming-title">
            {{ t('home.upcoming') }}
          </h2>
          <div v-if="diaryUnlocked && upcomingFailed && upcoming.length" class="home-upcoming-error home-upcoming-stale">
            <span role="alert">{{ t('home.upcoming_stale') }}</span>
            <NButton text size="small" :loading="upcomingLoading" :disabled="upcomingLoading" @click="loadUpcoming()">{{ t('home.retry') }}</NButton>
          </div>
          <NTooltip v-else-if="diaryUnlocked && upcomingHasMore">
            <template #trigger>
              <NButton class="home-upcoming-more" text size="small" :loading="upcomingPaging"
                :aria-disabled="upcomingLoading" :aria-label="t('home.upcoming_more')"
                aria-controls="home-upcoming-list" @click="loadUpcoming('more')">
                <template #icon><NIcon :component="PlaylistAdd" aria-hidden="true" /></template>
              </NButton>
            </template>
            {{ t(upcomingMoreFailed ? 'home.upcoming_more_failed' : 'home.upcoming_more') }}
          </NTooltip>
        </header>
        <span v-if="diaryUnlocked && upcomingMoreFailed" class="sr-only" role="alert">{{ t('home.upcoming_more_failed') }}</span>
        <ul v-if="diaryUnlocked && upcoming.length" id="home-upcoming-list" ref="upcomingScroll"
          class="home-overview-list home-upcoming-scroll" :tabindex="upcoming.length > 5 ? 0 : undefined"
          :aria-busy="upcomingPaging" aria-labelledby="home-upcoming-title">
          <li v-for="item in upcoming" :key="`${item.kind}:${item.id}:${item.occurrenceDate ?? ''}`">
            <button class="home-overview-row" type="button" @click="openUpcoming(item)">
              <span class="home-overview-icon" aria-hidden="true">
                <img v-if="item.kind === 'task'" :src="todoStatusEmojiSource(false)" alt="" width="16" height="16">
                <img v-else-if="eventEmojiSource(item.emoji)" :src="eventEmojiSource(item.emoji)" alt="" width="16" height="16">
                <span v-else-if="item.emoji">{{ item.emoji }}</span>
                <NIcon v-else :component="icons.event" :size="16" />
              </span>
              <span class="home-overview-name">{{ item.title }}</span>
              <time :datetime="item.date">{{ upcomingDateLabel(item.date) }}</time>
              <span class="home-upcoming-offset">{{ upcomingOffsetLabel(item.date) }}</span>
            </button>
          </li>
        </ul>
        <NButton v-else-if="locked" text size="small" @click="diary?.requestAccess()">{{ t('home.unlock_diary') }}</NButton>
        <p v-else-if="diaryUnlocked && upcomingLoading" class="home-state" role="status">{{ t('home.upcoming_loading') }}</p>
        <div v-else-if="diaryUnlocked && upcomingFailed" class="home-state home-upcoming-error">
          <span role="alert">{{ t('home.upcoming_failed') }}</span>
          <NButton text size="small" @click="loadUpcoming()">{{ t('home.retry') }}</NButton>
        </div>
        <p v-else-if="diaryUnlocked && upcomingReady" class="home-state">{{ t('home.upcoming_empty') }}</p>
      </section>

      <section v-if="!phoneHome" class="home-panel" aria-labelledby="home-recent-title">
        <header class="home-panel-heading">
          <h2 id="home-recent-title">
            {{ t('home.recent') }}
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
  padding: 10px clamp(18px, 2.5vw, 32px) 28px;
}
.home-page-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.home-overview { --home-overview-row-size: 32px; }
.home-overview-list { margin: 0; padding: 0; list-style: none; }
.home-overview-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  min-height: var(--home-overview-row-size);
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
.home-overview-icon { display: inline-grid; place-items: center; flex: none; inline-size: 20px; block-size: 20px; color: var(--text-muted); }
.home-overview-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-overview-row time, .home-upcoming-offset {
  flex: none;
  color: var(--text-muted);
  font-size: .75rem;
  font-variant-numeric: tabular-nums;
  text-align: end;
  white-space: nowrap;
}
/* Share the date and offset columns without measuring text in JavaScript.
   Reserve room for typical longer offsets so paging does not nudge dates. */
.home-upcoming-scroll {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) max-content minmax(5rem, max-content);
  column-gap: 10px;
  padding-inline: 4px;
  max-block-size: calc(5 * var(--home-overview-row-size));
  overflow: auto;
  scrollbar-width: none;
}
.home-upcoming-scroll:lang(zh) { grid-template-columns: 20px minmax(0, 1fr) max-content minmax(3.5rem, max-content); }
.home-upcoming-scroll > li, .home-upcoming-scroll .home-overview-row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  min-inline-size: 0;
}
.home-upcoming-scroll .home-overview-row { padding-inline: 0; }
.home-upcoming-scroll::-webkit-scrollbar { display: none; }
.home-upcoming-scroll:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.home-upcoming-more { inline-size: 28px; block-size: 28px; color: var(--text-muted); }
.home-upcoming-error { display: flex; align-items: center; gap: 8px; }
.home-upcoming-stale { color: var(--text-muted); font-size: .75rem; }
.home-state { margin: 0; padding: 6px 4px; color: var(--text-muted); font-size: .81rem; }
@media (min-width: 2px) and (max-width: 600px) {
  .home-page {
    padding: 12px 14px 16px;
    min-block-size: calc(100dvh - var(--navbar-h, 36px) - 1px);
    grid-template-rows: minmax(auto, 1fr) auto minmax(auto, 1fr);
  }
  .home-overview { --home-overview-row-size: 36px; }
  [aria-labelledby="home-upcoming-title"] { min-block-size: 250px; }
  .home-upcoming-scroll {
    max-block-size: calc(5 * var(--home-overview-row-size) + 4px);
    overflow-y: auto;
    padding-inline: 0;
    column-gap: 8px;
  }
  .home-upcoming-scroll > li + li { border-top: 1px solid var(--border); }
  .home-overview-row { font-size: .875rem; }
}
</style>
