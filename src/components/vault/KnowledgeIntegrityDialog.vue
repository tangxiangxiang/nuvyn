<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NButton, NIcon, NInput, NModal, NPagination, NSpin } from 'naive-ui'
import { ChevronRight, ShieldCheck } from '@vicons/tabler'
import { integrityCategories, type IntegrityCategory, type IntegrityIssue, type IntegrityReport, type IntegrityScanEvent } from '../../../shared/knowledgeIntegrity'
import { useI18n } from '../../composables/useI18n'
import { scanKnowledgeIntegrity } from '../../lib/knowledgeIntegrityApi'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; afterLeave: []; locate: [source: IntegrityIssue['source']] }>()
const { t } = useI18n()

type Stage = 'idle' | 'scanning' | 'cancelled' | 'failed' | 'busy' | 'report'
const stage = ref<Stage>('idle')
const report = shallowRef<IntegrityReport>()
const progress = ref<Extract<IntegrityScanEvent, { type: 'progress' }>>()
const category = ref<IntegrityCategory | null>(null)
const query = ref('')
const page = ref(1)
const pageSize = 30
const body = ref<HTMLElement | null>(null)
const filter = ref<InstanceType<typeof NInput> | null>(null)
let controller: AbortController | undefined

const counts = computed(() => {
  const totals = new Map<IntegrityCategory, number>()
  for (const issue of report.value?.issues ?? []) totals.set(issue.category, (totals.get(issue.category) ?? 0) + 1)
  return totals
})
const filtered = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  return (report.value?.issues ?? []).filter(issue => issue.category === category.value
    && (!needle || [issue.source.title, issue.source.path, issue.source.raw].some(text => text.toLocaleLowerCase().includes(needle))))
})
const groups = computed(() => {
  const result = new Map<string, IntegrityIssue[]>()
  for (const issue of filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize)) {
    const group = result.get(issue.source.path)
    if (group) group.push(issue)
    else result.set(issue.source.path, [issue])
  }
  return [...result.values()]
})

watch([category, query], () => { page.value = 1 })
watch(page, () => { if (body.value) body.value.scrollTop = 0 })

async function chooseCategory(value: IntegrityCategory | null) {
  const previous = category.value
  category.value = value
  query.value = ''
  await nextTick()
  if (value) filter.value?.focus()
  else if (previous) body.value?.querySelector<HTMLButtonElement>(`[data-category="${previous}"]`)?.focus()
}

function cancel() {
  controller?.abort()
  controller = undefined
  if (stage.value === 'scanning') stage.value = 'cancelled'
}

async function start() {
  if (controller) return
  const request = new AbortController()
  controller = request
  progress.value = undefined
  stage.value = 'scanning'
  try {
    const result = await scanKnowledgeIntegrity(request.signal, event => {
      if (controller === request) progress.value = event
    })
    if (controller !== request) return
    report.value = result
    category.value = null
    query.value = ''
    page.value = 1
    stage.value = 'report'
  } catch (error) {
    if (controller === request) stage.value = error instanceof Error && error.message === 'scan-busy' ? 'busy' : 'failed'
  } finally {
    if (controller === request) controller = undefined
  }
}

watch(() => props.open, open => { if (!open) cancel() }, { flush: 'sync' })
onBeforeUnmount(cancel)
</script>

<template>
  <NModal
    :show="open"
    to=".settings-backdrop"
    preset="card"
    class="integrity-dialog"
    :title="t('integrity.title')"
    :aria-label="t('integrity.title')"
    data-testid="knowledge-integrity-dialog"
    @update:show="(show: boolean) => { if (!show) emit('close') }"
    @after-leave="emit('afterLeave')"
  >
    <template v-if="stage === 'report'" #header-extra>
      <NButton size="small" @click="start">{{ t('integrity.rescan') }}</NButton>
    </template>

    <div ref="body" class="integrity-body">
      <div v-if="stage !== 'report' || !report" class="integrity-state">
        <NSpin v-if="stage === 'scanning'" size="small" />
        <NIcon v-else :size="32" aria-hidden="true"><ShieldCheck /></NIcon>
        <p role="status">
          {{ t(stage === 'scanning' && progress?.phase === 'verifying' ? 'integrity.verifying' : 'integrity.' + stage) }}
          <span v-if="stage === 'scanning' && progress">{{ progress.processed }} / {{ progress.total }}</span>
        </p>
        <NButton v-if="stage === 'scanning'" @click="cancel">{{ t('common.cancel') }}</NButton>
        <NButton v-else type="primary" @click="start">{{ t('integrity.start') }}</NButton>
      </div>

      <template v-else>
        <div v-if="report.state === 'completed' && !report.issues.length" class="integrity-state">
          <NIcon :size="32" aria-hidden="true"><ShieldCheck /></NIcon>
          <p role="status">{{ t('integrity.clean_result') }}</p>
          <p class="integrity-muted">{{ t('integrity.checked_count', { count: report.checked }) }}</p>
        </div>

        <template v-else>
          <dl class="integrity-summary">
            <div v-for="key in (['checked', 'clean', 'affected'] as const)" :key="key">
              <dt>{{ t('integrity.' + key) }}</dt>
              <dd>{{ report[key] }}</dd>
            </div>
          </dl>
          <p v-if="report.state !== 'completed'" class="integrity-notice" role="status">
            {{ t('integrity.' + report.state) }}
            <span v-if="report.incomplete">{{ t('integrity.incomplete_count', { count: report.incomplete }) }}</span>
            <span v-if="report.state === 'partial' && !report.affected">{{ t('integrity.partial_clear') }}</span>
          </p>

          <nav v-if="category === null" class="integrity-categories" :aria-label="t('integrity.categories')">
            <button
              v-for="item in integrityCategories" :key="item" type="button"
              :data-category="item" :disabled="!counts.get(item)" @click="chooseCategory(item)"
            >
              <span>{{ t('integrity.category.' + item) }}</span>
              <span class="integrity-category-count">{{ counts.get(item) ?? 0 }}</span>
              <NIcon aria-hidden="true" :class="{ 'integrity-chevron-empty': !counts.get(item) }"><ChevronRight /></NIcon>
            </button>
          </nav>
          <div v-else>
            <div class="integrity-filter">
              <NButton size="small" @click="chooseCategory(null)">{{ t('integrity.categories') }}</NButton>
              <strong>{{ t('integrity.category.' + category) }} · {{ counts.get(category) }}</strong>
              <NInput ref="filter" v-model:value="query" clearable size="small" :placeholder="t('integrity.filter')" :input-props="{ 'aria-label': t('integrity.filter') }" />
            </div>
            <p v-if="!groups.length" class="integrity-muted">{{ t('integrity.no_matches') }}</p>
            <section v-for="group in groups" :key="group[0]!.source.path" class="integrity-group">
              <h3 :title="group[0]!.source.path">{{ group[0]!.source.title }}</h3>
              <button v-for="issue in group" :key="issue.id" class="integrity-issue" type="button"
                :disabled="!issue.source.navigable"
                @click="emit('locate', issue.source)"
              >
                <span>
                  <span class="integrity-issue-source">
                    <small>{{ t('integrity.line', { line: issue.source.line }) }}</small>
                    <code>{{ issue.source.raw }}</code>
                  </span>
                  <span class="integrity-muted">{{ t('integrity.reason.' + issue.reason) }}</span>
                  <small v-if="issue.dependencyChain" class="integrity-chain">{{ issue.dependencyChain.join(' → ') }}</small>
                </span>
                <NIcon v-if="issue.source.navigable" aria-hidden="true"><ChevronRight /></NIcon>
              </button>
            </section>
            <NPagination
              v-if="filtered.length > pageSize"
              v-model:page="page" :page-size="pageSize" :item-count="filtered.length" :page-slot="5"
              class="integrity-pages"
            />
          </div>
        </template>
        <footer class="integrity-footer">
          {{ t('integrity.last_checked', { time: new Date(report.checkedAt).toLocaleString() }) }}
          <span>{{ t('integrity.saved_only') }}</span>
        </footer>
      </template>
    </div>
  </NModal>
</template>

<style scoped>
:global(.n-card.integrity-dialog) {
  width: min(760px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  overflow: hidden;
  box-shadow: none;
  border-radius: 12px;
}

:global(.integrity-dialog .n-card__content) {
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.integrity-body {
  flex: 1 1 auto;
  min-height: 0;
  max-height: calc(100dvh - 128px);
  overflow: auto;
  scrollbar-width: none;
  overscroll-behavior: contain;
  padding: 2px;
}

.integrity-body::-webkit-scrollbar { display: none; }

.integrity-state {
  min-height: min(220px, 48dvh);
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 12px;
  text-align: center;
}

.integrity-state p, .integrity-summary { margin: 0; }
.integrity-state p > span { display: block; }

.integrity-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  text-align: center;
  padding-block: 8px 18px;
  border-bottom: 1px solid var(--nuvyn-border);
}

.integrity-summary div { display: flex; flex-direction: column-reverse; }
.integrity-summary dt, .integrity-muted, .integrity-footer { color: var(--nuvyn-text-2, var(--n-text-color)); }
.integrity-summary dd { margin: 0; font-size: 24px; font-weight: 600; font-variant-numeric: tabular-nums; }
.integrity-notice { margin: 12px 0; }
.integrity-notice span { display: block; }

.integrity-categories button, .integrity-issue {
  font: inherit;
  color: inherit;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--nuvyn-border);
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 44px;
  gap: 12px;
  padding: 8px;
  text-align: start;
}

.integrity-categories button:not(:disabled), .integrity-issue:not(:disabled) { cursor: pointer; }
.integrity-categories button:disabled { color: var(--nuvyn-text-2); }
.integrity-categories button:not(:disabled):hover, .integrity-issue:not(:disabled):hover { background: var(--nuvyn-surface-2); }
.integrity-categories button:focus-visible, .integrity-issue:focus-visible { outline: 2px solid var(--nuvyn-accent-focus); outline-offset: -2px; }
.integrity-category-count { margin-inline-start: auto; font-variant-numeric: tabular-nums; }
.integrity-chevron-empty { visibility: hidden; }

.integrity-filter {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-block: 12px;
}

.integrity-filter :deep(.n-input) { flex: 1 1 180px; width: auto; }
.integrity-group h3 { font-size: 14px; margin: 14px 8px 4px; overflow-wrap: anywhere; }
.integrity-issue { justify-content: space-between; overflow-wrap: anywhere; }
.integrity-issue > span { min-width: 0; }
.integrity-issue-source { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.integrity-issue code { white-space: pre-wrap; }
.integrity-chain { display: block; }
.integrity-issue :deep(.n-icon) { flex-shrink: 0; }
.integrity-pages { justify-content: center; margin-top: 12px; }
.integrity-footer { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; margin-top: 12px; }
</style>
