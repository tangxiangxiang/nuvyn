// @vitest-environment jsdom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { NButton, NTree } from 'naive-ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { previewNoteBatch, type NoteBatchRequest, type TreeNode } from '../../../lib/api'
import NoteBatchDialog from '../NoteBatchDialog.vue'

vi.mock('../../../lib/api', () => ({ previewNoteBatch: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => vi.resetAllMocks())

const folder = (path: string, children: TreeNode[] = []): TreeNode => ({
  kind: 'folder', name: path.split('/').at(-1)!, path, children,
})
const content = [
  folder('inbox', [folder('inbox/source', [folder('inbox/source/child')])]),
  folder('literature', [folder('literature/target')]),
  folder('archive'),
  folder('diary'),
  folder('ledger'),
  folder('legacy'),
]
const move = {
  action: 'move', entries: [{ kind: 'folder', path: 'inbox/source' }],
} satisfies NoteBatchRequest

function mountPicker(tree: TreeNode[], request: NoteBatchRequest = move) {
  return mount(NoteBatchDialog, {
    props: { tree, request, dirtyPaths: [], submitting: false, failure: null },
    attachTo: document.body,
  })
}

describe('NoteBatchDialog move targets', () => {
  it.each(['wrapped', 'flat'])('only offers the three Note roots with eligible descendants (%s)', (shape) => {
    const wrapper = mountPicker(shape === 'wrapped' ? [folder('', content)] : content)
    const options = wrapper.getComponent(NTree).props('data') ?? []
    expect(options.map(node => node.key)).toEqual(['inbox', 'literature', 'archive'])
    expect(options[0]?.children).toEqual([])
    expect(options[1]?.children?.map(node => node.key)).toEqual(['literature/target'])
  })

  it('ignores a preset vault root and only previews an eligible destination', async () => {
    const wrapper = mountPicker([folder('', content)], { ...move, destination: '' })
    const tree = wrapper.getComponent(NTree)
    const check = wrapper.findAllComponents(NButton).find(button => button.props('type') === 'primary')!
    expect(tree.props('selectedKeys')).toEqual([])
    expect(check.props('disabled')).toBe(true)
    for (const invalid of ['', 'legacy', 'inbox/source/child']) {
      tree.vm.$emit('update:selected-keys', [invalid])
      await wrapper.vm.$nextTick()
      expect(check.props('disabled')).toBe(true)
    }
    expect(previewNoteBatch).not.toHaveBeenCalled()
    vi.mocked(previewNoteBatch).mockRejectedValueOnce(new Error('preview response'))
    tree.vm.$emit('update:selected-keys', ['literature/target'])
    await wrapper.vm.$nextTick()
    expect(check.props('disabled')).toBe(false)
    await check.trigger('click')
    await flushPromises()
    expect(previewNoteBatch).toHaveBeenCalledExactlyOnceWith({ ...move, destination: 'literature/target' })
  })
})
