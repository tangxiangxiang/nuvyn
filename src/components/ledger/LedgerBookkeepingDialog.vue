<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { NButton, NCard, NIcon, NInput, NModal } from 'naive-ui'
import { X } from '@vicons/tabler'
import { LEDGER_BOOKKEEPING_INPUT_LIMIT, type LedgerBookkeepingDraft } from '../../../shared/ledgerBookkeeping'
import { recognizeLedgerBookkeeping } from '../../features/ledger/api'
import { isLedgerApiError } from '../../features/ledger/ledgerErrors'

const emit = defineEmits<{ close: []; manual: []; draft: [draft: LedgerBookkeepingDraft] }>()
const text = ref('')
const busy = ref(false)
const error = ref('')
let request: AbortController | null = null

function cancel(): void {
  const current = request
  request = null
  current?.abort()
}

onBeforeUnmount(cancel)

function close(): void {
  cancel()
  emit('close')
}

function manual(): void {
  cancel()
  emit('manual')
}

const errors: Record<string, string> = {
  'ledger-bookkeeping-unconfigured': '请先在 AI 设置中配置默认模型。',
  'ledger-bookkeeping-timeout': '识别超时，请重试或手动记账。',
  'ledger-bookkeeping-invalid-result': '未能识别出一笔交易，请调整描述或手动记账。',
  'ledger-bookkeeping-unavailable': '当前账本无法使用 AI 记账，请手动记账。',
  'ledger-bookkeeping-invalid-input': '请输入一笔交易的简短描述。',
}

async function recognize(): Promise<void> {
  if (request || !text.value.trim()) return
  const current = new AbortController()
  request = current
  busy.value = true
  error.value = ''
  try {
    const draft = await recognizeLedgerBookkeeping(text.value.trim(), current.signal)
    if (request === current && !current.signal.aborted) emit('draft', draft)
  } catch (cause) {
    if (request !== current || current.signal.aborted) return
    error.value = (isLedgerApiError(cause) ? errors[cause.code] : undefined) ?? '识别失败，请重试或手动记账。'
  } finally {
    if (request === current) {
      request = null
      busy.value = false
    }
  }
}
</script>

<template>
  <NModal :show="true" :mask-closable="false" :on-esc="close" :on-update-show="value => { if (!value) close() }">
    <NCard
      class="ledger-transaction-modal ledger-scroll-area ledger-bookkeeping-dialog"
      size="small" :bordered="false" role="dialog" aria-modal="true" aria-labelledby="ledger-bookkeeping-title"
    >
      <template #header>
        <h2 id="ledger-bookkeeping-title" class="ledger-transaction-modal-title">AI 记账</h2>
      </template>
      <template #header-extra>
        <NButton class="ledger-close-button" attr-type="button" size="small" :bordered="false" aria-label="关闭 AI 记账" @click="close">
          <NIcon aria-hidden="true" :size="18"><X /></NIcon>
        </NButton>
      </template>
      <form class="ledger-bookkeeping-form" :aria-busy="busy" @submit.prevent="recognize">
        <NInput
          v-model:value="text" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }"
          :maxlength="LEDGER_BOOKKEEPING_INPUT_LIMIT" :disabled="busy"
          :input-props="{ 'aria-label': '交易描述' }" placeholder="今天午餐花了25元，用微信支付"
        />
        <p v-if="error" class="ledger-bookkeeping-error" role="alert">{{ error }}</p>
        <div class="ledger-bookkeeping-actions">
          <NButton v-if="error" class="ledger-secondary-button" attr-type="button" size="small" @click="manual">手动记账</NButton>
          <NButton class="ledger-primary-button" attr-type="submit" type="primary" size="small" :loading="busy" :disabled="busy || !text.trim()">识别</NButton>
        </div>
      </form>
    </NCard>
  </NModal>
</template>

<style scoped>
.ledger-bookkeeping-form { display: grid; gap: 12px; }
.ledger-bookkeeping-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.ledger-bookkeeping-error { color: var(--nuvyn-color-danger, #b42318); margin: 0; font-size: .86rem; }
</style>
