# Nuvyn Ledger Import — Phase 2.1 Planner Hardening 收尾报告

## 1. 阶段结论与基线

**F01、F02、F03 本阶段收敛完成，等待独立审查。** 保持完整 SQLite 隔离方案 A；将有实测依据的物理数据库上限从 64 MiB 调整为 **128 MiB**。一次请求只做一次完整预检，返回完整且受 8 MiB UTF-8 字节限制的计划；取消服务端分页和重复完整 JSON 序列化。未实现实际账务写入。

- 分支 feature/ledger-import，开工本地及远程 HEAD：677f1ac4a5e30e2e50239713920f98e1e64a3ba6，工作区原本干净。
- main 基线 a92bfad884e35a3c2f56bba34bc0f179260f98d8，其 [CI #697](https://github.com/tangxiangxiang/nuvyn/actions/runs/51740600550) 16/16 通过；现行 Workflow 仅 main/PR 触发，Phase 2 分支提交没有远程 CI。本阶段本地修改没有远程 CI 结论。
- 保留 Phase 1/2 的 Exchange v1、Change Set v1、完整身份、严格全局基线、版本、财务不变量和原始字段验证；不修改此前 main 全系统审计成果。
- 全部实验仅使用隔离合成库；无生产数据、NAS 操作。

## 2. F01 容量问题调查与方案选择

### 实际存储边界

Nuvyn 单一应用 SQLite 由 server/db.ts 管理，多模块共用。源码、迁移、架构文档确认：

| 模块 | SQLite 内 | 外部存储 |
|---|---|---|
| Note | documents、标签、索引、摘要、关联、embedding BLOB、历史元数据 | Markdown 正文、Vault 文件、Git 历史和原始附件（search-and-indexing、storage 文档） |
| Diary | diary_days/events/tasks 等加密字段 BLOB、关系与版本/删除元数据 | 加密日记附件文件单独存于 data 下 |
| Board | boards、board_scenes.engine_data_json/persistent_app_state_json、回收/文件夹状态；场景 JSON 可明显增加体积 | 图片二进制/缩略图在 asset storage，SQLite 保存元数据与引用 |
| Projects | projects、project_references、稳定 ID 与约束 | 关联原数据仍归对应模块 |
| 附件等 | assets SHA/字节长度/storage key、资源登记与引用/回收日志、settings、auth、AI 等 | 实际文件外部；原始附件大小不直接等量增长 SQLite |

整库绝不能等同 Ledger。使用真实 schema 的 Board 元素 JSON 构造数百白板是合理的膨胀压力场景（900 个普通矩形元素/板，约 0.36 MiB/板，无填充表或真实资源），不代表生产用户一定有相同场景。

原 guard page_count × page_size 是逻辑 SQLite 镜像物理大小，包含 freelist，不能用 page_count − freelist_count 冒充实际序列化大小。128 MiB free 场景实测 127.94 MiB 页面、126.83 MiB 空闲页，仍按约 128 MiB 序列化；不自动 VACUUM、不改真实库。WAL 文件物理字节并不等于一致性镜像字节；SQLite 同一 read 事务下 serialize 读取已提交页。WAL 并发写入后的最终指纹复查仍必要。

已安装 better-sqlite3 src/objects/database.cpp：JS serialize 调用 sqlite3_serialize(...,0)，返回带释放回调的 Buffer；构造内存 Database(Buffer) 时 native sqlite3_malloc64(length) + memcpy，后由 deserialize FREEONCLOSE 释放。原库页缓存、序列化 Buffer 与 native 副本同时存在，JS 快照、原始字段与投影也占资源，不能直接按 DB 文件大小承诺峰值。建立副本后即解除对序列化 Buffer 的引用（不是强制 GC），取消时 generator finally 仍关闭副本。

### 方案比较

| 方案 | 安全及一致性 | 内存/隐私/维护 | 裁决 |
|---|---|---|---|
| A：完整内存副本 + 有据容量边界 | 同个 deferred read snapshot，schema/FK/triggers、Projects 完整；验证指纹、真实 Service、原始列和财务不变量 | 容量线性增长；内存含其他模块数据但不写入敏感临时文件；改动小、跨平台延续现有 binding | **本阶段采用** |
| B：Ledger 依赖表受控子集 | 需完整证明表、索引、trigger、sequence、外键、Projects/settings 依赖闭包；保持真实 Service 与 raw 检查 | 降低其他模块耦合；schema 变化容易漏表/触发器，增加复制和验证维护成本 | 仅在 A 不满足实机时另行设计与审查 |
| C：完整受控磁盘副本 | 保持 schema、约束、WAL 一致性、独立 Service 和最终复查；可研究 SQLite backup | 降低镜像内存但引入敏感整库临时文件、权限/加密/掉电清理/跨平台与磁盘不足风险 | 不实施；需独立安全设计 |

### 容量实验与决定

开发环境：Linux 云端、Node 24.24.0、约 9.7 GiB RAM，开始报告约 9.3 GiB 可用、无 swap。逐个合成进程执行；脚本按报告 free memory 保守准入（4×目标镜像 + 1 GiB 余量），载荷为全合成文件且 finally 删除。MiB = 1,048,576 bytes。RSS 高水位为 OS 进程生命周期 process.resourceUsage().maxRSS，可能含造库、前置 export/serialize digest 和验证；不是仅预检区间的精确峰值。另采样各阶段 RSS/heap/external/arrayBuffers。没有 NAS、Windows、macOS 真机测试。

旧 64 MiB guard：400 交易、100 修改、127.93 MiB Board 整库，**413/databaseBytes**（6.96 ms，未执行 serialize/clone），证明 Ledger 小而其他模块较大也会阻断。随后以本地临时 256 MiB 试验上限测量，没有加入运行时绕过参数；试验完成后正式选择 128 MiB。合成 WAL 文件预先 checkpoint，WAL 并发单独测试。

| 合成场景 | 实际 pages MiB / freelist MiB | 修改 | 预检 ms | 最长同步段 ms | OS RSS 高水位 MiB | heap / external 峰值采样 MiB | 结果 |
|---|---:|---:|---:|---:|---:|---:|---|
| 32 MiB 目标 /84 白板 | 31.71 / 0 | 100 | 968 | 302 | 240 | 35 / 38 | 通过 |
| 64 MiB 目标 /172 白板 | 63.79 / 0 | 100 | 1145 | 314 | 244 | 34 / 70 | 通过 |
| 128 MiB 目标 /348 白板（2 次）| 127.94 / 0 | 100 | 1055 / 1126 | 239 / 322 | 371 / 384 | 35–37 / 134 | 通过 |
| 256 MiB 试验 /699 白板 | 255.86 / 0 | 100 | 1737 | 570 | 629 | 35 / 262 | 试验通过但不采用 |
| 128 MiB 删除白板（大量 freelist） | 127.94 / 126.83 | 100 | 1849 | 752 | 372 | 35 / 134 | 通过，仍按整库 |
| **最终 guard**：1 万交易 + Board 数据（2 次） | 127.86 / 0 | 1000 | 5304 / 4527 | 845 / 864 | 533 / 594 | 130/127 / 134 | 两次通过 |
| 最终 guard 拒绝 256 MiB | 255.86 / 0 | 100 | 9.41 | 6.36 | 359（含造库/digest；预检 RSS 103） | 16 / 6 | 413，不构造副本 |

正常/超限场景完整源镜像 SHA-256 保持一致。31.72 MiB WAL 合成库另一个连接在第一 checkpoint 后通过真实 Ledger Service 提交备注修改；预检最终返回 ledger-exchange-baseline-stale，无计划；源镜像与 **writer 提交后的镜像** 完全一致，写入未丢失、预检未修改源库（2918 ms）。原有 WAL 并发用例另覆盖读快照期间类别、交易、预算变化及初始快照后新增/修改交易。

**选择 128 MiB**：实际测试约 128 MiB + 10,000 笔/1,000 项的进程 RSS 高水位约 594 MiB；256 MiB 仅小账本已到 629 MiB，叠加大账本 JS/原库内存将更高。不能任意放宽到 256/512。128 MiB 仍包括其他模块与空闲页；超过即拒绝。若生产合理规模超出，应收集实机证据再审 B/C，不能绕过 guard 或要求用户手工 VACUUM。其他限制保持：10,000 retained transactions、1,000 expanded changes、100 mappings、2 MiB body、8 MiB full plan。

## 3. F02 单次完整预检

POST /api/ledger/exchange-preview，owner/CSRF/no-store 保持。原每个 offset 都重新解析、读库、clone、模拟、对账、求全量指纹，最后切片。源码搜索确认没有生产前端调用，仅删除预检分页专属 offset、nextOffset、page.total、pageSize、切片、参数解析和旧分页模式，**不影响其他 Ledger 分页**。LedgerImportPlan 原本已定义全部字段，不存在还需删除的共享分页类型。

- 返回完整 v1 Plan：baseline、overview、两个指纹、asOf、全部 differences/mappings/noOps/executionOrder、reconciliation、categoryDifferences、affectedMonths/affectedBudgetCycles、warnings。
- 不添加缓存、session、计划表、TTL、队列或额外 API。Phase 4 客户端在完整结果上本地分页、搜索、筛选、虚拟渲染。
- 保留差异增量 bytes guard（避免累积过多差异），同时完整 JSON 实际 Buffer.byteLength 检查。规划器生成并校验单一 JSON 字符串，HTTP c.body 直接返回同一字符串 + JSON UTF-8 Content-Type，避免第二次 stringify。超限整请求失败，不返回部分计划。
- 101 笔实际 API 集成用例一次返回全部 101 条、完整 executionOrder 和相等对账；实际 db.serialize 仅 1 次、响应无 page。owner、跨站 CSRF、no-store、stale、超大请求保护保持。1,000 项直接修改及 100 个分类映射/1,000 展开变更的完整 JSON 均经过真实 Service。
- 100 分类映射/1,000 展开场景完整结果 676,311 B，2,388 ms，源镜像不变。1,000 行过去每 100 行查看一次就需 10 次全量预检，现在只需一次。原 Phase 2 合成计划逐项重放测试通过，指纹与内容同原示例，故示例文件无需改动。

### 8 MiB UTF-8 边界实测

用极端合成历史备注（中文三字节），合法缩短为短备注，输入小但旧值大。近限完整 JSON **8,375,723 B**（上限 8,388,608 B，旧值完整），plan 1122 ms，最后 JSON.stringify 7.87 ms。serialize 前/后采样 heapUsed 74.81→80.14 MiB、RSS 209.13→214.50 MiB，进程 HWM 229.43 MiB。超限单项差异仍在限额内但完整 envelope 超出，最后 JSON.stringify 38.04 ms（heap 102.10→107.44 MiB、RSS 219.08→224.46 MiB），返回 413/previewBytes、无计划，源镜像一致。单测明确检查进入了最终 planSerialize 阶段、UTF-8 字节而非 JS 字符数、成功旧值未截断或失败完全拒绝。该备注是对抗性合成压力，不代表正常历史备注。

## 4. F03 同步成本及有据优化

内部可选 observer 测量各阶段 performance.now 差值；正常请求不传 observer、不采集或保存性能/敏感内容。Async driver 每次 generator.next 计时，记录最长连续同步段；serviceSimulationWall 含批次间让出。Node monitorEventLoopDelay（10 ms resolution）是**采样**，短跑 p99 样本少不能作 SLA；最长同步段另行直接测量。内存按阶段采样 rss/heapUsed/external/arrayBuffers，加上进程生命周期 OS maxRSS；SQLite native buffer 不全在 JS heap/arrayBuffers 内。GC、allocator 与缓存影响 RSS，区分前后、采样峰值与高水位。

原提交 677f1ac4 在同云机重新运行旧 benchmark：400/100 682 ms、10k/1k 5158 ms，仅有前后 RSS（109→139/174→357 MiB），无阶段/峰值。加入 observer 及完整响应后、**尚未优化日期/equal/额外 checkpoint** 时测得 10k/1k：5678 ms、最长 sync 2104 ms；periodSelection 778 ms、before/after reconciliation 974/917 ms，重复相同 instant 的 civil date 转换、重复同一天预算周期映射与原始/差异逐字段大量相同 primitive canonical JSON。

仅针对上述热点：
1. 请求内 Map 按实际 occurredAt 和已验证不变的 Ledger timezone 复用权威 ledgerLocalDateForInstant，每个 affected civil date 只求一次周期映射。before/after 仍分别读取模拟 repository 并独立调用权威财务投影；无缓存财务结果。不改变金额、周期、计数或 as-of。
2. 相等 primitive/同一引用先走 ===，其他仍 canonical JSON 精确比较。逐笔事实、raw 列权限/版本/Projects、最终 live baseline、clone fingerprint 均保留。
3. 在私有 clone 准备与 before reconciliation 间增加 checkpoint；保留 32 项 service 批次和阶段 cleanup，不跨循环持有真实写事务。
4. 完整 plan 只序列化一次，副本创建后解除原始 image Buffer 引用。无新增持久化或全局计划缓存。

| 10k / 1k 内存合成规模 | 优化前阶段测量 | 优化后第 1/2 次 |
|---|---:|---:|
| 全预检 | 5678 ms | 5328 / 4954 ms |
| 真实 snapshot read | 448 ms | 904 / 390 ms |
| SQLite serialize | 2.00 ms | 2.32 / 2.09 ms |
| clone initialize | 2.94 ms | 4.40 / 4.39 ms |
| clone fingerprint snapshot | 281 ms | 491 / 530 ms |
| period selection | 778 ms | 218 / 100 ms |
| before projection | 974 ms | 931 / 835 ms |
| service simulation wall | 534 ms | 548 / 633 ms |
| after snapshot | 412 ms | 407 / 535 ms |
| financial fact invariant | 152 ms | 118 / 219 ms |
| difference build | 131 ms | 73 / 85 ms |
| raw verify | 319 ms | 273 / 333 ms |
| after projection | 917 ms | 674 / 698 ms |
| final live recheck | 576 ms | 446 / 418 ms |
| plan build / stringify | 36 / 4.0 ms | 27/5.1 / 29/4.7 ms |
| 最长同步段 | 2104 ms | 931 / 1174 ms |
| event loop delay max（采样） | 1015 ms | 956 / 1183 ms |
| OS 进程 RSS HWM | 359 MiB | 351 / 370 MiB |
| heapUsed / external / arrayBuffers 峰值采样 | 123 / 15 / 2.4 MiB | 129–147 / 15 / 2.2 MiB |

400/100 最终 instrumented 1141 ms（最长 sync 414 ms，RSS HWM 131 MiB），对比旧未 instrumented 682 ms 存在环境负载、GC、observer 波动，不能宣称所有耗时变快。10k 分阶段数据显示重复日期计算显著下降、最长同步段减少；F02 完全消除分页的重复规划。128 MiB + 10k/1k 两次最长 sync 845/864 ms、loop delay sample max 846/864 ms；仍有明显同步阻塞，不能声称零卡顿。暂不引入 Worker 或调度框架。发布前根据 NAS 实机评估；如不接受秒级段，则另行审查私有副本规划移出主线程的方案，必须验证数据转移、内存、取消与新旧实例基线。

### 连续资源释放

128 MiB + 400/100 在**无显式 GC**下重复 3 次均通过、同指纹、源镜像不变；OS RSS HWM 370/393/415 MiB，计划后加验 digest/让出时 RSS 123/137/157 MiB、heapUsed 17.3/16.0/16.2 MiB、external 134/134/262 MiB。external 采样含校验 digest 的序列化 Buffer 和未回收外部分配，不是实际 RSS；不能把短跑描述为长期零泄漏。开启 benchmark-only 手动 GC 的 10k + ~128 MiB 连续两次，收尾 heap ~25/23 MiB、external ~6 MiB、RSS ~316/325 MiB；V8/SQLite allocator 可保留页，不要求 RSS 回到启动数值。应用自然 GC，不强制 GC。取消、异常、busy、超限后 admission 恢复均有测试。

可复现命令（全合成）：

    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 400 100
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 10000 1000 0 live 2
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 400 100 32 live 1
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 400 100 64 live 1
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 400 100 128 live 2
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 400 100 128 free 1
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 10000 1000 128 live 2
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 400 100 256 live 1
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 400 100 32 wal-race 1
    node --import tsx scripts/benchmark-ledger-import.ts 400 100 128 live 3
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 1000 1000 0 mapping 1
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 1 1 0 near-response 1
    node --expose-gc --import tsx scripts/benchmark-ledger-import.ts 1 1 0 over-response 1

256 MiB **成功**试验仅使用临时 256 MiB 本地源码常量，完成后恢复；最终代码运行 256 命令应返回明确超限。没有绕过容量的运行时参数，勿将试验边界当生产建议。

## 5. 回归验证

- 46/46：Exchange/Planner、Ledger errors、auth.csrf。保留 Phase 2 的安全契约，新增完整 JSON UTF-8 近限/超限、容量 guard 与超限后的正常重试；batch 取消测试改为实测 checkpoint，确认已执行第一个 32 项真正私有 Service 批次后取消。没有降低旧断言或延长超时。
- 3/3：真实 API exchange/preview 定向，owner、CSRF、no-store、完整 101 条单次响应、一次实际 serialize、stale、体积拒绝、源数据与 journal 不变、无 apply 入口。
- 202/202：Ledger service、projections、budget 回归。
- 合计 **251 项定向测试通过**；server TypeScript 检查通过；模块依赖审计比较及 diff whitespace 校验通过。Phase 2 示例重放内容和指纹保持一致。没有本阶段全量 E2E、构建或分支新 CI；提交阶段按 AGENTS.md 再做累计验证。
- 大库、连续预检、1000 direct/mapping、响应近/超限和 WAL race 均取得各自预期（含拒绝）。正常/异常/取消/超限场景源账本隔离检查保持不变；WAL race 只存在已授权合成写入者的明确改动。

## 6. 工程熵与文件清单

- server/ledger/exchangeValidation.ts：128 MiB 实测 guard、删除预检 pageSize，其他协议限制不变。
- server/ledger/importPlanner.ts：内部可选测量、解除 image 引用、增加私有检查点、精确等值快速路径、唯一受限完整 JSON。
- server/ledger/importReconciliation.ts：请求内 civil date memo、去除同日重复周期映射；仍读真实独立 projection。
- server/ledger/routes/shared.ts / projections.ts：删除预检 offset、total、nextOffset、差异切片和参数解析，发送已校验 JSON。
- server/ledger/exchange.test.ts、server/__tests__/ledger-api.test.ts：完整响应、安全/资源边界及增强回归断言。
- scripts/benchmark-ledger-import.ts：合成 Board/WAL 容量、阶段、RSS/heap/external/arrayBuffers/loop、连续测量。
- docs/architecture/ledger-exchange.md、本报告。shared/ledgerImport.ts 原无分页字段，Exchange/Change Set v1 及原预检 JSON 示例均未发生语义变化，无需改动。

执行 node scripts/audit-module-boundaries.mjs：Phase 2→2.1 cross 1035→1035（边 ID 完全相同），static cycles 1→1（既有 AI profiles/settings 循环，未扩大），opaque calls 21→21，unresolved 29→29。删除预检路由内部分页常量依赖，无新 cross edge。核心仅增加可选测量及日期 memo 并删旧分页，无第二套 Service、重复财务计算、第三方依赖、持久化状态或后台框架；大部分新增代码用于可复现基准与测试。Schema 仍 v92，零迁移，无 AI Agent、实际 apply、前端开发。

## 7. Phase 3 安全边界

直接可复用：Change Set 严格解析、真实 baseline、分类映射展开/归一化及重命名确定性次序、真实 Service patch 参数（含 gross/deductions）、归档/no-op、组合派生变化、授权列验证、逐笔财务不变量、真实 reconciliation、语义计划指纹。Phase 3 确有需要再作小块共享函数提取，不提前建立框架。

- 预检 hash 不是签名或授权。用户确认完整计划后，必须在真实 IMMEDIATE 写事务内重新生成操作、校验最新真实账本基线/指纹/权限。保留同一固定 as-of 获得一致投影，确认时独立验证实际写入授权；禁止直接用旧计划执行。
- 实际 apply 必须在同事务验证版本、派生变化、全部授权字段、raw columns、Projects、财务不变量与对账；不符整体回滚，no-op 不增版本。不得跨 event loop 让出持有真实数据库写事务。
- 预检取消、超限不触碰真实写事务/日志，Phase 3 的实际幂等、提交后通知、实际写异常和重复确认需下一阶段审查。
- 当前容量仍受完整 SQLite 物理大小影响；若因大 Board/Diary 或 freelist 被拒绝，先测量再复审 B/C，不自动清理或裁剪。NAS native RSS/CPU/延迟、其他设备及更复杂实际数据分布未验证；10k 下同步段达 1.17 秒，应在实机检验响应性，不合适再提交 Worker 或 schema-preserving subset 的独立设计。
- 本阶段严格只读，不自动进入 Phase 3。未提交、推送、合并、发版，无生产数据或 NAS 操作，等待独立审查。
