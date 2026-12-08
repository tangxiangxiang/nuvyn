# Nuvyn Entropy Reduction · Phase 3C Board 实施与验收记录

**状态：Board Implementation Complete / Pending CI。** 实施基线：`main` 的 `8ec6e2e288152df24da2a9931593be83145b4fcb`（独立 Ledger Hotfix，[push CI #470](https://github.com/tangxiangxiang/nuvyn/actions/runs/47966417205) 16/16）；发布版本仍为 v0.1.0-alpha.21，SQLite v65。本次只交本地候选等待 Owner 审查，未提交、推送、发版或启动 Phase 4。

## 1. 实际职责与生命周期

基线页面 1,415 物理行、1,310 近似有效行。审计以项目规则、既有阶段记录、现行架构、页面、Board 客户端 API/元数据来源、Host/adapter、持久化实现及测试为准。Board 编辑器不是一个全局 Store；元数据缓存没有 Scene 写权限。以下行号均指实施基线。

| 职责与位置 | 唯一所有者 / 依赖 | 状态与清理 |
| --- | --- | --- |
| 路由、Board ID、标题与错误，93–168、476–630、1247–1269 | 页面与 Vue Router。API 读聚合；先验服务端 Scene，再读 IndexedDB 并调和 revision。标题 computed 与 document.title watcher 属页面。 | `loadGeneration` 识别过时加载；新 Board 或卸载使旧加载失效。删除有独立屏障。卸载恢复文档标题。 |
| React Island 与实时 Scene，118–131、334–470、631–638、674–752 | `ExcalidrawHost.vue` 拥有 mount/unmount、React Root、实时 Scene API 与桥接事件；页面通过 Host ref 提供最小必要操作。 | mount 前恢复资源；Host ready 后进入正常编辑。桥接负责视口与原生控件的 listener/observer/卸载。未修改创建参数、key、监听或事件频率；没有增加 Root。 |
| Scene acceptance，685–734 | 页面以 `assetIntakePromise` / `hostChangePromise`、`hostChangeSequence`、当前 Coordinator 与 Asset Session 的对象身份，屏蔽未完成图片和过时回调。 | 等待当前资源及本地持久性后才更新现有 `runtimeScene` 和 `recordChange`。导出不进入此顺序。 |
| 保存、revision、checkpoint、缩略图，287–470、763–879 | 每次会话既有 Save Coordinator 管防抖、排队、服务器 CAS/不确定/冲突和重试；Checkpoint Scheduler 管本地恢复，缩略图调度只消费成功 revision。 | server/base/local revision 来自原有聚合、checkpoint 和 coordinator 事件，不另造代次。切换/离开先协调资源链和 flush；卸载捕获原实例，依序释放，等待 checkpoint 清理，不置空后来建立的实例。保存反馈 watcher、清理 timer 及门槛不动。 |
| Viewport / 搜索定位，638–673、704–734 | React bridge 区分手动/原生命令和初始化、搜索、响应式适配；持久化仍走同一 Scene Change 入口。页面按搜索 request ID、Host 和路由身份处理揭示。 | 不新增观察器、不改变滚动/缩放规则或数据库字段。测试以退出后重开恢复位置和 revision 为准，不只看截图。 |
| 本地导入，`BoardHomeView.vue` 约 371–406、`boardImport.ts` 212 起 | 现有 Home 的文件 input/目录选择/忙状态与结果导航；已有 import service 检查扩展名、100 MiB 上限、官方解析、内嵌资源与 Scene 限额，再通过原 API 创建独立 Board。没有编辑器内导入覆盖、确认替换或向已有活跃会话应用的路径。 | input 取文件后复位，取消是无输入；资源准备、上传、创建结果确认及失败清理由现有服务负责。不会把 Home 的 pending import 接到当前 React Scene。 |
| 本地导出，881–910 | 页面保留 guard、snapshot 选择及 toast。扩展名处理、picker 流程与保护已经在 `boardExport.ts`；本期只从页面抽出选定快照到文件的编排。 | native 先验证，再在点击的同步调用栈启动 picker；序列化后写入、关闭或原样处理取消/失败。浏览器下载 helper 用 finally 移除临时 anchor 和 revoke URL。模块无 ref、watcher、timer、observer、缓存与会话注册。 |
| 素材 / 附件，1042–1091、`BoardMaterialPanel.vue`、`reactIsland.ts` | 面板与素材来源已经隔离管理列表、局部 UI、预览和 CRUD；宿主执行插入。附件需要现有 Board Session、Asset Session、Host 的身份，注册路径/ID、等待资源与 scene 回调及原 coordinator flush。 | 为拆几行而迁移会复制会话、资源注册或保存依赖。本期保持单一素材来源与单一会话资源注册表；不动插入位置、缓存、归档与出错行为。 |
| 工具菜单、快捷键、反馈和显示，912–1035、1132–1269 | 编辑器页面协调标题、收藏、复制、删除、访问键和 overlay。文档、beforeunload、本地快捷键 timer 仍由原页面管理。 | 2 个 window 注册点成对移除，保留导航守卫、快捷键和所有观察器时序。模板与 CSS 从 `<template>` 起逐字相同。 |

持久化链：路由 → 获取并验证聚合 → 读取并调和 checkpoint → 解析资源 → hydrate → 单 React Island → Host Ready → 有效 Scene Change → 资源本地可恢复 → Coordinator 接受变化并调度 checkpoint/服务端保存 → CAS revision → checkpoint/缩略图。同 Board 重开仍由原 route/load fencing、Host 身份及对象身份决定，不把 ID 当会话 token。离开、恢复及资源清理仍在既有拥有者中。没有新增 Scene、Asset Registry、Save Coordinator 或 viewport 保存入口。

## 2. 选取的切口与技术取舍

- `src/features/board/saveBoardExport.ts` 开放单一入口 `saveBoardExport(scene, format, readTitle): Promise<void>`。它处理 **如何从已选快照生成和写出文件**，不知道 Board ID、Vue Router、状态、Store 或 writable editor API。依赖 2 个已有模块（Board 文件浏览器适配与 Excalidraw adapter），生产调用方 1 个；没有新模块相互依赖。格式、编码、字节、下载实现的变化可单测，不须启动 Vue 编辑页。
- `BoardEditorView.vue` 负责 **何时及从何处取得快照**。native 读取当前 Host API（可含还没 autosave 的数据，验证失败仍使用原 toast），PNG/SVG 读取页面已接纳的 Host runtime（不是数据库或 checkpoint）。不增加等待/加速保存，不触发新请求。native 的标题在 picker 前读取，PNG/SVG 在输出 ready 后读取；保留现有时机。Promise 现在经 helper 传播完成或失败：页面在其 settle 后恢复 busy，不改变核心 watcher、保存异步链或 UI 更新规则。
- adapter / 序列化不变，PNG 原字节透传，SVG 文本兼容分支保持 UTF-8 MIME，native 使用原 picker 及 fallback 机制。未增格式、改白名单、变资源读取路径、调整授权、安全预算、Bundle SHA 校验或任何 Note Embed 逻辑。
- 原生 import 的选择、数据准备、资源、创建、新路由已具备合理边界；不拆 Home 的少量协调，也不另造“导入应用”接口。素材评估落在停止条件：有效插入依赖当前 Host、Asset Session 和保存边界，单移函数不减少耦合。共享资源原语不提前进入 Phase 4。
- 权威说明增补至 `docs/architecture/overview.md`，没有复制一套 Board 架构规范或修改旧报告。

## 3. 量化

| 指标 | 基线页面 | 候选页面 | helper | 候选合计 |
| --- | ---: | ---: | ---: | ---: |
| 物理行 | 1,415 | 1,403 | 36 | 1,439 |
| 近似有效行 | 1,310 | 1,298 | 28 | 1,326 |
| Script/TS 物理行 | 1,267 | 1,255 | 36 | 1,291 |
| 不同的本地运行时依赖 | 28 | 28 | 2 | 分别 28 / 2 |
| ref/shallowRef；computed | 24；12 | 24；12 | 0；0 | 24；12 |
| watcher | 4 | 4 | 0 | 4 |
| 生命周期钩子 / 路由守卫 | 2 / 2 | 2 / 2 | 0 / 0 | 2 / 2 |
| 页面 DOM/Observer 注册点 | 2 | 2 | 0 | 2 |
| 本次边界的独立导出编排模块 | 0 | — | 1 | 1 |

全仓重测同口径（Git 中 src/server/shared/e2e 的 TS/Vue/CSS/SQL/JS，包含可执行 E2E helper，排除内容/测试附件与生成 Emoji，去除空白及独占注释；该实现与上期有效行启发式边界不同，不能横比绝对数）：

| 指标 | 3B 提交复测 | Hotfix 后实施基线 | 3C 候选 |
| --- | ---: | ---: | ---: |
| 生产文件 | 721 | 721 | 722 |
| 生产有效行 | 167,401 | 167,411 | 167,427 |
| 测试有效行 | 165,621 | 165,961 | 166,111 |
| 静态运行时 SCC；直接运行 / 开发依赖 | 1；42 / 16 | 1；42 / 16 | 1；42 / 16 |
| Server→src 运行 / 类型，Docker 手工前端 COPY | 0 / 9；0 | 0 / 9；0 | 0 / 9；0 |
| SQLite | v65 | v65 | v65 |

Hotfix 单独为 +10 生产有效行与 +340 测试有效行。3C 页面小计少 12 行，合计增加 16 有效行属于显式接口、导入与说明，不计为代码删除。收益是文件写出可以独立修改、失败及取消可以独立验证，编辑器不必知道浏览器交付细节；不同来源的两种快照语义仍清楚留在页面。没有为了行数拆走必要的核心协调。

## 4. 验证与剩余项

- 定向 Vitest：34 文件、381 项通过。覆盖 Board 页面/Home/Host/Material / Embed、adapter、checkpoint、save coordinator、资源、服务端 API 与验证。新增 6 项 helper 测试和 1 项页面竞争测试：用 deferred 验证保存未返回可发起导出、重复导出不重复写、退出仍等待原保存、同一关联 Scene 导出 1 次且保存 1 次。既有页面测试验证实时 native API 与已接纳 PNG 快照各自独立，额外 Scene 保存请求为 0。
- Note Bundle 资源回归：`portableBundleExportValidation`、`noteBundleZip`、`noteBundleManifest` 共 3 文件、33 项通过。补充 3 项原生导入校验契约（空文件、超限、解析拒绝），验证均不上传资源或创建白板；该文件单独重跑 10/10。按不重复用例合计定向 Vitest 37 文件、417 项。
- 架构扫描：静态 SCC 仍只剩 AI profiles/settings；Server→src、src→server、shared→src/server 运行边均为 0，原 9 条 AI 类型边一致。架构规则、直接依赖、生产镜像 COPY、数据库与协议未改。无新浏览器依赖。
- 真实 Chromium 149，Excalidraw 0.18.0-4e758db：候选 25/25。覆盖原生导入 / 含图片画布往返、取消、PNG/SVG/native 下载、SVG 素材与附件、Library、目录、Note Embed、搜索定位不保存、Board chrome 主题，以及桌面/平板/窄屏与滚动适配。英中两个测试分别操作真正的原生 Scroll Back to Content，随后立即离开并重开，均恢复持久化视口。手机与 Mac 并非实机。没有调整断言、超时、CI 或视觉基线。
- 同输入浏览器对照：基线 21 项原矩阵 + 4 项补充、候选 25 项均过。相同浏览器版本、端口、视口、应用设置和合成文件，在独立 Vault/SQLite 上经 Board Home 导入固定 ID、顺序和种子的场景（一个矩形、两图共用同一内嵌 PNG）。通过真实菜单导出。PNG、SVG 和文件元数据轨迹逐字节相同（PNG SHA-256 `1dad0925fd4474a9a329ef823f67d7a5cede1efc81c98ee8052eef04b137edde`；SVG `280c22f12e5b74c422f85cd71837849a69026691fa323821e747feadab29fd36`）。原生 JSON 仅 3 项导入生成的元素 created 和图片 created/lastRetrieved 时钟值不同；只替换这 5 个数值后其余字节一致，包括元素 ID/顺序、资源 MIME 与原字节、共享 fileId、背景与 AppState。PNG 与 SVG 尺寸均为 114×90，两个 SVG use 仍指向同一内嵌 ID。归一化后的原生 JSON SHA-256 为 `2a168166732e4626b964d88f82ed4aa013f80d9428835432b7ad110cd267e819`。导出前后服务端 Scene 与 revision 0 相同，两侧均无 Scene/thumbnail PUT。
- 累计静态检查：客户端 / 服务端 TypeScript、生产构建、品牌 lint、图标 lint（sandbox 不允许 tsx CLI 开本地 socket，直接用 Node + tsx loader 跑同脚本和参数；仅余其他既有测试夹具的 8 项软警告）以及 `git diff --check` 均通过。构建保留非阻塞的 CSS 压缩与 chunk 体积告警，未改对应文件或门禁。
- 候选不等于正式 CI：未经提交授权，未跑完整 CI 矩阵、Docker、macOS/Windows 原生测试或生产部署。
- ER-01 / ER-02 保持 Resolved；ER-03 保持 Partially Resolved；ER-07 Ledger 已验收，Board 为 Board Implementation Complete / Pending CI。基于本次审计，不建议为行数继续拆 Scene 或保存；完整 CI 后评估剩余是否都是必要核心协调。ER-04、ER-09 仍 Deferred to Phase 4；ER-05、ER-08 原状态不动。Phase 4 只在 Owner 审查、正式 CI 与单独授权后启动，不借本期迁移公共原语。

### 既有问题（独立跟踪，不在本次修复）

固定 deferred 复现通过基线与候选的同一挂载探针：在 A 启动 PNG 导出，暂停渲染结果；同一页面组件从 `/board/a` 切到并打开 B；此时释放 A 的输出。渲染器收到 A 的快照，下载同一 Blob，但文件名是 `Board B.png`，两边 Scene 保存请求都是 0。SVG 走相同的迟读标题分支（源码判断，未独立复现）。native 文件名是在启动 picker 前取值，不走该分支。这是原有下载命名竞争，不代表编辑内容写错白板或丢失；为保留本次导出语义，没有顺手修。若单独修，建议把导出文件名和快照绑定至同次点击，并保留对持久化零影响的断言。
