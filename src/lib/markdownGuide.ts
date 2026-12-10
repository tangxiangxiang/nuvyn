import { MARKDOWN_SLASH_COMMANDS } from '../components/vault/monacoMarkdown'
import { FLEX_GUIDE_PARAMETERS } from '../../shared/markdown/markdownContainers'
import { MarkdownResourceError, type MarkdownResourceReadRequest, type MarkdownResourceResolver } from '../../shared/markdown/markdownResources'
import type { Resolver as WikiResolver } from '../../shared/markdown/wikiLinks'

export type MarkdownGuideLocale = 'zh' | 'en'
export interface MarkdownGuideEntry {
  id: string
  category: string
  title: string
  usage: string
  keywords: string[]
  constraints?: string
  articleBody?: string
  examples: MarkdownGuideExample[]
}
export interface MarkdownGuideExample {
  title: string
  source: string
  preview?: boolean
}
export interface MarkdownGuideCategory {
  id: string
  title: string
  entries: MarkdownGuideEntry[]
}

type Localized = Record<MarkdownGuideLocale, string>
type SlashCommandLabel = typeof MARKDOWN_SLASH_COMMANDS[number]['label']
type EntryDefinition = Omit<MarkdownGuideEntry, 'title' | 'usage' | 'constraints' | 'articleBody' | 'examples'> & {
  source?: string
  preview?: boolean
  title: Localized
  usage: Localized
  constraints?: Localized
  articleBody?: Localized
  examples?: Array<Omit<MarkdownGuideExample, 'title'> & { title: Localized }>
}
type CategoryDefinition = { id: string; title: Localized; entries: EntryDefinition[] }

const slashCommandDescriptions: Record<SlashCommandLabel, Localized> = {
  'heading 1': { zh: '插入一级标题模板。', en: 'Insert a level-one heading template.' },
  'heading 2': { zh: '插入二级标题模板。', en: 'Insert a level-two heading template.' },
  'heading 3': { zh: '插入三级标题模板。', en: 'Insert a level-three heading template.' },
  'bullet list': { zh: '插入无序列表项。', en: 'Insert a bullet-list item.' },
  'numbered list': { zh: '插入有序列表项。', en: 'Insert a numbered-list item.' },
  task: { zh: '插入未完成的任务项。', en: 'Insert an unchecked task item.' },
  quote: { zh: '插入引用段落。', en: 'Insert a block quote.' },
  callout: { zh: '插入 NOTE 提示块。', en: 'Insert a NOTE callout.' },
  'inline math': { zh: '插入行内公式。', en: 'Insert an inline formula.' },
  'math block': { zh: '插入块级公式。', en: 'Insert a display formula.' },
  'code block': { zh: '插入带语言占位符的代码围栏。', en: 'Insert a fenced code block with language and body placeholders.' },
  mermaid: { zh: '插入 Mermaid 图表模板。', en: 'Insert a Mermaid diagram template.' },
  markmap: { zh: '插入 Markmap 大纲模板。', en: 'Insert a Markmap outline template.' },
  table: { zh: '插入两列表格模板。', en: 'Insert a two-column table template.' },
  footnote: { zh: '插入脚注引用及定义。', en: 'Insert a footnote reference and definition.' },
  badge: { zh: '插入行内徽章。', en: 'Insert an inline badge.' },
  highlight: { zh: '插入文本高亮标记。', en: 'Insert a highlighted-text marker.' },
  'definition list': { zh: '插入术语及定义。', en: 'Insert a term and definition.' },
  'wiki link': { zh: '打开 Wiki 链接补全。', en: 'Open Wiki link completion.' },
  emoji: { zh: '打开 Emoji 补全。', en: 'Open Emoji completion.' },
  flex: { zh: '插入 Flex 容器及两个内容项。', en: 'Insert a Flex container with two content items.' },
  'code-group': { zh: '插入带标签的 Java / Python 代码组。', en: 'Insert a labeled Java / Python Code Group.' },
  details: { zh: '插入可折叠详情块。', en: 'Insert a collapsible Details block.' },
  snippet: { zh: '插入 Vault 代码文件引用。', en: 'Insert a Vault code-file reference.' },
  include: { zh: '插入 Markdown Include 引用。', en: 'Insert a Markdown Include reference.' },
}

function slashCommandTable(locale: MarkdownGuideLocale): string {
  const header = locale === 'zh'
    ? '| 命令 | 用途 |\n| --- | --- |'
    : '| Command | Purpose |\n| --- | --- |'
  return [header, ...MARKDOWN_SLASH_COMMANDS.map((command) => (
    `| \`/${command.label}\` | ${slashCommandDescriptions[command.label]?.[locale] ?? command.detail} |`
  ))].join('\n')
}

const flexParameterPurposes: Record<typeof FLEX_GUIDE_PARAMETERS[number]['name'], Localized> = {
  direction: { zh: '设置主轴排列方向。', en: 'Sets the main-axis direction.' },
  wrap: { zh: '控制项目是否换行。', en: 'Controls whether items wrap.' },
  justify: { zh: '对齐主轴上的项目。', en: 'Aligns items along the main axis.' },
  items: { zh: '对齐每一行的交叉轴项目。', en: 'Aligns items on each line’s cross axis.' },
  content: { zh: '对齐多行内容整体；仅多行时明显。', en: 'Aligns multiple lines as a group; most visible when wrapped.' },
  gap: { zh: '设置相邻项目间距，单位为像素。', en: 'Sets the pixel gap between items.' },
  mobile: { zh: '设置窄屏时的排列方式。', en: 'Sets the layout behavior in narrow containers.' },
  grow: { zh: '设置此容器作为父级项目时的增长比例。', en: 'Sets this container’s growth factor as a parent item.' },
  shrink: { zh: '设置此容器作为父级项目时的收缩比例。', en: 'Sets this container’s shrink factor as a parent item.' },
  basis: { zh: '设置此容器作为父级项目时的初始尺寸。', en: 'Sets this container’s initial size as a parent item.' },
  self: { zh: '覆盖父级 items 对齐方式。', en: 'Overrides the parent’s items alignment for this item.' },
  order: { zh: '设置此容器作为父级项目时的显示顺序。', en: 'Sets this container’s order among parent items.' },
}

const greetingRegion = '// #region greeting\nexport function greet(name: string): string {\n  return `Hello, ${name}`\n}\n// #endregion greeting'

const definitions: CategoryDefinition[] = [
  {
    id: 'basics', title: { zh: '基础 Markdown', en: 'Markdown basics' }, entries: [
      {
        id: 'basic-blocks', category: 'basics', title: { zh: '标题、段落与列表', en: 'Headings, paragraphs, and lists' },
        usage: { zh: '用标准 Markdown 组织标题、强调、引用和列表；任务列表与表格属于通用 Markdown 扩展。', en: 'Use core Markdown for headings, emphasis, quotes, and lists; task lists and tables are common Markdown extensions.' },
        source: '# 项目计划\n\n一段普通文字，支持 **粗体**、*斜体*、~~删除线~~ 和 `行内代码`。\n\n> 一段引用。\n\n- 第一项\n- 第二项\n\n1. 先整理素材\n2. 再完成初稿\n\n- [ ] 待完成\n- [x] 已完成\n\n| 名称 | 状态 |\n| :--- | ---: |\n| 草稿 | 进行中 |\n\n---\n\n分割线以上是一个 Markdown 区块。\n\n行尾反斜线可创建硬换行：\\\n下一行仍在同一段落内。',
        keywords: ['heading', 'paragraph', 'bold', 'italic', 'strikethrough', 'quote', 'list', 'task list', 'table', '标题', '段落', '粗体', '斜体', '删除线', '引用', '列表', '任务', '表格'],
        constraints: { zh: '阅读视图中的任务复选框为只读。编辑时可右键普通表格，选择「可视化编辑表格」；嵌套、不规则或超限表格请使用源码。', en: 'Task checkboxes are read-only in Reader. In edit mode, right-click an ordinary table and choose Edit Table Visually. Use source editing for nested, irregular, or oversized tables.' },
      },
      {
        id: 'links-and-anchors', category: 'basics', title: { zh: '链接与标题锚点', en: 'Links and heading anchors' },
        usage: { zh: '普通网址会自动识别；标题可使用自动锚点，也可定义稳定的显式锚点。', en: 'URLs are linkified automatically. Headings receive automatic anchors and can also define stable explicit anchors.' },
        source: '访问 [Nuvyn](https://example.com)，或链接到 [相邻笔记](./meeting-notes.md)。\n\n## 数据库事务 {#database-transaction}\n\n[跳转到本节](#database-transaction) · [自动标题锚点](#checklist)\n\n跳转到脚注[^anchor-note]。\n\n### Checklist\n\n- 核对标题 ID。\n\n[^anchor-note]: 脚注可以通过返回链接回到引用位置。',
        keywords: ['link', 'url', 'heading id', 'anchor', '网址', '标题锚点', '显式锚点'],
        constraints: { zh: '显式 ID 必须以英文字母开头，长度为 1–128；仅允许字母、数字、点、下划线、冒号和连字符。', en: 'Explicit IDs must start with an ASCII letter, be 1–128 characters long, and use only letters, digits, dots, underscores, colons, or hyphens.' },
      },
    ],
  },
  {
    id: 'extensions', title: { zh: '文本扩展', en: 'Text extensions' }, entries: [
      {
        id: 'text-extensions', category: 'extensions', title: { zh: '高亮、Emoji、脚注与定义列表', en: 'Highlight, Emoji, footnotes, and definition lists' },
        usage: { zh: '高亮、Emoji 短代码、脚注和定义列表属于通用 Markdown 扩展，支持情况取决于阅读器。', en: 'Highlighting, Emoji shortcodes, footnotes, and definition lists are common Markdown extensions; support varies across readers.' },
        source: '重要内容可以 ==高亮==，也可以写 :smile:。\n\n需要来源说明[^source]。\n\n术语\n: 一段定义。\n\n[^source]: 这是脚注内容。',
        keywords: ['mark', 'emoji', 'footnote', 'definition list', '高亮', '表情', '脚注', '定义列表'],
        constraints: { zh: '在编辑器输入冒号可补全 Emoji 名称；行内代码、代码围栏和数学公式中的短代码保持原样。', en: 'Type a colon in the editor to complete Emoji names. Shortcodes inside code spans, fences, and math remain literal.' },
      },
      {
        id: 'badge', category: 'extensions', title: { zh: '行内徽章', en: 'Inline badges' },
        usage: { zh: '使用 `:badge[文本]{类型}` 标记版本、项目状态或技术熟练度。省略类型时使用 default。', en: 'Use `:badge[Text]{type}` for versions, project status, or proficiency. Omit the type to use default.' },
        examples: [
          { title: { zh: '六种预设', en: 'Six presets' }, source: ':badge[Default] :badge[Info]{info} :badge[Success]{success} :badge[Warning]{warning} :badge[Danger]{danger} :badge[Purple]{purple}' },
          { title: { zh: '版本和项目状态', en: 'Version and project status' }, source: '## API :badge[v2.0]{info}\n\n当前状态 :badge[已完成]{success}' },
          { title: { zh: '表格中的技术熟练度', en: 'Proficiency in a table' }, source: '| 技术 | 熟练度 |\n| --- | --- |\n| KaTeX | :badge[不熟] |\n| Vue | :badge[了解]{info} |\n| VueUse | :badge[用过]{warning} |\n| Element Plus | :badge[熟悉]{success} |\n| Java | :badge[精通]{purple} |' },
        ],
        keywords: ['badge', 'version', 'status', '徽章', '版本', '状态', '熟练度'],
        constraints: { zh: '徽章内容为单行纯文本。仅支持 default、info、success、warning、danger、purple。用反斜杠转义开头的冒号可显示原语法。', en: 'Badge labels are single-line plain text. Supported types are default, info, success, warning, danger, and purple. Escape the opening colon with a backslash to show the syntax literally.' },
      },
      {
        id: 'alerts', category: 'extensions', title: { zh: 'GitHub 风格提示', en: 'GitHub-style alerts' },
        usage: { zh: '在引用块首行使用规范标记，将其呈现为轻量提示。', en: 'Use a canonical marker on the first line of a block quote to render a lightweight alert.' },
        source: '> [!NOTE]\n> 这是补充说明。\n\n> [!TIP]\n> 一个实用建议。\n\n> [!IMPORTANT]\n> 这是需要优先关注的内容。\n\n> [!WARNING]\n> 执行前先备份数据。\n\n> [!CAUTION]\n> 操作前确认目标无误。',
        keywords: ['alert', 'note', 'tip', 'important', 'warning', 'caution', '提示', '警告', '注意'],
        constraints: { zh: '仅支持大写 NOTE、TIP、IMPORTANT、WARNING、CAUTION，标记必须独占引用块首行；不支持自定义标题或折叠标记。', en: 'Only uppercase NOTE, TIP, IMPORTANT, WARNING, and CAUTION are supported. The marker must occupy the first quote line; custom titles and folded markers are not supported.' },
      },
      {
        id: 'containers', category: 'extensions', title: { zh: '容器与折叠详情', en: 'Containers and Details' },
        usage: { zh: '使用冒号围栏创建提示容器或折叠详情块。', en: 'Use colon fences to create callout containers or collapsible details.' },
        examples: [
          { title: { zh: 'Info', en: 'Info' }, source: '::: info\n补充说明信息。\n:::' },
          { title: { zh: 'Tip', en: 'Tip' }, source: '::: tip 实用建议\n使用带标题的提示。\n:::' },
          { title: { zh: 'Warning', en: 'Warning' }, source: '::: warning\n先备份重要数据。\n:::' },
          { title: { zh: 'Danger', en: 'Danger' }, source: '::: danger\n此操作不可逆。\n:::' },
          { title: { zh: '命名 Details，默认收起', en: 'Named Details, closed by default' }, source: '::: details 查看更多\n默认收起的补充内容。\n:::' },
          { title: { zh: '命名 Details，默认展开', en: 'Named Details, open by default' }, source: '::: details 查看更多 {open}\n默认展开的补充内容。\n:::' },
          { title: { zh: '无标题 Details', en: 'Untitled Details' }, source: '::: details\n无标题时显示为普通卡片，不可折叠。\n:::' },
          { title: { zh: 'GitHub Alert', en: 'GitHub Alert' }, source: '> [!NOTE]\n> 这是引用块扩展，与冒号容器的语法不同。' },
        ],
        keywords: ['info', 'tip', 'warning', 'danger', 'details', 'container', '容器', '折叠', '详情'],
        constraints: { zh: '冒号容器是 Nuvyn 自定义语法；GitHub Alert 使用引用块中的 > [!NOTE] 等通用扩展标记，两者语法和呈现方式不同。支持 info、tip、warning、danger、details；不会自动添加类型标题。命名 details 默认收起，可用 {open} 默认展开。无标题 details 是普通卡片，不可折叠。', en: 'Colon containers are Nuvyn-specific. GitHub Alerts use the common blockquote marker such as > [!NOTE]; their syntax and rendering differ. Supported types are info, tip, warning, danger, and details. No type heading is added automatically. Named Details start closed and accept {open} to start expanded. Untitled Details are plain cards, not disclosures.' },
      },
    ],
  },
  {
    id: 'code', title: { zh: '代码', en: 'Code' }, entries: [
      {
        id: 'code-fences', category: 'code', title: { zh: '代码围栏与元数据', en: 'Code fences and metadata' },
        usage: { zh: '指定语言以启用语法高亮；可设置行号、起始行号、行高亮和代码组标签。', en: 'Name a language for syntax highlighting; configure line numbers, starting line, highlighted lines, or a Code Group label.' },
        source: '```ts:line-numbers=10 {2,4-5} [example.ts]\nconst first = 1\nconst second = 2\nconst third = 3\nconst fourth = 4\nconst fifth = 5\n```\n\n```ts:no-line-numbers\nconst answer = 42\n```\n\n```ts\nconst oldValue = 1 // [!code --]\nconst newValue = 2 // [!code ++]\nconst focus = true // [!code focus]\nconst focusRange = "two lines" // [!code focus:2]\nconst important = true // [!code highlight]\n```',
        keywords: ['fence', 'syntax highlighting', 'line numbers', 'highlight ranges', 'diff', 'focus', '代码围栏', '语法高亮', '行号', '高亮行', '差异'],
        constraints: { zh: '行号起始值为 1–100000；高亮范围使用从 1 开始的行号。未知或无效元数据不会变成 HTML 属性。', en: 'Line-number starts must be 1–100000; highlight ranges use one-based line numbers. Unknown or invalid metadata is never emitted as HTML attributes.' },
      },
      {
        id: 'code-group', category: 'code', title: { zh: '代码组', en: 'Code Group' },
        usage: { zh: '将多个代码围栏放入 code-group 容器，生成可切换的代码标签。', en: 'Place multiple fenced blocks inside a code-group container to create switchable code tabs.' },
        examples: [
          { title: { zh: '带标签的代码围栏', en: 'Labeled fenced blocks' }, source: '::: code-group\n\n```java [Java]\nSystem.out.println("Hello");\n```\n\n```python [Python]\nprint("Hello")\n```\n\n:::' },
          { title: { zh: '未知语言回退为普通代码', en: 'Unknown languages fall back to plain code' }, source: '::: code-group\n\n```made-up-language [Plain text]\nThis is still a labeled, closed code fence.\n```\n\n:::' },
        ],
        keywords: ['code-group', 'tab', '代码组', '标签页'],
        constraints: { zh: '成员必须是已闭合且带非空标签的代码围栏；组内不能混入普通段落。语言不在语法高亮列表中时按普通代码显示。无效或未闭合的组保留原始内容并按普通 Markdown 处理。', en: 'Members must be closed fenced blocks with nonempty labels; ordinary paragraphs cannot appear inside the group. Languages without syntax-highlighting support fall back to plain code. Invalid or unclosed groups remain as ordinary Markdown.' },
      },
    ],
  },
  {
    id: 'layout', title: { zh: '布局', en: 'Layout' }, entries: [
      {
        id: 'flex', category: 'layout', title: { zh: 'Flex 布局', en: 'Flex layout' },
        usage: { zh: '用 flex 容器排列直接 Markdown 块。参数只接受列出的安全值。', en: 'Arrange direct Markdown blocks with a Flex container. Parameters accept only the listed safe values.' },
        examples: [
          { title: { zh: '横向排列与对齐', en: 'Row direction and alignment' }, source: '::: flex direction=row wrap=nowrap justify=space-between items=center gap=16 mobile=preserve\n\n**左侧项目**\n\n右侧项目沿主轴分布。\n\n:::' },
          { title: { zh: '纵向排列', en: 'Column direction' }, source: '::: flex direction=column gap=8\n\n第一项\n\n第二项\n\n:::' },
          { title: { zh: '换行与多行对齐', en: 'Wrapping and line alignment' }, source: '::: flex direction=row wrap=wrap justify=center items=start content=space-between gap=8 mobile=preserve\n\n短项\n\n这是一个较长的项目，会在窄屏正文中占据更多宽度。\n\n第三项\n\n:::' },
          { title: { zh: '嵌套比例与窄屏堆叠', en: 'Nested proportions and narrow stacking' }, source: ':::: flex direction=row gap=16 mobile=stack\n\n::: flex direction=column grow=2 basis=33.33%\n\n左列有较大的 grow 比例。\n\n:::\n\n::: flex direction=column grow=1 basis=33.33%\n\n右列按较小 grow 比例分配剩余空间。\n\n:::\n\n::::' },
          { title: { zh: '窄屏保留横向排列', en: 'Preserve the row on narrow screens' }, source: ':::: flex direction=row gap=16 mobile=preserve\n\n::: flex direction=column grow=1 basis=50%\n\n`mobile=preserve` 保留窄屏横向排列。\n\n:::\n\n::: flex direction=column grow=1 basis=50%\n\n第二列\n\n:::\n\n::::' },
          { title: { zh: '图片并排源码', en: 'Side-by-side image source' }, source: '::: flex direction=row gap=16 mobile=stack\n\n![架构图 A](@/attachments/images/a.png)\n\n![架构图 B](@/attachments/images/b.png)\n\n:::', preview: false },
        ],
        keywords: [
          'flexbox', 'flex 布局', '方向', '换行', '对齐', '间距',
          ...FLEX_GUIDE_PARAMETERS.flatMap((parameter) => [parameter.name, parameter.defaultValue, ...parameter.allowedValues]),
        ],
        constraints: { zh: '每个直接 Markdown 区块自动成为一个 Flex item，空行用于分隔区块；将多个区块放入嵌套 Flex 可组成一个 item，嵌套围栏使用更多冒号。direction 决定主轴；justify 对齐主轴上的项目，items 对齐每一行的交叉轴项目，content 对齐换行后多行整体。grow、shrink、basis、self、order 控制当前容器作为父级 Flex 项时的尺寸和顺序。窄阅读区域默认纵向堆叠，mobile=preserve 保留方向。图片示例仅显示源码，不访问用户附件。不接受任意 CSS、calc() 或 var()。', en: 'Each direct Markdown block becomes a Flex item; blank lines separate blocks. Nest another Flex to group blocks as one item, using more colons for its fence. direction sets the main axis; justify aligns items on that axis, items aligns items on each line’s cross axis, and content aligns wrapped lines as a group. grow, shrink, basis, self, and order control this container as an item in its parent. Narrow articles stack by default; mobile=preserve keeps the authored direction. The image example is source-only and does not access user attachments. Arbitrary CSS, calc(), and var() are not accepted.' },
      },
    ],
  },
  {
    id: 'math-diagrams', title: { zh: '公式与图表', en: 'Math and diagrams' }, entries: [
      {
        id: 'math', category: 'math-diagrams', title: { zh: '数学公式', en: 'Math formulas' },
        usage: { zh: '使用单个美元符号写行内公式，使用双美元符号写块级公式。', en: 'Use single dollar delimiters for inline formulas and double dollars for display formulas.' },
        source: '圆的面积为 $A=\\pi r^2$。\n\n字面美元金额写作 \\$100，不会被当作公式。\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2},\\qquad\n\\begin{bmatrix}1 & 2\\\\3 & 4\\end{bmatrix}\n$$',
        keywords: ['katex', 'latex', 'formula', 'math', '公式', '数学', '积分'],
        constraints: { zh: '使用 KaTeX 支持的 LaTeX 子集；不提供 MathJax、公式编号或用户自定义全局宏。代码中的美元符号保持原样。', en: 'Uses the KaTeX-supported LaTeX subset; MathJax, equation numbering, and user-defined global macros are not provided. Dollar signs in code remain literal.' },
      },
      {
        id: 'mermaid', category: 'math-diagrams', title: { zh: 'Mermaid 流程图', en: 'Mermaid diagrams' },
        usage: { zh: '在 mermaid 代码围栏中编写图表语法，阅读视图会挂载真实图表。', en: 'Write diagram syntax in a mermaid fence; Reader mounts the rendered diagram.' },
        source: '```mermaid\nflowchart LR\n  Draft --> Review --> Archive\n```\n\n```mermaid\nsequenceDiagram\n  Alice->>Bob: Send a draft\n  Bob-->>Alice: Review complete\n```\n\n```mermaid\nclassDiagram\n  class Note {\n    +title: string\n    +save()\n  }\n```',
        keywords: ['flowchart', 'sequence', 'diagram', '流程图', '时序图'],
        constraints: { zh: '围栏信息仅填写 mermaid，附加行号等元数据时按普通代码处理。图表使用 strict 安全模式。', en: 'Use mermaid alone in the fence info. Adding metadata such as line numbers renders ordinary code. Diagrams use strict security mode.' },
      },
      {
        id: 'markmap', category: 'math-diagrams', title: { zh: 'Markmap 思维导图', en: 'Markmap mind map' },
        usage: { zh: '在 markmap 围栏内用 Markdown 标题和列表组织大纲。', en: 'Use Markdown headings and lists inside a markmap fence to create an outline.' },
        source: '```markmap\n# 项目\n## 研究\n- 用户访谈\n## 交付\n- 文档\n```',
        keywords: ['mind map', 'outline', '思维导图', '大纲'],
        constraints: { zh: '围栏信息仅填写 markmap，附加元数据时按普通代码处理。阅读器支持交互，静态导出保留图形。', en: 'Use markmap alone in the fence info. Adding metadata renders ordinary code. Reader supports interaction, and static exports preserve the diagram.' },
      },
    ],
  },
  {
    id: 'links-resources', title: { zh: '知识链接与资源', en: 'Knowledge links and resources' }, entries: [
      {
        id: 'wiki-links', category: 'links-resources', title: { zh: 'Wiki 链接', en: 'Wiki links' },
        usage: { zh: '使用双中括号链接 Vault 中的笔记，可指定显示文字和标题锚点。', en: 'Use double brackets to link Vault notes, with an optional display label and heading anchor.' },
        source: '[[inbox/example]]\n\n[[inbox/example|可读名称]]\n\n[[inbox/example#database-transaction|数据库事务]]',
        keywords: ['wiki link', 'vault', 'backlink', 'knowledge', '笔记链接', '知识链接', '反向链接'],
        constraints: { zh: '指南预览将目标作为不存在的示例处理，不会搜索、读取或打开实际 Vault 文档。', en: 'The guide preview treats its target as missing and never searches, reads, or opens a real Vault document.' },
      },
      {
        id: 'board-embed', category: 'links-resources', title: { zh: 'Board 图形引用', en: 'Board embeds' },
        usage: { zh: '在 Board 菜单中选择「复制笔记引用」，将引用粘贴到笔记独立行，阅读视图会显示已保存图形。', en: 'Choose Copy Note reference in the Board menu and paste it on its own line to display the saved drawing in Reader.' },
        source: '![系统图](board:00000000-0000-4000-8000-000000000001)',
        keywords: ['board', 'embed', 'excalidraw', '白板', '画布', '嵌入'],
        preview: false,
        constraints: { zh: '预览会读取真实 Board 数据，因此指南只展示源码，不执行引用。', en: 'Previewing would read a real Board, so the guide shows the source only and does not execute the reference.' },
      },
      {
        id: 'vault-images', category: 'links-resources', title: { zh: 'Vault 图片与资源', en: 'Vault images and assets' },
        usage: { zh: '用 Markdown 图片语法引用 Vault 图片；相对路径从当前笔记解析，@/ 从 Vault 根目录解析。可通过插入图片控件、拖放或粘贴上传图片。', en: 'Use Markdown image syntax for Vault images. Relative paths resolve from the Note; @/ starts at the Vault root. Upload images with Insert image, drag-and-drop, or paste.' },
        source: '![架构图](../attachments/images/architecture.png)\n\n![Vault 根目录图片](@/attachments/images/cover.webp)',
        preview: false,
        keywords: ['image', 'attachment', 'picture', '图片', '附件', '资源引用'],
        constraints: { zh: '实际图片由认证资源管线读取。指南仅展示源码，不请求用户 Vault 图片或扫描附件。', en: 'Images use the authenticated resource pipeline. The guide shows source only and never requests Vault images or scans attachments.' },
      },
      {
        id: 'snippet', category: 'links-resources', title: { zh: 'Snippet 代码片段', en: 'Snippet' },
        usage: { zh: '引用 Vault 代码文件的全部内容、多段行范围或命名区域；支持显式语言、行号、标签和 Vault 根路径。', en: 'Include a Vault code file, multiple line ranges, or a named region; explicit language, line numbers, labels, and Vault-root paths are supported.' },
        examples: [
          { title: { zh: 'Vault 根路径：完整文件', en: 'Vault-root path: whole file' }, source: '<<< @/markdown-guide/example.ts' },
          { title: { zh: '相对路径：单段范围', en: 'Relative path: one range' }, source: '<<< ./example.ts{2-4 typescript:line-numbers=10} [完整函数]' },
          { title: { zh: '多段与开放范围', en: 'Multiple and open-ended ranges' }, source: '<<< @/markdown-guide/example.ts{2-3,7}\n<<< @/markdown-guide/example.ts{2,}' },
          { title: { zh: '命名区域', en: 'Named region' }, source: '源文件 example.ts：\n\n```ts\n' + greetingRegion + '\n```\n\n引用此区域：\n\n<<< ./example.ts#greeting' },
        ],
        keywords: ['snippet', 'code file', 'line range', 'region', '代码片段', '代码文件', '行范围'],
        constraints: { zh: '示例只由指南内存中的只读固定资源解析。实际笔记必须引用 Vault 内允许的代码文件类型。', en: 'The preview resolves only a fixed read-only in-memory guide fixture. Notes can reference only supported code-file types in the Vault.' },
      },
      {
        id: 'include', category: 'links-resources', title: { zh: 'Include 引入 Markdown', en: 'Include Markdown' },
        usage: { zh: '在当前 Markdown 位置展开另一个 Markdown 文件的正文，支持相对路径、Vault 根路径及受限的嵌套引用。', en: 'Expand another Markdown file’s body in place, with relative or Vault-root paths and bounded nested includes.' },
        examples: [
          { title: { zh: 'Vault 根路径', en: 'Vault-root path' }, source: '<!--@include: @/markdown-guide/part.md-->' },
          { title: { zh: '相对路径', en: 'Relative path' }, source: '<!--@include: ./part.md-->' },
          { title: { zh: '嵌套 Include', en: 'Nested Include' }, source: '<!--@include: @/markdown-guide/chapters/part.md-->' },
        ],
        keywords: ['include', 'transclusion', 'reuse', '引入', '复用', '嵌入 Markdown'],
        constraints: { zh: '相对路径从包含指令所在文件解析，嵌套 Include 的相对路径从被引入文件的目录解析。循环、缺失或无权访问的资源显示错误占位；展开受递归深度和总大小限制。示例只读取指南内存中的固定资源。', en: 'Relative paths resolve from the file containing the directive; nested relative paths resolve from the included file. Cycles, missing resources and inaccessible resources show an error placeholder; recursion depth and total expansion size are bounded. The examples read only fixed in-memory guide resources.' },
      },
    ],
  },
  {
    id: 'editor', title: { zh: '编辑器', en: 'Editor' }, entries: [
      {
        id: 'editor-tips', category: 'editor', title: { zh: '编辑器提示与快捷补全', en: 'Editor hints and completions' },
        usage: { zh: '在空白行输入 `/` 打开模板菜单，搜索命令后用 Tab / Shift+Tab 移动占位符；输入 `[[` 补全 WikiLink，输入 `:` 补全 Emoji。Monaco 会对 Flex 参数、Code Group 结构及 Snippet / Include 指令提供非阻塞语法诊断。编辑器可折叠标题和代码围栏，阅读器的结构折叠用于标题章节；按 Cmd/Ctrl+S 保存、Cmd/Ctrl+W 关闭标签、Cmd/Ctrl+P 打开搜索、Cmd/Ctrl+B 切换文件面板。', en: 'Type `/` on a blank line to open templates, search for a command, and use Tab / Shift+Tab to move through placeholders. Type `[[` for WikiLink completion and `:` for Emoji completion. Monaco provides non-blocking diagnostics for Flex parameters, Code Group structure, and Snippet / Include directives. The editor folds headings and code fences. Reader’s structural folding applies to heading sections. Use Cmd/Ctrl+S to save, Cmd/Ctrl+W to close a tab, Cmd/Ctrl+P to search, and Cmd/Ctrl+B to toggle Files.' },
        keywords: ['monaco', 'slash command', 'completion', 'tab', 'shift tab', 'syntax hint', 'diagnostic', 'folding', 'keyboard shortcuts', 'Monaco', '斜杠命令', '补全', '占位符', '语法提示', '诊断', '折叠', '快捷键'],
        constraints: { zh: '参数、围栏及资源提示是非阻塞的；它们不会自动改写文档，也不代表运行时文件、权限或渲染一定可用。', en: 'Parameter, fence, and resource hints are non-blocking. They do not rewrite documents or guarantee that a resource, permission, or runtime render will be available.' },
      },
      {
        id: 'quick-commands', category: 'editor', title: { zh: '快捷命令', en: 'Quick commands' },
        usage: { zh: '在空白行输入斜杠，搜索命令名称或中文说明；选中后使用 Tab / Shift+Tab 移动模板占位符。', en: 'Type a slash on a blank line and search by command name or description. Use Tab / Shift+Tab to move through template placeholders.' },
        articleBody: { zh: slashCommandTable('zh'), en: slashCommandTable('en') },
        keywords: MARKDOWN_SLASH_COMMANDS.flatMap((command) => [
          command.label,
          command.detail,
          slashCommandDescriptions[command.label]?.zh ?? command.detail,
          slashCommandDescriptions[command.label]?.en ?? command.detail,
        ]),
      },
    ],
  },
]

export function getMarkdownGuideCategories(locale: MarkdownGuideLocale): MarkdownGuideCategory[] {
  return definitions.map((category) => ({
    id: category.id,
    title: category.title[locale],
    entries: category.entries.map((entry) => ({
      id: entry.id,
      category: entry.category,
      title: entry.title[locale],
      usage: entry.usage[locale],
      keywords: [
        ...entry.keywords,
        entry.title.zh,
        entry.title.en,
        entry.usage.zh,
        entry.usage.en,
        category.title.zh,
        category.title.en,
      ],
      ...(entry.constraints ? { constraints: entry.constraints[locale] } : {}),
      ...(entry.articleBody ? { articleBody: entry.articleBody[locale] } : {}),
      examples: entry.examples
        ? entry.examples.map((example) => ({ ...example, title: example.title[locale] }))
        : entry.source ? [{ title: '', source: entry.source, preview: entry.preview }] : [],
    })),
  }))
}

export function searchMarkdownGuide(
  categories: readonly MarkdownGuideCategory[],
  query: string,
): MarkdownGuideEntry[] {
  const normalizedQuery = query.normalize('NFKC').trim().toLocaleLowerCase()
  const entries = categories.flatMap((category) => category.entries)
  if (!normalizedQuery) return entries
  return entries.filter((entry) => [
    entry.title,
    entry.usage,
    entry.articleBody ?? '',
    ...entry.examples.flatMap((example) => [example.title, example.source]),
    entry.constraints ?? '',
    ...entry.keywords,
  ].join('\n').normalize('NFKC').toLocaleLowerCase().includes(normalizedQuery))
}

function markdownFence(source: string, language: string): string {
  const longestRun = Math.max(0, ...Array.from(source.matchAll(/`+/gu), (match) => match[0].length))
  const fence = '`'.repeat(Math.max(3, longestRun + 1))
  return `${fence}${language}\n${source}\n${fence}`
}

function flexParametersMarkdown(locale: MarkdownGuideLocale): string {
  const header = locale === 'zh'
    ? '| 参数 | 用途 | 合法取值 | 默认值 |\n| --- | --- | --- | --- |'
    : '| Parameter | Purpose | Allowed values | Default |\n| --- | --- | --- | --- |'
  return [header, ...FLEX_GUIDE_PARAMETERS.map((parameter) => (
    `| \`${parameter.name}\` | ${flexParameterPurposes[parameter.name][locale]} | ${parameter.allowedValues.map((value) => `\`${value}\``).join(', ')} | \`${parameter.defaultValue}\` |`
  ))].join('\n')
}

export function getMarkdownGuideReference(entry: MarkdownGuideEntry, locale: MarkdownGuideLocale): string {
  return entry.id === 'flex' ? flexParametersMarkdown(locale) : entry.articleBody ?? ''
}

export function getMarkdownGuideSource(example: MarkdownGuideExample): string {
  return markdownFence(example.source, 'md')
}

const guideResources: Record<string, { kind: 'snippet' | 'include'; content: string }> = {
  'markdown-guide/example.ts': {
    kind: 'snippet',
    content: greetingRegion + '\n\nexport const answer = 42\n',
  },
  'markdown-guide/part.md': {
    kind: 'include',
    content: '## Included section\n\nThis content comes from a fixed in-memory guide fixture.\n',
  },
  'markdown-guide/chapters/part.md': {
    kind: 'include',
    content: '## Included chapter\n\n<!--@include: ./nested.md-->\n',
  },
  'markdown-guide/chapters/nested.md': {
    kind: 'include',
    content: '### Nested section\n\nRelative Include paths resolve from the file that contains the directive.\n',
  },
}

export const markdownGuideSourcePath = 'markdown-guide/index.md'

/** Guide examples can read only these fixed in-memory resources. */
export const markdownGuideResourceResolver: MarkdownResourceResolver = {
  async read(request: MarkdownResourceReadRequest) {
    const resource = guideResources[request.path]
    if (!resource || resource.kind !== request.kind || request.signal?.aborted) throw new MarkdownResourceError()
    return { kind: request.kind, path: request.path, content: resource.content }
  },
}

/** Wiki links render as missing examples; they never resolve against the live Vault. */
export const markdownGuideWikiResolver: WikiResolver = () => ({ target: null })
