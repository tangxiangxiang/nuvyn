import { ref } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import { useVaultSpeechStart } from '../useVaultSpeechStart'
import { checkTtsSelection, speechOffer, setTtsConsent, synthesizeSpeech } from '../../../lib/speech-api'
import { extractSpeakableMarkdown } from '../../../lib/markdown'

vi.mock('../../../lib/speech-api', () => ({ checkTtsSelection: vi.fn(), speechOffer: vi.fn(), setTtsConsent: vi.fn(), synthesizeSpeech: vi.fn() }))
vi.mock('../../../lib/markdown', () => ({ extractSpeakableMarkdown: vi.fn() }))
const settings: Awaited<ReturnType<typeof speechOffer>> = { profile: { id: 'speech', name: 'Fixture', provider: 'minimax', baseURL: 'https://speech.example.test', version: 2, configured: true, ttsModel: 'test', ttsVoice: 'voice', asrModel: null }, consent: true }
const getSettings = vi.mocked(speechOffer)
const saveSettings = vi.mocked(setTtsConsent)
const extract = vi.mocked(extractSpeakableMarkdown)
const defer = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function setup() {
  const eligible = ref(true)
  const path = ref('inbox/one')
  const tab = ref('a')
  const player = { start: vi.fn(), stop: vi.fn() }
  const toast = { error: vi.fn() }
  const confirm = vi.fn(async () => true)
  const openSettings = vi.fn()
  const controller = useVaultSpeechStart(eligible, path, tab, player, confirm, toast, key => key, openSettings)
  return { ...controller, eligible, path, tab, player, toast, confirm, openSettings }
}
beforeEach(() => vi.resetAllMocks())

it('preserves consent sequencing, selected whitespace and error mapping without using a provider', async () => {
  const f = setup()
  getSettings.mockResolvedValueOnce({ ...settings, consent: false })
  await f.startNoteSpeech('  selection ', 'inbox/one', false)
  expect(f.confirm).toHaveBeenCalledTimes(1)
  expect(saveSettings).toHaveBeenCalledWith({ id: 'speech', version: 2 }, true, expect.any(AbortSignal))
  expect(extract).not.toHaveBeenCalled()
  expect(f.player.start).toHaveBeenCalledWith('selection', undefined, expect.any(Function), expect.any(Function))
  const signal = new AbortController().signal
  await f.player.start.mock.calls[0]![2]('pinned segment', signal)
  expect(synthesizeSpeech).toHaveBeenCalledWith('pinned segment', { id: 'speech', version: 2 }, signal)
  await f.player.start.mock.calls[0]![3](signal)
  expect(checkTtsSelection).toHaveBeenCalledWith({ id: 'speech', version: 2 }, signal)

  getSettings.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'speech-profile-missing' }))
  await f.startNoteSpeech('without profile', 'inbox/one', false)
  expect(f.openSettings).toHaveBeenCalledTimes(1)
  expect(f.toast.error).toHaveBeenCalledWith('note.speech_profile_missing')
})

it('does not let a late settings response start the old tab or replace the current read', async () => {
  const f = setup()
  const old = defer<typeof settings>()
  getSettings.mockReturnValueOnce(old.promise).mockResolvedValueOnce(settings)
  extract.mockResolvedValueOnce('New draft')
  const pending = f.startNoteSpeech('Old draft', 'inbox/one', true)
  const signal = getSettings.mock.calls[0]![1]!
  f.path.value = 'inbox/two'
  f.tab.value = 'b'
  await f.startNoteSpeech('New draft', 'inbox/two', true)
  expect(signal.aborted).toBe(true)
  old.resolve(settings)
  await pending
  expect(f.player.start).toHaveBeenCalledExactlyOnceWith('New draft', undefined, expect.any(Function), expect.any(Function))
  expect(extract).toHaveBeenCalledExactlyOnceWith('New draft', { sourcePath: 'inbox/two', signal: expect.any(AbortSignal) })
})

it('stops and aborts a pending consent or content request', async () => {
  const f = setup()
  const consent = defer<boolean>()
  f.confirm.mockReturnValueOnce(consent.promise)
  getSettings.mockResolvedValueOnce({ ...settings, consent: false })
  const pending = f.startNoteSpeech('Draft', 'inbox/one', true)
  await Promise.resolve()
  expect(f.confirm).toHaveBeenCalledTimes(1)
  f.eligible.value = false
  f.stopNoteSpeech()
  consent.resolve(true)
  await pending
  expect(getSettings.mock.calls[0]![1]?.aborted).toBe(true)
  expect(saveSettings).not.toHaveBeenCalled()
  expect(f.player.start).not.toHaveBeenCalled()

  f.eligible.value = true
  const contents = defer<string>()
  getSettings.mockResolvedValueOnce(settings)
  extract.mockReturnValueOnce(contents.promise)
  const request = f.startNoteSpeech('Draft', 'inbox/one', true)
  await Promise.resolve()
  expect(extract).toHaveBeenCalledOnce()
  f.stopNoteSpeech()
  contents.resolve('stale')
  await request
  expect(getSettings.mock.calls[1]![1]?.aborted).toBe(true)
  expect(f.player.start).not.toHaveBeenCalled()
  expect(f.toast.error).not.toHaveBeenCalled()
})
