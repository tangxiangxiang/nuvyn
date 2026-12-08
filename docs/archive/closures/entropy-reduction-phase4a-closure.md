# Nuvyn Entropy Reduction · Phase 4A 前端共享原语

**实施基线**：`main` 的 `7c2f54469b19b692220669eacc2baf4584f944e0`；[push CI #472](https://github.com/tangxiangxiang/nuvyn/actions/runs/47973901837) 已核实 16/16。发布仍为 v0.1.0-alpha.21、SQLite v65。本次完成 widget 原语，Board Snapshot 切口单列待处理；仅交本地补丁和报告，未提交、推送、发版、部署或进入 Phase 4B。

## 1. 合并的重复知识

原 `useMermaidMount`、`useMarkmapMount` 都要知道如何处理同一类“Markdown HTML 占位符由 Vue 子 app 接管”的生命周期：按当前 article 的包含关系释放已脱离的宿主、同步首次扫描、保存 app 引用、先释放再扫描、监听 childList/subtree、重新绑定 root、watch 清理时断开、卸载时释放。两个实现同一错误（例如把仍连接 document 的宿主视作当前 article 的孩子）需要两份修复。

`useMarkdownWidgetMountLifecycle(articleEl, widget)` 是一个前端 composable，输入只有既有 article ref、selector / host class、app 工厂及可选 mutation 调度策略。真实生产调用方 2（原公开入口），生产 fan-out 只有 Vue；没有新增跨 feature 依赖。Map 和 Observer 只在每次调用内拥有，首次 attach 仍同步，`immediate: true / flush: 'post'` 及 Vue watcher teardown 顺序不改。公用扫描保持 placeholder 顺序、宿主替换、mount 完成后登记、URI 失败时原样传递。两个 widget 在同一 article 仍各有 Observer 与 Map；分屏、阅读、编辑预览及离线文章也不共享资源。

| 必要领域差异 | 保留位置 |
| --- | --- |
| Mermaid 的 selector、host、`code/renderTheme` | `useMermaidMount` |
| Mermaid 仅 mutation 使用 60ms trailing timer，detach/销毁取消 | `useMermaidMount` 每实例的 timer 和 cancel，公用只决定何时调度或取消 |
| Mermaid 离线资源检查及错误 marker | 同一原正则，替换宿主后、创建 app 前拒绝；HTTP/FTP/data/blob/协议相对 URL、img/image/iframe、@import、url() 覆盖不减 |
| Markmap 即时 mutation，selector、host、`content/renderTheme/offlineExport` | `useMarkmapMount`；安全规则仍由组件执行 |

本次消除的是 DOM 挂载及清理规则，不是调度和安全规则。未来只需改一处 containment / teardown；不引入通用 Observer Manager、额外 timer、全局注册表或第二套状态。

## 2. Board Snapshot 评估与保留

两份实现都用 shallowRef、loaded、generation、在途 Promise、发布和失效保护；两者是合适的**机制**候选，不能误认为业务数据可共享。Metadata 同步调用 `listBoards`，按 `lastOpenedAt ?? updatedAt ?? createdAt` 降序；Material 同步启动 active、archived 两个调用，使用 `Promise.all` 原子发布，按 updatedAt 降序；两者同时间 ID 降序。即使未来共享工厂，也必须维持返回的同一个 Promise、不增加微任务、不吞迟到失败、保持同步异常，且允许 invalidate 后立即开新请求。两份 singleton、entrypoints 及排序本次未动。

真实调用方检查：`App.vue` 的 unauthenticated watcher 显式调用 `boardMetadataSource.invalidate()`，但没有对 `boardMaterialSource` 的等效调用。`BoardMaterialPanel` 重新打开走 `ensureLoaded`，已 loaded 即返回，不打开 GET。显式调用各自的 invalidate 本身都能清快照、隔绝迟到响应；勿把工厂层的契约误报为 Material 在 App 的真实会话接线。此差异涉及会话隔离，Board 生产重构暂缓，不在本次顺手改变认证行为。

独立浏览器探针用合成素材及单 owner 测试实例：初次素材面板已读取，SPA 登出；另一有效会话删除该素材；同浏览器重新登录并打开素材面板，已删素材仍可见，material GET 为 **0**。同浏览器 document 未重载。确认的是客户端旧快照穿越登出边界；**未证实跨用户读取、服务端授权绕过或数据损坏**。建议独立 Hotfix 将清理接入 auth lifecycle，并检查旧素材读取及异步 mutation 是否能在退出后再次填充快照；用真实登出重登、清缓存和在途响应回归，后续再评估工厂抽取。

另用两个真实 Source 的可控 Promise 验证：**同一 generation** 中，本地 upsert 可被更晚完成的整表响应替换；两边都没有因 upsert 而加代次或发起第二次请求。证据是 UI 快照可能短暂反映旧服务端列表，并非写库覆盖。保留已有规则；如需单独修复，应先确定页面可达时序和妥善区分权威刷新与局部提交。

## 3. 定量与验证

同一脚本重测 src/server/shared/e2e Git 范围 TypeScript/Vue/CSS/SQL/JS，排除内容、测试附件及生成 Emoji，近似有效行为去空行和独占注释。不与前期不同口径的绝对数直接比较。

| 指标 | 基线 | 候选 |
| --- | ---: | ---: |
| 生产源码文件 | 722 | 723 |
| 生产有效行 | 167,428 | 167,334 |
| 测试有效行 | 166,227 | 166,558 |
| Mermaid 物理 / 有效行 | 182 / 129 | 46 / 41 |
| Markmap 物理 / 有效行 | 143 / 92 | 16 / 15 |
| 共享 widget 模块物理 / 有效行 | — | 82 / 71 |
| Widget 两适配器及 helper 合计有效行 | 221 | 127 |
| Widget 挂载 / orphan cleanup 实现 | 2 / 2 | 1 / 1 |
| Board Source 请求合并 / 失效实现 | 2 / 2 | 2 / 2 |
| 共享 Widget 原语生产消费者 | 0 | 2 |
| 各文章两 widget 的正常活跃 Observer / Map / Mermaid timer 上限 | 2 / 2 / 1 | 2 / 2 / 1 |
| 新增全局状态 / 请求 / 重复领域排序 | 0 / 0 / 0 | 0 / 0 / 0 |

Board metadata/material 分别仍 89/73、86/73 物理/有效行。Widget 合计净减 94 有效行，已包含新的工厂参数及装配成本；不把移入 helper 的代码单独当删除。新增 331 近似测试有效行，覆盖同步/异步时序、已挂载守卫、同 root 更新、多个 root、离线拒绝及观察器清理，以及两个真实 Source 的行为。

- **同探针 Widget 对照**：基线和候选各 2/2；app mount/unmount 与 props、observe/disconnect、root 变更、两个实例及假时钟事件轨迹逐字节相同（SHA-256 `e5f9becd3bae0031f5d455bd9a56bd88213cc3a92865c873c8e2807ae5ecf3be`）。按同一断言验证首次同步、空值与坏 URI、59ms 未运行的窗口、60ms 尾沿和重置、两个调度互不影响、null 与重新进入、卸载前取消；调用计数不变。拒绝的 Mermaid 占位符没有创建 app。
- **定向 Vitest**：31 文件 / 329 项通过；覆盖 widget、RenderedMarkdown、HTML/PDF、两个 Board Source、Board panel/Embed 与 auth。新增 Board 适配器契约测试在干净基线 6/6，验证初次/并发合并、Promise identity、同步异常、重试、并行整体发布、排序、隔离、局部增删及旧响应行为。
- **架构**：基线与候选所有生产跨层边相同。server→src 运行时 0、AI 类型边 9；src→server 和 shared→src/server 运行时 0；唯一静态 SCC 保持 AI profiles/settings（Note 事务未复现）。直接运行依赖 42、开发依赖 16；Docker 手工拷贝前端源码 0；schema v65。未改审计规则、CI、服务端、数据库或锁文件。

## 4. 未抽象与后续

- Board Snapshot：先单独解决 Material 会话失效，再重做两个 Source 的真实 auth 回归；不扩大到已有 Folder Source 或全局 API 缓存。不存在跨 Source 属性、Promise 或 cache 所有权合并。
- Ledger 图表：ResizeObserver / window fallback 绑定图表父节点，需协调实例、resize、下一帧和动画回收，语义不同于 article MutationObserver。趋势请求是“最新发布”，不是 Source 的“合并在途”；不统一。
- 浏览器资源：白板文件导出 Object URL 随 click 同步释放；预览 URL 要跟随展示寿命，不共享统一释放时机。其它可见性和 observer 清理仍按各组件寿命处理。
- ER-09 **Partially Resolved**（Widget 实施完成，Board Source 延后）；ER-01/02/06 保持 Resolved，ER-03 保持 Partially Resolved。ER-07 沿 Phase 3C 验收边界，ER-05/08/10 不扩展，ER-04 继续 deferred to Phase 4B。4B 等本阶段审查及正式 CI 后，由 Owner 单独授权，再以当时通过 CI 的实际基线审计文件系统持久化语义。

## 5. 浏览器结果与限制

- 候选 Linux Chromium 149：25 项运行，**23 项功能场景通过**（12 项实际 HTML 导出、9 项折叠/Reader/触控、2 项实际 PDF 导出），1 项 Material 诊断成功复现既有会话问题，1 项 CDN 依赖的 Markmap/KaTeX 失败。尤其是含 Mermaid/Markmap 的同篇 375px Reader 折叠前后保持同一宿主、真实 HTML 的离线 SVG、PDF Kitchen Sink 的图表稳定输出，以及编辑中未保存内容的导出，均已验证。干净基线相同 12 项 HTML 全过，关键 375px Reader 和两项 HTML/PDF 对照也通过。
- Material 诊断的首轮夹具离开画布操作没触发，改用既有菜单操作后，在基线与候选以同一探针得到相同结果；这是诊断复现，不计为隔离验收通过。
- Markmap/KaTeX 同一用例在基线和候选都能挂载 Markmap 宿主，但宿主内未出现 KaTeX。两侧 Chromium 网络 trace 均记录 jsDelivr KaTeX JS/CSS `net::ERR_EMPTY_RESPONSE`；应用本地 KaTeX 请求正常。此项未通过，未调整断言、超时、视觉快照、应用 CDN 路径或网络策略。留待正式 CI 验证。
- 没运行全仓完整 CI、Docker 或 macOS/Windows 原生验证。Board 没改生产代码，未声称 Material 会话隔离已修好。Phase 4A 原规范及既有 Hotfix 不修改。
- 客户端/服务端类型检查、生产构建、品牌及图标检查和 `git diff --check` 通过。首轮 TypeScript 报测试 Observer 使用参数属性不符合项目的 erasableSyntaxOnly，改为普通 class 字段后通过；同一行为轨迹重跑哈希不变。构建仍有既有非阻塞提示，图标检查仍是既有 8 条软警告。
