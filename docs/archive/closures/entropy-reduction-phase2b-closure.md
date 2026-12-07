# Nuvyn 软件熵治理 Phase 2B：依赖边界恢复

**状态：Implementation Complete / Pending CI。** 开工核对 `main`、远程与本地基准均为 `7fced0f70f68c7d1365559241897bde4b698be8c`；基准 [CI #465](https://github.com/tangxiangxiang/nuvyn/actions/runs/47779122095/attempts/2) 在同一提交的 Draft Store 重跑后 16/16。该结果不是本候选的 CI 结果。基准含 SVG 透明度/Bundle 诊断热修和 Phase 2A，共用 SQLite v65。此候选未提交、推送、发布或部署，等待 Owner 审查。

## 迁移清单

下表路径前缀分别为 `src/lib/` 和 `shared/markdown/`。无旧路径代理、无重复实现、无模块职责拆分。

| 批次 | 原路径 → 新路径（相对上述前缀） | 边界与等价证据 |
| --- | --- | --- |
| 1 | `markdownContainers.ts` → `markdownContainers.ts` | 容器与 Flex、扫描预算、嵌套和字符串渲染；逐字节相同。 |
| 1 | `markdownCodeGroups.ts` → `markdownCodeGroups.ts` | 组成员/作用域/Token/渲染；只调整已有 fenceMeta import。 |
| 1 | `callouts.ts` → `callouts.ts`；`math.ts` → `math.ts` | Callout token、样式所需标记和数学占位；两文件逐字节相同。 |
| 1 | `emoji.ts` → `emoji.ts`；`generated/emojiData.ts` → `generated/emojiData.ts` | 定义、Unicode、搜索排序与上限；两文件逐字节相同。 |
| 2 | `markdownResources.ts` → `markdownResources.ts` | Resolver/Error、指令、路径/MIME、范围、预算、展开和来源；只调整两个 import 路径。 |
| 2 | `wikiLinks.ts` → `wikiLinks.ts` | Wiki/Markdown/Reference 定义、deferred Token、锚点、来源和 HTML；只调整行内 ownership import。 |
| 3 | `noteMarkdownParser.ts` → `noteMarkdownParser.ts` | 唯一 `createNoteMarkdownParser`；只调整 headings import。 |
| 3 | `markdownDependencies.ts` → `markdownDependencies.ts` | Direct/Expanded/Portable、`MarkdownRewriteRange`、诊断/source-map；只调整两个 import。 |

10 个旧路径均删除，5 个文件逐字节相同，其余 5 个仅重定位 7 行 import。另有 49 个既有 TypeScript/Vue 调用方和测试文件更新（含两条 Note API 类型消费者与原公共类型出口，不计 CSS 路径注释、文档和生成器）。`PostSummary`、`PostDetail`、`SavePostResult`、`TreeNode` 和 `DocumentMetadata` 的客户端 wire 形状原样移入 `shared/noteApiProtocol.ts`；`src/lib/api.ts` 保留类型再导出和实际网络客户端，服务端两个调用方改用共享协议。无 DTO 字段、序列化或 API 变化。

Parser 初始化和有效注册顺序保持：Task Lists → Anchor → Markdown Headings → Footnote → Definition List → Mark → WikiLink → Callouts → Containers → Code Groups → Math → Bare Emoji；`nuvyn-table-cell-source` 仍插在 core `block` 之后。Markdown-it 的原生规则包装、Token、字符串 HTML、来源记录和定义胜出选择没有改动。

`generate-emoji-data.mjs` 只修改默认输出路径，固定源、版本和许可不变。以固定 revision 的输入分别运行两代生成器，均输出 1,957 个条目，生成结果逐字节相同，且新路径确实生效。两代生成器相对 Git 跟踪版本均多同一个末尾空行；本次移动仍保持已跟踪工件逐字节不变（SHA-256 `0752df3b2f03fb35e5c962346b53dc18c6e840a0eccfdffedfe37d666e47e64f`）。

## 架构与部署

```text
之前：Browser → src/lib/ Markdown core ← Server → shared/ Markdown foundation
      生产打包按文件追踪 src/lib/ 的传递依赖
之后：Browser adapter → shared/markdown/ ← Server adapter
      生产镜像：dist/ + server/ + shared/ + 生产依赖 + package.json
```

- 纯 URL 字符串构造仅用 `URLSearchParams`，没有 fetch、DOM 或 Blob 生命周期；WikiLink renderer 也只生成字符串，因此两个模块完整移动。前端保留 `src/lib/markdown.ts`、`authenticatedMarkdownResourceResolver.ts`、DOM 消毒与链接导航、Shiki/KaTeX/Mermaid/Markmap 渲染接管、Monaco 和浏览器导出。
- 服务端 `server/markdownResources.ts` 仍执行授权、规范路径与真实文件读取；其既有错误/常量出口不变。Vault/Diary、symlink、文件上限、附件所有权、Pending Fence 和持久化不归共享语法层。Bundle schema、日志 v1/v2/v3、回滚/恢复、幂等收据、资源 SHA-256、ZIP/Raster/SVG 上限和 SQLite v65 未改。
- 生产 Dockerfile 删除十条 `src/lib` COPY，不扩大已有 COPY 范围，不改入口、权限、挂载或发布策略。构建阶段仍需编译前端；运行阶段不包含其实现源码。现行 overview、Markdown 分析及 Folder Bundle 架构文档已对齐；早期审计与闭环报告未改。

## 架构扫描与统计

| 指标 | Phase 2A 基准 | Phase 2B 候选 |
| --- | ---: | ---: |
| 生产源码文件（不计生成叶子、工具） | 712 | 713 |
| 生产有效行 | 157,751 | 157,753 |
| 测试有效行 | 165,886 | 165,886 |
| 运行 / 开发直接依赖 | 42 / 16 | 42 / 16 |
| Server → src 运行时导入 / 再导出 | 15 / 1 | 0 / 0 |
| Server → src 显式 type-only | 11 | 9 |
| Src → server、Shared → src、Shared → server 运行时依赖 | 0 / 0 / 0 | 0 / 0 / 0 |
| Shared → src 显式 type-only | 0 | 0 |
| Docker 运行镜像手工前端 COPY | 10 | 0 |
| 静态运行时循环组 | 2 | 2 |

沿用 Phase 0/1/2A 有效行口径：迁移文件不当成删除，跟踪生成数据排除，脚本/配置另计。五项 wire 类型移动前后有效行不变，原客户端新增两行类型 import/export；其余有效源码及测试为路径替换或原样移动。新建独立审计命令 `node scripts/audit-module-boundaries.mjs`，使用现有 TS Compiler API 和 Vue SFC 的两个 script block。以 Git 跟踪/候选文件、相对路径、现有扩展名解析，同时列出静态导入、值再导出、字面量动态 import、require、显式/行内类型和测试边。循环按静态运行时边做 SCC；对比确认两组的边逐一相同：

- `server/ai/profiles.ts` ↔ `settings.ts`。
- `noteImportTransaction.ts` → `noteBundleTransaction.ts`、`noteBundleJournal.ts`、`metadataMigration.ts`；`noteBundleTransaction.ts` → `noteBundleJournal.ts`、`attachments/trash.ts`、`metadataMigration.ts`；`noteBundleJournal.ts` → `attachments/trash.ts`；`attachments/trash.ts`、`metadataMigration.ts` 均回到 `noteImportTransaction.ts`（均在 `server/`）。

剩余 9 条 AI 类型引用（均为 `server/ai/`）：`chat.ts`、`live-context.ts`、`tool-safety.ts` → `aiLiveContext.ts`；`compaction.ts`、`messages.ts`、`routes.ts`、`sessions.ts` → `ai-api.ts`；`live-context.ts` 另各引用 `tabs.ts` 和 `draftRecoveryDecision.ts`。保留，未移动 AI 协议。server 测试 → src 的静态值/动态值/类型依赖分别由 19/7/4 降至 14/5/4，例如 Bundle 测试仍调用真正的客户端导出器；不计入生产。E2E 和合成基准同样可以跨层调用实际入口。

审计仅为只读本地命令，不新增 CI job。不会解析 computed import、Vite 宏、模板自动注册、CSS/静态资产加载等动态机制；边界外表达式/无法解析的本地路径单列人工复核。本次 opaque calls 全在 E2E，生产未解析项是既有 CSS/静态资源。若未来要阻断 CI，先冻结允许的历史循环、区分资源与源码并处理实际新增的解析例外，不宜在当前阶段直接把这份诊断清单设为门禁。

## 行为等价与验证

以前后使用同一 Node 24.22.3、同一锁定依赖、同一语料的精确 SHA-256 比较，15 组相同。前 13 组延续 Phase 2A：Token、HTML、Direct/UTF-16、Expanded/标题 ID、Include/provenance、Bundle 图、导航、改写及资源摘要、Frontmatter、Fence、Slug、Board、History Diff；新增 Emoji 表及搜索排序、逻辑资源路径。语料含容器、Flex、Code Groups、Callout、Emoji、Math、重复/显式标题、参考定义、歧义链接、嵌套和循环 Include、工作预算耗尽、非法/Diary/缺失路径、Vault 迁移、LF/CRLF/BOM、中文及 emoji。仅对渲染 scope 注入固定环境参数；Bundle 重写比较原文与真实资源内容 SHA，不用带 export 时间的整个 ZIP 来掩盖差异。无快照更新。

- **批次定向：** Batch 1 193 项、Batch 2 146 项通过；累计 46 个 Vitest 文件、830 项通过（批次有重叠，不累加）。覆盖语法、资源与引用改写、Note/Folder Bundle、Knowledge Integrity、附件、Note Move/Batch、SVG 和 History Diff。
- **浏览器：** 两轮 Chromium 149 共 67 项通过（第一轮 45/45；第二轮 22/23），覆盖 Reader/Editor、TOC、指南、Mermaid、Markmap 离线导出、HTML/PDF、Bundle、批量移动和 Board SVG。唯一未通过的是 Markmap 在线加载 KaTeX：云端 Chromium 到 jsDelivr 的 KaTeX 脚本及样式请求返回 `ERR_EMPTY_RESPONSE`，同一配置、同一测试在未修改的基准提交复现同样失败；接入云端代理则提示证书不受信任。未改测试、超时、快照或应用网络行为；在线结果仍待 CI。
- **静态及构建：** 客户端/服务端 TypeScript、Vite 生产构建、Git diff 检查及架构扫描通过。Brand audit 通过；Icon lint 使用相同规则由 `node --import tsx` 运行，0 hard / 8 既有 soft（常规 tsx CLI 的 IPC 在沙箱报 EPERM）。
- **隔离生产 Node：** 按 Docker 运行清单独立复制 `dist`、`server`、`shared`、`package.json`；用同锁文件 `npm ci --omit=dev`，没有原工作区文件链接或 `src/`。实际运行 `node --import tsx server/prod.ts`，通过健康、匿名拒绝、初始化登录、普通 Markdown 导入/读回、两类 Bundle 验证/导入/再导出、SVG `.07` 和 Knowledge Integrity。复用现有崩溃夹具，在同一临时 Vault/SQLite 上分别收到单文档与 Folder Bundle 的持久检查点后对独立进程执行 SIGKILL，再启动并验证回收和重新导入；不是容器测试。
- **未运行：** 此云端没有 Docker/Podman，未构建/启动真实容器或执行 Docker 的 SIGKILL/挂载 smoke；本候选还没有完整 GitHub Actions、全量本地及平台/视觉矩阵。获得提交推送授权后，必须同一候选提交跑完整 Actions，尤其真实 Docker Smoke。隔离 Node 不能替代。

**ER-01：Implementation Complete / Pending CI。** 代码边界和本地运行已闭合；在该候选完整 CI（含实际 Docker）通过前不标 Resolved。**ER-02：Deferred to Phase 2C。** Phase 2C 需要先让 Phase 2B 在同提交通过完整 CI，再独立确认 Note 事务循环方案与回放/同挂载恢复验收，等待授权。其余 findings、AI 类型/循环治理、UI、数据库、协议、发布均不进入本阶段。
