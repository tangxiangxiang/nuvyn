# Nuvyn 软件熵治理 Phase 3A：Vault 页面外围职责拆分

**实施基准：** `e54d00ab7c032f3986b574b8625d767defad29e7`，与开工时远程 `main` 一致。[CI #467](https://github.com/tangxiangxiang/nuvyn/actions/runs/47952209699) 16/16，实际 Docker 镜像构建、Bundle 导入和崩溃恢复通过。Phase 3A 本地实施后交审，未提交、推送、发布或进入 Phase 3B。**ER-03：Partially Resolved；本阶段改动待提交后 CI。** 三个外围职责已分离，跨文档的核心页面协调仍保留；不能按缩短行数关闭整个 finding。

## 基准职责和事件图

下表为移动前 `VaultView.vue` 的位置；函数/模块名可在两侧 checkout 中定位。事件缩写：mounted/cleanup 指 Vue 的 `onMounted` / `onBeforeUnmount`；所有被保留的保护及异步规则均不因迁移改写。

| 职责 | 基准位置、状态与事件 | 实际归属与取舍 |
| --- | --- | --- |
| 路由、选区、工作区及显示布局 | 188–203 路由离开/更新先结束 Monaco IME；210 起 viewport refs；481/483 scope 和 path 同步记忆；2340+ 可见性和布局桥接；末尾 Read watcher 在 nextTick 放回 Vault 焦点 | 路由和页级编排不迁。布局选择权仍由 `useVaultLayout` 与页级可见性共同提供；不改变布局持久化。 |
| 文件树、章/链接导航、标签 | 约 430–550 editor tabs / 树刷新；searchablePosts 更新搜索来源，VaultContext 与 TOC、文件变化、打开标签协调；文档切换时清理过期 Reader ready | 仍在 `useEditorTabs`、`useDocumentLifecycle`、VaultContext、专项 handoff。已有独立所有权；不搬核心状态。 |
| 草稿、保存、比较与 History Restore | 415–900 持久化、恢复标签、比较和 auth transition；1061 起 vaultId 触发待恢复发现；1210 清 History 文件视图；路径锁、Revision/CAS、选中草稿/编辑缓冲保护和保存等待 | 保持 IndexedDB、保存队列、历史管道及恢复显示。Auth transition 失效不新作服务端保存请求；Diary 状态降级仍清理受保护场景。 |
| 导入导出、Knowledge Integrity 与访问 | 文档导出及预检取当前范围和路径；scope watch 取消 Bundle 导出；PDF render waiter 有 generation、拒绝和 teardown；Diary access subscriber 使缓存、PDF 和旧受保护结果失效 | 副作用仍由原保存/渲染/访问边界管理；不新建通用 controller 或提供跨工作区状态。 |
| 平板下拉刷新 | 2034–2197，距离/进行中、起点坐标/触点 ID、计算显示；mounted 注册 touchstart/move/end/cancel 及 visibility，cleanup 对称；refresh 异步终于收起 | **迁移**到 `useVaultTabletPullRefresh`。局部 state、阈值和事件资源同一所有者；不接触 Vue Store，不向 Editor 取 DOM 以外的数据。 |
| 朗读启动与反馈 | 291–312 与 1896–2018，播放器实例/纠音状态、生成代次/AbortController；调用设置、同意、提取正文，再继续既有播放；页面监听资格/路径/活动标签/范围 | **部分迁移**到 `useVaultSpeechStart`，只负责启动事务，按钮注册、朗读资格、读选区入口、pagehide 与 teardown 调用维持原位。播放器、语音缓存与付费 Provider 不迁。 |
| 抽屉及焦点 | 2348–2396：两个 template refs、焦点陷阱实例、同步 watcher 捕获触发器 → nextTick focus；关闭时等待已有 deactivate，document 键盘和模板键盘共同处理 | **迁移**到 `useVaultTabletDrawerFocus`，由页面提供相同两 DOM refs、当前抽屉及 close 动作。可见性和 layout watcher 不移，继续复用既有 `useFocusTrap`。 |
| Zen、工具栏、宽度、快捷键 | 2210–2336 与相邻 layout watcher：资格/保存异常、路径与标签变化、temporary Zen width、Brand entry、chord blur/visibility reset 及资源释放 | **保留**。两个 `watch(zenModeActive)` 不是重复：第一个重置专用宽度，第二个同步退出 error/offline/external/loadError 场景。将它们搬离当前顺序或合并会扩大修改/测试范围，没有必要。 |

## 新边界与顺序

- `useVaultTabletPullRefresh(root, available, treeLoading, getEditorScrollTop, refresh, onError)` 无本地运行时依赖。对页面只返回距离、偏移、armed、refreshing。页面负责 scope、条件、现有刷新调用及文案；手势排除浮层、横向、滚动未归顶、按钮和多触点的规则不变。76px 阈值、14px 取消判定，触点和 touchmove 非 passive、其余 passive，及 `preventDefault` 时机均未改；刷新只更新既有 Vault/Diary 投影，不卸载 Editor/Reader。未新增假计时器、帧调度或请求取消。
- `useVaultTabletDrawerFocus(drawer, noteTabletLayout, close, leftRef, rightRef)` 只依赖 `useFocusTrap`。返回同一个模板与 document 使用的 keydown 处理函数；保留 Escape 优先级、Tab/Shift+Tab、实际触发器焦点捕获、同步 watcher、nextTick 后抽屉仍在的检查和外部 modal 优先。DOM 元素仍由模板设置，不镜像抽屉状态。和原代码一样，不扩展通用焦点陷阱或改变已存在的异步关闭策略。
- `useVaultSpeechStart` 接收只读资格/路径/标签 ID、播放器的 start/stop 两个方法及现有确认/错误/设置适配。返回 start/stop。独立持有原请求代次与 AbortController；每次 await 后仍校验资格、发起身份及请求代次，清理只释放本次控制器。设置、隐私、Markdown 提取和可见文本 trim 的决策未改。页面保留原来的三个 watcher（两个 immediate + sync，停止 watch sync）；pagehide、卸载按原注册位置 stop 并撤销自己注册的命令。播放器的音频清理机制没有替换。Auth、Vault 或 Diary 变化沿用原本页面资格/作用域/标签及 teardown 信号，没有新增 vaultId 或权限 watcher。
- 迁移调用就放在旧逻辑位置。抽屉 watcher 仍在 layout 的 immediate/sync 更新之后、activity/sidebar watchers 之前；touch 注册仍在 tablet toolbar hooks 之后、Zen hooks 之前。没有改 `immediate`、`deep`、`flush`、生命周期注册顺序或者 nextTick/task 的时机。模板仅将 armed 表达式改读相同阈值计算；DOM、CSS、快照、菜单、文案、Mac 布局未改。

## 实测规模与架构

| 指标 | 迁移前页面 | 迁移后页面 | 页面加三个模块 |
| --- | ---: | ---: | ---: |
| 物理行 | 3,304 | 3,065 | 3,371 |
| 近似有效行 | 2,889 | 2,676 | 2,946 |
| Script 行（不计 SFC 外层换行） | 2,906 | 2,667 | 2,973 |
| 独立直接本地运行时依赖（AST/字面量动态） | 102 | 102 | 模块分别 0 / 1 / 2 |
| ref/shallowRef/useStorage 调用 | 36 | 34 | 36 |
| 显式 watch/watchEffect | 25 | 24 | 25 |
| 显式 Vue mount/unmount hooks | 15 | 11 | 15 |
| DOM addEventListener/useEventListener 位置 | 9 | 3 | 9 |
| 新增独立外围模块 | 0 | 3 | 3 |

这些是同一个 AST/SFC 口径的候选对比；Phase 0 有效行旧值 2,879 与当前近似注释口径略有差别，不作为本次净变更。全仓以 Phase 2C 的 715 / 157,768 / 166,065 为起点，净增 3 个生产文件、约 57 生产有效行和 263 测试有效行（新测试、接口和所有权说明；不是代码删减）。三个模块只有 VaultView 一个生产调用点，无彼此引用、无镜像 ref。原有 102 个页面依赖中，将三个 runtime 引用换为三个具体职责模块，整体输入规模没有下降；收益是修改一个手势、焦点或朗读请求竞争规则可以只动该职责和本地测试，不必在大页面内定位一串函数与资源。现行权威说明只写到架构 overview。顺带同步 overview 中对已完成 Phase 2C 的原循环说明，不改历史报告。

使用既有架构审计器前后对比：只剩原 AI profiles/settings 双向环，9 条生产类型逆向边逐条保持，Server → src、src → server、shared → src/server 的运行时反向边仍为 0，Docker 手工前端 COPY 仍为 0，42/16 直接依赖、v65 与数据及协议没有改动。未改审计规则或 CI。

## 验证

- **单测：** Vault composable/组件/views 定向 107 个文件、1,398 项通过。新增三个可独立运行的测试文件（7 项）：手势阈值/取消/布局变化、正常阅读和 Monaco 滚动、in-flight 后收起、卸载与重挂；焦点归还、弹层 Escape 优先、Tab 回绕与监听器释放；朗读 consent/设置/提取请求迟到、阻止跨标签和取消后播放、不调用真实付费 Provider。最终增补的 Tab 回绕断言所在的三文件重新通过。
- **浏览器：** 相同 Chromium 149、视口、测试代码和 fixture。候选在独立端口、临时库和优化缓存中通过 42/42（平板手势、抽屉焦点、朗读和 Zen 全组）。基准首轮 37/42：含 Chromium renderer 崩溃、服务断开或页面缺失；已通过的用例不重复跑，仅在隔离环境补跑影响范围（编辑态下拉 1 项、Zen 全组 6 项）均通过。候选另有文件树移动及预览标签 13 项通过。两侧的相关断言与视觉基线未修改。
- **认证和草稿：** 真实会话撤销后重新登录并恢复草稿、第二浏览器失去 Diary 访问权（2/2），以及 Draft Store E2E-9 文档与恢复标签共存且不交叉保存（1/1），均通过。
- **静态/构建：** 客户端与服务端 TypeScript、Vite 生产构建、Brand audit、Icon lint（0 hard、8 条既有 soft）及架构扫描通过。按 AST 将两个 composable 的注册点内联回旧位置，42 个直接 watcher、Vue/路由生命周期及监听注册点按顺序逐项相同；朗读启动函数仅改绑定名和设置回调，异步步骤逐项一致。
- **未执行：** 候选的全仓单测/全部 E2E、真实 Docker 镜像、macOS/Windows 原生浏览器矩阵及正式 CI 留到授权提交后；Linux Chromium 使用规定视口，不等于 macOS 实机触摸、缩放和输入设备。未调用真实 TTS，也未接触生产数据。无视觉基线更新。

**后续：** ER-01、ER-02 保持 Resolved；ER-03 不因拆出三块而全量关闭。Zen 及核心工作区协调不继续拆，除非以后能独立保留顺序并证明确有收益。Phase 3B 需 Owner 另行授权、候选完整 CI 通过并重新确认 Ledger 范围；本阶段不动 Ledger/Board 页面、原语、AI 循环、发布策略。
