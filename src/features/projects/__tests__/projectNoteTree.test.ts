import { describe, expect, it } from 'vitest'
import type { ProjectReference } from '../../../../shared/projects'
import { buildProjectNoteTree, type ProjectNoteTreeNode } from '../projectNoteTree'

const note = (id: string, notePath: string, title = id): ProjectReference => ({ kind: 'note', id, title, notePath })
const summary = (nodes: ProjectNoteTreeNode[]): unknown[] => nodes.map(node => node.kind === 'folder'
  ? { folder: node.path, count: node.count, children: summary(node.children) }
  : { note: node.reference.id, title: node.reference.title })

describe('project Note projection tree', () => {
  it('uses only linked notes and their ancestors, sorting folders and original filenames naturally', () => {
    const references: ProjectReference[] = [
      note('chapter10', 'work/Java/ch10', 'A title'),
      note('flat', 'root', 'Root note'),
      note('chapter2', 'work/Java/ch2', 'Z title'),
      note('other2', 'work/ch2'),
      note('same-name', 'another/Java/ch2'),
      { kind: 'board', id: 'board', title: 'Ignore' },
    ]
    expect(summary(buildProjectNoteTree(references))).toEqual([
      { folder: 'another', count: 1, children: [
        { folder: 'another/Java', count: 1, children: [{ note: 'same-name', title: 'same-name' }] },
      ] },
      { folder: 'work', count: 3, children: [
        { folder: 'work/Java', count: 2, children: [
          { note: 'chapter2', title: 'Z title' }, { note: 'chapter10', title: 'A title' },
        ] },
        { note: 'other2', title: 'other2' },
      ] },
      { note: 'flat', title: 'Root note' },
    ])
    expect(references[0]?.id).toBe('chapter10')
  })

  it('recomputes ancestors when a stable identity moves and removes emptied folders on unlink', () => {
    const first = note('a', 'old/inner/a', 'Before')
    expect(summary(buildProjectNoteTree([first]))).toEqual([
      { folder: 'old', count: 1, children: [{ folder: 'old/inner', count: 1, children: [{ note: 'a', title: 'Before' }] }] },
    ])
    expect(summary(buildProjectNoteTree([{ ...first, notePath: 'new/a', title: 'After' }]))).toEqual([
      { folder: 'new', count: 1, children: [{ note: 'a', title: 'After' }] },
    ])
    expect(buildProjectNoteTree([])).toEqual([])
  })
})
