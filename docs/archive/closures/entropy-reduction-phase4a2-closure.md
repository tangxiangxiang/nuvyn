# Nuvyn Entropy Reduction · Phase 4A.2 Board Snapshot Source

## 基准与实施边界

基线为 `main` 的 `5a26b0d7261508281fda233a7ad45f1126a451e0`，[CI #474](https://github.com/tangxiangxiang/nuvyn/actions/runs/47981919430) 16/16。最近发布版本仍为 Alpha.21，SQLite v65。此报告随本地补丁交审，不代表提交、推送、发布或部署。

Phase 4A.1 合并了 Mermaid/Markmap 的挂载生命周期，保留各自调度和离线规则；其后单独修复了 Material 认证会话隔离。本阶段只合并 Board Metadata / Material 集合生命周期，不改 Folder、Markdown、Scene、资源授权、服务器、数据或界面。Gallery（含创建、移动和排序）、Editor（更新及删除）、Note Embed、全局搜索和素材面板继续走原公开入口；全局搜索专用的搜索请求未改。现行权威说明见 [Board collection snapshots](../../architecture/overview.md#board-collection-snapshots)。

## 一个生命周期，两个独立实例

两份旧代码各持有 Snapshot、loaded、generation、inFlight，并实现同样的开始读取、并发合并、刷新、发布、局部更新、删除与失效。现在这些知识只维护在 Board feature 内部的 `createBoardCollectionSource`，公开域类型、默认 Fetcher、注入方式、两套默认 singleton 和两条 re-export 路径不变。只有两个生产调用者，没有用于其他 feature 的通用缓存。

工厂接收 `fetch(): Promise<Response>`、`select(Response): readonly T[]` 和领域比较器。元素只有 `id: string` 的共同约束。独立的响应类型使工厂直接收到 Metadata 数组或 Material 的原始二元结果：Metadata 同步调用 `listBoards()`，按 lastOpenedAt → updatedAt → createdAt 排序；Material 同步从 false 到 true 启动两请求，由原 `Promise.all` 维持并行和整体失败，按 updatedAt 排序。两者再以原 ID 降序规则平局排序。比较器留在各适配器；工厂复制数组、不复制元素。Upsert 精确过滤同 ID、插入并重新排序，Remove 仍只过滤并替换数组。

每次调用工厂分别创建 shallowRef、loaded、generation 和 inFlight；公开 readonly 包装和 getSnapshot 语义不变。工厂只依赖 Vue，不读取 Auth、Router、API 或领域 DTO。Fetcher 仍同步调用，抛错仍同步传播；加载/刷新直接返回同一 pending Promise，没有 async 包装。Material 的映射和排序在原 `Promise.all` 之后的同一个回调执行。顺序为 generation 检查 → 转换和排序 → 替换 snapshot → 设置 loaded → 按 Promise 身份清理；转换失败仍 reject 并保留前一份快照。同步订阅者在发布时重入，仍拿到同一个 pending，settle 后走 loaded 无读路径。

Invalidate 先推进 Source generation，再清 loaded、脱开 pending 并置空快照。新请求可以立即开始；旧结果不会发布，但仍按原语义 resolve/reject，旧 finally 不会清新请求。Auth session generation 仍只由既有面板操作、确认、文件预检和反馈路径判断；原 App watcher（含 Material 专用同步 watcher）及 Panel 都零改动。Source generation 不承担认证或服务端授权。同一 generation 的完整刷新仍可合法替换期间发生的本地 upsert/remove；保留原 characterization，不在本阶段尝试新的缓存一致性策略。暂无新增的确认缺陷。

## 可核对的净变化

按同一口径去掉空行及独占注释，数值不把搬入工厂的代码算作删除。

| 指标 | 基线 | 候选 |
|---|---:|---:|
| Snapshot 生命周期 / in-flight 合并 / generation 失效 / upsert-remove 共同机制 | 各 2 | 各 1 |
| 领域排序 / 默认 singleton / 公开 Source 成员数 | 2 / 2 / 各 7 | 2 / 2 / 各 7 |
| 新全局状态 / 工厂生产调用者 | 0 / 0 | 0 / 2 |
| Metadata 物理 / 有效行 | 89 / 73 | 19 / 14 |
| Material 物理 / 有效行 | 86 / 73 | 23 / 18 |
| 工厂物理 / 有效行 | 0 / 0 | 59 / 53 |
| 三文件合计有效行 | 146 | 85 |
| 全仓近似生产有效行 | 167,238 | 167,177 |
| 全仓近似测试有效行 | 167,720 | 167,846 |

全仓按 Git 跟踪的 src/server/shared/e2e 源文件重新计算，排除生成 Emoji、内容和非代码测试资源；含可执行 E2E helper。不同阶段若过滤细节不同，不比较全仓绝对数，只比较同口径差值。增加两个泛型及三项装配参数，已计入净减 61；两个适配器分别依赖 API、域类型及工厂，工厂 fan-in 2 / fan-out 1（Vue，仓内 0）。并发失效逻辑从两处变成一处，域规则和状态仍不耦合。

模块边界扫描两侧同一命令。512 条生产跨层边（按起点/终点/类型去重）一致；server→src 运行时 0，9 条原 AI 类型边相同；src→server、shared→src/server 运行时 0。唯一 SCC 为 AI profiles/settings，Note Transaction SCC 未回归。Docker 手工逐文件前端源码 COPY 0，依赖 42/16，SQLite v65，配置及规则未改。

## 验证与验收状态

- 同一份 22 项 Source 矩阵在基线和候选通过。两个真实适配器的同步观察轨迹按事件项逐一相等：Metadata 为 `fetch → publish:pending → marker → settled`；Material（两种返回先后）为 `fetch:active → fetch:archived → marker:1 → publish:pending:archived,active → marker:2 → settled`。这能检测提前设置 loaded 或 Material 多插一层 then，不只比数组终值。还覆盖数组引用替换、元素身份、同步异常、排序回退、旧请求 rejection/finally、刷新失败保留快照再重试、两个 Material/Metadata 相互隔离、同会话整表覆盖局部更新。
- 候选定向测试 34 文件、358 项通过；含 Folder/Board 原测试、Panel 五种旧操作、旧确认、旧不确定错误、同会话重开、认证、编辑器和搜索。
- Chromium 149：应用测试共 19 个既有场景通过（18 个首轮通过；手机 Gallery 滚动在首轮组合中一次未滚动，隔离核对同断言在干净基线和候选均通过，原因未确认）。另有一项不进入补丁的浏览器对照：真实创建/改名/收藏/最近打开/删除白板和五种素材操作，两侧的页面集合 GET 轨迹完全一致：`/api/board`、`/api/board-materials`、`/api/board-materials?archived=true`，回 Gallery、关开素材面板及正常操作均未多发集合读取。真实插入仍由既有资源用例验证。最初 Portable Chromium 报 Skia 字体配置错误；仅更换为容器系统字体配置，未改产品或既有测试断言。临时测试使用隔离 vault、数据库和合成素材。
- 两项原同文档、真实登录/登出回归在基线和候选均通过，保留独立认证 Cookie。旧 archived 不释放时新会话已开始新请求；旧会话初次读取两次，同会话重开不增，注销期间不增，新会话再精确两次，旧响应到达不增。另外，既有认证专用配置的 Board 默认入口和服务端撤销后重新登录及草稿恢复均通过。候选合计 22 个不重复的浏览器场景通过。
- 客户端和服务端 TypeScript、生产构建、品牌与图标检查、架构审计、git diff --check 均通过。图标仅有 8 条原有软提示；构建有非阻塞警告。本云端无 Docker。
- 未执行候选整套 GitHub Actions、Docker 和 Windows/macOS 实机测试；按约定待 Owner 授权正式提交后执行完整 CI。ER-09 目前为“共享实现完成、待正式 CI”，全绿后才评估 Resolved；Phase 4A.1 Markdown 与本阶段 Board 各只共享机制、不共用运行时状态。ER-01/02/06 保持 Resolved；ER-03 保持 Partially Resolved；ER-07 保持 Phase 3C 验收边界；ER-05/08/10 不变。ER-04 仍 Deferred to Phase 4B；需本阶段审查和正式 CI 完成后另行授权，单独验证文件描述符、fsync 和真实恢复/故障路径。未开始 Phase 4B。
