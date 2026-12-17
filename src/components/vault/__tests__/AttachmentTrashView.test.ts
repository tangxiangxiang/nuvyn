// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { NButton, NInput } from 'naive-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useConfirm } from '../../../composables/useConfirm'
import AttachmentTrashView from '../AttachmentTrashView.vue'
import type { AttachmentTrashItem, AttachmentTrashPage } from '../../../../shared/attachmentProtocol'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  restore: vi.fn(),
  purge: vi.fn(),
  previewEmpty: vi.fn(),
  empty: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}))
vi.mock('../../../lib/attachments-api', () => ({
  listAttachmentTrash: mocks.list,
  restoreAttachment: mocks.restore,
  purgeAttachment: mocks.purge,
  previewEmptyAttachmentTrash: mocks.previewEmpty,
  emptyAttachmentTrash: mocks.empty,
}))
vi.mock('../../../composables/useToast', () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error, info: mocks.info }),
}))
vi.mock('../AttachmentImagePreview.vue', () => ({
  default: { props: ['item'], template: '<div class="attachment-image-preview" />' },
}))

const ID = '550e8400-e29b-41d4-a716-446655440000'
let wrapper: VueWrapper | undefined

function trashPage(state: AttachmentTrashItem['state'] = 'trashed'): AttachmentTrashPage {
  return {
    items: [{ id: ID, path: `attachments/images/${ID}.png`, resourceId: ID,
      mimeType: 'image/png', byteSize: 100, sha256: 'a'.repeat(64), recycledAt: 1_700_000_000_000, state }],
    total: 1, overallTotal: 1, knownBytes: 100, offset: 0, limit: 30,
  }
}
function emptyPage(): AttachmentTrashPage {
  return { items: [], total: 0, overallTotal: 0, knownBytes: 0, offset: 0, limit: 30 }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((complete) => { resolve = complete })
  return { promise, resolve }
}
async function select(state: AttachmentTrashItem['state'] = 'trashed'): Promise<VueWrapper> {
  mocks.list.mockResolvedValue(trashPage(state))
  wrapper = mount(AttachmentTrashView, { global: { stubs: { teleport: true, Modal: { props: ['show'], template: '<section v-if="show"><slot /></section>' } } } })
  await flushPromises()
  await wrapper.get('.trash-list button').trigger('click')
  return wrapper
}
function restoreButton(view: VueWrapper) {
  return view.get('.trash-detail').getComponent(NButton)
}
// Emit directly to verify the handler's guard independently of disabled DOM
// behavior (for example, an event queued before a loading/state change).
async function emitRestore(view: VueWrapper): Promise<void> {
  restoreButton(view).vm.$emit('click')
  await flushPromises()
}

describe('AttachmentTrashView restore eligibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.list.mockReset()
    mocks.restore.mockReset().mockResolvedValue(undefined)
    mocks.purge.mockReset().mockResolvedValue(undefined)
    mocks.previewEmpty.mockReset().mockResolvedValue({ token: 'whole-bin', count: 4, readyCount: 4 })
    mocks.empty.mockReset().mockResolvedValue({ deleted: 3, retained: 1, skipped: 0, failed: 0, pending: 0, remaining: 0, nextBatch: null })
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.useRealTimers()
  })

  it('shows the global trash size in its footer rather than the summed visible rows', async () => {
    mocks.list.mockResolvedValue({ ...trashPage(), total: 12, knownBytes: 19_398_656 })
    wrapper = mount(AttachmentTrashView)
    await flushPromises()
    const footer = wrapper.get('footer.attachment-pagination')
    expect(footer.text()).toMatch(/18[.,]5 MB/)
    expect(footer.text()).toMatch(/12 个附件|12 attachments/)
    expect(wrapper.get('.trash-list button').text()).toContain('100 B')
  })

  it('allows trashed items and refreshes the list and emits changed after successful restore', async () => {
    const view = await select()
    expect(restoreButton(view).props('disabled')).toBe(false)
    expect(view.get('.trash-detail button').attributes('disabled')).toBeUndefined()
    mocks.list.mockResolvedValueOnce(emptyPage())
    await view.get('.trash-detail button').trigger('click')
    await flushPromises()
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith(ID)
    expect(mocks.list).toHaveBeenCalledTimes(2)
    expect(mocks.list.mock.calls[1]).toEqual(['', 0, expect.any(AbortSignal)])
    expect(mocks.success).toHaveBeenCalledOnce()
    expect(mocks.error).not.toHaveBeenCalled()
    expect(view.emitted('changed')).toHaveLength(1)
    expect(view.get('footer.attachment-pagination').text()).toContain('0 B')
    expect(view.find('.trash-detail').exists()).toBe(false)
  })

  it.each(['recycling', 'restoring', 'blocked', 'purging'] as const)('keeps %s visible but disables and defensively rejects restore', async (state) => {
    const view = await select(state)
    expect(view.get('.trash-path').text()).toContain(ID)
    expect(view.get('.trash-detail').text()).toMatch(/尚待协调|awaits reconciliation/)
    expect(restoreButton(view).props('disabled')).toBe(true)
    expect(view.get('.trash-detail button').attributes('disabled')).toBeDefined()
    await emitRestore(view)
    expect(mocks.restore).not.toHaveBeenCalled()
    expect(mocks.list).toHaveBeenCalledOnce()
    expect(view.emitted('changed')).toBeUndefined()
  })

  it('disables and defensively rejects restore while refreshing the page', async () => {
    vi.useFakeTimers()
    const view = await select()
    const refresh = deferred<AttachmentTrashPage>()
    mocks.list.mockReturnValueOnce(refresh.promise)
    view.getComponent(NInput).vm.$emit('update:value', 'image')
    await vi.advanceTimersByTimeAsync(180)
    expect(restoreButton(view).props('disabled')).toBe(true)
    await emitRestore(view)
    expect(mocks.restore).not.toHaveBeenCalled()
    refresh.resolve(trashPage())
    await flushPromises()
    expect(restoreButton(view).props('disabled')).toBe(false)
  })

  it('keeps restore disabled during an in-flight request and rejects duplicate submission', async () => {
    const view = await select()
    const pending = deferred<void>()
    mocks.restore.mockReturnValueOnce(pending.promise)
    await view.get('.trash-detail button').trigger('click')
    expect(restoreButton(view).props()).toMatchObject({ disabled: true, loading: true })
    await emitRestore(view)
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith(ID)
    expect(view.emitted('changed')).toBeUndefined()
    mocks.list.mockResolvedValueOnce(emptyPage())
    pending.resolve(undefined)
    await flushPromises()
    expect(view.emitted('changed')).toHaveLength(1)
  })

  it('requires confirmation for permanent deletion and operates on only the selected item', async () => {
    const view = await select()
    const button = view.get('.trash-actions button:last-child')
    const { queue, answer } = useConfirm()
    await button.trigger('click')
    expect(mocks.purge).not.toHaveBeenCalled()
    expect(queue.value[0]).toMatchObject({ destructive: true })
    answer(queue.value[0]!.id, false)
    await flushPromises()
    expect(mocks.purge).not.toHaveBeenCalled()
    await button.trigger('click')
    mocks.list.mockResolvedValueOnce(emptyPage())
    answer(queue.value[0]!.id, true)
    await flushPromises()
    expect(mocks.purge).toHaveBeenCalledExactlyOnceWith(ID)
    expect(mocks.restore).not.toHaveBeenCalled()
    expect(view.emitted('changed')).toHaveLength(1)
  })

  it('confirms the entire trash scope even if the search shows no matches and reports partial results', async () => {
    const view = await select()
    const { queue, answer } = useConfirm()
    vi.useFakeTimers()
    mocks.list.mockResolvedValue({ ...emptyPage(), overallTotal: 4 })
    view.getComponent(NInput).vm.$emit('update:value', 'no matches')
    await vi.advanceTimersByTimeAsync(180)
    await flushPromises()
    const button = view.get('.trash-toolbar button')
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    await flushPromises()
    expect(queue.value[0]?.detail).toContain('4')
    expect(mocks.empty).not.toHaveBeenCalled()
    answer(queue.value[0]!.id, false)
    await flushPromises()
    expect(mocks.empty).not.toHaveBeenCalled()
    await button.trigger('click')
    await flushPromises()
    answer(queue.value[0]!.id, true)
    await flushPromises()
    expect(mocks.empty).toHaveBeenCalledExactlyOnceWith('whole-bin', 0, expect.any(AbortSignal))
    expect(mocks.info).toHaveBeenCalledOnce()
    expect(mocks.success).not.toHaveBeenCalled()
    expect(view.emitted('changed')).toHaveLength(1)
  })

  it('confirms once, advances batches sequentially and reports server totals without recounting', async () => {
    const view = await select()
    const { queue, answer } = useConfirm()
    const second = deferred<unknown>()
    mocks.previewEmpty.mockResolvedValue({ token: 'whole-bin', count: 1001, readyCount: 1001 })
    mocks.empty.mockResolvedValueOnce({ deleted: 32, retained: 0, skipped: 0, failed: 0, pending: 0, remaining: 969, nextBatch: 1 })
      .mockReturnValueOnce(second.promise)
    const button = view.get('.trash-toolbar button')
    await button.trigger('click')
    await flushPromises()
    expect(queue.value).toHaveLength(1)
    expect(queue.value[0]?.detail).toContain('1001')
    answer(queue.value[0]!.id, true)
    await flushPromises()
    expect(mocks.empty.mock.calls.map(([token, batch]) => [token, batch])).toEqual([['whole-bin', 0], ['whole-bin', 1]])
    expect(queue.value).toHaveLength(0)
    expect(mocks.success).not.toHaveBeenCalled()
    expect(button.attributes('disabled')).toBeDefined()
    second.resolve({ deleted: 1001, retained: 0, skipped: 0, failed: 0, pending: 0, remaining: 0, nextBatch: null })
    await flushPromises()
    expect(mocks.success).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('1001'))
    expect(view.emitted('changed')).toHaveLength(1)
  })

  it('reports a partial failure without automatically retrying any batch', async () => {
    const view = await select()
    const { queue, answer } = useConfirm()
    mocks.empty.mockResolvedValueOnce({ deleted: 1, retained: 0, skipped: 0, failed: 0, pending: 0, remaining: 3, nextBatch: 1 })
      .mockRejectedValueOnce(new Error('network disconnected'))
    await view.get('.trash-toolbar button').trigger('click')
    await flushPromises()
    answer(queue.value[0]!.id, true)
    await flushPromises()
    expect(mocks.empty).toHaveBeenCalledTimes(2)
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/最后一批结果未确认|last batch is unconfirmed/))
    expect(view.emitted('changed')).toHaveLength(1)
  })

  it('aborts a pending batch when the view closes and never sends a later batch', async () => {
    const view = await select()
    const { queue, answer } = useConfirm()
    const pending = deferred<unknown>()
    mocks.empty.mockReturnValueOnce(pending.promise)
    await view.get('.trash-toolbar button').trigger('click')
    await flushPromises()
    answer(queue.value[0]!.id, true)
    await flushPromises()
    const signal = mocks.empty.mock.calls[0]?.[2] as AbortSignal
    expect(signal.aborted).toBe(false)
    view.unmount()
    wrapper = undefined
    expect(signal.aborted).toBe(true)
    pending.resolve({ deleted: 1, retained: 0, skipped: 0, failed: 0, pending: 0, remaining: 3, nextBatch: 1 })
    await flushPromises()
    expect(mocks.empty).toHaveBeenCalledOnce()
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('clears busy after a failed request, refreshes and allows a normal retry', async () => {
    const view = await select()
    mocks.restore.mockRejectedValueOnce(new Error('restore conflict'))
    await view.get('.trash-detail button').trigger('click')
    await flushPromises()
    expect(mocks.error).toHaveBeenCalledOnce()
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.list).toHaveBeenCalledTimes(2)
    expect(view.emitted('changed')).toBeUndefined()
    expect(restoreButton(view).props()).toMatchObject({ disabled: false, loading: false })
    mocks.list.mockResolvedValueOnce(emptyPage())
    await view.get('.trash-detail button').trigger('click')
    await flushPromises()
    expect(mocks.restore).toHaveBeenCalledTimes(2)
    expect(mocks.success).toHaveBeenCalledOnce()
    expect(view.emitted('changed')).toHaveLength(1)
  })

  it('does not expose a restore action without a selected item or after the active list becomes empty', async () => {
    mocks.list.mockResolvedValue(emptyPage())
    wrapper = mount(AttachmentTrashView, { global: { stubs: { teleport: true, Modal: { props: ['show'], template: '<section v-if="show"><slot /></section>' } } } })
    await flushPromises()
    expect(wrapper.find('.trash-detail').exists()).toBe(false)
    expect(mocks.restore).not.toHaveBeenCalled()
  })
})
