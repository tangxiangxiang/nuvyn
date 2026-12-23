// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { NButton, NSelect } from 'naive-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NUVYN_BROWSER_STORAGE_KEYS } from '../../../technicalNamespace'
import { useConfirm } from '../../../composables/useConfirm'
import { useI18n } from '../../../composables/useI18n'
import SettingsAttachmentManagerSection from '../SettingsAttachmentManagerSection.vue'
import type {
  AttachmentCleanupPreview,
  AttachmentPage,
  AttachmentReferencePage,
  ManagedAttachment,
} from '../../../../shared/attachmentProtocol'

const listAttachments = vi.fn()
const refreshAttachmentIndex = vi.fn()
const refreshAttachmentReferences = vi.fn()
const queryAttachmentReferences = vi.fn()
const previewAttachmentCleanup = vi.fn()
const quarantineAttachment = vi.fn()
const listAttachmentAudit = vi.fn()
const listAttachmentTrash = vi.fn()
const toastSuccess = vi.fn()
const toastError = vi.fn()
const wrappers: VueWrapper[] = []

vi.mock('../../../lib/attachments-api', () => ({
  listAttachments: (...args: unknown[]) => listAttachments(...args),
  refreshAttachmentIndex: (...args: unknown[]) => refreshAttachmentIndex(...args),
  refreshAttachmentReferences: (...args: unknown[]) => refreshAttachmentReferences(...args),
  queryAttachmentReferences: (...args: unknown[]) => queryAttachmentReferences(...args),
  previewAttachmentCleanup: (...args: unknown[]) => previewAttachmentCleanup(...args),
  listAttachmentAudit: (...args: unknown[]) => listAttachmentAudit(...args),
  listAttachmentTrash: (...args: unknown[]) => listAttachmentTrash(...args),
  quarantineAttachment: (...args: unknown[]) => quarantineAttachment(...args),
  restoreAttachment: vi.fn(),
}))

vi.mock('../AttachmentImagePreview.vue', () => ({
  default: { props: ['item', 'compact'], template: '<div class="attachment-image-preview" />' },
}))

vi.mock('../../../composables/useToast', () => ({
  useToast: () => ({ success: toastSuccess, error: toastError, info: vi.fn() }),
}))

function page(items: ManagedAttachment[]): AttachmentPage {
  const sources = {
    'board-asset': { count: 0, knownBytes: 0 },
    'vault-file': { count: 0, knownBytes: 0 },
    'board-material': { count: 0, knownBytes: 0 },
  }
  for (const item of items) {
    sources[item.source].count += 1
    sources[item.source].knownBytes += item.byteSize ?? 0
  }
  return {
    items,
    total: items.length,
    offset: 0,
    limit: 30,
    summary: {
      total: items.length,
      knownBytes: items.reduce((total, item) => total + (item.byteSize ?? 0), 0),
      unknownByteSizeCount: items.filter((item) => item.byteSize === null).length,
      unknownReferenceCount: items.filter((item) => item.referenceStatus === 'unknown').length,
      sources,
      complete: true,
    },
    indexStatus: {
      ready: true,
      refreshing: false,
      complete: true,
      refreshedAt: 100,
      sources: {
        'board-asset': { state: 'ready', itemCount: sources['board-asset'].count },
        'vault-file': { state: 'ready', itemCount: sources['vault-file'].count },
        'board-material': { state: 'ready', itemCount: sources['board-material'].count },
      },
    },
  }
}

function referencePage(references: AttachmentReferencePage['references'] = []): AttachmentReferencePage {
  return {
    resource: { kind: 'vault-file', path: 'inbox/assets/diagram.png' },
    references,
    referenceCount: references.length,
    ownerCount: new Set(references.map((reference) => `${reference.owner.kind}:${reference.owner.id}`)).size,
    offset: 0,
    limit: 30,
    nextOffset: null,
    currentFinding: references.length > 0 ? 'in-use' : 'no-current-reference',
    stale: false,
    coverage: {
      currentNotes: 'complete',
      boardReferences: 'complete',
      historicalVersions: 'not-checked',
      unsavedDrafts: 'not-checked',
      protectedDiary: 'restricted',
      boardCheckpoints: 'not-checked',
      externalChanges: 'not-checked',
    },
    snapshotId: 'test-snapshot',
    checkedAt: 100,
  }
}

const riskPreview: AttachmentCleanupPreview = {
  resource: { kind: 'vault-file', path: 'inbox/assets/diagram.png' },
  currentFinding: 'no-current-reference',
  riskLevel: 'review-required',
  referenceCount: 0,
  ownerCount: 0,
  stale: false,
  coverage: referencePage().coverage,
  riskReasons: ['historical-versions-not-checked', 'draft-recovery-not-checked', 'protected-diary-restricted'],
  deletionAllowed: false,
  snapshotId: 'test-snapshot',
  checkedAt: 100,
}

const vaultFile: ManagedAttachment = {
  key: { kind: 'vault-file', path: 'inbox/assets/diagram.png' },
  source: 'vault-file',
  type: 'image',
  displayName: 'diagram.png',
  mimeType: 'image/png',
  byteSize: 1234,
  createdAt: null,
  modifiedAt: 200,
  referenceStatus: 'unknown',
}

const asset: ManagedAttachment = {
  key: { kind: 'asset', id: '12345678-1234-4234-8234-123456789abc' },
  source: 'board-asset',
  type: 'image',
  displayName: null,
  mimeType: 'image/png',
  byteSize: 8,
  createdAt: 100,
  modifiedAt: null,
  referenceStatus: 'unknown',
  knownReferenceCount: 0,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  useI18n().setLocale('zh')
  localStorage.removeItem(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibraryView)
  localStorage.removeItem(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibrarySort)
  vi.resetAllMocks()
  quarantineAttachment.mockResolvedValue(undefined)
  listAttachments.mockResolvedValue(page([vaultFile, asset]))
  refreshAttachmentIndex.mockResolvedValue({ indexStatus: { ready: true } })
  refreshAttachmentReferences.mockResolvedValue(referencePage())
  queryAttachmentReferences.mockResolvedValue(referencePage())
  previewAttachmentCleanup.mockResolvedValue(riskPreview)
  listAttachmentAudit.mockResolvedValue([])
  listAttachmentTrash.mockResolvedValue({ items: [], total: 0, overallTotal: 0, knownBytes: 0, offset: 0, limit: 30 })
})

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  useI18n().setLocale('zh')
})

function mountManager(initialImagePath?: string) {
  const wrapper = mount(SettingsAttachmentManagerSection, {
    props: { initialImagePath },
    attachTo: document.body,
    global: { stubs: { teleport: true, Modal: { props: ['show'], template: '<section v-if="show" role="dialog"><slot name="header" /><slot /></section>' } } },
  })
  wrappers.push(wrapper)
  return wrapper
}

async function openReferences(wrapper: VueWrapper) {
  await wrapper.get('.attachment-references-toggle').trigger('click')
  await flushPromises()
}

describe('SettingsAttachmentManagerSection', () => {
  const target = 'attachments/images/diagram.png'
  const match = { ...vaultFile, key: { kind: 'vault-file' as const, path: target } }
  it('previews only the exact integrity path even with a same-name result first', async () => {
    listAttachments.mockResolvedValue(page([vaultFile, match]))
    const wrapper = mountManager(target)
    await flushPromises()
    expect(listAttachments.mock.calls[0]![0]).toMatchObject({ search: target, workspace: 'note' })
    await wrapper.get('.attachment-technical-toggle').trigger('click')
    expect(wrapper.get('#attachment-preview-details').text()).toContain(target)
  })

  it('leaves the preview closed when only a namesake remains', async () => {
    const wrapper = mountManager(target)
    await flushPromises()
    expect(wrapper.find('.attachment-detail-panel').exists()).toBe(false)
  })

  it('does not override a manual search with a delayed integrity result', async () => {
    const request = deferred<AttachmentPage>()
    listAttachments.mockReturnValueOnce(request.promise)
    const wrapper = mountManager(target)
    await wrapper.get('.n-input input').setValue('other')
    request.resolve(page([match]))
    await flushPromises()
    expect(wrapper.find('.attachment-detail-panel').exists()).toBe(false)
  })

  it('shows real catalog summary, details, unknown references and only the scoped Note upload control', async () => {
    const wrapper = mountManager()
    await flushPromises()

    expect(document.body.textContent).toContain('附件管理')
    expect(wrapper.find('.attachment-resource-row[aria-label="未命名图片"]').exists()).toBe(true)
    expect(document.body.textContent).not.toContain('未命名图片')
    expect(document.body.textContent).not.toContain('12345678')
    expect(document.body.textContent).not.toContain('引用待确认')
    expect(document.querySelector('.attachment-resource-list')?.classList.contains('is-grid')).toBe(true)
    expect(document.querySelector('.attachment-detail-panel')).toBeNull()
    expect(queryAttachmentReferences).not.toHaveBeenCalled()
    expect(document.body.querySelectorAll('.attachment-resource-row')).toHaveLength(2)
    expect(Array.from(document.body.querySelectorAll('button')).some((button) => /删除/.test(button.textContent ?? ''))).toBe(false)
    expect(Array.from(document.body.querySelectorAll('button')).some((button) => /^上传图片$/.test(button.textContent?.trim() ?? ''))).toBe(true)

    const row = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.attachment-resource-row'))
      .find((button) => button.textContent?.includes('diagram.png'))!
    row.click()
    await flushPromises()
    expect(wrapper.get('.attachment-preview-position').text()).toBe('1 / 2')
    expect(wrapper.find('.attachment-preview-disclosure').exists()).toBe(false)
    expect(queryAttachmentReferences).not.toHaveBeenCalled()
    await wrapper.get('.attachment-technical-toggle').trigger('click')
    expect(wrapper.get('#attachment-preview-details').text()).toContain('inbox/assets/diagram.png')
    expect(wrapper.get('#attachment-preview-details').text()).toContain('待确认')
    expect(wrapper.find('.attachment-copy').exists()).toBe(true)
    expect(queryAttachmentReferences).not.toHaveBeenCalled()
    await openReferences(wrapper)
    expect(wrapper.get('.attachment-references-toggle').attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('#attachment-preview-details').exists()).toBe(false)
    expect(queryAttachmentReferences).toHaveBeenCalledOnce()
    await openReferences(wrapper)
    expect(wrapper.find('#attachment-preview-references').exists()).toBe(false)
  })

  it('aborts a pending catalog request when Settings unmounts the library', async () => {
    const pending = deferred<AttachmentPage>()
    listAttachments.mockReturnValueOnce(pending.promise)
    const wrapper = mountManager()
    expect(listAttachments).toHaveBeenCalledOnce()
    const signal = listAttachments.mock.calls[0]![1] as AbortSignal
    expect(signal.aborted).toBe(false)

    wrappers.splice(wrappers.indexOf(wrapper), 1)
    wrapper.unmount()
    expect(signal.aborted).toBe(true)
    pending.resolve(page([vaultFile]))
    await flushPromises()
    expect(document.querySelector('.attachment-manager')).toBeNull()
  })

  it('cancels a pending reference request when switching to details', async () => {
    const pending = deferred<AttachmentReferencePage>()
    queryAttachmentReferences.mockReturnValueOnce(pending.promise)
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.findAll('.attachment-resource-row')[0]!.trigger('click')
    await openReferences(wrapper)
    const signal = queryAttachmentReferences.mock.calls[0]![1].signal as AbortSignal
    expect(signal.aborted).toBe(false)
    await wrapper.get('.attachment-technical-toggle').trigger('click')
    expect(signal.aborted).toBe(true)
    pending.resolve(referencePage())
    await flushPromises()
    expect(wrapper.find('#attachment-preview-references').exists()).toBe(false)
    await openReferences(wrapper)
    expect(queryAttachmentReferences).toHaveBeenCalledTimes(2)
    expect(wrapper.find('#attachment-preview-details').exists()).toBe(false)
  })

  it('scans through file-only pages in both directions and retains the previewed page', async () => {
    const file = { ...vaultFile, type: 'file' as const, displayName: 'plain.txt' }
    const last = { ...asset, displayName: 'last.png' }
    listAttachments.mockImplementation(async ({ offset }: { offset: number }) => ({
      ...page(offset === 0 ? [vaultFile] : offset === 90 ? [last] : [file]), offset, total: 91,
    }))
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.get('.attachment-resource-row').trigger('click')
    await flushPromises()
    const previous = () => wrapper.findAll('.attachment-preview-nav button')[0]!
    const next = () => wrapper.findAll('.attachment-preview-nav button')[1]!
    expect(previous().attributes('disabled')).toBeDefined()
    expect(next().attributes('disabled')).toBeUndefined()
    expect(wrapper.find('.attachment-preview-position').exists()).toBe(false)
    await wrapper.get('.attachment-detail-panel').trigger('keydown', { key: 'ArrowRight' })
    await flushPromises()
    expect(wrapper.get('.attachment-preview-heading').text()).toContain('last.png')
    expect(next().attributes('disabled')).toBeDefined()
    expect(previous().attributes('disabled')).toBeUndefined()
    expect(listAttachments.mock.calls.map(([query]) => query.offset)).toEqual([0, 30, 60, 90, 60, 30, 0])
    await previous().trigger('click')
    await flushPromises()
    expect(wrapper.get('.attachment-preview-heading').text()).toContain('diagram.png')
    expect(wrapper.get('.attachment-resource-row').text()).toContain('diagram.png')
  })

  it('uses the actual image-only query count across pages and closes disclosure on navigation', async () => {
    const images: ManagedAttachment[] = Array.from({ length: 31 }, (_, i) => ({
      ...vaultFile, key: { kind: 'vault-file', path: `inbox/photo-${i}.png` }, displayName: `photo-${i}.png`,
    }))
    const initial = page(images.slice(0, 30))
    listAttachments.mockImplementation(async ({ offset, type }: { offset: number; type?: string }) => ({
      ...initial, items: images.slice(offset, offset + 30), offset, total: type === 'image' ? images.length : 100,
    }))
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.get('.attachment-filters-toggle').trigger('click')
    wrapper.findAllComponents(NSelect)
      .find(select => select.attributes('aria-label') === useI18n().t('attachments.filter.type'))!
      .vm.$emit('update:value', 'image')
    await vi.waitFor(() => expect(listAttachments).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'image', offset: 0 }), expect.any(AbortSignal)))
    await wrapper.findAll('.attachment-resource-row').at(-1)!.trigger('click')
    await flushPromises()
    expect(wrapper.get('.attachment-preview-position').text()).toBe('30 / 31')
    await wrapper.get('.attachment-technical-toggle').trigger('click')
    expect(wrapper.find('#attachment-preview-details').exists()).toBe(true)
    await wrapper.get('.attachment-detail-panel').trigger('keydown', { key: 'ArrowRight' })
    await flushPromises()
    expect(wrapper.get('.attachment-preview-position').text()).toBe('31 / 31')
    expect(wrapper.find('#attachment-preview-details').exists()).toBe(false)
  })

  it('keeps UUIDs out of grid names and labels filtered counts without global bytes', async () => {
    const name = '12345678-1234-4234-8234-123456789abc.svg'
    const managed = { ...vaultFile, displayName: name, mimeType: 'image/svg+xml', byteSize: 971,
      key: { kind: 'vault-file' as const, path: 'attachments/images/' + name } }
    listAttachments.mockResolvedValue(page([managed]))
    const wrapper = mountManager()
    await flushPromises()
    expect(wrapper.get('.attachment-resource-row').text()).toBe('SVG · 971 B')
    expect(wrapper.get('.attachment-resource-row').attributes('aria-label')).toBe(name)
    expect(wrapper.get('.attachment-pagination').text()).toMatch(/1 个附件\s+·\s+971 B/)
    expect(wrapper.get('.attachment-pagination').find('button').exists()).toBe(false)
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    await wrapper.get('.attachment-selection-toggle').trigger('click')
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(true)
    await wrapper.get('.attachment-selection-toggle').trigger('click')
    await wrapper.get('.attachment-resource-row').trigger('click')
    expect(wrapper.get('.attachment-preview-heading').text()).not.toContain(name)
    await wrapper.get('.attachment-technical-toggle').trigger('click')
    expect(wrapper.get('#attachment-preview-details').text()).toContain(name)
    await wrapper.get('.attachment-preview-nav button[aria-label="关闭"]').trigger('click')
    await wrapper.get('.attachment-view-toggle').trigger('click')
    expect(wrapper.get('.attachment-resource-row').text()).toContain(name)
    await wrapper.get('.n-input input').setValue('svg')
    await vi.waitFor(() => expect(listAttachments).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'svg' }), expect.any(AbortSignal)))
    await flushPromises()
    expect(wrapper.get('.attachment-pagination').text()).toBe('1 个附件')
  })

  it('restores only the view and sort preferences and has no Diary entry', async () => {
    localStorage.setItem(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibrarySort, 'size')
    localStorage.setItem(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibraryView, 'list')
    const wrapper = mountManager()
    await flushPromises()
    expect(wrapper.get('.attachment-resource-list').classes()).not.toContain('is-grid')
    expect(wrapper.get('.attachment-workspaces').findAll('button')).toHaveLength(3)
    expect(wrapper.get('.attachment-workspaces').text()).not.toMatch(/Diary|日记/)
    expect(listAttachments).toHaveBeenLastCalledWith(expect.objectContaining({
      offset: 0, search: undefined, workspace: undefined, sort: 'size',
    }), expect.any(AbortSignal))
    const toggle = wrapper.find('.attachment-view-toggle[aria-label="网格"]')
    expect(toggle).toBeDefined()
    await toggle!.trigger('click')
    expect(localStorage.getItem(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibraryView)).toBe('grid')
  })

  it('shows direct and indirect reference rows, navigates through the host, and keeps risk preflight read-only', async () => {
    const reference = {
      owner: { kind: 'note' as const, id: 'inbox/using-note', title: 'Using note' },
      kind: 'note-image' as const,
      relation: 'indirect' as const,
      sourcePath: 'inbox/shared-note',
      line: 5,
      via: [{ kind: 'include' as const, id: 'inbox/shared-note', title: 'Shared note' }],
      target: { kind: 'vault-file' as const, id: 'inbox/assets/diagram.png' },
      navigable: true,
    }
    queryAttachmentReferences.mockResolvedValueOnce(referencePage([reference]))
    const wrapper = mountManager()
    await flushPromises()
    const row = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.attachment-resource-row'))
      .find((button) => button.textContent?.includes('diagram.png'))!
    row.click()
    await flushPromises()
    await openReferences(wrapper)

    expect(document.body.textContent).toContain('Using note')
    expect(document.body.textContent).toContain('经由 Shared note')
    const referenceButton = document.body.querySelector<HTMLButtonElement>('.attachment-reference-row')!
    referenceButton.click()
    expect(wrapper.emitted('navigateReference')?.[0]).toEqual([reference, 'owner'])
    const sourceButton = wrapper.get('.attachment-reference-source')
    expect(sourceButton.text()).toContain('查看引用源：Shared note')
    await sourceButton.trigger('click')
    expect(wrapper.emitted('navigateReference')?.[1]).toEqual([reference, 'source'])

    await wrapper.get('.attachment-risk-button').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('此预检仅供参考')
    expect(previewAttachmentCleanup).toHaveBeenCalledTimes(1)
    expect(Array.from(document.body.querySelectorAll('button')).some((button) => /删除|Delete/.test(button.textContent ?? ''))).toBe(false)
  })

  it('keeps last successful reference rows visible and marks them stale when refresh fails, then clears stale state after retry', async () => {
    const reference = {
      owner: { kind: 'note' as const, id: 'inbox/using-note', title: 'Using note' },
      kind: 'note-image' as const,
      relation: 'direct' as const,
      sourcePath: 'inbox/using-note',
      target: { kind: 'vault-file' as const, id: 'inbox/assets/diagram.png' },
      navigable: true,
    }
    queryAttachmentReferences.mockResolvedValue(referencePage([reference]))
    const wrapper = mountManager()
    await flushPromises()
    const resourceRow = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.attachment-resource-row'))
      .find((button) => button.textContent?.includes('diagram.png'))!
    resourceRow.click()
    await flushPromises()
    await openReferences(wrapper)
    expect(wrapper.findAll('.attachment-reference-row')).toHaveLength(1)

    refreshAttachmentReferences.mockRejectedValueOnce(new Error('reference scan offline'))
    await wrapper.get('.attachment-refresh').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.attachment-reference-row')).toHaveLength(1)
    expect(wrapper.find('.attachment-reference-stale').text()).toContain('上次成功分析')
    expect(wrapper.get('.attachment-request-message[role="alert"]').text()).toContain('引用索引刷新失败')

    refreshAttachmentReferences.mockResolvedValueOnce(referencePage())
    await wrapper.get('.attachment-request-message[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.attachment-reference-stale').exists()).toBe(false)
    expect(wrapper.find('.attachment-request-message[role="alert"]').exists()).toBe(false)
    expect(wrapper.findAll('.attachment-reference-row')).toHaveLength(1)
  })

  it('keeps a Note owner as the primary target for Note-to-Board asset relationships', async () => {
    queryAttachmentReferences.mockResolvedValueOnce(referencePage([{
      owner: { kind: 'note', id: 'inbox/using-note', title: 'Using note' },
      kind: 'board-embed',
      relation: 'indirect',
      sourcePath: 'inbox/using-note.md',
      via: [{ kind: 'board', id: 'board-id', title: 'Architecture Board' }],
      target: { kind: 'vault-file', id: 'inbox/assets/diagram.png' },
      navigable: true,
    }]))
    const wrapper = mountManager()
    await flushPromises()
    const resourceRow = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.attachment-resource-row'))
      .find((button) => button.textContent?.includes('diagram.png'))!
    resourceRow.click()
    await flushPromises()
    await openReferences(wrapper)

    expect(wrapper.findAll('.attachment-reference-row')).toHaveLength(1)
    expect(wrapper.find('.attachment-reference-source').exists()).toBe(false)
    await wrapper.get('.attachment-reference-row').trigger('click')
    expect(wrapper.emitted('navigateReference')?.[0]).toEqual([expect.objectContaining({ owner: expect.objectContaining({ id: 'inbox/using-note' }) }), 'owner'])
  })

  it('hides source navigation unless the source is confirmed in the navigable dependency chain', async () => {
    queryAttachmentReferences.mockResolvedValueOnce(referencePage([{
      owner: { kind: 'note', id: 'inbox/using-note', title: 'Using note' },
      kind: 'note-image',
      relation: 'indirect',
      sourcePath: 'inbox/unconfirmed-source',
      target: { kind: 'vault-file', id: 'inbox/assets/diagram.png' },
      navigable: true,
    }]))
    const wrapper = mountManager()
    await flushPromises()
    const resourceRow = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.attachment-resource-row'))
      .find((button) => button.textContent?.includes('diagram.png'))!
    resourceRow.click()
    await flushPromises()
    await openReferences(wrapper)

    expect(wrapper.find('.attachment-reference-row').exists()).toBe(true)
    expect(wrapper.find('.attachment-reference-source').exists()).toBe(false)
  })

  it('discards a late reference response after selection changes', async () => {
    const late = deferred<AttachmentReferencePage>()
    queryAttachmentReferences.mockImplementationOnce(() => late.promise)
    const wrapper = mountManager()
    await flushPromises()
    const rows = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.attachment-resource-row'))
    rows[0]?.click()
    await flushPromises()
    await openReferences(wrapper)
    rows[1]?.click()
    await flushPromises()
    await openReferences(wrapper)

    late.resolve(referencePage([{
      owner: { kind: 'note', id: 'inbox/stale', title: 'Stale reference' },
      kind: 'note-image',
      relation: 'direct',
      sourcePath: 'inbox/stale',
      target: { kind: 'vault-file', id: 'inbox/assets/diagram.png' },
      navigable: true,
    }]))
    await flushPromises()
    expect(wrapper.text()).not.toContain('Stale reference')
  })

  it('does not describe conservatively protected links as unreferenced', async () => {
    queryAttachmentReferences.mockResolvedValueOnce({ ...referencePage([]), currentFinding: 'in-use' })
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.findAll('.attachment-resource-row')[0]!.trigger('click')
    await flushPromises()
    await openReferences(wrapper)
    expect(wrapper.text()).toContain('发现可能的当前引用')
    expect(wrapper.text()).not.toContain('当前已检查范围内没有发现引用')
  })

  it('offers the same safe recycle action for registered Bundle images, never arbitrary Vault images', async () => {
    const bundle = { ...vaultFile, displayName: 'registered.svg', bundleImage: true as const,
      key: { kind: 'vault-file' as const, path: 'inbox/project/assets/registered.svg' } }
    const unregistered = { ...vaultFile, displayName: 'unregistered.svg',
      key: { kind: 'vault-file' as const, path: 'inbox/project/assets/unregistered.svg' } }
    listAttachments.mockResolvedValue(page([bundle, unregistered]))
    previewAttachmentCleanup.mockResolvedValueOnce({ ...riskPreview, resource: bundle.key, quarantineAllowed: true, quarantineToken: 'approved', quarantineGeneration: 'verified' })
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.findAll('.attachment-resource-row')[0]!.trigger('click')
    await wrapper.get('.attachment-preview-recycle').trigger('click')
    await flushPromises()
    expect(previewAttachmentCleanup).toHaveBeenCalledWith(bundle.key, expect.any(AbortSignal))
    expect(quarantineAttachment).not.toHaveBeenCalled()
    const { queue, answer } = useConfirm()
    answer(queue.value[0]!.id, true)
    await flushPromises()
    expect(quarantineAttachment).toHaveBeenCalledExactlyOnceWith('approved')
    const rows = wrapper.findAll('.attachment-resource-row')
    const arbitrary = rows.find(row => row.text().includes('unregistered.svg'))!
    await arbitrary.trigger('click')
    await flushPromises()
    expect(wrapper.find('.attachment-preview-recycle').exists()).toBe(false)
  })

  it('automatically checks cleanup, asks before moving, and never moves blocked candidates', async () => {
    const managed = { ...vaultFile, key: { kind: 'vault-file' as const, path: 'attachments/images/12345678-1234-4234-8234-123456789abc.png' } }
    const blocked = { ...managed, key: { kind: 'vault-file' as const, path: 'attachments/images/12345678-1234-4234-8234-123456789abd.png' } }
    listAttachments.mockResolvedValue(page([managed, blocked, asset]))
    previewAttachmentCleanup.mockResolvedValueOnce({ ...riskPreview, resource: managed.key, quarantineAllowed: true, quarantineToken: 'old' })
      .mockResolvedValueOnce({ ...riskPreview, resource: blocked.key, stale: true, quarantineAllowed: false })
      .mockResolvedValueOnce({ ...riskPreview, resource: managed.key, quarantineAllowed: true, quarantineToken: 'new' })
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.findAll('.attachment-resource-row')[0]!.trigger('click', { ctrlKey: true })
    await wrapper.findAll('.attachment-resource-row')[1]!.trigger('click', { shiftKey: true })
    expect(wrapper.text()).toContain('已选 2 项')
    await wrapper.get('.attachment-batch .attachment-recycle').trigger('click')
    await flushPromises()
    expect(previewAttachmentCleanup.mock.calls.map(([key]) => key)).toEqual([managed.key, blocked.key])
    expect(quarantineAttachment).not.toHaveBeenCalled()
    const { queue, answer } = useConfirm()
    expect(queue.value[0]?.detail).toContain('1 个附件无法移入回收站，将被跳过。')
    answer(queue.value[0]!.id, true)
    await flushPromises()
    expect(quarantineAttachment).toHaveBeenCalledExactlyOnceWith('new')
    expect(toastError).toHaveBeenCalledWith('已移入回收站 1 项；1 项无法移入。')
  })

  it('closes the preview and updates rows, count and bytes as soon as recycling is acknowledged', async () => {
    const managed = { ...vaultFile, displayName: 'recycled-example.png',
      key: { kind: 'vault-file' as const, path: 'attachments/images/12345678-1234-4234-8234-123456789abc.png' } }
    listAttachments.mockResolvedValueOnce(page([managed, asset]))
    const refreshed = deferred<AttachmentPage>()
    listAttachments.mockReturnValueOnce(refreshed.promise)
    previewAttachmentCleanup.mockResolvedValueOnce({ ...riskPreview, resource: managed.key,
      quarantineAllowed: true, quarantineToken: 'approved-token' })
    const moved = deferred<void>()
    quarantineAttachment.mockReturnValueOnce(moved.promise)
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.findAll('.attachment-resource-row')[0]!.trigger('click')
    const recycle = wrapper.get('.attachment-preview-recycle[aria-label="移入回收站"]')
    await recycle.trigger('click')
    await flushPromises()
    const { queue, answer } = useConfirm()
    answer(queue.value[0]!.id, true)
    await flushPromises()
    expect(wrapper.find('.attachment-detail-panel').exists()).toBe(true)
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(2)
    moved.resolve()
    await flushPromises()

    expect(wrapper.find('.attachment-detail-panel').exists()).toBe(false)
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(1)
    expect(wrapper.get('.attachment-pagination').text()).toContain('1 个附件')
    expect(wrapper.get('.attachment-pagination').text()).toContain('8 B')
    expect(listAttachments).toHaveBeenCalledTimes(2)
    refreshed.resolve(page([asset]))
    await flushPromises()
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(1)
  })

  it.each(['recycle', 'risk'])('reconciles a stale row after a resource-not-found %s preflight without another move', async action => {
    const managed = { ...vaultFile,
      key: { kind: 'vault-file' as const, path: 'attachments/images/12345678-1234-4234-8234-123456789abc.png' } }
    listAttachments.mockResolvedValueOnce(page([managed, asset]))
    const refreshed = deferred<AttachmentPage>()
    listAttachments.mockReturnValueOnce(refreshed.promise)
    refreshAttachmentIndex.mockResolvedValueOnce({ indexStatus: page([asset]).indexStatus })
    previewAttachmentCleanup.mockRejectedValueOnce(Object.assign(new Error('Not found'), {
      status: 404, code: 'ATTACHMENT_RESOURCE_NOT_FOUND',
    }))
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.findAll('.attachment-resource-row')[0]!.trigger('click')
    const detail = wrapper.get('.attachment-detail-panel')
    if (action === 'recycle') {
      await detail.get('.attachment-preview-recycle[aria-label="移入回收站"]').trigger('click')
    } else {
      await openReferences(wrapper)
      await detail.get('.attachment-risk-button').trigger('click')
    }
    await flushPromises()
    expect(wrapper.find('.attachment-detail-panel').exists()).toBe(true)
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(2)
    expect(refreshAttachmentIndex).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal))
    expect(listAttachments).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0, limit: 30 }), expect.any(AbortSignal))

    refreshed.resolve(page([asset]))
    await flushPromises()
    expect(wrapper.find('.attachment-detail-panel').exists()).toBe(false)
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(1)
    expect(useConfirm().queue.value).toHaveLength(0)
    expect(quarantineAttachment).not.toHaveBeenCalled()
  })

  it.each([
    { status: 500, code: 'ATTACHMENT_RESOURCE_NOT_FOUND' },
    { status: 404, code: 'OTHER' },
  ])('retains the row for an unclassified preflight error: %j', async identity => {
    const managed = { ...vaultFile,
      key: { kind: 'vault-file' as const, path: 'attachments/images/12345678-1234-4234-8234-123456789abc.png' } }
    listAttachments.mockResolvedValueOnce(page([managed]))
    previewAttachmentCleanup.mockRejectedValueOnce(Object.assign(new Error('Unavailable'), identity))
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.get('.attachment-resource-row').trigger('click')
    await openReferences(wrapper)
    await wrapper.get('.attachment-risk-button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.attachment-detail-panel').exists()).toBe(true)
    expect(refreshAttachmentIndex).not.toHaveBeenCalled()
    expect(quarantineAttachment).not.toHaveBeenCalled()
  })

  it('offers only image and file filters in the attachment library', async () => {
    const wrapper = mountManager()
    await flushPromises()
    const filter = wrapper.get('.attachment-filters-toggle')
    await filter.trigger('click')
    const typeSelect = wrapper.findAllComponents(NSelect)
      .find(select => select.attributes('aria-label') === useI18n().t('attachments.filter.type'))!
    expect(typeSelect.props('options')).toEqual([
      expect.objectContaining({ value: 'all' }),
      expect.objectContaining({ value: 'image' }),
      expect.objectContaining({ value: 'file' }),
    ])
  })

  it('sends the search filter to the server', async () => {
    const wrapper = mountManager()
    await flushPromises()
    const search = wrapper.get('.n-input input')
    await search.setValue('diagram')
    await new Promise((resolve) => setTimeout(resolve, 220))
    await flushPromises()
    expect(listAttachments).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'diagram', offset: 0, limit: 30 }), expect.any(AbortSignal))
  })

  it('distinguishes a truly empty catalog from a request failure', async () => {
    listAttachments.mockResolvedValueOnce(page([]))
    const empty = mountManager()
    await flushPromises()
    expect(document.body.textContent).toContain('还没有可管理的附件')
    empty.unmount()
    wrappers.splice(wrappers.indexOf(empty), 1)
    document.body.innerHTML = ''

    listAttachments.mockRejectedValueOnce(new Error('offline'))
    mountManager()
    await flushPromises()
    expect(document.body.textContent).toContain('暂时无法读取附件目录')
    expect(document.body.textContent).not.toContain('还没有可管理的附件')
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('暂时无法读取附件目录')
    expect(Array.from(document.body.querySelectorAll('button')).some((button) => button.textContent?.trim() === '重试')).toBe(true)
  })

  it('keeps the last successful list explicit when a changed query fails and retries current filters', async () => {
    const wrapper = mountManager()
    await flushPromises()
    listAttachments.mockRejectedValueOnce(new Error('offline'))

    await wrapper.get('.n-input input').setValue('missing-resource')
    await new Promise((resolve) => setTimeout(resolve, 220))
    await flushPromises()

    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain('加载失败，当前显示的是上一次成功获取的结果')
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(2)
    expect(listAttachments).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'missing-resource', offset: 0, limit: 30 }), expect.any(AbortSignal))

    listAttachments.mockResolvedValueOnce(page([vaultFile]))
    await alert.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('diagram.png')
  })

  it('refreshes both indexes once, retains the query, and drops removed selections without loading audits or trash', async () => {
    localStorage.setItem(NUVYN_BROWSER_STORAGE_KEYS.attachmentLibrarySort, 'size')
    const wrapper = mountManager()
    await flushPromises()
    await wrapper.get('.n-input input').setValue('diagram')
    await vi.waitFor(() => expect(listAttachments).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: 'diagram', sort: 'size' }), expect.any(AbortSignal),
    ))
    const row = wrapper.findAll('.attachment-resource-row')[0]!
    await row.trigger('click', { ctrlKey: true })
    expect(wrapper.get('.attachment-batch').text()).toContain('已选 1 项')
    const gate = deferred<unknown>()
    refreshAttachmentIndex.mockReturnValueOnce(gate.promise)
    const refresh = wrapper.findAllComponents(NButton).find(button => button.classes().includes('attachment-refresh'))!
    expect(refresh.attributes('aria-label')).toBe('刷新附件库')
    expect(refresh.text()).toBe('')
    expect(wrapper.find('.attachment-audit').exists()).toBe(false)
    await refresh.trigger('click')
    await flushPromises()
    expect(refresh.attributes('disabled')).toBeDefined()
    expect(refresh.attributes('aria-busy')).toBe('true')
    refresh.vm.$emit('click') // Also verify the handler's pending guard.
    expect(refreshAttachmentIndex).toHaveBeenCalledOnce()
    expect(refreshAttachmentReferences).toHaveBeenCalledOnce()
    listAttachments.mockResolvedValueOnce(page([asset]))
    gate.resolve({})
    await flushPromises()
    expect(listAttachments).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: 'diagram', sort: 'size' }), expect.any(AbortSignal),
    )
    expect(wrapper.find('.attachment-batch').exists()).toBe(false)
    expect(refresh.attributes('disabled')).toBeUndefined()
    expect(listAttachmentAudit).not.toHaveBeenCalled()
    expect(listAttachmentTrash).not.toHaveBeenCalled()
  })

  it('omits a zero-size subtotal when the entire active catalog has unknown size', async () => {
    listAttachments.mockResolvedValueOnce(page([{ ...asset, byteSize: null }]))
    const wrapper = mountManager()
    await flushPromises()
    const footer = wrapper.get('.attachment-pagination')
    expect(footer.text()).toContain('大小未知')
    expect(footer.text()).not.toContain('0 B')
  })

  it('shows incomplete coverage only in the affected attachment references', async () => {
    const complete = referencePage()
    queryAttachmentReferences.mockResolvedValueOnce({
      ...complete, currentFinding: 'unknown', coverage: { ...complete.coverage, boardReferences: 'partial' },
    })
    const wrapper = mountManager()
    await flushPromises()
    expect(wrapper.text()).not.toContain('部分笔记或白板引用尚未核实')
    const row = wrapper.findAll('.attachment-resource-row')[0]!
    await row.trigger('click')
    await openReferences(wrapper)
    expect(wrapper.get('.attachment-reference-stale').text()).toContain('部分笔记或白板引用尚未核实')
  })

  it('reports an explicit index refresh failure without clearing the current results', async () => {
    const wrapper = mountManager()
    await flushPromises()
    refreshAttachmentIndex.mockRejectedValueOnce(new Error('offline'))

    await wrapper.get('.attachment-refresh').trigger('click')
    await flushPromises()

    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain('目录刷新失败')
    expect(alert.text()).toContain('重试')
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(2)
    expect(listAttachments).toHaveBeenCalledTimes(1)
  })

  it('distinguishes a refreshed catalog from a failed follow-up list query', async () => {
    const wrapper = mountManager()
    await flushPromises()
    refreshAttachmentIndex.mockResolvedValueOnce({ indexStatus: { ready: true } })
    listAttachments.mockRejectedValueOnce(new Error('list endpoint offline'))

    await wrapper.get('.attachment-refresh').trigger('click')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('目录已刷新，但当前列表加载失败')
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(2)
    expect(refreshAttachmentIndex).toHaveBeenCalledTimes(1)
  })

  it('does not present a previous empty result as a match decision for new filters', async () => {
    listAttachments.mockResolvedValueOnce(page([]))
    const wrapper = mountManager()
    await flushPromises()
    expect(wrapper.text()).toContain('还没有可管理的附件')
    const nextQuery = deferred<AttachmentPage>()
    listAttachments.mockImplementationOnce(() => nextQuery.promise)

    await wrapper.get('.n-input input').setValue('new-filter')
    await flushPromises()
    expect(wrapper.text()).toContain('正在加载符合当前条件的结果')
    expect(wrapper.text()).not.toContain('没有符合当前搜索或筛选条件的资源')

    await new Promise((resolve) => setTimeout(resolve, 220))
    nextQuery.reject(new Error('offline'))
    await flushPromises()
    expect(wrapper.text()).toContain('加载失败，当前显示的是上一次成功获取的结果')
    expect(wrapper.text()).not.toContain('没有符合当前搜索或筛选条件的资源')
  })

  it('does not let an older successful query replace the newest result', async () => {
    const wrapper = mountManager()
    await flushPromises()
    const older = deferred<AttachmentPage>()
    listAttachments.mockImplementationOnce(() => older.promise)

    await wrapper.get('.n-input input').setValue('older')
    await new Promise((resolve) => setTimeout(resolve, 220))
    await flushPromises()
    await wrapper.get('.n-input input').setValue('newer')
    await new Promise((resolve) => setTimeout(resolve, 220))
    await flushPromises()
    expect(listAttachments).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'newer' }), expect.any(AbortSignal))

    older.resolve(page([asset]))
    await flushPromises()
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('.attachment-request-message[role="status"]').exists()).toBe(false)
  })

  it('does not let an older failed query override the newest successful state', async () => {
    const wrapper = mountManager()
    await flushPromises()
    const older = deferred<AttachmentPage>()
    listAttachments.mockImplementationOnce(() => older.promise)

    await wrapper.get('.n-input input').setValue('older')
    await new Promise((resolve) => setTimeout(resolve, 220))
    await flushPromises()
    await wrapper.get('.n-input input').setValue('newer')
    await new Promise((resolve) => setTimeout(resolve, 220))
    await flushPromises()

    older.reject(new Error('stale failure'))
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findAll('.attachment-resource-row')).toHaveLength(2)
  })
})
