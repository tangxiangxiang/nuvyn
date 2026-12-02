<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { NButton, NInput, NIcon, NModal, NSelect } from 'naive-ui'
import { Copy } from '@vicons/tabler'
import { useMediaQuery } from '@vueuse/core'
import { useI18n } from '../../composables/useI18n'
import { useTheme } from '../../composables/useTheme'
import { useToast } from '../../composables/useToast'
import {
  getMarkdownGuideCategories,
  markdownGuideResourceResolver,
  markdownGuideSourcePath,
  markdownGuideWikiResolver,
  renderMarkdownGuideArticle,
  searchMarkdownGuide,
  type MarkdownGuideEntry,
} from '../../lib/markdownGuide'
import { copyTextToClipboard } from './workspaceTabActions'
import RenderedMarkdown from './RenderedMarkdown.vue'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: [] }>()
const { locale, t } = useI18n()
const { theme } = useTheme()
const toast = useToast()
const isCompact = useMediaQuery('(max-width: 760px)')
const query = ref('')
const activeCategoryId = ref('basics')
const activeEntryId = ref('basic-blocks')
const copying = ref(false)

const guideLocale = computed(() => locale.value === 'en' ? 'en' : 'zh')
const categories = computed(() => getMarkdownGuideCategories(guideLocale.value))
const activeCategory = computed(() => categories.value.find((category) => category.id === activeCategoryId.value) ?? categories.value[0]!)
const activeEntry = computed(() => categories.value.flatMap((category) => category.entries).find((entry) => entry.id === activeEntryId.value) ?? categories.value[0]!.entries[0]!)
const filteredEntries = computed(() => searchMarkdownGuide(categories.value, query.value))
const compactEntryOptions = computed(() => (query.value.trim() ? filteredEntries.value : activeCategory.value.entries)
  .map((entry) => ({ label: entry.title, value: entry.id })))
const compactCategoryOptions = computed(() => categories.value.map((category) => ({ label: category.title, value: category.id })))
const renderedArticle = computed(() => renderMarkdownGuideArticle(activeEntry.value, guideLocale.value))

function selectEntry(entry: MarkdownGuideEntry): void {
  activeCategoryId.value = entry.category
  activeEntryId.value = entry.id
}

function selectCategory(categoryId: string): void {
  const category = categories.value.find((item) => item.id === categoryId)
  if (!category) return
  activeCategoryId.value = category.id
  if (!category.entries.some((entry) => entry.id === activeEntryId.value)) {
    activeEntryId.value = category.entries[0]?.id ?? ''
  }
}

function selectCompactEntry(entryId: string | null): void {
  const entry = categories.value.flatMap((category) => category.entries).find((item) => item.id === entryId)
  if (entry) selectEntry(entry)
}

async function copySource(): Promise<void> {
  if (copying.value || !activeEntry.value) return
  copying.value = true
  try {
    if (await copyTextToClipboard(activeEntry.value.source)) toast.success(t('markdown_guide.source_copied'))
    else toast.error(t('markdown_guide.copy_failed'))
  } catch {
    toast.error(t('markdown_guide.copy_failed'))
  } finally {
    copying.value = false
  }
}

function blockExampleNavigation(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null
  const link = target?.closest<HTMLAnchorElement>('a')
  if (!link) return
  event.preventDefault()
  event.stopPropagation()
}

watch(() => props.show, async (show) => {
  if (!show) return
  query.value = ''
  activeCategoryId.value = 'basics'
  activeEntryId.value = 'basic-blocks'
  await nextTick()
  document.querySelector<HTMLInputElement>('.markdown-guide-dialog input')?.focus({ preventScroll: true })
})
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="t('markdown_guide.title')"
    class="markdown-guide-dialog"
    :mask-closable="true"
    :close-on-esc="true"
    :auto-focus="true"
    :trap-focus="true"
    data-testid="markdown-guide-dialog"
    @update:show="(value) => { if (!value) emit('close') }"
  >
    <div v-if="show" class="markdown-guide">
      <NInput
        v-model:value="query"
        clearable
        class="markdown-guide-search"
        :placeholder="t('markdown_guide.search')"
        :aria-label="t('markdown_guide.search')"
        data-testid="markdown-guide-search"
      />

      <div v-if="isCompact" class="markdown-guide-compact-nav">
        <NSelect
          :value="activeCategoryId"
          :options="compactCategoryOptions"
          :aria-label="t('markdown_guide.category_select')"
          @update:value="selectCategory"
        />
        <NSelect
          :value="activeEntryId"
          :options="compactEntryOptions"
          :aria-label="t('markdown_guide.entry_select')"
          @update:value="selectCompactEntry"
        />
      </div>

      <div class="markdown-guide-content">
        <nav v-if="!isCompact" class="markdown-guide-navigation" :aria-label="t('markdown_guide.category')">
          <template v-if="query.trim()">
            <h2 class="markdown-guide-nav-heading">{{ t('markdown_guide.search_results') }}</h2>
            <button
              v-for="entry in filteredEntries"
              :key="entry.id"
              type="button"
              class="markdown-guide-entry-button markdown-guide-search-result"
              :class="{ active: activeEntryId === entry.id }"
              :aria-current="activeEntryId === entry.id ? 'page' : undefined"
              @click="selectEntry(entry)"
            >
              <span>{{ entry.title }}</span>
              <small>{{ categories.find((category) => category.id === entry.category)?.title }}</small>
            </button>
            <p v-if="filteredEntries.length === 0" class="markdown-guide-empty">{{ t('markdown_guide.no_results') }}</p>
          </template>
          <template v-else>
            <section v-for="category in categories" :key="category.id" class="markdown-guide-category">
              <button
                type="button"
                class="markdown-guide-nav-heading markdown-guide-category-button"
                :aria-current="activeCategoryId === category.id ? 'true' : undefined"
                @click="selectCategory(category.id)"
              >
                {{ category.title }}
              </button>
              <button
                v-for="entry in category.entries"
                :key="entry.id"
                type="button"
                class="markdown-guide-entry-button"
                :class="{ active: activeEntryId === entry.id }"
                :aria-current="activeEntryId === entry.id ? 'page' : undefined"
                @click="selectEntry(entry)"
              >
                {{ entry.title }}
              </button>
            </section>
          </template>
        </nav>

        <section class="markdown-guide-article-panel" :aria-label="t('markdown_guide.entry')">
          <div class="markdown-guide-article-toolbar">
            <h2>{{ activeEntry.title }}</h2>
            <NButton
              size="small"
              quaternary
              :disabled="copying"
              :aria-label="t('markdown_guide.copy_source')"
              :title="t('markdown_guide.copy_source')"
              data-testid="markdown-guide-copy"
              @click="copySource"
            >
              <NIcon aria-hidden="true"><Copy /></NIcon>
            </NButton>
          </div>
          <div class="markdown-guide-article-scroll" data-testid="markdown-guide-article-scroll">
            <div class="markdown-guide-rendered" @click.capture="blockExampleNavigation">
              <RenderedMarkdown
                :key="activeEntry.id"
                :raw="renderedArticle"
                :resolver="markdownGuideWikiResolver"
                :source-path="markdownGuideSourcePath"
                :resource-resolver="markdownGuideResourceResolver"
                :render-theme="theme"
                tag="article"
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.markdown-guide-dialog { width: min(980px, calc(100vw - 32px)); max-height: calc(100dvh - 40px); }
.markdown-guide-dialog :deep(.n-card) { display: flex; flex-direction: column; max-height: calc(100dvh - 40px); overflow: hidden; }
.markdown-guide-dialog :deep(.n-card__content) { display: flex; min-height: 0; flex: 1; overflow: hidden; padding: 0 20px 20px; }
.markdown-guide { display: flex; flex: 1; flex-direction: column; min-height: 0; height: min(72dvh, 680px); }
.markdown-guide-search { flex: 0 0 auto; margin-bottom: 14px; }
.markdown-guide-content { display: grid; flex: 1; grid-template-columns: minmax(190px, 250px) minmax(0, 1fr); min-height: 0; border: 1px solid var(--vs-border); border-radius: 10px; overflow: hidden; }
.markdown-guide-navigation { min-width: 0; overflow: auto; overscroll-behavior: contain; border-right: 1px solid var(--vs-border); padding: 10px; scrollbar-width: none; }
.markdown-guide-navigation::-webkit-scrollbar,
.markdown-guide-article-scroll::-webkit-scrollbar { display: none; }
.markdown-guide-category + .markdown-guide-category { margin-top: 10px; }
.markdown-guide-nav-heading { display: block; margin: 8px 8px 4px; color: var(--vs-text-3); font-size: 0.75rem; font-weight: 650; text-align: left; }
.markdown-guide-category-button { width: calc(100% - 16px); padding: 0; border: 0; background: transparent; cursor: pointer; }
.markdown-guide-category-button[aria-current='true'] { color: var(--nuvyn-accent); }
.markdown-guide-entry-button { display: flex; width: 100%; flex-direction: column; align-items: flex-start; gap: 2px; min-height: 36px; box-sizing: border-box; padding: 7px 9px; border: 0; border-radius: 7px; color: var(--vs-text-1); background: transparent; font: inherit; text-align: left; cursor: pointer; }
.markdown-guide-entry-button:hover { background: var(--vs-hover-bg); }
.markdown-guide-entry-button:focus-visible,
.markdown-guide-category-button:focus-visible { outline: 2px solid var(--nuvyn-accent-focus); outline-offset: 1px; }
.markdown-guide-entry-button.active { color: var(--nuvyn-accent); background: var(--nuvyn-accent-selected); }
.markdown-guide-search-result small { color: var(--vs-text-3); font-size: 0.72rem; }
.markdown-guide-empty { margin: 10px 8px; color: var(--vs-text-3); font-size: 0.9rem; }
.markdown-guide-article-panel { display: flex; min-width: 0; min-height: 0; flex-direction: column; }
.markdown-guide-article-toolbar { display: flex; flex: 0 0 48px; align-items: center; justify-content: space-between; gap: 12px; padding: 0 14px; border-bottom: 1px solid var(--vs-border); }
.markdown-guide-article-toolbar h2 { overflow: hidden; margin: 0; color: var(--vs-text-1); font-size: 0.98rem; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.markdown-guide-article-scroll { min-height: 0; flex: 1; overflow: auto; overscroll-behavior: contain; scrollbar-width: none; }
.markdown-guide-rendered :deep(.article) { max-width: none; margin: 0; padding: 16px 18px 30px; overflow-wrap: anywhere; }
.markdown-guide-rendered :deep(.article > :first-child) { margin-top: 0; }
.markdown-guide-compact-nav { display: none; }

@media (max-width: 760px) {
  .markdown-guide-dialog { width: calc(100vw - 24px); max-height: calc(100dvh - 20px); }
  .markdown-guide-dialog :deep(.n-card) { max-height: calc(100dvh - 20px); }
  .markdown-guide-dialog :deep(.n-card__content) { padding: 0 14px max(14px, env(safe-area-inset-bottom)); }
  .markdown-guide { height: min(74dvh, 720px); }
  .markdown-guide-compact-nav { display: grid; grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr); gap: 8px; flex: 0 0 auto; margin-bottom: 10px; }
  .markdown-guide-content { display: block; }
  .markdown-guide-navigation { display: none; }
  .markdown-guide-article-toolbar { flex-basis: 44px; padding: 0 10px; }
  .markdown-guide-rendered :deep(.article) { padding: 14px 12px 24px; }
}

@media (max-width: 420px) {
  .markdown-guide-dialog :deep(.n-card__content) { padding-right: 10px; padding-left: 10px; }
  .markdown-guide-compact-nav { grid-template-columns: 1fr; }
}
</style>
