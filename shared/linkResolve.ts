// Isomorphic Obsidian-style wiki link resolution. Used by the server and the
// client. Keep this file Node-free: no `node:*` imports, no `fs`.
//
// The resolution algorithm matches Obsidian's behavior:
//   1. Same-dir: if the source is `notes/a` and the ref is `b`, try `notes/b`
//   2. Root: if 1 misses, try `b` as a top-level path
//   3. Recursive basename match: case-insensitive basename against any
//      known path (returns the first hit)
//
// A `ref` may include a trailing `.md` — it is stripped before matching.
// Any ref that smells like an escape attempt (`..`, `\\`, leading `/`) is
// rejected outright; the resolver only ever returns paths from `allPaths`, so
// it cannot leak anything outside the vault.

/** Returns the directory containing `p`, or '' for a top-level path. */
export function dirname(p: string): string {
  const idx = p.lastIndexOf('/')
  return idx === -1 ? '' : p.slice(0, idx)
}

/** Returns the basename (last path segment) of `p`. */
export function basename(p: string): string {
  const idx = p.lastIndexOf('/')
  return idx === -1 ? p : p.slice(idx + 1)
}

const naturalPathCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The order a cold Note index uses when loading the Vault. */
export function naturalPathCompare(a: string, b: string): number {
  return naturalPathCollator.compare(a, b)
}

export interface WikiTargetMatch {
  target: string | null
  /** Multiple basename candidates only matter when the preferred paths missed. */
  ambiguous: boolean
}

export interface WikiTargetDetails extends WikiTargetMatch {
  /** Ordered candidates at the selected resolution priority, not lower-priority matches. */
  readonly candidates: readonly string[]
  priority: 'explicit' | 'same-directory' | 'root' | 'basename' | 'missing'
}

type Lookup = {
  has(path: string): boolean
  byBasename(name: string): readonly string[]
}

/** Preserve reader order when building a lookup for a batch of references. */
export function createWikiTargetResolver(allPaths: readonly string[]) {
  const resolve = createWikiTargetDetailsResolver(allPaths)
  return (ref: string, sourcePath: string): WikiTargetMatch => {
    const { target, ambiguous } = resolve(ref, sourcePath)
    return { target, ambiguous }
  }
}

export function createWikiTargetDetailsResolver(allPaths: readonly string[]) {
  const paths = new Set(allPaths)
  const basenames = new Map<string, string[]>()
  for (const candidate of paths) {
    const key = basename(candidate).toLowerCase()
    const matches = basenames.get(key)
    if (matches) matches.push(candidate)
    else basenames.set(key, [candidate])
  }
  const lookup: Lookup = { has: path => paths.has(path), byBasename: name => basenames.get(name) ?? [] }
  return (ref: string, sourcePath: string): WikiTargetDetails => matchWikiTarget(ref, sourcePath, lookup)
}

/** Resolve against the same priorities used by the bulk resolver. */
export function resolveWikiTarget(ref: string, sourcePath: string, allPaths: string[]): string | null {
  return matchWikiTarget(ref, sourcePath, {
    has: path => allPaths.includes(path),
    byBasename: name => {
      const first = allPaths.find(path => basename(path).toLowerCase() === name)
      return first ? [first] : []
    },
  }).target
}

const missing: WikiTargetDetails = { target: null, ambiguous: false, candidates: [], priority: 'missing' }

function unique(target: string, priority: WikiTargetDetails['priority']): WikiTargetDetails {
  return { target, ambiguous: false, candidates: [target], priority }
}

function matchWikiTarget(ref: string, sourcePath: string, lookup: Lookup): WikiTargetDetails {
  if (!ref) return missing
  // Resource-aware Markdown may use source-relative references. Normalize them
  // in the logical vault namespace before the ordinary Nuvyn lookup; no raw
  // traversal syntax is ever passed to a filesystem helper.
  if (/^(?:\.\/|\.\.\/|@\/)/u.test(ref)) {
    if (ref.includes('\\') || ref.startsWith('/')) return missing
    const sourceBare = sourcePath.replace(/\.md$/iu, '')
    const base = ref.startsWith('@/')
      ? []
      : dirname(sourceBare).split('/').filter(Boolean)
    const raw = ref.startsWith('@/') ? ref.slice(2) : ref
    const segments = [...base]
    for (const segment of raw.split('/')) {
      if (!segment || segment === '.') continue
      if (segment === '..') {
        if (segments.length === 0) return missing
        segments.pop()
        continue
      }
      if (!/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/iu.test(segment)) return missing
      segments.push(segment)
    }
    const relative = segments.join('/').replace(/\.md$/iu, '')
    return relative && lookup.has(relative) ? unique(relative, 'explicit') : missing
  }

  // Reject anything else that smells like an escape attempt or non-vault syntax.
  if (ref.includes('..') || ref.includes('\\') || ref.startsWith('/')) return missing

  // Strip a trailing .md (case-insensitive) before matching.
  const stripped = ref.replace(/\.md$/i, '')
  if (!stripped) return missing

  const sourceDir = dirname(sourcePath)
  const refBasename = basename(stripped)
  // Each segment of the candidate paths must look like a kebab slug; the
  // ref's basename goes through this same gate so we don't try to resolve
  // a ref like `[[#anchor]]` (empty basename) or `[[foo/bar]]` whose
  // embedded `/` would make the basename a path rather than a name.
  if (!isKebabSegment(refBasename)) return missing

  // 1. Same-dir: try `<sourceDir>/<ref>` first.
  const sameDir = sourceDir ? `${sourceDir}/${stripped}` : stripped
  if (lookup.has(sameDir)) return unique(sameDir, 'same-directory')

  // 2. Root: only relevant when the source is in a sub-folder.
  if (sourceDir !== '' && lookup.has(stripped)) return unique(stripped, 'root')

  // 3. Recursive basename match (case-insensitive on basename only).
  //    Exact-dir candidates are preferred by checking `sameDir` first
  //    above; here we just take the first basename match.
  const candidates = lookup.byBasename(refBasename.toLowerCase())
  return candidates.length
    ? { target: candidates[0]!, ambiguous: candidates.length > 1, candidates, priority: 'basename' }
    : missing
}

// Lowercase kebab slug, same shape as the server's SEGMENT_RE. Inlined
// here to keep the resolver self-contained and isomorphic.
function isKebabSegment(s: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s)
}
