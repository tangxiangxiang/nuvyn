import { createHash } from 'node:crypto'
import { NOTE_BUNDLE_LIMITS } from '../shared/noteBundleLimits.js'
import { analyzeDirectMarkdownReferences } from '../shared/markdown/markdownDependencies.js'

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const pattern = new RegExp('^([mi]):(' + uuid + '):([1-9][0-9]?)(?::([0-9a-f]{64}))?$', 'u')

export type NoteBundleOrigin =
  | { group: string; depth: number; role: 'member' }
  | { group: string; depth: number; role: 'include'; revision: string }

export function parseNoteBundleOrigin(value: unknown): NoteBundleOrigin | undefined {
  if (typeof value !== 'string') return undefined
  const parsed = pattern.exec(value)
  if (!parsed) return undefined
  const [, kind, group, segments, revision] = parsed
  const depth = Number(segments)
  if (depth > NOTE_BUNDLE_LIMITS.depth || (kind === 'i') !== !!revision) return undefined
  return kind === 'm' ? { group: group!, depth, role: 'member' }
    : { group: group!, depth, role: 'include', revision: revision! }
}

/** Relative depth reconnects the stable row to its current project root.
 * A whole-project move can change the prefix; a lone move to another
 * root cannot use the original project's membership for validation. */
export function noteBundleOriginRoot(origin: NoteBundleOrigin, logicalPath: string): string | undefined {
  const segments = logicalPath.split('/')
  if (segments.length <= origin.depth) return undefined
  return segments.slice(0, -origin.depth).join('/')
}

/** Proof of the restored content/property revision, never the Note's identity.
 * Rebase only parser-proven project-local rooted address prefixes, so normal
 * project relocation may change the absolute prefix without requiring a
 * second metadata write integrated with every filesystem recovery protocol.
 * Target suffixes, selectors, anchors, aliases and user prose remain exact. */
export function noteBundleDependencyRevision(
  raw: string, metadata: { title: string; summary: string; tags: readonly string[] },
  projectRoot: string, logicalPath: string,
): string {
  const prefixes = ['@/' + projectRoot + '/', '/vault/' + projectRoot + '/']
  const spans = new Map<number, { prefix: string; length: number }>()
  if (prefixes.some(prefix => raw.includes(prefix))) {
    for (const { rewrite } of analyzeDirectMarkdownReferences(raw, logicalPath, { portable: true }).references) {
      if (!rewrite) continue
      const prefix = prefixes.find(value => rewrite.expectedText.startsWith(value))
      if (!prefix || raw.slice(rewrite.startOffset, rewrite.endOffset) !== rewrite.expectedText) continue
      spans.set(rewrite.startOffset, { prefix, length: prefix.length })
    }
  }
  const hash = createHash('sha256').update(JSON.stringify([metadata.title, metadata.summary, metadata.tags])).update('\0')
  let offset = 0
  for (const [start, span] of [...spans].sort(([left], [right]) => left - right)) {
    if (start < offset) continue // a shared definition can own a duplicate range
    hash.update(raw.slice(offset, start)).update(span.prefix.startsWith('@/') ? '@/\0/' : '/vault/\0/')
    offset = start + span.length
  }
  return hash.update(raw.slice(offset)).digest('hex')
}
