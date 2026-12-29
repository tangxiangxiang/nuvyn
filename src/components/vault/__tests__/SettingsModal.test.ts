// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { routerKey } from 'vue-router'
import { NCheckbox, NInputNumber, NSelect, NSwitch } from 'naive-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useI18n } from '../../../composables/useI18n'
import { AppShellContextKey } from '../../../composables/appShellContext'
import SettingsModal from '../SettingsModal.vue'
import TagManagementPanel from '../TagManagementPanel.vue'
import { useEditorPreferences } from '../../../composables/vault/useEditorPreferences'
import { useFileTreePreferences } from '../../../composables/vault/useFileTreePreferences'

const settingsAuth = vi.hoisted(() => ({
  state: { value: 'authenticated' },
  transitionKind: { value: null },
  user: { value: { id: 1, username: 'owner' } as { id: number; username: string } | null },
}))

vi.mock('../../../composables/useAuth', () => ({
  useAuth: () => settingsAuth,
}))

const getAiProfiles = vi.fn()
const listSpeechProfiles = vi.fn()
const skipLegacySpeechEnrollment = vi.fn()
const saveSpeechProfile = vi.fn()
const setSpeechDefault = vi.fn()
const setTtsConsent = vi.fn()
const speechOffer = vi.fn()
const clearNoteSpeechCache = vi.fn(async (_signal?: AbortSignal) => ({ bytes: 0, limitBytes: 536870912 }))
const createAiProfile = vi.fn()
const updateAiProfile = vi.fn()
const activateAiProfile = vi.fn()
const deleteAiProfile = vi.fn()
const testAiProfileConnection = vi.fn()
const getMetadataMigrationStatus = vi.fn()
const getFrontmatterCleanupPreview = vi.fn()
const cleanDocumentFrontmatter = vi.fn()
const restoreDocumentFrontmatter = vi.fn()
const confirm = vi.fn()
const loadActive = vi.fn()
const loadSettings = vi.fn()
const activateFocusTrap = vi.fn()
const deactivateFocusTrap = vi.fn()
const onFocusTrapTab = vi.fn()
const toastSuccess = vi.fn()
const toastError = vi.fn()
const listManagedTags = vi.fn()
const getUndoAvailability = vi.fn()
const listAttachments = vi.fn()
const refreshAttachmentIndex = vi.fn()
const getDiaryAccessPolicy = vi.hoisted(() => vi.fn())
const setDiaryAccessPolicy = vi.hoisted(() => vi.fn())
const refreshDiaryAccessSession = vi.hoisted(() => vi.fn())

vi.mock('../../../lib/ai-api', () => ({
  getAiProfiles: (...args: unknown[]) => getAiProfiles(...args),
  createAiProfile: (...args: unknown[]) => createAiProfile(...args),
  updateAiProfile: (...args: unknown[]) => updateAiProfile(...args),
  activateAiProfile: (...args: unknown[]) => activateAiProfile(...args),
  deleteAiProfile: (...args: unknown[]) => deleteAiProfile(...args),
  testAiProfileConnection: (...args: unknown[]) => testAiProfileConnection(...args),
}))

vi.mock('../../../lib/speech-api', () => ({
  getNoteSpeechCacheUsage: vi.fn(async () => ({ bytes: 1048576, limitBytes: 536870912 })),
  clearNoteSpeechCache: (signal?: AbortSignal) => clearNoteSpeechCache(signal),
  listSpeechProfiles: (...args: unknown[]) => listSpeechProfiles(...args),
  skipLegacySpeechEnrollment: (...args: unknown[]) => skipLegacySpeechEnrollment(...args),
  speechOffer: (...args: unknown[]) => speechOffer(...args),
  saveSpeechProfile: (...args: unknown[]) => saveSpeechProfile(...args),
  setSpeechDefault: (...args: unknown[]) => setSpeechDefault(...args),
  setTtsConsent: (...args: unknown[]) => setTtsConsent(...args),
}))

const speechProfile = { id: 'speech-only', name: 'Speech fixture', provider: 'minimax', baseURL: 'https://speech.example.test',
  configured: true, ttsModel: 'tts-fixture', ttsVoice: 'audiobook_male_1', asrModel: 'asr-fixture', version: 2 }
const speechDefaults = { profiles: [speechProfile], ttsProfileId: null, asrProfileId: null }

vi.mock('../../../lib/api', () => ({
  getMetadataMigrationStatus: (...args: unknown[]) => getMetadataMigrationStatus(...args),
  getFrontmatterCleanupPreview: (...args: unknown[]) => getFrontmatterCleanupPreview(...args),
  cleanDocumentFrontmatter: (...args: unknown[]) => cleanDocumentFrontmatter(...args),
  restoreDocumentFrontmatter: (...args: unknown[]) => restoreDocumentFrontmatter(...args),
}))

vi.mock('../../../lib/tag-management-api', () => ({
  listManagedTags: (...args: unknown[]) => listManagedTags(...args),
  applyTagOperation: vi.fn(),
  assertApplyResultMatchesReviewedPreview: vi.fn(),
  getTagOperationPreviewPage: vi.fn(),
  previewTagOperation: vi.fn(),
  TagManagementApiError: class extends Error {
    readonly code = 'CLIENT_PROTOCOL_ERROR'
  },
}))

vi.mock('../../../lib/tag-undo-api', () => ({
  getUndoAvailability: (...args: unknown[]) => getUndoAvailability(...args),
  applyUndo: vi.fn(),
  getUndoPreviewPage: vi.fn(),
  previewUndo: vi.fn(),
  TagUndoApiError: class extends Error {
    readonly code = 'CLIENT_PROTOCOL_ERROR'
  },
}))

vi.mock('../../../lib/attachments-api', () => ({
  listAttachments: (...args: unknown[]) => listAttachments(...args),
  refreshAttachmentIndex: (...args: unknown[]) => refreshAttachmentIndex(...args),
}))

vi.mock('../../../lib/diary-access-api', () => ({
  getDiaryAccessPolicy: (...args: unknown[]) => getDiaryAccessPolicy(...args),
  setDiaryAccessPolicy: (...args: unknown[]) => setDiaryAccessPolicy(...args),
}))

vi.mock('../../../composables/diary/useDiaryAccessSession', () => ({
  refreshDiaryAccessSession: (...args: unknown[]) => refreshDiaryAccessSession(...args),
}))

vi.mock('../../../composables/useToast', () => ({
  useToast: () => ({ success: toastSuccess, error: toastError, info: vi.fn() }),
}))

vi.mock('../../../composables/useConfirm', () => ({
  useConfirm: () => ({ confirm, confirmCancellable: (...args: unknown[]) => ({ promise: confirm(...args), cancel: vi.fn() }) }),
}))

vi.mock('../../../composables/useFocusTrap', () => ({
  useFocusTrap: () => ({
    activate: activateFocusTrap,
    deactivate: deactivateFocusTrap,
    onTab: onFocusTrapTab,
  }),
}))

vi.mock('../../../composables/vault/useAiHistory', () => ({
  useAiHistory: () => ({ loadActive, loadSettings }),
}))

vi.mock('../../../composables/vault/context/useVaultContext', () => ({
  useOptionalVaultContext: () => null,
}))

const openAiSettings = () => ({
  id: 'openai-profile', name: 'Agnes AI', createdAt: 1, updatedAt: 1,
  provider: 'openai' as const,
  configured: true,
  source: 'db' as const,
  maskedKey: '••••••••••••••••abcd',
  baseURL: 'https://apihub.agnes-ai.com/v1',
  model: 'agnes-2.5-flash',
})

const anthropicSettings = () => ({
  id: 'anthropic-profile', name: 'MiniMax', createdAt: 2, updatedAt: 2,
  provider: 'anthropic' as const,
  configured: true,
  source: 'db' as const,
  maskedKey: '••••••••wxyz',
  baseURL: '',
  model: 'claude-sonnet-4-6',
})

const migration = {
  summary: {
    total: 3,
    legacy: 0,
    imported: 3,
    verified: 3,
    cleaned: 1,
    failed: 0,
    orphaned: 0,
  },
  cleanedPaths: ['inbox/cleaned'],
}

const wrappers: VueWrapper[] = []

function mountSettings(options: {
  withTags?: boolean
  startOnGeneral?: boolean
  budgetSaved?: () => void
  budgetSaving?: () => boolean
  canLeaveExchange?: () => boolean
  beforeEach?: (guard: () => boolean) => () => void
} = {}) {
  const wrapper = mount(SettingsModal, {
    props: { open: true },
    global: {
      provide: {
        ...(options.budgetSaved ? { [AppShellContextKey as symbol]: { notifyLedgerBudgetSaved: options.budgetSaved } } : {}),
        ...(options.beforeEach ? { [routerKey as symbol]: { beforeEach: options.beforeEach } } : {}),
      },
      stubs: {
        LedgerBudgetManagement: defineComponent({
          emits: ['saved'],
          setup(_, { expose, emit }) {
            expose({ get saving() { return options.budgetSaving?.() ?? false } })
            return () => h('section', { class: 'budget-manager' }, [
              h('button', { onClick: () => emit('saved') }, '保存预算测试'),
            ])
          },
        }),
        LedgerImportWorkspace: defineComponent({
          emits: ['applied', 'reopen'],
          setup(_, { expose, emit }) {
            expose({ canLeave: options.canLeaveExchange ?? (() => true) })
            return () => h('section', { 'data-testid': 'ledger-import-workspace' }, [
              h('button', { onClick: () => emit('applied') }, '导入提交测试'),
              h('button', { onClick: () => emit('reopen') }, '重新打开测试'),
            ])
          },
        }),
      },
    },
    slots: options.withTags ? {
      tags: () => h(TagManagementPanel, {
        selectedTag: null,
        selectionEpoch: 0,
        syncAfterCommit: async () => ({ managedTags: [], selectedTag: null }),
        recoverCommittedOperation: async () => ({ managedTags: [], selectedTag: null }),
      }),
    } : undefined,
    attachTo: document.body,
  })
  wrappers.push(wrapper)
  if (!options.startOnGeneral) void nextTick(() => findButton('AI').click())
  return wrapper
}

function findButton(label: string): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
    .find((item) => item.textContent?.trim() === label)
  if (!button) throw new Error(`Button not found: ${label}`)
  return button
}

async function editModel(name = 'Agnes AI') {
  const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.settings-ai-profile'))
    .find(item => item.textContent?.includes(name))
  if (!button) throw new Error(`Profile not found: ${name}`)
  button.click()
  await flushPromises()
}

function fieldControl<T extends HTMLInputElement | HTMLSelectElement>(
  label: string,
  selector: 'input' | 'select',
): T {
  const field = Array.from(document.body.querySelectorAll<HTMLLabelElement>('label'))
    .find((item) => item.querySelector('.settings-field-label')?.textContent?.trim() === label)
  const control = field?.querySelector<T>(selector)
  if (!control) throw new Error(`Field not found: ${label}`)
  return control
}

function inputValue(input: HTMLInputElement, value: string) {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  useI18n().setLocale('zh')
  localStorage.clear()
  settingsAuth.user.value = { id: 1, username: 'owner' }
  vi.clearAllMocks()
  getAiProfiles.mockResolvedValue({ profiles: [openAiSettings(), anthropicSettings()], activeProfileId: 'openai-profile' })
  listSpeechProfiles.mockResolvedValue(speechDefaults)
  saveSpeechProfile.mockResolvedValue(speechProfile)
  setSpeechDefault.mockResolvedValue(speechDefaults)
  speechOffer.mockResolvedValue({ profile: speechProfile, consent: false })
  setTtsConsent.mockResolvedValue({ consent: false })
  updateAiProfile.mockResolvedValue(openAiSettings())
  createAiProfile.mockResolvedValue({ ...anthropicSettings(), id: 'new-profile', name: 'New' })
  activateAiProfile.mockImplementation(async (id: string) => ({ activeProfileId: id }))
  deleteAiProfile.mockResolvedValue({ deleted: true })
  testAiProfileConnection.mockResolvedValue({ ok: true, provider: 'openai', model: 'agnes-2.5-flash', checkedAt: 1, latencyMs: 326 })
  getMetadataMigrationStatus.mockResolvedValue(migration)
  getFrontmatterCleanupPreview.mockResolvedValue({ candidates: [], blocked: [] })
  listManagedTags.mockResolvedValue([])
  getUndoAvailability.mockRejectedValue(Object.assign(new Error('undo unavailable'), { code: 'UNDO_UNAVAILABLE' }))
  listAttachments.mockResolvedValue({
    items: [], total: 0, offset: 0, limit: 30,
    summary: {
      total: 0, knownBytes: 0, unknownByteSizeCount: 0, unknownReferenceCount: 0, complete: true,
      sources: {
        'board-asset': { count: 0, knownBytes: 0 },
        'vault-file': { count: 0, knownBytes: 0 },
        'board-material': { count: 0, knownBytes: 0 },
      },
    },
    indexStatus: {
      ready: true, refreshing: false, complete: true, refreshedAt: 1,
      sources: {
        'board-asset': { state: 'ready', itemCount: 0 },
        'vault-file': { state: 'ready', itemCount: 0 },
        'board-material': { state: 'ready', itemCount: 0 },
      },
    },
  })
  refreshAttachmentIndex.mockResolvedValue({ indexStatus: { ready: true } })
  getDiaryAccessPolicy.mockResolvedValue({ mode: 'standard' })
  setDiaryAccessPolicy.mockImplementation(async (mode: 'protected' | 'standard') => ({ mode }))
  refreshDiaryAccessSession.mockResolvedValue('UNLOCKED')
  cleanDocumentFrontmatter.mockResolvedValue({ changed: [], failed: [] })
  restoreDocumentFrontmatter.mockResolvedValue({ changed: [], failed: [] })
  confirm.mockResolvedValue(true)
  loadActive.mockResolvedValue(undefined)
  loadSettings.mockResolvedValue(undefined)
  deactivateFocusTrap.mockResolvedValue(undefined)
  useEditorPreferences().reset()
  useFileTreePreferences().compactFileTree.value = true
})

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  useI18n().setLocale('zh')
})

describe('SettingsModal', () => {
  it('opens on General with Diary privacy but no retired workspace selector', async () => {
    const wrapper = mountSettings({ startOnGeneral: true })
    await flushPromises()
    expect(document.body.querySelector('.settings-nav [aria-current]')?.textContent?.trim()).toBe('通用')
    expect(document.body.querySelector('#settings-general-title')?.textContent).toBe('通用')
    expect(document.body.textContent).not.toContain('默认工作区')
    expect(wrapper.findComponent(NSelect).exists()).toBe(false)
    expect(wrapper.findComponent(NSwitch).exists()).toBe(true)
  })

  it('loads Diary lock policy from the server and changes it only after password confirmation', async () => {
    const wrapper = mountSettings({ startOnGeneral: true })
    await flushPromises()

    const diarySwitch = wrapper.getComponent(NSwitch)
    expect(getDiaryAccessPolicy).toHaveBeenCalledTimes(1)
    expect(diarySwitch.props('value')).toBe(false)
    expect(document.body.textContent).toContain('开启后，进入 Diary 需要额外的密码验证。')

    diarySwitch.vm.$emit('update:value', true)
    await flushPromises()
    expect(document.body.querySelector('.diary-access-policy-dialog')).not.toBeNull()
    expect(setDiaryAccessPolicy).not.toHaveBeenCalled()

    inputValue(document.body.querySelector<HTMLInputElement>('#diary-access-policy-password')!, 'new-diary-access-password')
    inputValue(document.body.querySelector<HTMLInputElement>('#diary-access-policy-confirm')!, 'new-diary-access-password')
    document.body.querySelector<HTMLFormElement>('.diary-access-policy-dialog')!.requestSubmit()
    await flushPromises()

    expect(setDiaryAccessPolicy).toHaveBeenCalledWith('protected', 'new-diary-access-password')
    expect(refreshDiaryAccessSession).toHaveBeenCalledTimes(1)
    expect(diarySwitch.props('value')).toBe(true)
    expect(document.body.querySelector('.diary-access-policy-dialog')).toBeNull()
  })

  it('keeps the server policy selected when the dialog is cancelled or an update fails', async () => {
    const wrapper = mountSettings({ startOnGeneral: true })
    await flushPromises()
    const diarySwitch = wrapper.getComponent(NSwitch)

    diarySwitch.vm.$emit('update:value', true)
    await flushPromises()
    const cancel = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.diary-access-policy-dialog button'))
      .find(button => button.textContent?.trim() === '取消')!
    cancel.click()
    await flushPromises()
    expect(diarySwitch.props('value')).toBe(false)
    expect(setDiaryAccessPolicy).not.toHaveBeenCalled()

    diarySwitch.vm.$emit('update:value', true)
    await flushPromises()
    setDiaryAccessPolicy.mockRejectedValueOnce(new Error('server rejected change'))
    inputValue(document.body.querySelector<HTMLInputElement>('#diary-access-policy-password')!, 'new-diary-access-password')
    inputValue(document.body.querySelector<HTMLInputElement>('#diary-access-policy-confirm')!, 'new-diary-access-password')
    document.body.querySelector<HTMLFormElement>('.diary-access-policy-dialog')!.requestSubmit()
    await flushPromises()

    expect(diarySwitch.props('value')).toBe(false)
    expect(document.body.querySelector('.settings-general-policy-error')?.textContent).toContain('无法更新 Diary 访问设置')
    expect(document.body.querySelector('.diary-access-policy-dialog')).not.toBeNull()
  })

  it('recognizes a committed policy after a lost response and reports a separate refresh failure', async () => {
    getDiaryAccessPolicy.mockResolvedValueOnce({ mode: 'standard' }).mockResolvedValueOnce({ mode: 'protected' })
    setDiaryAccessPolicy.mockRejectedValueOnce(new Error('response lost'))
    refreshDiaryAccessSession.mockRejectedValueOnce(new Error('status unavailable'))
    const wrapper = mountSettings({ startOnGeneral: true })
    await flushPromises()
    const diarySwitch = wrapper.getComponent(NSwitch)
    diarySwitch.vm.$emit('update:value', true)
    await flushPromises()
    inputValue(document.body.querySelector<HTMLInputElement>('#diary-access-policy-password')!, 'new-diary-access-password')
    inputValue(document.body.querySelector<HTMLInputElement>('#diary-access-policy-confirm')!, 'new-diary-access-password')
    document.body.querySelector<HTMLFormElement>('.diary-access-policy-dialog')!.requestSubmit()
    await flushPromises()

    expect(setDiaryAccessPolicy).toHaveBeenCalledTimes(1)
    expect(refreshDiaryAccessSession).toHaveBeenCalledWith('protected')
    expect(diarySwitch.props('value')).toBe(true)
    expect(document.body.querySelector('.diary-access-policy-dialog')).toBeNull()
    expect(document.body.querySelector('.settings-general-policy-error')?.textContent).toContain('当前会话刷新失败')
  })

  it('requires the current Diary password to disable the lock and clears it whenever the dialog closes', async () => {
    getDiaryAccessPolicy.mockResolvedValue({ mode: 'protected' })
    const wrapper = mountSettings({ startOnGeneral: true })
    await flushPromises()
    const diarySwitch = wrapper.getComponent(NSwitch)
    expect(diarySwitch.props('value')).toBe(true)

    diarySwitch.vm.$emit('update:value', false)
    await flushPromises()
    const dialog = document.body.querySelector<HTMLFormElement>('.diary-access-policy-dialog')!
    expect(dialog.querySelectorAll('#diary-access-policy-password')).toHaveLength(1)
    expect(dialog.querySelector('#diary-access-policy-password')?.getAttribute('autocomplete')).toBe('current-password')
    expect(dialog.querySelector('#diary-access-policy-confirm')).toBeNull()
    inputValue(dialog.querySelector<HTMLInputElement>('#diary-access-policy-password')!, 'wrong-current-password')
    setDiaryAccessPolicy.mockRejectedValueOnce(Object.assign(new Error('password rejected'), {
      code: 'diary-access-invalid-password',
    }))
    dialog.requestSubmit()
    await flushPromises()

    expect(setDiaryAccessPolicy).toHaveBeenCalledWith('standard', 'wrong-current-password')
    expect(diarySwitch.props('value')).toBe(true)
    expect(document.body.querySelector('.diary-access-policy-dialog')).not.toBeNull()
    expect(document.body.querySelector('.diary-access-policy-error')?.textContent).toContain('日记访问密码错误')

    setDiaryAccessPolicy.mockRejectedValueOnce(Object.assign(new Error('rate limited'), {
      code: 'diary-access-rate-limited',
    }))
    document.body.querySelector<HTMLFormElement>('.diary-access-policy-dialog')!.requestSubmit()
    await flushPromises()
    expect(document.body.querySelector('.diary-access-policy-error')?.textContent).toContain('尝试次数过多')
    expect(diarySwitch.props('value')).toBe(true)

    const cancel = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.diary-access-policy-dialog button'))
      .find(button => button.textContent?.trim() === '取消')!
    cancel.click()
    await flushPromises()
    expect(document.body.querySelector('.diary-access-policy-dialog')).toBeNull()
    expect(diarySwitch.props('value')).toBe(true)

    diarySwitch.vm.$emit('update:value', false)
    await flushPromises()
    expect(document.body.querySelector<HTMLInputElement>('#diary-access-policy-password')?.value).toBe('')
    inputValue(document.body.querySelector<HTMLInputElement>('#diary-access-policy-password')!, 'correct-current-password')
    document.body.querySelector<HTMLFormElement>('.diary-access-policy-dialog')!.requestSubmit()
    await flushPromises()

    expect(setDiaryAccessPolicy).toHaveBeenLastCalledWith('standard', 'correct-current-password')
    expect(diarySwitch.props('value')).toBe(false)
    expect(document.body.querySelector('.diary-access-policy-dialog')).toBeNull()
  })

  it('opens on AI with active navigation, real providers, URL placeholder, and saved-key status', async () => {
    const wrapper = mountSettings()
    await flushPromises()

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    expect(dialog?.getAttribute('aria-label')).toBe('设置')
    expect(document.body.querySelector('.settings-nav [aria-current]')?.textContent?.trim()).toBe('AI')
    expect(document.body.querySelector('#settings-ai-title')?.textContent).toBe('模型配置')
    expect(document.body.textContent).not.toContain('命名配置与默认模型')

    expect(document.body.querySelector('.settings-ai-editor')).toBeNull()
    expect(document.body.querySelector('.settings-ai-profile-default')?.textContent).toBe('默认')
    await editModel()
    expect(document.body.querySelector('.settings-ai-editor')?.getAttribute('aria-label')).toBe('编辑配置')

    const provider = wrapper.getComponent(NSelect)
    expect(provider.props('to')).toBe('.settings-ai-editor')
    expect(provider.props('options')).toEqual([
      { value: 'anthropic', label: 'Anthropic' },
      { value: 'openai', label: 'OpenAI' },
    ])
    expect(provider.props('value')).toBe('openai')

    const keyInput = fieldControl<HTMLInputElement>('API Key', 'input')
    expect(keyInput.value).toBe('')
    expect(keyInput.placeholder).toBe('••••••••••••••••abcd')
    expect(document.body.querySelector('[role="status"]')?.textContent).toContain('已保存')
    expect(fieldControl<HTMLInputElement>('Base URL', 'input').placeholder).toBe('https://api.openai.com/v1')

    inputValue(keyInput, 'replacement-key')
    await flushPromises()
    expect(document.body.querySelector('.settings-key-status')).toBeNull()
  })

  it('shows the settings categories, remembers the selected page and resets to General when reopened', async () => {
    const wrapper = mountSettings({ startOnGeneral: true })
    await flushPromises()
    const labels = (selector: string) => Array.from(document.body.querySelectorAll(selector), el => el.textContent?.trim())
    expect(labels('.settings-category-list button')).toEqual(['通用', '外观', '快捷键', 'AI', '笔记', '日程', '账本', '白板', '附件管理', '数据与维护'])
    expect(labels('.settings-nav [aria-current]')).toEqual(['通用'])
    expect(labels('.settings-subnav button')).toEqual([])
    findButton('AI').click()
    await flushPromises()
    expect(labels('.settings-subnav button')).toEqual(['模型配置', '语音服务'])

    for (const [category, pages] of [
      ['快捷键', []],
      ['日程', []],
      ['账本', ['预算', '交易分类', '账户图标', '交易回收站', '导入导出']],
      ['附件管理', []],
      ['数据与维护', ['文档元数据', '数据完整性', '实例迁移', '实例重置']],
      ['笔记', ['编辑器', '标签']],
    ] as const) {
      findButton(category).click()
      await flushPromises()
      expect(labels('.settings-subnav button')).toEqual(pages)
      if (category === '快捷键') {
        expect(document.body.querySelector('.settings-shortcuts h3')?.textContent).toBe('快捷键')
        expect(document.body.querySelectorAll('.settings-shortcuts input[type="submit"], .settings-shortcuts button[type="submit"]')).toHaveLength(0)
      }
      if (category === '日程') expect(document.body.querySelector('.settings-section h3')?.textContent).toContain('表情图标')
    }
    findButton('标签').click()
    await flushPromises()
    findButton('日程').click()
    await flushPromises()
    findButton('笔记').click()
    await flushPromises()
    expect(labels('.settings-subnav [aria-current]')).toEqual(['标签'])

    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(labels('.settings-nav [aria-current]')).toEqual(['通用'])
    findButton('笔记').click()
    await flushPromises()
    expect(labels('.settings-subnav [aria-current]')).toEqual(['编辑器'])
  })

  it('renders the shared budget management directly and publishes saves', async () => {
    const budgetSaved = vi.fn()
    let saving = false
    const wrapper = mountSettings({ startOnGeneral: true, budgetSaved, budgetSaving: () => saving })
    await flushPromises()
    findButton('账本').click()
    await flushPromises()
    expect(document.body.querySelector('.settings-subnav [aria-current]')?.textContent?.trim()).toBe('预算')
    expect(document.body.querySelector('.budget-manager')).not.toBeNull()
    findButton('保存预算测试').click()
    expect(budgetSaved).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toBeUndefined()
    saving = true
    findButton('导入导出').click()
    await flushPromises()
    expect(document.body.querySelector('.budget-manager')).not.toBeNull()
    saving = false
    findButton('导入导出').click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="ledger-import-workspace"]')).not.toBeNull()
  })

  it('invalidates Home budget data on confirmed import, and remounts just the import section on reopen', async () => {
    const budgetSaved = vi.fn()
    let canLeave = true
    const wrapper = mountSettings({ startOnGeneral: true, budgetSaved, canLeaveExchange: () => canLeave })
    await flushPromises()
    findButton('账本').click()
    await flushPromises()
    findButton('导入导出').click()
    await flushPromises()
    const modal = document.body.querySelector('.settings-modal')
    const initial = document.body.querySelector('[data-testid="ledger-import-workspace"]')
    expect(initial).not.toBeNull()
    expect(budgetSaved).not.toHaveBeenCalled()
    findButton('导入提交测试').click()
    expect(budgetSaved).toHaveBeenCalledOnce()
    canLeave = false
    findButton('重新打开测试').click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="ledger-import-workspace"]')).toBe(initial)
    canLeave = true
    findButton('重新打开测试').click()
    await flushPromises()
    const reopened = document.body.querySelector('[data-testid="ledger-import-workspace"]')
    expect(reopened).not.toBe(initial)
    expect(reopened).not.toBeNull()
    expect(document.body.querySelector('.settings-modal')).toBe(modal)
    expect(document.body.querySelector('.settings-subnav [aria-current]')?.textContent?.trim()).toBe('导入导出')
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(budgetSaved).toHaveBeenCalledOnce()
  })

  it('keeps the import workspace embedded and guards leaving during an operation', async () => {
    let canLeave = false
    let guard: (() => boolean) | undefined
    const removeGuard = vi.fn()
    const wrapper = mountSettings({ startOnGeneral: true, canLeaveExchange: () => canLeave,
      beforeEach: check => { guard = check; return removeGuard } })
    await flushPromises()
    findButton('账本').click()
    await flushPromises()
    findButton('导入导出').click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="ledger-import-workspace"]')).not.toBeNull()
    expect(guard?.()).toBe(false)
    findButton('交易回收站').click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="ledger-import-workspace"]')).not.toBeNull()
    const close = document.body.querySelector<HTMLButtonElement>('.settings-header .settings-icon-btn')!
    close.click()
    await flushPromises()
    expect(wrapper.emitted('close')).toBeUndefined()
    canLeave = true
    expect(guard?.()).toBe(true)
    close.click()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
    expect(removeGuard).toHaveBeenCalledOnce()
  })

  it('guards category changes before the AI form unmounts and only confirms once', async () => {
    mountSettings()
    await flushPromises()
    await editModel()
    inputValue(fieldControl<HTMLInputElement>('API Key', 'input'), 'sk-unsaved')
    confirm.mockResolvedValueOnce(false)
    findButton('笔记').click()
    findButton('账本').click()
    await flushPromises()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(fieldControl<HTMLInputElement>('API Key', 'input').value).toBe('sk-unsaved')

    findButton('笔记').click()
    await flushPromises()
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(document.body.querySelector('.settings-subnav [aria-current]')?.textContent?.trim()).toBe('编辑器')
  })

  it('opens Attachments directly and switches categories without closing Settings', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    const currentUrl = window.location.href

    const attachments = findButton('附件管理')
    attachments.focus()
    attachments.click()
    await flushPromises()

    expect(document.body.querySelector('.settings-modal')?.classList.contains('is-attachment-manager')).toBe(true)
    expect(document.body.querySelector('.settings-nav [aria-current]')).toBe(attachments)
    expect(document.activeElement).toBe(attachments)
    expect(document.body.querySelector('.settings-subnav')).toBeNull()
    expect(document.body.querySelectorAll('.attachment-manager')).toHaveLength(1)
    expect(document.body.textContent).not.toContain('返回设置')
    expect(document.body.textContent).toContain('附件管理')
    expect(document.body.textContent).toContain('还没有可管理的附件')
    expect(listAttachments).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 0, limit: 30 }),
      expect.any(AbortSignal),
    )
    expect(window.location.href).toBe(currentUrl)

    findButton('数据与维护').click()
    await flushPromises()
    expect(document.body.querySelector('.settings-modal')?.classList.contains('is-attachment-manager')).toBe(false)
    expect(document.body.querySelector('.settings-nav [aria-current]')?.textContent?.trim()).toBe('数据与维护')
    expect(document.body.querySelector('.settings-subnav [aria-current]')?.textContent?.trim()).toBe('文档元数据')
    expect(wrapper.exists()).toBe(true)
  })

  it('routes unregistered images to Attachments and forgets the filter on ordinary navigation', async () => {
    const resource = 'attachments/images/sample.png'
    const api = await import('../../../lib/data-integrity')
    const inspect = vi.spyOn(api, 'inspectDataIntegrity').mockResolvedValue({
      checkedAt: 123, complete: true, truncated: false,
      domains: [{ domain: 'attachments', status: 'issues', issueCount: 1 }],
      issues: [{ id: 'image', domain: 'attachments', code: 'image-file-unregistered', occurrences: 1,
        resource, status: 'unregistered', severity: 'informational' }],
    })
    try {
      mountSettings({ startOnGeneral: true })
      await flushPromises()
      for (const label of ['数据与维护', '数据完整性']) {
        findButton(label).click()
        await flushPromises()
      }
      const instanceCheck = () => document.body.querySelector<HTMLButtonElement>('[aria-labelledby="instance-integrity-title"] button')
      instanceCheck()!.click()
      await flushPromises()
      findButton('在附件管理中查看').click()
      await flushPromises()
      expect(listAttachments.mock.calls.at(-1)?.[0]).toMatchObject({ search: resource, workspace: 'note' })
      findButton('数据与维护').click()
      await flushPromises()
      expect(instanceCheck()?.textContent?.trim()).toBe('检查')
      findButton('附件管理').click()
      await flushPromises()
      expect(listAttachments.mock.calls.at(-1)?.[0]).toMatchObject({ search: undefined, workspace: undefined })
    } finally { inspect.mockRestore() }
  })

  it('aborts an attachment list request when leaving the category and remounts only one manager on return', async () => {
    mountSettings({ startOnGeneral: true })
    await flushPromises()
    listAttachments.mockImplementationOnce(() => new Promise(() => {}))
    findButton('附件管理').click()
    await flushPromises()
    const signal = listAttachments.mock.calls[0]![1] as AbortSignal
    expect(signal.aborted).toBe(false)
    findButton('数据与维护').click()
    await flushPromises()
    expect(signal.aborted).toBe(true)
    expect(document.body.querySelector('.attachment-manager')).toBeNull()
    findButton('附件管理').click()
    await flushPromises()
    expect(listAttachments).toHaveBeenCalledTimes(2)
    expect(document.body.querySelectorAll('.attachment-manager')).toHaveLength(1)
  })

  it('does not test automatically and shows a real probe result after clicking Test connection', async () => {
    mountSettings()
    await flushPromises()
    await editModel()

    expect(testAiProfileConnection).not.toHaveBeenCalled()
    findButton('测试连接').click()
    await flushPromises()

    expect(testAiProfileConnection).toHaveBeenCalledWith('openai-profile', {
      name: 'Agnes AI',
      provider: 'openai',
      baseURL: 'https://apihub.agnes-ai.com/v1',
      model: 'agnes-2.5-flash',
    }, expect.any(AbortSignal))
    expect(document.body.querySelector('.settings-connection-status')?.textContent).toContain('已连接')
    expect(document.body.querySelector('.settings-connection-status')?.textContent).toContain('326 ms')
  })

  async function openSpeechSettings() {
    findButton('语音服务').click()
    await flushPromises()
  }

  it('protects unsaved LLM and speech profile drafts independently', async () => {
    mountSettings()
    await flushPromises()
    await editModel()
    inputValue(fieldControl<HTMLInputElement>('API Key', 'input'), 'unsaved-key')
    confirm.mockResolvedValueOnce(false)
    await openSpeechSettings()
    expect(fieldControl<HTMLInputElement>('API Key', 'input').value).toBe('unsaved-key')
    await openSpeechSettings()
    findButton('新增配置').click()
    await flushPromises()
    inputValue(fieldControl<HTMLInputElement>('名称', 'input'), 'unsaved speech')
    confirm.mockResolvedValueOnce(false)
    findButton('取消').click()
    await flushPromises()
    expect(fieldControl<HTMLInputElement>('名称', 'input').value).toBe('unsaved speech')
    findButton('取消').click()
    await flushPromises()
    expect(document.body.querySelector('.speech-profile-editor')).toBeNull()
    expect(saveSpeechProfile).not.toHaveBeenCalled()
  })

  it('retains failed speech saves and persists audio settings without changing chat defaults', async () => {
    listSpeechProfiles.mockResolvedValueOnce({ ...speechDefaults, profiles: [{ ...speechProfile, ttsVoice: 'saved-custom-voice' }] })
    mountSettings()
    await flushPromises()
    await openSpeechSettings()
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('.settings-ai-profile')).find(button => button.textContent?.includes('Speech fixture'))!.click()
    await flushPromises()
    inputValue(fieldControl<HTMLInputElement>('音色 ID', 'input'), 'custom-voice')
    saveSpeechProfile.mockRejectedValueOnce(new Error('save failed'))
    findButton('保存').click()
    await flushPromises()
    expect(fieldControl<HTMLInputElement>('音色 ID', 'input').value).toBe('custom-voice')
    expect(document.body.querySelector('.speech-profile-editor [role="alert"]')).toBeTruthy()
    findButton('保存').click()
    await flushPromises()
    expect(saveSpeechProfile).toHaveBeenLastCalledWith('speech-only', expect.objectContaining({
      ttsVoice: 'custom-voice', expectedVersion: 2, asrModel: 'asr-fixture',
    }), expect.any(AbortSignal))
    expect(document.body.querySelector('.speech-profile-editor')).toBeNull()
    expect(activateAiProfile).not.toHaveBeenCalled()
  })

  it('reports a recoverable legacy migration failure without using LLM profiles as speech', async () => {
    listSpeechProfiles.mockResolvedValue({ profiles: [], ttsProfileId: null, asrProfileId: null, migrationError: 'master-key-required', migrationConfirmation: 'fixture-confirmation' })
    mountSettings()
    await flushPromises()
    await openSpeechSettings()
    expect(document.body.textContent).toContain('旧语音配置未能迁移')
    findButton('重试').click()
    await flushPromises()
    expect(listSpeechProfiles).toHaveBeenCalledTimes(2)
    confirm.mockResolvedValueOnce(false)
    findButton('放弃迁移').click()
    await flushPromises()
    expect(skipLegacySpeechEnrollment).not.toHaveBeenCalled()
    skipLegacySpeechEnrollment.mockResolvedValue(speechDefaults)
    confirm.mockResolvedValueOnce(true)
    findButton('放弃迁移').click()
    await flushPromises()
    expect(skipLegacySpeechEnrollment).toHaveBeenCalledWith('fixture-confirmation', expect.any(AbortSignal))
    expect(document.body.textContent).not.toContain('旧语音配置未能迁移')
    expect(document.body.querySelector('.speech-profile-editor')).toBeNull()
    expect(getAiProfiles).toHaveBeenCalledTimes(1)
  })

  it('selects default synthesis and recognition independently', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    await openSpeechSettings()
    wrapper.findAllComponents(NSelect)[0]!.vm.$emit('update:value', 'speech-only')
    await flushPromises()
    wrapper.findAllComponents(NSelect)[1]!.vm.$emit('update:value', 'speech-only')
    await flushPromises()
    expect(setSpeechDefault.mock.calls.map(call => call.slice(0, 3))).toEqual([
      ['tts', { id: 'speech-only', version: 2 }, null],
      ['asr', { id: 'speech-only', version: 2 }, null],
    ])
    expect(setTtsConsent).not.toHaveBeenCalled()
  })

  it('confirms before clearing speech audio and refreshes usage without changing speech profiles', async () => {
    mountSettings()
    await flushPromises()
    await openSpeechSettings()
    expect(document.body.textContent).toContain('朗读缓存：1.0 / 512 MiB')
    const button = findButton('清除朗读缓存')
    confirm.mockResolvedValueOnce(false)
    button.click()
    await flushPromises()
    expect(clearNoteSpeechCache).not.toHaveBeenCalled()
    confirm.mockResolvedValueOnce(true)
    button.click()
    await flushPromises()
    expect(clearNoteSpeechCache).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('朗读缓存：0.0 / 512 MiB')
    expect(saveSpeechProfile).not.toHaveBeenCalled()
  })

  it('revokes only the selected TTS profile consent', async () => {
    listSpeechProfiles.mockResolvedValue({ ...speechDefaults, ttsProfileId: 'speech-only', ttsConsentProfileIds: ['speech-only'] })
    mountSettings()
    await flushPromises()
    await openSpeechSettings()
    findButton('撤回朗读授权').click()
    await flushPromises()
    expect(setTtsConsent).toHaveBeenCalledWith({ id: 'speech-only', version: 2 }, false, expect.any(AbortSignal))
    expect(setSpeechDefault).not.toHaveBeenCalled()
  })

  it('resets a connected status when the displayed configuration changes', async () => {
    mountSettings()
    await flushPromises()
    await editModel()
    findButton('测试连接').click()
    await flushPromises()
    expect(document.body.textContent).toContain('已连接')

    inputValue(fieldControl<HTMLInputElement>('模型', 'input'), 'new-model')
    await flushPromises()
    expect(document.body.querySelector('.settings-connection-status')?.textContent).toContain('未检测')
    expect(document.body.textContent).not.toContain('326 ms')
  })

  it('shows a safe failure state when the probe is rejected', async () => {
    testAiProfileConnection.mockRejectedValueOnce(Object.assign(new Error('upstream details'), {
      code: 'ai-authentication-failed',
    }))
    mountSettings()
    await flushPromises()
    await editModel()
    findButton('测试连接').click()
    await flushPromises()

    const status = document.body.querySelector('.settings-connection-status')
    expect(status?.textContent).toContain('连接失败')
    expect(status?.textContent).toContain('认证失败，请检查 API Key。')
  })

  it('aborts an in-flight probe when the modal closes', async () => {
    let signal: AbortSignal | undefined
    testAiProfileConnection.mockImplementationOnce((_id: string, _input: unknown, nextSignal: AbortSignal) => {
      signal = nextSignal
      return new Promise(() => {})
    })
    mountSettings()
    await flushPromises()
    await editModel()
    findButton('测试连接').click()
    await flushPromises()
    findButton('取消').click()
    await flushPromises()
    expect(signal?.aborted).toBe(true)
  })

  it('changes protocol locally without activating another profile and keeps the optional Anthropic URL placeholder', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    await editModel()
    const provider = wrapper.getComponent(NSelect)
    provider.vm.$emit('update:value', 'anthropic')
    await flushPromises()
    expect(activateAiProfile).not.toHaveBeenCalled()
    expect(updateAiProfile).not.toHaveBeenCalled()
    expect(provider.props('value')).toBe('anthropic')
    expect(fieldControl<HTMLInputElement>('Base URL', 'input').placeholder).toBe('可选')
    findButton('保存').click()
    await flushPromises()
    expect(confirm).toHaveBeenCalledWith('确认将此凭据用于另一种协议？', expect.any(String))
    expect(updateAiProfile).toHaveBeenCalledWith('openai-profile', expect.objectContaining({ provider: 'anthropic', confirmProviderChange: true }), expect.any(AbortSignal))
  })

  it('saves edited AI fields without changing the existing settings payload semantics', async () => {
    mountSettings()
    await flushPromises()
    await editModel()

    inputValue(fieldControl<HTMLInputElement>('API Key', 'input'), 'sk-new')
    inputValue(fieldControl<HTMLInputElement>('Base URL', 'input'), 'https://example.test/v1')
    inputValue(fieldControl<HTMLInputElement>('模型', 'input'), 'third-party-model')
    await flushPromises()
    findButton('保存').click()
    await flushPromises()

    expect(updateAiProfile).toHaveBeenCalledWith('openai-profile', {
      name: 'Agnes AI', provider: 'openai',
      apiKey: 'sk-new',
      baseURL: 'https://example.test/v1',
      model: 'third-party-model',
    }, expect.any(AbortSignal))
    expect(loadSettings).toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledWith('AI 设置已保存')
  })

  it('keeps Clear Key behind a profile-specific destructive confirmation', async () => {
    mountSettings()
    await flushPromises()
    await editModel()
    findButton('清除 Key').click()
    await flushPromises()
    expect(confirm).toHaveBeenCalledWith('清除「Agnes AI」（openai）的 API Key？', expect.any(String), expect.objectContaining({ destructive: true }))
    expect(updateAiProfile).toHaveBeenCalledWith('openai-profile', { clearKey: true }, expect.any(AbortSignal))
  })

  it.each(['master-key-required', 'master-key-invalid', 'master-key-file-unreadable', 'stored-key-invalid'])('keeps metadata and targeted credential recovery available for %s', async (code) => {
    getAiProfiles.mockResolvedValueOnce({ profiles: [{ ...openAiSettings(), credentialError: code }], activeProfileId: 'openai-profile' })
    mountSettings()
    await flushPromises()
    await editModel()
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(code)
    expect(fieldControl<HTMLInputElement>('名称', 'input').value).toBe('Agnes AI')
    expect(findButton('清除 Key').disabled).toBe(false)
    expect(findButton('设为默认').disabled).toBe(true)
  })

  it('retains entered fields and offers explicit retry after a failed save', async () => {
    updateAiProfile.mockRejectedValueOnce(Object.assign(new Error('master key mismatch'), { code: 'master-key-invalid' }))
    mountSettings()
    await flushPromises()
    await editModel()
    inputValue(fieldControl<HTMLInputElement>('API Key', 'input'), 'replacement-key')
    inputValue(fieldControl<HTMLInputElement>('模型', 'input'), 'unsaved-model')
    findButton('保存').click()
    await flushPromises()
    expect(fieldControl<HTMLInputElement>('API Key', 'input').value).toBe('replacement-key')
    expect(fieldControl<HTMLInputElement>('模型', 'input').value).toBe('unsaved-model')
    expect(toastError).toHaveBeenCalled()
    expect(findButton('保存').disabled).toBe(false)
  })

  it('preserves unsaved fields on cancelled switching or closing and never carries an entered key to another profile', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    await editModel()
    inputValue(fieldControl<HTMLInputElement>('API Key', 'input'), 'sk-unsaved')
    confirm.mockResolvedValueOnce(false)
    findButton('取消').click()
    await flushPromises()
    expect(fieldControl<HTMLInputElement>('API Key', 'input').value).toBe('sk-unsaved')
    expect(wrapper.emitted('close')).toBeUndefined()
    findButton('取消').click()
    await flushPromises()
    expect(document.body.querySelector('.settings-ai-editor')).toBeNull()
    await editModel('MiniMax')
    expect(fieldControl<HTMLInputElement>('名称', 'input').value).toBe('MiniMax')
    expect(fieldControl<HTMLInputElement>('API Key', 'input').value).toBe('')
    expect(activateAiProfile).not.toHaveBeenCalled()
  })

  it('saves model context and output overrides through the existing Profile editor', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    await editModel()
    const advanced = document.body.querySelector<HTMLDetailsElement>('.settings-ai-model-capabilities')!
    expect(advanced.open).toBe(false)
    advanced.open = true
    const [contextSize, outputSize] = wrapper.findAllComponents(NInputNumber)
    contextSize!.vm.$emit('update:value', 128_000)
    outputSize!.vm.$emit('update:value', 8_192)
    await flushPromises()
    findButton('保存').click()
    await flushPromises()
    expect(updateAiProfile).toHaveBeenCalledWith('openai-profile', expect.objectContaining({
      contextWindowTokens: 128_000, maxOutputTokens: 8_192,
    }), expect.any(AbortSignal))
    expect(updateAiProfile.mock.calls.at(-1)![1]).not.toHaveProperty('apiKey')
    expect(activateAiProfile).not.toHaveBeenCalled()
  })

  it('offers reasoning effort only for the official MiniMax model and saves it as a Profile option', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    await editModel()
    const selector = () => wrapper.findAllComponents(NSelect).find(control => control.attributes('aria-label') === '推理强度')
    expect(selector()).toBeUndefined()

    inputValue(fieldControl<HTMLInputElement>('Base URL', 'input'), 'https://api.minimax.io/v1')
    inputValue(fieldControl<HTMLInputElement>('模型', 'input'), 'MiniMax-M3.1-Flash')
    await flushPromises()
    expect(selector()?.props('value')).toBe('auto')
    selector()!.vm.$emit('update:value', 'high')
    inputValue(fieldControl<HTMLInputElement>('模型', 'input'), 'agnes-2.5-flash')
    await flushPromises()
    expect(selector()).toBeUndefined()
    inputValue(fieldControl<HTMLInputElement>('模型', 'input'), 'MiniMax-M3.1-Flash')
    await flushPromises()
    expect(selector()?.props('value')).toBe('auto')

    selector()!.vm.$emit('update:value', 'low')
    findButton('保存').click()
    await flushPromises()
    expect(updateAiProfile).toHaveBeenCalledWith('openai-profile', expect.objectContaining({
      model: 'MiniMax-M3.1-Flash', reasoningEffort: 'low',
    }), expect.any(AbortSignal))
  })

  it('creates a named profile without implicitly activating it', async () => {
    mountSettings()
    await flushPromises()
    findButton('新增配置').click()
    await flushPromises()
    inputValue(fieldControl<HTMLInputElement>('名称', 'input'), 'New')
    inputValue(fieldControl<HTMLInputElement>('API Key', 'input'), 'sk-new')
    await flushPromises()
    findButton('保存').click()
    await flushPromises()
    expect(createAiProfile).toHaveBeenCalledWith(expect.objectContaining({ name: 'New', provider: 'anthropic', apiKey: 'sk-new' }), expect.any(AbortSignal))
    expect(activateAiProfile).not.toHaveBeenCalled()
    expect(fieldControl<HTMLInputElement>('API Key', 'input').value).toBe('')
    expect(Array.from(document.body.querySelectorAll('.settings-ai-profile')).map(profile => profile.querySelector('strong')?.textContent)).toContain('New')
  })

  it('activates only by explicit action and refreshes the displayed runtime model', async () => {
    mountSettings()
    await flushPromises()
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('.settings-ai-profile')).find((el) => el.textContent?.includes('MiniMax'))!.click()
    await flushPromises()
    findButton('设为默认').click()
    await flushPromises()
    expect(activateAiProfile).toHaveBeenCalledWith('anthropic-profile', expect.any(AbortSignal))
    expect(loadSettings).toHaveBeenCalled()
    expect(document.body.querySelector('.settings-ai-profile-default')?.textContent).toBe('默认')
  })

  it('requires explicit confirmation to delete a default profile and disables AI rather than selecting another default', async () => {
    mountSettings()
    await flushPromises()
    await editModel()
    findButton('删除').click()
    await flushPromises()
    expect(confirm).toHaveBeenCalledWith('删除配置「Agnes AI」（openai）？', expect.stringContaining('禁用 AI'), expect.objectContaining({ destructive: true }))
    expect(deleteAiProfile).toHaveBeenCalledWith('openai-profile', true, expect.any(AbortSignal))
    expect(document.body.querySelectorAll('.settings-ai-profile-default')).toHaveLength(0)
    expect(document.body.querySelectorAll('.settings-ai-profile')).toHaveLength(1)
  })

  it('ignores a late connection result after switching to another profile', async () => {
    let resolve!: (value: unknown) => void
    testAiProfileConnection.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
    mountSettings()
    await flushPromises()
    await editModel()
    findButton('测试连接').click()
    await flushPromises()
    findButton('取消').click()
    await flushPromises()
    await editModel('MiniMax')
    resolve({ ok: true, provider: 'openai', model: 'old-model', checkedAt: 1, latencyMs: 42 })
    await flushPromises()
    expect(document.body.querySelector('.settings-connection-status')?.textContent).toContain('未检测')
    expect(document.body.textContent).not.toContain('old-model')
  })

  it('switches to the Editor and Metadata sections without changing their behavior surfaces', async () => {
    const wrapper = mountSettings({ withTags: true })
    await flushPromises()

    findButton('笔记').click()
    await flushPromises()
    expect(document.body.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('编辑器')
    expect(document.body.textContent).toContain('此设备上的 Monaco 偏好设置')
    expect(document.body.textContent).toContain('编辑器偏好')
    expect(wrapper.findAllComponents(NInputNumber)).toHaveLength(3)

    findButton('数据与维护').click()
    await flushPromises()
    expect(document.body.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('文档元数据')
    expect(document.body.textContent).toContain('SQLite 迁移与 Frontmatter 安全检查')
    expect(document.body.textContent).toContain('迁移状态')
    expect(document.body.textContent).toContain('3 已验证')

    findButton('笔记').click()
    await flushPromises()
    findButton('标签').click()
    await flushPromises()
    expect(document.body.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('标签')
    expect(document.body.textContent).toContain('管理标签并撤销最近一次更改')
    const settings = document.body.querySelector<HTMLElement>('.settings-modal')!
    expect(settings.querySelector('[data-tag-management-panel]')).toBeTruthy()
    expect(settings.querySelector('[data-action="manage-tags"]')).toBeNull()
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1)
  })

  it('keeps metadata actions reachable from Data & maintenance', async () => {
    getFrontmatterCleanupPreview.mockResolvedValueOnce({
      candidates: [{ path: 'inbox/legacy', customFields: [] }],
      blocked: [],
    })
    mountSettings()
    await flushPromises()
    findButton('数据与维护').click()
    await flushPromises()
    findButton('检查清理').click()
    await flushPromises()

    expect(findButton('恢复原始内容（1）').disabled).toBe(false)
    expect(findButton('移除 Frontmatter（1）').disabled).toBe(false)
    confirm.mockResolvedValueOnce(false)
    findButton('恢复原始内容（1）').click()
    await flushPromises()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(restoreDocumentFrontmatter).not.toHaveBeenCalled()


  })

  it('preserves Naive number bounds and exact numeric/boolean editor preference types', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    findButton('笔记').click()
    await flushPromises()

    const numberInputs = wrapper.findAllComponents(NInputNumber)
    expect(numberInputs.map((control) => [control.props('min'), control.props('max')])).toEqual([
      [11, 24],
      [16, 40],
      [60, 160],
    ])

    const tabSize = wrapper.getComponent(NSelect)
    expect(tabSize.props('options')).toEqual([
      { value: 2, label: '2 个空格' },
      { value: 4, label: '4 个空格' },
    ])
    tabSize.vm.$emit('update:value', 4)
    await flushPromises()
    expect(useEditorPreferences().tabSize.value).toBe(4)
    expect(typeof useEditorPreferences().tabSize.value).toBe('number')

    const checkboxes = wrapper.findAllComponents(NCheckbox)
    expect(checkboxes).toHaveLength(2)
    checkboxes[0].vm.$emit('update:checked', false)
    checkboxes[1].vm.$emit('update:checked', false)
    await flushPromises()
    expect(useEditorPreferences().typography.value).toBe(false)
    expect(useFileTreePreferences().compactFileTree.value).toBe(false)
  })

  it('opens on General without moving focus into a setting control', async () => {
    const wrapper = mount(SettingsModal, {
      props: { open: false },
      attachTo: document.body,
    })
    wrappers.push(wrapper)

    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(document.body.querySelector('.settings-nav [aria-current]')?.textContent?.trim()).toBe('通用')
    expect(document.body.querySelector('.settings-icon-btn')).toBe(document.activeElement)
    expect(document.body.querySelector('[data-testid="diary-access-policy-switch"]')).toBeTruthy()
    expect(document.body.querySelector('[data-testid="default-workspace-select"]')).toBeNull()
  })

  it('closes on Escape and continues routing Tab through the focus trap', async () => {
    const wrapper = mountSettings()
    await flushPromises()
    expect(activateFocusTrap).toHaveBeenCalledTimes(1)

    const backdrop = document.body.querySelector<HTMLElement>('.settings-backdrop')!
    backdrop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(onFocusTrapTab).toHaveBeenCalledTimes(1)

    backdrop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)

    await wrapper.setProps({ open: false })
    await flushPromises()
    expect(deactivateFocusTrap).toHaveBeenCalled()
  })

  it('does not unmount the active Tags page while its host reports an unsafe leave', async () => {
    const wrapper = mount(SettingsModal, {
      props: { open: true, activeSectionCanLeave: false },
      slots: { tags: () => h('section', { 'data-tag-management-panel': true }) },
      attachTo: document.body,
    })
    wrappers.push(wrapper)
    await flushPromises()

    findButton('笔记').click()
    await flushPromises()
    findButton('标签').click()
    await flushPromises()
    findButton('编辑器').click()
    findButton('账本').click()
    await flushPromises()
    expect(document.body.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('标签')

    document.body.querySelector<HTMLElement>('.settings-icon-btn')!.click()
    expect(wrapper.emitted('close')).toBeUndefined()

    await wrapper.setProps({ activeSectionCanLeave: true })
    document.body.querySelector<HTMLElement>('.settings-icon-btn')!.click()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
