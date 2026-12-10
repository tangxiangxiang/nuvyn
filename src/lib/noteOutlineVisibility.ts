export type NoteOutlineLevel = 2 | 3 | 4

export function visibleNoteOutlineHeadings<T extends { level: number }>(
  headings: readonly T[],
): (T & { level: NoteOutlineLevel })[] {
  return headings.filter((heading): heading is T & { level: NoteOutlineLevel } =>
    heading.level === 2 || heading.level === 3 || heading.level === 4,
  )
}
