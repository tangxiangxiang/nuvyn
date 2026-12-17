import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { LEDGER_VOICE_MAX_BYTES } from '../../shared/ledgerVoice.js'
import { hasLedgerAudioHeader } from '../speech/asr.js'
import { transcribeMiniMaxAudio } from '../speech/providers/minimaxAsr.js'
import { SpeechError } from '../speech/profiles.js'
import { createSpeechAsrRoutes } from '../speech/asrRoutes.js'

const mp4 = Uint8Array.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0, 0, 0, 0, 8, 109, 111, 111, 102])
const audio = new Blob([mp4], { type: 'audio/mp4' })
const runtime = { provider: 'minimax' as const, baseURL: 'https://api.minimaxi.com/v1', apiKey: 'fixture-key', asrModel: 'asr-1.0' }
const ok = { text: ' 今天午餐吃了牛肉面，花了二十五块钱。 ', duration: 3.6 }

function form(file = audio) {
  const body = new FormData()
  body.append('file', file, 'ignored-name')
  return body
}

describe('MiniMax ASR transport', () => {
  it('sends one multipart request to the fixed endpoint, containing only the validated audio and ASR options', async () => {
    const send = vi.fn(async (_: string | URL | Request, __?: RequestInit) => Response.json(ok))
    const signal = new AbortController().signal
    expect(await transcribeMiniMaxAudio(audio, 'audio/mp4', runtime, signal, send)).toBe(ok.text.trim())
    expect(send).toHaveBeenCalledOnce()
    const [url, options] = send.mock.calls[0]!
    expect(url).toBe('https://api.minimaxi.com/v1/speech_to_text')
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer fixture-key' }, signal })
    const body = options?.body as FormData
    expect([...body.keys()].sort()).toEqual(['file', 'model', 'response_format'])
    expect(body.get('model')).toBe('asr-1.0')
    expect(body.get('response_format')).toBe('json')
    const file = body.get('file') as File
    expect(file.name).toBe('recording.m4a')
    expect(file.type).toBe('audio/mp4')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(mp4)
  })

  it.each([
    [Response.json(ok, { status: 429 })],
    [Response.json({ ...ok, base_resp: { status_code: 1004, status_msg: 'private' } })],
    [Response.json({ ...ok, error: 'private' })],
    [new Response('invalid JSON')],
    [Response.json({ ...ok, text: 'a'.repeat(17_000) })],
  ])('rejects unsuccessful HTTP, business or invalid JSON responses without retry', async response => {
    const send = vi.fn(async () => response)
    await expect(transcribeMiniMaxAudio(audio, 'audio/mp4', runtime, new AbortController().signal, send)).rejects.toThrow()
    expect(send).toHaveBeenCalledOnce()
  })

  it.each([
    { ...ok, text: 'a'.repeat(601) }, { ...ok, text: 'a\x00b' },
    { ...ok, duration: '3.6' }, { ...ok, duration: 0 }, { ...ok, duration: 38 },
  ])('refuses an invalid transcript or recording duration', async result => {
    await expect(transcribeMiniMaxAudio(audio, 'audio/mp4', runtime, new AbortController().signal,
      async () => Response.json(result))).rejects.toMatchObject({ code: 'speech-provider-invalid-transcript' })
  })

  it('does not invent a transcript when the provider returns whitespace', async () => {
    expect(await transcribeMiniMaxAudio(audio, 'audio/mp4', runtime, new AbortController().signal,
      async () => Response.json({ ...ok, text: ' ' }))).toBeNull()
  })

  it.each([
    [401, null, 'speech-provider-credentials'],
    [403, null, 'speech-provider-credentials'],
    [429, null, 'speech-provider-rate-limited'],
    [503, null, 'speech-provider-unavailable'],
    [200, 2022, 'speech-provider-model'],
    [200, 2049, 'speech-provider-credentials'],
    [200, 299999, 'speech-provider-error'],
  ])('classifies MiniMax ASR HTTP %s, business %s', async (status, code, expected) => {
    await expect(transcribeMiniMaxAudio(audio, 'audio/mp4', runtime, new AbortController().signal,
      async () => Response.json({ base_resp: { status_code: code, status_msg: 'private' } }, { status })))
      .rejects.toMatchObject({ code: expected, message: expected })
  })

  it('recognizes MP4, Ogg Opus and MP3 headers but does not accept a renamed WebM recording', async () => {
    const ogg = Buffer.alloc(45)
    ogg.write('OggS')
    ogg[5] = 2
    ogg[26] = 1
    ogg.write('OpusHead', 28)
    const mp3 = Buffer.alloc(32)
    mp3.set([255, 251, 144, 0])
    expect(await hasLedgerAudioHeader(audio, 'audio/mp4')).toBe(true)
    expect(await hasLedgerAudioHeader(new Blob([ogg]), 'audio/ogg')).toBe(true)
    expect(await hasLedgerAudioHeader(new Blob([mp3]), 'audio/mpeg')).toBe(true)
    expect(await hasLedgerAudioHeader(new Blob([Buffer.from('1a45dfa39f4286810142f781', 'hex'), Buffer.alloc(32)]), 'audio/mp4')).toBe(false)
  })
})

describe('Ledger ASR route', () => {
  function setup(timeoutMs = 1000) {
    const getKey = vi.fn(() => runtime)
    const transcribe = vi.fn<typeof transcribeMiniMaxAudio>().mockResolvedValue(ok.text.trim())
    const app = new Hono().route('/voice', createSpeechAsrRoutes({ resolve: getKey, transcribe, timeoutMs }))
    return { getKey, transcribe, send: (body = form(), signal?: AbortSignal) => app.request('/voice', { method: 'POST', body, signal, headers: { 'X-Nuvyn-Speech-Profile': 'fixture', 'X-Nuvyn-Speech-Version': '1' } }) }
  }

  it('accepts only one bounded audio upload with a supported container before the provider is called', async () => {
    const { send, transcribe } = setup()
    expect((await send(form(new Blob([])))).status).toBe(400)
    expect((await send(form(new Blob([mp4], { type: 'audio/webm' })))).status).toBe(415)
    expect((await send(form(new Blob([mp4], { type: 'audio/mp4;codecs=opus' })))).status).toBe(415)
    expect((await send(form(new Blob([new Uint8Array(LEDGER_VOICE_MAX_BYTES + 1)], { type: 'audio/mp4' })))).status).toBe(413)
    const extra = form()
    extra.append('model', 'other')
    expect((await send(extra)).status).toBe(400)
    expect(transcribe).not.toHaveBeenCalled()
    const success = await send()
    expect(await success.json()).toEqual({ text: ok.text.trim() })
    expect(transcribe).toHaveBeenCalledOnce()
  })

  it('returns safe errors for missing credentials and provider failure', async () => {
    const { getKey, send, transcribe } = setup()
    getKey.mockImplementationOnce(() => { throw new SpeechError('master-key-required', 503) })
    const noKey = await send()
    expect(noKey.status).toBe(503)
    expect(await noKey.json()).toEqual({ code: 'ledger-voice-unconfigured' })
    expect(transcribe).not.toHaveBeenCalled()
    transcribe.mockRejectedValueOnce(new Error('private response'))
    const failed = await send()
    expect(failed.status).toBe(502)
    expect(await failed.json()).toEqual({ code: 'ledger-voice-failed' })
  })

  it('cancels the provider, refuses concurrent work, and releases its slot after cancellation', async () => {
    const { send, transcribe } = setup()
    const controller = new AbortController()
    let started!: () => void
    const ready = new Promise<void>(resolve => { started = resolve })
    transcribe.mockImplementationOnce(async (_audio, _mime, _key, signal) => {
      started()
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    const first = send(form(), controller.signal)
    await ready
    expect((await send()).status).toBe(429)
    controller.abort()
    expect((await first).status).toBe(408)
    expect((await send()).status).toBe(200)
    expect(transcribe).toHaveBeenCalledTimes(2)
  })

  it('times out once, without retrying', async () => {
    const { send, transcribe } = setup(10)
    transcribe.mockImplementationOnce(async (_audio, _mime, _key, signal) => {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    const response = await send()
    expect(response.status).toBe(504)
    expect(await response.json()).toEqual({ code: 'ledger-voice-timeout' })
    expect(transcribe).toHaveBeenCalledOnce()
  })
})
