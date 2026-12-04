import { createWikiTargetResolver } from '../shared/linkResolve.js'
import { NOTE_IMAGE_UPLOAD_MAX_BYTES } from '../shared/noteImageProtocol.js'
import { sanitizeStaticNoteSvg } from '../shared/noteSvg.js'
import { analyzeMarkdownDependencies, type PortableMarkdownReference } from '../src/lib/markdownDependencies.js'
import { NoteBundleValidationError, NOTE_BUNDLE_LIMITS } from './noteBundleZip.js'
import { validateNoteBundleRaster } from './noteBundleRaster.js'
import type { readPortableBundle } from './noteBundleManifest.js'

type Bundle = Awaited<ReturnType<typeof readPortableBundle>>
type Content = Extract<PortableMarkdownReference, { relation: 'content' }>
type Navigation = Extract<PortableMarkdownReference, { relation: 'navigation' }>
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const logical = (path: string) => path.replace(/\.md$/iu, '')
const key = (path: string, kind: string) => JSON.stringify([path, kind])

function fail(code = 'invalid-bundle-dependencies'): never { throw new NoteBundleValidationError(code) }

async function validateInlineImage(target: string, signal: AbortSignal, budget: Bundle['rasterBudget']) {
  const match = /^data:(image\/(?:png|jpeg|gif|webp|avif|svg\+xml));base64,([A-Za-z0-9+/]*={0,2})$/u.exec(target)
  if (!match || match[2]!.length > 4 * Math.ceil(NOTE_IMAGE_UPLOAD_MAX_BYTES / 3)) fail('invalid-bundle-image')
  const bytes = Buffer.from(match[2]!, 'base64')
  if (bytes.length > NOTE_IMAGE_UPLOAD_MAX_BYTES || bytes.toString('base64') !== match[2]) fail('invalid-bundle-image')
  if (match[1] === 'image/svg+xml') {
    try { sanitizeStaticNoteSvg(bytes) } catch { fail('invalid-bundle-image') }
  } else await validateNoteBundleRaster(bytes, match[1]!, signal, budget)
}

/** Analyze only the root's effective dependency graph, entirely in memory.
 * No access to host files, the destination Vault, or the network. */
export async function analyzeNoteBundleGraph(bundle: Bundle, requestSignal: AbortSignal) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(NOTE_BUNDLE_LIMITS.verificationMs)])
  signal.throwIfAborted()
  const { roots, resources } = bundle
  const documents = new Map([...resources.values()].filter(resource => resource.raw !== undefined)
    .map(resource => [logical(resource.path.slice('vault/'.length)), resource.path]))
  const resolve = createWikiTargetResolver([...documents.keys()].sort())
  const used = new Set<string>(roots.map(root => key(root.path, 'document')))
  const content: Array<{ root: string; reference: Content; path: string }> = []
  const navigation: Array<{ root: string; reference: Navigation; path: string | null; ambiguous: boolean }> = []
  const budget = { ...bundle.rasterBudget }
  const seenInline = new Set<string>()
  let externalImages = 0
  let references = 0
  async function analyze(entry: Bundle['roots'][number]) {
    const report = await analyzeMarkdownDependencies(entry.raw!, logical(entry.path), {
      async read({ kind, path }) {
        signal.throwIfAborted()
        const resource = resources.get(path)
        if (!resource?.kinds.has(kind) || kind === 'image') fail()
        const content = kind === 'snippet' ? utf8.decode(resource.bytes) : resource.raw
        if (content === undefined) fail()
        return { kind, path, content }
      },
    }, signal, { portable: true })
    if (report.resourceIssues.length || report.unmapped || report.unsupportedHtml) fail()
    for (const ref of report.portableReferences ?? []) {
      if (bundle.project && ++references > NOTE_BUNDLE_LIMITS.projectReferences) fail('resource-limit')
      signal.throwIfAborted()
      if (resources.get(ref.source.path + '.md')?.raw === undefined) fail()
      if (ref.relation === 'external') {
        if (ref.kind === 'image') externalImages += 1
        continue
      }
      if (ref.relation === 'inline') {
        if (ref.kind !== 'image') fail()
        if (!seenInline.has(ref.target)) {
          await validateInlineImage(ref.target, signal, budget)
          seenInline.add(ref.target)
        }
        continue
      }
      if (ref.relation === 'navigation') {
        const source = ref.source.path.slice('vault/'.length)
        const match = ref.kind === 'anchor' ? { target: source, ambiguous: false } : resolve(ref.target, source)
        navigation.push({ root: entry.path, reference: ref, path: match.target ? documents.get(match.target) ?? null : null, ambiguous: match.ambiguous })
        continue
      }
      if (ref.relation !== 'content' || ref.kind === 'board') fail()
      const resource = resources.get(ref.target)
      const kind = ref.kind === 'attachment' || ref.kind === 'image'
        ? (resource?.kinds.has('board') ? 'board' : 'image') : ref.kind
      if (!resource?.kinds.has(kind)) fail()
      if ((ref.kind === 'image' || ref.kind === 'attachment') && ref.authoredTarget.startsWith('/')) fail()
      used.add(key(resource.path, kind))
      content.push({ root: entry.path, reference: ref, path: resource.path })
    }
  }
  for (const entry of roots) await analyze(entry)
  for (const resource of resources.values()) {
    for (const kind of resource.kinds) {
      if (used.has(key(resource.path, kind))) continue
      // Physical project membership alone cannot grant a Markdown file the
      // dependency-only role. At least one validated root must reach it.
      if ((kind === 'include' && !resource.kinds.has('document'))
        || !bundle.project?.directories.includes(resource.path.slice(0, resource.path.lastIndexOf('/')))) {
        fail('unreferenced-bundle-resource')
      }
    }
  }
  return { content, navigation, externalImages }
}
