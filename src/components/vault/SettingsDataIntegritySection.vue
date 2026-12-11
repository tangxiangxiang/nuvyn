<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { NButton } from 'naive-ui'
import type { DataIntegrityIssue, DataIntegrityReport } from '../../../shared/dataIntegrity'
import { inspectDataIntegrity } from '../../lib/data-integrity'
import { useI18n } from '../../composables/useI18n'

const { t } = useI18n()
const report = ref<DataIntegrityReport>()
const busy = ref(false)
const errorKey = ref('')
let request: AbortController | undefined

async function inspect() {
  if (busy.value) return
  request?.abort()
  const current = new AbortController()
  request = current
  busy.value = true
  errorKey.value = ''
  try {
    const result = await inspectDataIntegrity(current.signal)
    if (request === current) report.value = result
  } catch (error) {
    if (request === current && !current.signal.aborted) {
      errorKey.value = error instanceof Error && error.message === 'data-integrity-busy'
        ? 'data_integrity.busy' : 'data_integrity.failed'
    }
  } finally {
    if (request === current) {
      request = undefined
      busy.value = false
    }
  }
}

function describeIssue(issue: DataIntegrityIssue): string {
  const key = `data_integrity.issue.${issue.code}`
  const translated = t(key)
  return translated === key ? issue.code : translated
}

function statusLabel(status: DataIntegrityIssue['status']): string {
  return t(`data_integrity.status.${status}`)
}

onBeforeUnmount(() => {
  request?.abort()
})
</script>

<template>
  <section class="data-integrity" aria-labelledby="data-integrity-title">
    <h3 id="data-integrity-title">{{ t('data_integrity.title') }}</h3>
    <p>{{ t('data_integrity.read_only') }}</p>
    <div class="data-integrity-action">
      <span>{{ report ? t('data_integrity.last_checked', { time: new Date(report.checkedAt).toLocaleString() }) : '' }}</span>
      <NButton type="primary" :loading="busy" :disabled="busy" @click="inspect">
        {{ report ? t('data_integrity.check_again') : t('data_integrity.check') }}
      </NButton>
    </div>
    <p v-if="errorKey" role="alert">{{ t(errorKey) }}</p>
    <p v-if="report && !report.complete" role="status">{{ t('data_integrity.incomplete') }}</p>
    <ul v-if="report" class="data-integrity-domains">
      <li v-for="domain in report.domains" :key="domain.domain">
        <details v-if="report.issues.some(issue => issue.domain === domain.domain)">
          <summary>
            <span>{{ t(`data_integrity.domain.${domain.domain}`) }}</span>
            <span>{{ t(`data_integrity.domain_status.${domain.status}`, { count: domain.issueCount }) }}</span>
          </summary>
          <ul class="data-integrity-issues">
            <li v-for="issue in report.issues.filter(item => item.domain === domain.domain)" :key="issue.id">
              <span>{{ describeIssue(issue) }}</span>
              <span class="data-integrity-state">{{ statusLabel(issue.status) }} · {{ issue.occurrences }}</span>
              <code>{{ issue.resource }}</code>
            </li>
          </ul>
        </details>
        <div v-else class="data-integrity-clean">
          <span>{{ t(`data_integrity.domain.${domain.domain}`) }}</span>
          <span>{{ t(`data_integrity.domain_status.${domain.status}`, { count: domain.issueCount }) }}</span>
        </div>
      </li>
    </ul>
    <p v-else class="data-integrity-hint">{{ t('data_integrity.not_checked') }}</p>
  </section>
</template>

<style scoped>
.data-integrity { max-width: 48rem; overflow-wrap: anywhere; }
.data-integrity-action, .data-integrity-clean, .data-integrity summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.data-integrity-action { margin: 16px 0; flex-wrap: wrap; }
.data-integrity-domains { list-style: none; margin: 12px 0 0; padding: 0; }
.data-integrity-domains > li { border-top: 1px solid var(--nuvyn-border); padding: 10px 0; }
.data-integrity summary { cursor: pointer; }
.data-integrity-issues { list-style: none; margin: 10px 0 0; padding: 0 0 0 16px; }
.data-integrity-issues li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; padding: 7px 0; }
.data-integrity-issues code { grid-column: 1 / -1; color: var(--nuvyn-text-muted); font-size: 0.85em; }
.data-integrity-state, .data-integrity-hint, .data-integrity-action > span { color: var(--nuvyn-text-muted); }
@media (max-width: 560px) { .data-integrity-issues li { grid-template-columns: 1fr; } .data-integrity-issues code { grid-column: 1; } }
</style>
