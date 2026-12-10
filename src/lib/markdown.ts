import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import DOMPurify from 'dompurify'
import {
  EXTERNAL_LINK_PROVENANCE_ATTR,
  type Resolver as WikiResolver,
  type WikiLinkEnv,
} from '../../shared/markdown/wikiLinks'
import { BADGE_PROVENANCE_ATTR } from '../../shared/markdown/markdownBadges'
import { createNoteMarkdownParser } from '../../shared/markdown/noteMarkdownParser'
import {
  highlightShikiFence,
  prepareShikiLanguages,
  syncGeneratedShikiStylesheet,
} from './shiki'
import { parseFenceMeta, type FenceMeta } from '../../shared/markdown/fenceMeta'
import { parseBoardReference } from '../../shared/markdown/boardReferences'
import { parseDoc } from '../../shared/markdown/frontmatter'
import { authenticatedMarkdownResourceResolver } from './authenticatedMarkdownResourceResolver'
import {
  expandMarkdownResources,
  markdownResourceImageUrl,
  type MarkdownResourceResolver,
} from '../../shared/markdown/markdownResources'

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/* Markdown documents intentionally support semantic HTML, but the rendered
   result is inserted with Vue's v-html. Keep this allowlist tight enough for
   the Markdown renderer's output and existing HTML use cases, then let
   DOMPurify enforce it on the final HTML string. */
const MARKDOWN_SANITIZE_CONFIG = {
  ALLOWED_TAGS: [
    'a',
    'abbr',
    'b',
    'blockquote',
    'br',
    'button',
    'caption',
    'code',
    'col',
    'colgroup',
    'dd',
    'del',
    'details',
    'div',
    'dl',
    'dt',
    'em',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'hr',
    'i',
    'img',
    'input',
    'kbd',
    'label',
    'li',
    'mark',
    'nav',
    'ol',
    'p',
    'pre',
    'q',
    's',
    'samp',
    'section',
    'small',
    'span',
    'strong',
    'sub',
    'summary',
    'sup',
    'table',
    'tbody',
    'td',
    'tfoot',
    'th',
    'thead',
    'tr',
    'u',
    'ul',
  ],
  ALLOWED_ATTR: [
    'alt',
    'aria-label',
    'aria-hidden',
    'aria-controls',
    'aria-labelledby',
    'aria-selected',
    'checked',
    'class',
    'colspan',
    'data-anchor',
    'data-content',
    'data-language',
    'data-missing',
    'data-target',
    'disabled',
    'height',
    'href',
    'id',
    'loading',
    'open',
    'rel',
    'role',
    'rowspan',
    'src',
    'target',
    'title',
    'tabindex',
    'type',
    'width',
  ],
  // The hook below narrows this back down to the five data-* attributes
  // used by Nuvyn; DOMPurify needs this enabled before the hook can inspect
  // and retain those explicitly supported attributes.
  ALLOW_DATA_ATTR: true,
  FORBID_ATTR: ['style'],
  FORBID_TAGS: ['base', 'embed', 'form', 'iframe', 'link', 'math', 'meta', 'object', 'script', 'style', 'svg'],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|#|\/(?!\/)|\.{1,2}\/|[a-z0-9][a-z0-9+.-]*(?:[\/?#]|$))/i,
}

const ALLOWED_MARKDOWN_DATA_ATTRS = new Set([
  'data-anchor',
  'data-content',
  'data-language',
  'data-missing',
  'data-target',
])

export type MarkdownSanitizer = (html: string) => string

export interface MarkdownSanitizerProvenance {
  externalLink?: string
  flex?: string
  badge?: string
}

function createSecureOpaqueToken(): string {
  const secureCrypto = globalThis.crypto
  if (typeof secureCrypto?.randomUUID === 'function') return secureCrypto.randomUUID()
  if (typeof secureCrypto?.getRandomValues === 'function') {
    const bytes = secureCrypto.getRandomValues(new Uint8Array(16))
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  throw new Error('Secure randomness is required for Markdown provenance')
}

function createExternalLinkProvenance(): string {
  return createSecureOpaqueToken()
}

function createFlexRenderProvenance(): string {
  return createSecureOpaqueToken()
}

function createCodeGroupRenderScope(): string {
  return createSecureOpaqueToken()
}

function isGeneratedExternalAnchor(node: Element, provenanceToken: string): boolean {
  return typeof node?.tagName === 'string'
    && typeof node.getAttribute === 'function'
    && node.tagName.toLowerCase() === 'a'
    && node.getAttribute(EXTERNAL_LINK_PROVENANCE_ATTR) === provenanceToken
    && /^https?:/i.test(node.getAttribute('href') ?? '')
    && node.getAttribute('target') === '_blank'
}

export function createMarkdownSanitizer(
  provenance?: string | MarkdownSanitizerProvenance,
): MarkdownSanitizer {
  // DOMPurify's ESM default export is a factory when the module is evaluated
  // without a DOM (for example, before Vitest installs jsdom). Creating the
  // instance lazily keeps the same code safe in the browser and test runtime.
  const purifier = DOMPurify(typeof window === 'undefined' ? undefined : window)
  let trustedGeneratedAnchors = new WeakSet<Element>()
  let trustedBadgeElements = new WeakSet<Element>()
  let trustedFlexElements = new WeakSet<Element>()
  const externalLinkProvenance = typeof provenance === 'string' ? provenance : provenance?.externalLink
  const flexProvenance = typeof provenance === 'string' ? undefined : provenance?.flex

  const badgeProvenance = typeof provenance === 'string' ? undefined : provenance?.badge

  purifier.addHook('beforeSanitizeAttributes', (node) => {
    if (badgeProvenance && node.nodeName === 'SPAN'
      && node.getAttribute(BADGE_PROVENANCE_ATTR) === badgeProvenance) {
      trustedBadgeElements.add(node)
    }
    if (
      flexProvenance
      && typeof (node as Element).tagName === 'string'
      && node.tagName.toLowerCase() === 'div'
      && node.getAttribute('data-nuvyn-flex-provenance') === flexProvenance
      && (node.classList.contains('nuvyn-flex') || node.classList.contains('nuvyn-flex-scope'))
    ) trustedFlexElements.add(node)
    if (externalLinkProvenance && isGeneratedExternalAnchor(node, externalLinkProvenance)) {
      trustedGeneratedAnchors.add(node)
      // The generated renderer owns this value. Normalize it here so a trusted
      // generated link cannot be weakened before the final sanitized output.
      node.setAttribute('rel', 'noopener noreferrer')
    }
  })
  purifier.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName.startsWith('on')) {
      data.keepAttr = false
      return
    }

    // The provenance marker is a temporary sanitizer input, never a public
    // Markdown data attribute. It is removed for both valid and forged values.
    if (data.attrName === EXTERNAL_LINK_PROVENANCE_ATTR || data.attrName === BADGE_PROVENANCE_ATTR) {
      data.keepAttr = false
      return
    }

    if (
      data.attrName === 'data-nuvyn-flex-provenance'
    ) {
      data.keepAttr = false
      return
    }

    if (data.attrName === 'class') {
      const classes = data.attrValue.split(/\s+/u).filter(Boolean)
      const filtered = classes.filter((name) => {
        if (/^nuvyn-badge(?:-|$)/u.test(name)) return trustedBadgeElements.has(node)
        if (/^nuvyn-flex(?:-|$)/u.test(name)) return trustedFlexElements.has(node)
        return true
      })
      if (filtered.length !== classes.length) {
        data.attrValue = filtered.join(' ')
        if (!data.attrValue) data.keepAttr = false
      }
    }

    // DOMPurify treats `target` as a URI-valued attribute and therefore
    // removes `_blank` even when it is listed in ALLOWED_ATTR. Preserve only
    // the renderer-produced value whose opaque per-render marker was verified
    // by beforeSanitizeAttributes. A public class is intentionally irrelevant.
    if (
      data.attrName === 'target'
      && data.attrValue === '_blank'
      && trustedGeneratedAnchors.has(node)
    ) {
      data.forceKeepAttr = true
      return
    }
    // DOMPurify classifies tabindex as a URI-like attribute when the
    // Markdown URI policy is active. Code-group roving tabindex only needs
    // these two fixed values; enforce the exact string allowlist rather than
    // opening a generic author-controlled focus-order channel.
    if (data.attrName === 'tabindex') {
      if (data.attrValue === '0' || data.attrValue === '-1') {
        data.forceKeepAttr = true
      } else {
        data.keepAttr = false
      }
      return
    }
    // Permit only the four attributes used by our mount and wiki-link
    // features; all other data-* attributes remain blocked.
    if (data.attrName.startsWith('data-')) {
      data.keepAttr = ALLOWED_MARKDOWN_DATA_ATTRS.has(data.attrName)
    }
  })
  return (html: string) => {
    trustedGeneratedAnchors = new WeakSet<Element>()
    trustedBadgeElements = new WeakSet<Element>()
    trustedFlexElements = new WeakSet<Element>()
    return purifier.sanitize(html, MARKDOWN_SANITIZE_CONFIG)
  }
}

export function sanitizeMarkdownHtml(
  html: string,
  provenance?: string | MarkdownSanitizerProvenance,
): string {
  return createMarkdownSanitizer(provenance)(html)
}

/* URL-encode the markmap / mermaid source before putting it in a data
   attribute. Besides keeping the HTML attribute well-formed, this prevents
   Mermaid arrows such as `-->` from looking like an HTML comment terminator
   to DOMPurify's mXSS protections. The mount composables decode it again. */
function encodeMountAttr(s: string): string {
  return encodeURIComponent(s)
}

function addCodeLanguageLabel(html: string, language: string, source: string): string {
  const label = language.trim()
  if (!label) return html
  const openingTag = /^<pre\b[^>]*>/u.exec(html)?.[0]
  if (!openingTag) return html
  const singleLine = !normalizeCodeLineEndings(source).replace(/\n$/u, '').includes('\n')
  const positionedOpeningTag = singleLine
    ? openingTag.replace(/\bclass="([^"]*)"/u, 'class="$1 nuvyn-code-single-line"')
    : openingTag
  const labeledOpeningTag = positionedOpeningTag.replace(/>$/u, ` data-language="${escapeHtml(label)}">`)
  return `${labeledOpeningTag}${html.slice(openingTag.length)}`
}

function normalizeCodeLineEndings(source: string): string {
  return source.replace(/\r\n?/gu, '\n')
}

function formatFallbackLineNumber(start: number, index: number): string {
  const value = start + index
  if (Number.isSafeInteger(value)) return String(value)
  return (BigInt(start) + BigInt(index)).toString()
}

function renderPlainCodeFallback(source: string, meta: FenceMeta): string {
  if (meta.lineNumbers === 'off') {
    return `<pre class="shiki nuvyn-shiki-plain"><code>${escapeHtml(source)}</code></pre>`
  }

  const start = meta.lineNumbers === 'start'
    && Number.isSafeInteger(meta.lineNumberStart)
    && (meta.lineNumberStart ?? 0) >= 1
    ? meta.lineNumberStart as number
    : 1
  const lines = normalizeCodeLineEndings(source).split('\n')
  const lineHtml = lines.map((line, index) => {
    const separator = index < lines.length - 1 ? '\n' : ''
    return [
      '<span class="line">',
      `<span class="nuvyn-line-number" aria-hidden="true">${formatFallbackLineNumber(start, index)}</span>`,
      `<span class="nuvyn-line-content">${escapeHtml(line)}${separator}</span>`,
      '</span>',
    ].join('')
  }).join('')

  return `<pre class="shiki nuvyn-shiki-plain nuvyn-line-numbers"><code>${lineHtml}</code></pre>`
}

function renderFence(str: string, info: string): string {
  const meta = parseFenceMeta(info)

  /* ```markmap → placeholder div. The real widget is mounted by
     useMarkmapMount (in components that v-html the rendered output). Keep
     this exact, case-sensitive branch before any Shiki lookup. */
  if (meta.specialFence === 'markmap') {
    return `<div class="markmap-mount" data-content="${encodeMountAttr(str)}"></div>`
  }

  /* ```mermaid → placeholder div. Mermaid's async mount lifecycle remains
     outside normal syntax highlighting and receives the encoded source. */
  if (meta.specialFence === 'mermaid') {
    return `<div class="mermaid-mount" data-content="${encodeMountAttr(str)}"></div>`
  }

  const highlighted = highlightShikiFence(str, meta)
  return highlighted === null
    ? renderPlainCodeFallback(str, meta)
    : addCodeLanguageLabel(highlighted, meta.language, str)
}

let mdPromise: Promise<MarkdownIt> | null = null

async function getMd(): Promise<MarkdownIt> {
  if (mdPromise) return mdPromise
  mdPromise = (async () => {
    const md = createNoteMarkdownParser((str, lang, attrs) => {
      // Recombine MarkdownIt's language and metadata for the fence parser.
      return renderFence(str, [lang, attrs].filter(Boolean).join(' '))
    })
    md.renderer.rules.table_open = () => '<div class="table-scroll"><table>\n'
    md.renderer.rules.table_close = () => '</table></div>\n'

    const defaultImageRenderer = md.renderer.rules.image
    md.renderer.rules.image = (tokens, index, options, env, self) => {
      // This renderer is reached only for Markdown image tokens. Raw HTML
      // <img> remains html_inline and therefore keeps its existing contract.
      const token = tokens[index]
      const boardId = parseBoardReference(token.attrGet('src') ?? '')
      if (boardId) {
        // MarkdownIt's alt helper skips escape/code/emoji tokens. Preserve
        // those literal title characters in the copy-and-paste round trip.
        const label = (token.children ?? []).map((child) => (
          ['text_special', 'code_inline', 'emoji'].includes(child.type)
            ? child.content
            : self.renderInlineAsText([child], options, env)
        )).join('')
        // A span keeps this Markdown image valid inside a paragraph. The Vue
        // enhancement renders a block-sized, read-only Board preview here.
        return `<span class="board-embed-mount" data-target="${boardId}" title="${escapeHtml(label)}">${escapeHtml(label)}</span>`
      }
      const sourcePath = typeof token.meta?.nuvynSourcePath === 'string'
        ? token.meta.nuvynSourcePath
        : undefined
      const resourceEnv = env as WikiLinkEnv
      if (resourceEnv.resourceSourcePathByLine && sourcePath) {
        const resourceUrl = markdownResourceImageUrl(sourcePath, token.attrGet('src') ?? '')
        if (resourceUrl) token.attrSet('src', resourceUrl)
      }
      token.attrSet('loading', 'lazy')
      return defaultImageRenderer
        ? defaultImageRenderer(tokens, index, options, env, self)
        : self.renderToken(tokens, index, options)
    }
    return md
  })()
  return mdPromise
}

export interface MarkdownRenderOptions {
  resolver?: WikiResolver
  sourcePath?: string
  resourceResolver?: MarkdownResourceResolver
  signal?: AbortSignal
}

export interface RenderedMarkdownHeadingSource {
  id: string
  sourcePath?: string
  sourceLine?: number
}

export interface RenderedMarkdownWithHeadingSources {
  html: string
  headingSources: RenderedMarkdownHeadingSource[]
}

/**
 * Discover only MarkdownIt's actual fenced-code tokens. The discovery parse
 * receives a fresh empty env on every call, so wiki-link parsing can use its
 * internal fallback without invoking the caller's render-scoped resolver.
 */
export function discoverFenceLanguageIdentifiers(md: MarkdownIt, markdown: string): string[] {
  return discoverFenceMetas(md, markdown)
    .map((meta) => meta.language)
    .filter(Boolean)
}

/**
 * Discover MarkdownIt's actual fence tokens and parse each info string through
 * the one canonical FenceMeta parser. The discovery env remains isolated from
 * the caller's WikiLink resolver.
 */
export function discoverFenceMetas(md: MarkdownIt, markdown: string): FenceMeta[] {
  const discoveryEnv: WikiLinkEnv = {}
  return md
    .parse(markdown, discoveryEnv)
    .filter((token) => token.type === 'fence')
    .map((token) => parseFenceMeta(token.info ?? ''))
}

async function renderWithMetadata(
  markdown: string,
  options: MarkdownRenderOptions = {},
): Promise<RenderedMarkdownWithHeadingSources> {
  const md = await getMd()
  const expanded = await expandMarkdownResources(markdown, {
    md,
    sourcePath: options.sourcePath,
    resourceResolver: options.resourceResolver
      ?? (options.sourcePath ? authenticatedMarkdownResourceResolver : undefined),
    signal: options.signal,
  })
  const fenceMetas = discoverFenceMetas(md, expanded.markdown)
  await prepareShikiLanguages(fenceMetas)

  // Keep the final env separate from the discovery env. In particular, the
  // real resolver must only be visible to the actual render pass.
  const externalLinkProvenance = createExternalLinkProvenance()
  const flexProvenance = createFlexRenderProvenance()
  const badgeProvenance = createSecureOpaqueToken()
  const env: WikiLinkEnv & { badgeProvenance: string } = {
    badgeProvenance,
    ...(options.resolver ? { wikiResolver: options.resolver } : {}),
    externalLinkProvenance,
    flexProvenance,
    codeGroupRenderScope: createCodeGroupRenderScope(),
    resourceSourcePathByLine: expanded.sourcePathByLine,
    deferWikiResolution: expanded.sourcePathByLine.some(Boolean),
  }
  // Parse once, then render those exact tokens. Heading IDs are assigned by
  // markdown-it-anchor during this parse, so the source map below is based on
  // the same final allocator and token pipeline as the HTML shown in Reader.
  const tokens = md.parse(expanded.markdown, env)
  const headingSources: RenderedMarkdownHeadingSource[] = []
  for (const token of tokens) {
    if (token.type !== 'heading_open') continue
    const id = token.attrGet('id')
    const sourceLineIndex = token.map?.[0]
    if (!id || sourceLineIndex === undefined) continue
    const sourcePath = expanded.sourcePathByLine[sourceLineIndex]
    const sourceLine = expanded.sourceLineByLine[sourceLineIndex]
    headingSources.push({
      id,
      ...(sourcePath ? { sourcePath } : {}),
      ...(sourceLine !== undefined ? { sourceLine } : {}),
    })
  }
  const html = md.renderer.render(tokens, md.options, env)
  syncGeneratedShikiStylesheet()
  return {
    html: sanitizeMarkdownHtml(html, {
      externalLink: externalLinkProvenance,
      flex: flexProvenance,
      badge: badgeProvenance,
    }),
    headingSources,
  }
}

export async function render(markdown: string, options: MarkdownRenderOptions = {}): Promise<string> {
  return (await renderWithMetadata(markdown, options)).html
}

// Cell previews use the Reader's inline tokens and sanitizer, but never
// expand includes or emit network-active elements (including Markdown images).
export async function createTableCellPreview(references?: Record<string, { href: string; title: string }>, resolver?: WikiResolver) {
  const md = await getMd()
  const badgeProvenance = createSecureOpaqueToken()
  const sanitize = createMarkdownSanitizer({ badge: badgeProvenance })
  const env = { references, badgeProvenance, wikiResolver: resolver }
  return (source: string): string => {
    const tokens = md.parseInline(source, env)[0]?.children ?? []
    const safeTokens = tokens.filter(token => token.type !== 'html_inline' || /^<br\s*\/?>$/iu.test(token.content))
    for (const token of safeTokens) {
      if (token.type === 'link_open') token.attrs = token.attrs?.filter(([key]) => key !== 'href' && key !== 'tabindex') ?? null
      if (token.type === 'image') {
        token.type = 'text'
        token.content = md.renderer.renderInlineAsText(token.children ?? [], md.options, env)
      }
    }
    return sanitize(md.renderer.renderInline(safeTokens, md.options, env))
  }
}

function safeHtmlText(source: string): string {
  if (typeof DOMParser === 'undefined') return ''
  const html = sanitizeMarkdownHtml(source)
  const document = new DOMParser().parseFromString(html, 'text/html')
  document.querySelectorAll('script,style,template,pre,svg,math,img,[hidden],[aria-hidden="true"]').forEach((node) => node.remove())
  // textContent omits layout semantics: preserve explicit line and block breaks
  // without reading markup or modifying the note's original Markdown.
  document.body.querySelectorAll('br').forEach((node) => node.replaceWith(document.createTextNode('\n')))
  document.body.querySelectorAll('address,article,aside,blockquote,div,dl,dt,dd,h1,h2,h3,h4,h5,h6,li,ol,p,section,ul')
    .forEach((node) => {
      node.prepend(document.createTextNode('\n'))
      node.append(document.createTextNode('\n'))
    })
  return document.body.textContent ?? ''
}

function inlineSpeakableText(children: Token[] | null): string {
  if (!children) return ''
  let output = ''
  for (const token of children) {
    if (token.type === 'image') continue
    if (token.type === 'html_inline') {
      output += safeHtmlText(token.content)
      continue
    }
    if (token.type === 'text' || token.type === 'code_inline') {
      output += token.content
      continue
    }
    if (token.type === 'math_inline' && !/[\\^_{}]/u.test(token.content)) output += token.content
    if (token.type === 'softbreak' || token.type === 'hardbreak') output += ' '
  }
  return output
}

/** Extract visible prose using the same MarkdownIt and safe Include expansion as Reader. */
export async function extractSpeakableMarkdown(
  raw: string,
  options: MarkdownRenderOptions = {},
): Promise<string> {
  const { frontmatter, content } = parseDoc(raw)
  const title = typeof frontmatter.title === 'string' ? frontmatter.title.trim() : ''
  const startsWithH1 = /^#\s+\S/.test(content.trimStart())
  const body = title && !startsWithH1
    ? `# ${title}\n\n${content.replace(/^\n+/, '')}`
    : content
  const md = await getMd()
  const expanded = await expandMarkdownResources(body, {
    md,
    sourcePath: options.sourcePath,
    resourceResolver: options.resourceResolver
      ?? (options.sourcePath ? authenticatedMarkdownResourceResolver : undefined),
    signal: options.signal,
  })
  if (options.signal?.aborted) throw new DOMException('Speech text extraction was cancelled', 'AbortError')
  const env: WikiLinkEnv = {
    ...(options.resolver ? { wikiResolver: options.resolver } : {}),
    resourceSourcePathByLine: expanded.sourcePathByLine,
    deferWikiResolution: expanded.sourcePathByLine.some(Boolean),
  }
  const tokens = md.parse(expanded.markdown, env)
  const blocks: string[] = []
  for (const token of tokens) {
    if (token.type === 'fence' || token.type === 'code_block') continue
    if (token.type === 'inline') {
      const text = inlineSpeakableText(token.children).replace(/[\t\u00a0]+/gu, ' ').trim()
      if (text) blocks.push(text)
      continue
    }
    // Block math is commonly TeX source; do not send that source as prose.
    if (token.type === 'html_block') {
      const text = safeHtmlText(token.content).replace(/[\t\u00a0]+/gu, ' ').trim()
      if (text) blocks.push(text)
    }
  }
  return blocks.join('\n\n').replace(/\n{3,}/gu, '\n\n').trim()
}

export async function renderWithHeadingSources(
  markdown: string,
  options: MarkdownRenderOptions = {},
): Promise<RenderedMarkdownWithHeadingSources> {
  return renderWithMetadata(markdown, options)
}
