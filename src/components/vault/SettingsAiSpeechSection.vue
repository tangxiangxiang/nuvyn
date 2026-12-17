<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { PlayerPlay, PlayerStop } from '@vicons/tabler'
import { NButton, NCheckbox, NInput, NModal, NSelect } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { useConfirm } from '../../composables/useConfirm'
import { useToast } from '../../composables/useToast'
import type { SpeechCapability, SpeechProfile, SpeechProvider, SpeechSettings } from '../../../shared/speechProtocol'
import { DEFAULT_SPEECH_VOICE, MINIMAX_ASR_MODEL, MINIMAX_TTS_MODEL, SPEECH_VOICE_IDS, SPEECH_PROVIDERS, isSpeechProvider } from '../../../shared/speechProtocol'
import { clearNoteSpeechCache, getNoteSpeechCacheUsage, type NoteSpeechCacheUsage } from '../../lib/speech-api'
import { speechProviderMessage } from '../../lib/speech-errors'
import * as api from '../../lib/speech-api'
import SpeechPronunciationDialog from './SpeechPronunciationDialog.vue'

const { t, locale } = useI18n()
const { confirmCancellable } = useConfirm()
const toast = useToast()
const controller = new AbortController()
let confirmation: ReturnType<typeof confirmCancellable> | null = null
const settings = ref<SpeechSettings>({ profiles: [], ttsProfileId: null, asrProfileId: null })
const busy = ref(false)
const error = ref('')
const editorOpen = ref(false)
const selected = ref<SpeechProfile | null>(null)
const pronunciationDialogOpen = ref(false)
const dictionaryButton = ref<InstanceType<typeof NButton> | null>(null)
const cache = ref<NoteSpeechCacheUsage | null>(null)
const form = ref({ provider: 'minimax' as SpeechProvider, name: '', baseURL: '', apiKey: '', clearKey: false, tts: true, ttsModel: '', ttsVoice: '', asr: false, asrModel: '' })
const initial = ref('')
let opener: HTMLElement | null = null
const providerOptions = Object.entries(SPEECH_PROVIDERS).map(([value, provider]) => ({ value, label: provider.label }))
const miniMax = computed(() => form.value.provider === 'minimax')
const activeTts = computed(() => settings.value.profiles.find(p => p.id === settings.value.ttsProfileId))
const testing = ref<SpeechCapability | null>(null)
let testController: AbortController | null = null
const dirty = computed(() => editorOpen.value && JSON.stringify(form.value) !== initial.value)
const ttsOptions = computed(() => settings.value.profiles.filter(p => p.configured && p.ttsModel).map(p => ({ label: p.name, value: p.id })))
const asrOptions = computed(() => settings.value.profiles.filter(p => p.configured && p.asrModel).map(p => ({ label: p.name, value: p.id })))
const canRevoke = computed(() => Boolean(activeTts.value && settings.value.ttsConsentProfileIds?.includes(activeTts.value.id)))
const testResult = ref('')
const previewState = ref<'idle' | 'manual' | 'playing'>('idle')
let previewAudio: HTMLAudioElement | null = null
let previewURL: string | null = null

function releasePreview() {
  if (previewAudio) {
    previewAudio.onended = previewAudio.onerror = null
    previewAudio.pause()
    previewAudio.removeAttribute('src')
    previewAudio.load()
    previewAudio = null
  }
  if (previewURL) URL.revokeObjectURL(previewURL)
  previewURL = null
  previewState.value = 'idle'
}

async function playPreview(player: HTMLAudioElement) {
  try {
    await player.play()
    if (previewAudio === player) previewState.value = 'playing'
  } catch (reason) {
    if (previewAudio !== player) return
    if (reason instanceof DOMException && reason.name === 'NotAllowedError') previewState.value = 'manual'
    else {
      releasePreview()
      error.value = t('note.speech_unavailable')
    }
  }
}

watch(form, () => {
  cancelTest()
  releasePreview()
  testResult.value = ''
  error.value = ''
}, { deep: true, flush: 'sync' })
const ttsMenuOpen = ref(false)
const asrMenuOpen = ref(false)
function captureEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || (!ttsMenuOpen.value && !asrMenuOpen.value)) return
  event.preventDefault()
  event.stopPropagation()
  ttsMenuOpen.value = false
  asrMenuOpen.value = false
}

async function ask(title: string, detail: string, confirmLabel?: string, destructive = true) {
  if (controller.signal.aborted) return false
  const c = confirmCancellable(title, detail, { destructive, confirmLabel })
  confirmation = c
  try { return await c.promise && !controller.signal.aborted }
  finally { if (confirmation === c) confirmation = null }
}
function explain(reason: unknown) {
  const code = (reason as { code?: string })?.code
  return t(code === 'speech-destination-needs-key' ? 'settings.speech_destination_needs_key'
    : code === 'speech-profile-changed' || code === 'speech-default-changed' || code === 'speech-enrollment-changed' ? 'settings.speech_stale'
      : code === 'speech-base-url-invalid' ? 'settings.speech_invalid_url'
        : code === 'master-key-required' || code === 'master-key-invalid' ? 'settings.speech_key_unavailable'
          : 'settings.speech_save_failed')
}
async function refresh() {
  settings.value = await api.listSpeechProfiles(controller.signal)
}
async function work(action: () => Promise<void>) {
  if (busy.value || controller.signal.aborted) return
  busy.value = true
  error.value = ''
  try { await action() }
  catch (reason) { if (!controller.signal.aborted) error.value = explain(reason) }
  finally { busy.value = false }
}

function openEditor(event: MouseEvent, profile?: SpeechProfile) {
  opener = event.currentTarget as HTMLElement
  selected.value = profile ?? null
  form.value = {
    provider: profile?.provider ?? 'minimax', name: profile?.name ?? '', baseURL: profile?.baseURL ?? '', apiKey: '', clearKey: false,
    tts: profile ? Boolean(profile.ttsModel) : true,
    ttsModel: profile?.ttsModel ?? '', ttsVoice: profile?.ttsVoice ?? '',
    asr: Boolean(profile?.asrModel), asrModel: profile?.asrModel ?? '',
  }
  error.value = ''
  initial.value = JSON.stringify(form.value)
  editorOpen.value = true
}
function switchProvider(provider: string) {
  if (selected.value || !isSpeechProvider(provider) || provider === form.value.provider) return
  form.value = { ...form.value, provider, baseURL: '', apiKey: '', ttsModel: '', ttsVoice: '', asrModel: '' }
}
const validDraft = computed(() => Boolean(form.value.name.trim()) && (miniMax.value || (
  (!form.value.tts || Boolean(form.value.ttsModel.trim() && form.value.ttsVoice.trim()))
  && (!form.value.asr || Boolean(form.value.asrModel.trim()))
)))
async function testProfile(capability: SpeechCapability) {
  const profile = selected.value
  if (!profile?.configured || busy.value || testing.value || confirmation || dirty.value) return
  if (!await ask(t(capability === 'tts' ? 'settings.speech_preview' : 'settings.speech_test_asr'),
    t('settings.speech_test_detail', { destination: profile.baseURL }), t(capability === 'tts' ? 'settings.speech_preview' : 'settings.speech_test'), false)) return
  if (!editorOpen.value || selected.value !== profile || dirty.value) return
  releasePreview()
  const request = new AbortController()
  const signal = AbortSignal.any([controller.signal, request.signal])
  testController = request
  testing.value = capability
  testResult.value = ''
  error.value = ''
  const current = () => !signal.aborted && testController === request && editorOpen.value && selected.value === profile && !dirty.value
  const selection = { id: profile.id, version: profile.version }
  try {
    if (capability === 'tts') {
      const blob = await api.previewSpeechProfile(selection, locale.value, signal)
      if (!current()) return
      previewURL = URL.createObjectURL(blob)
      const player = new Audio(previewURL)
      previewAudio = player
      player.onended = () => { if (previewAudio === player) releasePreview() }
      player.onerror = () => {
        if (previewAudio !== player) return
        releasePreview()
        error.value = t('note.speech_unavailable')
      }
      // Retain a ready-to-play handle while the browser resolves autoplay.
      previewState.value = 'manual'
      void playPreview(player)
    } else {
      await api.testSpeechProfile('asr', selection, signal)
    }
    if (current()) testResult.value = t('settings.speech_test_ready')
  } catch (reason) {
    if (!current()) return
    const code = (reason as { code?: string })?.code
    error.value = code === 'speech-profile-changed' || code === 'master-key-invalid' || code === 'master-key-required'
      ? explain(reason) : t(speechProviderMessage(code) ?? 'settings.speech_test_failed')
  } finally {
    if (testController === request) {
      testController = null
      testing.value = null
    }
  }
}
function cancelTest(showResult = false) {
  const request = testController
  testController = null
  testing.value = null
  request?.abort()
  if (request && showResult) testResult.value = t('settings.speech_test_cancelled')
}
function preview() {
  if (previewState.value === 'playing') releasePreview()
  else if (previewAudio) void playPreview(previewAudio)
  else void testProfile('tts')
}
function hideEditor() {
  cancelTest()
  releasePreview()
  testResult.value = ''
  form.value.apiKey = ''
  error.value = ''
  editorOpen.value = false
  void nextTick(() => opener?.isConnected && opener.focus())
}
async function closeEditor() {
  if (busy.value || confirmation) return
  if (dirty.value && !await ask(t('settings.speech_discard'), t('settings.speech_discard_detail'))) return
  hideEditor()
}
function save() {
  const old = selected.value
  const draft = form.value
  void work(async () => {
    await api.saveSpeechProfile(old?.id ?? null, {
      provider: draft.provider, name: draft.name, baseURL: draft.baseURL, apiKey: draft.clearKey ? undefined : draft.apiKey || undefined, clearKey: draft.clearKey,
      ttsModel: draft.tts ? draft.ttsModel.trim() || (miniMax.value ? MINIMAX_TTS_MODEL : '') : null,
      ttsVoice: draft.tts ? draft.ttsVoice.trim() || (miniMax.value ? DEFAULT_SPEECH_VOICE : '') : null,
      asrModel: draft.asr ? draft.asrModel.trim() || (miniMax.value ? MINIMAX_ASR_MODEL : '') : null,
      expectedVersion: old?.version,
    }, controller.signal)
    hideEditor()
    await refresh()
    toast.success(t('settings.speech_saved'))
  })
}
async function remove() {
  const row = selected.value
  if (!row || busy.value || confirmation) return
  if (!await ask(t('settings.profile_delete'), t('settings.speech_delete_detail'))) return
  void work(async () => {
    await api.deleteSpeechProfile({ id: row.id, version: row.version }, true, controller.signal)
    hideEditor()
    await refresh()
  })
}
function setDefault(capability: SpeechCapability, id: string | null) {
  const row = settings.value.profiles.find(p => p.id === id)
  const expected = capability === 'tts' ? settings.value.ttsProfileId : settings.value.asrProfileId
  void work(async () => {
    settings.value = await api.setSpeechDefault(capability, row ? { id: row.id, version: row.version } : null, expected, controller.signal)
    await refresh()
  })
}
function revoke(row = activeTts.value) {
  if (!row || busy.value || confirmation) return
  cancelTest()
  releasePreview()
  testResult.value = ''
  void work(async () => {
    await api.setTtsConsent({ id: row.id, version: row.version }, false, controller.signal)
    await refresh()
    if (selected.value?.id === row.id) selected.value = settings.value.profiles.find(p => p.id === row.id) ?? null
  })
}
async function skipMigration() {
  const expected = settings.value.migrationConfirmation
  if (!expected || busy.value || confirmation) return
  if (!await ask(t('settings.speech_legacy_skip_title'), t('settings.speech_legacy_skip_detail'), t('settings.speech_legacy_skip'))) return
  void work(async () => {
    try { settings.value = await api.skipLegacySpeechEnrollment(expected, controller.signal) }
    catch (reason) {
      if ((reason as { code?: string })?.code === 'speech-enrollment-changed') await refresh()
      throw reason
    }
    toast.success(t('settings.speech_legacy_skipped'))
  })
}
async function clearCache() {
  if (busy.value || confirmation || !await ask(t('settings.speech_cache_clear'), t('settings.speech_cache_confirm'))) return
  void work(async () => { cache.value = await clearNoteSpeechCache(controller.signal); toast.success(t('settings.speech_cache_cleared')) })
}
async function canLeave() {
  return !busy.value && !editorOpen.value && !pronunciationDialogOpen.value
}
onMounted(() => {
  void work(refresh)
  void getNoteSpeechCacheUsage(controller.signal).then(value => { cache.value = value }).catch(() => {})
})
onBeforeUnmount(() => { confirmation?.cancel(); cancelTest(); releasePreview(); form.value.apiKey = ''; controller.abort() })
defineExpose({ canLeave, editorOpen })
</script>

<template>
  <section class="settings-section" @keydown.capture="captureEscape">
    <header class="settings-section-header">
      <h3>{{ t('settings.ai_speech') }}</h3>
      <NButton :disabled="busy" aria-haspopup="dialog" @click="openEditor($event)">{{ t('settings.profile_add') }}</NButton>
    </header>
    <div class="settings-section-body">
      <p v-if="settings.migrationError" role="alert">{{ t('settings.speech_legacy_unavailable') }}
        <NButton text :disabled="busy" @click="work(refresh)">{{ t('settings.profile_retry') }}</NButton>
        <NButton v-if="settings.migrationConfirmation" text :disabled="busy" @click="skipMigration">{{ t('settings.speech_legacy_skip') }}</NButton>
      </p>
      <p v-if="error && !editorOpen" role="alert">{{ error }}</p>
      <div class="settings-ai-profiles" role="group" :aria-label="t('settings.profile_list')">
        <NButton v-for="p in settings.profiles" :key="p.id" class="settings-ai-profile" :disabled="busy" aria-haspopup="dialog" @click="openEditor($event, p)">
          <span class="settings-ai-profile-copy">
            <strong>{{ p.name }}</strong>
            <small>{{ [SPEECH_PROVIDERS[p.provider].label, p.ttsModel, p.asrModel, !p.configured && t('settings.speech_unconfigured')].filter(Boolean).join(' · ') }}</small>
          </span>
        </NButton>
      </div>
      <label class="settings-field">
        <span class="settings-field-label">{{ t('settings.speech_default_tts') }}</span>
        <NSelect clearable v-model:show="ttsMenuOpen" :aria-label="t('settings.speech_default_tts')" :disabled="busy" :value="settings.ttsProfileId"
          :options="ttsOptions" to=".settings-backdrop" @update:value="setDefault('tts', $event)" />
      </label>
      <label class="settings-field">
        <span class="settings-field-label">{{ t('settings.speech_default_asr') }}</span>
        <NSelect clearable v-model:show="asrMenuOpen" :aria-label="t('settings.speech_default_asr')" :disabled="busy" :value="settings.asrProfileId"
          :options="asrOptions" to=".settings-backdrop" @update:value="setDefault('asr', $event)" />
      </label>
      <div class="speech-tools">
        <NButton ref="dictionaryButton" :disabled="busy" @click="pronunciationDialogOpen = true">{{ t('speech.dictionary') }}</NButton>
        <small v-if="activeTts && !SPEECH_PROVIDERS[activeTts.provider].pronunciationDictionary">{{ t('settings.speech_dictionary_unsupported') }}</small>
        <NButton v-if="canRevoke" :disabled="busy" @click="revoke()">{{ t('settings.speech_revoke') }}</NButton>
        <NButton :disabled="busy || !cache?.bytes" @click="clearCache">{{ t('settings.speech_cache_clear') }}</NButton>
        <small v-if="cache" :title="t('settings.speech_cache_detail')">{{ t('settings.speech_cache_usage', { used: (cache.bytes / 1048576).toFixed(1), limit: (cache.limitBytes / 1048576).toFixed(0) }) }}</small>
      </div>
      <SpeechPronunciationDialog v-if="pronunciationDialogOpen" @close="pronunciationDialogOpen = false; nextTick(() => dictionaryButton?.$el.focus())" />
    </div>
    <NModal v-if="editorOpen" show preset="card" class="settings-ai-editor speech-profile-editor" :z-index="10000"
      :style="{ width: 'min(620px, calc(100vw - 24px))' }" :mask-closable="false" :closable="!busy" :close-on-esc="!busy"
      :title="t(selected ? 'settings.profile_edit' : 'settings.profile_add')" :aria-label="t(selected ? 'settings.profile_edit' : 'settings.profile_add')"
      @update:show="!$event && closeEditor()">
      <div class="settings-field-grid">
        <label class="settings-field"><span class="settings-field-label">{{ t('settings.profile_name') }}</span><NInput v-model:value="form.name" :disabled="busy" :maxlength="100" /></label>
        <label class="settings-field"><span class="settings-field-label">{{ t('settings.provider') }}</span><NSelect v-if="!selected" :value="form.provider" :options="providerOptions" :disabled="busy"
          :aria-label="t('settings.provider')" to=".speech-profile-editor" @update:value="switchProvider" />
          <NInput v-else :value="SPEECH_PROVIDERS[selected.provider].label" readonly /></label>
        <div class="speech-key-field"><label class="settings-field"><span class="settings-field-label">{{ t('settings.api_key') }}</span><NInput v-model:value="form.apiKey" :disabled="busy || form.clearKey" type="password"
          :placeholder="selected?.configured ? '••••••••' : undefined" :input-props="{ autocomplete: 'off' }" />
          </label>
          <NCheckbox v-if="selected?.configured" v-model:checked="form.clearKey" :disabled="busy" @update:checked="$event && (form.apiKey = '')">{{ t('settings.clear_key') }}</NCheckbox>
        </div>
        <label class="settings-field"><span class="settings-field-label">{{ t('settings.base_url') }}</span><NInput v-model:value="form.baseURL" :disabled="busy" :placeholder="SPEECH_PROVIDERS[form.provider].baseURL" /></label>
        <NCheckbox v-model:checked="form.tts" :disabled="busy">{{ t('settings.speech_tts') }}</NCheckbox>
        <template v-if="form.tts">
          <label class="settings-field"><span class="settings-field-label">{{ t('settings.model') }}</span><NInput v-model:value="form.ttsModel" :aria-label="t('settings.model')" :disabled="busy" :placeholder="miniMax ? MINIMAX_TTS_MODEL : undefined" /></label>
          <div class="speech-inline"><label class="settings-field"><span class="settings-field-label">{{ t('speech.voice') }}</span><NInput v-model:value="form.ttsVoice" :aria-label="t('speech.voice')" :disabled="busy" :input-props="miniMax ? { list: 'speech-voice-presets' } : undefined" :placeholder="miniMax ? DEFAULT_SPEECH_VOICE : undefined" />
            <datalist v-if="miniMax" id="speech-voice-presets"><option v-for="voice in SPEECH_VOICE_IDS" :key="voice" :value="voice">{{ t(`speech.voice_${voice}`) }}</option></datalist>
            </label>
            <NButton v-if="selected?.configured && selected.ttsModel" :disabled="busy || dirty || testing !== null"
              :loading="testing === 'tts'" :aria-label="t(previewState === 'playing' ? 'settings.speech_preview_stop' : 'settings.speech_preview')"
              :title="t(previewState === 'playing' ? 'settings.speech_preview_stop' : 'settings.speech_preview')" @click="preview">
              <template #icon><PlayerStop v-if="previewState === 'playing'" /><PlayerPlay v-else /></template>
            </NButton>
          </div>
        </template>
        <NCheckbox v-model:checked="form.asr" :disabled="busy">{{ t('settings.speech_asr') }}</NCheckbox>
        <label v-if="form.asr" class="settings-field"><span class="settings-field-label">{{ t('settings.model') }}</span><NInput v-model:value="form.asrModel" :aria-label="t('settings.model')" :disabled="busy" :placeholder="miniMax ? MINIMAX_ASR_MODEL : undefined" /></label>
      </div>
      <div class="speech-tools speech-profile-tests">
        <NButton v-if="form.asr && selected?.configured && selected.asrModel" :disabled="busy || dirty || testing !== null"
          :loading="testing === 'asr'" @click="testProfile('asr')">{{ t('settings.speech_test_asr') }}</NButton>
        <NButton v-if="testing" @click="cancelTest(true)">{{ t('settings.speech_cancel_test') }}</NButton>
        <NButton v-if="selected && selected.id !== activeTts?.id && settings.ttsConsentProfileIds?.includes(selected.id)" :disabled="busy || dirty"
          @click="revoke(selected)">{{ t('settings.speech_revoke') }}</NButton>
        <small v-if="dirty && (form.tts || form.asr)">{{ t('settings.speech_save_to_test') }}</small>
        <small v-else-if="previewState === 'manual'">{{ t('settings.speech_preview_manual') }}</small>
        <small v-else-if="testing || testResult" role="status">{{ testing ? t('settings.speech_testing') : testResult }}</small>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="settings-section-actions">
        <NButton :disabled="busy" @click="closeEditor">{{ t('common.cancel') }}</NButton>
        <NButton v-if="selected" type="error" ghost :disabled="busy || testing !== null" @click="remove">{{ t('settings.profile_delete') }}</NButton>
        <NButton type="primary" :loading="busy" :disabled="busy || testing !== null || !validDraft" @click="save">{{ t('settings.save') }}</NButton>
      </div>
    </NModal>
  </section>
</template>

<style scoped>
.speech-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.speech-profile-tests:not(:empty) { margin-top: 12px; }
.speech-key-field > :deep(.n-checkbox) { margin-block-start: 6px; }
@media (min-width: 701px) { .speech-key-field > :deep(.n-checkbox) { margin-inline-start: 144px; } }
.speech-inline { display: flex; align-items: flex-end; gap: 8px; }
.speech-inline .settings-field { flex: 1; min-width: 0; }
.speech-inline :deep(.n-input) { min-width: 0; }
.speech-tools small { color: var(--settings-muted); }
.speech-profile-editor .settings-section-actions { margin-top: 16px; }
.speech-profile-editor .settings-section-actions > :last-child { margin-inline-start: auto; }
.speech-profile-editor :deep(.n-card__content) { max-height: calc(100dvh - 116px); overflow: auto; scrollbar-width: none; }
</style>
