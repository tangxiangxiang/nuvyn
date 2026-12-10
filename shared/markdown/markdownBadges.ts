import type MarkdownIt from 'markdown-it'

export const BADGE_PROVENANCE_ATTR = 'data-nuvyn-badge-provenance'
export const BADGE_TOKEN = 'nuvyn_badge'

export const MARKDOWN_BADGE_TYPES = ['default', 'info', 'success', 'warning', 'danger', 'purple'] as const
const badgeTypes = new Set<string>(MARKDOWN_BADGE_TYPES)
const opener = ':badge['

export function markdownBadgesPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('escape', BADGE_TOKEN, (state, silent) => {
    const { src, pos, posMax } = state
    const escaped = src[pos] === '\\'
    const start = pos + Number(escaped)
    if (!src.startsWith(opener, start) || start + opener.length > posMax) return false

    const labelStart = start + opener.length
    let end = labelStart
    let depth = 1
    for (; end < posMax && src[end] !== '\n'; end++) {
      const char = src[end]
      if (char === '\\' && /[\\[\]]/.test(src[end + 1] ?? '') && end + 1 < posMax) end++
      else if (char === '[') depth++
      else if (char === ']' && --depth === 0) break
    }

    const label = src.slice(labelStart, end).replace(/\\([\\[\]])/g, '$1')
    let type = 'default'
    let valid = depth === 0 && label.trim().length > 0
    if (depth === 0 && ++end < posMax && src[end] === '{') {
      const typeStart = ++end
      while (end < posMax && src[end] !== '}' && src[end] !== '\n') end++
      type = src.slice(typeStart, end)
      const closed = end < posMax && src[end] === '}'
      valid &&= closed && badgeTypes.has(type)
      if (closed) end++
    }

    if (!silent) {
      if (valid && !escaped) {
        const token = state.push(BADGE_TOKEN, 'span', 0)
        token.content = label
        token.info = type
      } else {
        state.push('text_special', '', 0).content = src.slice(start, end)
      }
    }
    state.pos = end
    return true
  })

  md.renderer.rules[BADGE_TOKEN] = (tokens, idx, _options, env) => {
    const { content, info } = tokens[idx]!
    const label = md.utils.escapeHtml(content)
    const provenance = (env as { badgeProvenance?: string } | undefined)?.badgeProvenance
    if (!provenance || !badgeTypes.has(info)) return label
    return `<span class="nuvyn-badge nuvyn-badge-${info}" ${BADGE_PROVENANCE_ATTR}="${md.utils.escapeHtml(provenance)}">${label}</span>`
  }
}
