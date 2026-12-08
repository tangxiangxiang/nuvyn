# Nuvyn Entropy Reduction · Phase 3B 实施与验收记录

**状态：Ledger Implementation Complete / Pending CI。** 实施基线是 `main` 的 `7e7960e7ad1e7907284a17b1a5f52236d1de4046`，[CI #468](https://github.com/tangxiangxiang/nuvyn/actions/runs/47957820152) 16/16 通过。基线与预期一致，发布版本仍为 v0.1.0-alpha.21，SQLite v65。本次仅交本地补丁等 Owner 审查，未提交、未推送、未发版，未开始 Phase 3C。

## 1. 事实审计与职责归属

基线 `src/views/LedgerAccountDetailView.vue` 为 1,179 行，直接持有路由/账户状态、两组 API 请求、交易列表分页、交易后余额映射、ECharts 资源、账户管理及交易 Sheet。查阅 Phase 0 与 Phase 1–3A 历史记录，以及 Ledger 架构、UI/用户指南、Store、API、共享协议、server projections/repository 和现有 ECharts 实现。实际浏览器与单测作为校验，不以旧报告的建议为生产事实。

| 边界 | 基线 | 本次 |
| --- | --- | --- |
| 页面与路由 | Account ID、账户对象、存在历史记录标志、当前余额和移动汇总、显示范围（7/30/90/365）、趋势数据/错误、加载/编辑/删除状态及 Sheet | 仍归页面。账户切换重置 Sheet 和分页；编辑、删除、恢复及完整加载继续由页面协调；范围选择仅重载趋势。模板、可滚动视口、首批行高测量、按钮和错误提示不动。 |
| 交易历史 | 基线第 56–63、125–211、227–233、384–386 行。页面持有合并后的已读交易、历史余额、Cursor、追加状态、显示范围及请求代次 | 挪入 `src/composables/ledger/useAccountTransactionHistory.ts`。Store 仍只在这里提供现行请求方法：`getAccountTransactions()` 会记录最近一次返回的单页，但详情未依赖这个缓存（一页并非已经展开的列表）。没有新增并行的展示数据副本、全局缓存或网络层。 |
| 趋势数据 | `GET /api/ledger/accounts/:id/balance-trend`；由账户、开户边界、账本时区与投影计算点；开户前为 null；范围与完整加载响应各用原有的失效机制 | 仍由页面请求、接受服务端点。图表不知路由、Store、分页、HTTP 或业务刷新。 |
| 图表资源 | 基线第 106–113、388–395、413–590 行。用渲染区域宽度创建 Canvas ECharts、设置既有 Option 和揭示动画；监听父容器 ResizeObserver 或 window 回退；数据重播/卸载时释放 | 渲染逻辑归 `src/composables/ledger/useAccountBalanceChart.ts`。页面仍提供模板 DOM refs；实例、观察器、回退监听、动画与渲染代次只归图表模块。无 KeepAlive/activation handler，没有新增。 |

### 财务权威

账户交易 endpoint 由 `server/ledger/routes/accounts.ts` 调用 Ledger 投影，`server/ledger/projections.ts` 和 repository 决定当前余额、变动汇总、服务端排序/分页、按同一交易时点的 `transactionBalances` 与趋势点。`transactionBalances` 由现有响应验证器传入；逻辑分组交易使用服务端选定的历史余额位置。缺项显示 `—`，真实零显示 `¥0`，负数及有效小数保留。历史余额不是账户当前余额，也不从已加载交易或趋势点倒算。图表 Option 内的轴域补边只是绘图尺度转换。金额仍调用 `formatLedgerMoney`；模板原有净变动对应符号和颜色不变。服务端、共享协议、数据库、金额规则、排序、CRUD、Ledger/Diary 联动、依赖、Docker、CI 配置均未改。

## 2. 切口、接口与原时序

- **交易分页独立存在的价值：** 无需挂载大页面即可控制延迟响应和验证两页游标、对账、去重、代次、展开刷新。输入是只读路由 ID、当前已加载账户 ID 的窄读取函数、页面加载标志及单个类型化的账户交易请求。输出是列表、Cursor、追加状态的只读 refs、推导出的余额映射、首批行界线，以及 `beginLoad / isCurrentLoad / invalidateLoads / resetPagination / fetchTransactionHistory / acceptHistory / loadMoreTransactions`。页面持有完整读取时机，分页模块持有代次，页面在接受账户/趋势数据和分页结果之前检查同一代次；没有两个 watcher 互相更新。顺序是请求趋势→启动交易分页→并行等待→当前代次接受账户、历史标志、行/余额/Cursor、趋势及变动汇总。同账户追加只读下一页（10），不读趋势；失败保留原行和 Cursor。账户切换先重置展开数/Cursor，再从 5 条开始。编辑或删除仍以已展开数重新读取，单个请求最多 200 条，仅在同 ID/代次续读；按服务端顺序追加，以已有交易 ID 去重，并只接纳新增行的服务器余额。
- **图表资源独立存在的价值：** 可以单独挂载 DOM 测试实例创建、Option、主题、窗口/容器 resize、动画取消和卸载。输入是服务端点、账户所需 `currency/currencyExponent/nature`、主题及两个 DOM refs；只返回既有空图状态供页面渲染。不管理任何 HTTP 请求。两个 `flush: 'post'` watcher 的来源、顺序和选项不变：趋势变更先销毁并递增渲染代次、等待 `nextTick`、再按可用点与容器宽度建立和播放；主题变更在现有实例重设 Option，不重建。原 ResizeObserver 优先、window fallback 与解绑不动。原卸载回调拆为同一同步阶段的两个：先使账户读取失效，再由图表清理自己的资源；没有插入异步边界。原即时账户 watcher、恢复 watcher、挂载 bootstrap 和范围 watcher 的选项及顺序不变。
- **明确没拆：** 交易行语义和高度/滚动，账户 CRUD/Sheet、交易详情 Sheet、页面加载及错误协调、范围请求、净变动文本/颜色。它们与模板、路由及账户权威数据紧密连接。已有 `LedgerWealthTrend` 与 `LedgerCashflowTrend` 的观察/绘制条件与账户图不同，本次复用 ECharts 和金额格式化，不建立通用分页、图表或请求框架。两个模块无互依，均只有账户详情这一个生产调用方，不增加请求或计算。

## 3. 验证证据

- **同输入行为对照：** 将同一临时挂载探针分别用于干净基线和最终候选；固定相同的 DTO、日期、交易金额、模拟服务端回复和操作。15 个可观察检查点的具名轨迹逐字节一致（SHA-256 `ee874056b3c653dcee711d97003d6edf9c31c3d4fff46e7a8a22b859918b94aa`）。比较 DOM 行 ID/顺序和余额文字、按钮/加载状态、路由、精确请求参数和次数、图表初始化和 dispose、动画取消、完整 ECharts Option 和真实调用的坐标轴/tooltip formatter 输出（不是删掉函数再比 JSON）。覆盖有缺项/零/负数/小数、可重试错误、追加去重、范围空数据、Ink light/Violet dark、编辑与过期分页响应交错、删除补齐、账户切换及退出重进。两边都是 9 次历史请求、9 次趋势请求、8 次图表初始化（含下节记录的既有竞争）；独立分页期间总共只请求过 1 次趋势、维持 1 个图表。两个 trace 的 chart 生命周期轮换完全一致。
- **源码机械比对：** 从 `<template>` 开始至文件尾字节完全相同；图表 Option、formatter、资源函数及关键页面回调共 12 个函数体去缩进逐字相同；原趋势、恢复等 watcher 参数对齐。对追踪的编辑/删除/分页变更持有同一代次、原 Promise 顺序不变。现有断言、CSS 和视觉快照无改动。
- **定向单测/服务端财务回归：** 24 文件、459 项通过。命令：`npm run test:unit -- src/composables/ledger src/views/__tests__/LedgerAccountDetailView.test.ts src/features/ledger/__tests__ server/ledger`。基线 42 项账户详情测试也全部通过。新增 6 项独立测试，覆盖重复点击、失败重试、去重、缺值/零/负数、200 条上限、账户切换、旧游标、刷新与卸载失效、主题更新、容器 Resize、window fallback、空图、替换 DOM、卸载重挂。没有靠 sleep 制造竞态。服务端财务覆盖既有资产/负债、开账、交易分组、还款和正/负利息、转账/调整、金额精度和顺序。
- **真实 Chromium：** 基线 5/5、最终候选 5/5；相同 Chromium 149，同测试和响应夹具，各用独立测试 Vault、SQLite、端口和依赖缓存。两文件 `e2e/ledger-live-transactions.spec.ts`、`e2e/ledger-transaction-responsive.spec.ts` 中账户详情 5 项，覆盖真实历史交易、账户余额/历史余额、交易详情 Sheet、只扩展行不动原图表、固定面板高度、暗/浅色、范围切换、桌面/平板/430px 与窄屏，以及内部滚动和隐藏滚动条。较早候选并发运行时 Vite 在首例失去连接，随后报 ECONNREFUSED（未确认进程退出根因）；最终候选独立运行，无改测试、超时、断言或快照。未将浏览器尺寸模拟称为 macOS/Windows 原生验证。
- **累计静态验证：** 客户端/服务端 TypeScript、生产 build、品牌及图标 lint、`git diff --check` 和 `node scripts/audit-module-boundaries.mjs`。静态运行时 SCC 仍 1，仅 AI profiles/settings；Server→src 运行时、src→server 运行时、shared→src/server 运行时和 Docker 手工前端源码 COPY 仍为 0；9 条 AI 类型边逐条一致。依赖 42/16 未变；schema v65 未变。

## 4. 量化结果

| 指标 | 基线页面 | 候选页面 | 历史模块 | 图表模块 | 候选合计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 物理行 | 1,179 | 923 | 108 | 220 | 1,251 |
| 近似有效行 | 1,112 | 874 | 95 | 203 | 1,172 |
| Script/TS 物理行 | 594 | 338 | 108 | 220 | 666 |
| Script/TS 近似有效行 | 546 | 308 | 95 | 203 | 606 |
| 本地直接运行时依赖 | 18 | 19 | 0 | 1 | 20 |
| ref/shallowRef；computed | 20；12 | 15；8 | 4；1 | 1；3 | 20；12 |
| watcher | 5 | 3 | 0 | 2 | 5 |
| 显式生命周期钩子 | 2 | 2 | 0 | 1 | 3 |
| DOM/Observer 注册点 | 3 | 0 | 0 | 3 | 3 |
| 独立职责模块 | 0 | — | 1 | 1 | 2 |

同一重算口径：Git 范围内 TypeScript、Vue、CSS、SQL 与可执行测试 helper，去空行、独占注释，排除生成 Emoji、内容和文档；物理/有效行分别实测。全仓生产源码文件 718→720、生产有效行 157,824→157,884、测试有效行 166,376→166,671（历史推算有独占注释、测试 HTML 环境等计数边界差异，以同口径净变更为准）。Script 合计加 60 有效行，是显式接口、所有权边界、模块装配的成本；新增测试约 295 有效行，检验以往难以从页面复用的分页与资源边界。业务计算数量、状态和观察点未增加。页面依赖增 1、合计增 2，收益不是文件数，而是局部维护无需进入其他页面或财务职责。

## 5. 已知风险与后续

- **已在基线和候选复现的既有范围竞争，未混入修复。** 同账户选择 90 天，范围专用请求未返回时发生交易编辑与完整重载；后者更早返回并绘制新点（探针 `[null,-500,413]`）；前次范围请求随后返回且仍满足相同账户、范围、请求代次的检查，旧点 `[100,50]` 会覆盖新趋势。因为两类请求使用独立代次。这不覆盖当前交易列表、Cursor 或历史余额；没有生产数据丢失证据。后续可单独治理同账户趋势发布顺序，先保留已有回归对照，不在本次重构静默改财务读数。
- **未执行：** 全仓全部单测/全部 E2E、真实 Docker、macOS/Windows 原生浏览器和候选正式 GitHub Actions；留待授权提交后的正式 CI。没有访问 NAS 或生产账本。
- ER-01 / ER-02 仍为 Resolved，ER-03 仍为 Partially Resolved。ER-07 本阶段只处理 Ledger；候选通过完整 CI 后才更新为 **Partially Resolved — Ledger completed, Board deferred to Phase 3C**。ER-04 / ER-09 与跨图表公共原语仍留 Phase 4；AI SCC 和九条类型边本阶段不动。Phase 3C 的前置条件是本阶段 Owner 审查及完整 CI 验收，并单独授权；不会自动开启。
