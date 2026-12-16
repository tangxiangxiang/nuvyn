import { isManagedDiaryPath } from '../../../shared/diaryProtocol'
import type { PostSummary, TreeNode } from '../../lib/api'
import { isNoteItemHidden, noteParentPath } from '../../../shared/noteVisibility'
import { matchesTagQuery, type TagQuery } from '../../lib/tags'
import { scopeRootsFor, type ScopeKey } from '../../../shared/scopeProtocol'

/** The FileTree presentation projection, shared with scoped analysis exports. */
export function projectFileTree(options: {
  tree: readonly TreeNode[]
  posts: readonly PostSummary[]
  scope: ScopeKey | null
  query: TagQuery
  exactPathFilter?: string | null
}): TreeNode[] {
  const root = options.tree[0]
  if (!root || root.kind !== 'folder') return []
  let children = root.children
  if (options.scope) {
    const roots = scopeRootsFor(options.scope)
    children = children.filter((node) => roots.includes(node.path))
  }
  if (options.scope === 'diary') {
    const diaryRoot = children.find((node): node is Extract<TreeNode, { kind: 'folder' }> => (
      node.kind === 'folder' && node.path === 'diary'
    ))
    children = diaryRoot?.children ?? []
  }
  if (options.exactPathFilter) {
    const exactPath = options.exactPathFilter
    children = children
      .map((node) => filterByExactPath(node, exactPath))
      .filter((node): node is TreeNode => node !== null)
  }

  const { query } = options
  if (query.textTokens.length || query.includeAll.length || query.exclude.length || query.includeAny.length) {
    const postsByPath = new Map(options.posts.map((post) => [post.path, post]))
    const filterByQuery = (node: TreeNode): TreeNode | null => {
      if (node.kind === 'file') {
        const post = postsByPath.get(node.path)
        const doc = post
          ? {
              path: node.path, title: node.title, tags: post.tags,
              documentId: !post.hidden && !isNoteItemHidden(node) && !isManagedDiaryPath(node.path)
                ? post.documentId : undefined,
            }
          : { path: node.path, title: node.title, tags: [] as string[] }
        return matchesTagQuery(doc, query) ? node : null
      }
      const kids = node.children
        .map(filterByQuery)
        .filter((child): child is TreeNode => child !== null)
      return kids.length ? { ...node, children: kids } : null
    }
    children = children.map(filterByQuery).filter((node): node is TreeNode => node !== null)
  }
  return children
}

function filterByExactPath(node: TreeNode, exactPath: string): TreeNode | null {
  if (node.kind === 'file') return node.path === exactPath ? node : null
  const children = node.children
    .map((child) => filterByExactPath(child, exactPath))
    .filter((child): child is TreeNode => child !== null)
  return children.length ? { ...node, children } : null
}

/** Separate presentation from the complete tree used by lifecycle and export. */
export function projectNoteVisibility(tree: TreeNode[], revealed: ReadonlySet<string>): TreeNode[] {
  function visit(nodes: TreeNode[], parent: string): TreeNode[] {
    return nodes.filter(node => !isNoteItemHidden(node) || revealed.has(parent))
      .map(node => node.kind === 'folder' ? { ...node, children: visit(node.children, node.path) } : node)
  }
  return visit(tree, '')
}

export type NoteReadingTarget = Pick<Extract<TreeNode, { kind: 'file' }>, 'path' | 'title'>
export type NoteReadingNeighbors = { previous: NoteReadingTarget | null; next: NoteReadingTarget | null }

/** Read the same ordered children as FileTree, without its UI projections. */
export function getNoteReadingNeighbors(
  tree: readonly TreeNode[],
  path: string,
  hiddenPaths: ReadonlySet<string>,
): NoteReadingNeighbors {
  const unavailable = { previous: null, next: null }
  const root = tree[0]
  const parent = noteParentPath(path)
  if (!parent || root?.kind !== 'folder' || hiddenPaths.has(path)
    || !scopeRootsFor('note').some(root => path.startsWith(root + '/'))) return unavailable

  let folder = root
  for (const name of parent.split('/')) {
    const child = folder.children.find(node => node.kind === 'folder' && node.name === name)
    if (child?.kind !== 'folder') return unavailable
    folder = child
  }
  const visible = folder.children.filter((node): node is Extract<TreeNode, { kind: 'file' }> => (
    node.kind === 'file' && !hiddenPaths.has(node.path)
  ))
  const position = visible.findIndex(node => node.path === path)
  if (position < 0) return unavailable
  const target = (node: (typeof visible)[number] | undefined): NoteReadingTarget | null => node
    ? { path: node.path, title: node.title.trim() || node.name }
    : null
  return { previous: target(visible[position - 1]), next: target(visible[position + 1]) }
}
