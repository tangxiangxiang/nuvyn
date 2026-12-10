import MarkdownIt from 'markdown-it'
import type { Options } from 'markdown-it/lib/index.mjs'
import taskLists from 'markdown-it-task-lists'
import anchor from 'markdown-it-anchor'
import footnote from 'markdown-it-footnote'
import deflist from 'markdown-it-deflist'
import mark from 'markdown-it-mark'
import { bareEmoji } from '@mdit/plugin-emoji'
import { wikiLinkPlugin } from './wikiLinks'
import { calloutPlugin } from './callouts'
import { markdownContainersPlugin } from './markdownContainers'
import { markdownCodeGroupsPlugin } from './markdownCodeGroups'
import { BADGE_TOKEN, markdownBadgesPlugin } from './markdownBadges'
import { mathPlugin } from './math'
import { emojiDefinitions } from './emoji'
import { markdownTableAlignmentClass, markdownTableTokenAlignment } from './tableAlignment'
import { markdownHeadingsPlugin, slugifyHeadingWithState } from './markdownHeadings'

/** The reader and server analysis share the same token and heading pipeline. */
export function createNoteMarkdownParser(highlight?: Options['highlight']): MarkdownIt {
  const parser = new MarkdownIt({ html: true, linkify: true, typographer: true, highlight })
    // Task states come from Markdown; Reader/preview do not write them back.
    .use(taskLists, { enabled: false, label: true, lineNumber: false })
    // 标题锚点:给 h2/h3/h4 加 id,锚点样式由 .article 下的样式处理
    .use(anchor, {
      slugifyWithState: slugifyHeadingWithState,
      uniqueSlugStartIndex: 2,
      getTokensText: (tokens) => tokens
        .filter(({ type }) => type === 'text' || type === 'code_inline' || type === BADGE_TOKEN)
        .map(({ content }) => content)
        .join(''),
      permalink: anchor.permalink.headerLink({ safariReaderFix: true }),
    })
    // Nuvyn heading metadata registers around the named anchor core rule.
    // The module owns only the narrow {#safe-id} suffix and heading-ID
    // allocation/integration; it is not a generic attribute parser.
    .use(markdownHeadingsPlugin)
    // 脚注:pandoc 风格的 [^id] 引用 + 定义段。anchor id 始终按
    // 出现顺序编号(fn1, fn2, ...),[^label] 里的 label 只用来匹配
    // ref ↔ def,不参与 anchor 命名。放在 anchor 之后:脚注规则
    // 和标题 slugify 互不影响,但读起来"先标题、再脚注、再链接"
    // 比 anchor 之前更顺。
    .use(footnote)
    // 定义列表:pandoc 风格的 `Term\n:   Definition`。跟脚注
    // 不冲突(: 是行首字符,[^] 是行内),放在脚注之后读着自然。
    .use(deflist)
    // 高亮:`==text==` → `<mark>text</mark>`。Obsidian / VitePress
    // 风格的标记,语义用浏览器原生 <mark> 元素。不放在最前面
    // 是因为它跟其它行内标记(粗体、代码、链接)需要在同一阶段
    // 解析,但顺序对结果无影响 —— 这里跟 deflist 排在一起读着顺。
    .use(mark)
    // Wiki link + standard `.md` link classification. The resolver is
    // supplied through markdown-it's per-render env by render().
    .use(wikiLinkPlugin)
    .use(markdownBadgesPlugin)
    // GitHub-style `> [!NOTE]` Alerts. The plugin transforms the parsed
    // blockquote token and leaves unsupported markers untouched.
    .use(calloutPlugin)
    // Nuvyn-owned VitePress-style built-in containers. The rule is inserted
    // by name before MarkdownIt's paragraph rule and keeps the existing
    // callout, math, fence, and widget pipelines inside the same token flow.
    .use(markdownContainersPlugin)
    // Code groups are a separate narrow block rule. It is registered after
    // the container rule so its named insertion point is available, while
    // the rule itself runs before ordinary containers/paragraphs.
    .use(markdownCodeGroupsPlugin)
    // Math placeholders are emitted before sanitization and upgraded by
    // useMathMount after v-html has inserted the safe HTML.
    .use(mathPlugin)
    // Shortcodes are rendered as native Unicode text. An explicit empty
    // shortcuts map keeps emoticon forms such as `:)` literal.
    .use(bareEmoji, { definitions: emojiDefinitions, shortcuts: {} })
  // MarkdownIt maps table rows, but omits the map on each inline cell.
  // Carry the row location into its cells before links inherit source paths.
  parser.core.ruler.after('block', 'nuvyn-table-cell-source', (state) => {
    let row: [number, number] | null = null
    for (const token of state.tokens) {
      if (token.type === 'tr_open') row = token.map
      else if (token.type === 'tr_close') row = null
      else if (row && token.type === 'inline' && !token.map) {
        token.map = row
        token.meta = { ...token.meta, nuvynTableCell: true }
      }
    }
  })
  // GFM alignment belongs to generated table cells, not to document CSS.
  // Keep the inline-style ban intact and emit only the three fixed classes.
  for (const type of ['th_open', 'td_open']) {
    parser.renderer.rules[type] = (tokens, index, options, _env, renderer) => {
      const token = tokens[index]!
      const style = token.attrGet('style')
      if (style !== null) {
        token.attrs = token.attrs?.filter(([name]) => name !== 'style') ?? null
        const alignmentClass = markdownTableAlignmentClass(markdownTableTokenAlignment(style))
        if (alignmentClass) token.attrJoin('class', alignmentClass)
      }
      return renderer.renderToken(tokens, index, options)
    }
  }
  return parser
}
