// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { NPagination } from 'naive-ui'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DataIntegrityReport, HistoricalCleanupPreview } from '../../../../shared/dataIntegrity'
import { useI18n } from '../../../composables/useI18n'
import { inspectDataIntegrity, previewHistoricalCleanup } from '../../../lib/data-integrity'
import { readStorageEnrollment } from '../../../lib/owner-enrollment'
import SettingsDataIntegritySection from '../SettingsDataIntegritySection.vue'

vi.mock('../../../lib/data-integrity', () => ({
  inspectDataIntegrity: vi.fn(),
  previewHistoricalCleanup: vi.fn(),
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
