# Nuvyn 软件熵治理 Phase 2A：共享 Markdown 基础层验收

**实施基准：** `a6cae8dcad189e8f0137e51e25b78173ed5789b3`（开工时远端 main）。Phase 1 是 `95c9011`（CI #462，16/16）；之间只合入了 SVG / Bundle 诊断热修，单独计量。发布基线仍为 Alpha.21、SQLite v65。

**边界：** 移动纯模块、调整调用路径和类型归属。不改语法算法、Markdown-it 插件顺序、错误策略、UI、数据库、API 字段、Bundle 协议、依赖版本或发布配置。未提交、推送、发布或进入 Phase 2B。

## 迁移结果

| 原路径（均在 `src/lib/`） | 新路径 | 共享契约 |
| --- | --- | --- |
| `markdownInlineSource.ts` | `shared/markdown/markdownInlineSource.ts` | 纯原始文本所有权、转义、代码跨度与 UTF-16 偏移；只接收 parser/token 契约。 |
| `fenceMeta.ts` | `shared/markdown/fenceMeta.ts` | 语言、行号、高亮、参数、预算和 Code Group 所需 fence 元数据。 |
| `boardReferences.ts` | `shared/markdown/boardReferences.ts` | 纯 Board 引用字符串/ID 检查，不读取真实场景或资源。 |
| `markdownHeadings.ts` | `shared/markdown/markdownHeadings.ts` | Markdown-it 的标题及显式 ID 规则；无 DOM，同一规则用于 Reader、TOC 和分析。 |
| `frontmatter.ts` | `shared/markdown/frontmatter.ts` | 原文/BOM/换行/正文、YAML 和 Reader 合成标题的行号语义；沿用现有 `yaml`。 |
| `slug.ts` | `shared/slug.ts` | 通用文件名规范化，非 Markdown 专属；为 UI、Note Import 与 Bundle 共用。 |

六个文件与基准逐字节一致。旧路径没有实现或转发；真实运行、测试和 mock 引用已使用既有的相对路径/扩展名约定指向新位置。文档的历史证据仍保留原位置。History 的 `DiffOpKind`、`DiffOp`、`FileDiff` 原样移入既有的 `shared/file-diff.ts`，浏览器直接使用共享类型，服务端原有公开出口不变。其他 History DTO 没有改动。

## 部署与量化

~~~text
之前：Reader / Editor ──→ src/lib/ 语法与适配器 ←── server
现在：Reader / Editor ──→ shared/markdown/、shared/slug.ts ←── server
      Reader / Editor ──→ src/lib/ 剩余混合模块 ←── server
~~~

现有生产 `shared/` COPY 已覆盖六项；Dockerfile 只移除六条对应 `src/lib` COPY。余下 10 项：`markdownResources`、`markdownDependencies`、`noteMarkdownParser`、`wikiLinks`、`markdownContainers`、`markdownCodeGroups`、`callouts`、`math`、`emoji`、`generated/emojiData`。首两项仍有服务端直接运行时调用，其余是 parser 的传递边与生成数据。未扩大镜像源码范围，也没改入口、挂载或权限。

| 指标 | Phase 1 | 热修后实施基准 | Phase 2A | 本阶段 Δ |
| --- | ---: | ---: | ---: | ---: |
| 生产源码文件 | 711 | 712 | 712 | 0 |
| 生产有效行 | 157,612 | 157,750 | 157,751 | +1 |
| 测试有效行 | 165,717 | 165,886 | 165,886 | 0 |
| 直接运行 / 开发依赖 | 42 / 16 | 42 / 16 | 42 / 16 | 0 |
| 静态运行时循环组 | 2 | 2 | 2 | 0 |
| Server → src 值导入 / 值再导出 | 23 / 1 | 23 / 1 | 15 / 1 | −8 / 0 |
| Server → src 显式 type-only（含类型再导出） | 12 | 12 | 11 | −1 |
| Shared → src 显式 type-only | 1 | 1 | 0 | −1 |
| Docker 手工前端 COPY | 16 | 16 | 10 | −6 |

沿用 Phase 0/1 范围，仅重算变动文件的有效行（TypeScript 扫描、Vue SFC 分块、排除独占注释/空白/生成 Emoji/私人 Vault）。SVG 热修独立贡献 +1 生产文件、+138 生产有效行、+169 测试有效行；移动本身不计行数削减。架构使用 TS AST 提取相对路径静态值/type-only/字面量动态 import 与 require，区分测试/生成叶子，用 Tarjan 对比两边。没有新增反向运行时边；两个静态环仍为 Note 事务/日志/附件/元数据与 AI profiles/settings。无新增检查平台、维护脚本或阻断式 CI gate。

## 等价与验证

基准和候选用相同合成语料对跑，13 个输出分组的 SHA-256 逐项一致：Token、Markdown-it 字符串 HTML、Direct 引用和 UTF-16 位置、Expanded 依赖/标题 IDs、Include 范围和 provenance、Bundle 图、导航诊断、改写原文及资源摘要、Frontmatter、Fence、Slug、Board 引用、History Diff。语料包含中文、BOM/CRLF、重复及显式标题、WikiLink、reference-style 图片、Include/Snippet、Board SVG、Callout、Emoji/Math、容器、Code Group。没有刷新快照。

- **通过：** 30 个定向 Vitest 文件、573 个用例；客户端/服务端 TypeScript、生产 Vite 构建。测试覆盖 Reader/Guide/HTML、普通 Note Import、Markdown/Folder Bundle 与 SVG 热修回归、Note Move/Batch、附件引用、Knowledge Integrity 和 History Diff。
- **浏览器：** 52 个定向 Chromium 149 场景全部通过，涵盖 Reader/Editor、Markdown Guide、标题导航、Include/Snippet、Markdown/HTML/PDF、Bundle 与 Folder Bundle、键盘/触摸移动、真实归档和 SVG 显示。使用同测试配置及覆盖面，仅在临时配置指向本地 Chromium；未更改断言或快照。
- **通过：** 按生产 Dockerfile 的文件清单组装隔离目录，以锁文件仅安装生产依赖（`npm ci --omit=dev`），启动真实 `server/prod.ts`。验证匿名拒绝、认证、普通 Markdown 预检/导入、Markdown Bundle 校验/导入、Folder Bundle inventory/校验/导入、SVG `.07` 保留及 Knowledge Integrity。
- **未运行：** 云端没有 Docker/Podman，未构建镜像、启动真实容器或跑 Docker SIGKILL 恢复 smoke；隔离 Node 不能替代这些。未执行本阶段 GitHub Actions、全量本地与 macOS 视觉矩阵。正式提交必须跑完整 CI，含真实 Docker smoke。

保留已合并的 SVG 热修和原测试；未修改 ZIP 预算、SHA-256、Raster/SVG 规则、导入日志 v1/v2/v3、Pending Fence、Stable Document ID、Bundle Origin、附件所有权、原子写及恢复。没有接触实际用户 Vault、生产记录或 NAS。

## Phase 2B 清单

| 模块 | 责任与阻塞项 |
| --- | --- |
| `markdownResources` | 路径/指令/选区、resolver 合同、Include 扩展预算和 provenance；混有 Reader 资源 URL 构建和 Diary 路径过滤。先划清纯解析、URL 和服务端授权读取，不改变 fail-closed。 |
| `wikiLinks` | WikiLink/普通链接识别、Token 与字符串 HTML、自定义来源信息；内部依赖资源路径及行内定位。DOM 交互是独立 Reader 适配器。 |
| `markdownDependencies` | 生产 parser 的 Direct/Expanded/Portable 分析；依赖 reference definition 胜出规则、source-map、Include/Snippet、Board 与资源 resolver。不得用替代规则复刻。 |
| `noteMarkdownParser` | Markdown-it 配置、插件注册和顺序、Token/env、字符串 Renderer。字符串 HTML 不等于 DOM；Shiki、Editor 与浏览器交互仍留外层。 |
| `markdownContainers`、`markdownCodeGroups` | 纯语法与字符串输出加作用域/扫描预算；Code Group 与容器注册和 fence metadata 耦合，适合随 parser 图评估。 |
| `callouts`、`math` | Token 改写、字符串及占位输出；DOM 接管仍是浏览器职责。 |
| `emoji`、`generated/emojiData` | Suggestions/shortcode 查表与生成数据叶；后续一起迁移生成路径，不重复存放或手改。 |

**ER-01：Partially Resolved。** 下一步先确定 parser、resource/resolver 与字符串 Renderer 的契约及同源 parity，再减少剩余跨层边与 COPY。ER-02 等其余 Finding 保持原状态。

## 附录 A：全部剩余生产反向依赖

| 源位置 | 类型 | 目标 |
| --- | --- | --- |
| `server/ai/chat.ts:36` | type-import | `src/composables/vault/aiLiveContext.ts` |
| `server/ai/compaction.ts:4` | type-import | `src/lib/ai-api.ts` |
| `server/ai/live-context.ts:32` | type-import | `src/composables/vault/aiLiveContext.ts` |
| `server/ai/live-context.ts:33` | type-import | `src/components/vault/tabs.ts` |
| `server/ai/live-context.ts:34` | type-import | `src/composables/vault/draft-recovery/draftRecoveryDecision.ts` |
| `server/ai/messages.ts:28` | type-import | `src/lib/ai-api.ts` |
| `server/ai/routes.ts:71` | type-import | `src/lib/ai-api.ts` |
| `server/ai/sessions.ts:6` | type-import | `src/lib/ai-api.ts` |
| `server/ai/tool-safety.ts:41` | type-import | `src/composables/vault/aiLiveContext.ts` |
| `server/attachments/references.ts:25` | import | `src/lib/markdownResources.ts` |
| `server/folderBundleInventory.ts:7` | import | `src/lib/markdownResources.ts` |
| `server/knowledgeIntegrity.ts:11` | import | `src/lib/markdownDependencies.ts` |
| `server/knowledgeIntegrity.ts:14` | import | `src/lib/markdownResources.ts` |
| `server/markdownResources.ts:12` | import | `src/lib/markdownResources.ts` |
| `server/markdownResources.ts:18` | reexport | `src/lib/markdownResources.ts` |
| `server/noteBundleGraph.ts:4` | import | `src/lib/markdownDependencies.ts` |
| `server/noteBundleJournal.ts:4` | import | `src/lib/markdownResources.ts` |
| `server/noteBundleManifest.ts:11` | import | `src/lib/markdownResources.ts` |
| `server/noteBundleOrigin.ts:3` | import | `src/lib/markdownDependencies.ts` |
| `server/noteBundleRewrite.ts:6` | import | `src/lib/markdownDependencies.ts` |
| `server/noteBundleRewrite.ts:7` | import | `src/lib/markdownResources.ts` |
| `server/noteImportReferences.ts:4` | import | `src/lib/markdownDependencies.ts` |
| `server/noteRelocationReferences.ts:6` | import | `src/lib/markdownDependencies.ts` |
| `server/noteRelocationReferences.ts:7` | import | `src/lib/markdownResources.ts` |
| `server/routes/noteBatch.ts:11` | import | `src/lib/markdownDependencies.ts` |
| `server/routes/posts.ts:8` | type-import | `src/lib/api.ts` |
| `server/tree.ts:6` | type-import | `src/lib/api.ts` |

测试专用 server → src：30 个语句，不计入生产反向边或循环。生产 Shared → src、Shared → server、Src → server 静态/字面量边均为 0。

## 附录 B：迁移前逐模块审计

公开导出包括类型及测试辅助。调用文件数按生产 src/server、测试去重；依赖无 Node-only / DOM API 的六个模块可以逐字节迁移。其他模块的职责、适配和传递风险见 Phase 2B 清单。

| 模块 | 公开导出 | 直接依赖（T 表示 type-only） | 调用文件（浏览/服/测） |
| --- | --- | --- | --- |
| `markdownInlineSource` | `MarkdownCodeInlineSourceRange`、`MarkdownInlineSourceRange`、`MarkdownInlineSourceChild`、`MarkdownInlineSourceOwnership`、`MarkdownInlineSourceParser`、`normalizeMarkdownCodeInlineSource`、`findMarkdownCodeInlineSourceRanges`、`findMarkdownInlineSourceOwnership` | 无 | 2/1/1 |
| `fenceMeta` | `FenceSpecial`、`FenceLineNumbers`、`FenceMeta`、`MAX_LINE_NUMBER_START`、`MAX_HIGHLIGHT_RANGE_LINE`、`MAX_HIGHLIGHT_EXPANSION_WORK`、`parseFenceMeta`、`getFenceMetaHighlightRaw` | 无 | 4/0/3 |
| `boardReferences` | `parseBoardReference`、`createBoardReference` | 无 | 5/3/1 |
| `slug` | `SLUG_RE`、`isSlugSegment`、`toLocalSlug` | 无 | 4/2/0 |
| `markdownHeadings` | `slugifyNuvynHeading`、`slugifyHeadingWithState`、`markdownHeadingsPlugin`、`__testing__` | `markdown-it` | 1/0/1 |
| `frontmatter` | `ParsedDoc`、`parseDoc`、`markdownBodyForRender` | `yaml` | 6/2/1 |
| `markdownResources` | `MAX_SNIPPET_BYTES`、`MAX_INCLUDE_BYTES`、`MAX_EXPANDED_MARKDOWN_BYTES`、`MAX_INCLUDE_DEPTH`、`MAX_SELECTED_LINE`、`MarkdownResourceKind`、`MarkdownResourceReadRequest`、`MarkdownResourceReadResult`、`MarkdownResourceResolver`、`MarkdownResourceError`、`SNIPPET_EXTENSIONS`、`IMAGE_MIME_BY_EXTENSION`、`ResourceRange`、`ResourceSelection`、`ResourceDirective`、`ExpandedMarkdown`、`MarkdownResourceExpansionEvent`、`MarkdownResourceExpansionIssue`、`resolveLogicalResourceReference`、`resourceExtension`、`isAllowedResourcePath`、`imageMimeTypeForPath`、`markdownResourceImageUrl`、`parseResourceRanges`、`parseMarkdownResourceDirective`、`collectDirectResourceDirectives`、`expandMarkdownResources`、`__testing__` | `T:markdown-it`、`./markdownInlineSource`、`../../shared/diaryProtocol` | 12/8/8 |
| `wikiLinks` | `WikiLinkResolutionContext`、`Resolver`、`WikiLinkOptions`、`WikiLinkEnv`、`EXTERNAL_LINK_PROVENANCE_ATTR`、`getDeferredWiki`、`parseInternalMarkdownHref`、`wikiLinkPlugin`、`__testing__` | `markdown-it`、`./markdownResources`、`./markdownInlineSource` | 11/0/4 |
| `markdownDependencies` | `MarkdownDependencyAnalysis`、`PortableMarkdownReference`、`analyzeMarkdownDependencies`、`MarkdownRewriteRange`、`DirectMarkdownReference`、`DirectMarkdownAnalysis`、`analyzeDirectMarkdownReferences` | `T:markdown-it`、`T:markdown-it/lib/token.mjs`、`T:markdown-it/lib/parser_block.mjs`、`markdown-it/lib/rules_block/reference.mjs`、`T:markdown-it/lib/parser_inline.mjs`、`markdown-it/lib/rules_inline/link.mjs`、`markdown-it/lib/rules_inline/image.mjs`、`T:../../shared/knowledgeIntegrity`、`./frontmatter`、`./noteMarkdownParser`、`./markdownResources`、`./wikiLinks` | 2/7/5 |
| `noteMarkdownParser` | `createNoteMarkdownParser` | `markdown-it`、`T:markdown-it/lib/index.mjs`、`markdown-it-task-lists`、`markdown-it-anchor`、`markdown-it-footnote`、`markdown-it-deflist`、`markdown-it-mark`、`@mdit/plugin-emoji`、`./wikiLinks`、`./callouts`、`./markdownContainers`、`./markdownCodeGroups`、`./math`、`./emoji`、`./markdownHeadings` | 2/0/2 |
| `markdownContainers` | `MarkdownContainerType`、`FLEX_GAPS`、`MARKDOWN_BLOCK_SCAN_BUDGET`、`FLEX_GUIDE_PARAMETERS`、`FencedCodeOpening`、`parseFlexOptions`、`parseFencedCodeOpening`、`findFencedCodeEnd`、`findClosingLine`、`markdownContainersPlugin`、`__testing__` | `T:markdown-it`、`markdown-it/lib/common/html_blocks.mjs`、`markdown-it/lib/common/html_re.mjs`、`T:markdown-it/lib/rules_block/state_block.mjs` | 5/0/3 |
| `markdownCodeGroups` | `readCodeGroupMembers`、`markdownCodeGroupsPlugin`、`__testing__` | `T:markdown-it`、`T:markdown-it/lib/rules_block/state_block.mjs`、`./markdownContainers`、`./fenceMeta` | 3/0/0 |
| `callouts` | `CALLOUT_TYPES`、`CalloutType`、`calloutPlugin` | `markdown-it`、`T:markdown-it/lib/rules_core/state_core.mjs` | 1/0/1 |
| `math` | `mathPlugin` | `markdown-it`、`T:markdown-it/lib/rules_block/state_block.mjs`、`T:markdown-it/lib/rules_inline/state_inline.mjs` | 4/0/0 |
| `emoji` | `EmojiEntry`、`MAX_EMOJI_SUGGESTIONS`、`emojiEntries`、`emojiDefinitions`、`normalizeEmojiName`、`rankEmojiSuggestions` | `./generated/emojiData` | 2/0/1 |
| `generated/emojiData` | `EMOJI_SOURCE_REVISION`、`EMOJI_SOURCE_REVISION_DATE`、`EMOJI_GENERATOR_VERSION`、`GeneratedEmojiEntry`、`EMOJI_ENTRIES` | 无 | 1/0/1 |

### 六个迁移模块直接调用文件

- **markdownInlineSource**：`server/attachments/references.ts`、`src/lib/__tests__/markdownInlineSource.test.ts`、`src/lib/markdownResources.ts`、`src/lib/wikiLinks.ts`。
- **fenceMeta**：`src/lib/__tests__/fenceMeta.test.ts`、`src/lib/__tests__/markdownGuide.test.ts`、`src/lib/__tests__/shiki.test.ts`、`src/lib/markdown.ts`、`src/lib/markdownCodeGroups.ts`、`src/lib/markdownSyntaxDiagnostics.ts`、`src/lib/shiki.ts`。
- **boardReferences**：`server/attachments/references.ts`、`server/knowledgeIntegrity.ts`、`server/noteBundleManifest.ts`、`src/components/board/BoardEmbed.vue`、`src/composables/useBoardEmbedMount.ts`、`src/lib/__tests__/boardReferences.test.ts`、`src/lib/markdown.ts`、`src/lib/markdownBundle.ts`、`src/views/BoardEditorView.vue`。
- **slug**：`server/noteBundlePlan.ts`、`server/noteImportPlan.ts`、`src/components/vault/FileTree.vue`、`src/components/vault/TreeRow.vue`、`src/composables/vault/useEditorTabs.ts`、`src/views/VaultView.vue`。
- **markdownHeadings**：`src/lib/__tests__/markdownGuide.test.ts`、`src/lib/noteMarkdownParser.ts`。
- **frontmatter**：`server/knowledgeIntegrity.ts`、`server/routes/posts.ts`、`src/components/vault/EditorPane.vue`、`src/components/vault/__tests__/MonacoEditorPane.test.ts`、`src/composables/vault/useMarkdownRender.ts`、`src/lib/integrityReferenceLocation.ts`、`src/lib/markdown.ts`、`src/lib/markdownDependencies.ts`、`src/lib/pdfExport.ts`。

直接重定向 32 个调用文件（含 6 个测试文件）；另更新 History Diff 的类型调用和源文件路径注释。
