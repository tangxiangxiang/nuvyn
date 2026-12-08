import type { Ref } from 'vue'
import { getAiSpeechSettings, saveAiSpeechSettings } from '../../lib/ai-api'
import { extractSpeakableMarkdown } from '../../lib/markdown'
import type { useConfirm } from '../useConfirm'
import type { useNoteSpeech } from './useNoteSpeech'

/** Owns only the cancellable start request. Playback and page eligibility have separate owners. */
export function useVaultSpeechStart(
  canUseNoteSpeech: Readonly<Ref<boolean>>,
  activePath: Readonly<Ref<string | null>>,
  activeWorkspaceTabId: Readonly<Ref<string | null>>,
  noteSpeech: Pick<ReturnType<typeof useNoteSpeech>, 'start' | 'stop'>,
  confirm: ReturnType<typeof useConfirm>['confirm'],
  toast: { error(message: string): void },
  t: (key: string) => string,
  openSettings: () => void,
) {
  let generation = 0
  let pending: AbortController | null = null

  async function startNoteSpeech(sourceText: string, sourcePath: string, markdown: boolean): Promise<void> {
    if (!canUseNoteSpeech.value || activePath.value !== sourcePath) return
    const startGeneration = ++generation
    pending?.abort()
    const controller = new AbortController()
    pending = controller
    noteSpeech.stop()
    const workspaceTabId = activeWorkspaceTabId.value
    const stillCurrent = () => (
      startGeneration === generation
      && !controller.signal.aborted
      && canUseNoteSpeech.value
      && activePath.value === sourcePath
      && activeWorkspaceTabId.value === workspaceTabId
    )
    try {
      const settings = await getAiSpeechSettings(controller.signal)
      if (!stillCurrent()) return
      if (!settings.profileId) {
        toast.error(t('note.speech_profile_missing'))
        openSettings()
        return
      }
      if (!settings.privacyConsent) {
        const accepted = await confirm(
          t('note.speech_privacy_title'),
          t('note.speech_privacy_detail'),
          { confirmLabel: t('common.confirm'), cancelLabel: t('common.cancel') },
        )
        if (!accepted || !stillCurrent()) return
        await saveAiSpeechSettings({ profileId: settings.profileId, privacyConsent: true })
        if (!stillCurrent()) return
      }
      const speakable = markdown
        ? await extractSpeakableMarkdown(sourceText, { sourcePath, signal: controller.signal })
        : sourceText.trim()
      if (!stillCurrent()) return
      noteSpeech.start(speakable, settings.voiceId)
    } catch (error) {
      if (!stillCurrent() || (error instanceof DOMException && error.name === 'AbortError')) return
      const code = (error as { code?: unknown })?.code
      if (code === 'ai-speech-profile-missing' || code === 'ai-profile-not-found') {
        toast.error(t('note.speech_profile_missing'))
        openSettings()
      } else if (code === 'tts-privacy-consent-required') toast.error(t('note.speech_consent_required'))
      else toast.error(t('note.speech_unavailable'))
    } finally {
      if (pending === controller) pending = null
    }
  }

  function stopNoteSpeech(): void {
    generation += 1
    pending?.abort()
    pending = null
    noteSpeech.stop()
  }

  return { startNoteSpeech, stopNoteSpeech }
}
