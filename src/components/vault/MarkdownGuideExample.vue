<script setup lang="ts">
import { computed, ref } from 'vue'
import { NIcon } from 'naive-ui'
import { Copy } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import { useTheme } from '../../composables/useTheme'
import { useToast } from '../../composables/useToast'
import { useMarkdownRender } from '../../composables/vault/useMarkdownRender'
import {
  getMarkdownGuideSource,
  markdownGuideResourceResolver,
  markdownGuideSourcePath,
  markdownGuideWikiResolver,
  type MarkdownGuideExample,
} from '../../lib/markdownGuide'
import { copyTextToClipboard } from './workspaceTabActions'
import RenderedMarkdown from './RenderedMarkdown.vue'

const props = defineProps<{ example: MarkdownGuideExample; split: boolean; pane: 'source' | 'preview' }>()
const { t } = useI18n()
const { theme } = useTheme()
const toast = useToast()
const copying = ref(false)
const hasPreview = computed(() => props.example.preview !== false)
const showSource = computed(() => props.split || !hasPreview.value || props.pane === 'source')
const showPreview = computed(() => hasPreview.value && (props.split || props.pane === 'preview'))
const { html: sourceHtml, ready: sourceReady, error: sourceError } = useMarkdownRender(
  () => showSource.value ? getMarkdownGuideSource(props.example) : '',
)

async function copySource(): Promise<void> {
  if (copying.value) return
  copying.value = true
  try {
    if (await copyTextToClipboard(props.example.source)) toast.success(t('markdown_guide.source_copied'))
    else toast.error(t('markdown_guide.copy_failed'))
  } catch {
    toast.error(t('markdown_guide.copy_failed'))
  } finally {
    copying.value = false
  }
}
</script>

<template>
  <section class="markdown-guide-sample">
    <h4 v-if="example.title" class="markdown-guide-sample-title">{{ example.title }}</h4>
    <div class="markdown-guide-example" :class="{ 'is-split': split && hasPreview }">
      <div v-if="showSource" class="markdown-guide-source">
        <div class="markdown-guide-example-header">
          <span>{{ t('markdown_guide.source') }}</span>
          <button
            type="button"
            class="markdown-guide-copy"
            :aria-disabled="copying"
            :aria-label="example.title ? t('markdown_guide.copy_source') + ' · ' + example.title : t('markdown_guide.copy_source')"
            data-testid="markdown-guide-copy"
            @click="copySource"
          >
            <NIcon :size="14" aria-hidden="true"><Copy /></NIcon>{{ t('markdown_guide.copy') }}
          </button>
        </div>
        <div v-if="sourceReady && !sourceError" class="markdown-guide-code" v-html="sourceHtml" />
        <div v-else class="markdown-guide-code"><pre><code>{{ example.source }}</code></pre></div>
      </div>

      <div v-if="showPreview" class="markdown-guide-preview">
        <div v-if="split" class="markdown-guide-example-header"><span>{{ t('markdown_guide.preview') }}</span></div>
        <RenderedMarkdown
          :raw="example.source"
          :resolver="markdownGuideWikiResolver"
          :source-path="markdownGuideSourcePath"
          :resource-resolver="markdownGuideResourceResolver"
          :render-theme="theme"
          tag="article"
        />
      </div>

      <p v-if="!hasPreview" class="markdown-guide-source-note">{{ t('markdown_guide.source_only') }}</p>
    </div>
  </section>
</template>

<style scoped>
.markdown-guide-sample { min-width: 0; }
.markdown-guide-sample-title { margin: 0 0 8px; font-size: 0.88rem; font-weight: 650; }

.markdown-guide-example {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  border: 1px solid var(--nuvyn-border);
  border-radius: 11px;
  overflow: hidden;
}
.markdown-guide-example.is-split { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.markdown-guide-source, .markdown-guide-preview { min-width: 0; }
.markdown-guide-source { background: var(--nuvyn-surface-1); }
.is-split .markdown-guide-source { border-right: 1px solid var(--nuvyn-border); }

.markdown-guide-example-header {
  display: flex;
  min-height: 42px;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 11px 0 14px;
  border-bottom: 1px solid var(--nuvyn-border);
}

.markdown-guide-example-header > span { margin: 0; color: var(--nuvyn-text-2); font-size: 0.76rem; font-weight: 650; }

.markdown-guide-copy {
  display: inline-flex;
  min-height: 30px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  cursor: pointer;
  align-items: center;
  gap: 5px;
  padding: 0 7px;
  color: var(--nuvyn-text-2);
  font-size: 0.76rem;
}
.markdown-guide-copy[aria-disabled='true'] { cursor: default; opacity: 0.6; }

.markdown-guide-code :deep(pre) {
  margin: 0;
  padding: 14px;
  border: 0;
  border-radius: 0;
  background: transparent;
  font: 0.78rem/1.65 var(--mono);
  overflow-x: auto;
  overscroll-behavior-inline: contain;
}
.markdown-guide-code :deep(pre.shiki) { background-color: transparent; }

.markdown-guide-preview :deep(.article) {
  margin: 0;
  padding: 14px;
  font-size: 0.88rem;
  overflow-wrap: anywhere;
}
.markdown-guide-preview :deep(.article > :last-child) { margin-bottom: 0; }
.markdown-guide-preview :deep(h1) { font-size: 1.34rem; line-height: 1.35; }
.markdown-guide-preview :deep(h2) { font-size: 1.15rem; }
.markdown-guide-preview :deep(h3) { font-size: 1rem; }
.markdown-guide-example :deep(.table-scroll) { max-width: 100%; overflow-x: auto; overscroll-behavior-inline: contain; }
.markdown-guide-example :deep(.table-scroll > table) { min-width: 100%; width: max-content; }
.markdown-guide-example :deep(.table-scroll :is(th, td)) { max-width: 27rem; font-size: 0.8rem; }
.markdown-guide-example :deep(.table-scroll th) { white-space: nowrap; }

.markdown-guide-copy:hover { background: var(--nuvyn-surface-2); }
.markdown-guide-copy:focus-visible { outline: 2px solid var(--nuvyn-accent-focus); outline-offset: -2px; }

.markdown-guide-source-note {
  grid-column: 1 / -1;
  margin: 0;
  padding: 10px 14px;
  border-top: 1px solid var(--nuvyn-border);
  color: var(--nuvyn-text-2);
  font-size: 0.8rem;
}
</style>
