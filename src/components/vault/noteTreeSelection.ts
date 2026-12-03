import type { NoteBatchEntry } from '../../../shared/noteBatchProtocol'

export const noteTreeSelectionKey = ({ kind, path }: NoteBatchEntry): string => `${kind}:${path}`

export function chooseNoteTreeEntries(
  selected: ReadonlySet<string>,
  keys: readonly string[],
  target: string,
  anchor: string | null,
  mode: 'toggle' | 'range',
): Set<string> {
  const targetIndex = keys.indexOf(target)
  if (targetIndex === -1) return new Set(selected)
  const anchorIndex = anchor === null ? -1 : keys.indexOf(anchor)
  if (mode === 'range' && anchorIndex !== -1) {
    return new Set(keys.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1))
  }
  const next = new Set(selected)
  if (next.has(target)) next.delete(target)
  else next.add(target)
  return next
}

export function restrictNoteTreeSelection(selected: ReadonlySet<string>, visible: readonly string[]): Set<string> {
  const allowed = new Set(visible)
  return new Set([...selected].filter(key => allowed.has(key)))
}
