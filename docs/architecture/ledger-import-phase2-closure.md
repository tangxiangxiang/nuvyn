# Nuvyn Ledger Import — Phase 2 收尾报告

## 1. 阶段结论与基线

**Phase 2 实现只读 Import Planner，提交真实账务修改的能力仍未开发。等待独立设计与代码审查。**

- 本地分支：`feature/ledger-import`。
- Phase 1 原基线：`d89513190eeed5833a523f9a658b4786eff08c27`。
- 已同步 main：`a92bfad884e35a3c2f56bba34bc0f179260f98d8`。同步前使用独立索引验证 Phase 1 tracked patch 可应用，备份未提交内容，保留本地恢复点；快进基线后完整恢复 Phase 1 修改，无冲突。未提交业务代码、未推送、未合并 main。
- 最新远程 main 的 [CI #697](https://github.com/tangxiangxiang/nuvyn/actions/runs/51740600550) 16/16 全部通过；只代表 main 的这条提交，**不代表 Phase 1/2 未提交代码已通过远程 CI**。
- 已核对 main 的 Activity 初始年份与 grouped Ledger summary 修复；未改动这些生产逻辑，不覆盖此前全系统审计修复。
- Phase 1 的无损逻辑快照、独立最小变更集、严格来源及全局指纹、已删除记录和分组、收入扣减、预算、Projects 引用保留。两份 Phase 1 示例保持原样。
- 已读仓库 AGENTS.md、Ledger 架构和 Phase 1 文档/源码/测试，以及仓库内 Ledger 全局审计。独立 ChatGPT 对话中的全系统审计附件此前无读取权限，未绕过；以仓库最新审计修复提交为基线。

## 2. 安全输入

正式使用 **Immutable Baseline + Minimal Change Set**，不接受改写的完整账本作为导入请求。

沿用统一的 Ledger Exchange 解析和类型，利用现有流式读取工具先校验 Content-Length，再限制实际读取字节，fatal UTF-8 解码，词法扫描检查对象重复键（包括转义等价键）、危险键、嵌套深度与规范整数源 token，之后由原生 JSON.parse 构建对象；严格字段白名单、类型和版本检查。不引入第三方 JSON 解析器。拒绝不可信的余额、统计结论、计划、全量扣减数组及未经授权字段。

| 初版保护边界 | 限制 |
|---|---:|
| JSON 请求体 | 2 MiB，实际流累计；嵌套 16 |
| 单项变更 / 分类映射 | 1,000 / 100 |
| 映射展开后的实际目标数 | 1,000（含账户、分类、逻辑交易；组合派生原子行另计） |
| 真实账本累计保留交易 / SQLite 页面 | 10,000 / 64 MiB |
| 完整预检结果 / 明细分页 | 8 MiB / 每页最多 100 条 |

达上限明确失败（413），不截断数据、不中途应用部分结果。SQLite 页数上限覆盖整个数据库，原因为完整内存副本保留真实 schema/triggers；业务数据量较小但其他模块大于此限制的实例也会被拒绝。限额依据见压力测试，不宣称任何规模均可安全导入。请求取消在流读取及计算检查点处理。

## 3. 基线与领域校验

- 读取真实服务端快照与 SQLite 序列化副本位于同一 deferred 读取事务；WAL 并发写入不会混入另一时刻的账务事实。
- 稳定来源 ID、Phase 1 SHA-256、协议版本及真实记录版本全部重新校验。`ledger-exchange-source-mismatch` / `ledger-exchange-baseline-stale` 明确区分跨账本与过期；告知重新导出、生成变更集。预检结束再读取真实账本验证基线，实例连接替换也失效。不存在自动 rebase 或忽略旧基线。
- 账户只允许现有记录名称（包括现有 Service 允许的归档账户名称），分类只允许现有有效自定义分类重命名；受保护默认/系统分类及归档分类的原有改名限制不变。
- 规范化同类型名称唯一性检查；确定性拓扑排序释放名称，再按正常 PATCH 执行。交换名称等循环场景无法合法执行时拒绝，不生成临时名称。
- 逻辑交易按真实类型与归档白名单校验；收入、转账不允许提交地点，保留已有历史位置。余额调整只允许合规文本；已删除交易与内部 companion 禁止直接编辑。现有 Service 校验种类、有效分类、历史超长备注、版本、账号状态等。
- 扣减仅按稳定 ID 改名称；从真实快照重建顺序、金额不变的扣减数组和 gross；净收入、扣减数量、ID、金额严格不变。
- 分类映射显式展开，源及目标存在、同类型、目标有效。保护的是默认/系统分类自身及内部组合交易；普通交易原有分类归属可遵循正常 Service 规则重分类，归档来源亦可映射至可用目标。不删除/归档分类，不擅改金额。删除记录与内部 companion 不在作用域，以不重叠计数说明；作用域内但不合法的记录（例如归档账户）拒绝整个变更集；直接分类修改与映射冲突，即使目标恰好相同也拒绝。多个来源可映射至同一目标，禁止重复源、自映射、链及环。
- 合法无实际改变项目同样通过真实 Service 校验，在内存副本 savepoint 中回滚；不增加版本。任何错误，不返回部分可执行计划。

## 4. 确定性计划与预览协议

`shared/ledgerImport.ts`：`nuvyn-ledger-import-preview` v1。

- baseline、changeSetFingerprint、planFingerprint；按稳定 kind/ID/扣减 ID/映射来源排序、canonical JSON + SHA-256 分域。
- 直接、映射和 Service 派生的逐字段 before/after；记录 ID、预期和实际下一版本、交易类型/日期/金额等识别数据；包含必要版本变动，`asOf` 说明本次真实投影采样时间。
- 明确 executionOrder、所有映射实际交易 ID、排除已删除/内部行计数、noOps、分类差异、受影响月份和预算周期。
- 相同真实基线与语义变更集，即使输入顺序不同，或在不同时间预检，语义指纹相同。计划指纹绑定全部明细、执行顺序、分类和受影响周期，而非随时间移动的“当前周期/Activity 当天”显示结果。后者使用同一时间前后验证，不进入指纹。指纹不作为授权凭据或签名。
- [ledger-import-preview-v1.json](examples/ledger-import-preview-v1.json) 用 Phase 1 已有两份合成示例通过真实 Service 生成，测试逐项比对完整结果。示例为 1 个账户名称变更、2 笔逻辑交易/原子记录变更，0 阻断；非真实用户账目。

API：`POST /api/ledger/exchange-preview?offset=0`，原始 JSON change set，仅 owner、现有 CSRF/实例代际限制，no-store。每页重新做完整规划、对账、计算全量 planFingerprint；返回差异明细的 `offset,total,nextOffset`。客户端后续提交相同变更集及 nextOffset，核对相同指纹。汇总、映射与 no-op 均为全量且有上限，绝不以局部名义代替全量。无实际修改时 `canContinue:false`、`ledger-exchange-no-changes`；无持久化计划、没有 apply/commit/restore 写入路由。失败返回一个稳定机器码与阻断原因（不返回局部成功或原始 SQL/堆栈），详见架构文档。

## 5. 模拟隔离及财务对账

**隔离方法：真实数据库仅处理只读快照，真正的 Ledger Service/PATCH 只针对独立内存 SQLite 副本。不是在真实账本写入后回滚。**

- clone 保留 SQLite schema、外键、触发器、全部权威记录和版本。WAL 序列化副本只在内存中调整 SQLite file header 模式位；原始 WAL 不变。验证 clone 与 baseline 指纹完全一致。真实 Service 通过注入的 database/repository/时钟运行，不调用 HTTP mutation 路由或全局 DB 写入函数；禁止生成新业务身份。
- 每个实际变更核对目标值、未授权字段及下一版本恰为 +1、服务端统一时间。组合 parent 的真实伴随 note/版本更新列为派生，并保护 companion 原有 payee、地点、分类、费用及身份。完整原始列增量检查涵盖未导出的账户图标、卡号等字段；包括 Ledger 表、项目与项目引用、settings；副本 revision journal 仅允许已授权/派生身份的新增记录、合规保留前缀删除。
- 源数据库从头到尾不运行 Ledger 写事务，不产生真实 Ledger revision journal、审核、数据通知、缓存写入或网络/文件副作用。配置的 auth/session 中间件继续按原逻辑工作。预检异步每 32 项及阶段边界让出事件循环、响应 AbortSignal；同一进程只接纳一个昂贵预检（无队列、缓存或持久化任务）。异常/取消时关闭副本，必要时回滚副本事务；真实库不受影响。
- 在同一固定 as-of 前后复用 `assertLedgerExchangeFinancialFactsUnchanged` 精确比较逐笔金额、时间、资金流向、group、扣减、排除、归档、回收批次、完整 Projects 集合。复用现有 `projectLedgerStatistics`、`categorySlicesForTransactions`、`transactionEffectForAccount`、`projectLedgerBudgetExpense`、`naturalBudgetCycle`、`readLedgerActivityYear` 逐项比较；所有账户当前余额和逐账户逐月实际资金变动，受影响月份和预算周期+本期，所有活跃年份 Activity。未受影响的历史周期由不可变的所有原始交易事实、排除及周期规则保证。
- 分类统计按稳定分类 ID 对齐，count 为有效统计原子记录，recordCount 为所有非删除该分类的原子记录；金额是正式 Ledger 分类统计的带符号贡献。组织标签可变化，汇总财务事实不可变化。
- 例：原始工资净入账 ¥800.00（应发 ¥1,000.00、扣减 ¥200.00），净支出 ¥15.43、还款本金 ¥130.00；示例预检前后完全相同。两笔错误金额相互抵消的反例仍被 Phase 1 精确逐笔契约拒绝。

## 6. 实际测试与压力测试

| 验证 | 结果 |
|---|---|
| Exchange 与 Planner + Ledger error vocabulary | 39/39（37 个协议/规划测试、2 个错误契约测试） |
| Analysis export、projections、budget、service、Ledger migration/persistence/storage pairing 与完整 Ledger API（8 个文件） | 首轮 277/278。唯一失败为既有 v12 升级幂等测试超过原 5s 超时（同一时段进行静态检查，耗时 8.049s）；隔离单独执行原测试 1/1 通过。未改测试配置、超时或断言。合计 278/278 |
| 预检/导出/分页 API 最后定向重复验证 | 3/3（包含 101 笔真实预检跨页、owner/no-store、只读与 stale 拒绝） |
| Instance migration：真实加密包导出、链接/回收 Ledger 记录及 staged restore | 1/1，Phase 1 快照迁移前后相等 |
| TypeScript Server | 最终 `npm run typecheck:server` 通过 |
| Git diff/新增文件空白 & JSON 示例 | 校验通过 |
| 现有模块边界审计 | 通过对比，无新增循环（详见下文） |

去重统计：**318 项相关测试通过**（39 + 278 + 1），不将重复预检回归计入总数。用例覆盖真实 API 鉴权、恶意输入（转义重复键、UTF-8、超大/截断请求、原型键、整数/深度/数量等）、全局 stale（新增、删除、分类、扣减、预算、Projects，跨连接并发）、归档白名单、长备注、扣减名、合法无变化、类别唯一性与映射冲突、关联完整、组合正负手续费/提现、预算和双向对账、取消/异常及模拟触发器未授权字段变化、真实账本 byte-identical、示例重放和顺序确定性。开发阶段未运行全量仓库测试、全量 E2E、前端生产构建或本分支远程 CI。

可复现基准命令（Node 24，合成内存 SQLite、真实服务模拟，绝不读取生产账本）：

```bash
node --import tsx scripts/benchmark-ledger-import.ts 400 100
node --import tsx scripts/benchmark-ledger-import.ts 10000 1000
```

| 真实规模的合成压力 | SQLite / 变更集 / 完整计划 | 导出 | 完整预检 | RSS 前 → 后 | 源库 |
|---|---|---:|---:|---:|---|
| 400 笔 / 100 项 | 1,163,264 / 17,259 / 96,631 B | 63 ms | 839 ms | 105 → 132 MiB | byte-identical |
| 10,000 笔 / 1,000 项 | 8,724,480 / 170,259 / 674,809 B | 538 ms | 6,801 ms | 175 → 359 MiB | byte-identical |

两组均包含真实分类更改及交易对象更改，正常生成全部差异，财务等价验证成功，未提交源库。较早一轮在云机负载不同的情况下 10,000 笔预检为 10,160 ms；性能不是实时 SLA。

RSS 为进程执行前/执行后的采样值，不是精确峰值或 NAS 实机结果。数据规模上限按已测量的 10,000 笔 + 1,000 修改确定，而非承诺更大的账本可以接受。64 MiB 数据库上限是保守防护，未测试上限体积真实生产数据库。

## 7. 工程熵、文件与兼容性

- 新增 `shared/ledgerImport.ts`：只读预检契约（不改变 Exchange v1 数据结构）。
- 新增 `server/ledger/importPlanner.ts`、`importReconciliation.ts`：独立规划、模拟协调与正式投影编排；不复制 Ledger Service，不引入依赖或全局持久化。
- 更新 `server/ledger/exchangeValidation.ts`、`exchange.ts`：严格文本安全解析、限制、复用 canonical JSON；Phase 1 baseline 计算不变。
- 更新 `server/ledger/errors.ts`、`routes/projections.ts`、`routes/shared.ts`：稳定错误码与唯一只读预检入口。
- `server/ledger/projections.ts`：将既有分类聚合函数导出，无计算行为修改。
- 扩展 `server/ledger/exchange.test.ts`、`server/__tests__/ledger-api.test.ts`：完整协议、安全、业务、对账、隔离、并发、分页及 API 保护测试。
- 新增 `scripts/benchmark-ledger-import.ts`、`docs/architecture/examples/ledger-import-preview-v1.json`，更新 `docs/architecture/ledger-exchange.md`，新增本报告。
- Phase 1 未提交累积变更依旧保留（`shared/ledgerExchange.ts`、exchange 导出、pairing 只读身份、架构 cross-link、示例、测试 fixture、实例迁移验证、Phase 1 收尾报告）。未修改现有数据库迁移、业务 UI、财务计算或 Projects/Activity 数据模型。
- 模块边界审计：Phase 1 同步后 → Phase 2：跨层依赖 1,028 → 1,035；新增 7 条皆 server→shared（4 条类型引用，3 条复用共享 deduction/normalization 规则），没有 src→server 或 shared→server 新依赖。静态循环 1 → 1（历史 AI profiles/settings 循环，未扩大），opaque calls 21→21，未解析引用 29→29；没有新循环。未改 package.json/lockfile。
- Schema 仍 v92；零迁移、零新增依赖、零新增表；不重新启用财务 AI Agent。

## 8. 尚未解决的风险与 Phase 3 门禁

1. 预检是安全规划，不是执行授权。Phase 3 必须在真实 IMMEDIATE 写事务内从最新账本重新生成同一计划/指纹、核验确认内容与用户权限，再复用真实 Service 及明确顺序，写后对账、字段差异不符立即回滚整体；定义重复提交幂等、异常重试与提交后通知。预检结束至用户确认仍可能发生新写入，不能直接执行先前的计划。
2. 全局指纹是实际内容/正规 Service 版本的绑定而非事件审计；非正规 SQL 改写未导出的字段且故意不推进任何版本、或无版本数据完全恢复为同一状态，并不一定改变指纹。预检仍比较真实副本中这些原始列并保护它们；不支持绕过 Nuvyn 服务直接编辑数据库。配对身份沿用 Phase 1 已验证恢复谱系。
3. 页面查询和原生 SQLite/投影的单次同步段不能瞬间被中断；合作式取消保证检查点停止及私有副本安全释放。大账本可能出现秒级 CPU 占用，初版用容量与并发拒绝控制；实机 NAS 未测试。后续若实际规模超过边界，应先独立审查隔离和性能方案，不静默提高容量。
4. 本阶段不开发预览 UI，不开发实际 import apply，不开发第三方 CSV/Excel/AI Agent，无生产数据访问、NAS 操作、commit/push/merge/tag/release。正式提交前完整累计验证与 CI 由用户另行授权。

**阶段门禁：只读规划与测试完成后等待独立审查，禁止自动进入 Phase 3。**
