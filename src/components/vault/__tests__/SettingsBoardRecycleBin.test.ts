// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOARD_RECYCLE_BIN_RETENTION_MS } from '../../../../shared/boardProtocol'
import { BoardApiError } from '../../../features/board/api'
import { useConfirm } from '../../../composables/useConfirm'
import { useI18n } from '../../../composables/useI18n'
import SettingsBoardRecycleBin from '../SettingsBoardRecycleBin.vue'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  restore: vi.fn(),
  purge: vi.fn(),
  empty: vi.fn(),
  invalidate: vi.fn(),
  loadSource: vi.fn(),
}))
vi.mock('../../../features/board/api', async importOriginal => ({
  ...await importOriginal<typeof import('../../../features/board/api')>(),
  boardAssetUrl: (id: string) => '/api/assets/' + id,
  listTrashedBoards: mocks.list,
  restoreTrashedBoard: mocks.restore,
  purgeTrashedBoard: mocks.purge,
  emptyBoardTrash: mocks.empty,
}))
vi.mock('../../../features/board/boardFolderSource', () => ({
  boardFolderSource: { invalidate: mocks.invalidate, ensureLoaded: mocks.loadSource },
}))
vi.mock('../../../features/board/boardMetadataSource', () => ({
  boardMetadataSource: { invalidate: mocks.invalidate, ensureLoaded: mocks.loadSource },
}))

const confirmations = useConfirm()
const fixture = {
  id: 'board-1',
  title: 'Planning diagram',
  thumbnailAssetId: 'thumb',
  deletedAt: Date.now() - BOARD_RECYCLE_BIN_RETENTION_MS + 10 * 60_000,
}

function mountBin() {
  return mount(SettingsBoardRecycleBin, {
    global: { stubs: { NAlert: true, NSpin: { template: '<div><slot /></div>' }, NIcon: true } },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  useI18n().setLocale('en')
  mocks.list.mockResolvedValue([fixture])
  mocks.loadSource.mockResolvedValue(undefined)
  mocks.purge.mockResolvedValue({ cleanupPending: false })
  mocks.empty.mockResolvedValue({ cleanupPending: false })
})
afterEach(() => {
  expect(confirmations.queue.value).toHaveLength(0)
  useI18n().setLocale('zh')
})

describe('Board recycle bin settings', () => {
  it('shows a thumbnail, deletion date and retention, and restores without leaving the section', async () => {
    const wrapper = mountBin()
    try {
      await flushPromises()
      expect(wrapper.text()).toContain(fixture.title)
      expect(wrapper.text()).toContain('Deleted')
      expect(wrapper.text()).toContain('1 day left')
      expect(wrapper.get('img').attributes('src')).toBe('/api/assets/thumb')
      await wrapper.get('img').trigger('error')
      expect(wrapper.find('img').exists()).toBe(false)

      mocks.list.mockResolvedValue([])
      await wrapper.get('button[aria-label="Restore: Planning diagram"]').trigger('click')
      await flushPromises()
      expect(mocks.restore).toHaveBeenCalledExactlyOnceWith(fixture.id, fixture.deletedAt)
      expect(mocks.invalidate).toHaveBeenCalledTimes(2)
      expect(mocks.loadSource).toHaveBeenCalledTimes(2)
      expect(wrapper.text()).toContain('No boards in the recycle bin')
      expect(wrapper.text()).toContain('Board recycle bin')
    } finally { wrapper.unmount() }
  })

  it('requires specific confirmations before permanent deletion or emptying', async () => {
    const wrapper = mountBin()
    try {
      await flushPromises()
      await wrapper.get('button[aria-label="Delete permanently: Planning diagram"]').trigger('click')
      expect(mocks.purge).not.toHaveBeenCalled()
      expect(confirmations.queue.value[0]).toMatchObject({ message: 'Permanently delete “Planning diagram”?', destructive: true })
      confirmations.answer(confirmations.queue.value[0]!.id, false)
      await flushPromises()
      expect(mocks.purge).not.toHaveBeenCalled()

      await wrapper.get('button[aria-label="Delete permanently: Planning diagram"]').trigger('click')
      confirmations.answer(confirmations.queue.value[0]!.id, true)
      await flushPromises()
      expect(mocks.purge).toHaveBeenCalledExactlyOnceWith(fixture.id, fixture.deletedAt)

      await wrapper.get('header button').trigger('click')
      expect(mocks.empty).not.toHaveBeenCalled()
      expect(confirmations.queue.value[0]).toMatchObject({ message: 'Empty the Board recycle bin?', destructive: true })
      confirmations.answer(confirmations.queue.value[0]!.id, true)
      await flushPromises()
      expect(mocks.empty).toHaveBeenCalledExactlyOnceWith([{ id: fixture.id, deletedAt: fixture.deletedAt }])
    } finally { wrapper.unmount() }
  })

  it('reloads after a 409 and requires a new confirmation for the new deletion', async () => {
    const wrapper = mountBin()
    try {
      await flushPromises()
      await wrapper.get('button[aria-label="Delete permanently: Planning diagram"]').trigger('click')
      const newer = { ...fixture, deletedAt: fixture.deletedAt + 1 }
      mocks.list.mockResolvedValue([newer])
      // Simulate the displayed object changing while the dialog is open.
      const original = fixture.deletedAt
      fixture.deletedAt = newer.deletedAt
      try {
        mocks.purge.mockRejectedValueOnce(new BoardApiError('conflict', 409, 'BOARD_TRASH_CHANGED', false))
        confirmations.answer(confirmations.queue.value[0]!.id, true)
        await flushPromises()
      } finally { fixture.deletedAt = original }
      expect(mocks.purge).toHaveBeenCalledExactlyOnceWith(fixture.id, original)
      expect(mocks.list).toHaveBeenCalledTimes(2)
      expect(wrapper.text()).toContain('Review the refreshed list')
      await wrapper.get('button[aria-label="Delete permanently: Planning diagram"]').trigger('click')
      confirmations.answer(confirmations.queue.value[0]!.id, true)
      await flushPromises()
      expect(mocks.purge).toHaveBeenLastCalledWith(fixture.id, newer.deletedAt)
    } finally { wrapper.unmount() }
  })

  it('reports a failed load and retries without exposing stale controls', async () => {
    mocks.list.mockRejectedValueOnce(new Error('request failed'))
    const wrapper = mountBin()
    try {
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('Could not load')
      expect(wrapper.get('header button').attributes('disabled')).toBeDefined()
      await wrapper.get('.board-trash-load-error button').trigger('click')
      await flushPromises()
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.text()).toContain(fixture.title)
    } finally { wrapper.unmount() }
  })
})
