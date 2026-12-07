// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import FileTree from '../FileTree.vue'
import type { TreeNode } from '../../../lib/api'
import * as api from '../../../lib/api'
import { installDialogMocks, resetDialogMocks } from '../../../__test-helpers__/dialogs'
import { useI18n } from '../../../composables/useI18n'

installDialogMocks()

const toastSpy = {
  info: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}

vi.mock('../../../composables/useToast', () => ({
  useToast: () => toastSpy,
}))

const TREE: TreeNode[] = [
  {
    kind: 'folder', name: 'content', path: '', children: [
      {
        kind: 'folder', name: 'inbox', path: 'inbox', children: [
          { kind: 'file', name: 'foo', path: 'inbox/foo', title: 'Foo', mtime: 0 },
          {
            kind: 'folder', name: 'draft', path: 'inbox/draft', children: [
              { kind: 'file', name: 'draft-foo', path: 'inbox/draft/draft-foo', title: 'Draft Foo', mtime: 0 },
            ],
          },
        ],
      },
      { kind: 'folder', name: 'literature', path: 'literature', children: [] },
      { kind: 'folder', name: 'archive', path: 'archive', children: [
        { kind: 'file', name: 'already-there', path: 'archive/already-there', title: 'Already there', mtime: 0 },
      ] },
    ],
  },
]

async function dropOnArchive(wrapper: VueWrapper, source: string) {
  await wrapper.get('[data-tree-key="folder:archive"]').trigger('drop', {
    dataTransfer: {
      getData: (key: string) => key === 'text/x-nuvyn-path' ? source
        : key === 'text/x-nuvyn-kind' ? 'file' : '',
    },
  })
  await flushPromises()
}

describe('FileTree moves to Archive', () => {
  beforeEach(() => {
    useI18n().setLocale('zh')
    localStorage.clear()
    vi.restoreAllMocks()
    resetDialogMocks()
    toastSpy.info.mockClear()
    toastSpy.success.mockClear()
    toastSpy.error.mockClear()
    document.querySelectorAll('.tree-context-menu').forEach((el) => el.remove())
  })

  it('moves an inbox file to archive/<name> via patchPost and refreshes the tree', async () => {
    const patchSpy = vi.spyOn(api, 'patchPost').mockResolvedValue({
      path: 'archive/foo', title: 'foo', created: '', updated: '', tags: [], size: 0, mtime: 0,
    })

    const w = mount(FileTree, { props: { tree: TREE, currentPath: null } })
    await dropOnArchive(w, 'inbox/foo')

    expect(patchSpy).toHaveBeenCalledWith('inbox/foo', { targetPath: 'archive/foo' })
    expect(w.emitted('refresh')).toBeTruthy()
    // currentPath is null in this case, so no select emit.
    expect(w.emitted('select')).toBeFalsy()
    w.unmount()
  })

  it('emits select(targetPath) when currentPath equals the archived file', async () => {
    vi.spyOn(api, 'patchPost').mockResolvedValue({
      path: 'archive/foo', title: 'foo', created: '', updated: '', tags: [], size: 0, mtime: 0,
    })

    const w = mount(FileTree, { props: { tree: TREE, currentPath: 'inbox/foo' } })
    await dropOnArchive(w, 'inbox/foo')

    expect(w.emitted('refresh')).toBeTruthy()
    expect(w.emitted('select')!.at(-1)).toEqual(['archive/foo'])
    w.unmount()
  })

  it('emits select(final path) when the server auto-suffixes a archive collision', async () => {
    vi.spyOn(api, 'patchPost').mockResolvedValue({
      path: 'archive/foo-2', title: 'foo-2', created: '', updated: '', tags: [], size: 0, mtime: 0,
    })

    const w = mount(FileTree, { props: { tree: TREE, currentPath: 'inbox/foo' } })
    await dropOnArchive(w, 'inbox/foo')

    expect(w.emitted('select')!.at(-1)).toEqual(['archive/foo-2'])
    w.unmount()
  })

  it('archives an inbox/draft file to archive/<name>', async () => {
    const patchSpy = vi.spyOn(api, 'patchPost').mockResolvedValue({
      path: 'archive/draft-foo', title: 'draft-foo', created: '', updated: '', tags: [], size: 0, mtime: 0,
    })

    const w = mount(FileTree, { props: { tree: TREE, currentPath: 'inbox/draft/draft-foo' } })
    await dropOnArchive(w, 'inbox/draft/draft-foo')

    expect(patchSpy).toHaveBeenCalledWith('inbox/draft/draft-foo', { targetPath: 'archive/draft-foo' })
    expect(w.emitted('select')!.at(-1)).toEqual(['archive/draft-foo'])
    w.unmount()
  })

  it('does not emit select when currentPath differs from the archived file', async () => {
    vi.spyOn(api, 'patchPost').mockResolvedValue({
      path: 'archive/foo', title: 'foo', created: '', updated: '', tags: [], size: 0, mtime: 0,
    })

    const w = mount(FileTree, { props: { tree: TREE, currentPath: 'inbox/other' } })
    await dropOnArchive(w, 'inbox/foo')

    expect(w.emitted('refresh')).toBeTruthy()
    expect(w.emitted('select')).toBeFalsy()
    w.unmount()
  })

  it('surfaces a failed move as a toast.error', async () => {
    vi.spyOn(api, 'patchPost').mockRejectedValue(new Error('boom'))

    const w = mount(FileTree, { props: { tree: TREE, currentPath: null } })
    await dropOnArchive(w, 'inbox/foo')

    expect(toastSpy.error).toHaveBeenCalledWith('移动失败：boom')
    expect(toastSpy.success).not.toHaveBeenCalled()
    w.unmount()
  })

  it('does not call patchPost when the source path is already in archive (defensive)', async () => {
    // Dropping onto the current parent must not send a PATCH.
    const patchSpy = vi.spyOn(api, 'patchPost').mockResolvedValue({
      path: 'archive/foo', title: 'foo', created: '', updated: '', tags: [], size: 0, mtime: 0,
    })
    const w = mount(FileTree, { props: { tree: TREE, currentPath: null } })
    await dropOnArchive(w, 'archive/already-there')

    expect(patchSpy).not.toHaveBeenCalled()
    expect(toastSpy.success).not.toHaveBeenCalled()
    w.unmount()
  })

  it('offers ordinary move and omits the one-click archive action', async () => {
    const patchSpy = vi.spyOn(api, 'patchPost').mockResolvedValue({
      path: 'archive/foo', title: 'foo', created: '', updated: '', tags: [], size: 0, mtime: 0,
    })

    const w = mount(FileTree, { props: { tree: TREE, currentPath: null }, attachTo: document.body })
    await w.vm.$nextTick()
    const inbox = w.findAll('li.tree-row').find((r: any) => r.find('.row-name')?.text() === 'inbox')!
    await inbox.find('.chevron').trigger('click')
    await w.vm.$nextTick()
    const fooRow = w.findAll('li.tree-row').find((r: any) => r.find('.row-name')?.text() === 'foo')!
    await fooRow.trigger('contextmenu', { clientX: 100, clientY: 100 })
    await w.vm.$nextTick()
    await flushPromises()

    const menu = document.querySelector('.tree-context-menu')!
    expect(menu).not.toBeNull()
    expect(menu.textContent).not.toContain('归档')
    expect(menu.textContent).toContain('移动文档')
    expect(patchSpy).not.toHaveBeenCalled()
    w.unmount()
  })
})
