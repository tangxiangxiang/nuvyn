import type { ProjectReference } from '../../../shared/projects'
import { naturalPathCompare } from '../../../shared/linkResolve'

export type ProjectNoteTreeNode =
  | { kind: 'folder'; path: string; name: string; count: number; children: ProjectNoteTreeNode[] }
  | { kind: 'note'; name: string; reference: ProjectReference }

type Directory = Extract<ProjectNoteTreeNode, { kind: 'folder' }>

/** Build only the ancestors of already verified project references. Paths are
 * presentation metadata; the leaf's stable reference remains the action key. */
export function buildProjectNoteTree(references: readonly ProjectReference[]): ProjectNoteTreeNode[] {
  const roots: ProjectNoteTreeNode[] = []
  const directories = new Map<string, Directory>()
  for (const reference of references) {
    if (reference.kind !== 'note') continue
    const parts = reference.notePath?.split('/') ?? []
    let children = roots
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join('/')
      let folder = directories.get(path)
      if (!folder) {
        folder = { kind: 'folder', path, name: parts[i]!, count: 0, children: [] }
        directories.set(path, folder)
        children.push(folder)
      }
      folder.count++
      children = folder.children
    }
    children.push({ kind: 'note', name: parts.at(-1) || reference.title, reference })
  }
  function sort(nodes: ProjectNoteTreeNode[]) {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
      return naturalPathCompare(a.name, b.name) || (a.kind === 'note' && b.kind === 'note'
        ? a.reference.id.localeCompare(b.reference.id) : 0)
    })
    for (const node of nodes) if (node.kind === 'folder') sort(node.children)
  }
  sort(roots)
  return roots
}
