<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NCheckbox, NPagination } from 'naive-ui'
import { Check, ChevronRight } from '@vicons/tabler'
import type { DataIntegrityIssue, DataIntegrityReport, HistoricalCleanupPreview } from '../../../shared/dataIntegrity'
import DataCleanupConfirmation from './DataCleanupConfirmation.vue'
import StorageEnrollmentDialog from './StorageEnrollmentDialog.vue'
import { readStorageEnrollment } from '../../lib/owner-enrollment'
import type { StorageEnrollmentStatus } from '../../../shared/dataIntegrity'
import { CLEANUP_MAX_ROWS, CLEANUP_PLAN, DATA_REPAIR_PLAN_PATH, DATA_REPAIR_CANDIDATES_PATH, isLegacyDiaryRegistrationIssue, type CleanupPlan, type NoteRepairCandidate } from '../../../shared/dataIntegrity'
import { preflightMigrationExport } from '../../lib/instance-migration'
import { inspectDataIntegrity, previewHistoricalCleanup, repairRequest } from '../../lib/data-integrity'
import { useI18n } from '../../composables/useI18n'

const { t, locale } = useI18n()
const emit = defineEmits<{ openAttachment: [path: string] }>()
const report = ref<DataIntegrityReport>()
const storage = ref<StorageEnrollmentStatus>()
const enrolling = ref(false)
const storageLoading = ref(true)
const statusRequest = new AbortController()
async function refreshStorage() {
  try {
    const status = await readStorageEnrollment(statusRequest.signal)
    if (!statusRequest.signal.aborted) storage.value = status
  } catch {
    if (!statusRequest.signal.aborted) storage.value = undefined
  } finally {
    if (!statusRequest.signal.aborted) storageLoading.value = false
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
const checking = ref(false)
const checkFailed = ref(false)
const complete = computed(() => !!report.value?.complete && !report.value.truncated && !checking.value && !checkFailed.value)
const domains = computed(() => {
  const current = report.value
  return current?.domains.map(domain => {
    const issues = current.issues.filter(issue => issue.domain === domain.domain)
    const clean = complete.value && domain.status === 'clean' && !domain.issueCount && !issues.length
    const label = clean ? t('data_integrity.domain_status.clean')
      : domain.issueCount || issues.length || domain.status === 'issues'
        ? t(`data_integrity.domain_status.${domain.status === 'not-verified' ? 'not-verified' : 'issues'}`, { count: domain.issueCount })
        : t('data_integrity.domain_unverified')
    return { ...domain, issues, clean, label }
  }) ?? []
})
const healthy = computed(() => complete.value && report.value?.issues.length === 0
  && domains.value.length > 0 && domains.value.every(domain => domain.clean))
const pairingHint = computed(() => {
  const state = storage.value
  if (state?.state === 'paired' && state.origin) return t('data_integrity.enrollment.' + state.origin)
  if (state?.state === 'unpaired' && !state.available) return t('data_integrity.enrollment.unavailable_hint')
  if (state?.state === 'unverified' || state?.state === 'mismatched' || state?.state === 'incomplete') {
    return t('data_integrity.enrollment.' + state.state + '_hint')
  }
  return ''
})
const cleanup = ref<HistoricalCleanupPreview>()
const showCleanup = computed(() => !checking.value && !checkFailed.value && report.value?.issues.some(issue =>
  issue.code === 'document-file-missing' || issue.code === 'foreign-vault-registration' || isLegacyDiaryRegistrationIssue(issue)))
const errorKey = ref('')
let request: AbortController | undefined

const selected = ref<string[]>([])
const plan = ref<CleanupPlan>()
const candidates = ref<NoteRepairCandidate[]>()
const outcome = ref('')
const migration = ref('')
// A current report is not authorization. The server's review still has to
// verify pairing and identify which records are safe to clean up or restore.
const canModify = computed(() => showCleanup.value && complete.value
  && !report.value?.issues.some(issue => issue.severity === 'critical'
    && !(cleanup.value?.legacyDiaryOnly && isLegacyDiaryRegistrationIssue(issue)))
  && cleanup.value?.pairing === 'paired' && cleanup.value.complete)
const eligible = computed(() => {
  const review = cleanup.value
  return canModify.value && !!review && (review.protectedCount ?? Infinity)
    < review.foreignImages.total + review.missingNotes.total
})

function closePlan() {
  plan.value = undefined
  candidates.value = undefined
}

function closeReview() {
  closePlan()
  cleanup.value = undefined
  selected.value = []
}

function selectPage(items: Array<{ selection?: string }>) {
  if (busy.value || !eligible.value) return
  const ids = items.flatMap(item => item.selection ? [item.selection] : [])
  selected.value = [...new Set([...selected.value, ...ids])]
}

function toggle(id: string | undefined, checked: boolean) {
  if (!id || busy.value || !eligible.value) return
  selected.value = checked ? [...selected.value, id] : selected.value.filter(key => key !== id)
}

async function prepare(action: 'plan' | 'missingNotes' | 'foreignImages' | 'recover', resource?: string) {
  const review = cleanup.value
  if (!review || busy.value || !canModify.value) return
  if (action === 'recover') {
    if (!review.missingNotes.items.some(item => item.resource === resource && item.recoverable)) return
  } else if (!eligible.value || (action === 'plan' && (!selected.value.length || selected.value.length > CLEANUP_MAX_ROWS))) return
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
  report.value = undefined
  await inspect(undefined, count)
}

async function inspect(page?: number, removed?: number) {
  if (busy.value || (page !== undefined && !showCleanup.value)) return
  request?.abort()
  const current = new AbortController()
  request = current
  busy.value = true
  errorKey.value = ''
  let inspected = false
  if (page === undefined) {
    checking.value = true
    closeReview()
    outcome.value = removed === undefined ? '' : removed ? t('data_integrity.cleanup.done', { count: removed }) : t('data_integrity.cleanup.restored')
    migration.value = ''
  }
  try {
    if (page === undefined) {
      const result = await inspectDataIntegrity(current.signal)
      if (request === current) {
        inspected = true
        checkFailed.value = false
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
      if (page === undefined && !inspected) checkFailed.value = true
      const code = error instanceof Error ? error.message : ''
      if (code === 'data-cleanup-review-expired') closeReview()
      errorKey.value = code === 'data-cleanup-review-expired' ? 'data_integrity.cleanup.expired'
        : code === 'data-integrity-busy' ? 'data_integrity.busy' : 'data_integrity.failed'
    }
  } finally {
    if (request === current) {
      request = undefined
      busy.value = false
      if (page === undefined) checking.value = false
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
  <div class="data-integrity">
    <section class="data-integrity-area" aria-labelledby="storage-pairing-title" data-testid="storage-enrollment-status">
      <div class="data-integrity-row">
        <div>
          <h3 id="storage-pairing-title">{{ t('data_integrity.enrollment.title') }}</h3>
          <p v-if="pairingHint" class="data-integrity-hint">{{ pairingHint }}</p>
        </div>
        <div class="data-integrity-actions">
          <span class="data-integrity-status" :class="{ 'is-positive': storage?.state === 'paired' }">
            <Check v-if="storage?.state === 'paired'" aria-hidden="true" />
            {{ t(storage ? 'data_integrity.enrollment.' + storage.state
              : storageLoading ? 'data_integrity.enrollment.loading' : 'data_integrity.enrollment.status_unavailable') }}
          </span>
          <NButton v-if="storage?.state === 'unpaired' && storage.available" size="small" :disabled="busy" @click="enrolling = true">
            {{ t('data_integrity.enrollment.establish') }}
          </NButton>
        </div>
      </div>
      <StorageEnrollmentDialog v-if="enrolling && storage" :storage="storage" @close="enrolling = false" @done="enrollmentFinished" />
    </section>

    <section class="data-integrity-area" aria-labelledby="instance-integrity-title" :aria-busy="checking">
      <div class="data-integrity-row">
        <div>
          <div class="data-integrity-heading">
            <h3 id="instance-integrity-title">{{ t('data_integrity.instance_title') }}</h3>
            <span v-if="healthy" class="data-integrity-status is-positive" role="status">
              <Check aria-hidden="true" />
              {{ t('data_integrity.healthy') }}
            </span>
          </div>
          <p class="data-integrity-hint">
            {{ report ? t('data_integrity.last_checked', { time: new Date(report.checkedAt).toLocaleString(locale) }) : t('data_integrity.instance_description') }}
          </p>
        </div>
        <div class="data-integrity-actions">
          <NButton type="primary" size="small" :loading="busy" :disabled="busy" @click="inspect()">
            {{ report ? t('data_integrity.check_again') : t('data_integrity.check') }}
          </NButton>
        </div>
      </div>
      <div v-if="showCleanup" class="data-integrity-result data-integrity-row">
        <div class="data-integrity-actions">
          <NButton v-if="!cleanup" size="small" :disabled="busy" @click="inspect(1)">
            {{ t('data_integrity.cleanup.preview') }}
          </NButton>
          <NButton v-else size="small" :disabled="busy" @click="closeReview">
            {{ t('data_integrity.cleanup.close') }}
          </NButton>
        </div>
      </div>
      <DataCleanupConfirmation v-if="plan && canModify" :plan="plan" :candidates="candidates" @close="closePlan" @done="finished" />
      <p v-if="outcome" role="status" data-testid="cleanup-result">
        {{ outcome }}
        <span v-if="report && report.complete && !report.truncated">
          {{ t('data_integrity.cleanup.remaining', { count: report.domains.reduce((total, domain) => total + domain.issueCount, 0) }) }}
        </span>
        <span v-if="migration">{{ t('data_integrity.cleanup.' + migration) }}</span>
      </p>
      <p v-if="errorKey" role="alert">{{ t(errorKey) }}</p>
      <p v-if="report && (!report.complete || report.truncated)" role="status">{{ t('data_integrity.incomplete') }}</p>
      <section v-if="cleanup && showCleanup" class="data-integrity-review" aria-labelledby="data-cleanup-preview-title">
        <h4 id="data-cleanup-preview-title">{{ t('data_integrity.cleanup.preview') }}</h4>
        <div v-if="eligible" class="data-integrity-row">
          <span class="data-integrity-hint">{{ t('data_integrity.cleanup.selected', { count: selected.length }) }}</span>
          <div class="data-integrity-actions">
            <NButton v-if="selected.length" size="small" :disabled="busy" @click="selected = []">{{ t('data_integrity.cleanup.clear') }}</NButton>
            <NButton type="primary" size="small" :disabled="busy || !selected.length || selected.length > CLEANUP_MAX_ROWS" @click="prepare('plan')">
              {{ t('data_integrity.cleanup.title') }}
            </NButton>
          </div>
        </div>
        <p v-else role="status">{{ t('data_integrity.cleanup.read_only') }}</p>
        <p v-if="cleanup.protectedCount !== undefined">{{ t('data_integrity.cleanup.protected', { count: cleanup.protectedCount }) }}</p>
        <p v-if="selected.length > CLEANUP_MAX_ROWS">{{ t('data_integrity.cleanup.limit') }}</p>
        <p v-if="cleanup.pairing !== 'paired'">{{ t('data_integrity.cleanup.pairing_required') }}</p>
        <p v-if="!cleanup.complete && (!report || (report.complete && !report.truncated))" role="alert">
          {{ t('data_integrity.incomplete') }}
        </p>
        <div class="data-integrity-row data-integrity-review-group">
          <h5>{{ t(cleanup.legacyDiaryOnly ? 'data_integrity.cleanup.note_registrations' : 'data_integrity.cleanup.missing_notes', { count: cleanup.missingNotes.total }) }}</h5>
          <div v-if="eligible" class="data-integrity-actions">
            <NButton v-if="cleanup.missingNotes.total > cleanup.pageSize" size="small" :disabled="busy"
              @click="selectPage(cleanup.missingNotes.items)">{{ t('data_integrity.cleanup.page') }}</NButton>
            <NButton v-if="cleanup.missingNotes.total" size="small" :disabled="busy" @click="prepare('missingNotes')">
              {{ t('data_integrity.cleanup.batch') }}
            </NButton>
          </div>
        </div>
        <ul class="data-integrity-issues">
          <li v-for="item in cleanup.missingNotes.items" :key="item.resource">
            <NCheckbox v-if="eligible" :disabled="busy || !item.selection"
              :checked="!!item.selection && selected.includes(item.selection)" @update:checked="toggle(item.selection, $event)">
              {{ item.resource ?? t('data_integrity.cleanup.invalid_path') }}
            </NCheckbox>
            <span>{{ t('data_integrity.cleanup.note_tags', { count: item.tagCount }) }}</span>
            <code v-if="!eligible">{{ item.resource }}</code>
            <span v-if="item.legacyDiary">{{ t('data_integrity.cleanup.legacy_diary_item') }}</span>
            <NButton v-if="canModify && item.recoverable" class="data-integrity-issue-action" size="small" :disabled="busy" @click="prepare('recover', item.resource)">
              {{ t('data_integrity.cleanup.recover') }}
            </NButton>
            <span v-else>{{ t(item.legacyDiaryProtection ? 'data_integrity.cleanup.legacy_diary_' + item.legacyDiaryProtection
              : item.selection ? (item.legacyDiary ? 'data_integrity.cleanup.legacy_diary_eligible' : 'data_integrity.cleanup.no_source')
                : 'data_integrity.cleanup.unsure') }}</span>
          </li>
        </ul>
        <div class="data-integrity-row data-integrity-review-group">
          <h5>{{ t('data_integrity.cleanup.foreign_images', { count: cleanup.foreignImages.total }) }}</h5>
          <div v-if="eligible && !cleanup.legacyDiaryOnly" class="data-integrity-actions">
            <NButton v-if="cleanup.foreignImages.total > cleanup.pageSize" size="small" :disabled="busy"
              @click="selectPage(cleanup.foreignImages.items)">{{ t('data_integrity.cleanup.page') }}</NButton>
            <NButton v-if="cleanup.foreignImages.total" size="small" :disabled="busy" @click="prepare('foreignImages')">
              {{ t('data_integrity.cleanup.batch') }}
            </NButton>
          </div>
        </div>
        <ul class="data-integrity-issues">
          <li v-for="(item, index) in cleanup.foreignImages.items" :key="index">
            <NCheckbox v-if="eligible && !cleanup.legacyDiaryOnly" :disabled="busy || !item.selection"
              :checked="!!item.selection && selected.includes(item.selection)" @update:checked="toggle(item.selection, $event)">
              {{ item.resource ?? t('data_integrity.cleanup.invalid_path') }}
            </NCheckbox>
            <span>{{ t('data_integrity.cleanup.' + (item.protection === 'review-required' && !item.selection ? 'unsure' : item.protection)) }}</span>
            <code v-if="!eligible || cleanup.legacyDiaryOnly">{{ item.resource ?? t('data_integrity.cleanup.invalid_path') }}</code>
            <details v-if="item.vaultKey"><summary>Vault</summary><code>{{ item.vaultKey }}</code></details>
          </li>
        </ul>
        <div v-if="cleanup.pageCount > 1" class="data-integrity-actions">
          <NPagination simple :page="cleanup.page" :page-count="cleanup.pageCount"
            :disabled="busy" @update:page="inspect" />
        </div>
      </section>
      <ul v-else-if="report" class="data-integrity-domains">
        <li v-for="domain in domains" :key="domain.domain">
          <details v-if="domain.issues.length">
            <summary>
              <span>{{ t(`data_integrity.domain.${domain.domain}`) }}</span>
              <span class="data-integrity-status">
                {{ domain.label }}
                <ChevronRight class="data-integrity-chevron" aria-hidden="true" />
              </span>
            </summary>
            <ul class="data-integrity-issues">
              <li v-for="issue in domain.issues" :key="issue.id">
                <span>{{ describeIssue(issue) }}</span>
                <span class="data-integrity-state">{{ statusLabel(issue.status) }} · {{ issue.occurrences }}</span>
                <code>{{ issue.resource }}</code>
                <div v-if="issue.domain === 'attachments' && issue.code === 'image-file-unregistered'" class="data-integrity-issue-action">
                  <NButton size="small" :disabled="busy" @click="emit('openAttachment', issue.resource)">
                    {{ t('data_integrity.manage_image') }}
                  </NButton>
                </div>
              </li>
            </ul>
          </details>
          <div v-else class="data-integrity-clean">
            <span>{{ t(`data_integrity.domain.${domain.domain}`) }}</span>
            <span v-if="domain.clean" class="data-integrity-status is-positive">
              <Check aria-hidden="true" />
              <span class="sr-only">{{ domain.label }}</span>
            </span>
            <span v-else class="data-integrity-status">{{ domain.label }}</span>
          </div>
        </li>
      </ul>
    </section>

    <section class="data-integrity-area" aria-labelledby="note-reference-check-title">
      <div class="data-integrity-row">
        <div>
          <h3 id="note-reference-check-title">{{ t('data_integrity.note_reference_title') }}</h3>
          <p class="data-integrity-hint">{{ t('data_integrity.note_reference_description') }}</p>
        </div>
        <div class="data-integrity-actions"><slot name="note-reference-action" /></div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.data-integrity { max-width: 48rem; overflow-wrap: anywhere; }
.data-integrity-area + .data-integrity-area { border-top: 1px solid var(--nuvyn-border); margin-top: 16px; padding-top: 16px; }
.data-integrity-area h3, .data-integrity-area h4, .data-integrity-area h5 { margin: 0; }
.data-integrity-area h3 { font-size: 0.94rem; font-weight: 600; }
.data-integrity-area h5 { font-size: 0.88rem; font-weight: 600; }
.data-integrity-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
.data-integrity-hint { margin: 4px 0 0; font-size: 0.85rem; }
.data-integrity-row, .data-integrity-clean, .data-integrity summary {
  display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap;
}
.data-integrity-actions { margin-inline-start: auto; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; max-width: 100%; }
.data-integrity-actions :deep(.n-button) { height: auto; min-height: var(--n-height); max-width: 100%; white-space: normal; }
.data-integrity-actions :deep(.n-button__content) { white-space: normal; }
.data-integrity-status { display: inline-flex; align-items: center; justify-content: flex-end; gap: 5px; }
.data-integrity-status svg { width: 15px; height: 15px; flex: none; }
.data-integrity-status.is-positive { color: var(--nuvyn-positive); }
.data-integrity-result, .data-integrity-review { margin-top: 12px; }
.data-integrity-review { display: grid; gap: 8px; }
.data-integrity-review p { margin: 0; }
.data-integrity-review > h4 { font-size: .9rem; font-weight: 600; }
.data-integrity-review-group { margin-top: 12px; }
.data-integrity-domains { list-style: none; margin: 8px 0 0; padding: 0; }
.data-integrity-domains > li { padding: 7px 0; }
.data-integrity-domains > li + li { border-top: 1px solid var(--nuvyn-border); }
.data-integrity summary { cursor: pointer; list-style: none; }
.data-integrity summary::-webkit-details-marker { display: none; }
.data-integrity details[open] > summary .data-integrity-chevron { transform: rotate(90deg); }
.data-integrity-issues { list-style: none; margin: 4px 0 0; padding: 0 0 0 12px; }
.data-integrity-review > .data-integrity-issues { margin: 0; padding-inline-start: 0; }
.data-integrity-issues li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; padding: 7px 0; }
.data-integrity-issues details, .data-integrity-issue-action { grid-column: 1 / -1; min-width: 0; }
.data-integrity-issue-action { justify-self: end; }
.data-integrity-issues code { grid-column: 1 / -1; color: var(--nuvyn-text-muted); font-size: 0.85em; }
.data-integrity-state, .data-integrity-hint, .data-integrity-status { color: var(--nuvyn-text-muted); }
@media (max-width: 560px) { .data-integrity-issues li { grid-template-columns: minmax(0, 1fr); } }
</style>
