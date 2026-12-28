# Nuvyn Ledger Import — Phase 3: Transactional Apply

审查日期：2026-12-25。**本地功能实现及隔离安全验证完成；高负载性能与 NAS 实机门禁尚未放行。** 不自动进入 Phase 4，不将本报告视为生产发布许可。

## 1. 基线与决策

`feature/ledger-import` 启动时本地、远程均为 `cbab6b18b48d05cf68299f377c38dfa6ada85023`；main `a92bfad884e35a3c2f56bba34bc0f179260f98d8`，[CI #697](https://github.com/tangxiangxiang/nuvyn/actions/runs/51740600550) 通过。交付前再次以 git ls-remote 确认两个远端 SHA 未变。该 CI 不覆盖 Phase 3；本阶段代码未提交/推送、未合并、未发版。数据库 v92。

先完成 [备份与事务安全设计审查](ledger-import-phase3-design.md)。Owner 确认选择 A：用户保存原有完整加密实例包，并由服务端实际验证保存文件，再执行导入。现有迁移临时目录不能当作持久备份；不引入第二套备份格式/目录/自动任务，不把 Exchange JSON 当作备份。完整实例恢复会恢复所有模块到备份时间点，**不是单独 Ledger undo**。实际生产恢复须用户明确操作。

## 2. 事务、副作用与实现边界

- `runLedgerWrite` 默认最外层 IMMEDIATE，同连接内嵌套调用复用事务，同步回调/thenable 的既有防护完整保留。Preview 独立 SQLite memory clone 保留。
- 提取 `importPlanner.ts::executeImportSteps`，Preview 与 Apply 共用同一真实 Service PATCH、分类映射、确定性顺序、无操作 savepoint、归档字段限制、派生 companion 差异、原始权威字段、财务对账与确认计划。只有私有 Preview 可在步骤间让出 event loop；Apply 同步推进同一个生成器，不额外提交、不向真实事务引入 await。
- Ledger revision/journal 是 SQLite triggers 和已有收入扣减 repository 写入机制，同事务回滚；不是外部通知。Service 没有需要批量 suppress 的外部 per-record 成功通知。实际提交成功后的 API receipt 才是前端刷新依据；Phase 4 复用 Ledger/Home/Projects/Activity 现有读取和刷新，不新增事件总线。已提交但刷新/网络失败不能宣称事务回滚。

## 3. API、确认、并发边界

正式契约见 [ledger-exchange.md](ledger-exchange.md#phase-3--transactional-apply-owner-held-backup) 和 `shared/ledgerImport.ts`。

- `POST /api/ledger/exchange-backup-verify`：既有 Owner/CSRF/Origin/instance generation 防护 + Owner 再认证，用户选已保存完整加密 `.nuvyn` 包，流式上传，独立解密校验，临时目录按现有维护机制持有、清理。输入为 binary 文件与现有迁移风格的百分号编码密码/大小 headers；保存确认不可替代文件本身。
- `POST /api/ledger/exchange-apply`：严格 JSON，完整 Change Set、显式确认、确认的 change set hash 与 plan hash、asOf、短期 backup proof、Idempotency-Key。未知/重复键、非法 UTF-8、超限、伪造执行顺序或财务声明均拒绝。共享读 preview 与整个 apply envelope 2 MiB、1000 expanded changes、100 mappings、10000 retained transactions、128 MiB DB、8 MiB preview 继续生效。
- 新确认 hash 使用 `nuvyn-ledger-import-plan-confirmed:1\n`，绑定整个 unsigned plan，包括 asOf、全量 reconciliation/current cycle、overview、warnings、mapping、derived 及 execution order。老 Phase 2 hash 不可用于新 Apply；Exchange/Change Set 格式与版本没有改动。真实写入 `updatedAt` 是服务器时间，不回填客户端 asOf。实际 commit 前再校验业务时区当天和 15 分钟 freshness；跨午夜/月/年/预算周期、时区或基线变更，要求重新预检。没有将客户端 hash 当成认证或签名。
- 现有实例写入 admission 贯穿整个请求，避免维护/实例恢复/数据库连接切换；在只读预检后与写事务前重查实际 db/runtime、session、Vault/Data 与配对状态。Preview、backup 验证、Apply 共用单昂贵任务 admission，拒绝并发，释放在 finally。普通 Ledger CRUD 可在异步预检/上传中发生；写事务前和 IMMEDIATE 内基线/备份 proof 都会捕捉变化。异步阶段可取消；同步事务开始后不以 HTTP 断开为失败依据。

## 4. 备份创建和证明

既有在线实例包导出流程负责生成文件，用户独立保存；服务器重新接收**实际加密包字节**、Owner 重新认证，并使用既有 `receivePackage`、`withVerifiedCandidate`、`checkDatabase`（由 package 验证链调用）、配对检查、capacity、私有 workspace、安全密码缓冲清理。取消、权限/磁盘/认证/完整性问题均不发出可用 proof。禁止 partial package。

真实独立候选 SQLite 读取 Ledger exchange baseline 与 raw authority（所有 ledger 表、projects/project_references/settings、sqlite_sequence、逻辑 SQLite DDL），与当前 live 一致读取证明完全比较。卡号/图标等未导出字段、版本、预算、回收站、组合、项目引用、journal/receipt、DDL 都受约束。SQLite 原始整数超过 JS safe integer 时用类型标记保持精确。连接 raw 状态变化使 proof 失效，即使旧 Exchange fingerprint 未变化。此保守 raw 范围也可能因其他项目/settings 变更触发重做备份，比过期备份保护新账本安全。HMAC 绑定用户/会话/实例代次、包 ID、有效期、真实 baseline、raw digest；只返回 opaque proof，既不返回 digest，也不持久保存密钥、计划、上传包、差异或密码。进程重启 proof 作废；用户仍持有原包，可在基线有效时重新验证。独立文件的持久保留是 Owner 的明确责任（服务器不能证明终端的磁盘写入已持久化）。

所有加密及解码、验证、网络、文件 I/O 在真实写事务之外。使用现有 staging/临时 job 及崩溃清理；文件不在公开目录、无新持久 backup 管理器。备份验证过程中独立的会话有效性 monitor 可取消耗时任务，退出清理 interval 和工作空间。重复已成功请求走幂等 receipt，原则上不再验证/创建备份。

## 5. 实际事务顺序及精确授权

1. 严格解析确认请求，先查询现有 operation-scoped receipt；如相同请求成功则返回原摘要。
2. 当前身份、asOf、基线、raw backup proof 检查；重新运行隔离 preview，比较完整确认 hash；无实际变化拒绝。
3. 重新检查实例及 pairing；在同一连接 `runLedgerWrite` 开 IMMEDIATE；再次读取成功 receipt 与真实基线、版本、raw authority、业务日期及 proof。
4. 共用计划准备/排序/Service，禁止新 ID，不触碰未授权金额、日期、账户关系、交易类型、统计排除、归档、删除或 Projects IDs。原始扣减顺序/ID/金额不变。实际派生 companion note/version 必须是预览已经确认的差异。no-op 使用 savepoint，验证后回滚。
5. 实际 after snapshot、精确 before/after raw 字段权限检查、immutable 逐笔财务事实、对账投影及完整语义计划 hash 一致。校验 schema/记录集合、实际 version、server updatedAt、journal 顺序/数量/16384 保留边界以及 SQLite sequence。实际确认时间不由客户端写入。
6. 真实财务不变量校验完成后，使用已有 `ledger_idempotency` 表写一行小型 receipt，并重新比对全部原始权威状态：除了该精确 receipt，没有额外变化。异常抛出由 IMMEDIATE 原子回滚，不写未来成功记录，不先提交再检查。
7. 成功 201 响应 [ledger-import-apply-v1.json](examples/ledger-import-apply-v1.json) 是真实合成账本执行产生的摘要，包含 baseline/result/plan fingerprint、账户/分类/逻辑交易/原子行/mapping/no-op 计数、对账通过、backup ID 和服务器事务提交前记录的时间。仅凭成功 receipt 发刷新提示；不返回完整账本、不暴露路径或秘密。

## 6. 幂等、并发及恢复

- 复用现有 `ledger_idempotency` 原始储存和 canonical serialization，独立 scope `POST:/api/ledger/exchange-apply`。不放宽旧 Create DTO 的响应校验。新 receipt 严格字段、摘要限长，保存 canonical request fingerprint（不保存原始请求或密码）；插入与真实账务在同一事务。相同 key+内容返回原结果，过期 proof/preview 不阻止**已经成功**的 replay。新请求经过真实 proof 检查；相同 key 不同内容冲突；新 key+旧基线拒绝；失败不消耗 key。
- 独立 WAL 写入介入实际 preview 和 apply 之间时，真实事务拒绝过期基线并保留其他 writer 已提交改动。并发昂贵操作立即 busy；现有普通 SQLite busy 错误映射保留。
- 进程异常退出的隔离子进程用例：实际 Service 已执行、IMMEDIATE 未提交时直接退出，父进程验证完整 raw authority 与 receipt 未变，可以重新验证执行；真实提交后、尚未返回响应时退出，持久 receipt 支持新进程同 key 恢复原结果且不重复写。只证明进程中断和 SQLite 事务恢复，**不等同于硬件掉电或 NAS 文件系统耐久性的证据**。
- 完整加密包的实际独立恢复：先真实导出/保存，再调用实际认证上传路由、复验 proof、真实 Apply，然后从用户保存的包真正 stageRestorePackage 至独立目录，比较原始 exchange snapshot（稳定 IDs、版本、余额、组合还款/利息、收入扣减、项目引用、回收站、预算）与恢复后的完整 snapshot，检查 SQLite 完整性。未操作生产。

## 7. 测试和故障注入

合成数据全部在临时 WAL/内存测试库；生产数据库未读取/写入。

- 原有 40 项 Exchange/Preview 测试保留，唯一语义更新是确认 hash 包含 asOf，故不同 asOf 不再相等；真实示例逐字段重新验证。
- 新增真实 Apply 测试涵盖混合 account/category 重命名、普通 income/expense/transfer、多个 mapping、收入扣减 label、组合交易、归档文本、no-op，非法确认/伪造证明、隐藏卡号变化、expired/cross-midnight、session/instance 替换、并发和重复确认、真实退出/恢复。
- 测试 trigger 仅在真实 IMMEDIATE 已开始、raw before 已捕获后注入；正常生产没有故障开关。实际 Service 执行后故障包括首项、普通更新、receipt 拒绝、金额、双笔抵消、交易日期、账户关联、卡号、额外版本、journal 增加、项目/回收站、扣减金额及 companion 变动。逐项证明 raw authority 不变、receipt 不留、重试可成功。完整 schema 也参与 raw proof 和验证。
- 真实 Hono 在线 migration fixture 测试完整加密文件导出、保存、错误/缺失认证、Origin、缺失保存确认、篡改密文、模拟容量失败、跨会话 proof 拒绝、实际 Apply/replay、新 key stale、独立包恢复、staging 清理。磁盘容量故障为既有 requireCapacity 的测试注入，未真实填满磁盘。
- 越权/错误/限制的其余测试由 Phase 2 的严格 parser、归档白名单、版本冲突、映射、内部 group、已删除、财务统计 sidecar、资源边界和回归测试继续覆盖。

最终定向验证实际结果（不重复累计同一用例）：

| 验证 | 结果 |
|---|---:|
| Ledger exchange/import 当前完整文件（含新增进程恢复和负向案例） | 77/77 |
| Ledger Service / projections / budget / idempotency / analysisExport / errors / concurrency / CSRF / API | 277/277（与 Exchange 同批回归共 346/346，其中旧一轮 Exchange 69 项，最终 77 项独立重跑） |
| online migration 库中真实加密包验证+Apply+恢复以及屏障递归/取消用例 | 2/2，最终重跑 |
| **合计不重复** | **356/356** |
| Phase 3 设计门禁的独立 instance migration 恢复/WAL/取消/覆盖测试 | 4/4（另计，非上述回归批） |
| `npm run typecheck:server` | 通过 |
| `git diff --check` | 通过 |

没有降低断言或已有 timeout。开发阶段未运行全量测试、生产构建或 E2E（提交阶段统一验证），UI、完整跨平台 CI、真实 NAS、硬件掉电不在本次证据内。

## 8. 实测性能（Linux 云环境，Node 24.24，合成 WAL）

新脚本 `scripts/benchmark-ledger-import-apply.ts`；旧 Phase 2.1 benchmark 保留。脚本实际生成配对实例、完整加密包、独立解码及 raw proof、实际提交并逐笔财务核验。近 128 MiB 情况用真实 Board scene schema 328 个合成白板填充，不是改变生产 schema 或 SQLite 内容。测量包括一次用户 preview、完整包创建、包重新验证、Apply（含第二次只读预检及同步真实事务），不含真实网络传输/用户操作时间。RSS 为进程 OS 历史高水位，不是每请求增量；测试使用临时磁盘，无 NAS 实测。独立 WAL 连接读到未变的已提交基线，零等待竞争写立即 SQLITE_BUSY；不是证明 HTTP 同进程响应时间。

| 合成记录 / 修改 | SQLite | 预览 | 包生成 | 包验证 | Apply | 真实写事务墙钟 | 全路径 | 峰值 RSS | 最大 event-loop delay |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 400 / 100 direct | 1.11 MiB | 4.07s | 2.27s | 0.73s | 1.30s | 0.61s | 8.45s | 301.40 MiB | 1.84s |
| 1000 / 1000，100 个 mapping | 1.63 MiB | 2.32s | 1.45s | 0.88s | 2.88s | 1.33s | 7.61s | 299.82 MiB | 1.46s |
| 10000 / 1000 direct | 127.79 MiB | 4.97s | 8.67s | 10.72s | 12.53s | 5.39s | 37.54s | 760.52 MiB | 6.43s |

三次全部实际提交并通过财务不变量；实际事务 Service/前后对账分别为 53/170/185ms、565/209/202ms、639/775/624ms；独立 WAL read/write probe 分别为 2.18/0.20ms、3.22/0.51ms、1.49/0.75ms。事务墙钟包含开启/提交、基线读取、raw 校验、receipt 校验等。大规模第一次并发云测真实事务 9.78s，经共享真实写入同一事务的 raw before/after、避免重复完整读取，再测为 5.39s；第一次环境有其他测试同时运行，不宣称绝对加速率。最终实现（含 logical DDL proof、最后时间检查）再测同样 10k/1k/近 128 MiB：SQLite 133,976,064 B、包 133,981,748 B，预览 8.31s、备份 23.74s、验证 5.57s、Apply 14.91s、真实事务 7.79s、总 54.07s、峰值 RSS 762.85 MiB、最大 event-loop delay 10.18s；实际 Service 675ms、前/后对账 1062/1553ms，独立读 2.45ms、竞争写 0.38ms busy，实际提交与不变量仍通过。此轮云端同时存在其他验证活动，不能直接当作 NAS 基线；多轮结果足以说明上限有显著同步阻塞。

**高负载风险不是财务正确性风险，但不适合盲目生产发版**：10k/1k/128 MiB 在当前单 Node server 的真实事务实测约 5.39–7.79 秒，末次循环阻塞峰值约 10.18 秒，备份/clone 内存上限未知。不得删校验、拆分提交或异步让出事务来掩盖。建议独立性能评审：首先在实际目标 NAS 同配置的隔离实例实测 memory limit、HTTP 读探针、锁等待与进程重启；如必须实现更短阻塞，评估保留精确校验的查询与同一事务内 raw 读取成本优化，或者单独设计由受控执行连接运行整个 IMMEDIATE 的 Worker（需要生命周期/锁/权限/实例切换审查），本阶段未引入 Worker、后台任务或扩大资源限制。用户应知道已经完成的账本写入不是一次无延迟操作。

## 9. 文件、工程熵与阶段结论

- 新增：`server/ledger/importApply.ts`、`server/ledger/routes/import.ts`、`scripts/benchmark-ledger-import-apply.ts`、`docs/architecture/ledger-import-phase3-design.md`、本报告、`examples/ledger-import-apply-v1.json`。
- 更新：`server/ledger/importPlanner.ts`、`shared/ledgerImport.ts`、`server/ledger/errors.ts`、`server/ledger/routes/index.ts`、`server/auth/middleware.ts`（仅明确 authenticated streaming upload path）、`server/ledger/exchange.test.ts`、`server/__tests__/ledger-api.test.ts`、`server/__tests__/online-migration.test.ts`、`docs/architecture/ledger-exchange.md`、`examples/ledger-import-preview-v1.json`（确认 hash）。
- 审计：边界 1035→1038（+3：新的共享契约/真实测试导入），静态循环依旧 1（既有 AI profiles/settings），不透明调用 21、未解析引用 29 不变。无依赖、无新 schema、无持久计划或新全局锁/事件总线，现有数据库 v92。没有修改原始财务计算、Ledger CRUD Service、Projects 关联或迁移格式/恢复机制。
- Phase 4 合同：现有 preview 完整返回，前端本地分页/过滤、明示风险与确认；Owner 保存并选取完整备份，使用现有验证流，保持 proof 仅在会话内；apply 使用明确确认和稳定幂等 key，不自动应用。确认成功后只重新读取现有投影；不把取消/断网当事务失败，不自动重试使用新 key 或自动恢复。
- **阶段状态：功能及隔离验证已做，待独立源码审查和高负载性能决策，不宣称具备无条件生产部署能力。** 未开启 UI，未进入 Phase 4，未提交/推送/合并/发版，无生产数据库或 NAS 操作。
