import type { Page } from '@playwright/test'
import { selectWorkspace } from './helpers/workspace-navigation'
import { expect, test } from './fixtures/auth'
import { SPEECH_ASR_PATH } from '../shared/speechProtocol'
import type { LedgerBookkeepingDraft } from '../shared/ledgerBookkeeping'
import { ensureLedgerDashboardFixtures, getTransactions } from './helpers/ledger-live'

const voiceText = '今天午餐吃了牛肉面，花了二十五块钱。'
const mockDraft: LedgerBookkeepingDraft = {
  type: 'expense', amount: '25', accountId: null, categoryId: null, fromAccountId: null,
  toAccountId: null, fee: null, feeMode: null, date: null, time: null, needsDateTime: false,
  payee: '午餐', location: '', note: '牛肉面',
}

async function mockMicrophone(page: Page, mode: 'record' | 'denied' | 'unsupported' | 'empty' | 'oversize' | 'pending' = 'record') {
  await page.route('**/api/speech/offer/asr', route => route.fulfill({ json: { profile: {
    id: 'asr-fixture', version: 3, name: 'Speech fixture', baseURL: 'https://speech.example.test/v1',
  } } }))
  await page.addInitScript(mode => {
    const counters = { permission: 0, stopped: 0, recordings: 0 }
    Object.assign(window, { voiceCounters: counters })
    const track = new EventTarget()
    const stop = () => { counters.stopped++ }
    const stream = { getTracks: () => [Object.assign(track, { stop })] }
    class FakeRecorder {
      static isTypeSupported(type: string) { return mode !== 'unsupported' && type === 'audio/mp4;codecs=mp4a.40.2' }
      mimeType = 'audio/mp4;codecs=mp4a.40.2'
      state = 'inactive'
      ondataavailable?: (event: { data: Blob }) => void
      onstop?: () => void
      start() { counters.recordings++; this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        queueMicrotask(() => {
          const bytes = mode === 'empty' ? [] : [new Uint8Array(mode === 'oversize' ? 1024 * 1024 + 1 : 24)]
          this.ondataavailable?.({ data: new Blob(bytes, { type: this.mimeType }) })
          this.onstop?.()
        })
      }
    }
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: FakeRecorder })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async () => {
        counters.permission++
        if (mode === 'denied') throw new DOMException('private permission message', 'NotAllowedError')
        if (mode === 'pending') return new Promise(resolve => {
          Object.assign(window, { resolveMicrophone: () => resolve(stream) })
        })
        return stream
      },
    } })
  }, mode)
}

function counters(page: Page) {
  return page.evaluate(() => (window as unknown as { voiceCounters: { permission: number; stopped: number; recordings: number } }).voiceCounters)
}

async function openDialog(page: Page) {
  await page.goto('/ledger')
  await page.getByTestId('global-ai-trigger').click()
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function startWithConsent(page: Page, dialog: Awaited<ReturnType<typeof openDialog>>, consent = true) {
  await dialog.getByRole('button', { name: '开始录音' }).click()
  if (!consent) return
  const prompt = page.getByRole('dialog', { name: '使用语音识别？' })
  await expect(prompt).toContainText('https://speech.example.test/v1')
  await prompt.getByRole('button', { name: /^(确定|Confirm)$/ }).click()
}

for (const width of [1280, 430]) {
  test(`record, review and explicitly recognize voice at ${width}px without a transaction write`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 850 })
    await ensureLedgerDashboardFixtures(request)
    const before = (await getTransactions(request)).transactions.map(tx => tx.id)
    await mockMicrophone(page)
    let voiceCalls = 0
    let draftCalls = 0
    const prefix = '给今天补记一笔。'
    const revised = `${prefix}\n今天午餐吃了牛肉面，花了25元。`
    await page.route(`**${SPEECH_ASR_PATH}`, async route => {
      voiceCalls++
      expect(route.request().headers()['x-nuvyn-speech-profile']).toBe('asr-fixture')
      expect(route.request().headers()['x-nuvyn-speech-version']).toBe('3')
      expect(route.request().headers()['content-type']).toMatch(/^multipart\/form-data; boundary=/)
      expect(route.request().postDataBuffer()?.toString('latin1')).toContain('filename="recording.m4a"')
      await route.fulfill({ json: { text: voiceText } })
    })
    await page.route('**/api/ledger/bookkeeping', async route => {
      draftCalls++
      expect(route.request().postDataJSON()).toEqual({ text: revised })
      await route.fulfill({ json: mockDraft })
    })
    const dialog = await openDialog(page)
    expect(await counters(page)).toEqual({ permission: 0, stopped: 0, recordings: 0 })
    const input = dialog.getByRole('textbox', { name: '交易描述' })
    await input.fill(prefix)
    const size = await dialog.boundingBox()
    await startWithConsent(page, dialog, true)
    await expect(dialog.getByRole('status')).toHaveText('正在录音')
    expect(await dialog.boundingBox()).toEqual(size)
    expect(size!.x + size!.width).toBeLessThanOrEqual(width + 1)
    await expect(dialog.locator('textarea:focus')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '识别', exact: true })).toBeDisabled()
    await dialog.getByRole('button', { name: '结束录音并转写' }).click()
    await expect(input).toHaveValue(`${prefix}\n${voiceText}`)
    expect(voiceCalls).toBe(1)
    expect(draftCalls).toBe(0)
    expect(await counters(page)).toEqual({ permission: 1, stopped: 1, recordings: 1 })
    await input.fill(revised)
    await dialog.getByRole('button', { name: '识别', exact: true }).click()
    const sheet = page.getByTestId('ledger-transaction-sheet')
    await expect(sheet.locator('#ledger-transaction-amount')).toHaveValue('25')
    expect(draftCalls).toBe(1)
    await sheet.getByRole('button', { name: '关闭记账窗口' }).click()
    expect((await getTransactions(request)).transactions.map(tx => tx.id)).toEqual(before)
  })
}

for (const [mode, message] of [
  ['denied', '麦克风权限未获授权'], ['unsupported', '当前录音格式暂不支持'],
  ['empty', '没有录到音频'], ['oversize', '录音过大'],
] as const) {
  test(`${mode} audio leaves the original text available without an upload`, async ({ page, request }) => {
    await ensureLedgerDashboardFixtures(request)
    await mockMicrophone(page, mode)
    let sent = 0
    await page.route(`**${SPEECH_ASR_PATH}`, async route => { sent++; await route.abort() })
    const dialog = await openDialog(page)
    const input = dialog.getByRole('textbox', { name: '交易描述' })
    await input.fill('原有文字')
    await startWithConsent(page, dialog, mode !== 'unsupported')
    if (mode === 'empty' || mode === 'oversize') {
      await dialog.getByRole('button', { name: '结束录音并转写' }).click()
      expect((await counters(page)).stopped).toBe(1)
    }
    await expect(dialog.getByRole('alert')).toContainText(message)
    await expect(input).toHaveValue('原有文字')
    expect(sent).toBe(0)
    if (mode === 'unsupported') expect((await counters(page)).permission).toBe(0)
  })
}

test('closing before permission resolves releases the late microphone stream', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await mockMicrophone(page, 'pending')
  let sent = 0
  await page.route(`**${SPEECH_ASR_PATH}`, async route => { sent++; await route.abort() })
  const dialog = await openDialog(page)
  await startWithConsent(page, dialog, true)
  await expect(dialog.getByRole('status')).toHaveText('等待麦克风权限')
  await dialog.getByRole('button', { name: '关闭 AI 记账' }).click()
  await page.evaluate(() => (window as unknown as { resolveMicrophone(): void }).resolveMicrophone())
  await expect.poll(async () => (await counters(page)).stopped).toBe(1)
  expect((await counters(page)).recordings).toBe(0)
  expect(sent).toBe(0)
})

test('the 30-second limit uploads once; closing during ASR cannot modify a new dialog', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await mockMicrophone(page)
  let voiceCalls = 0
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(`**${SPEECH_ASR_PATH}`, async route => {
    voiceCalls++
    await held
    await route.fulfill({ json: { text: '不应出现' } }).catch(() => {})
  })
  const dialog = await openDialog(page)
  await page.clock.install()
  await startWithConsent(page, dialog, true)
  await expect(dialog.getByRole('status')).toHaveText('正在录音')
  await page.clock.fastForward(30_000)
  await expect(dialog.getByRole('status')).toHaveText('正在转写')
  await expect.poll(() => voiceCalls).toBe(1)
  await expect(dialog.getByRole('button', { name: '开始录音' })).toBeDisabled()
  await dialog.getByRole('button', { name: '关闭 AI 记账' }).click()
  await page.getByTestId('global-ai-trigger').click()
  release()
  await expect(dialog.getByRole('textbox', { name: '交易描述' })).toHaveValue('')
  expect((await counters(page)).stopped).toBe(1)
})

test('an ASR error leaves the text editable and allows another recording', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await mockMicrophone(page)
  let count = 0
  await page.route(`**${SPEECH_ASR_PATH}`, async route => {
    count++
    if (count === 1) await route.fulfill({ status: 504, json: { code: 'ledger-voice-timeout' } })
    else await route.fulfill({ json: { text: voiceText } })
  })
  const dialog = await openDialog(page)
  const input = dialog.getByRole('textbox', { name: '交易描述' })
  await input.fill('保留文字')
  async function record() {
    await startWithConsent(page, dialog, true)
    await dialog.getByRole('button', { name: '结束录音并转写' }).click()
  }
  await record()
  await expect(dialog.getByRole('alert')).toHaveText(/^(语音服务请求超时。|The speech service request timed out\.)$/)
  await expect(input).toHaveValue('保留文字')
  await expect(input).toBeEditable()
  await record()
  await expect(input).toHaveValue(`保留文字\n${voiceText}`)
  expect(count).toBe(2)
  expect((await counters(page)).stopped).toBe(2)
})

test('leaving Ledger while recording releases the microphone and cannot transcribe', async ({ page, request }) => {
  await ensureLedgerDashboardFixtures(request)
  await mockMicrophone(page)
  let voiceCalls = 0
  await page.route(`**${SPEECH_ASR_PATH}`, async route => { voiceCalls++; await route.abort() })
  await page.goto('/vault')
  await selectWorkspace(page, 'ledger')
  await page.getByTestId('global-ai-trigger').click()
  const dialog = page.getByRole('dialog', { name: 'AI 记账' })
  await startWithConsent(page, dialog, true)
  await expect(dialog.getByRole('status')).toHaveText('正在录音')
  // Browser Back changes the SPA route even while the modal traps focus.
  await page.evaluate(() => { history.back() })
  await expect(page).not.toHaveURL(/\/ledger(?:\/|$)/)
  await expect(dialog).toHaveCount(0)
  expect((await counters(page)).stopped).toBe(1)
  expect(voiceCalls).toBe(0)
})
