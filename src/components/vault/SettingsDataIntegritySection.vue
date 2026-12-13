<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NCheckbox, NPagination } from 'naive-ui'
import type { DataIntegrityIssue, DataIntegrityReport, HistoricalCleanupPreview } from '../../../shared/dataIntegrity'
import DataCleanupConfirmation from './DataCleanupConfirmation.vue'
import StorageEnrollmentDialog from './StorageEnrollmentDialog.vue'
import { readStorageEnrollment } from '../../lib/owner-enrollment'
import type { StorageEnrollmentStatus } from '../../../shared/dataIntegrity'
import { CLEANUP_MAX_ROWS, CLEANUP_PLAN, DATA_REPAIR_PLAN_PATH, DATA_REPAIR_CANDIDATES_PATH, type CleanupPlan, type NoteRepairCandidate } from '../../../shared/dataIntegrity'
import { preflightMigrationExport } from '../../lib/instance-migration'
import { inspectDataIntegrity, previewHistoricalCleanup, repairRequest } from '../../lib/data-integrity'
import { useI18n } from '../../composables/useI18n'

const { t } = useI18n()
const emit = defineEmits<{ openAttachment: [path: string] }>()
const report = ref<DataIntegrityReport>()
const storage = ref<StorageEnrollmentStatus>()
const enrolling = ref(false)
const statusRequest = new AbortController()
async function refreshStorage() {
  try {
    const status = await readStorageEnrollment(statusRequest.signal)
    if (!statusRequest.signal.aborted) storage.value = status
  } catch {
    if (!statusRequest.signal.aborted) storage.value = undefined
  }
}
onMounted(refreshStorage)

async function enrollmentFinished() {
  enrolling.value = false
  closeReview()
  await refreshStorage()
  if (statusRequest.signal.aborted) return
  await inspect()
  if (showCleanup.value) await inspect(1)
}

const busy = ref(false)
const cleanup = ref<HistoricalCleanupPreview>()
const showCleanup = computed(() => report.value?.issues.some(issue =>
  issue.code === 'document-file-missing' || issue.code === 'foreign-vault-registration'))
const errorKey = ref('')
let request: AbortController | undefined

const selected = ref<string[]>([])
const plan = ref<CleanupPlan>()
const candidates = ref<NoteRepairCandidate[]>()
const outcome = ref('')
const migration = ref('')
const eligible = computed(() => {
  const review = cleanup.value
  return review?.pairing === 'paired' && review.complete && (review.protectedCount ?? Infinity)
    < review.foreignImages.total + review.missingNotes.total
})

function closeReview() {
  cleanup.value = undefined
  selected.value = []
}

function selectPage(items: Array<{ selection?: string }>) {
  const ids = items.flatMap(item => item.selection ? [item.selection] : [])
  selected.value = [...new Set([...selected.value, ...ids])]
}

function toggle(id: string | undefined, checked: boolean) {
  if (!id || busy.value) return
  selected.value = checked ? [...selected.value, id] : selected.value.filter(key => key !== id)
}

async function prepare(action: 'plan' | 'missingNotes' | 'foreignImages' | 'recover', resource?: string) {
  const review = cleanup.value
  if (!review || busy.value) return
  const current = new AbortController()
  const { signal } = current
  request = current
  busy.value = true
  errorKey.value = ''
  candidates.value = undefined
  try {
    if (action === 'plan') {
      const response = await repairRequest(CLEANUP_PLAN, { reviewId: review.reviewId, ids: selected.value }, signal)
      const result = await response.json()
      if (!signal.aborted) plan.value = result
    } else if (action === 'recover') {
      const issueId = report.value?.issues.find(item => item.resource === resource && item.code === 'document-file-missing')?.id
      const repair = await (await repairRequest(DATA_REPAIR_PLAN_PATH, { issueId, resource }, signal)).json()
      const result = await (await repairRequest(DATA_REPAIR_CANDIDATES_PATH, { planId: repair.id }, signal)).json()
      if (!result.candidates.length) throw new Error('data-repair-plan-stale')
      if (!signal.aborted) {
        candidates.value = result.candidates
        plan.value = { id: repair.id, expiresAt: repair.expiresAt, images: 0, notes: 1 }
      }
    } else {
      const ids = new Set(selected.value)
      for (let i = 1; i <= Math.ceil(review[action].total / review.pageSize); i++) {
        const page = review.page === i ? review : await previewHistoricalCleanup(i, signal, review.reviewId)
        for (const row of page[action].items) if (row.selection) ids.add(row.selection)
      }
      if (ids.size > CLEANUP_MAX_ROWS) throw new Error('data-repair-backup-too-large')
      if (!signal.aborted) selected.value = [...ids]
    }
  } catch (error) {
    if (signal.aborted) return
    const code = error instanceof Error ? error.message : ''
    errorKey.value = 'data_integrity.cleanup.' + (code === 'data-repair-backup-too-large' ? 'limit'
      : code === 'data-cleanup-review-expired' || code === 'data-repair-plan-stale' ? 'expired' : 'failed')
  } finally {
    if (request === current) {
      busy.value = false
      request = undefined
    }
  }
}

async function finished(count: number) {
  plan.value = undefined
  closeReview()
  report.value = undefined
  await inspect(undefined, count)
}

async function inspect(page?: number, removed?: number) {
  if (busy.value) return
  request?.abort()
  const current = new AbortController()
  request = current
  busy.value = true
  errorKey.value = ''
  if (page === undefined) {
    outcome.value = removed === undefined ? '' : removed ? t('data_integrity.cleanup.done', { count: removed }) : t('data_integrity.cleanup.restored')
    migration.value = ''
  }
  try {
    if (page === undefined) {
      const result = await inspectDataIntegrity(current.signal)
      if (request === current) {
        closeReview()
        report.value = result
        if (removed !== undefined) {
          const refreshed = await previewHistoricalCleanup(1, current.signal)
          if (request !== current) return
          cleanup.value = refreshed
          try {
            const check = await preflightMigrationExport(current.signal)
            if (request === current) migration.value = check.completeExportAvailable ? 'complete' : check.partialExportAvailable ? 'partial' : 'blocked'
          } catch { if (request === current) migration.value = 'unknown' }
        }
      }
    } else {
      const result = await previewHistoricalCleanup(page, current.signal, cleanup.value?.reviewId)
      if (request === current) cleanup.value = result
    }
  } catch (error) {
    if (request === current && !current.signal.aborted) {
      const code = error instanceof Error ? error.message : ''
      if (code === 'data-cleanup-review-expired') closeReview()
      errorKey.value = code === 'data-cleanup-review-expired' ? 'data_integrity.cleanup.expired'
        : code === 'data-integrity-busy' ? 'data_integrity.busy' : 'data_integrity.failed'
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
  statusRequest.abort()
  request?.abort()
  request = undefined
})
</script>

<template>
  <section class="data-integrity" aria-labelledby="data-integrity-title">
    <h3 id="data-integrity-title">{{ t('data_integrity.title') }}</h3>
    <p>{{ t('data_integrity.read_only') }}</p>
    <div v-if="storage" class="data-integrity-action" data-testid="storage-enrollment-status">
      <span>{{ t('data_integrity.enrollment.title') }} · {{ t('data_integrity.enrollment.' + storage.state) }}
        <template v-if="storage.origin === 'owner-enrolled'"> · {{ t('data_integrity.enrollment.owner-enrolled') }}</template>
      </span>
      <NButton v-if="storage.state === 'unpaired' && storage.available" :disabled="busy" @click="enrolling = true">
        {{ t('data_integrity.enrollment.establish') }}
      </NButton>
    </div>
    <StorageEnrollmentDialog v-if="enrolling && storage" :storage="storage" @close="enrolling = false" @done="enrollmentFinished" />

    <div class="data-integrity-action">
      <span>{{ report ? t('data_integrity.last_checked', { time: new Date(report.checkedAt).toLocaleString() }) : '' }}</span>
      <NButton type="primary" :loading="busy" :disabled="busy" @click="inspect()">
        {{ report ? t('data_integrity.check_again') : t('data_integrity.check') }}
      </NButton>
      <NButton v-if="showCleanup && !cleanup" :disabled="busy" @click="inspect(1)">
        {{ t('data_integrity.cleanup.preview') }}
      </NButton>
      <NButton v-if="cleanup" :disabled="busy" @click="closeReview">
        {{ t('data_integrity.cleanup.close') }}
      </NButton>
    </div>
    <DataCleanupConfirmation v-if="plan" :plan="plan" :candidates="candidates" @close="plan = undefined" @done="finished" />
    <p v-if="outcome" role="status" data-testid="cleanup-result">
      {{ outcome }}
      <span v-if="report && report.complete && !report.truncated">
        {{ t('data_integrity.cleanup.remaining', { count: report.domains.reduce((total, domain) => total + domain.issueCount, 0) }) }}
      </span>
      <span v-if="migration">{{ t('data_integrity.cleanup.' + migration) }}</span>
    </p>
    <p v-if="errorKey" role="alert">{{ t(errorKey) }}</p>
    <p v-if="report && !report.complete" role="status">{{ t('data_integrity.incomplete') }}</p>
    <section v-if="cleanup" aria-labelledby="data-cleanup-preview-title">
      <h4 id="data-cleanup-preview-title">{{ t('data_integrity.cleanup.preview') }}</h4>
      <div v-if="eligible" class="data-integrity-action">
        <span>{{ t('data_integrity.cleanup.selected', { count: selected.length }) }}</span>
        <NButton :disabled="busy" @click="selected = []">{{ t('data_integrity.cleanup.clear') }}</NButton>
        <NButton type="primary" :disabled="busy || !selected.length || selected.length > CLEANUP_MAX_ROWS" @click="prepare('plan')">
          {{ t('data_integrity.cleanup.title') }}
        </NButton>
      </div>
      <p v-else role="status">{{ t('data_integrity.cleanup.read_only') }}</p>
      <p v-if="cleanup.protectedCount !== undefined">{{ t('data_integrity.cleanup.protected', { count: cleanup.protectedCount }) }}</p>
      <p v-if="selected.length > CLEANUP_MAX_ROWS">{{ t('data_integrity.cleanup.limit') }}</p>
      <p v-if="cleanup.pairing !== 'paired'">{{ t('data_integrity.cleanup.pairing_required') }}</p>
      <p v-if="!cleanup.complete" role="alert">{{ t('data_integrity.incomplete') }}</p>
      <p>{{ t('data_integrity.cleanup.missing_notes', { count: cleanup.missingNotes.total }) }}</p>
      <NButton v-if="eligible && cleanup.missingNotes.total > cleanup.pageSize" size="small" :disabled="busy"
        @click="selectPage(cleanup.missingNotes.items)">{{ t('data_integrity.cleanup.page') }}</NButton>
      <NButton v-if="eligible && cleanup.missingNotes.total" size="small" :disabled="busy" @click="prepare('missingNotes')">
        {{ t('data_integrity.cleanup.batch') }}
      </NButton>
      <ul class="data-integrity-issues">
        <li v-for="item in cleanup.missingNotes.items" :key="item.resource">
          <NCheckbox v-if="eligible" :disabled="busy || !item.selection"
            :checked="!!item.selection && selected.includes(item.selection)" @update:checked="toggle(item.selection, $event)">
            {{ item.resource ?? t('data_integrity.cleanup.invalid_path') }}
          </NCheckbox>
          <span>{{ t('data_integrity.cleanup.note_tags', { count: item.tagCount }) }}</span>
          <code v-if="!eligible">{{ item.resource }}</code>
          <NButton v-if="item.recoverable" size="small" :disabled="busy" @click="prepare('recover', item.resource)">
            {{ t('data_integrity.cleanup.recover') }}
          </NButton>
          <span v-else>{{ t(item.selection ? 'data_integrity.cleanup.no_source' : 'data_integrity.cleanup.unsure') }}</span>
        </li>
      </ul>
      <p>{{ t('data_integrity.cleanup.foreign_images', { count: cleanup.foreignImages.total }) }}</p>
      <NButton v-if="eligible && cleanup.foreignImages.total > cleanup.pageSize" size="small" :disabled="busy"
        @click="selectPage(cleanup.foreignImages.items)">{{ t('data_integrity.cleanup.page') }}</NButton>
      <NButton v-if="eligible && cleanup.foreignImages.total" size="small" :disabled="busy" @click="prepare('foreignImages')">
        {{ t('data_integrity.cleanup.batch') }}
      </NButton>
      <ul class="data-integrity-issues">
        <li v-for="(item, index) in cleanup.foreignImages.items" :key="index">
          <NCheckbox v-if="eligible" :disabled="busy || !item.selection"
            :checked="!!item.selection && selected.includes(item.selection)" @update:checked="toggle(item.selection, $event)">
            {{ item.resource ?? t('data_integrity.cleanup.invalid_path') }}
          </NCheckbox>
          <span>{{ t('data_integrity.cleanup.' + (item.protection === 'review-required' && !item.selection ? 'unsure' : item.protection)) }}</span>
          <code v-if="!eligible">{{ item.resource ?? t('data_integrity.cleanup.invalid_path') }}</code>
          <details v-if="item.vaultKey"><summary>Vault</summary><code>{{ item.vaultKey }}</code></details>
        </li>
      </ul>
      <NPagination v-if="cleanup.pageCount > 1" simple
        :page="cleanup.page" :page-count="cleanup.pageCount"
        :disabled="busy" @update:page="inspect" />
    </section>
    <ul v-else-if="report" class="data-integrity-domains">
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
              <div v-if="issue.domain === 'attachments' && issue.code === 'image-file-unregistered'">
                <NButton size="small" :disabled="busy" @click="emit('openAttachment', issue.resource)">
                  {{ t('data_integrity.manage_image') }}
                </NButton>
              </div>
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
.data-integrity-issues details { grid-column: 1 / -1; min-width: 0; }
.data-integrity-issues code { grid-column: 1 / -1; color: var(--nuvyn-text-muted); font-size: 0.85em; }
.data-integrity-state, .data-integrity-hint, .data-integrity-action > span { color: var(--nuvyn-text-muted); }
@media (max-width: 560px) { .data-integrity-issues li { grid-template-columns: 1fr; } .data-integrity-issues code { grid-column: 1; } }
</style>
