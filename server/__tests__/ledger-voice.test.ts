import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { LEDGER_VOICE_MAX_BYTES } from '../../shared/ledgerVoice.js'
import { hasLedgerAudioHeader, transcribeLedgerAudio } from '../ai/ledgerAsr.js'
import { createLedgerVoiceRoutes } from '../ledger/routes/voice.js'

const mp4 = Uint8Array.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0, 0, 0, 0, 8, 109, 111, 111, 102])
const audio = new Blob([mp4], { type: 'audio/mp4' })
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
    expect(await transcribeLedgerAudio(audio, 'audio/mp4', 'fixture-key', signal, send)).toBe(ok.text.trim())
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
    await expect(transcribeLedgerAudio(audio, 'audio/mp4', 'fixture-key', new AbortController().signal, send)).rejects.toThrow()
    expect(send).toHaveBeenCalledOnce()
  })

  it.each([
    { ...ok, text: ' ' }, { ...ok, text: 'a'.repeat(601) }, { ...ok, text: 'a\x00b' },
    { ...ok, duration: '3.6' }, { ...ok, duration: 0 }, { ...ok, duration: 38 },
  ])('refuses an invalid transcript or recording duration', async result => {
    expect(await transcribeLedgerAudio(audio, 'audio/mp4', 'fixture-key', new AbortController().signal,
      async () => Response.json(result))).toBeNull()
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
    const getKey = vi.fn(() => 'fixture-key')
    const transcribe = vi.fn<typeof transcribeLedgerAudio>().mockResolvedValue(ok.text.trim())
    const app = new Hono().route('/voice', createLedgerVoiceRoutes({ getKey, transcribe, timeoutMs }))
    return { getKey, transcribe, send: (body = form(), signal?: AbortSignal) => app.request('/voice', { method: 'POST', body, signal }) }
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
    getKey.mockImplementationOnce(() => { throw new Error('private-key') })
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
