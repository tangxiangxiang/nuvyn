import { describe, expect, it, vi } from 'vitest'
import { openAiTtsOptions, synthesizeOpenAiSpeech, transcribeOpenAiAudio } from '../speech/providers/openai'
import { speechProbeAudio } from '../speech/probeAudio'
import { validCachedMp3 } from '../speech/mp3'

const runtime = { baseURL: 'https://compat.example.test/v1', apiKey: 'fixture-key', asrModel: 'asr-custom' }
const parameters = openAiTtsOptions('tts-custom', 'voice-custom')
const signal = () => new AbortController().signal
const fake = (response: () => Response) => vi.fn(async () => response()) as unknown as typeof fetch

describe('OpenAI-compatible audio adapter', () => {
  it('uses a valid synthetic audio fixture', async () => {
    expect(validCachedMp3(new Uint8Array(await speechProbeAudio().arrayBuffer()))).toBe(true)
  })

  it.each([
    [() => Response.json({ error: { message: 'private' } }, { status: 401 }), 'speech-provider-credentials'],
    [() => Response.json({ error: { code: 'model_not_found' } }, { status: 404 }), 'speech-provider-model'],
    [() => Response.json({ error: { code: 'invalid_voice' } }, { status: 400 }), 'speech-provider-voice'],
    [() => new Response(null, { status: 429 }), 'speech-provider-rate-limited'],
    [() => new Response('HTML', { headers: { 'content-type': 'text/html' } }), 'tts-invalid-audio'],
    [() => new Response('bad MP3', { headers: { 'content-type': 'audio/mpeg' } }), 'tts-invalid-audio'],
    [() => new Response('x', { headers: { 'content-type': 'audio/mpeg', 'content-length': '4194305' } }), 'tts-upstream-too-large'],
  ] as const)('rejects invalid, too large or unsuccessful synthesis (%#)', async (response, code) => {
    await expect(synthesizeOpenAiSpeech(runtime, 'private', signal(), fake(response), parameters)).rejects.toMatchObject({ code })
  })

  it('rejects oversized or malformed transcripts and distinguishes empty results', async () => {
    const run = (r: () => Response) => transcribeOpenAiAudio(speechProbeAudio(), 'audio/mpeg', runtime, signal(), fake(r))
    await expect(run(() => Response.json({ text: '   ' }))).resolves.toBeNull()
    await expect(run(() => Response.json({ result: 'wrong' }))).rejects.toMatchObject({ code: 'speech-provider-invalid-transcript' })
    await expect(run(() => Response.json({ text: 'x'.repeat(17000) }))).rejects.toMatchObject({ code: 'speech-provider-invalid-transcript' })
    await expect(run(() => new Response('{"text":"wrong type"}'))).rejects.toMatchObject({ code: 'speech-provider-invalid-transcript' })
  })

  it('does not contact the provider after cancellation', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchImpl = vi.fn()
    await expect(synthesizeOpenAiSpeech(runtime, 'private', controller.signal, fetchImpl, parameters)).rejects.toMatchObject({ code: 'tts-cancelled' })
    await expect(transcribeOpenAiAudio(speechProbeAudio(), 'audio/mpeg', runtime, controller.signal, fetchImpl)).rejects.toThrow()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
