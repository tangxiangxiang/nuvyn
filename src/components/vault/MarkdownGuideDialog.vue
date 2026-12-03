<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { NIcon, NInput, NModal } from 'naive-ui'
import { Book, ChevronDown, ChevronRight, Maximize, Minimize, Search, X } from '@vicons/tabler'
import { useMediaQuery } from '@vueuse/core'
import { useI18n } from '../../composables/useI18n'
import { useMarkdownRender } from '../../composables/vault/useMarkdownRender'
import {
  getMarkdownGuideCategories,
  getMarkdownGuideReference,
  searchMarkdownGuide,
  type MarkdownGuideCategory,
  type MarkdownGuideEntry,
} from '../../lib/markdownGuide'
import MarkdownGuideExample from './MarkdownGuideExample.vue'
import RenderedMarkdown from './RenderedMarkdown.vue'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: [] }>()
const { locale, t } = useI18n()
const titleId = useId()
const entryTitleId = useId()
const navigationId = useId()
const isCompact = useMediaQuery('(max-width: 720px)')
const isSplit = useMediaQuery('(min-width: 1040px)')
const isMobileViewport = useMediaQuery('(max-width: 640px)')
const query = ref('')
const expandedCategoryId = ref<string | null>('basics')
const activeEntryId = ref('basic-blocks')
const pane = ref<'source' | 'preview'>('preview')
const browsingTopics = ref(false)
const isMaximized = ref(false)
const browseTrigger = ref<HTMLButtonElement | null>(null)
const articleScroll = ref<HTMLElement | null>(null)

const guideLocale = computed(() => locale.value === 'en' ? 'en' : 'zh')
const categories = computed(() => getMarkdownGuideCategories(guideLocale.value))
const entries = computed(() => categories.value.flatMap(category => category.entries))
const activeEntry = computed(() => entries.value.find(entry => entry.id === activeEntryId.value) ?? entries.value[0]!)
const categoryTitles = computed(() => new Map(categories.value.map(category => [category.id, category.title])))
const filteredEntries = computed(() => searchMarkdownGuide(categories.value, query.value))
const reference = computed(() => getMarkdownGuideReference(activeEntry.value, guideLocale.value))
const hasPreview = computed(() => activeEntry.value.examples.some((example) => example.preview !== false))
const { html: usageHtml } = useMarkdownRender(() => props.show ? activeEntry.value.usage : '')

function selectEntry(entry: MarkdownGuideEntry): void {
  expandedCategoryId.value = entry.category
  activeEntryId.value = entry.id
  if (isCompact.value) {
    browsingTopics.value = false
    query.value = ''
    void nextTick(() => browseTrigger.value?.focus({ preventScroll: true }))
  }
}

function toggleCategory(category: MarkdownGuideCategory): void {
  if (expandedCategoryId.value === category.id) {
    expandedCategoryId.value = null
    return
  }
  expandedCategoryId.value = category.id
  if (!isCompact.value && activeEntry.value.category !== category.id && category.entries[0]) {
    selectEntry(category.entries[0])
  }
}

function onExampleLink(event: MouseEvent): void {
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a') : null
  if (!link) return
  event.preventDefault()
  event.stopPropagation()

  if (event.type !== 'click' || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  const scroll = articleScroll.value
  const preview = link.closest('.markdown-guide-preview')
  const href = link.getAttribute('href')
  if (!scroll || !preview || !href?.startsWith('#') || href.length === 1) return
  let id: string
  try { id = decodeURIComponent(href.slice(1)) } catch { return }
  const target = Array.from(preview.querySelectorAll<HTMLElement>('[id]')).find(element => element.id === id)
  if (!target) return
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1
  target.focus({ preventScroll: true })
  scroll.scrollTop += target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 14
}

function prepareReferenceTable(article: HTMLElement | null): void {
  if (activeEntry.value.id !== 'flex') return
  const scroller = article?.querySelector<HTMLElement>('.table-scroll')
  if (!scroller) return
  scroller.tabIndex = 0
  scroller.setAttribute('role', 'region')
  scroller.setAttribute('aria-label', t('markdown_guide.reference'))
}

watch(() => props.show, (show) => {
  if (!show) return
  query.value = ''
  browsingTopics.value = false
  expandedCategoryId.value = 'basics'
  activeEntryId.value = 'basic-blocks'
  pane.value = 'preview'
})
watch([() => props.show, activeEntryId, pane], ([show]) => {
  if (show && articleScroll.value) articleScroll.value.scrollTop = 0
}, { flush: 'post' })
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    transform-origin="center"
    :style="{
      width: isMaximized && !isMobileViewport ? '100vw' : isCompact ? 'calc(100vw - 24px)' : 'min(1080px, calc(100vw - 48px))',
      height: isMaximized && !isMobileViewport ? '100dvh' : undefined,
      maxWidth: isMaximized && !isMobileViewport ? 'none' : undefined,
      margin: isMaximized && !isMobileViewport ? '0' : undefined,
      '--markdown-guide-radius': isMaximized && !isMobileViewport ? '0px' : isCompact ? '13px' : '16px',
      borderRadius: 'var(--markdown-guide-radius)',
    }"
    :content-style="{ padding: 0, minHeight: 0, overflow: 'hidden' }"
    :bordered="false"
    :closable="false"
    role="dialog"
    :aria-labelledby="titleId"
    data-testid="markdown-guide-dialog"
    @update:show="value => { if (!value) emit('close') }"
  >
    <div class="markdown-guide-dialog" :class="{ 'is-maximized': isMaximized && !isMobileViewport }">
      <header class="markdown-guide-header">
        <NIcon :size="19" aria-hidden="true"><Book /></NIcon>
        <h2 :id="titleId">{{ t('markdown_guide.title') }}</h2>
        <div class="markdown-guide-header-actions">
          <button
            v-if="!isMobileViewport"
            type="button"
            class="markdown-guide-header-action"
            :title="t(isMaximized ? 'ai.restore_window' : 'ai.maximize')"
            :aria-label="t(isMaximized ? 'ai.restore_window' : 'ai.maximize')"
            :aria-pressed="isMaximized"
            data-testid="markdown-guide-maximize"
            @click="isMaximized = !isMaximized"
          >
            <NIcon :size="19" aria-hidden="true"><Minimize v-if="isMaximized" /><Maximize v-else /></NIcon>
          </button>
          <button type="button" class="markdown-guide-header-action" :aria-label="t('markdown_guide.close')" @click="emit('close')">
            <NIcon :size="19" aria-hidden="true"><X /></NIcon>
          </button>
        </div>
      </header>

      <div class="markdown-guide-content">
        <div v-if="isCompact" class="markdown-guide-compact-nav">
          <button
            ref="browseTrigger"
            type="button"
            class="markdown-guide-browse"
            :aria-expanded="browsingTopics"
            :aria-controls="browsingTopics ? navigationId : undefined"
            @click="browsingTopics = !browsingTopics"
          >
            <NIcon :size="16" aria-hidden="true"><Search /></NIcon>
            <span>{{ t('markdown_guide.entry_select') }}</span>
            <NIcon :size="16" aria-hidden="true"><ChevronDown /></NIcon>
          </button>
        </div>

        <aside v-if="!isCompact || browsingTopics" :id="navigationId" class="markdown-guide-sidebar">
          <div class="markdown-guide-search">
            <NInput
              v-model:value="query"
              clearable
              size="small"
              :placeholder="t('markdown_guide.search_placeholder')"
              :input-props="{ 'aria-label': t('markdown_guide.search') }"
              data-testid="markdown-guide-search"
            >
              <template #prefix><NIcon :size="15" aria-hidden="true"><Search /></NIcon></template>
            </NInput>
          </div>
          <nav class="markdown-guide-navigation" :aria-label="t('markdown_guide.category')">
            <template v-if="query.trim()">
              <h3 class="markdown-guide-nav-heading">{{ t('markdown_guide.search_results') }}</h3>
              <button
                v-for="entry in filteredEntries"
                :key="entry.id"
                type="button"
                class="markdown-guide-entry-button markdown-guide-search-result"
                :aria-current="activeEntryId === entry.id ? 'page' : undefined"
                @click="selectEntry(entry)"
              >
                <span>{{ entry.title }}</span>
                <small>{{ categoryTitles.get(entry.category) }}</small>
              </button>
              <p v-if="!filteredEntries.length" class="markdown-guide-empty" role="status">{{ t('markdown_guide.no_results') }}</p>
            </template>
            <template v-else>
              <section v-for="category in categories" :key="category.id">
                <button
                  type="button"
                  class="markdown-guide-category-button"
                  :aria-expanded="expandedCategoryId === category.id"
                  :aria-current="activeEntry.category === category.id ? 'true' : undefined"
                  @click="toggleCategory(category)"
                >
                  <NIcon :size="14" aria-hidden="true"><ChevronRight /></NIcon>
                  <span>{{ category.title }}</span>
                </button>
                <div v-if="expandedCategoryId === category.id" class="markdown-guide-category-entries">
                  <button
                    v-for="entry in category.entries"
                    :key="entry.id"
                    type="button"
                    class="markdown-guide-entry-button"
                    :aria-current="activeEntryId === entry.id ? 'page' : undefined"
                    @click="selectEntry(entry)"
                  >
                    {{ entry.title }}
                  </button>
                </div>
              </section>
            </template>
          </nav>
        </aside>

        <section
          :class="{ 'is-browsing': isCompact && browsingTopics }"
          :inert="isCompact && browsingTopics"
          ref="articleScroll"
          class="markdown-guide-article-scroll"
          :aria-labelledby="entryTitleId"
          data-testid="markdown-guide-article-scroll"
          @click.capture="onExampleLink"
          @auxclick.capture="onExampleLink"
          @contextmenu.capture="onExampleLink"
          @dragstart.capture="onExampleLink"
        >
          <div class="markdown-guide-article">
            <header class="markdown-guide-entry-header">
              <h3 :id="entryTitleId">{{ activeEntry.title }}</h3>
              <div class="markdown-guide-usage" v-html="usageHtml" />
            </header>

            <div v-if="!isSplit && hasPreview" class="markdown-guide-pane-switch" role="group" :aria-label="t('markdown_guide.entry')">
              <button type="button" :aria-pressed="pane === 'preview'" @click="pane = 'preview'">{{ t('markdown_guide.preview') }}</button>
              <button type="button" :aria-pressed="pane === 'source'" @click="pane = 'source'">{{ t('markdown_guide.source') }}</button>
            </div>

            <div class="markdown-guide-rendered">
              <MarkdownGuideExample
                v-for="example in activeEntry.examples"
                :key="activeEntry.id + ':' + example.title"
                :example="example"
                :split="isSplit"
                :pane="pane"
              />
              <section
                v-if="reference"
                class="markdown-guide-reference"
                :class="{ 'is-parameters': activeEntry.id === 'flex' }"
              >
                <h4 v-if="activeEntry.id === 'flex'">{{ t('markdown_guide.reference') }}</h4>
                <RenderedMarkdown :raw="reference" tag="div" @rendered="prepareReferenceTable" />
              </section>
            </div>

            <p v-if="activeEntry.constraints" class="markdown-guide-constraints">{{ activeEntry.constraints }}</p>
          </div>
        </section>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.markdown-guide-dialog {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  height: min(700px, calc(100dvh - 56px));
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--nuvyn-border);
  border-radius: var(--markdown-guide-radius);
  background: var(--nuvyn-bg);
  color: var(--nuvyn-text-1);
}

.markdown-guide-dialog.is-maximized { height: 100dvh; border: 0; border-radius: 0; }

.markdown-guide-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px 6px 18px;
  border-bottom: 1px solid var(--nuvyn-border);
}

.markdown-guide-header > .n-icon { color: var(--nuvyn-accent); }
.markdown-guide-header h2 { flex: 1; margin: 0; font-size: 1rem; font-weight: 650; }

.markdown-guide-content {
  display: grid;
  grid-template-columns: clamp(184px, 20vw, 208px) minmax(0, 1fr);
  min-height: 0;
}

.markdown-guide-sidebar {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--nuvyn-border);
  background: color-mix(in srgb, var(--nuvyn-surface-1) 72%, var(--nuvyn-bg));
}

.markdown-guide-search { flex: none; padding: 12px 12px 8px; }
.markdown-guide-search :deep(.n-input__prefix) { color: var(--nuvyn-text-3); }

.markdown-guide-navigation,
.markdown-guide-article-scroll {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
}
.markdown-guide-navigation::-webkit-scrollbar,
.markdown-guide-article-scroll::-webkit-scrollbar { display: none; }

.markdown-guide-navigation { padding: 4px 10px 18px; }
.markdown-guide-navigation > section + section { margin-top: 2px; }

.markdown-guide-header-action,
.markdown-guide-browse,
.markdown-guide-navigation button,
.markdown-guide-pane-switch button {
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.markdown-guide-header-actions { display: flex; align-items: center; gap: 4px; }

.markdown-guide-header-action {
  display: grid;
  width: 36px;
  height: 36px;
  flex: none;
  place-items: center;
  padding: 0;
  color: var(--nuvyn-text-3);
}

.markdown-guide-dialog button:focus-visible {
  outline: 2px solid var(--nuvyn-accent-focus);
  outline-offset: -2px;
}

.markdown-guide-header-action:hover,
.markdown-guide-browse:hover,
.markdown-guide-navigation button:hover { background: var(--nuvyn-surface-2); }

.markdown-guide-category-button,
.markdown-guide-entry-button {
  display: flex;
  width: 100%;
  align-items: center;
  text-align: left;
}

.markdown-guide-navigation .markdown-guide-category-button {
  gap: 7px;
  min-height: 34px;
  padding: 5px 8px;
  color: var(--nuvyn-text-2);
  font-size: 0.84rem;
  font-weight: 600;
}

.markdown-guide-category-button .n-icon { flex: none; color: var(--nuvyn-text-3); }
.markdown-guide-category-button[aria-expanded='true'] .n-icon { transform: rotate(90deg); }

.markdown-guide-category-entries {
  display: grid;
  gap: 2px;
  margin: 1px 0 6px 14px;
  padding-left: 8px;
  border-left: 1px solid var(--nuvyn-divider);
}

.markdown-guide-navigation .markdown-guide-entry-button {
  min-height: 32px;
  padding: 6px 9px;
  color: var(--nuvyn-text-2);
  font-size: 0.82rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.markdown-guide-navigation .markdown-guide-entry-button[aria-current='page'] {
  background: color-mix(in srgb, var(--nuvyn-accent-selected) 60%, var(--nuvyn-surface-1));
  color: var(--nuvyn-accent);
  font-weight: 600;
}

.markdown-guide-search-result { flex-direction: column; align-items: flex-start; gap: 2px; }
.markdown-guide-search-result small { color: var(--nuvyn-text-3); }
.markdown-guide-nav-heading,
.markdown-guide-empty { margin: 8px 9px; color: var(--nuvyn-text-3); font-size: 0.76rem; }

.markdown-guide-article {
  max-width: 880px;
  margin-inline: auto;
  padding: 22px clamp(16px, 2.5vw, 28px) 32px;
}

.markdown-guide-entry-header { margin-bottom: 20px; }
.markdown-guide-entry-header h3 {
  margin: 0 0 6px;
  font-size: clamp(1.25rem, 2.1vw, 1.6rem);
  font-weight: 680;
  line-height: 1.28;
}
.markdown-guide-usage { color: var(--nuvyn-text-2); font-size: 0.88rem; line-height: 1.65; }
.markdown-guide-usage :deep(p) { margin: 0; }
.markdown-guide-article :deep(:not(pre) > code) {
  background: var(--nuvyn-surface-2);
  color: var(--nuvyn-text-1);
}

.markdown-guide-article-scroll { overflow-anchor: none; }

.markdown-guide-rendered { display: grid; gap: 16px; }
.markdown-guide-reference { min-width: 0; }
.markdown-guide-reference > h4 {
  margin: 0 0 8px;
  color: var(--nuvyn-text-2);
  font-size: 0.85rem;
  font-weight: 650;
}
.markdown-guide-reference :deep(.article) { margin: 0; font-size: 0.88rem; }
.markdown-guide-reference :deep(.table-scroll) { max-width: 100%; overflow-x: auto; overscroll-behavior-inline: contain; }
.markdown-guide-reference :deep(.table-scroll:focus-visible) { outline: 2px solid var(--nuvyn-accent-focus); outline-offset: -2px; }
.markdown-guide-reference :deep(table) { margin: 0; table-layout: fixed; }
.markdown-guide-reference :deep(:is(th, td)) {
  padding: 6px 8px;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.markdown-guide-reference:not(.is-parameters) :deep(th:first-child) { width: 40%; }
.markdown-guide-reference.is-parameters :deep(table) { min-width: 46rem; }
.markdown-guide-reference.is-parameters :deep(th:first-child),
.markdown-guide-reference.is-parameters :deep(th:last-child) { width: 16%; }
.markdown-guide-reference.is-parameters :deep(th:nth-child(2)) { width: 24%; }
.markdown-guide-constraints { margin: 14px 0 0; color: var(--nuvyn-text-2); font-size: 0.8rem; line-height: 1.6; }

.markdown-guide-pane-switch {
  display: inline-flex;
  gap: 2px;
  margin-bottom: 10px;
  padding: 3px;
  border-radius: 9px;
  background: var(--nuvyn-surface-2);
}

.markdown-guide-pane-switch button { min-height: 34px; padding: 0 12px; color: var(--nuvyn-text-2); font-size: 0.8rem; }
.markdown-guide-pane-switch button[aria-pressed='true'] { background: var(--nuvyn-bg); color: var(--nuvyn-text-1); font-weight: 600; }

@media (max-width: 720px) {
  .markdown-guide-dialog { height: min(700px, calc(100dvh - 24px)); }
  .markdown-guide-content { grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); }
  .markdown-guide-sidebar,
  .markdown-guide-article-scroll { grid-area: 2 / 1; }
  .markdown-guide-article-scroll.is-browsing { visibility: hidden; }
  .markdown-guide-header { padding-left: 14px; }
  .markdown-guide-compact-nav {
    min-width: 0;
    padding: 9px 12px;
    border-bottom: 1px solid var(--nuvyn-border);
    background: var(--nuvyn-surface-1);
  }
  .markdown-guide-sidebar { border-right: 0; }
  .markdown-guide-navigation .markdown-guide-category-button,
  .markdown-guide-navigation .markdown-guide-entry-button { min-height: 42px; }
  .markdown-guide-browse {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 38px;
    padding: 0 8px;
    color: var(--nuvyn-text-2);
    font-size: 0.85rem;
    text-align: left;
  }
  .markdown-guide-browse span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .markdown-guide-browse .n-icon { flex: none; }
  .markdown-guide-browse[aria-expanded='true'] .n-icon:last-child { transform: rotate(180deg); }
  .markdown-guide-article { padding: 16px 12px max(24px, env(safe-area-inset-bottom)); }
  .markdown-guide-entry-header { margin-bottom: 14px; }
}
</style>
