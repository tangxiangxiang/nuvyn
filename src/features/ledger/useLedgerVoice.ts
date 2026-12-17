import { onBeforeUnmount, onMounted, ref } from 'vue'
import {
  LEDGER_VOICE_MAX_BYTES, LEDGER_VOICE_MAX_SECONDS, ledgerVoiceMime,
} from '../../../shared/ledgerVoice'
import { useI18n } from '../../composables/useI18n'
import { speechOffer } from '../../lib/speech-api'
import type { SpeechSelection } from '../../../shared/speechProtocol'
import { transcribeLedgerBookkeeping } from './api'
import { isLedgerApiError } from './ledgerErrors'
import { ledgerVoiceWav } from './ledgerVoiceWav'

const recordingTypes = ['audio/mp4;codecs=mp4a.40.2', 'audio/ogg;codecs=opus', 'audio/mpeg', 'audio/mp4']
type Phase = 'idle' | 'permission' | 'recording' | 'transcribing'
type Recording = {
  controller: AbortController
  stream?: MediaStream
  recorder?: MediaRecorder
  chunks: Blob[]
  bytes: number
  startedAt: number
  selection?: SpeechSelection
  timer?: ReturnType<typeof setInterval>
  limit?: ReturnType<typeof setTimeout>
}

const errors: Record<string, string> = {
  'ledger-voice-empty': '没有录到音频，请重试。',
  'ledger-voice-format': '当前录音格式暂不支持，可继续输入文字。',
  'ledger-voice-too-large': '录音过大，请缩短后重试。',
  'ledger-voice-unconfigured': '请先在 AI 设置的语音服务中设定默认识别服务。',
  'ledger-voice-profile-changed': '识别服务已变化，请重新录音。',
  'ledger-voice-timeout': '转写超时，可重新录音或继续输入文字。',
  'ledger-voice-no-transcript': '未收到可用的转录文字，请重试。',
  'ledger-voice-busy': '还有一段录音正在转写，请稍后再试。',
}

const providerErrors = {
  'speech-provider-credentials': 'settings.speech_test_credentials',
  'speech-provider-model': 'settings.speech_test_model',
  'speech-provider-rate-limited': 'settings.speech_test_rate',
  'speech-provider-invalid-transcript': 'settings.speech_test_transcript',
} as const

export function useLedgerVoice(onTranscript: (text: string) => void, onError: (message: string) => void, confirmUpload: (target: string, signal: AbortSignal) => Promise<boolean>) {
  const { t } = useI18n()
  const phase = ref<Phase>('idle')
  const seconds = ref(0)
  let current: Recording | null = null

  function release(job: Recording) {
    clearInterval(job.timer)
    clearTimeout(job.limit)
    job.stream?.getTracks().forEach(track => track.stop())
    job.stream = undefined
  }

  function cancel() {
    const job = current
    current = null
    phase.value = 'idle'
    seconds.value = 0
    if (!job) return
    job.controller.abort()
    if (job.recorder) {
      job.recorder.ondataavailable = null
      job.recorder.onstop = null
      job.recorder.onerror = null
      if (job.recorder.state !== 'inactive') {
        try { job.recorder.stop() } catch { /* Tracks are released below. */ }
      }
    }
    job.chunks.length = 0
    release(job)
  }

  function fail(message: string) {
    cancel()
    onError(message)
  }

  async function finish(job: Recording, selectedType: string) {
    if (current !== job) return
    release(job)
    if (job.recorder) job.recorder.onstop = null
    phase.value = 'transcribing'
    const types = [job.recorder?.mimeType, ...job.chunks.map(chunk => chunk.type)].filter(Boolean) as string[]
    const type = types.find(value => /;\s*codecs=/i.test(value) && !ledgerVoiceMime(value))
      ?? types.find(value => /;\s*codecs=/i.test(value)) ?? types[0] ?? selectedType
    const container = (value: string) => value.toLowerCase().split(';', 1)[0]?.trim()
    const inputContainer = container(type)
    const directMime = ledgerVoiceMime(type)
    const canDecode = (inputContainer === 'audio/webm' || inputContainer === 'audio/mp4')
      && typeof OfflineAudioContext !== 'undefined'
    if (!job.bytes) return fail(errors['ledger-voice-empty']!)
    if ((!directMime && !canDecode) || job.chunks.some(chunk => chunk.type && container(chunk.type) !== inputContainer)) {
      return fail(errors['ledger-voice-format']!)
    }
    const raw = new Blob(job.chunks, { type })
    job.chunks.length = 0
    try {
      const audio = directMime ? raw : await ledgerVoiceWav(raw, job.controller.signal).catch(() => null)
      if (current !== job) return
      if (!audio) return fail(errors['ledger-voice-format']!)
      if (!job.selection) return fail(errors['ledger-voice-unconfigured']!)
      const transcript = await transcribeLedgerBookkeeping(audio, directMime ?? 'audio/wav', job.controller.signal, job.selection)
      if (current === job) onTranscript(transcript)
    } catch (error) {
      if (current === job) {
        const code = isLedgerApiError(error) ? error.code : ''
        const message = providerErrors[code as keyof typeof providerErrors]
        onError(message ? t(message) : errors[code] ?? '转写失败，可重新录音或继续输入文字。')
      }
    } finally {
      if (current === job) cancel()
    }
  }

  function stop() {
    const job = current
    if (!job?.recorder || phase.value !== 'recording') return
    phase.value = 'transcribing'
    try {
      job.recorder.stop()
      release(job)
    } catch {
      fail('录音未能完成，请重试。')
    }
  }

  async function start() {
    if (current) return
    if (!window.isSecureContext) return onError('麦克风需要通过 HTTPS 或本机地址访问。你仍可输入文字。')
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
      return onError('当前浏览器不支持录音，可继续输入文字。')
    }
    const mimeType = recordingTypes.find(type => MediaRecorder.isTypeSupported(type))
      ?? (typeof OfflineAudioContext !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus' : null)
    if (!mimeType) return onError(errors['ledger-voice-format']!)
    const job: Recording = { controller: new AbortController(), chunks: [], bytes: 0, startedAt: 0 }
    current = job
    phase.value = 'permission'
    try {
      const offer = await speechOffer('asr', job.controller.signal).catch(() => null)
      if (current !== job) return
      if (!offer) return fail(errors['ledger-voice-unconfigured']!)
      if (!await confirmUpload(`${offer.profile.name} (${offer.profile.baseURL})`, job.controller.signal)) {
        if (current === job) cancel()
        return
      }
      if (current !== job) return
      job.selection = { id: offer.profile.id, version: offer.profile.version }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false })
      if (current !== job) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      job.stream = stream
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 })
      job.recorder = recorder
      recorder.ondataavailable = ({ data }) => {
        if (current !== job || !data.size) return
        job.bytes += data.size
        if (job.bytes > LEDGER_VOICE_MAX_BYTES) return fail(errors['ledger-voice-too-large']!)
        job.chunks.push(data)
      }
      recorder.onerror = () => { if (current === job) fail('录音中断，请重试。') }
      recorder.onstop = () => { void finish(job, mimeType) }
      stream.getTracks().forEach(track => {
        track.addEventListener('ended', () => {
          if (current === job && phase.value === 'recording') fail('麦克风已断开，请重试。')
        }, { once: true, signal: job.controller.signal })
      })
      job.startedAt = performance.now()
      recorder.start(250)
      phase.value = 'recording'
      job.timer = setInterval(() => {
        seconds.value = Math.min(LEDGER_VOICE_MAX_SECONDS, Math.floor((performance.now() - job.startedAt) / 1000))
      }, 250)
      job.limit = setTimeout(stop, LEDGER_VOICE_MAX_SECONDS * 1000)
    } catch (error) {
      if (current !== job) return
      const name = error instanceof DOMException ? error.name : ''
      fail(name === 'NotAllowedError' ? '麦克风权限未获授权，可继续输入文字。'
        : name === 'NotFoundError' ? '找不到可用的麦克风，可继续输入文字。'
          : '无法启动麦克风，可继续输入文字。')
    }
  }

  onMounted(() => window.addEventListener('pagehide', cancel))
  onBeforeUnmount(() => {
    window.removeEventListener('pagehide', cancel)
    cancel()
  })

  return { phase, seconds, cancel, start, stop }
}
