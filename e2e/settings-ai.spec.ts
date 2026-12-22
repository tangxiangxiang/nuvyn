import { speechProbeAudio } from '../server/speech/probeAudio'
import { expect, test } from './fixtures/auth'
import type { Locator, Page } from '@playwright/test'

async function openSettings(page: Page, initialCategory: 'general' | 'ai' = 'ai') {
  await page.goto('/note')
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await expect(settings).toBeVisible()
  if (initialCategory === 'ai') {
    await settings.locator('.settings-category-list').getByRole('button', { name: 'AI', exact: true }).click()
  }
  return settings
}
const profileEditor = (page: Page) => page.locator('.settings-ai-editor')
const fields = (editor: Locator) => ({
  name: editor.getByRole('textbox', { name: /^(名称|Name)/ }),
  key: editor.locator('input[type="password"]'),
  url: editor.locator('input[type="url"]'),
  model: editor.getByPlaceholder('claude-sonnet-4-6'),
})
// Only this isolated E2E server is mutated. Track IDs, not global deletions.
let ids: string[] = []
let previousDefault: string | null

test.beforeEach(async ({ request }) => {
  const response = await request.get('/api/ai/profiles')
  expect(response.ok()).toBe(true)
  previousDefault = (await response.json()).activeProfileId
  ids = []
})
test.afterEach(async ({ request }) => {
  for (const id of ids) {
    const result = await request.delete(`/api/ai/profiles/${id}`, { data: { disableDefault: true } })
    expect([200, 404]).toContain(result.status())
  }
  if (previousDefault) expect((await request.put(`/api/ai/profiles/${previousDefault}/activate`)).ok()).toBe(true)
})

test('creates same-protocol profiles, explicitly selects default, and keeps profiles after reopening and refreshing', async ({ page, request }) => {
  const settings = await openSettings(page)
  for (const [name, model] of [['E2E Profile A', 'model-a'], ['E2E Profile B', 'model-b']]) {
    await settings.getByRole('button', { name: /新增配置|Add profile/ }).click()
    await fields(profileEditor(page)).name.fill(name!)
    await fields(profileEditor(page)).key.fill(`sk-e2e-${model}-not-a-real-key`)
    await fields(profileEditor(page)).url.fill(`https://${model}.example.test`)
    await fields(profileEditor(page)).model.fill(model!)
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/ai/profiles') && r.request().method() === 'POST')
    await profileEditor(page).locator('.settings-ai-profile-actions').getByRole('button', { name: /^(保存|Save)$/ }).click()
    const result = await saved
    expect(result.status()).toBe(201)
    ids.push((await result.json()).id)
    await expect(settings.locator('.settings-ai-profile').filter({ hasText: name! })).toBeVisible()
    await expect(fields(profileEditor(page)).key).toHaveValue('')
    await expect(fields(profileEditor(page)).key).toHaveAttribute('placeholder', '••••••••')
    await profileEditor(page).getByRole('button', { name: /^(取消|Cancel)$/ }).click()
    await expect(profileEditor(page)).toBeHidden()
  }
  const data = await (await request.get('/api/ai/profiles')).json()
  expect(data.activeProfileId).toBe(previousDefault)
  expect(JSON.stringify(data)).not.toContain('not-a-real-key')
  const nextDefault = settings.locator('.settings-ai-profile').filter({ hasText: 'E2E Profile B' })
  await nextDefault.click()
  await profileEditor(page).getByRole('button', { name: /设为默认|Set as default/ }).click()
  await expect(nextDefault.locator('.settings-ai-profile-default')).toBeVisible()
  await profileEditor(page).getByRole('button', { name: /^(取消|Cancel)$/ }).click()
  await expect(nextDefault).toBeFocused()
  await settings.getByRole('button', { name: /关闭|Close/, exact: true }).click()
  await expect(settings).toHaveCount(0)
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const reopenedSettings = page.locator('.settings-modal')
  await expect(reopenedSettings).toBeVisible()
  await reopenedSettings.locator('.settings-category-list').getByRole('button', { name: 'AI', exact: true }).click()
  await expect(profileEditor(page)).toBeHidden()
  await reopenedSettings.locator('.settings-ai-profile').filter({ hasText: 'E2E Profile B' }).click()
  await expect(fields(profileEditor(page)).model).toHaveValue('model-b')
  await page.reload()
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const refreshedSettings = page.locator('.settings-modal')
  await expect(refreshedSettings).toBeVisible()
  await refreshedSettings.locator('.settings-category-list').getByRole('button', { name: 'AI', exact: true }).click()
  await expect(refreshedSettings.locator('.settings-ai-profile').filter({ hasText: 'E2E Profile B' }).locator('.settings-ai-profile-default')).toBeVisible()
  await refreshedSettings.locator('.settings-ai-profile').filter({ hasText: 'E2E Profile A' }).click()
  await expect(fields(profileEditor(page)).model).toHaveValue('model-a')
  await expect(fields(profileEditor(page)).url).toHaveValue('https://model-a.example.test')
})

test('protocol menu supports real pointer and keyboard selection, Escape, and Settings focus trap', async ({ page }) => {
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: /新增配置|Add profile/ }).click()
  const provider = page.getByTestId('settings-provider')
  await provider.click()
  const option = page.locator('.n-base-select-option').filter({ hasText: /^OpenAI$/ })
  await expect(option).toBeVisible()
  await expect.poll(() => option.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  })).toBe(true)
  await option.click()
  await expect(provider).toContainText('OpenAI')
  await provider.click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.n-base-select-menu:visible')).toHaveCount(0)
  await expect(settings).toBeVisible()
  await provider.locator('[tabindex="0"]').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(provider).toContainText('Anthropic')
  await expect(settings).toBeVisible()
  expect(await profileEditor(page).evaluate(editor => editor.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(profileEditor(page)).toBeHidden()
  await expect(settings.getByRole('button', { name: /新增配置|Add profile/ })).toBeFocused()
  const close = settings.getByRole('button', { name: /关闭|Close/, exact: true })
  await close.focus()
  await page.keyboard.press('Shift+Tab')
  await expect.poll(() => settings.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
})

test('protects unsaved fields and failed saves, tests only the selected profile, and confirms deleting the default', async ({ page, request }) => {
  for (const name of ['E2E Saved A', 'E2E Saved B']) {
    const r = await request.post('/api/ai/profiles', { data: { name, provider: 'anthropic', apiKey: 'sk-e2e-only-not-real', model: 'model-saved' } })
    expect(r.status()).toBe(201)
    ids.push((await r.json()).id)
  }
  expect((await request.put(`/api/ai/profiles/${ids[0]}/activate`)).ok()).toBe(true)
  const settings = await openSettings(page)
  const editor = profileEditor(page)
  await settings.locator('.settings-ai-profile').filter({ hasText: 'E2E Saved A' }).click()
  const current = fields(editor)
  await current.model.fill('unsaved-model')
  await page.keyboard.press('Escape')
  const discard = page.locator('[role="alertdialog"], [role="dialog"]').filter({ hasText: /放弃尚未保存|Discard unsaved/ })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: /取消|Cancel/ }).click()
  await expect(current.model).toHaveValue('unsaved-model')
  await page.route(`**/api/ai/profiles/${ids[0]}`, (route) => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 500, json: { error: 'Fixture save failure' } }) : route.continue())
  await current.key.fill('sk-unsaved-test')
  await profileEditor(page).locator('.settings-ai-profile-actions').getByRole('button', { name: /^(保存|Save)$/ }).click()
  await expect(page.getByText(/Fixture save failure/)).toBeVisible()
  await expect(current.model).toHaveValue('unsaved-model')
  await expect(current.key).toHaveValue('sk-unsaved-test')
  await page.route(`**/api/ai/profiles/${ids[0]}/test-connection`, async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ name: 'E2E Saved A', model: 'unsaved-model', apiKey: 'sk-unsaved-test' })
    await route.fulfill({ json: { ok: true, provider: 'anthropic', model: 'unsaved-model', checkedAt: 1, latencyMs: 12 } })
  })
  await editor.getByRole('button', { name: /测试连接|Test connection/ }).click()
  await expect(editor.locator('.settings-connection-status')).toContainText(/已连接|Connected/)
  expect((await (await request.get('/api/ai/profiles')).json()).profiles.find((p: { id: string }) => p.id === ids[0]).model).toBe('model-saved')
  await current.model.fill('changed-again')
  await expect(editor.locator('.settings-connection-status')).toContainText(/未检测|Not tested/)
  await editor.getByRole('button', { name: /^(删除|Delete)$/ }).click()
  await discard.getByRole('button', { name: /确定|Confirm/ }).click()
  const deletion = page.locator('[role="alertdialog"], [role="dialog"]').filter({ hasText: /删除配置|Delete profile/ })
  await expect(deletion).toContainText('E2E Saved A')
  await expect(deletion).toContainText(/禁用 AI|disables AI/)
  await deletion.getByRole('button', { name: /确定|Confirm/ }).click()
  await expect(settings.locator('.settings-ai-profile').filter({ hasText: 'E2E Saved A' })).toHaveCount(0)
  expect((await (await request.get('/api/ai/profiles')).json()).activeProfileId).toBeNull()
  expect((await (await request.get('/api/ai/profiles')).json()).profiles.some((p: { id: string }) => p.id === ids[1])).toBe(true)
})

test.describe('tablet touch', () => {
  test.use({ hasTouch: true, viewport: { width: 820, height: 1180 } })
  test('opens protocol options and selects a protocol by touch', async ({ page }) => {
    const settings = await openSettings(page)
    await settings.getByRole('button', { name: /新增配置|Add profile/ }).tap()
    await page.getByTestId('settings-provider').tap()
    await page.locator('.n-base-select-option').filter({ hasText: /^OpenAI$/ }).tap()
    await expect(page.getByTestId('settings-provider')).toContainText('OpenAI')
    await expect.poll(() => profileEditor(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  })
})

test.describe('phone settings navigation', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 780 } })

  test('confirms before skipping blocked speech enrollment on a dark mobile layout', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    const data = { profiles: [], ttsProfileId: null, asrProfileId: null }
    let skipped = false
    await page.route('**/api/speech/profiles', route => route.fulfill({ json: skipped ? data : {
      ...data, migrationError: 'legacy-profile-missing', migrationConfirmation: 'fixture-confirmation',
    } }))
    await page.route('**/api/speech/legacy-enrollment/skip', async route => {
      expect(route.request().postDataJSON()).toEqual({ confirm: true, expected: 'fixture-confirmation' })
      skipped = true
      await route.fulfill({ json: data })
    })
    const settings = await openSettings(page, 'general')
    await settings.getByRole('combobox', { name: /设置分类|Settings categories/ }).selectOption('ai')
    await settings.getByRole('button', { name: /^(语音服务|Speech services)$/ }).tap()
    const skip = settings.getByRole('button', { name: /^(放弃迁移|Skip migration)$/ })
    const dialog = page.getByRole('dialog').filter({ hasText: /放弃旧语音配置迁移|Skip migration of old speech/ })
    await skip.tap()
    await dialog.getByRole('button', { name: /^(取消|Cancel)$/ }).tap()
    expect(skipped).toBe(false)
    await expect(skip).toBeVisible()
    expect(await settings.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await skip.tap()
    await dialog.getByRole('button', { name: /^(放弃迁移|Skip migration)$/ }).tap()
    await expect(skip).toBeHidden()
    expect(skipped).toBe(true)
    await expect(page.locator('.speech-profile-editor')).toBeHidden()
  })

  test('keeps focus out of inputs and switches pages without horizontal overflow', async ({ page }) => {
    const settings = await openSettings(page, 'general')
    const categories = settings.getByRole('combobox', { name: /设置分类|Settings categories/ })
    const close = settings.getByRole('button', { name: /^(关闭|Close)$/ })
    await expect(close).toBeFocused()
    await expect(settings.locator('.settings-category-list')).toBeHidden()
    await expect.poll(() => categories.locator('option').evaluateAll(options =>
      options.map(option => (option as HTMLOptionElement).value),
    )).toEqual(['general', 'appearance', 'shortcuts', 'ai', 'note', 'diary', 'ledger', 'board', 'attachments', 'maintenance'])
    await expect(categories).toHaveValue('general')
    await expect(settings.getByTestId('diary-access-policy-switch')).toBeVisible()
    await expect(settings.getByTestId('default-workspace-select')).toHaveCount(0)
    await expect(settings.locator('.settings-subnav')).toHaveCount(0)
    await categories.selectOption('shortcuts')
    await expect(settings.locator('[data-shortcut-id="note-layout-menu"]')).toBeVisible()
    await categories.selectOption('ai')
    await expect(settings.locator('.settings-subnav button')).toHaveCount(2)
    await page.keyboard.press('Shift+Tab')
    expect(await settings.evaluate(el => el.contains(document.activeElement))).toBe(true)

    await settings.locator('.settings-subnav').getByRole('button', { name: /^(语音服务|Speech services)$/ }).tap()
    await expect(settings.getByRole('textbox')).toHaveCount(0)
    await settings.getByRole('button', { name: /新增配置|Add profile/ }).tap()
    const speechEditor = page.locator('.speech-profile-editor')
    await speechEditor.getByRole('textbox', { name: /^(名称|Name)/ }).fill('Unsaved voice')
    await speechEditor.getByRole('button', { name: /^(取消|Cancel)$/ }).tap()
    const discard = page.getByRole('dialog').filter({ hasText: /放弃尚未保存的朗读|Discard unsaved speech/ })
    await expect(discard).toBeVisible()
    await discard.getByRole('button', { name: /取消|Cancel/ }).tap()
    await expect(speechEditor.getByRole('textbox', { name: /^(名称|Name)/ })).toHaveValue('Unsaved voice')
    expect(await speechEditor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await speechEditor.getByRole('button', { name: /^(取消|Cancel)$/ }).tap()
    await discard.getByRole('button', { name: /确定|确认|Discard|Confirm/ }).tap()
    await expect(speechEditor).toBeHidden()
    await expect(categories).toHaveValue('ai')

    await categories.selectOption('ledger')
    await expect(settings.locator('.settings-subnav [aria-current]')).toHaveText(/^(预算|Budget)$/)
    await settings.locator('.settings-subnav').getByRole('button', { name: /交易分类|Transaction categories/ }).tap()
    await expect(settings.locator('.settings-subnav [aria-current]')).toHaveText(/交易分类|Transaction categories/)
    await settings.locator('.settings-subnav').getByRole('button', { name: /账户图标|Account icons/ }).tap()
    await expect(settings.locator('.settings-ledger-icon-options')).toBeVisible()
    await categories.selectOption('diary')
    await expect(settings.locator('.settings-subnav')).toHaveCount(0)
    await categories.selectOption('ledger')
    await expect(settings.locator('.settings-subnav [aria-current]')).toHaveText(/账户图标|Account icons/)

    await expect(categories.locator('option[value="attachments"]')).toHaveText(/^(附件管理|Attachments)$/)
    await categories.selectOption('attachments')
    const library = settings.locator('.attachment-manager')
    await expect(library.getByRole('heading', { name: /^(附件管理|Attachment Manager)$/ })).toBeVisible()
    await expect(settings.locator('.settings-subnav')).toHaveCount(0)
    await expect(library).toHaveAttribute('aria-busy', 'false')
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      const layout = await settings.locator('.settings-detail').evaluate(el => ({
        overflow: el.scrollWidth - el.clientWidth,
        scrollbars: getComputedStyle(el).scrollbarWidth,
      }))
      expect(layout.overflow).toBeLessThanOrEqual(1)
      expect(layout.scrollbars).toBe('none')
    }

    await categories.selectOption('maintenance')
    await expect(library).toHaveCount(0)
    await expect(settings.locator('.settings-subnav button')).toHaveText([
      /^(文档元数据|Document metadata)$/,
      /^(数据完整性|Data Integrity)$/,
      /^(实例迁移|Instance migration)$/,
      /^(实例重置|Instance Reset)$/,
    ])
    await settings.getByRole('button', { name: /^(实例迁移|Instance migration)$/ }).click()
    await expect(settings.getByRole('heading', { name: /导出加密迁移包|Export an encrypted migration package/ })).toBeVisible()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      for (const selector of ['.settings-nav', '.settings-subnav', '.settings-detail']) {
        const layout = await settings.locator(selector).evaluate(el => el.scrollWidth - el.clientWidth)
        expect(layout).toBeLessThanOrEqual(1)
      }
    }
    await categories.selectOption('attachments')
    await expect(library).toBeVisible()
    await close.press('Escape')
    await expect(settings).toHaveCount(0)
    await expect(page.locator('.attachment-manager, .attachment-library-overlay')).toHaveCount(0)
  })
})

for (const mobile of [false, true]) for (const scheme of ['light', 'dark'] as const) {
  test.describe(`speech profile ${mobile ? 'mobile' : 'desktop'}/${scheme}`, () => {
    test.use({ colorScheme: scheme, ...(mobile ? { viewport: { width: 430, height: 820 }, hasTouch: true } : {}) })
    test('previews a saved speech profile and tests ASR', async ({ page, request }) => {
      const defaults = await (await request.get('/api/speech/profiles')).json() as { ttsProfileId: string | null; asrProfileId: string | null }
      let profile: { id: string; version: number } | undefined
      let probes = 0
      let asrProbes = 0
      let expectedVoice: string | undefined
      let action: 'ok' | 'stale' | 'failure' | 'hold' = 'ok'
      let resolveProbe: (() => void) | undefined
      await page.addInitScript(() => {
        const state = { played: 0, revoked: 0 }
        Object.assign(window, { speechPreviewEvidence: state })
        const play = HTMLMediaElement.prototype.play
        HTMLMediaElement.prototype.play = function () {
          state.played++
          if (state.played === 1) return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'))
          return play.call(this)
        }
        const revoke = URL.revokeObjectURL
        URL.revokeObjectURL = url => { state.revoked++; revoke(url) }
      })
      await page.route('**/api/speech/profiles/test/*', async route => {
        const synthesis = route.request().url().endsWith('/tts')
        if (synthesis) probes++
        else asrProbes++
        expect(route.request().postDataJSON()).toEqual({ confirm: true, selection: { id: profile?.id, version: profile?.version },
          ...(synthesis ? { preview: expect.stringMatching(/^(zh|en)$/), ...(expectedVoice ? { voiceId: expectedVoice } : {}) } : {}) })
        const current = action
        if (current === 'hold') await new Promise<void>(resolve => { resolveProbe = resolve })
        if (current === 'failure' || current === 'stale') {
          return route.fulfill({ status: current === 'stale' ? 409 : 502, json: { code: current === 'stale' ? 'speech-profile-changed' : 'speech-provider-model' } })
        }
        if (synthesis) await route.fulfill({ contentType: 'audio/mpeg', body: Buffer.from(await speechProbeAudio().arrayBuffer()) }).catch(() => {})
        else await route.fulfill({ json: { ready: true } }).catch(() => {})
      })
      try {
        const settings = await openSettings(page, mobile ? 'general' : 'ai')
        if (mobile) await settings.getByRole('combobox', { name: /设置分类|Settings categories/ }).selectOption('ai')
        await settings.getByRole('button', { name: /^(智能朗读|语音服务|Speech services?|Read aloud)$/i }).click()
        await settings.getByRole('button', { name: /新增配置|Add profile/ }).click()
        const editor = page.locator('.speech-profile-editor')
        await editor.getByRole('textbox', { name: /^(名称|Name)/ }).fill('Compatible demo')
        await editor.locator('input[type=password]').fill('temporary-minimax-key')
        await editor.getByLabel(/^(协议|服务商|Protocol|Provider)$/, { exact: true }).click()
        await editor.getByText('OpenAI Compatible', { exact: true }).click()
        await expect(editor.locator('input[type=password]')).toHaveValue('')
        await editor.locator('input[type=password]').fill('synthetic-compatible-key')
        await editor.getByPlaceholder('https://api.openai.com/v1').fill('https://fixture.example.test/v1')
        await editor.getByRole('textbox', { name: /^(模型|Model)/ }).fill('fixture-tts')
        await editor.getByRole('textbox', { name: /^(音色|Voice)/ }).fill('fixture-voice')
        await editor.getByRole('checkbox', { name: /语音识别|Speech recognition/i }).click()
        await editor.getByRole('textbox', { name: /^(模型|Model)/ }).last().fill('fixture-asr')
        const saved = page.waitForResponse(r => r.url().endsWith('/api/speech/profiles') && r.request().method() === 'POST')
        await editor.getByRole('button', { name: /^(保存|Save)$/ }).click()
        const response = await saved
        expect(response.status()).toBe(201)
        profile = await response.json()
        await settings.getByRole('button', { name: /Compatible demo/ }).click()
        await expect(editor.locator('input[readonly]')).toHaveValue('OpenAI Compatible')
        const preview = editor.getByRole('button', { name: /^(试听音色|Preview voice)$/ })
        const stop = editor.getByRole('button', { name: /^(停止试听|Stop preview)$/ })
        const asr = editor.getByRole('button', { name: /测试识别|Test transcription/ })
        const cancel = editor.getByRole('button', { name: /取消测试|Cancel test/ })
        const dialog = page.getByRole('dialog').filter({ hasText: /可能产生 API 用量|may incur API usage/ })
        if (process.env.NUVYN_SPEECH_SCREENSHOTS) await editor.screenshot({ path: process.env.NUVYN_SPEECH_SCREENSHOTS + `/speech-profile-${mobile ? 'mobile' : 'desktop'}-${scheme}.png`, animations: 'disabled' })
        expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        const choose = async (button: Locator, choice: RegExp) => {
          const activate = (control: Locator) => mobile ? control.tap() : control.click()
          await activate(button)
          await expect(dialog).toBeVisible()
          await activate(dialog.getByRole('button', { name: choice }))
        }
        await choose(preview, /^(取消|Cancel)$/)
        expect(probes).toBe(0)
        await choose(preview, /^(试听音色|Preview voice)$/)
        await expect(editor.getByText(/音频已就绪|Audio is ready/)).toBeVisible()
        await preview.click()
        await expect(stop).toBeVisible()
        await stop.click()
        const evidence = () => page.evaluate(() => (window as typeof window & { speechPreviewEvidence: { played: number; revoked: number } }).speechPreviewEvidence)
        await expect.poll(evidence).toEqual({ played: 2, revoked: 1 })
        expect(probes).toBe(1)

        action = 'failure'
        await choose(preview, /^(试听音色|Preview voice)$/)
        await expect(editor.getByRole('alert')).toContainText(/不支持所配置的模型|does not support the configured model/)
        await expect(preview).toBeEnabled()

        action = 'hold'
        await choose(preview, /^(试听音色|Preview voice)$/)
        await expect.poll(() => probes).toBe(3)
        await cancel.click()
        resolveProbe?.()
        await expect(editor.getByRole('status')).toContainText(/已取消|Cancelled/)
        await expect.poll(evidence).toEqual({ played: 2, revoked: 1 })

        const voice = editor.getByRole('textbox', { name: /^(音色|Voice)/ })
        await voice.fill('not-saved-voice')
        await expect(preview).toBeEnabled()
        await expect(asr).toBeEnabled()
        expectedVoice = 'not-saved-voice'
        await choose(preview, /^(试听音色|Preview voice)$/)
        await expect.poll(() => probes).toBe(4)
        await voice.fill('next-voice')
        resolveProbe?.()
        await expect(stop).toBeHidden()
        await expect.poll(evidence).toEqual({ played: 2, revoked: 1 })
        await voice.fill('fixture-voice')
        expectedVoice = undefined
        const models = editor.getByRole('textbox', { name: /^(模型|Model)/ })
        await models.first().fill('different-model')
        await expect(preview).toBeDisabled()
        await expect(asr).toBeEnabled()
        await models.first().fill('fixture-tts')
        const destination = editor.getByPlaceholder('https://api.openai.com/v1')
        await destination.fill('https://elsewhere.example.test/v1')
        await expect(preview).toBeDisabled()
        await expect(asr).toBeDisabled()
        await destination.fill('https://fixture.example.test/v1')
        await choose(asr, /^(取消|Cancel)$/)
        expect(asrProbes).toBe(0)
        action = 'ok'
        await choose(asr, /^(测试|Test)$/)
        await expect(editor.getByRole('status')).toContainText(/测试通过|test passed/)
        action = 'stale'
        await choose(asr, /^(测试|Test)$/)
        await expect(editor.getByRole('alert')).toContainText(/已变化|changed/i)

        action = 'hold'
        await choose(asr, /^(测试|Test)$/)
        await expect.poll(() => asrProbes).toBe(3)
        await cancel.click()
        resolveProbe?.()
        await expect(editor.getByRole('status')).toContainText(/已取消|Cancelled/)
        await expect(voice).toBeEditable()

        await choose(preview, /^(试听音色|Preview voice)$/)
        await expect.poll(() => probes).toBe(5)
        await page.keyboard.press('Escape')
        await expect(editor).toHaveCount(0)
        resolveProbe?.()
        await expect(settings.getByRole('button', { name: /Compatible demo/ })).toBeFocused()
        await expect.poll(evidence).toEqual({ played: 2, revoked: 1 })
        const settingsResponse = await request.get('/api/speech/profiles')
        expect(await settingsResponse.json()).toMatchObject({ ttsProfileId: defaults.ttsProfileId, asrProfileId: defaults.asrProfileId })
      } finally {
        if (profile) expect((await request.delete('/api/speech/profiles/' + profile.id, { data: { version: profile.version, disableDefaults: true } })).ok()).toBe(true)
      }
    })
    test('selects localized MiniMax voices and stages credential removal', async ({ page, request }) => {
      const created = await request.post('/api/speech/profiles', { data: {
        provider: 'minimax', name: 'MiniMax voice fixture', apiKey: 'sk-cp-synthetic', baseURL: '',
        ttsModel: 'speech-2.8-turbo', ttsVoice: 'workspace-custom', asrModel: 'asr-1.0',
      } })
      expect(created.status()).toBe(201)
      const profile = await created.json()
      let previewed: string | undefined
      await page.route('**/api/speech/profiles/test/tts', async route => {
        const { voiceId, selection, confirm } = route.request().postDataJSON()
        expect(selection).toEqual({ id: profile.id, version: profile.version })
        expect(confirm).toBe(true)
        previewed = voiceId
        await route.fulfill({ contentType: 'audio/mpeg', body: Buffer.from(await speechProbeAudio().arrayBuffer()) })
      })
      try {
        const settings = await openSettings(page, mobile ? 'general' : 'ai')
        if (mobile) await settings.getByRole('combobox', { name: /设置分类|Settings categories/ }).selectOption('ai')
        await settings.getByRole('button', { name: /^(语音服务|Speech services)$/ }).click()
        const profileRow = settings.getByRole('button', { name: /MiniMax voice fixture/ })
        await profileRow.click()
        const editor = page.locator('.speech-profile-editor')
        const select = editor.getByTestId('speech-voice-select')
        const voiceId = editor.getByRole('textbox', { name: /^(音色 ID|Voice ID)$/ })
        await expect(select).toContainText(/自定义音色|Custom voice/)
        await expect(voiceId).toHaveValue('workspace-custom')
        await (mobile ? select.tap() : select.click())
        const menu = page.locator('.n-base-select-menu:visible')
        await expect(menu).toBeVisible()
        await expect(menu).toContainText(/男性音色|Male voices/)
        await expect(menu).toContainText(/女性音色|Female voices/)
        const search = select.locator('input')
        await search.fill('male-qn-jingying')
        const elite = menu.getByText(/^(精英青年|Elite young male)$/)
        if (mobile) await elite.tap()
        else { await search.press('ArrowDown'); await search.press('Enter') }
        await expect(select).toContainText(/精英青年|Elite young male/)
        await expect(voiceId).toHaveCount(0)
        const preview = editor.getByRole('button', { name: /^(试听音色|Preview voice)$/ })
        await preview.click()
        const probe = page.getByRole('dialog').filter({ hasText: /可能产生 API 用量|may incur API usage/ })
        await probe.getByRole('button', { name: /^(试听音色|Preview voice)$/ }).click()
        await expect.poll(() => previewed).toBe('male-qn-jingying')
        const saved = (await (await request.get('/api/speech/profiles')).json()).profiles.find((p: { id: string }) => p.id === profile.id)
        expect(saved).toMatchObject({ ttsVoice: 'workspace-custom', version: profile.version, configured: true })
        if (process.env.NUVYN_SPEECH_SCREENSHOTS) await editor.screenshot({
          path: process.env.NUVYN_SPEECH_SCREENSHOTS + `/minimax-profile-${mobile ? 'mobile' : 'desktop'}-${scheme}.png`, animations: 'disabled',
        })
        expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        const clear = editor.getByRole('button', { name: /^(清除 Key|Clear key)$/ })
        const undo = editor.getByRole('button', { name: /^(撤销清除|Undo clear)$/ })
        const confirmClear = page.getByRole('dialog').filter({ hasText: /保存配置时清除|will be cleared when you save/ })
        await clear.click()
        await confirmClear.getByRole('button', { name: /清除 Key|Clear key/ }).click()
        await expect(undo).toBeVisible()
        await expect(preview).toBeDisabled()
        await undo.click()
        await expect(clear).toBeVisible()
        await clear.click()
        await confirmClear.getByRole('button', { name: /清除 Key|Clear key/ }).click()
        await editor.locator('input[type=password]').fill('sk-cp-replacement')
        await expect(clear).toBeVisible()
        await expect(preview).toBeDisabled()
        await editor.getByRole('button', { name: /^(取消|Cancel)$/ }).click()
        const discard = page.getByRole('dialog').filter({ hasText: /放弃尚未保存的朗读|Discard unsaved speech/ })
        await discard.getByRole('button', { name: /确定|确认|Discard|Confirm/ }).click()
        await profileRow.click()
        await expect(editor.locator('input[type=password]')).toHaveValue('')
        await expect(clear).toBeVisible()
        await expect(voiceId).toHaveValue('workspace-custom')
      } finally {
        expect((await request.delete('/api/speech/profiles/' + profile.id, { data: { version: profile.version, disableDefaults: true } })).ok()).toBe(true)
      }
    })
  })
}
