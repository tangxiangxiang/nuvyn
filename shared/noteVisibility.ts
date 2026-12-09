import { canModify } from './archiveProtocol.js'
import type { TreeNode } from './noteApiProtocol.js'
import { scopeRootsFor } from './scopeProtocol.js'

export function canHideNoteItem(path: string): boolean {
  return canModify(path) && scopeRootsFor('note').some(root => path.startsWith(root + '/'))
}

export function isNoteItemHidden(node: { path: string; hidden?: boolean }): boolean {
  return node.hidden === true && canHideNoteItem(node.path)
}

export function noteParentPath(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

/** Input is parent-first. A file sharing its path with a folder is not
 * its descendant; only the actual parent directory contributes inheritance. */
export function createEffectiveNoteVisibility() {
  const hiddenFolders = new Set<string>()
  return (node: { kind: TreeNode['kind']; path: string; hidden?: boolean }) => {
    const hidden = isNoteItemHidden(node) || hiddenFolders.has(noteParentPath(node.path))
    if (node.kind === 'folder' && hidden) hiddenFolders.add(node.path)
    return hidden
  }
}

export function getHiddenNotePaths(tree: readonly TreeNode[]): Set<string> {
  const paths = new Set<string>()
  const isEffectivelyHidden = createEffectiveNoteVisibility()
  function walk(nodes: readonly TreeNode[]) {
    for (const node of nodes) {
      const hidden = isEffectivelyHidden(node)
      if (node.kind === 'folder') walk(node.children)
      else if (hidden) paths.add(node.path)
    }
  }
  walk(tree)
  return paths
}
