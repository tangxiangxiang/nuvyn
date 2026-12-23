<script setup lang="ts">
import { ledgerTransactionName, ledgerTransferName, ledgerTransferAccountFlow } from '../../../shared/ledgerTransactionText'
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { NAlert, NButton, NPagination, NSpin } from 'naive-ui'
import type {
  LedgerTransactionCleanupResult,
  LedgerTransactionRecycleBinEntry,
  LedgerTransactionRecycleBinPage,
} from '../../../shared/ledgerProtocol'
import { useConfirm } from '../../composables/useConfirm'
import { useToast } from '../../composables/useToast'
import { listLedgerTransactionRecycleBin } from '../../features/ledger/api'
import { isLedgerApiError, ledgerErrorMessage, ledgerTransactionRecoveryBlockedMessage } from '../../features/ledger/ledgerErrors'
import { useLedgerStore } from '../../features/ledger/ledgerStore'
import { formatLedgerMoney, formatLedgerSignedMoney } from '../../features/ledger/money'
import { ledgerTransactionDisplayMinor, ledgerTransactionPresentationKind } from '../../features/ledger/presentation'
import { formatLedgerTransactionDateTime } from '../../features/ledger/time'

const PAGE_SIZE = 20
const { confirmCancellable } = useConfirm()
const toast = useToast()
const store = useLedgerStore()
const acting = ref(false)
const operationError = ref('')
const cleanupResult = ref<LedgerTransactionCleanupResult | null>(null)
const initialized = ref(true)
let disposed = false
let cancelConfirmation: (() => void) | undefined

const sections = [
  { key: 'recent', label: '可恢复的交易', legacy: false },
  { key: 'legacy', label: '历史删除记录', legacy: true },
] as const

type SectionKey = typeof sections[number]['key']
interface PageState {
  data: LedgerTransactionRecycleBinPage | null
  page: number
  loading: boolean
  error: string
}

const pages = reactive<Record<SectionKey, PageState>>({
  recent: { data: null, page: 1, loading: false, error: '' },
  legacy: { data: null, page: 1, loading: false, error: '' },
})
const groups = sections.map((section) => ({ ...section, state: pages[section.key] }))
const requests = new Map<SectionKey, AbortController>()
const cleanupFailures = computed(() => new Map(cleanupResult.value?.failures.map(({ transactionId, reason }) => [transactionId, reason])))
const cleanupReasons = computed(() => [...new Set(cleanupFailures.value.values())])
const canClear = computed(() => !acting.value && !pages.recent.loading && pages.recent.data?.canClear === true)

async function load(key: SectionKey, page = pages[key].page): Promise<void> {
  requests.get(key)?.abort()
  const controller = new AbortController()
  requests.set(key, controller)
  const state = pages[key]
  state.loading = true
  state.error = ''
  try {
    const data = await listLedgerTransactionRecycleBin({
      legacy: key === 'legacy', limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE,
    }, controller.signal)
    if (controller.signal.aborted) return
    const maxPage = Math.max(1, Math.ceil(data.total / PAGE_SIZE))
    if (page > maxPage) {
      await load(key, maxPage)
      return
    }
    state.data = data
    state.page = page
  } catch (cause) {
    if (controller.signal.aborted) return
    state.data = null
    if (isLedgerApiError(cause) && cause.status === 404) initialized.value = false
    else state.error = ledgerErrorMessage(cause, '交易回收站暂时无法加载。')
  } finally {
    if (requests.get(key) === controller) {
      requests.delete(key)
      state.loading = false
    }
  }
}

function loadLegacy(event: Event): void {
  const details = event.currentTarget as HTMLDetailsElement
  if (details.open && !pages.legacy.data && !pages.legacy.loading) void load('legacy')
}

onMounted(() => { void load('recent') })
onBeforeUnmount(() => {
  disposed = true
  cancelConfirmation?.()
  for (const controller of requests.values()) controller.abort()
})

function title(entry: LedgerTransactionRecycleBinEntry): string {
  const transaction = entry.transaction
  return ledgerTransactionName(transaction.type, transaction.type === 'adjustment' ? undefined : transaction.payee,
    entry.categoryName ?? '', transaction.type === 'transfer' ? transaction.transferKind : undefined)
}

function description(entry: LedgerTransactionRecycleBinEntry): string {
  const transaction = entry.transaction
  if (entry.companionTombstone) return '历史费用记录'
  if (transaction.type === 'transfer') {
    const kind = [ledgerTransferName(transaction.transferKind), ledgerTransferAccountFlow(entry.accountNames[0] ?? '未知账户', entry.accountNames[1] ?? '未知账户')].join(' · ')
    if (transaction.bundle) return `${kind} · 含关联费用或优惠`
    if (transaction.groupId) return `${kind} · 仅显示${transaction.transferKind === 'repayment' ? '本金' : '原始金额'}`
    return kind
  }
  return entry.accountNames[0] ?? ''
}

function amount(entry: LedgerTransactionRecycleBinEntry, currency: string): string {
  const minor = ledgerTransactionDisplayMinor(entry.transaction)
  return entry.transaction.type === 'transfer'
    ? formatLedgerMoney(minor, currency)
    : formatLedgerSignedMoney(minor, currency)
}

async function confirmRemoval(title: string, detail: string, confirmLabel: string): Promise<boolean> {
  const confirmation = confirmCancellable(title, detail, { confirmLabel, cancelLabel: '取消', destructive: true })
  cancelConfirmation = confirmation.cancel
  const confirmed = await confirmation.promise
  cancelConfirmation = undefined
  return confirmed && !disposed
}

async function reloadBin(): Promise<void> {
  await Promise.all([
    load('recent'),
    pages.legacy.data || pages.legacy.loading ? load('legacy') : undefined,
  ])
}

async function act(key: SectionKey, entry: LedgerTransactionRecycleBinEntry, action: 'restore' | 'purge'): Promise<void> {
  if (acting.value || pages[key].loading) return
  acting.value = true
  operationError.value = ''
  cleanupResult.value = null
  try {
    if (action === 'purge') {
      const confirmed = await confirmRemoval(
        `彻底删除「${title(entry)}」？`,
        '此操作不可撤销，交易将永久从账本中移除。',
        '彻底删除',
      )
      if (!confirmed) return
    }
    await store.recoverDeletedTransaction(entry.transaction.id, {
      batchId: entry.batchId,
      expectedVersion: entry.transaction.version,
    }, action)
    if (disposed) return
    toast.success(action === 'restore' ? '交易已恢复' : '交易已彻底删除')
    await reloadBin()
  } catch (cause) {
    if (disposed) return
    operationError.value = ledgerErrorMessage(cause, '操作暂时无法完成，请刷新回收站后重试。')
    await reloadBin()
  } finally {
    acting.value = false
  }
}

async function clearBin(): Promise<void> {
  if (!canClear.value) return
  acting.value = true
  operationError.value = ''
  cleanupResult.value = null
  try {
    if (!await confirmRemoval('清空交易回收站？', '回收站中的可清理交易将被永久删除，此操作不可撤销。', '清空')) return
    const result = await store.clearTransactionRecycleBin()
    if (disposed) return
    cleanupResult.value = result
    if (result.failures.length === 0) toast.success(`已彻底删除 ${result.purgedCount} 笔记录`)
    await reloadBin()
  } catch (cause) {
    if (disposed) return
    operationError.value = ledgerErrorMessage(cause, '回收站清空失败，请稍后重试。')
    await reloadBin()
  } finally {
    acting.value = false
  }
}
</script>

<template>
  <section class="settings-section" aria-labelledby="settings-ledger-recycle-bin-title">
    <header class="settings-section-header">
      <div>
        <h3 id="settings-ledger-recycle-bin-title">交易回收站</h3>
        <p>已删除的交易将在 30 天后自动彻底删除。</p>
      </div>
      <NButton size="small" quaternary :disabled="!canClear" @click="clearBin">清空</NButton>
    </header>
    <div class="settings-section-body recycle-bin-body ledger-scroll-area" tabindex="0">
      <NAlert v-if="operationError" type="error">{{ operationError }}</NAlert>
      <NAlert v-if="cleanupResult?.failures.length" type="warning">
        已彻底删除 {{ cleanupResult.purgedCount }} 笔，{{ cleanupResult.failures.length }} 笔未清理。
        {{ cleanupReasons.map(ledgerTransactionRecoveryBlockedMessage).join(' ') }}
      </NAlert>
      <p v-if="!initialized" class="recycle-bin-muted">请先完成账本初始化。</p>
      <template v-else>
        <component
          :is="section.legacy ? 'details' : 'section'"
          v-for="section in groups"
          :key="section.key"
          class="settings-card recycle-bin-group"
          @toggle="section.legacy && loadLegacy($event)"
        >
          <summary v-if="section.legacy">{{ section.label }}</summary>
          <h4 v-else class="settings-card-title">{{ section.label }}</h4>
          <p v-if="section.legacy" class="recycle-bin-muted">这些记录缺少可验证的恢复批次，符合条件的记录可以彻底删除。</p>
          <NSpin :show="section.state.loading">
            <div v-if="section.state.error" class="recycle-bin-error">
              <p role="alert">{{ section.state.error }}</p>
              <NButton size="small" @click="load(section.key)">重试</NButton>
            </div>
            <template v-else-if="section.state.data">
              <ul v-if="section.state.data.entries.length" class="recycle-bin-entries">
                <li v-for="entry in section.state.data.entries" :key="entry.transaction.id" class="recycle-bin-row">
                  <div class="recycle-bin-info">
                    <strong>
                      {{ title(entry) }} ·
                      <span class="recycle-bin-amount" :class="`is-${ledgerTransactionPresentationKind(entry.transaction)}`">{{ amount(entry, section.state.data.currency) }}</span>
                    </strong>
                    <span>{{ [description(entry), formatLedgerTransactionDateTime(entry.transaction.occurredAt, section.state.data.timezone)].filter(Boolean).join(' · ') }}</span>
                    <span>
                      删除于 {{ formatLedgerTransactionDateTime(entry.transaction.deletedAt, section.state.data.timezone) }}
                      · {{ entry.remainingDays > 0 ? `剩余 ${entry.remainingDays} 天` : '已到期' }}
                    </span>
                    <span v-if="entry.purgeBlockedReason">{{ ledgerTransactionRecoveryBlockedMessage(entry.purgeBlockedReason) }}</span>
                    <span v-else-if="cleanupFailures.has(entry.transaction.id)">{{ ledgerTransactionRecoveryBlockedMessage(cleanupFailures.get(entry.transaction.id)) }}</span>
                  </div>
                  <div class="recycle-bin-actions">
                    <NButton
                      v-if="!section.legacy"
                      size="small"
                      secondary
                      :aria-label="`恢复交易：${title(entry)}`"
                      :disabled="acting || section.state.loading || entry.remainingDays === 0 || (entry.purgeBlockedReason !== null && entry.purgeBlockedReason !== 'adjustment-history')"
                      @click="act(section.key, entry, 'restore')"
                    >恢复</NButton>
                    <NButton
                      size="small"
                      secondary
                      type="error"
                      :aria-label="`彻底删除交易：${title(entry)}`"
                      :disabled="acting || section.state.loading || entry.purgeBlockedReason !== null"
                      @click="act(section.key, entry, 'purge')"
                    >彻底删除</NButton>
                  </div>
                </li>
              </ul>
              <p v-else class="recycle-bin-muted">暂无记录</p>
              <NPagination
                v-if="section.state.data.total > PAGE_SIZE"
                size="small"
                :page="section.state.page"
                :page-size="PAGE_SIZE"
                :page-slot="5"
                :item-count="section.state.data.total"
                :disabled="acting || section.state.loading"
                @update:page="load(section.key, $event)"
              />
            </template>
            <p v-else-if="section.state.loading" class="recycle-bin-muted">正在加载…</p>
          </NSpin>
        </component>
      </template>
    </div>
  </section>
</template>

<style scoped>
.settings-section { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.recycle-bin-body { display: flex; min-height: 0; flex-direction: column; gap: 12px; overflow-y: auto; }
.recycle-bin-group { min-width: 0; }
.recycle-bin-group summary { cursor: pointer; color: var(--text-h); }
.recycle-bin-muted, .recycle-bin-info > span { color: var(--text-muted); font-size: .78rem; }
.recycle-bin-amount.is-income { color: var(--nuvyn-positive, var(--accent)); }
.recycle-bin-amount.is-expense { color: var(--nuvyn-negative, var(--text-h)); }
.recycle-bin-amount.is-repayment { color: var(--ledger-repayment); }
.recycle-bin-error { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.recycle-bin-entries { margin: 0; padding: 0; list-style: none; }
.recycle-bin-row { display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 10px 0; }
.recycle-bin-row + .recycle-bin-row { border-top: 1px solid var(--border); }
.recycle-bin-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
.recycle-bin-actions { display: flex; flex: 0 0 auto; flex-wrap: wrap; gap: 6px; }
@media (max-width: 560px) {
  .recycle-bin-row { align-items: flex-start; flex-wrap: wrap; }
}
</style>
