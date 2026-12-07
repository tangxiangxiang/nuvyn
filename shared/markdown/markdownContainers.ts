import type MarkdownIt from 'markdown-it'
import htmlBlockNames from 'markdown-it/lib/common/html_blocks.mjs'
import { HTML_OPEN_CLOSE_TAG_RE } from 'markdown-it/lib/common/html_re.mjs'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'

const CONTAINER_DEFINITIONS = {
  info: { tag: 'div' },
  tip: { tag: 'div' },
  warning: { tag: 'div' },
  danger: { tag: 'div' },
  details: { tag: 'details' },
  flex: { tag: 'div' },
} as const

export type MarkdownContainerType = keyof typeof CONTAINER_DEFINITIONS

interface ContainerOpening {
  markerLength: number
  type: MarkdownContainerType
  title: string
  open: boolean
  flex?: FlexContainerOptions
}

type FlexDirection = 'row' | 'row-reverse' | 'column' | 'column-reverse'
type FlexWrap = 'nowrap' | 'wrap' | 'wrap-reverse'
type FlexJustify = typeof FLEX_JUSTIFY[number]
type FlexItems = typeof FLEX_ITEMS[number]
type FlexContent = typeof FLEX_CONTENT[number]
type FlexMobile = 'stack' | 'preserve'
type FlexBasis = 'auto' | '0' | '25%' | '33.33%' | '50%' | '66.67%' | '75%' | '100%'
type FlexSelf = typeof FLEX_SELF[number]

interface FlexContainerOptions {
  direction: FlexDirection
  wrap: FlexWrap
  justify: FlexJustify
  items: FlexItems
  content: FlexContent
  gap: number
  mobile: FlexMobile
  item: FlexItemOptions
}

interface FlexItemOptions {
  grow: number
  shrink: number
  basis: FlexBasis
  self: FlexSelf
  order: number
}

const FLEX_DIRECTIONS = ['row', 'row-reverse', 'column', 'column-reverse'] as const
const FLEX_WRAPS = ['nowrap', 'wrap', 'wrap-reverse'] as const
const FLEX_POSITIONS = ['start', 'end', 'flex-start', 'flex-end', 'center'] as const
const FLEX_SAFE_POSITIONS = FLEX_POSITIONS.flatMap((value) => [`safe-${value}`, `unsafe-${value}`] as const)
const FLEX_SELF_POSITIONS = [...FLEX_POSITIONS, 'self-start', 'self-end'] as const
const FLEX_SAFE_SELF_POSITIONS = FLEX_SELF_POSITIONS.flatMap((value) => [`safe-${value}`, `unsafe-${value}`] as const)
const FLEX_JUSTIFY = [
  'normal', ...FLEX_POSITIONS, 'left', 'right', 'stretch',
  'space-between', 'space-around', 'space-evenly', ...FLEX_SAFE_POSITIONS,
] as const
const FLEX_ITEMS = [
  'normal', 'stretch', 'baseline', 'first-baseline', 'last-baseline',
  'start', 'end', 'self-start', 'self-end', 'flex-start', 'flex-end', 'center',
  ...FLEX_SAFE_POSITIONS, 'safe-self-start', 'unsafe-self-start', 'safe-self-end', 'unsafe-self-end',
] as const
const FLEX_CONTENT = [
  'normal', 'stretch', 'baseline', 'first-baseline', 'last-baseline',
  'start', 'end', 'flex-start', 'flex-end', 'center',
  'space-between', 'space-around', 'space-evenly', ...FLEX_SAFE_POSITIONS,
] as const
export const FLEX_GAPS = [0, 4, 8, 12, 16, 24, 32] as const
// Optional source-analysis budget. Reader parses do not provide it, so their
// delimiter matching and fallback behavior remain unchanged.
export const MARKDOWN_BLOCK_SCAN_BUDGET = Symbol('markdownBlockScanBudget')
const FLEX_BASES = ['auto', '0', '25%', '33.33%', '50%', '66.67%', '75%', '100%'] as const
const FLEX_SELF = [
  'auto', 'stretch', ...FLEX_SELF_POSITIONS, 'baseline', ...FLEX_SAFE_SELF_POSITIONS,
] as const
const FLEX_MOBILE = ['stack', 'preserve'] as const
const FLEX_DEFAULTS = {
  direction: 'row',
  wrap: 'wrap',
  justify: 'flex-start',
  items: 'stretch',
  content: 'stretch',
  gap: '16',
  mobile: 'stack',
  grow: '0',
  shrink: '1',
  basis: 'auto',
  self: 'auto',
  order: '0',
} as const

/** Authoritative Flex grammar for the in-app Markdown guide. Keep this next
 *  to the parser's accepted values so documentation cannot drift. */
export const FLEX_GUIDE_PARAMETERS = [
  { name: 'direction', defaultValue: FLEX_DEFAULTS.direction, allowedValues: FLEX_DIRECTIONS },
  { name: 'wrap', defaultValue: FLEX_DEFAULTS.wrap, allowedValues: FLEX_WRAPS },
  { name: 'justify', defaultValue: FLEX_DEFAULTS.justify, allowedValues: FLEX_JUSTIFY },
  { name: 'items', defaultValue: FLEX_DEFAULTS.items, allowedValues: FLEX_ITEMS },
  { name: 'content', defaultValue: FLEX_DEFAULTS.content, allowedValues: FLEX_CONTENT },
  { name: 'gap', defaultValue: FLEX_DEFAULTS.gap, allowedValues: FLEX_GAPS.map(String) },
  { name: 'mobile', defaultValue: FLEX_DEFAULTS.mobile, allowedValues: FLEX_MOBILE },
  { name: 'grow', defaultValue: FLEX_DEFAULTS.grow, allowedValues: ['0', '1', '2', '3', '4'] },
  { name: 'shrink', defaultValue: FLEX_DEFAULTS.shrink, allowedValues: ['0', '1', '2', '3', '4'] },
  { name: 'basis', defaultValue: FLEX_DEFAULTS.basis, allowedValues: FLEX_BASES },
  { name: 'self', defaultValue: FLEX_DEFAULTS.self, allowedValues: FLEX_SELF },
  { name: 'order', defaultValue: FLEX_DEFAULTS.order, allowedValues: ['-3', '-2', '-1', '0', '1', '2', '3'] },
] as const

const FLEX_BASIS_CLASS_SUFFIX: Record<FlexBasis, string> = {
  auto: 'auto',
  '0': '0',
  '25%': '25',
  '33.33%': '33-33',
  '50%': '50',
  '66.67%': '66-67',
  '75%': '75',
  '100%': '100',
}

interface ContainerClosing {
  markerLength: number
}

export interface FencedCodeOpening {
  marker: number
  markerLength: number
}

interface HtmlBlockSequence {
  open: RegExp
  close: RegExp
  canTerminateParagraph: boolean
}

interface HtmlBlockOpening {
  sequence: HtmlBlockSequence
}

function isSupportedType(value: string): value is MarkdownContainerType {
  return Object.prototype.hasOwnProperty.call(CONTAINER_DEFINITIONS, value)
}

function isOneOf<const Values extends readonly string[]>(value: string, values: Values): value is Values[number] {
  return (values as readonly string[]).includes(value)
}

function parseAttributes(source: string): Map<string, string> | null {
  const attributes = new Map<string, string>()
  const parts = source.trim() ? source.trim().split(/[ \t]+/u) : []
  for (const part of parts) {
    const match = /^([a-z-]+)=([a-z0-9.%_-]+)$/u.exec(part)
    if (!match || attributes.has(match[1])) return null
    attributes.set(match[1], match[2])
  }
  return attributes
}

export function parseFlexOptions(source: string): FlexContainerOptions | null {
  const attributes = parseAttributes(source)
  if (!attributes) return null
  const allowed = new Set([
    'direction', 'wrap', 'justify', 'items', 'content', 'gap', 'mobile',
    'grow', 'shrink', 'basis', 'self', 'order',
  ])
  if ([...attributes.keys()].some((key) => !allowed.has(key))) return null

  const direction = attributes.get('direction') ?? FLEX_DEFAULTS.direction
  const wrap = attributes.get('wrap') ?? FLEX_DEFAULTS.wrap
  const justify = attributes.get('justify') ?? FLEX_DEFAULTS.justify
  const items = attributes.get('items') ?? FLEX_DEFAULTS.items
  const content = attributes.get('content') ?? FLEX_DEFAULTS.content
  const rawGap = attributes.get('gap') ?? FLEX_DEFAULTS.gap
  const mobile = attributes.get('mobile') ?? FLEX_DEFAULTS.mobile
  const grow = attributes.get('grow') ?? FLEX_DEFAULTS.grow
  const shrink = attributes.get('shrink') ?? FLEX_DEFAULTS.shrink
  const basis = attributes.get('basis') ?? FLEX_DEFAULTS.basis
  const self = attributes.get('self') ?? FLEX_DEFAULTS.self
  const order = attributes.get('order') ?? FLEX_DEFAULTS.order

  if (!isOneOf(direction, FLEX_DIRECTIONS)) return null
  if (!isOneOf(wrap, FLEX_WRAPS)) return null
  if (!isOneOf(justify, FLEX_JUSTIFY)) return null
  if (!isOneOf(items, FLEX_ITEMS)) return null
  if (!isOneOf(content, FLEX_CONTENT)) return null
  if (!isOneOf(mobile, FLEX_MOBILE)) return null
  if (!FLEX_GAPS.some((gap) => String(gap) === rawGap)) return null
  if (!/^[0-4]$/u.test(grow) || !/^[0-4]$/u.test(shrink)) return null
  if (!isOneOf(basis, FLEX_BASES)) return null
  if (!isOneOf(self, FLEX_SELF)) return null
  if (!/^(0|[1-3]|-[1-3])$/u.test(order)) return null

  return {
    direction,
    wrap,
    justify,
    items,
    content,
    gap: Number(rawGap),
    mobile,
    item: { grow: Number(grow), shrink: Number(shrink), basis, self, order: Number(order) },
  }
}

function flexContainerClasses(options: FlexContainerOptions): string[] {
  return [
    'nuvyn-flex',
    `nuvyn-flex-direction-${options.direction}`,
    `nuvyn-flex-wrap-${options.wrap}`,
    `nuvyn-flex-justify-${options.justify}`,
    `nuvyn-flex-items-${options.items}`,
    `nuvyn-flex-content-${options.content}`,
    `nuvyn-flex-gap-${options.gap}`,
    `nuvyn-flex-mobile-${options.mobile}`,
  ]
}

function flexItemClasses(options: FlexItemOptions): string[] {
  return [
    'nuvyn-flex-item',
    `nuvyn-flex-item-grow-${options.grow}`,
    `nuvyn-flex-item-shrink-${options.shrink}`,
    `nuvyn-flex-item-basis-${FLEX_BASIS_CLASS_SUFFIX[options.basis]}`,
    `nuvyn-flex-item-self-${options.self}`,
    `nuvyn-flex-item-order-${options.order}`,
  ]
}

function getLineStart(state: StateBlock, line: number): number {
  return state.bMarks[line] + state.tShift[line]
}

function getLineEnd(state: StateBlock, line: number): number {
  return state.eMarks[line]
}

function parseOpening(state: StateBlock, line: number): ContainerOpening | null {
  if (state.sCount[line] - state.blkIndent >= 4) return null

  const lineStart = getLineStart(state, line)
  const lineEnd = getLineEnd(state, line)
  if (lineStart >= lineEnd || state.src.charCodeAt(lineStart) !== 0x3a /* : */) return null

  let cursor = lineStart
  while (cursor < lineEnd && state.src.charCodeAt(cursor) === 0x3a) cursor += 1
  const markerLength = cursor - lineStart
  if (markerLength < 3) return null

  const rawRest = state.src.slice(cursor, lineEnd)
  // The type must be separated from the delimiter. Without this check a
  // future type-like token such as `:::info` would silently become a
  // container instead of remaining ordinary Markdown.
  if (!/^[ \t]/.test(rawRest)) return null
  const rest = rawRest.trimStart()
  const match = /^([a-z]+(?:-[a-z]+)*)(?:[ \t]+(.*?))?[ \t]*$/.exec(rest)
  if (!match || !isSupportedType(match[1])) return null

  const type = match[1]
  const rawOptions = match[2] ?? ''
  if (type === 'flex') {
    const flex = parseFlexOptions(rawOptions)
    return flex ? { markerLength, type, title: '', open: false, flex } : null
  }
  let title = rawOptions.trim()
  let open = false

  // `{open}` is a feature-specific literal, not an attributes grammar. It is
  // accepted only for details and only as the final metadata token.
  if (type === 'details' && /(?:^|[ \t])\{open\}$/.test(title)) {
    title = title.slice(0, -'{open}'.length).trimEnd()
    open = true
  }

  return {
    markerLength,
    type,
    title,
    open,
  }
}

function parseClosing(state: StateBlock, line: number): ContainerClosing | null {
  if (state.sCount[line] - state.blkIndent >= 4) return null

  const lineStart = getLineStart(state, line)
  const lineEnd = getLineEnd(state, line)
  if (lineStart >= lineEnd || state.src.charCodeAt(lineStart) !== 0x3a /* : */) return null

  let cursor = lineStart
  while (cursor < lineEnd && state.src.charCodeAt(cursor) === 0x3a) cursor += 1
  const markerLength = cursor - lineStart
  if (markerLength < 3) return null

  // A closer is only a colon run followed by horizontal whitespace. This
  // keeps ordinary prose such as `::: text` out of the closing grammar.
  if (state.src.slice(cursor, lineEnd).trim() !== '') return null
  return { markerLength }
}

export function parseFencedCodeOpening(state: StateBlock, line: number): FencedCodeOpening | null {
  if (state.sCount[line] - state.blkIndent >= 4) return null

  const lineStart = getLineStart(state, line)
  const lineEnd = getLineEnd(state, line)
  const marker = state.src.charCodeAt(lineStart)
  if (marker !== 0x60 /* ` */ && marker !== 0x7e /* ~ */) return null

  let cursor = lineStart
  while (cursor < lineEnd && state.src.charCodeAt(cursor) === marker) cursor += 1
  const markerLength = cursor - lineStart
  if (markerLength < 3) return null
  if (marker === 0x60 && state.src.slice(cursor, lineEnd).includes('`')) return null
  return { marker, markerLength }
}

export function findFencedCodeEnd(
  state: StateBlock,
  openingLine: number,
  endLine: number,
  opening: FencedCodeOpening,
): number {
  for (let line = openingLine + 1; line < endLine; line += 1) {
    if (state.sCount[line] - state.blkIndent >= 4) continue
    const lineStart = getLineStart(state, line)
    const lineEnd = getLineEnd(state, line)
    if (state.src.charCodeAt(lineStart) !== opening.marker) continue

    let cursor = lineStart
    while (cursor < lineEnd && state.src.charCodeAt(cursor) === opening.marker) cursor += 1
    if (cursor - lineStart < opening.markerLength) continue
    if (state.src.slice(cursor, lineEnd).trim() !== '') continue
    return line
  }
  return endLine
}

function findIndentedCodeEnd(
  state: StateBlock,
  openingLine: number,
  endLine: number,
): number {
  let nextLine = openingLine + 1
  let lastLine = nextLine

  while (nextLine < endLine) {
    if (state.isEmpty(nextLine)) {
      nextLine += 1
      continue
    }

    if (state.sCount[nextLine] - state.blkIndent >= 4) {
      nextLine += 1
      lastLine = nextLine
      continue
    }

    break
  }

  return lastLine
}

/* Keep the source-range detector aligned with markdown-it's html_block rule.
   The container rule runs later than html_block, so a line such as `<div>` has
   already claimed the following source range before container rendering. The
   scanner must honor that same ownership without invoking a second parser. */
const HTML_BLOCK_TAG_RE = new RegExp(
  '^</?(' + htmlBlockNames.join('|') + ')(?=(\\s|/?>|$))',
  'i',
)

const HTML_BLOCK_SEQUENCES: readonly HtmlBlockSequence[] = [
  { open: /^<(script|pre|style|textarea)(?=(\s|>|$))/i, close: /<\/(script|pre|style|textarea)>/i, canTerminateParagraph: true },
  { open: /^<!--/, close: /-->/, canTerminateParagraph: true },
  { open: /^<\?/, close: /\?>/, canTerminateParagraph: true },
  { open: /^<![A-Z]/, close: />/, canTerminateParagraph: true },
  { open: /^<!\[CDATA\[/, close: /\]\]>/, canTerminateParagraph: true },
  { open: HTML_BLOCK_TAG_RE, close: /^$/, canTerminateParagraph: true },
  { open: new RegExp(HTML_OPEN_CLOSE_TAG_RE.source + '\\s*$'), close: /^$/, canTerminateParagraph: false },
]

function parseHtmlBlockOpening(state: StateBlock, line: number): HtmlBlockOpening | null {
  if (!state.md.options.html) return null
  if (state.sCount[line] - state.blkIndent >= 4) return null

  const lineStart = getLineStart(state, line)
  const lineEnd = getLineEnd(state, line)
  if (lineStart >= lineEnd || state.src.charCodeAt(lineStart) !== 0x3c /* < */) return null

  const lineText = state.src.slice(lineStart, lineEnd)
  const sequence = HTML_BLOCK_SEQUENCES.find(({ open }) => open.test(lineText))
  return sequence ? { sequence } : null
}

function findHtmlBlockEnd(
  state: StateBlock,
  openingLine: number,
  endLine: number,
  opening: HtmlBlockOpening,
): number {
  const openingStart = getLineStart(state, openingLine)
  const openingEnd = getLineEnd(state, openingLine)
  const openingText = state.src.slice(openingStart, openingEnd)
  const endsOnBlankLine = opening.sequence.close.test('')
  let nextLine = openingLine + 1

  if (!opening.sequence.close.test(openingText)) {
    for (; nextLine < endLine; nextLine += 1) {
      if (state.sCount[nextLine] < state.blkIndent) {
        if (endsOnBlankLine || !state.isEmpty(nextLine)) break
      }

      const lineStart = getLineStart(state, nextLine)
      const lineEnd = getLineEnd(state, nextLine)
      const lineText = state.src.slice(lineStart, lineEnd)
      if (!opening.sequence.close.test(lineText)) continue

      if (lineText.length !== 0) nextLine += 1
      break
    }
  }

  return nextLine
}

function findMathBlockEnd(state: StateBlock, openingLine: number, endLine: number): number | null {
  if (state.sCount[openingLine] - state.blkIndent >= 4) return null

  const openingStart = getLineStart(state, openingLine)
  const openingEnd = getLineEnd(state, openingLine)
  const openingText = state.src.slice(openingStart, openingEnd)
  const singleLine = /^\$\$(.*?)\$\$\s*$/.exec(openingText)
  if (singleLine && singleLine[1].trim()) return openingLine + 1
  if (openingText.trim() !== '$$') return null

  for (let line = openingLine + 1; line < endLine; line += 1) {
    const lineStart = getLineStart(state, line)
    const lineEnd = getLineEnd(state, line)
    if (state.src.slice(lineStart, lineEnd).trim() === '$$') return line + 1
  }

  // An unterminated $$ block is not owned by the Nuvyn math rule, so leave it
  // visible to the normal delimiter scan and preserve the existing fallback.
  return null
}

function findOpaqueBlockEnd(state: StateBlock, line: number, endLine: number): number | null {
  // This order follows the relevant earlier block rules: indented code, the
  // Nuvyn math rule, fenced code, then raw HTML. Each detector only returns a
  // range when the corresponding earlier rule would own the source.
  if (state.sCount[line] - state.blkIndent >= 4) {
    return findIndentedCodeEnd(state, line, endLine)
  }

  const mathEnd = findMathBlockEnd(state, line, endLine)
  if (mathEnd !== null) return mathEnd

  const fencedOpening = parseFencedCodeOpening(state, line)
  if (fencedOpening) {
    const fencedEnd = findFencedCodeEnd(state, line, endLine, fencedOpening)
    // findFencedCodeEnd returns the closing fence line for a closed fence;
    // normalize it to the first line after the opaque range for the scanner.
    return fencedEnd < endLine ? fencedEnd + 1 : endLine
  }

  const htmlOpening = parseHtmlBlockOpening(state, line)
  if (htmlOpening) return findHtmlBlockEnd(state, line, endLine, htmlOpening)

  return null
}

function paragraphTerminatorRules(state: StateBlock) {
  // The Nuvyn rule is itself in the paragraph alt chain. It is already handled
  // by the direct nested-opener path below; probing it here would recursively
  // rediscover the same container while finding its close.
  return state.md.block.ruler
    .getRules('paragraph')
    .filter((rule) => rule !== nuvynContainerRule)
}

function terminatesParagraph(
  state: StateBlock,
  line: number,
  endLine: number,
): boolean {
  const htmlOpening = parseHtmlBlockOpening(state, line)
  const previousParentType = state.parentType
  try {
    // MarkdownIt's paragraph rule supplies this context before it probes the
    // alternate terminator chain. In particular, list probing depends on it.
    state.parentType = 'paragraph'
    const ruleTerminated = paragraphTerminatorRules(state)
      .some((rule) => rule(state, line, endLine, true))

    // The installed html_block rule is authoritative for the probe. Keep the
    // mirrored sequence metadata as an explicit guard so a type-7 match cannot
    // become a paragraph terminator merely because its source looks like HTML.
    return htmlOpening
      ? ruleTerminated && htmlOpening.sequence.canTerminateParagraph
      : ruleTerminated
  } finally {
    state.parentType = previousParentType
  }
}

/**
 * Find a close owned by the current opener. Existing containers retain the
 * established shorter-fence nesting rule. Flex scans recognize independently
 * fenced nested blocks so a nested layout can use shorter or longer
 * delimiters without stealing its parent's close.
 */
export function findClosingLine(
  state: StateBlock,
  bodyStart: number,
  endLine: number,
  openerLength: number,
  nestedMode: 'shorter' | 'nested' = 'shorter',
): number {
  let inParagraph = false
  const budget = state.env?.[MARKDOWN_BLOCK_SCAN_BUDGET] as { remaining: number } | undefined

  for (let line = bodyStart; line < endLine; line += 1) {
    if (budget && budget.remaining-- <= 0) throw new Error('Markdown source scan budget exceeded')
    // The current container close is structural syntax owned by this scan. It
    // remains eligible even when the preceding body line is paragraph text.
    const closing = parseClosing(state, line)
    if (closing && closing.markerLength >= openerLength) return line

    const nested = parseOpening(state, line)
    if (nested && (nested.markerLength < openerLength || nestedMode === 'nested')) {
      // Flex items may contain another Flex whose delimiter is longer than
      // the item delimiter. In that mode use local recursive ownership for
      // every supported container while leaving the established delimiter
      // behavior unchanged for existing callers such as code groups.
      const nestedClose = findClosingLine(state, line + 1, endLine, nested.markerLength, nestedMode)
      if (nestedClose !== -1) {
        line = nestedClose
        inParagraph = false
        continue
      }
      // An unclosed nested opener is treated as ordinary body text. This lets
      // a later outer close terminate the valid outer container without
      // swallowing the remainder of the document.
    }

    let blockRuleOwned = false
    if (inParagraph) {
      if (state.isEmpty(line)) {
        inParagraph = false
        continue
      }

      // MarkdownIt's paragraph parser treats deeply-indented lines as lazy
      // continuation once a paragraph is already open. Do not manufacture an
      // indented-code opaque range at that position.
      if (state.sCount[line] - state.blkIndent > 3 || state.sCount[line] < 0) {
        continue
      }

      // Use the installed block rules in silent mode, with the same parent
      // type that paragraph.mjs supplies. A non-terminating rule (notably HTML
      // type 7) leaves the line in the current paragraph.
      if (!terminatesParagraph(state, line, endLine)) continue
      inParagraph = false
      blockRuleOwned = true
    } else if (!state.isEmpty(line)) {
      // A heading/list/blockquote/table/etc. can own a line at a block
      // boundary without producing an opaque range. Probe the same paragraph
      // terminator chain so the following line does not inherit a paragraph
      // state that the real block tokenizer would not have.
      blockRuleOwned = terminatesParagraph(state, line, endLine)
    }

    // At a real block boundary, earlier rules may own an entire source range.
    // Only now is it safe to skip indented code, Nuvyn math, fences, or HTML.
    const opaqueEnd = findOpaqueBlockEnd(state, line, endLine)
    if (opaqueEnd !== null) {
      line = opaqueEnd - 1
      inParagraph = false
      continue
    }

    if (!state.isEmpty(line)) inParagraph = !blockRuleOwned
  }
  return -1
}

function pushInlineTitle(state: StateBlock, title: string, startLine: number): void {
  const inline = state.push('inline', '', 0)
  inline.content = title
  inline.map = [startLine, startLine + 1]
  inline.children = []
}

function nuvynContainerRule(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  const opening = parseOpening(state, startLine)
  if (!opening) return false

  const closeLine = findClosingLine(
    state,
    startLine + 1,
    endLine,
    opening.markerLength,
    opening.type === 'flex' ? 'nested' : 'shorter',
  )
  if (closeLine === -1) return false
  if (opening.type === 'flex') {
    let hasContent = false
    for (let line = startLine + 1; line < closeLine; line += 1) {
      if (!state.isEmpty(line)) {
        hasContent = true
        break
      }
    }
    if (!hasContent) return false
  }
  if (silent) return true

  if (opening.type === 'flex' && opening.flex) {
    const provenance = (state.env as { flexProvenance?: unknown } | undefined)?.flexProvenance
    const scopeOpen = state.push('nuvyn_flex_scope_open', 'div', 1)
    scopeOpen.attrSet('class', [
      'nuvyn-flex-scope',
      `nuvyn-flex-scope-mobile-${opening.flex.mobile}`,
      ...flexItemClasses(opening.flex.item),
    ].join(' '))
    if (typeof provenance === 'string') scopeOpen.attrSet('data-nuvyn-flex-provenance', provenance)
    scopeOpen.map = [startLine, closeLine + 1]

    const flexOpen = state.push('nuvyn_flex_open', 'div', 1)
    flexOpen.attrSet('class', flexContainerClasses(opening.flex).join(' '))
    if (typeof provenance === 'string') flexOpen.attrSet('data-nuvyn-flex-provenance', provenance)
    flexOpen.map = [startLine, closeLine + 1]

    // MarkdownIt's normal block elements become Flex items automatically.
    // This preserves block semantics: a soft line break stays in its
    // paragraph, while separate paragraphs, images, code, tables, callouts,
    // and nested Flex containers are independent direct children.
    state.md.block.tokenize(state, startLine + 1, closeLine)

    const flexClose = state.push('nuvyn_flex_close', 'div', -1)
    flexClose.map = [closeLine, closeLine + 1]
    const scopeClose = state.push('nuvyn_flex_scope_close', 'div', -1)
    scopeClose.map = [closeLine, closeLine + 1]
    state.line = closeLine + 1
    return true
  }

  const definition = CONTAINER_DEFINITIONS[opening.type]
  // Native details without a summary synthesizes a visible "Details" title.
  // An untitled container therefore displays its body directly; an explicit
  // title supplies the summary and retains the native disclosure behavior.
  const tag = opening.type === 'details' && !opening.title ? 'div' : definition.tag
  const openToken = state.push('nuvyn_container_open', tag, 1)
  openToken.attrSet('class', `markdown-container markdown-container-${opening.type}`)
  if (tag === 'details' && opening.open) openToken.attrSet('open', 'open')
  openToken.map = [startLine, closeLine + 1]
  openToken.meta = {
    type: opening.type,
    markerLength: opening.markerLength,
    open: opening.open,
  }

  if (opening.title) {
    const titleTag = opening.type === 'details' ? 'summary' : 'div'
    const titleOpen = state.push('nuvyn_container_title_open', titleTag, 1)
    titleOpen.attrSet('class', 'markdown-container-title')
    titleOpen.map = [startLine, startLine + 1]
    pushInlineTitle(state, opening.title, startLine)
    const titleClose = state.push('nuvyn_container_title_close', titleTag, -1)
    titleClose.map = [startLine, startLine + 1]
  }

  // Reuse MarkdownIt's current block state and rules for the body. This is
  // what keeps headings, callouts, math, WikiLinks, Shiki fences, Mermaid,
  // and MarkMap in the same document token stream.
  state.md.block.tokenize(state, startLine + 1, closeLine)

  const closeToken = state.push('nuvyn_container_close', tag, -1)
  closeToken.map = [closeLine, closeLine + 1]
  closeToken.meta = {
    type: opening.type,
    markerLength: opening.markerLength,
  }
  state.line = closeLine + 1
  return true
}

export function markdownContainersPlugin(md: MarkdownIt): void {
  // `paragraph` is a named, stable insertion point in MarkdownIt's block
  // ruler. The rule's alt list lets a valid container interrupt a paragraph
  // without depending on incidental numeric ruler indexes.
  md.block.ruler.before(
    'paragraph',
    'nuvyn-container',
    nuvynContainerRule,
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.renderer.rules.nuvyn_container_open = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options)
  md.renderer.rules.nuvyn_container_close = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options)
  md.renderer.rules.nuvyn_container_title_open = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options)
  md.renderer.rules.nuvyn_container_title_close = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options)
  md.renderer.rules.nuvyn_flex_scope_open = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options)
  md.renderer.rules.nuvyn_flex_scope_close = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options)
  md.renderer.rules.nuvyn_flex_open = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options)
  md.renderer.rules.nuvyn_flex_close = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options)
}

export const __testing__ = {
  CONTAINER_DEFINITIONS,
  parseFlexOptions,
  parseOpening,
  parseClosing,
  parseFencedCodeOpening,
  findFencedCodeEnd,
  findClosingLine,
}
