// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { NPagination } from 'naive-ui'
import { expect, it, vi } from 'vitest'
import type { DataIntegrityReport, HistoricalCleanupPreview } from '../../../../shared/dataIntegrity'
import { useI18n } from '../../../composables/useI18n'
import { inspectDataIntegrity, previewHistoricalCleanup } from '../../../lib/data-integrity'
import SettingsDataIntegritySection from '../SettingsDataIntegritySection.vue'

vi.mock('../../../lib/data-integrity', () => ({
  inspectDataIntegrity: vi.fn(),
  previewHistoricalCleanup: vi.fn(),
}))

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
    await button('检查数据完整性')!.trigger('click')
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
