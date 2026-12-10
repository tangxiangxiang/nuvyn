import { gotoVaultReady, openDoc } from './helpers/edit-program'
import { openAttachmentSettings } from './helpers/settings'
import { randomUUID } from 'node:crypto'
import { formatAttachmentBytes } from '../src/lib/attachmentFormat'
import type { AttachmentAuditEntry, AttachmentTrashPage } from '../shared/attachmentProtocol'
import { expect, test } from './fixtures/auth'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

test('Note image trash preserves authenticated Markdown reads, preview, refresh and restore on desktop and mobile', async ({ page, request }) => {
  const notePath = `inbox/attachment-trash-${randomUUID()}`
  const note = await request.post('/api/posts', { data: { path: notePath, title: 'Trash regression' } })
  expect(note.status()).toBe(201)
  let recycledId: string | null = null
  try {
    // An unrelated, canonical broken link must not block undoing this upload.
    const initial = await (await request.get(`/api/posts/${notePath}`)).json() as { raw: string }
    const broken = await request.put(`/api/posts/${notePath}`, {
      data: { baseRaw: initial.raw, raw: `${initial.raw}\n\n![Broken fixture](./missing-image.png)` },
    })
    expect(broken.ok()).toBe(true)
    await gotoVaultReady(page)
    await openDoc(page, notePath)
    async function openManager() {
      await page.locator('[data-testid="account-button"]').click()
      await page.locator('[data-testid="account-settings"]').click()
      await openAttachmentSettings(page.locator('.settings-modal'))
    }
    await openManager()
    const settings = page.locator('.settings-modal')
    const upload = page.waitForResponse(response => response.url().endsWith('/api/note/images') && response.request().method() === 'POST')
    await settings.locator('.attachment-upload-input').setInputFiles({ name: 'trash.png', mimeType: 'image/png', buffer: PNG })
    const uploaded = await upload
    expect(uploaded.status(), await uploaded.text()).toBe(201)
    const image = await uploaded.json() as { path: string }
    await settings.locator('.attachment-toolbar input').fill(image.path)
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(1)
    await settings.locator('.attachment-resource-row').click()
    const preflightResponse = page.waitForResponse((response) => response.url().endsWith('/api/attachments/cleanup-preview') && response.request().method() === 'POST')
    const preview = page.locator('.attachment-preview-dialog')
    const recycle = preview.getByRole('button', { name: /移入回收站|Move to trash/ })
    await expect(recycle).toBeEnabled()
    await recycle.click()
    expect(await (await preflightResponse).json()).toMatchObject({ quarantineAllowed: true, currentFinding: 'no-current-reference' })
    const confirmation = page.locator('.n-dialog[role="dialog"]')
    await expect(confirmation).toContainText(/删除后可在回收站中恢复|Moved attachments can be restored from the recycle bin/)
    await confirmation.getByRole('button', { name: /移入回收站|Move to trash/ }).click()
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(0)
    const trashResponse = await request.get('/api/attachments/trash')
    const trash = await trashResponse.json() as AttachmentTrashPage
    recycledId = trash.items.find((item) => item.path === image.path)!.id
    expect(trash.items.find((item) => item.id === recycledId)?.state).toBe('trashed')
    const historical = await request.get(`/api/markdown-resources?kind=image&path=${image.path}`)
    expect(historical.status()).toBe(200)
    expect(await historical.body()).toEqual(PNG)

    // A later Note may refer to the original path even while the image is in trash.
    const original = await (await request.get(`/api/posts/${notePath}`)).json() as { raw: string }
    const saved = await request.put(`/api/posts/${notePath}`, { data: { baseRaw: original.raw, raw: `${original.raw}\n\n![Historical image](@/${image.path})` } })
    expect(saved.ok()).toBe(true)
    await page.reload()
    await expect(page.locator('.editor-pane .monaco-editor').first()).toBeVisible()
    await openManager()
    await settings.getByRole('button', { name: /^(回收站|Trash)$/ }).click()
    const trashSearch = settings.locator('.attachment-trash input')
    const trashFooter = settings.locator('.attachment-trash footer')
    await expect(trashFooter).toContainText(formatAttachmentBytes(trash.knownBytes))
    const filteredTrash = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === '/api/attachments/trash' && url.searchParams.get('search') === image.path && response.ok()
    })
    await trashSearch.fill(image.path)
    await filteredTrash
    await expect(settings.locator('.trash-list button')).toHaveCount(1)
    await expect(trashFooter).toHaveText(/^(1 个附件|1 attachment)\s*$/)
    await settings.locator('.trash-list button').click()
    await expect(page.locator('.trash-detail .attachment-image-preview img')).toBeVisible()
    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      const overflow = await settings.locator('.settings-detail').evaluate((element) => element.scrollWidth - element.clientWidth)
      expect(overflow).toBeLessThanOrEqual(1)
    }
    const restoreButton = page.locator('.trash-detail').getByRole('button', { name: /^(恢复|Restore)$/ })
    await expect(restoreButton).toBeEnabled()
    await restoreButton.click()
    await expect(settings.locator('.trash-list button')).toHaveCount(0)
    recycledId = null
    const afterRestore = await (await request.get('/api/attachments/trash')).json() as AttachmentTrashPage
    expect(afterRestore.knownBytes).toBe(trash.knownBytes - PNG.byteLength)
    await trashSearch.fill('')
    await expect(trashFooter).toContainText(formatAttachmentBytes(afterRestore.knownBytes))
    const audit = await request.get('/api/attachments/audit?limit=20')
    expect(audit.ok()).toBe(true)
    const { entries } = await audit.json() as { entries: AttachmentAuditEntry[] }
    const resourceId = trash.items.find(item => item.path === image.path)!.resourceId
    expect(entries.filter(entry => entry.resourceId === resourceId && entry.result === 'success')
      .map(entry => entry.operation)).toEqual(expect.arrayContaining([
      'attachment-manager-upload', 'attachment-quarantine', 'attachment-restore',
    ]))
    const restored = await request.get(`/api/markdown-resources?kind=image&path=${image.path}`)
    expect(await restored.body()).toEqual(PNG)
    await settings.getByRole('button', { name: /^(活动附件|Active attachments)$/ }).click()
    await settings.locator('.attachment-toolbar input').fill(image.path)
    await expect(settings.locator('.attachment-resource-row')).toHaveCount(1)
    await settings.getByRole('button', { name: /关闭|Close/ }).click()
    await expect(settings).toHaveCount(0)
    await page.getByRole('banner').getByRole('button', { name: /^(Switch to read|切换到阅读模式)$/ }).click()
    await expect(page.locator('.reading-pane img[alt="Historical image"]')).toBeVisible()
  } finally {
    if (recycledId) await request.post('/api/attachments/trash/restore', { data: { id: recycledId } }).catch(() => {})
    await request.delete(`/api/posts/${notePath}`).catch(() => {})
  }
})
