# Ledger Import Phase 3 — Transactional Apply：安全门禁与设计审查

**历史设计门禁记录：Owner 已于 2026-12-25 确认方案 A（用户保存并验证）。** 以下是决策前的调查；后续实际实现及验证以 ledger-exchange.md 与 phase3 closure 为准。
审查日期：2026-12-25。分支 `feature/ledger-import`，本地与远端均为 `cbab6b18b48d05cf68299f377c38dfa6ada85023`；main 为 `a92bfad884e35a3c2f56bba34bc0f179260f98d8`，CI #697 通过（[GitHub Actions](https://github.com/tangxiangxiang/nuvyn/actions/runs/51740600550)）。开发分支的 Phase 2.1 不在该 CI 的覆盖范围。启动时工作树干净。Schema v92。

## 1. 必须先明确的备份边界

现有能力不是缺少可靠的加密全量格式，而是**没有自动持久保留导入前备份的既有协议和存储生命周期**。

| 现有能力 | 能复用什么 | 不能直接当作 Apply 的保证 |
|---|---|---|
| `migration/database.ts`：`backupLiveDatabase`、`checkDatabase` | SQLite Backup API、WAL 一致性、真实 schema、FK、integrity check、Project/收入扣减检查 | 单独 SQLite 明文文件不是完整一致的实例备份，也没有正式 Ledger-only 恢复入口 |
| `migration/snapshot.ts`、`migration/package.ts` | paired Vault+Data+密钥的完整快照、AES-256-GCM/scrypt 加密、独立解包校验、现有 `.nuvyn` 格式和恢复 | 打包前调用独占全局写屏障，验证需要私有临时空间；当前返回 Manifest 并不直接证明 Ledger 基线，需从独立认证解包中读 SQLite 验证 |
| `migration/routes.ts`、`migration/onlineWorkspace.ts` | Owner 重新认证、独立包密码、私有 staging、下载、失败/中断清理 | `active-job` 是临时目录；下载结束、失败、重启恢复都会清理。不能将文件名或 job ID 当成长期可恢复凭证 |
| `dataRepairBackup.ts`、`dataCleanupArchive.ts` | 既有加密/认证校验、限定范围恢复的安全模式 | repair/cleanup archive 各自有不同的小范围专用数据契约；不能替 Ledger 完整恢复，也不能把 JSON 交换协议当作备份 |
| `docs/deployment/backup-and-restore.md` | 正式恢复流程、用户独立保留加密包 | 文档明确 migration workspace 是 staging，不是 backup destination；生产 `backups/` 是运维保留路径，不是服务端自动写入的既有契约 |

`instanceWriteBoundary` 在 `authBoundary` 前为普通 Ledger HTTP 请求登记实例 lease。现有 `captureLiveSnapshot` 调用 `InstanceWriteBarrier.freeze`；由普通带 lease 的 apply route 调用会触发 `instance-maintenance-reentry`。不能绕开、直接删除 lease 或让普通请求长期持有写事务等待文件 I/O。若使用全量包，必须复用维护入口的精确排除/冻结方式，并在冻结释放到重新取得正常实例 lease 的间隙重新验证连接、存储 identity 和 Ledger 基线。

既有实例恢复是全实例时间点恢复，故会连同该时间点之后的 Note、Diary、Board、Projects 等改动一起回退。它不能伪装为「只撤销一次 Ledger 导入」。新独立恢复候选的测试完全可行，生产恢复必须 Owner 明确操作，不自动恢复。

### 方案比较（等待选择）

**A（推荐，最小安全边界）：继续使用现有完整加密 `.nuvyn` 包，由 Owner 保存后再 Apply。**
沿用现有导出/下载和恢复流程。提交 apply 前，通过服务端重新认证并独立解包已保存的加密备份，检查其为完整包、真实 pairing identity、Ledger exchange fingerprint 与原始字段证明都匹配确认时基线，再在真实写事务内复验。不能信任浏览器声称已保存或未认证的 hash；可复用现有已保存备份字节校验模式，但需要一个明确的协议步骤将实际包绑定到 apply（不新增持久化计划表）。优点：不增加长期服务端备份目录、密钥管理或清理机制。代价：多一步保存/校验备份，有完整包体积和额外 I/O；全实例恢复语义必须明确。不能把大包混进 2 MiB Change Set JSON，应利用现有 streaming 上传能力与独立有界控制请求。客户端提示需等 Phase 4。

**B：自动创建并持久保留完整加密 `.nuvyn` 包。**
仍沿用现有 format、capture、verify/candidate 和恢复路径，不引入另一种加密算法。最贴近原任务的一次确认后自动备份流程。但需要明确授权一个服务端可写的私有、持久、与 Vault/Data/公开附件隔离的目录（不能使用会被清理的 active-job），容量边界以及保留/删除策略，Owner 提供独立包密码并重新认证，不能在服务器上持久化密码或写入幂等记录。应使用 create-only durable publish、验证文件身份及完整性、同步父目录，崩溃后只处理确定自有的 staging；已认证成功备份在提交前/后都不得被普通 staging 清理删除。失败后保留完整已验证包（有标识），未完成 staging 按现有所有权机制清理；重复已成功请求不创建新包。若选择本方案，需要审查部署存储及恢复使用方式，而不是静默向生产 Compose 新增挂载。

**C：新增 Ledger-only 精确快照及恢复协议。**
操作影响范围最小，但需要单独设计全部 raw authority、项目引用、revision/journal、幂等、schema 兼容、恢复并发与防覆盖规则，属于明确的新备份/恢复协议。本阶段不擅自实现。

不推荐把现有临时迁移包直接当长期备份、把 Exchange JSON 假定为可还原文件，或把 SQLite 明文拷贝到公共目录。无论 A/B，完整包的私有中间文件必须继承现有受限权限/容量与清理机制；对严格要求静态加密的部署，staging 需位于受保护的加密磁盘。

## 2. 已核对的事务、副作用及复用边界

- `ledger/writeTransaction.ts::runLedgerWrite`：最外层 `.immediate()`，同一连接已有事务则复用；拒绝 async 与 thenable。Service 的账户/分类/交易 PATCH 是同步数据库路径，不应在真实写事务中 yield。No-op 必须用嵌套 SQLite savepoint 实际验证，随后回滚该 savepoint。
- `ledger/repository.ts` + `0053_ledger_ai_revision.sql`：revision 以 `sqlite_sequence` 的 ledger_ai_changes 为准，journal trigger 与账务操作共享事务；保留最近 16384 revision，收入扣减也有 repository 的实际写入补充逻辑。它不是外部通知。核查 release 后才可反馈成功；Phase 4 复用 Ledger store / Home / Projects 的读刷新，禁止模拟或每次 PATCH 发布虚假外部通知。
- `ledger/idempotency.ts::executeIdempotentLedgerCreate`：同一事务内查询、冲突校验、真实 mutation、序列化、写入 receipt；现有 Create DTO/200-201 状态校验专用，并不直接接受 Apply 新响应结构。复用 `ledger_idempotency` 的独立 operation_scope、稳定请求 fingerprint、同事务插入、小型严格 response schema；扩展时保持原有 create/adjustment 验证及旧 receipt 兼容。无需新增表。实际应用前检查 replay，事务内再验证；receipt 只含摘要、指纹、时间、备份 opaque 标识，不含密码、完整变更、完整对账或文件路径。
- `importPlanner.ts` 现有模拟已包含确切 operation expansion/order、Service patch、真实 before/after、原始字段、财务不变量及 reconciliation。共享边界应该是「同一 connection 上运行一次确定性计划并核对结果」，外层 Preview 以独立 clone + 可让出 generator 驱动；Apply 以同步 driver 在单一 IMMEDIATE 内驱动相同代码，不开启额外独立写提交，不使用生产 DB rollback 代替 preview。两者共享 operation effect/field rules、no-op/derived diff 与 raw/reconciliation，不建立第二个 Service。
- 当前 raw authority 包含所有 ledger 表、projects/project_references/settings；journal 仅校验允许实体/保留后缀，Phase 3 需进一步校验精确顺序、计数、sqlite_sequence 和合法裁剪，幂等 receipt 只能增加本次一行。不能跳过整个表。严格比较服务实际输出的 version/updatedAt 与实际 server writeTime；业务 asOf 与写入时间分离。
- 备份比对不应只有 Exchange fingerprint（其中刻意不导出卡号/图标）：独立已认证候选中再按稳定记录主键比较 raw Ledger authority，包含隐藏字段、版本、预算、回收站、Ledger 项目引用、有效 revision/journal 与原有幂等；备份期间记录变更或 identity 变化 fail closed。实例包中 auth session neutralization 和附件物理绑定的合法变化不是 Ledger 变化，不应拿完整实例物理文件 hash 来替代账本逻辑校验。

## 3. Apply 契约草案（尚未实现）

`POST /api/ledger/exchange-apply`：原始 Change Set v1、`confirmedChangeSetFingerprint`、`confirmedPlanFingerprint`、`asOf`（server preview 的 ISO）、明确 `confirmed: true`；请求头 `Idempotency-Key`。sourceLedgerId/baseline fingerprint 已在 Change Set 内，不重复建立第二个来源字段。另绑定经服务端验证的备份（A/B 选择决定传输契约）；密码不得进入请求 fingerprint 或日志。继承 owner session、CSRF、no-store、严格 JSON、重复/未知字段拒绝和现有 2 MiB/1000/100/10000/128 MiB/8 MiB 限制。不得接受 client executionOrder、业务操作列表、权限或对账声明。

当前 `planFingerprint` 已覆盖 baseline、Change Set、differences、mappings、noOps、executionOrder、categoryDifferences、affected months/cycles，但**不含 asOf、完整 reconciliation/current-cycle scope**；这是 Phase 2 的时间无关设计，不够作为 Phase 3 确认绑定。应扩展语义 hash（明确 domain/version 区分，旧预检要求重做，不改变 Exchange/Change Set v1）。包括完整 before/after 对账及 asOf、overview/warnings/范围等用户确认内容；不包含真实修改的 updatedAt。服务端在请求与最终写事务用同一真实 Ledger 时区校验 canonical ISO、不得未来、短时有效窗口（建议 15 分钟，需以 server time 计算）及当前业务日期/预算周期；跨日、月、年、周期或时区改变要求重新预检。Hash 不是授权签名；若需证明 asOf 确实由 server 发出，可用现有受保护会话相关签名机制另审查，不能随意建立持久计划库。严格 recompute，不根据 client 传入结果写。

建议成功摘要：status、idempotencyKey、originalFingerprint、resultFingerprint、planFingerprint、changed counts、mapping/noOp counts、reconciliationPassed、backupId、committedAt。No-op 建议明确拒绝为 ledger-exchange-no-changes，不创建备份/receipt、不写 revision。

## 4. 真实事务顺序

1. Owner/CSRF、请求约束、身份及 admission（Preview 和 Apply 共用昂贵操作 admission，禁止重入）；先检查 replay，同 key 同 canonical 内容返回原成功；同 key 不同内容 409。
2. 当前基线、asOf、重新生成只读独立模拟计划并比对用户确认 hash；无变化拒绝。
3. 生成或验证完整加密包，独立恢复候选并比对账本逻辑/原始状态；备份不可用即拒绝。真实写事务之前允许取消。不能将网络、文件或密码 KDF 放入真实 SQLite 写事务。
4. 取得当前实例正常 lease，确认连接及实例 identity；开始同步 `runLedgerWrite` IMMEDIATE。重新读取真实基线和原始字段，与备份证明及确认 plan 一致；再检查 replay/key、强校验请求和重建 order；不接受旧版本。
5. 固定业务 asOf、独立 server writeTime，捕获全部 before 和真实投影；同一 Service 执行，校验精确 fields/diffs、派生成员、versions、journal、所有账户及逐笔不可变事实，核对预算、Activity、逐月、逐账户、Projects 和 recovery。
6. 在事务内重建最终语义计划比对原确认 hash；写入并验证严格小型 receipt；任何异常整体回滚。真实事务不得 await/yield、步进部分提交或手工反向修复。
7. 提交后才给成功响应和刷新提示。断线发生在同步事务后并不意味着 rollback；重试同 key 重放，不重复备份。后续刷新失败不是账务提交失败。

## 5. 门禁实测

以下均在开发云环境、隔离合成 fixture 上运行，无真实账本或 NAS：

- `server/__tests__/instance-migration.test.ts` 四条定向用例通过：真实加密包 stage restore、未提交 WAL 排除、取消清理、create-only 输出禁止覆盖。第一条使用真实 Service 创建组合还款/利息、删除另一组合及跨项目引用，实际解包到独立数据库；`createLedgerExchangeSnapshot(copy, {now})` 与原 snapshot 完全相等，随后恢复回收交易并通过 `checkDatabase`。
- `server/__tests__/online-migration.test.ts`、`ledger-concurrency.test.ts`、`ledger/idempotency.test.ts` 七条定向用例通过：独占屏障拒绝递归和失败/取消释放、ambient transaction 回滚、idempotency 同事务/失败不消耗 key、同 key 冲突及原 response 重播。
- 合计 **11/11**；这些证明可复用的现有原语，不是 Apply 端到端验证。尚未写入或开放 Apply route，未实现新 backup protocol、故障注入、Apply benchmark、Apply 后独立恢复场景及示例响应。不能宣称 Phase 3 完成。
- Phase 2.1 已有 10k/1000 + ~128 MiB 合成基线，RSS 历史峰值约 533–594 MiB、最长 synchronous step 约 845–1174ms（详见前一阶段报告）；完整包还包括 Vault 内容、scrypt 与磁盘 I/O，不能从 clone SQLite 大小推断 Apply 耗时/空间。后续必要的独立实例测试须区分 backup 耗时、真实事务持锁、Service/reconciliation 阶段和并发读探针、内存上限/重启。未执行 NAS 性能测试。

## 6. 决策与剩余任务

推荐先确定 A 或 B，只使用当前验证过的完整实例包，不建立新的 Ledger-only 恢复协议。A 的 Owner 保存验证流程最少引入持久状态；B 更符合自动备份产品体验，但目录生命周期需要明确授权。两者都要求明确全实例恢复不是单独 Ledger undo。此处停在设计门禁，不伪造已备份/已恢复/已提交状态。

获得方案确认后，再实现共享同步执行核心、准确 raw/journal 检查、确认绑定、备份证明及 Apply API，完成用户第十九节所有测试类别和性能测量；之后编写真正的 phase3 closure、更新正式架构与合成响应示例。Phase 4 仍不自动开始。

重新实际执行 `node scripts/audit-module-boundaries.mjs`：跨层边 1035，静态循环 1，不透明调用 21，未解析引用 29，与 Phase 2.1 基线一致。

本次仅新增本设计文档；无生产代码、数据库 schema、依赖或 API 变化。未提交、未推送、未合并、未发版。
