# Nuvyn 软件熵治理 Phase 1：减法治理验收

**实施基准：** `e4423ef3537bed7cdf7e4db91171ff547526ee48`（Alpha.21，开工时远端 main）。

**交付状态：** 本地改动供 Owner 审查；未提交、推送、发布或开始 Phase 2。

## 实施范围与删除证据

| 项目 | 原用途与确认依据 | 处理与验证 |
| --- | --- | --- |
| `@lucide/vue` | 独立 Vue 图标依赖；源码/模板、注册、Vite、测试和脚本未发现消费者，锁文件无其他包要求它。 | 从 `package.json`、锁文件删除。保留 `@vicons/tabler` 及所有现有图标。干净安装、构建、图标检查。 |
| `@types/diff` | 旧的外置声明。保留的 `diff@9.0.0` 本身通过 ESM/CJS 导出声明（应用侧为 `diff/libesm/index.d.ts`）。 | 删除外置声明；干净安装后验证客户端、服务端、Vite/Node 构建及 Diff/History。锁文件除两个根声明和对应包条目外不变。 |
| 旧的一键归档 UI | `TreeRow.vue` 只递归转发 `archive-note`，没有起始 emit；`FileTree.vue` 的 `onArchiveNote` 是唯一生产监听方。实查文件/文件夹菜单、键盘、长按、多选及拖放后，`useArchiveNote.ts` 没有其他生产消费者，旧注释所称的 AI Draft 入口也已不存在。 | 删除旧事件、转发、handler、composable 及其专用测试。4 个仅服务旧入口的双语 key 一并删除（`file_tree.archive`、`archive.done`、`archive.done_to`、`archive.failed`）；没有改现有文案。把 FileTree 的旧 handler 测试改到真实右键移动流程及拖放，保留目标、冲突后服务器路径、刷新、选中状态、失败提示和同目录不发请求的验证。服务端 Archive 兼容 API 的冲突处理测试仍在。 |
| Board Excalidraw Spike | 原 `beforeEnter` 只拦导航，静态构建仍纳入导入。基准 CI #461 产物 JS 为约 1.58 kB（gzip 0.84 kB）。 | `src/router/index.ts` 将 Spike 与 Markdown 测试页一起放入 `import.meta.env.DEV` 路由表。DEV 中实际打开 Spike、等待 Ready 并切换主题；生产入口实测进入正常 Vault 认证分流。扫描 dist 未见 Spike 专属资源、路由字符串或专属标题。正式 Board Home、Editor、Excalidraw adapter 仍打包。 |

没有修改服务器、共享协议、生产配置、数据库 Schema v65、迁移、恢复日志或发布流程。原有 Archive 根及其数据、到 Archive 的普通/批量移动、历史兼容 API、受保护根及引用维护不变。Markdown/PDF、UI Foundation 测试、Board 正式编辑器及其资产/检查点、Note/AI 能力均保留。

## 文档与规范

| 原路径 | 新路径（原文件名不变） | 数量 |
| --- | --- | ---: |
| `docs/design/syntax-highlighting-shiki-*.md` | [Shiki Archive](../shiki/README.md)：PRD、实施计划、H0–H8 | 11 |
| `docs/design/vitepress-markdown-extensions-*.md` | [Markdown Extensions Archive](../markdown-extensions/README.md)：PRD、实施计划、MD-EXT-0–7 | 10 |
| `docs/design/ledger-{v1,l0-foundation,ui-integration,period-navigation}-*.md`（含 `ledger-v1-prd.md`） | [Ledger Planning Archive](../ledger/README.md)：七份规划/实施资料 | 7 |

这些是历史方案和验收证据，不是运行时规范。保留正文，调整移动带来的相对路径；Git 能识别全部 28 份文档为重命名。当前 Ledger UI 规范、用户指南和架构留在原处。外部已收藏的旧 main 文件 URL 不会自动重定向，可从归档索引或基准提交查原文。

[Documentation Hub](../../README.md) 已补 Folder Bundle 架构链接，并把已完成的阶段指到归档索引。开发文档修正应用 E2E 四分片、第二分片另跑 Ledger onboarding、Docker smoke 实际步骤、验证节奏、重复端口术语及失效的 Icon Lint 章节锚点。对照实际配置核对 Node、CI job、测试命令、Docker/发布、SQLite v65 与 Workspace 说明；不改 workflow。基准已有其他历史快照指向已更名/退出的路径，本阶段没有新增坏链，也没有重写无关历史快照。仓库 [AGENTS.md](../../../AGENTS.md#software-entropy--maintainability) 新增长期治理章节，不改原测试、归因、时间控件或发布规则。

## 量化结果

| 指标 | Phase 0 | Phase 1 | Delta |
| --- | ---: | ---: | ---: |
| 生产源码文件 | 712 | 711 | −1 |
| 生产有效行 | 157,677 | 157,612 | −65 |
| 测试有效行 | 165,784 | 165,717 | −67 |
| 直接运行时依赖 | 44 | 42 | −2 |
| 直接开发依赖 | 16 | 16 | 0 |
| 静态运行时循环 | 2 | 2 | 0 |
| Server → src 值导入 / 再导出 | 23 / 1 | 23 / 1 | 0 / 0 |
| Docker 手工前端文件 COPY | 16 | 16 | 0 |

沿用 Phase 0 的范围，以 TS 扫描和 Vue SFC 块定位逐行重算改动文件的有效行差值：空白、独占注释不计，行内注释仍计；未改文件沿用基准。重新扫描本地相对路径的静态值依赖，前后循环均为 Note 事务与 AI profiles/settings 两组。净清理 3 个具名函数（其中 1 个导出）、1 个已失效的事件链、4 个翻译 key；生产移除 1 个 Spike JS chunk，及其专属样式（实际成品不含 Spike 专用标记）。28 份归档文档不计为生产删除。排除本报告时，`git diff --stat -M` 为 46 文件、+160/−349 物理行；含本报告则为 47 文件。既有 Phase 0 报告不在本次改动内。

**37 与 56 已复现：** 同一命令 `git rev-list --count 84571a6..e4423ef`，在初始浅克隆得 37（first-parent 36，无法证明前版是其祖先）；加深 main 的本地历史后得 56，`--ancestry-path` 同为 56、first-parent 为 55。两端分别为 Alpha.20 和 Alpha.21 的 release commit。[GitHub 同区间比较](https://github.com/tangxiangxiang/nuvyn/compare/84571a6...e4423ef) 也为 ahead 56 / behind 0。37 是浅历史的截断值，原报告保留不改。

## 专项验证

- **通过：** 干净 `npm ci`（Node.js 24.22.3、npm 11.19.1）；SQLite 原生模块加载；客户端/服务端 TypeScript、`npm run build`、生产文件检查；Brand lint、Icon lint、Git diff/文档链接与锚点。Icon lint 用 Node 的 `--import tsx` 运行同一脚本和参数以避开本机 tsx CLI 的 IPC 限制，0 硬违规，8 条既有测试样例提示。
- **通过：** 108 个定向 Vitest 用例（Note 移动/菜单/根保护、Archive API、路由、Diff/History 等）、185 个 History 集成用例、28 个 UI Foundation Spike 用例。
- **浏览器：** 25 个定向场景均有通过记录：便携 Chromium 158 首轮 21 通过，包括 12 个 Board 场景、5 个 Note 文件树场景，以及 4 个 History 场景。另 4 个 History 场景在 Chromium 158 将计算样式从预期的 `flex-start` 序列化为 `flow-start`；独立的 Alpha.21 基准副本以同一浏览器和原锁文件复现全部 4 个失败。改用与 CI 同主版本的便携 Chromium 149 单独复核这 4 项，全部通过。未改断言或增加超时。DEV 与实际生产服务的 Spike 路由烟测分开通过。Playwright 官方浏览器下载在此环境不可用，便携浏览器仅供本地验证，不是仓库依赖；个别 Excalidraw 外部字体告警未阻断已通过场景。
- **未运行：** 此阶段未提交，因此未触发 GitHub Actions；仓库完整单测、恢复集成、全浏览器矩阵、macOS 视觉、Windows/Node 22、Docker/发布 smoke 留到正式提交时；没有接触 NAS 或生产数据。

## Finding 状态与后续

| 状态 | Finding |
| --- | --- |
| Resolved | ER-06：本阶段候选依赖、过时归档 UI、Board Spike 生产边界。 |
| Partially Resolved | ER-10：指定文档漂移、归档、Hub 和治理原则已处理；不追修无关旧快照中的历史源码链接。 |
| Deferred to Phase 2 | ER-01、ER-02：共享层/打包边界，以及 Note 事务循环。 |
| Deferred to Phase 3 | ER-03、ER-07：Vault、Board、Ledger 视图编排。 |
| Deferred to Phase 4 | ER-04、ER-09：重复底层代码及日期/交互统一候选。 |
| Deferred | ER-05：AI 复杂度与产品价值需 Owner 决策；ER-08：发布验证策略独立评估。 |

**Deferred candidates：** 保留可能承担现行契约的 PDF 和 Board 设计文档、仍有效的开发入口和所有历史数据兼容机制；缺少真实消费者证据的其他静态候选不删。
**Phase 2 前置：** Owner 验收并明确授权；提交阶段完成累计验证，重新核对 main；为共享 Markdown 边界和 Note 循环分别定义不变契约、Docker 打包及真实恢复验证，不把本阶段当作架构改动授权。
