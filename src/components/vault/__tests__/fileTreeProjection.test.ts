import { describe, expect, it } from 'vitest'
import type { PostSummary, TreeNode } from '../../../lib/api'
import { parseTagQuery } from '../../../lib/tags'
import { getHiddenNotePaths } from '../../../../shared/noteVisibility'
function managedDiaryPathsInProjection(nodes: readonly TreeNode[]): string[] {
  return nodes.flatMap(node => node.kind === 'folder' ? managedDiaryPathsInProjection(node.children) : /^diary\/\d{4}-\d{2}-\d{2}$/.test(node.path) ? [node.path] : [])
}
import { getNoteReadingNeighbors, projectFileTree } from '../fileTreeProjection'

const posts: PostSummary[] = [
  { path: 'diary/2026-09-01', title: 'Work reflection', tags: ['work'], summary: 'secret body', created: '', updated: '', size: 0, mtime: 0 },
  { path: 'diary/2026-09-02', title: 'Rest reflection', tags: ['rest'], created: '', updated: '', size: 0, mtime: 0 },
  { path: 'diary/2026-09-03', title: 'Work reflection', tags: ['work', 'stress'], created: '', updated: '', size: 0, mtime: 0 },
]
const tree: TreeNode[] = [{ kind: 'folder', path: '', name: 'content', children: [
  { kind: 'folder', path: 'diary', name: 'diary', children: [
    ...posts.map((post): TreeNode => ({ kind: 'file', name: post.path.slice(6), path: post.path, title: post.title, mtime: 0 })),
    { kind: 'file', name: '2026-09-04', path: 'diary/2026-09-04', title: 'Work reflection', mtime: 0 },
    { kind: 'folder', name: 'legacy', path: 'diary/legacy', children: [
      { kind: 'file', name: 'child', path: 'diary/legacy/child', title: 'Work reflection', mtime: 0 },
    ] },
  ] },
  { kind: 'folder', name: 'inbox', path: 'inbox', children: [
    { kind: 'file', name: 'note', path: 'inbox/note', title: 'Work reflection', mtime: 0 },
  ] },
] }]

function paths(nodes: readonly TreeNode[]): string[] {
  return nodes.flatMap((node) => node.kind === 'file' ? [node.path] : paths(node.children))
}

describe('shared FileTree projection', () => {
  it.each([
    ['2026-09', ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04']],
    ['work reflection', ['2026-09-01', '2026-09-03', '2026-09-04']],
    ['#work -#stress', ['2026-09-01']],
    ['#rest reflection', ['2026-09-02']],
    ['secret body', []],
    ['#missing', []],
    ['#', ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04']],
  ])('preserves query semantics and managed export scope for %s', (filter, dates) => {
    const result = projectFileTree({ tree, posts, scope: 'diary', query: parseTagQuery(filter) })
    expect(managedDiaryPathsInProjection(result)).toEqual(dates.map((date) => `diary/${date}`))
    expect(managedDiaryPathsInProjection(result)).toEqual(paths(result).filter((path) => /^diary\/2026-09-\d\d$/.test(path)))
    expect(result.some((node) => node.path === 'diary')).toBe(false)
  })

  it('retains typed includeAny semantics even though the current parser does not generate them', () => {
    const query = { ...parseTagQuery('-#stress'), includeAny: ['rest', 'work'] }
    const result = projectFileTree({ tree, posts, scope: 'diary', query })
    expect(managedDiaryPathsInProjection(result)).toEqual(['diary/2026-09-01', 'diary/2026-09-02'])
  })

  it('intersects exact path with the existing query, never broadening a missing match', () => {
    for (const filter of ['', '#work', '2026-09']) {
      const result = projectFileTree({ tree, posts, scope: 'diary', query: parseTagQuery(filter), exactPathFilter: 'diary/2026-09-03' })
      expect(paths(result)).toEqual(['diary/2026-09-03'])
      expect(managedDiaryPathsInProjection(result)).toEqual(paths(result))
    }
    expect(projectFileTree({ tree, posts, scope: 'diary', query: parseTagQuery('-#stress'), exactPathFilter: 'diary/2026-09-03' })).toEqual([])
    expect(projectFileTree({ tree, posts, scope: 'diary', query: parseTagQuery(''), exactPathFilter: 'diary/2026-09-30' })).toEqual([])
  })

  it('keeps Note scope behavior and does not export Diary from another workspace', () => {
    const result = projectFileTree({ tree, posts, scope: 'note', query: parseTagQuery('work') })
    expect(paths(result)).toEqual(['inbox/note'])
    expect(managedDiaryPathsInProjection(result)).toEqual([])
  })

  it('matches ordinary Note IDs without bypassing workspace, tags, or hidden discovery', () => {
    const id = '550e8400-e29b-41d4-a716-446655440000'
    const note: PostSummary = { ...posts[0]!, path: 'inbox/note', documentId: id }
    const metadata = [{ ...posts[0]!, documentId: id }, note]
    const query = parseTagQuery('  550E8400 #work  ')
    expect(paths(projectFileTree({ tree, posts: metadata, scope: 'note', query }))).toEqual([note.path])
    expect(projectFileTree({ tree, posts: metadata, scope: 'diary', query })).toEqual([])
    expect(projectFileTree({ tree, posts: [{ ...note, hidden: true }], scope: 'note', query })).toEqual([])
    expect(projectFileTree({ tree, posts: metadata, scope: 'note', query: parseTagQuery(`${id} -#work`) })).toEqual([])
  })

  it('keeps unmanaged Diary presentation but does not include it in an analysis export', () => {
    const result = projectFileTree({ tree, posts, scope: 'diary', query: parseTagQuery('legacy') })
    expect(paths(result)).toEqual(['diary/legacy/child'])
    expect(managedDiaryPathsInProjection(result)).toEqual([])
  })

  it('does not mutate the original tree, posts or query during projection', () => {
    const query = parseTagQuery('#work')
    const before = JSON.stringify({ tree, posts, query })
    projectFileTree({ tree, posts, scope: 'diary', query, exactPathFilter: 'diary/2026-09-01' })
    expect(JSON.stringify({ tree, posts, query })).toBe(before)
  })

  it('returns an empty projection for missing or non-folder implicit roots', () => {
    expect(projectFileTree({ tree: [], posts, scope: 'diary', query: parseTagQuery('') })).toEqual([])
    expect(projectFileTree({ tree: [{ kind: 'file', name: 'bad-root', path: 'diary/2026-09-01', title: '', mtime: 0 }], posts, scope: 'diary', query: parseTagQuery('') })).toEqual([])
  })
})

describe('Note reading neighbors', () => {
  const file = (path: string, title: string, hidden = false): TreeNode => ({
    kind: 'file', name: path.split('/').at(-1)!, path, title, mtime: 0, hidden,
  })
  const dir = (path: string, children: TreeNode[], hidden = false): TreeNode => ({
    kind: 'folder', name: path.split('/').at(-1)!, path, children, hidden,
  })
  const first = 'literature/book/ch1'
  const hidden = 'literature/book/ch2'
  const middle = 'literature/book/ch10'
  const last = 'literature/book/ch20'
  const secret = 'literature/book/inner/secret'
  const sibling = 'archive/solo'
  const documents = [file(first, 'Alpha'), file(hidden, 'Hidden', true), file(middle, ' Zebra '), file(last, '')]
  const fixture = (children = documents) => [dir('', [
    dir('literature', [dir('literature/book', [
      dir('literature/book/inner', [file(secret, 'Secret'), file('literature/book/inner/other', 'Other')], true),
      ...children,
    ])]),
    dir('archive', [file(sibling, 'Solo')]),
    dir('diary', [file('diary/old', 'Other workspace'), file('diary/other', 'Other workspace too')]),
  ])]
  function neighbors(path: string, nodes = fixture()) {
    return getNoteReadingNeighbors(nodes, path, getHiddenNotePaths(nodes))
  }

  it('uses the supplied FileTree order, skipping hidden files, with no wrapping', () => {
    expect(neighbors(middle)).toEqual({
      previous: { path: first, title: 'Alpha' }, next: { path: last, title: 'ch20' },
    })
    expect(neighbors(first)).toEqual({ previous: null, next: { path: middle, title: 'Zebra' } })
    expect(neighbors(last)).toEqual({ previous: { path: middle, title: 'Zebra' }, next: null })
  })

  it.each([hidden, secret, sibling, 'literature/book/missing', 'literature/missing/ch1', 'diary/old', ''])(
    'has no navigation for a hidden, isolated, unavailable or non-Note path: %s', path => {
      expect(neighbors(path)).toEqual({ previous: null, next: null })
    },
  )

  it('reflects the latest rename, insertion and removal without retaining old targets', () => {
    const c3 = file('literature/book/ch3', 'New')
    const renamed = file('literature/book/ch11', 'Renamed')
    expect(neighbors(first, fixture([documents[0]!, c3, renamed]))).toMatchObject({ next: { path: c3.path } })
    expect(neighbors(renamed.path, fixture([documents[0]!, c3, renamed]))).toMatchObject({ previous: { path: c3.path }, next: null })
    expect(neighbors(last, fixture([documents[0]!, c3, renamed]))).toEqual({ previous: null, next: null })
  })
})
