# Nuvyn Hotfix · Board 素材缓存会话隔离

实施基线：`main` 的 `040598fe2624ed871db69909f2c8acebf1432121`，[Phase 4A push CI #473](https://github.com/tangxiangxiang/nuvyn/actions/runs/47978183895) 16/16 已通过。独立 Hotfix；不改 Phase 4A 历史报告。只交本地补丁等 Owner 审查，未提交、推送、发版、部署或进入 4A.2。

## 根因与已确认影响

- 基线 `App.vue` 认证失效 watcher 清理 Board Metadata，但未调用 Material 的 `invalidate()`。素材面板按需挂载并走 `ensureLoaded()`，旧 singleton 仍为 loaded 便返回本地快照。合成素材在同一 SPA 同 owner 登出与重登之间被另一有效会话删除，旧版仍显示，且第二次打开素材面板 GET 为 0。保留的正向 E2E 在修复前预期两组加载共四个 GET、实际只有原会话两个，document 身份检查通过。
- 仅加 invalidate 不够。在测试中明确模拟 auth epoch 变化并清空 Source，再模拟同 owner 新登录；依次暂停原 panel 的 create/rename/archive/restore/delete，释放后旧版仍写全局 `upsert/remove`，包括删掉当前快照中同 ID 的项目，并发旧反馈。另实测注销后旧 uncertain archive 失败可触发一对额外读取和错误提示；旧删除确认在新会话才完成时，原版还能发出删除。这些是客户端旧结果/意图处理问题，不是证实的跨用户泄漏、服务端授权绕过或数据库损坏。
- 正常服务器授权照旧。拒绝发布旧结果不撤销已发生的服务端操作。Folder、Metadata、UI、Board export、Ledger、Markdown、Scene、Asset/授权、SVG、数据库和 API 不改。

## 认证与发布边界

- 权威认证状态/用户来自现有 `useAuth`；使用请求层已有的 `captureAuthSessionGeneration()` 作为操作凭据，而非用户名、ID 单比较或组件 mounted 标志。它会在登录/重新初始化、成功退出及确认为当前会话过期时推进；普通已完成认证的 ensureHydrated 不推进，取消登出也不推进。当前产品单 owner，不制造多用户模式。
- `App.vue` 为 Material 加专用同步 watcher：当有效会话离开 authenticated，或已知 owner ID 确实替换，立即清快照，在旧 workspace 销毁和异步回调继续前失去发布权。首次登录从无会话建立、有相同身份的正常状态读取、页面切换和关闭面板不清缓存。Metadata 原 watcher 与其它清理顺序完全不变。发起但尚未成功或已取消的主动登出不提前清理；服务端精确 session-required 引起的过期仍走既有协调器，Material 在认证状态实际切换时同步失效。
- `materialSource.ts` 无生产改动。原 invalidate 增加 Source generation、清 loaded/快照并立即解除 inFlight。在途旧 Promise.all 仍按原契约 resolve/reject，但只有相同 Source generation 可以整体发布；旧 finally 按 Promise 对象身份收尾，不能清新的请求。active 和 archived 仍并发，均成功才合并排序；同一 generation 原全量响应与 upsert/remove 的关系不变。
- `BoardMaterialPanel.vue` 在五种写入及读取时捕获当前有效 auth epoch，确认/网络/文件读取返回时按实际发布点检查。迟到成功不 upsert/remove，不发旧 toast、清新状态或关闭新对话框；迟到失败不触发刷新或反馈。合法 uncertain refresh 若先启动、后注销，Source 原 generation 拒绝其结果，显示错误前再核对操作凭据。无二次网络读取、轮询、通用缓存或请求框架。素材直接预览 API 未写这个 Source；正常插入走原 Board 保存逻辑。文件本地预检只更新局部表单，await 返回后也复用同一判定，不增加权限或文件规则。
- Phase 4A.2 前置：Owner 审查、本 Hotfix 的正式 CI 全绿，再依据新边界重新比对 Metadata / Material 所有权及 Promise identity、排序和请求数；不把旧会话问题或同会话整表竞态混进工厂抽取。

## 验证

- 确定性基线：5 类成功迟到、旧 uncertain 失败、确认跨会话共 7 项红测，修复后相同断言通过。另验证同会话关闭/重开时旧 panel 的有效 rename 仍被接收，且仅首开时 2 GET。这与按组件卸载粗暴丢弃不同。
- Source 专项用 deferred 分别以 active/archived 先返回，确认没有部分发布；invalidate 后新请求先完成，旧整表迟到不覆盖；另验证迟到 rejection 原样抛出、旧 finally 不清新 inFlight、新 ensureLoaded 复用同一个 Promise。原 Metadata/Material 及 auth 单测继续覆盖排序、调用数、同 generation 原行为。
- 定向 Vitest 35 文件、423 项通过，含新增 8 项 Panel、3 项 Material Source 测试，以及 Metadata、既有 Source 契约、Board 页面、素材 API、认证协调和请求观察。原 Panel/Source 绿色用例保持，不降低断言。
- Chromium 149 应用专项 12/12，通过两项新真实 SPA 重登（热缓存、旧 archived 已请求但返回被暂挂）、Board 搜索与资源/素材插入原有场景。每次初开 active/archived 各 1，同会话重复打开额外 0，注销期间 0，新会话额外只发 active/archived 各 1；旧请求跨会话到达不产生额外刷新或恢复被删除的素材。没有改 request 参数和生产路由。初轮合跑的快捷键用例因新测试复用了并注销了 worker 共享 cookie 而落入登录页；修正测试为每个用例另开真实独立浏览器 session 后，整个相关矩阵通过，未改旧用例。
- 另走既有专用真实认证浏览器配置：服务端撤销当前 session 后的 expiry、登录和草稿恢复，1/1 通过。浏览器均为隔离测试 Vault、SQLite 与合成素材，无生产记录；Excalidraw 有非阻塞 CDN 字体警告。
- 架构扫描：生产跨层边逐项与基线一致，server→src 运行时 0、AI 类型 9；src→server、shared→src/server 运行时 0。静态 SCC 仍只有 AI profiles/settings；Docker 前端手工源码 COPY=0；依赖 42/16，SQLite v65。模板及样式逐字节一致，认证协调器、请求观察、两份 Source 实现、服务端、数据库、Docker、CI 配置及依赖锁均未改。
- 未执行本补丁全部 push CI、Docker、macOS/Windows 实机，未验证多 owner（产品不支持）。未改变同一 generation 整表覆盖局部更新的旧语义。
- 客户端/服务端类型检查、生产构建、品牌与图标检查、`git diff --check` 通过。图标检查只有既有的 8 条软提示，构建有既有非阻塞警告。
