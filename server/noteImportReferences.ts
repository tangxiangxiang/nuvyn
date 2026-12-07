import path from 'node:path'
import { createWikiTargetResolver } from '../shared/linkResolve.js'
import { NOTE_IMPORT_LIMITS, noteImportFilenameIssue, type NoteImportWarning } from '../shared/noteImportProtocol.js'
import { analyzeDirectMarkdownReferences, type MarkdownRewriteRange } from '../shared/markdown/markdownDependencies.js'
import type { PlannedNoteImport } from './noteImportPlan.js'

function originalName(href: string, extensionOptional: boolean): { path: string; anchor?: string } | null {
  const hash = href.indexOf('#')
  let name = (hash === -1 ? href : href.slice(0, hash)).replace(/^\.\//u, '')
  // Percent escapes are URI syntax for Markdown destinations, but a WikiLink
  // already contains the authored filename literally.
  if (!extensionOptional) {
    try { name = decodeURIComponent(name) } catch { return null }
  }
  if (extensionOptional && !/\.md$/iu.test(name)) name += '.md'
  if (noteImportFilenameIssue(name)) return null
  return { path: name, ...(hash === -1 ? {} : { anchor: href.slice(hash + 1) }) }
}

/** Rewrite only unambiguous sibling files actually present in the selection. */
export function rewriteImportedReferences(drafts: readonly PlannedNoteImport[]): void {
  const byName = new Map<string, PlannedNoteImport[]>()
  for (const item of drafts) {
    if (item.entry.issue) continue
    const key = item.entry.name.normalize('NFC').toLowerCase()
    const group = byName.get(key) ?? []
    group.push(item)
    byName.set(key, group)
  }
  const resolve = createWikiTargetResolver(drafts.flatMap(item => item.entry.path ?? []))
  for (const item of drafts) {
    const source = item.entry.path
    if (source === null) continue
    const warnings = new Set<NoteImportWarning>(item.entry.warnings)
    const inspect = (raw: string) => analyzeDirectMarkdownReferences(raw, source, {
      importedName: href => originalName(href, false),
    })
    const { references, unmapped } = inspect(item.raw)
    if (unmapped) warnings.add('unmapped-reference')
    const edits = new Map<number, MarkdownRewriteRange & { replacement: string }>()
    const expected = new Map<number, string>()
    for (const [index, ref] of references.entries()) {
      if (ref.relation === 'content') {
        warnings.add('local-resources')
        continue
      }
      if (ref.kind === 'anchor') continue
      const name = originalName(ref.authoredTarget, ref.kind === 'wiki')
      if (!name) {
        if (/^\.\.?\//u.test(ref.authoredTarget) || ref.authoredTarget.includes('/')) warnings.add('unmapped-reference')
        continue
      }
      const candidates = byName.get(name.path.normalize('NFC').toLowerCase())
      if (!candidates?.length) {
        if (ref.kind === 'link' && ref.authoredTarget.startsWith('./')) warnings.add('unmapped-reference')
        continue
      }
      if (candidates.length > 1) {
        warnings.add('ambiguous-reference')
        continue
      }
      const target = candidates[0]!.entry.path
      if (target === null) {
        warnings.add('skipped-reference')
        continue
      }
      if (resolve(ref.target, source).target === target) continue
      const range = ref.rewrite
      if (!range || item.raw.slice(range.startOffset, range.endOffset) !== range.expectedText) {
        warnings.add('unmapped-reference')
        continue
      }
      const replacement = ref.kind === 'wiki'
        ? '@/' + target + (/\.md$/iu.test(ref.authoredTarget) ? '.md' : '')
        : './' + path.posix.basename(target) + '.md'
      const prior = edits.get(range.startOffset)
      if (prior && (prior.endOffset !== range.endOffset || prior.replacement !== replacement)) {
        warnings.add('unmapped-reference')
        continue
      }
      edits.set(range.startOffset, { ...range, replacement })
      expected.set(index, target)
    }
    if (edits.size) {
      let rewritten = item.raw
      let boundary = item.raw.length
      for (const edit of [...edits.values()].sort((a, b) => b.startOffset - a.startOffset)) {
        if (edit.endOffset > boundary) break
        rewritten = rewritten.slice(0, edit.startOffset) + edit.replacement + rewritten.slice(edit.endOffset)
        boundary = edit.startOffset
      }
      const after = inspect(rewritten).references
      if (Buffer.byteLength(rewritten) <= NOTE_IMPORT_LIMITS.fileBytes
        && after.length === references.length && after.every((ref, index) => {
        const before = references[index]!
        if (ref.kind !== before.kind || ref.relation !== before.relation) return false
        const target = expected.get(index)
        if (target === undefined) return ref.authoredTarget === before.authoredTarget
        return ref.relation === 'navigation' && before.relation === 'navigation'
          && ref.anchor === before.anchor && resolve(ref.target, source).target === target
      })) {
        item.raw = rewritten
      } else {
        warnings.add('unmapped-reference')
      }
    }
    item.entry.warnings = [...warnings]
  }
}
