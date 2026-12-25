<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NModal } from 'naive-ui'
import { Notebook, LayoutBoard, Book, CalendarEvent, ListCheck, Wallet, ChevronLeft, ChevronRight } from '@vicons/tabler'
import { emptyHomeActivityCounts, homeActivityKinds, homeActivityTotal, type HomeActivityCounts, type HomeActivityDetail, type HomeActivityItem, type HomeActivityKind } from '../../../shared/homeActivity'
import { formatSolarLunarDate } from '../../../shared/lunarCalendar'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { requestDiaryEventSearchOpen, requestDiaryTaskSearchOpen, requestDiarySearchOpen } from '../../composables/diary/useDiarySearchNavigation'
import { requestActivityHistory } from '../../composables/vault/useActivityHistoryNavigation'
import { captureAuthSessionGeneration } from '../../lib/auth-session'
import { eventEmojiSource } from '../diary/eventEmoji'
import { todoStatusEmojiSource } from '../diary/deadlineReminderAssets'
import LedgerRecentTransactionRow from '../../components/ledger/LedgerRecentTransactionRow.vue'
import { homeActivityApi, HomeActivityChanged } from './activityApi'
import HomeActivityModuleCard from './HomeActivityModuleCard.vue'
import { allocateActivityModuleHeights } from './activityModuleLayout'

const props = defineProps<{ date: string | null; today: string }>()
const emit = defineEmits<{ close: []; date: [value: string]; counts: [date: string, counts: HomeActivityCounts]; changed: [] }>()
const { t, locale } = useI18n()
const router = useRouter()
const auth = useAuth()
const diary = inject(DiaryAccessContextKey)
const unlocked = computed(() => diary?.session.isUnlocked.value === true)
const accessResolved = computed(() => !diary || diary.session.statusResolved.value)
const icons = { note: Notebook, board: LayoutBoard, diary: Book, event: CalendarEvent, task: ListCheck, ledger: Wallet }
const publicKind = (kind: HomeActivityKind) => kind === 'note' || kind === 'board' || kind === 'ledger'
const result = shallowRef<HomeActivityDetail | null>(null)
const scroller = ref<HTMLElement>()
const summary = ref<HTMLElement>()
const loading = ref(false)
const failed = ref(false)
let request: AbortController | null = null
const counts = computed(() => result.value?.counts ?? emptyHomeActivityCounts())
const total = computed(() => homeActivityTotal(counts.value))
const dateObject = computed(() => props.date ? Temporal.PlainDate.from(props.date) : null)
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const dateMonth = computed(() => dateObject.value?.toLocaleString(language.value, { year: 'numeric', month: 'long' }))
const weekday = computed(() => dateObject.value?.toLocaleString(language.value, { weekday: 'long' }))
const lunarDate = computed(() => props.date ? formatSolarLunarDate(props.date) : null)
const sections = computed(() => homeActivityKinds.map(kind => ({ kind, items: result.value?.items.filter(item => item.kind === kind) ?? [] })).filter(section => section.items.length))
type NoteItem = Extract<HomeActivityItem, { kind: 'note' }>
function publicOnly(data: HomeActivityDetail): HomeActivityDetail {
  const counts = emptyHomeActivityCounts()
  for (const kind of homeActivityKinds) if (publicKind(kind)) counts[kind] = data.counts[kind]
  return { ...data, counts, items: data.items.filter(item => publicKind(item.kind)), cursor: null }
}
function resetScroll() {
  if (summary.value) summary.value.scrollTop = 0
  if (!scroller.value) return
  scroller.value.scrollTop = 0
  for (const viewport of scroller.value.querySelectorAll<HTMLElement>('.recap-module-scroll')) viewport.scrollTop = 0
}
// Measure in the list's layout coordinates, independent of scrolling and
// modal transforms. Positioned commit groups can introduce offset parents.
function recordBottom(row: HTMLElement, list: HTMLElement): number | null {
  let bottom = row.offsetHeight
  let current = row
  while (current !== list) {
    const parent = current.offsetParent
    if (!(parent instanceof HTMLElement) || !list.contains(parent)) return null
    bottom += current.offsetTop + parent.clientTop
    current = parent
  }
  return bottom
}
// The flex container supplies the available height, but CSS alone cannot
// balance different row heights and keep every initial row fully visible.
// Measure intrinsic lists and fixed card chrome, never on a scroll event.
function fitModules(root: HTMLElement): void {
  if (!root.clientHeight) return
  const children = Array.from(root.children) as HTMLElement[]
  const gap = parseFloat(getComputedStyle(root).rowGap) || 0
  let available = root.clientHeight - Math.max(0, children.length - 1) * gap
  const cards: HTMLElement[] = []
  const rowEnds: number[][] = []
  for (const card of children) {
    const viewport = card.querySelector<HTMLElement>('.recap-module-scroll')
    const list = card.querySelector<HTMLElement>('.recap-module-list')
    if (!viewport || !list) {
      available -= card.offsetHeight
      continue
    }
    // Ledger's card can grow beyond its complete-row viewport. Measure its
    // fixed chrome in card coordinates, excluding the flexible blank space.
    if (card.dataset.recapKind === 'ledger') {
      const style = getComputedStyle(card)
      available -= viewport.offsetTop + card.clientTop
        + parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth)
    } else {
      available -= card.offsetHeight - viewport.offsetHeight
    }
    cards.push(card)
    const rows: number[] = []
    for (const row of list.querySelectorAll<HTMLElement>('button, [role="button"]')) {
      const bottom = recordBottom(row, list)
      // If the list is not a valid ancestor in layout, show its natural
      // height rather than clipping rows using unrelated coordinates.
      if (bottom === null) { rows.length = 0; break }
      rows.push(bottom)
    }
    // The final record owns any trailing natural space, including group spacing.
    if (rows.length) rows[rows.length - 1] = list.offsetHeight
    else rows.push(list.offsetHeight)
    rowEnds.push(rows)
  }
  const heights = allocateActivityModuleHeights(rowEnds, available)
  cards.forEach((card, i) => {
    const value = heights[i] + 'px'
    if (card.style.getPropertyValue('--recap-content-height') !== value) {
      card.style.setProperty('--recap-content-height', value)
    }
  })
}
watch([scroller, sections, loading, failed, () => result.value?.cursor], ([root], _previous, cleanup) => {
  if (!root) return
  fitModules(root)
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(() => fitModules(root))
  observer.observe(root)
  for (const child of root.children) {
    const list = child.querySelector('.recap-module-list')
    const title = child.querySelector('h3')
    // Do not observe the assigned viewport/card height: it is the output.
    observer.observe(list ?? child)
    if (title) observer.observe(title)
  }
  cleanup(() => observer.disconnect())
}, { flush: 'post' })
function locateModule(kind: HomeActivityKind) {
  const viewport = scroller.value
  // Query the current cards so date changes and pagination never retain old targets.
  const card = viewport?.querySelector<HTMLElement>(`[data-recap-kind="${kind}"]`)
  if (!viewport || !card) return
  const top = viewport.getBoundingClientRect().top + viewport.clientTop
  const bounds = card.getBoundingClientRect()
  if (bounds.top >= top - 1 && bounds.bottom <= top + viewport.clientHeight + 1) return
  viewport.scrollTo({ top: viewport.scrollTop + bounds.top - top, behavior: 'instant' })
}
function abort() { request?.abort(); request = null; loading.value = false }
function clear(privateOnly = false) {
  abort()
  result.value = privateOnly && result.value ? publicOnly(result.value) : null
  failed.value = false
}
async function load(more = false): Promise<void> {
  if (!props.date || !accessResolved.value || auth.state.value !== 'authenticated') return
  if (more && (!result.value?.cursor || loading.value)) return
  abort()
  const date = props.date
  const access = unlocked.value
  const epoch = diary?.session.epoch.value
  const authEpoch = captureAuthSessionGeneration()
  const cursor = more ? result.value!.cursor : null
  const controller = new AbortController()
  request = controller
  loading.value = true
  failed.value = false
  const current = () => request === controller && !controller.signal.aborted && props.date === date
    && unlocked.value === access && diary?.session.epoch.value === epoch && captureAuthSessionGeneration() === authEpoch && auth.state.value === 'authenticated'
  try {
    const response = await homeActivityApi.day(date, cursor, controller.signal)
    if (!current()) return
    // Even a stale or incorrectly cached response cannot revive protected rows.
    const data = access ? response : { ...publicOnly(response), cursor: response.counts.diary || response.counts.event || response.counts.task ? null : response.cursor }
    result.value = more && result.value ? { ...data, items: [...result.value.items, ...data.items] } : data
    emit('counts', date, data.counts)
  } catch (error) {
    if (!current()) return
    // Only a continuation can restart. A failed first page goes to manual retry.
    if (cursor && error instanceof HomeActivityChanged) {
      result.value = null
      resetScroll()
      emit('changed')
      return load()
    }
    failed.value = true
  } finally {
    if (current()) loading.value = false
  }
}
const teardown = subscribeDiaryTeardown(({ reason }) => {
  clear(reason !== 'logout' && reason !== 'reset' && auth.state.value === 'authenticated')
})
watch([() => props.date, unlocked, accessResolved, () => diary?.session.epoch.value, () => auth.state.value], ([date], previous) => {
  const previousDate = previous?.[0]
  clear(date === previousDate && !!date && auth.state.value === 'authenticated' && !unlocked.value)
  if (date !== previousDate) void nextTick(resetScroll)
  void load()
}, { immediate: true })
onBeforeUnmount(() => { teardown(); clear() })
function changeDay(delta: number) {
  const date = dateObject.value?.add({ days: delta }).toString()
  if (date && date >= '0001-01-01' && date <= props.today) emit('date', date)
}
function time(at: number) {
  return new Intl.DateTimeFormat(language.value, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
}
async function openNote(note: NoteItem['notes'][number], commit: NoteItem) {
  const authEpoch = captureAuthSessionGeneration()
  emit('close')
  if (await router.push({ name: 'note-editor', params: { noteId: note.id } }).catch(() => true)) return
  if (auth.state.value !== 'authenticated' || captureAuthSessionGeneration() !== authEpoch) return
  requestActivityHistory(note.id, {
    documentPath: note.historicalPath, documentTitle: note.title, revisionId: commit.id,
    parentRevisionId: commit.parentId, revisionTime: commit.at, summary: commit.summary || t('home.activity_version'),
  })
}
async function openItem(item: HomeActivityItem) {
  if (item.kind === 'note') return
  if (item.kind === 'board') { emit('close'); void router.push({ name: 'board-editor', params: { boardId: item.id } }); return }
  if (item.kind === 'ledger') { emit('close'); void router.push({ name: 'ledger-transactions', query: { transactionId: item.id } }); return }
  if (!unlocked.value) return
  const epoch = diary?.session.epoch.value
  emit('close')
  if (await router.push({ name: 'diary' }).catch(() => true)) return
  await nextTick()
  if (router.currentRoute.value.name !== 'diary' || !unlocked.value || diary?.session.epoch.value !== epoch) return
  if (item.kind === 'diary') requestDiarySearchOpen({ date: item.id })
  else if (item.kind === 'event') requestDiaryEventSearchOpen({ eventId: item.id, date: item.occurrenceDate, occurrenceDate: item.occurrenceDate })
  else requestDiaryTaskSearchOpen(item.occurrenceDate ? { seriesId: item.id, occurrenceDate: item.occurrenceDate, date: item.targetDate } : { taskId: item.id, date: item.targetDate })
}
</script>

<template>
  <NModal :show="!!date" preset="card" class="daily-activity-modal" :style="{ width: 'min(860px, calc(100vw - 32px))', height: '600px', maxHeight: 'calc(100dvh - 48px)' }"
    :aria-label="t('home.activity_recap')" :bordered="false" @update:show="value => { if (!value) emit('close') }">
    <template #header><span class="activity-modal-title">{{ t('home.activity_recap') }}</span></template>
    <template #header-extra>
      <div class="day-nav">
        <NButton text size="small" :disabled="date === '0001-01-01'" :aria-label="t('home.activity_previous_day')" @click="changeDay(-1)"><NIcon :component="ChevronLeft" :size="17" /></NButton>
        <NButton text size="small" :disabled="!date || date >= today" :aria-label="t('home.activity_next_day')" @click="changeDay(1)"><NIcon :component="ChevronRight" :size="17" /></NButton>
      </div>
    </template>
    <div v-if="date" class="activity-dialog-grid" :aria-busy="loading">
      <!-- A new date gets its own scroll container, independent of pending wheel events. -->
      <aside :key="date" ref="summary" class="activity-summary">
        <div class="recap-month">{{ dateMonth }}</div>
        <div class="recap-date"><strong>{{ dateObject?.day }}</strong></div>
        <div class="recap-weekday">{{ weekday }}</div>
        <div v-if="lunarDate" class="recap-lunar" lang="zh-CN">{{ lunarDate }}</div>
        <div v-if="result" class="recap-total">{{ t(total === 1 ? 'home.activity_total_one' : 'home.activity_total', { count: total }) }}</div>
        <button v-for="kind in homeActivityKinds.filter(kind => counts[kind] > 0)" :key="kind" type="button" class="recap-category"
          :data-recap-target="kind" :disabled="!sections.some(section => section.kind === kind)" @click="locateModule(kind)">
          <NIcon :component="icons[kind]" :size="16" /><span>{{ t(`home.activity_${kind}`) }}</span><strong>{{ counts[kind] }}</strong>
        </button>
      </aside>
      <div ref="scroller" class="recap-details" tabindex="0" role="group" :aria-label="t('home.activity_recap')">
        <div v-if="!result && loading" class="recap-state">{{ t('auth.loading') }}</div>
        <div v-else-if="result && !total && !loading" class="recap-state">{{ t('home.activity_empty') }}</div>
        <HomeActivityModuleCard v-for="section in sections" :key="section.kind" :data-recap-kind="section.kind" :title="t(`home.activity_${section.kind}`)">
          <template v-if="section.kind === 'note'">
            <div v-for="commit in section.items.filter(item => item.kind === 'note')" :key="commit.id" class="recap-note">
              <button v-for="(note, index) in commit.notes" :key="note.id" type="button" class="recap-row" @click="openNote(note, commit)">
                <NIcon :component="Notebook" :size="16" /><span :title="note.title">{{ note.title }}</span>
                <small v-if="index === 0">{{ time(commit.at) }}</small>
              </button>
            </div>
          </template>
          <template v-else>
            <template v-for="item in section.items" :key="item.id + ':' + item.at + (item.kind === 'task' ? item.occurrenceDate ?? '' : '')">
              <LedgerRecentTransactionRow v-if="item.kind === 'ledger'" :transaction="item" :locale="language" time-only @activate="openItem(item)" />
              <button v-else type="button" class="recap-row" @click="openItem(item)">
                <img v-if="item.kind === 'event' && eventEmojiSource(item.emoji)" :src="eventEmojiSource(item.emoji)" alt="" width="16" height="16" />
                <img v-else-if="item.kind === 'task'" :src="todoStatusEmojiSource(true)" alt="" width="16" height="16" />
                <NIcon v-else :component="icons[item.kind]" :size="16" />
                <span v-if="item.kind === 'diary'" class="recap-preview">{{ item.preview || t('home.activity_diary') }}</span>
                <span v-else-if="item.kind !== 'note'" :title="item.title">{{ item.title }}</span>
                <small v-if="item.kind === 'board'">{{ time(item.at) }}</small>
              </button>
            </template>
          </template>
        </HomeActivityModuleCard>
        <NButton v-if="failed" class="recap-more" text size="small" @click="load()">{{ t('home.retry') }}</NButton>
        <NButton v-else-if="result?.cursor" class="recap-more" text size="small" :loading="loading" @click="load(true)">{{ t('home.activity_more') }}</NButton>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
/* NModal renders its Card in a teleport without the caller’s scope attribute. */
:global(.daily-activity-modal > .n-card-header) { flex: none; }
:global(.daily-activity-modal > .n-card-content) { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.activity-modal-title { display: flex; font-size: 1rem; }
.day-nav { display: flex; gap: 8px; }
.activity-dialog-grid { display: grid; flex: 1 1 auto; grid-template-columns: minmax(152px, 23%) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); gap: 24px; min-height: 0; }
.activity-summary { min-width: 0; min-height: 0; padding-right: 18px; border-right: 1px solid var(--border); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; }
.activity-summary::-webkit-scrollbar { display: none; }
.recap-month, .recap-weekday, .recap-lunar { font-size: .82rem; color: var(--text-muted); }
.recap-date { display: flex; align-items: center; margin: 3px 0; }
.recap-date strong { font-size: 2.8rem; line-height: 1.12; letter-spacing: -.035em; color: var(--text-h); font-variant-numeric: tabular-nums; }
.recap-total { font-size: .94rem; font-weight: 600; margin: 18px 0 12px; }
.recap-category { box-sizing: border-box; width: 100%; border: 0; padding: 0; background: transparent; border-radius: 5px; text-align: left; font: inherit; display: grid; grid-template-columns: 16px minmax(0,1fr) auto; align-items: center; gap: 9px; min-height: 31px; font-size: .8rem; color: var(--text-muted); }
.recap-category:not(:disabled) { cursor: pointer; }
.recap-category:not(:disabled):hover { background: var(--bg-soft); }
.recap-category:focus-visible { outline-offset: -2px; }
.recap-category > span { white-space: nowrap; }
.recap-category strong { font-variant-numeric: tabular-nums; font-weight: 550; color: var(--text-h); }
.recap-details { min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; padding-right: 4px; display: flex; flex-direction: column; gap: 12px; }
.recap-details > :deep(.recap-section) { flex: none; }
/* Fill leftover card space without clipping or stretching transaction rows.
   Keep the allocated inner viewport and allow outer scrolling on short screens. */
.recap-details > :deep(.recap-section[data-recap-kind="ledger"]) { position: relative; flex: 1 0 auto; min-height: 0; }
.recap-more { flex: none; align-self: flex-start; }
.recap-details::-webkit-scrollbar { display: none; }
.recap-row { box-sizing: border-box; width: 100%; border: 0; background: transparent; color: var(--text); display: flex; align-items: center; gap: 10px; text-align: left; padding: 6px 4px; min-height: 32px; border-radius: 5px; cursor: pointer; font: inherit; font-size: .86rem; }
button.recap-row:hover { background: var(--bg-soft); }
.recap-row:focus-visible { outline-offset: -2px; }
.recap-row > :is(img, .n-icon) { flex: 0 0 16px; width: 16px; height: 16px; color: var(--text-muted); }
.recap-row > span:not(.n-icon) { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recap-row small { flex: 0 0 auto; color: var(--text-muted); font-size: .73rem; font-variant-numeric: tabular-nums; }
.recap-note + .recap-note { margin-top: 8px; }
.recap-row > span.recap-preview { white-space: pre-wrap; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.recap-state { color: var(--text-muted); font-size: .8rem; padding: 12px 4px; }
@media (max-width: 750px) { .activity-dialog-grid { gap: 16px; } .activity-summary { padding-right: 12px; } }
</style>
