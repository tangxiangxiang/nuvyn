<script setup lang="ts">
import { Temporal } from '@js-temporal/polyfill'
import { computed, inject, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NModal } from 'naive-ui'
import { Notebook, LayoutBoard, Book, CalendarEvent, ListCheck, Wallet, GitCommit, ChevronLeft, ChevronRight } from '@vicons/tabler'
import { emptyHomeActivityCounts, homeActivityKinds, homeActivityTotal, type HomeActivityCounts, type HomeActivityDetail, type HomeActivityItem, type HomeActivityKind } from '../../../shared/homeActivity'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import { DiaryAccessContextKey } from '../../composables/diary/diaryAccessContext'
import { subscribeDiaryTeardown } from '../../composables/diary/useDiaryAccessSession'
import { requestDiaryEventSearchOpen, requestDiaryTaskSearchOpen, requestDiarySearchOpen } from '../../composables/diary/useDiarySearchNavigation'
import { requestActivityHistory } from '../../composables/vault/useActivityHistoryNavigation'
import { captureAuthSessionGeneration } from '../../lib/auth-session'
import { eventEmojiSource } from '../diary/eventEmoji'
import { todoStatusEmojiSource } from '../diary/deadlineReminderAssets'
import { formatLedgerMoney } from '../ledger/money'
import { transactionTypeIcon } from '../ledger/transactionTypeIcon'
import { homeActivityApi } from './activityApi'
import { activityLevel } from './activityCalendar'

const props = defineProps<{ date: string | null; today: string }>()
const emit = defineEmits<{ close: []; date: [value: string]; counts: [date: string, counts: HomeActivityCounts] }>()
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
const loading = ref(false)
const failed = ref(false)
let request: AbortController | null = null
const counts = computed(() => result.value?.counts ?? emptyHomeActivityCounts())
const total = computed(() => homeActivityTotal(counts.value))
const dateObject = computed(() => props.date ? Temporal.PlainDate.from(props.date) : null)
const language = computed(() => locale.value === 'zh' ? 'zh-CN' : 'en')
const dateMonth = computed(() => dateObject.value?.toLocaleString(language.value, { year: 'numeric', month: 'long' }))
const weekday = computed(() => dateObject.value?.toLocaleString(language.value, { weekday: 'long' }))
const sections = computed(() => homeActivityKinds.map(kind => ({ kind, items: result.value?.items.filter(item => item.kind === kind) ?? [] })).filter(section => section.items.length))
type NoteItem = Extract<HomeActivityItem, { kind: 'note' }>
function noteGroups(items: HomeActivityItem[]) {
  const groups = new Map<string, { note: NoteItem['notes'][number]; commits: NoteItem[] }>()
  for (const item of items) {
    if (item.kind !== 'note' || !item.notes[0]) continue
    const note = item.notes[0]
    const group = groups.get(note.id) ?? { note, commits: [] }
    group.commits.push(item)
    groups.set(note.id, group)
  }
  return [...groups.values()]
}
function publicOnly(data: HomeActivityDetail): HomeActivityDetail {
  const counts = emptyHomeActivityCounts()
  for (const kind of homeActivityKinds) if (publicKind(kind)) counts[kind] = data.counts[kind]
  return { ...data, counts, items: data.items.filter(item => publicKind(item.kind)), cursor: null }
}
function abort() { request?.abort(); request = null; loading.value = false }
function clear(privateOnly = false) {
  abort()
  result.value = privateOnly && result.value ? publicOnly(result.value) : null
  failed.value = false
}
async function load(more = false) {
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
  } catch {
    if (current()) failed.value = true
  } finally {
    if (current()) loading.value = false
  }
}
const teardown = subscribeDiaryTeardown(({ reason }) => {
  clear(reason === 'lock' || reason === 'capability-expired' || reason === 'capability-replaced')
})
watch([() => props.date, unlocked, accessResolved, () => diary?.session.epoch.value, () => auth.state.value], ([date], previous) => {
  const previousDate = previous?.[0]
  clear(date === previousDate && !!date && auth.state.value === 'authenticated' && !unlocked.value)
  if (date !== previousDate) void nextTick(() => { if (scroller.value) scroller.value.scrollTop = 0 })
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
function ledgerType(item: Extract<HomeActivityItem, { kind: 'ledger' }>) {
  return item.type === 'transfer' ? item.transferKind ?? 'general' : item.type
}
function ledgerAmount(item: Extract<HomeActivityItem, { kind: 'ledger' }>) {
  const amount = formatLedgerMoney(item.type === 'transfer' ? item.amountMinor : Math.abs(item.amountMinor), item.currency, language.value)
  return (item.type === 'income' ? '+' : item.type === 'expense' ? '−' : '') + amount
}
async function openNote(note: NoteItem['notes'][number], commit?: NoteItem) {
  emit('close')
  if (await router.push({ name: 'note-editor', params: { noteId: note.id } }).catch(() => true)) return
  if (commit && auth.state.value === 'authenticated') requestActivityHistory(note.id, {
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
  <NModal :show="!!date" preset="card" class="daily-activity-modal" :style="{ width: 'min(860px, calc(100vw - 32px))' }"
    :aria-label="t('home.activity_recap')" :bordered="false" @update:show="value => { if (!value) emit('close') }">
    <template #header><span class="activity-modal-title">{{ t('home.activity_recap') }} <small v-if="locale === 'zh'">ACTIVITY</small></span></template>
    <template #header-extra>
      <div class="day-nav">
        <NButton text size="small" :disabled="date === '0001-01-01'" :aria-label="t('home.activity_previous_day')" @click="changeDay(-1)"><NIcon :component="ChevronLeft" :size="17" /></NButton>
        <NButton text size="small" :disabled="!date || date >= today" :aria-label="t('home.activity_next_day')" @click="changeDay(1)"><NIcon :component="ChevronRight" :size="17" /></NButton>
      </div>
    </template>
    <div v-if="date" class="activity-dialog-grid" :aria-busy="loading">
      <aside class="activity-summary">
        <div class="recap-month">{{ dateMonth }}</div>
        <div class="recap-date"><strong>{{ dateObject?.day }}</strong><span class="recap-swatch" :data-level="activityLevel(total)" /></div>
        <div class="recap-weekday">{{ weekday }}</div>
        <div v-if="result" class="recap-total">{{ t(total === 1 ? 'home.activity_total_one' : 'home.activity_total', { count: total }) }}</div>
        <div v-for="kind in homeActivityKinds.filter(kind => counts[kind] > 0)" :key="kind" class="recap-category">
          <NIcon :component="icons[kind]" :size="16" /><span>{{ t(`home.activity_${kind}`) }}</span><strong>{{ counts[kind] }}</strong>
        </div>
      </aside>
      <div ref="scroller" class="recap-details">
        <div v-if="!result && loading" class="recap-state">{{ t('auth.loading') }}</div>
        <div v-else-if="result && !total && !loading" class="recap-state">{{ t('home.activity_empty') }}</div>
        <section v-for="section in sections" :key="section.kind" class="recap-section">
          <h3>{{ t(`home.activity_${section.kind}`) }}</h3>
          <template v-if="section.kind === 'note'">
            <div v-for="group in noteGroups(section.items)" :key="group.note.id" class="recap-note">
              <button type="button" class="recap-row recap-note-heading" @click="openNote(group.note)"><NIcon :component="Notebook" :size="16" /><span :title="group.note.title">{{ group.note.title }}</span></button>
              <div v-for="commit in group.commits" :key="commit.id">
                <button type="button" class="recap-row recap-commit" @click="openNote(commit.notes[0]!, commit)"><NIcon :component="GitCommit" :size="15" /><span :title="commit.summary">{{ commit.summary || t('home.activity_version') }}</span><small>{{ time(commit.at) }}</small></button>
                <button v-for="note in commit.notes.slice(1)" :key="note.id" type="button" class="recap-row recap-commit secondary-note" @click="openNote(note, commit)"><NIcon :component="Notebook" :size="14" /><span :title="note.title">{{ note.title }}</span></button>
              </div>
            </div>
          </template>
          <template v-else>
            <button v-for="item in section.items" :key="item.id + ':' + item.at + (item.kind === 'task' ? item.occurrenceDate ?? '' : '')" type="button" class="recap-row" @click="openItem(item)">
              <img v-if="item.kind === 'event' && eventEmojiSource(item.emoji)" :src="eventEmojiSource(item.emoji)" alt="" width="16" height="16" />
              <img v-else-if="item.kind === 'task'" :src="todoStatusEmojiSource(true)" alt="" width="16" height="16" />
              <NIcon v-else :component="item.kind === 'ledger' ? transactionTypeIcon(ledgerType(item)) : icons[item.kind]" :size="16" />
              <span v-if="item.kind === 'diary'" class="recap-preview">{{ item.preview || t('home.activity_diary') }}</span>
              <span v-else-if="item.kind === 'ledger'" class="ledger-record"><span :title="item.title">{{ item.title || t(`home.activity_${ledgerType(item)}`) }}</span><small :title="item.account">{{ item.account }}</small></span>
              <span v-else-if="item.kind !== 'note'" :title="item.title">{{ item.title }}</span>
              <small v-if="item.kind === 'board'">{{ time(item.at) }}</small>
              <strong v-if="item.kind === 'ledger'" class="recap-money" :data-type="ledgerType(item)">{{ ledgerAmount(item) }}</strong>
            </button>
          </template>
        </section>
        <NButton v-if="failed" text size="small" @click="load()">{{ t('home.retry') }}</NButton>
        <NButton v-else-if="result?.cursor" text size="small" :loading="loading" @click="load(true)">{{ t('home.activity_more') }}</NButton>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.activity-modal-title { display: flex; align-items: baseline; gap: 9px; font-size: 1rem; }
.activity-modal-title small { color: var(--text-muted); font-size: .66rem; letter-spacing: .09em; }
.day-nav { display: flex; gap: 8px; }
.activity-dialog-grid { display: grid; grid-template-columns: minmax(135px, 28%) minmax(0, 1fr); gap: 24px; max-height: min(68dvh, 600px); min-height: 180px; }
.activity-summary { min-width: 0; padding-right: 18px; border-right: 1px solid var(--border); overflow: auto; scrollbar-width: none; }
.recap-month, .recap-weekday { font-size: .82rem; color: var(--text-muted); }
.recap-date { display: flex; align-items: center; gap: 12px; margin: 3px 0; }
.recap-date strong { font-size: 2.8rem; line-height: 1.12; letter-spacing: -.035em; color: var(--text-h); font-variant-numeric: tabular-nums; }
.recap-swatch { width: 12px; height: 12px; border-radius: 3px; background: color-mix(in srgb, var(--text) 16%, var(--bg)); }
.recap-swatch[data-level='1'] { background: color-mix(in srgb, var(--ledger-income) 32%, var(--bg)); }
.recap-swatch[data-level='2'] { background: color-mix(in srgb, var(--ledger-income) 53%, var(--bg)); }
.recap-swatch[data-level='3'] { background: color-mix(in srgb, var(--ledger-income) 74%, var(--bg)); }
.recap-swatch[data-level='4'] { background: color-mix(in srgb, var(--ledger-income) 94%, var(--bg)); }
.recap-total { font-size: .94rem; font-weight: 600; margin: 18px 0 12px; }
.recap-category { display: grid; grid-template-columns: 16px minmax(0,1fr) auto; align-items: center; gap: 9px; min-height: 31px; font-size: .8rem; color: var(--text-muted); }
.recap-category strong { font-variant-numeric: tabular-nums; font-weight: 550; color: var(--text-h); }
.recap-details { min-width: 0; overflow: auto; scrollbar-width: none; padding-right: 4px; }
.recap-details::-webkit-scrollbar, .activity-summary::-webkit-scrollbar { display: none; }
.recap-section + .recap-section { margin-top: 15px; }
.recap-section h3 { margin: 0 0 5px; font-size: .71rem; letter-spacing: .04em; font-weight: 600; color: var(--text-muted); text-transform: uppercase; }
.recap-row { width: 100%; border: 0; background: transparent; color: var(--text); display: flex; align-items: center; gap: 10px; text-align: left; padding: 6px 4px; min-height: 32px; border-radius: 5px; cursor: pointer; font: inherit; font-size: .86rem; }
.recap-row:hover { background: var(--bg-soft); }
.recap-row > :is(img, .n-icon) { flex-shrink: 0; color: var(--text-muted); }
.recap-row > span:not(.n-icon) { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recap-row small { flex: 0 0 auto; color: var(--text-muted); font-size: .73rem; font-variant-numeric: tabular-nums; }
.recap-note-heading { font-weight: 570; }
.recap-note + .recap-note { margin-top: 5px; }
.recap-commit { padding-left: 28px; }
.secondary-note { padding-left: 48px; font-size: .76rem; color: var(--text-muted); }
.recap-row > span.recap-preview { white-space: pre-wrap; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.ledger-record { display: grid; gap: 1px; }
.ledger-record > :is(span,small) { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.recap-money { flex-shrink: 0; font-variant-numeric: tabular-nums; font-weight: 550; font-size: .85rem; color: var(--ledger-transfer); }
.recap-money[data-type='income'] { color: var(--ledger-income); }
.recap-money[data-type='expense'] { color: var(--ledger-expense); }
.recap-money[data-type='repayment'] { color: var(--ledger-repayment); }
.recap-state { color: var(--text-muted); font-size: .8rem; padding: 12px 4px; }
@media (max-width: 750px) { .activity-dialog-grid { gap: 16px; } .activity-summary { padding-right: 12px; } }
</style>
