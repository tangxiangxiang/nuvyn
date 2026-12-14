// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { NCheckbox, NPagination } from 'naive-ui'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  CLEANUP_PLAN, DATA_REPAIR_CANDIDATES_PATH, DATA_REPAIR_PLAN_PATH,
  type DataIntegrityReport, type HistoricalCleanupPreview, type NoteRepairCandidate,
} from '../../../../shared/dataIntegrity'
import { useI18n } from '../../../composables/useI18n'
import { inspectDataIntegrity, previewHistoricalCleanup, repairRequest } from '../../../lib/data-integrity'
import { readStorageEnrollment } from '../../../lib/owner-enrollment'
import DataCleanupConfirmation from '../DataCleanupConfirmation.vue'
import SettingsDataIntegritySection from '../SettingsDataIntegritySection.vue'

vi.mock('../../../lib/data-integrity', () => ({
  inspectDataIntegrity: vi.fn(),
  previewHistoricalCleanup: vi.fn(),
  repairRequest: vi.fn(),
}))
vi.mock('../../../lib/owner-enrollment', () => ({ readStorageEnrollment: vi.fn() }))
const storage = { vault: 'fixture-vault', database: 'fixture-database', available: true }
const clean = { checkedAt: 123, complete: true, truncated: false,
  domains: [{ domain: 'note', status: 'clean', issueCount: 0 }], issues: [] } satisfies DataIntegrityReport

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(readStorageEnrollment).mockResolvedValue({ ...storage, state: 'paired', origin: 'owner-enrolled' })
})
afterEach(() => useI18n().setLocale('zh'))

it('opens a read-only, paged cleanup review from Data Integrity settings', async () => {
  const { locale, setLocale } = useI18n()
  const previous = locale.value
  setLocale('zh')
  vi.mocked(inspectDataIntegrity).mockResolvedValue({
    checkedAt: 123, complete: true, truncated: false,
    domains: [{ domain: 'note', status: 'issues', issueCount: 1 }],
    issues: [{ id: 'missing', domain: 'note', code: 'document-file-missing', occurrences: 1,
      resource: 'inbox/gone.md', status: 'missing', severity: 'missing-data' }],
  } satisfies DataIntegrityReport)
  const preview = {
    missingNotes: { total: 1, items: [{ resource: 'inbox/gone.md', tagCount: 1 }] },
    foreignImages: { total: 52, items: [{ resource: 'attachments/images/sample.png',
      vaultKey: 'a'.repeat(64), protection: 'current-registration' }] },
    reviewId: 'example-review', page: 1, pageSize: 50, pageCount: 2, complete: true, pairing: 'unpaired',
  } satisfies HistoricalCleanupPreview
  vi.mocked(previewHistoricalCleanup).mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ ...preview, page: 2, missingNotes: { ...preview.missingNotes, items: [] } })
  const wrapper = mount(SettingsDataIntegritySection, { global: { stubs: { NPagination: true } } })
  const button = (label: string) => wrapper.findAll('button').find(b => b.text() === label)
  try {
    expect(button('预览历史登记清理')).toBeUndefined()
    await button('检查')!.trigger('click')
    await flushPromises()
    await button('预览历史登记清理')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('当前仅列出供核对的登记，不执行清理')
    expect(wrapper.text()).toContain('其他 Vault 的图片登记：52 条')
    expect(wrapper.text()).toContain('与当前 Vault 登记重叠')
    expect(wrapper.text()).toContain('修改登记前需要验证 Vault 与数据库的配对')
    expect(button('确认清理')).toBeUndefined()
    wrapper.getComponent(NPagination).vm.$emit('update:page', 2)
    await flushPromises()
    expect(previewHistoricalCleanup).toHaveBeenLastCalledWith(2, expect.any(AbortSignal), 'example-review')
    await button('返回检查结果')!.trigger('click')
    expect(wrapper.text()).toContain('登记的 Markdown 文件缺失')

    vi.mocked(previewHistoricalCleanup).mockResolvedValueOnce({ ...preview, reviewId: 'new-review' })
      .mockRejectedValueOnce(new Error('data-cleanup-review-expired'))
    await button('预览历史登记清理')!.trigger('click')
    await flushPromises()
    wrapper.getComponent(NPagination).vm.$emit('update:page', 2)
    await flushPromises()
    expect(wrapper.text()).toContain('清理预览已失效，请重新打开预览。')
    expect(button('预览历史登记清理')).toBeDefined()
    expect(wrapper.findComponent(NPagination).exists()).toBe(false)
  } finally {
    wrapper.unmount()
    setLocale(previous)
  }
})


it.each([
  ['zh', '存储配对', '实例完整性', '笔记引用检查', '已配对', '所有者接管', '检查数据库、文件及资源登记。', '上次检查', '检查', '重新检查', '未发现异常'],
  ['en', 'Storage pairing', 'Instance integrity', 'Note reference check', 'Paired', 'Owner enrollment', 'Check the database, files, and resource registrations.', 'Last checked', 'Check', 'Check again', 'No issues found'],
] as const)('presents pairing, scan and reference entry independently (%s)', async (
  locale, pairingTitle, instanceTitle, referenceTitle, paired, origin, description, lastChecked, check, again, healthy,
) => {
  useI18n().setLocale(locale)
  vi.mocked(inspectDataIntegrity).mockResolvedValue(clean)
  const wrapper = mount(SettingsDataIntegritySection, { slots: { 'note-reference-action': '<button>Reference action</button>' } })
  try {
    await flushPromises()
    expect(wrapper.findAll('h3').map(item => item.text())).toEqual([pairingTitle, instanceTitle, referenceTitle])
    const pairing = wrapper.get('[aria-labelledby="storage-pairing-title"]')
    expect(pairing.get('.data-integrity-status').text()).toBe(paired)
    expect(pairing.get('.data-integrity-hint').text()).toBe(origin)
    expect(wrapper.get('[aria-labelledby="note-reference-check-title"]').get('button').text()).toBe('Reference action')
    const instance = wrapper.get('[aria-labelledby="instance-integrity-title"]')
    expect(instance.get('.data-integrity-hint').text()).toBe(description)
    const inspect = instance.get('button')
    expect(inspect.text()).toBe(check)
    await inspect.trigger('click')
    await flushPromises()
    expect(inspect.text()).toBe(again)
    expect(instance.get('.data-integrity-hint').text()).toContain(lastChecked)
    expect(instance.text()).not.toContain(description)
    expect(instance.get('[role="status"]').text()).toBe(healthy)
    expect(instance.findAll('.is-positive')).toHaveLength(2)
    expect(instance.find('details').exists()).toBe(false)
    expect(instance.findAll('button')).toHaveLength(1)
  } finally { wrapper.unmount() }
})

it.each([
  { ...clean, complete: false },
  { ...clean, truncated: true },
  { ...clean, domains: [{ domain: 'note', status: 'not-verified', issueCount: 0 }] },
] satisfies DataIntegrityReport[])('never shows a positive instance result when coverage is uncertain', async (result) => {
  vi.mocked(inspectDataIntegrity).mockResolvedValue(result)
  const wrapper = mount(SettingsDataIntegritySection)
  try {
    const instance = wrapper.get('[aria-labelledby="instance-integrity-title"]')
    await instance.get('button').trigger('click')
    await flushPromises()
    expect(instance.find('.is-positive').exists()).toBe(false)
    expect(instance.text()).toContain('未验证')
    if (!result.complete || result.truncated) expect(instance.text()).toContain('检查范围不完整')
  } finally { wrapper.unmount() }
})

it('keeps recovery context for an exceptional pairing and suppresses stale healthy results after a failed recheck', async () => {
  vi.mocked(readStorageEnrollment).mockResolvedValue({ ...storage, state: 'mismatched' })
  let fail!: (reason: Error) => void
  vi.mocked(inspectDataIntegrity).mockResolvedValueOnce(clean)
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  const wrapper = mount(SettingsDataIntegritySection)
  try {
    await flushPromises()
    const pairing = wrapper.get('[aria-labelledby="storage-pairing-title"]')
    expect(pairing.text()).toContain('身份冲突')
    expect(pairing.text()).toContain('请核对存储位置')
    expect(pairing.find('button').exists()).toBe(false)
    expect(pairing.find('.is-positive').exists()).toBe(false)
    const instance = wrapper.get('[aria-labelledby="instance-integrity-title"]')
    await instance.get('button').trigger('click')
    await flushPromises()
    expect(instance.find('.is-positive').exists()).toBe(true)
    await instance.get('button').trigger('click')
    expect(instance.attributes('aria-busy')).toBe('true')
    expect(instance.find('.is-positive').exists()).toBe(false)
    fail(new Error('failed'))
    await flushPromises()
    expect(instance.get('[role="alert"]').text()).toContain('无法完成检查')
    expect(instance.find('.is-positive').exists()).toBe(false)
  } finally { wrapper.unmount() }
})


const missing = {
  checkedAt: 123, complete: true, truncated: false,
  domains: [{ domain: 'note', status: 'issues', issueCount: 2 }],
  issues: [
    { id: 'gone', domain: 'note', code: 'document-file-missing', occurrences: 1,
      resource: 'inbox/gone.md', status: 'missing', severity: 'missing-data' },
    { id: 'recover', domain: 'note', code: 'document-file-missing', occurrences: 1,
      resource: 'inbox/recover.md', status: 'missing', severity: 'missing-data' },
  ],
} satisfies DataIntegrityReport
const pairedReview = {
  missingNotes: { total: 2, items: [
    { resource: 'inbox/gone.md', tagCount: 0, selection: 'note-old' },
    { resource: 'inbox/recover.md', tagCount: 1, recoverable: true },
  ] },
  foreignImages: { total: 0, items: [] }, protectedCount: 1,
  reviewId: 'review-old', page: 1, pageSize: 50, pageCount: 1, complete: true, pairing: 'paired',
} satisfies HistoricalCleanupPreview

function mountReview() {
  const wrapper = mount(SettingsDataIntegritySection, {
    global: { stubs: { DataCleanupConfirmation: true, NPagination: true } },
  })
  const button = (label: string) => wrapper.findAll('button').find(node => node.text() === label)
  async function click(label: string) {
    const control = button(label)!
    expect(control.attributes('disabled'), label).toBeUndefined()
    await control.trigger('click')
    await flushPromises()
  }
  const review = () => wrapper.find('[aria-labelledby="data-cleanup-preview-title"]')
  const modal = () => wrapper.findComponent(DataCleanupConfirmation)
  return { wrapper, button, click, review, modal }
}

it.each([false, true])('only enables the server-approved legacy Diary registration (unrelated critical finding: %s)', async otherCritical => {
  const issue = {
    id: 'legacy', domain: 'note', code: 'document-path-invalid', occurrences: 1,
    resource: 'diary/2000-04-04', status: 'mismatched', severity: 'critical',
  } as const
  vi.mocked(inspectDataIntegrity).mockResolvedValue({ ...missing, issues: [
    issue, ...missing.issues, ...(otherCritical ? [{ ...issue, id: 'other', resource: 'diary/not-a-date' }] : []),
  ] })
  vi.mocked(previewHistoricalCleanup).mockResolvedValue({
    ...pairedReview, legacyDiaryOnly: true, protectedCount: 2,
    missingNotes: { total: 2, items: [
      { resource: issue.resource + '.md', tagCount: 0, legacyDiary: true, selection: 'legacy-only' },
      { resource: 'inbox/gone.md', tagCount: 0 },
    ] },
    foreignImages: { total: 1, items: [{ resource: 'attachments/images/example.png', vaultKey: 'a'.repeat(64), protection: 'review-required' }] },
  })
  vi.mocked(repairRequest).mockResolvedValue(Response.json({ id: 'plan-legacy', notes: 1, legacyDiaryNotes: 1, images: 0 }))
  const { wrapper, button, click, review, modal } = mountReview()
  try {
    await click('检查')
    await click('预览历史登记清理')
    expect(review().text()).toContain('旧日记的笔记登记')
    if (otherCritical) {
      expect(button('清理问题数据')).toBeUndefined()
      expect(repairRequest).not.toHaveBeenCalled()
      return
    }
    const boxes = review().findAllComponents(NCheckbox)
    expect(boxes).toHaveLength(2)
    expect(boxes[1]!.props('disabled')).toBe(true)
    boxes[0]!.vm.$emit('update:checked', true)
    await flushPromises()
    await click('清理问题数据')
    expect(repairRequest).toHaveBeenCalledWith(CLEANUP_PLAN, { reviewId: 'review-old', ids: ['legacy-only'] }, expect.any(AbortSignal))
    expect(modal().props('plan').legacyDiaryNotes).toBe(1)
  } finally { wrapper.unmount() }
})

it('discards an open review, selection and unexecuted plan when a recheck starts, even when the recheck fails', async () => {
  let fail!: (error: Error) => void
  vi.mocked(inspectDataIntegrity).mockResolvedValueOnce(missing)
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    .mockResolvedValueOnce({ ...missing, checkedAt: 456 })
  vi.mocked(previewHistoricalCleanup).mockResolvedValueOnce(pairedReview).mockResolvedValueOnce({
    ...pairedReview, reviewId: 'review-fresh',
  })
  vi.mocked(repairRequest).mockResolvedValueOnce(Response.json({ id: 'old-plan', notes: 1, images: 0, expiresAt: 12345 }))
  const { wrapper, button, click, review, modal } = mountReview()
  try {
    await click('检查')
    await click('预览历史登记清理')
    const oldCheckbox = review().findAllComponents(NCheckbox)[0]!
    oldCheckbox.vm.$emit('update:checked', true)
    await flushPromises()
    expect(review().text()).toContain('已选择 1 项')
    await click('清理问题数据')
    expect(modal().props('plan').id).toBe('old-plan')
    expect(repairRequest).toHaveBeenCalledOnce()

    await button('重新检查')!.trigger('click')
    // An event from the old row (for example before Vue's DOM flush) must be inert.
    oldCheckbox.vm.$emit('update:checked', true)
    await flushPromises()
    expect(wrapper.get('[aria-labelledby="instance-integrity-title"]').attributes('aria-busy')).toBe('true')
    expect(review().exists()).toBe(false)
    expect(modal().exists()).toBe(false)
    expect(button('预览历史登记清理')).toBeUndefined()
    expect(button('恢复正文')).toBeUndefined()
    fail(new Error('inspection failed'))
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('无法完成检查')
    expect(wrapper.text()).toContain('登记的 Markdown 文件缺失')
    expect(button('预览历史登记清理')).toBeUndefined()
    expect(button('清理问题数据')).toBeUndefined()
    expect(button('恢复正文')).toBeUndefined()
    expect(repairRequest).toHaveBeenCalledOnce()

    await click('重新检查')
    await click('预览历史登记清理')
    expect(previewHistoricalCleanup).toHaveBeenLastCalledWith(1, expect.any(AbortSignal), undefined)
    expect(review().text()).toContain('已选择 0 项')
    expect(button('清理问题数据')?.attributes('disabled')).toBeDefined()
    expect(button('恢复正文')).toBeDefined()
    expect(modal().exists()).toBe(false)
  } finally { wrapper.unmount() }
})

it.each([
  ['incomplete report', { ...missing, complete: false }, pairedReview],
  ['truncated report', { ...missing, truncated: true }, pairedReview],
  ['unverifiable report', { ...missing, issues: [...missing.issues, {
    id: 'unverified', domain: 'note', code: 'vault-root-unavailable', resource: 'vault',
    occurrences: 1, status: 'unverified', severity: 'critical',
  }] }, pairedReview],
  ['incomplete preview', missing, { ...pairedReview, complete: false }],
  ['unpaired preview', missing, { ...pairedReview, pairing: 'unpaired' }],
  ['unverified pairing', missing, { ...pairedReview, pairing: 'unverified' }],
] satisfies Array<[string, DataIntegrityReport, HistoricalCleanupPreview]>)('retains read-only preview but disallows modification: %s', async (_, report, preview) => {
  vi.mocked(inspectDataIntegrity).mockResolvedValue(report)
  vi.mocked(previewHistoricalCleanup).mockResolvedValue(preview)
  const { wrapper, button, click, review, modal } = mountReview()
  try {
    await click('检查')
    await click('预览历史登记清理')
    expect(review().text()).toContain('inbox/recover.md')
    expect(review().text()).toContain('当前仅列出供核对的登记，不执行清理')
    expect(review().findAllComponents(NCheckbox)).toHaveLength(0)
    expect(button('恢复正文')).toBeUndefined()
    expect(button('清理问题数据')).toBeUndefined()
    expect(modal().exists()).toBe(false)
    expect(repairRequest).not.toHaveBeenCalled()
  } finally { wrapper.unmount() }
})

it('keeps protected rows read-only and verified recovery independent of cleanup eligibility', async () => {
  vi.mocked(inspectDataIntegrity).mockResolvedValue(missing)
  vi.mocked(previewHistoricalCleanup).mockResolvedValue({
    ...pairedReview, protectedCount: 2, missingNotes: { total: 2, items: [
      { resource: 'inbox/gone.md', tagCount: 0 },
      { resource: 'inbox/recover.md', tagCount: 1, recoverable: true },
    ] },
  })
  const candidate = { source: 'git-history', resource: 'inbox/recover.md', commitSha: 'a'.repeat(40), capturedAt: 123,
    sha256: 'b'.repeat(64), bytes: 10, preview: '# Fixture', previewTruncated: false } satisfies NoteRepairCandidate
  vi.mocked(repairRequest).mockResolvedValueOnce(Response.json({ id: 'restore-plan', expiresAt: 456 }))
    .mockResolvedValueOnce(Response.json({ candidates: [candidate] }))
  const { wrapper, button, click, modal } = mountReview()
  try {
    await click('检查')
    await click('预览历史登记清理')
    expect(button('清理问题数据')).toBeUndefined()
    await click('恢复正文')
    expect(repairRequest).toHaveBeenNthCalledWith(1, DATA_REPAIR_PLAN_PATH,
      { issueId: 'recover', resource: 'inbox/recover.md' }, expect.any(AbortSignal))
    expect(repairRequest).toHaveBeenNthCalledWith(2, DATA_REPAIR_CANDIDATES_PATH,
      { planId: 'restore-plan' }, expect.any(AbortSignal))
    expect(modal().props('candidates')).toEqual([candidate])
    expect(modal().props('plan')?.id).toBe('restore-plan')
  } finally { wrapper.unmount() }
})

it('continues to batch selection across pages of a verified review and prepares only those rows', async () => {
  vi.mocked(inspectDataIntegrity).mockResolvedValue(missing)
  const first = { ...pairedReview, pageSize: 1, pageCount: 2, protectedCount: 0,
    missingNotes: { total: 2, items: [{ resource: 'inbox/gone.md', tagCount: 0, selection: 'first' }] } }
  vi.mocked(previewHistoricalCleanup).mockResolvedValueOnce(first).mockResolvedValueOnce({
    ...first, page: 2, missingNotes: { total: 2, items: [{ resource: 'inbox/recover.md', tagCount: 1, selection: 'second' }] },
  })
  vi.mocked(repairRequest).mockResolvedValueOnce(Response.json({ id: 'batch-plan', expiresAt: 12345, notes: 2, images: 0 }))
  const { wrapper, click, review, modal } = mountReview()
  try {
    await click('检查')
    await click('预览历史登记清理')
    await click('选择此类所有可清理项（含其他页）')
    expect(previewHistoricalCleanup).toHaveBeenLastCalledWith(2, expect.any(AbortSignal), 'review-old')
    expect(review().text()).toContain('已选择 2 项')
    await click('清理问题数据')
    expect(repairRequest).toHaveBeenCalledWith(CLEANUP_PLAN, { reviewId: 'review-old', ids: ['first', 'second'] }, expect.any(AbortSignal))
    expect(modal().props('plan')?.id).toBe('batch-plan')
  } finally { wrapper.unmount() }
})
