import YAML from 'yaml'

export interface ParsedDoc {
  raw: string
  frontmatter: Record<string, unknown>
  content: string
}

const FRONTMATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/

/** 把 .md 源文本拆成 frontmatter(YAML 对象) + 正文。 */
export function parseDoc(raw: string): ParsedDoc {
  const match = raw.match(FRONTMATTER_RE)
  if (!match) {
    return { raw, frontmatter: {}, content: raw }
  }
  const fmText = match[1]
  const content = raw.slice(match[0].length)
  let frontmatter: Record<string, unknown> = {}
  try {
    const parsed = YAML.parse(fmText) ?? {}
    frontmatter = typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    frontmatter = {}
  }
  return { raw, frontmatter, content }
}

interface MarkdownBodyForRender {
  markdown: string
  rawBodyStartLine: number
  insertedTitleLines: number
  removedLeadingBodyLines: number
}

/** Keep frontmatter-title handling shared between Reader and source reveals. */
export function markdownBodyForRender(raw: string): MarkdownBodyForRender {
  const { frontmatter, content } = parseDoc(raw)
  const bodyStartOffset = raw.length - content.length
  const rawBodyStartLine = raw.slice(0, bodyStartOffset).split(/\r\n|\r|\n/).length
  const title = typeof frontmatter.title === 'string' ? frontmatter.title.trim() : ''
  const startsWithH1 = /^#\s+\S/.test(content.trimStart())
  if (!title || startsWithH1) {
    return { markdown: content, rawBodyStartLine, insertedTitleLines: 0, removedLeadingBodyLines: 0 }
  }
  const body = content.replace(/^\n+/, '')
  const removedLeadingBodyLines = content.length - body.length
  return {
    markdown: `# ${title}\n\n${body}`,
    rawBodyStartLine,
    insertedTitleLines: 2,
    removedLeadingBodyLines,
  }
}
