// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useI18n } from '../../../composables/useI18n'
import LedgerImportWorkspace from '../LedgerImportWorkspace.vue'
import { readImportRecovery, saveImportRecovery, type ImportRecovery } from '../../../features/ledger/importWorkspaceRecovery'
import { applyLedgerChangeSet } from '../../../features/ledger/api'

const auth = {
  state: ref('authenticated'),
  transitionKind: ref<string | null>(null),
  user: ref({ id: 1, username: 'owner' }),
}
vi.mock('../../../composables/useAuth', () => ({ useAuth: () => auth }))
vi.mock('../../../features/ledger/ledgerStore', () => ({
  useLedgerStore: () => ({
    setOwnerIdentity: vi.fn(),
    refreshData: vi.fn(),
    workspaceError: ref(''),
    overviewError: ref(''),
  }),
}))
vi.mock('../../../features/ledger/api', () => ({
  applyLedgerChangeSet: vi.fn(),
  getLedgerExchange: vi.fn(),
  previewLedgerChangeSet: vi.fn(),
  verifyLedgerImportBackup: vi.fn(),
}))
vi.mock('../LedgerImportBackupCreate.vue', () => ({ default: defineComponent({ render: () => null }) }))

const pending: ImportRecovery = {
  version: 1, key: '12345678-1234-1234-1234-123456789012', fileHash: 'a'.repeat(64),
  baselineFingerprint: 'b'.repeat(64), sourceLedgerId: 'c'.repeat(64),
  confirmedChangeSetFingerprint: 'd'.repeat(64), confirmedPlanFingerprint: 'e'.repeat(64),
  asOf: '2026-12-29T00:00:00.000Z',
  backup: { backupId: '12345678-1234-1234-1234-123456789013', proof: 'f'.repeat(64), expiresAt: 1798520400000 },
}

beforeEach(() => {
  useI18n().setLocale('zh')
  sessionStorage.clear()
  auth.state.value = 'authenticated'
  auth.transitionKind.value = null
  auth.user.value = { id: 1, username: 'owner' }
  vi.clearAllMocks()
})

describe('embedded Ledger import recovery', () => {
  it('localizes the workspace and disables Preview for an invalid file in both languages', async () => {
    const wrapper = mount(LedgerImportWorkspace)
    try {
      expect(wrapper.text()).toContain('等待提案')
      expect(wrapper.text()).toContain('账本交换')
      expect(wrapper.text()).not.toContain('Create Backup')
      const input = wrapper.get<HTMLInputElement>('[data-testid="ledger-import-file"]')
      Object.defineProperty(input.element, 'files', { configurable: true, value: [new File([], 'empty.json')] })
      await input.trigger('change')
      await flushPromises()
      expect(wrapper.get('[data-testid="ledger-import-preview"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="ledger-import-error"]').text()).toContain('非空 JSON')
      useI18n().setLocale('en')
      await nextTick()
      expect(wrapper.get('[data-testid="ledger-import-state"]').text()).toBe('Awaiting proposal')
      expect(wrapper.text()).toContain('Exchange')
      await input.trigger('change')
      await flushPromises()
      expect(wrapper.get('[data-testid="ledger-import-error"]').text()).toContain('non-empty JSON change set')
      expect(wrapper.get('[data-testid="ledger-import-preview"]').attributes('disabled')).toBeDefined()
    } finally { wrapper.unmount(); useI18n().setLocale('zh') }
  })
  it('reopens only after a cancelled transition and preserves an unresolved request without replaying it', async () => {
    saveImportRecovery(1, pending)
    const instance = ref(0)
    const wrapper = mount(defineComponent({
      setup: () => () => h(LedgerImportWorkspace, { key: instance.value, onReopen: () => { instance.value++ } }),
    }))
    try {
      expect(wrapper.get('[data-testid="ledger-import-state"]').text()).toBe('结果不确定')
      auth.transitionKind.value = 'logout'
      await nextTick()
      expect(wrapper.text()).toContain('会话状态已变化')
      const reopen = wrapper.get('button')
      expect(reopen.attributes('disabled')).toBeDefined()
      await reopen.trigger('click')
      expect(instance.value).toBe(0)
      auth.transitionKind.value = null
      await nextTick()
      expect(reopen.attributes('disabled')).toBeUndefined()
      await reopen.trigger('click')
      await nextTick()
      expect(instance.value).toBe(1)
      expect(wrapper.get('[data-testid="ledger-import-state"]').text()).toBe('结果不确定')
      expect(wrapper.get('[data-testid="ledger-import-replay"]').attributes('disabled')).toBeDefined()
      expect(readImportRecovery(1)).toEqual(pending)
      expect(applyLedgerChangeSet).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('does not reopen a disposed workspace for a different owner', async () => {
    const instance = ref(0)
    const wrapper = mount(defineComponent({
      setup: () => () => h(LedgerImportWorkspace, { key: instance.value, onReopen: () => { instance.value++ } }),
    }))
    try {
      auth.transitionKind.value = 'logout'
      await nextTick()
      auth.user.value = { id: 2, username: 'other' }
      auth.transitionKind.value = null
      await nextTick()
      expect(wrapper.get('button').attributes('disabled')).toBeDefined()
      await wrapper.get('button').trigger('click')
      expect(instance.value).toBe(0)
      expect(applyLedgerChangeSet).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})
