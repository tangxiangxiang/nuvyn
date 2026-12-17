<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { NButton, NCard, NIcon, NInput, NModal } from 'naive-ui'
import { Microphone, PlayerStop, X } from '@vicons/tabler'
import { LEDGER_BOOKKEEPING_INPUT_LIMIT, type LedgerBookkeepingDraft } from '../../../shared/ledgerBookkeeping'
import { recognizeLedgerBookkeeping } from '../../features/ledger/api'
import { isLedgerApiError } from '../../features/ledger/ledgerErrors'

import { useConfirm } from '../../composables/useConfirm'
import { useLedgerVoice } from '../../features/ledger/useLedgerVoice'

const emit = defineEmits<{ close: []; manual: []; draft: [draft: LedgerBookkeepingDraft] }>()
const text = ref('')
const busy = ref(false)
const error = ref('')
let request: AbortController | null = null
const { confirmCancellable } = useConfirm()
const { phase, seconds, cancel: cancelVoice, start, stop } = useLedgerVoice(transcript => {
  const combined = text.value.trim() ? `${text.value}\n${transcript}` : transcript
  if (combined.length > LEDGER_BOOKKEEPING_INPUT_LIMIT) {
    error.value = '原有文字与转录超过字数上限，已保留原文。请缩短后重试。'
    return
  }
  text.value = combined
}, message => { error.value = message }, async (target, signal) => {
  if (signal.aborted) return false
  const pending = confirmCancellable('使用语音识别？', `录音将发送至 ${target} 转写，Nuvyn 不保存录音。`)
  signal.addEventListener('abort', pending.cancel, { once: true })
  try { return await pending.promise } finally { signal.removeEventListener('abort', pending.cancel) }
})

function toggleRecording(): void {
  if (busy.value) return
  if (phase.value === 'recording') stop()
  else if (phase.value === 'idle') {
    error.value = ''
    void start()
  }
}

function cancel(): void {
  cancelVoice()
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
  if (request || phase.value !== 'idle' || !text.value.trim()) return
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
        <div class="ledger-bookkeeping-input" :class="{ 'ledger-bookkeeping-input-active': phase !== 'idle' }">
          <NInput
            v-model:value="text" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }"
            :maxlength="LEDGER_BOOKKEEPING_INPUT_LIMIT" :disabled="busy || phase !== 'idle'"
            :input-props="{ 'aria-label': '交易描述' }" placeholder="今天午餐花了25元，用微信支付"
          />
          <div v-if="phase !== 'idle'" class="ledger-bookkeeping-voice-status">
            <span role="status">{{ phase === 'recording' ? '正在录音' : phase === 'permission' ? '等待麦克风权限' : '正在转写' }}</span>
            <span v-if="phase === 'recording'" class="ledger-bookkeeping-clock">00:{{ String(seconds).padStart(2, '0') }} / 00:30</span>
            <span v-if="phase === 'recording'" class="ledger-bookkeeping-privacy">结束后上传转写，Nuvyn 不保存录音。</span>
          </div>
        </div>
        <p v-if="error" class="ledger-bookkeeping-error" role="alert">{{ error }}</p>
        <div class="ledger-bookkeeping-actions">
          <NButton
            class="ledger-bookkeeping-mic" attr-type="button" size="small" :bordered="false"
            :disabled="busy || phase === 'permission' || phase === 'transcribing'"
            :aria-label="phase === 'recording' ? '结束录音并转写' : '开始录音'"
            :title="phase === 'recording' ? '结束录音并转写' : '开始录音'"
            @click="toggleRecording"
          >
            <NIcon aria-hidden="true" :size="18"><PlayerStop v-if="phase === 'recording'" /><Microphone v-else /></NIcon>
          </NButton>
          <NButton v-if="phase !== 'idle'" class="ledger-secondary-button" attr-type="button" size="small" @click="cancelVoice">取消语音</NButton>
          <NButton v-else-if="error" class="ledger-secondary-button" attr-type="button" size="small" @click="manual">手动记账</NButton>
          <NButton class="ledger-primary-button" attr-type="submit" type="primary" size="small" :loading="busy || phase === 'transcribing'" :disabled="busy || phase !== 'idle' || !text.trim()">识别</NButton>
        </div>
      </form>
    </NCard>
  </NModal>
</template>

<style scoped>
.ledger-bookkeeping-form { display: grid; gap: 12px; }
.ledger-bookkeeping-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.ledger-bookkeeping-mic { margin-inline-end: auto; }
.ledger-bookkeeping-input { position: relative; }
.ledger-bookkeeping-input-active :deep(textarea) { visibility: hidden; }
.ledger-bookkeeping-voice-status {
  position: absolute; inset: 0; display: flex; flex-wrap: wrap; align-content: center;
  align-items: center; column-gap: 8px; row-gap: 3px; padding: 8px 12px; pointer-events: none;
}
.ledger-bookkeeping-clock { font-variant-numeric: tabular-nums; }
.ledger-bookkeeping-privacy { flex-basis: 100%; font-size: .75rem; }
.ledger-bookkeeping-error { color: var(--nuvyn-color-danger, #b42318); margin: 0; font-size: .86rem; }
</style>
