import { ref } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import { useVaultSpeechStart } from '../useVaultSpeechStart'
import { getAiSpeechSettings, saveAiSpeechSettings } from '../../../lib/ai-api'
import { extractSpeakableMarkdown } from '../../../lib/markdown'

vi.mock('../../../lib/ai-api', () => ({ getAiSpeechSettings: vi.fn(), saveAiSpeechSettings: vi.fn() }))
vi.mock('../../../lib/markdown', () => ({ extractSpeakableMarkdown: vi.fn() }))
const settings: Awaited<ReturnType<typeof getAiSpeechSettings>> = { profileId: 'speech', privacyConsent: true, voiceId: 'audiobook_female_1' }
const getSettings = vi.mocked(getAiSpeechSettings)
const saveSettings = vi.mocked(saveAiSpeechSettings)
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
  getSettings.mockResolvedValueOnce({ ...settings, privacyConsent: false })
  await f.startNoteSpeech('  selection ', 'inbox/one', false)
  expect(f.confirm).toHaveBeenCalledTimes(1)
  expect(saveSettings).toHaveBeenCalledWith({ profileId: 'speech', privacyConsent: true })
  expect(extract).not.toHaveBeenCalled()
  expect(f.player.start).toHaveBeenCalledWith('selection', settings.voiceId)

  getSettings.mockResolvedValueOnce({ ...settings, profileId: null })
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
  const signal = getSettings.mock.calls[0]![0]!
  f.path.value = 'inbox/two'
  f.tab.value = 'b'
  await f.startNoteSpeech('New draft', 'inbox/two', true)
  expect(signal.aborted).toBe(true)
  old.resolve(settings)
  await pending
  expect(f.player.start).toHaveBeenCalledExactlyOnceWith('New draft', settings.voiceId)
  expect(extract).toHaveBeenCalledExactlyOnceWith('New draft', { sourcePath: 'inbox/two', signal: expect.any(AbortSignal) })
})

it('stops and aborts a pending consent or content request', async () => {
  const f = setup()
  const consent = defer<boolean>()
  f.confirm.mockReturnValueOnce(consent.promise)
  getSettings.mockResolvedValueOnce({ ...settings, privacyConsent: false })
  const pending = f.startNoteSpeech('Draft', 'inbox/one', true)
  await Promise.resolve()
  expect(f.confirm).toHaveBeenCalledTimes(1)
  f.eligible.value = false
  f.stopNoteSpeech()
  consent.resolve(true)
  await pending
  expect(getSettings.mock.calls[0]![0]?.aborted).toBe(true)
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
  expect(getSettings.mock.calls[1]![0]?.aborted).toBe(true)
  expect(f.player.start).not.toHaveBeenCalled()
  expect(f.toast.error).not.toHaveBeenCalled()
})
