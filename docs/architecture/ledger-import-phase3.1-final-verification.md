# Nuvyn Ledger Import — Phase 3.1 Final Verification

## 1. 基线与范围

- 实施基线：`bd13d1f463e4d87af1b94c2c48f0467430da9a5b`，`fix(ledger): harden transactional import apply and backup verification`。
- 验证基线：`e7f7f26365f1bc9e0bd67fac523d2b2583c3f9c5`，仅在现有 CI 的 push 分支列表增加 `feature/ledger-import`。`bd13d1f4..e7f7f263` 的 server/shared/src/scripts/package 文件无差异，未修改 CI 测试步骤。
- `origin/main` 核对时为 `a92bfad884e35a3c2f56bba34bc0f179260f98d8`，是分支祖先。分支最初四个独立 Ledger 提交为 `677f1ac4`、`cbab6b18`、`32c47a6d`、`bd13d1f4`。`feature/pets` 的独立提交没有混入。工作区初始干净，使用 fast-forward 对齐，未覆盖用户文件。
- Schema v92；未新增依赖、迁移、数据表、Import UI，未访问生产 NAS。未修改 main、未合并或发版。
- 最终报告提交本身属于文档变更，其 Git 身份以仓库提交和最终 push CI 记录为准（文档不能预先嵌入自身提交哈希）。

## 2. 完整测试与 CI

首次完整分支 Push CI：[Run #698](https://github.com/tangxiangxiang/nuvyn/actions/runs/52212760591)，验证 SHA `e7f7f26365f1bc9e0bd67fac523d2b2583c3f9c5`，不是 main 的历史 CI。原流水线配置 16 个任务（4 application E2E shards、Unit、History、Recovery、Static、Draft Store、3 个平台、Tags、Docker、Auth、Visual）。分支原本只有 main push/PR 触发，本轮仅加了当前分支 push。

### 2.1 本地完整单元测试

`npm run test:unit -- --maxWorkers=4 --reporter=dot`，退出码 1，903.43 s。**501 文件：491 通过、10 失败；7,626 测试：7,603 通过、13 失败、10 跳过。** 不把本地失败计为通过；同一 SHA GitHub Actions 完整 Unit job 已成功，允许的 GitHub runner 独立重新执行了整个套件。GitHub Actions 页面 Unit 的 Vitest Summary 实证：**501/501 文件通过，7,616 通过、0 失败、10 跳过，共 7,626 项**。

| 本地失败分类 | 数量 | 真实观察及复核 |
|---|---:|---|
| tsx 子进程 Unix IPC | 2 | Round-15/16 crash tests 退出，`listen EPERM /tmp/tsx-1000/*.pipe`，未执行到测试要求的 READY 标记。原断言及安全边界未修改；远端完整 Unit 在允许的 runner 成功。 |
| Reset filesystem | 2 | instance-migration、instance-reset-plan 期望未知文件保护，先遇到 `reset-filesystem-unsupported`。cloud /tmp 为 tmpfs，Reset Linux 白名单并不允许该文件系统，源保护逻辑先拒绝。远端原生 Linux/Windows 验证成功；未绕过检查。 |
| 测试耗时 | 8 | Attachment Manager、Data Repair 两项、Attachment reference 大规模、Board Gallery 两项、LedgerOnboarding 与 2 MiB Ledger Apply；原 5s 或 15s 断言超时，未放宽。远端完整 Unit 成功；串行原断言复测见下。 |
| 超时后准入连带失败 | 1 | 2 MiB 测试超时后紧接的 10,000 笔限制测试收到 503 而非 413；独立进程按原测试串行复测通过（1.55s），非生产错误响应契约回归。 |

2 MiB 单独串行复测依然耗时 5,146 ms，默认 5,000 ms deadline，未改变测试超时。远端同 SHA 全量 Unit 成功，结合 128 MiB benchmark 的长同步延迟，仍需在 NAS 性能门禁中关注慢机器。本次不以超时为理由修改事务、容量或财务校验。

其余超时用例单 worker 原断言复测：7 个中的 5 个通过；附件混合回收站用例 5,276 ms 超过 5,000 ms，附件引用 10k Note 规模用例 15,549 ms 超过 15,000 ms。同一完整远端 Unit 已通过。两项 IPC 崩溃子进程用例依赖 Unix socket 权限，本地保留 EPERM 失败记录，不禁用或修改子进程；远端同一 suite 重新执行成功。

### 2.2 GitHub Actions 精确分支 Push

| Job | 实测结果 |
|---|---|
| static-check | ✅ 客户端 + 服务端 TypeScript、品牌检查（2,153 文件）、前端生产构建 |
| unit | ✅ 501/501 文件；7,616 通过、0 失败、10 跳过，7,626 总项（GitHub job summary 已实测核对） |
| integration-history | ✅ 185/185 |
| integration-recovery | ✅ 229/229 |
| e2e-application shard 1/4 | ✅ 184 通过 |
| e2e-application shard 2/4 | ✅ 182 通过，额外隔离 Ledger onboarding 2 通过 |
| e2e-application shard 3/4 | ✅ 187 通过 |
| e2e-application shard 4/4 | ✅ 169 通过 |
| draft-store-e2e | ✅ 38 通过 |
| auth-browser | ✅ 7 认证 + 8 生产迁移浏览器用例 |
| tags-scale | ✅ 6/6 |
| platform-compatibility Linux Node 22 | ✅ 85 平台 smoke，184 迁移，15 cutover |
| platform-compatibility Windows Node 24 | ✅ 85 平台 smoke，3 指定 Diary 用例（其余 31 按既有筛选跳过），177 迁移通过、7 既有条件 skip |
| platform-compatibility macOS Intel | ✅ 第二次 attempt：Node setup、依赖安装、平台 smoke、offline/online/staged migration、真实 Vite export/关闭、native Reset API + Chromium 均成功；Windows 专属及隔离 cutover 步骤按现有条件跳过 |
| docker-smoke | ✅ Docker 生产镜像构建、封装认证/Writer lifecycle、Compose export 及在线离线迁移/cutover、Note Bundle crash recovery |
| visual | ✅ 第二次 attempt：macOS Visual baselines 成功（首次因托管 Runner 容量限制被取消） |

四个应用 E2E 分片共 **722 通过，0 失败**，另有 2 Ledger onboarding、38 Draft Store、7 Auth、8 production migration，总计 777 个浏览器用例通过（不含 Visual）。此版本没有 Import UI；Exchange/Preview/Apply 的真实服务端 API、异常响应、事务隔离和幂等验证由新增单元/集成测试覆盖，不编造界面操作。使用既有 e2e 及原始 CI 任务，未改分页或断言。

项目没有独立后端打包脚本，后端 TypeScript `tsc --noEmit` 经 static-check 执行，Docker job 构建并启动实际生产镜像（tsx server/prod.ts），实际认证、实例迁移、资源生命周期均成功。额外本地图标 lint exit 0，10 项既有 advisory soft violations（均在未改动文件），品牌检查由 CI 执行。

两例 Reset 本地复测使用工作区内独立 ext2/ext3 临时目录作为 `TMPDIR`（初始 /tmp 为 tmpfs，不在 Linux Reset 文件系统白名单），代码及断言未改，2/2 通过；140 项既有测试因本次 `-t` 选择未执行。验证临时目录在命令结束时移除。

## 3. 性能与资源

使用仓库原有合成 benchmark，Node.js 24.24.0、Linux 云端、9 个可见 CPU、约 9.7 GiB 内存，独立进程串行运行下列场景（此时未并行执行本地单元测试）。保持 10,000 笔 / 128 MiB 的生产限制和全部财务、事务、备份验证。命令：

```sh
node --expose-gc --import tsx scripts/benchmark-ledger-import-apply.ts 400 100 0 direct
node --expose-gc --import tsx scripts/benchmark-ledger-import-apply.ts 1000 1000 0 mapping
node --expose-gc --import tsx scripts/benchmark-ledger-import-apply.ts 10000 1000 0 direct
node --expose-gc --import tsx scripts/benchmark-ledger-import-apply.ts 10000 1000 128 direct
```

耗时单位 ms，RSS 单位 MiB。SQLite 字节为实测页数乘页大小。

| 场景 | SQLite 字节 | Preview | 生成备份 | 验证备份 | Apply | 写事务 | 最大事件循环延迟 | RSS 峰值 | 全流程 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 400 / 100 direct | 1,159,168 | 924.04 | 2231.57 | 1029.64 | 1130.42 | 571.31 | 622.85 | 302.48 | 5367.03 |
| 1,000 / 1,000 mapping | 1,708,032 | 1813.37 | 2216.98 | 1308.71 | 3533.23 | 1726.76 | 1887.44 | 304.26 | 8976.69 |
| 10,000 / 1,000 direct | 8,617,984 | 3897.54 | 2485.93 | 3012.62 | 6744.77 | 3028.88 | 3888.12 | 461.10 | 16659.80 |
| 10,000 / 1,000 direct + 128 MiB | 133,926,912 | 7031.21 | 8214.95 | 4490.09 | 8151.03 | 3032.35 | 4204.79 | 779.93 | 28649.65 |

全部四次 `invariantPassed: true`、`actualCommit: true`，变更笔数、结果指纹以及逐笔账务事实一致。每次独立连接均读到已提交的旧版本，竞争写以零等待获得 `SQLITE_BUSY`，读/写探针分别为 1.61/0.34、1.95/0.33、2.69/0.34、1.34/0.32 ms。候选、预检克隆、探针和实库连接依照各层 finally 关闭，全部进程退出码 0，未遗留 benchmark 临时目录。此为单次四场景验证，不能替代长时间负载测量。

对比前轮 Phase 3.1 Mac（不同硬件，不能直接推算回归或加速比）：

| 同类场景 | Mac Apply / 写事务 | 本轮云 Apply / 写事务 | Mac 最大延迟 / RSS | 本轮最大延迟 / RSS |
|---|---:|---:|---:|---:|
| 400 / 100 | 233.07 / 107.69 | 1130.42 / 571.31 | 122.68 / 336.80 | 622.85 / 302.48 |
| 1,000 mapping | 685.54 / 347.48 | 3533.23 / 1726.76 | 397.67 / 437.48 | 1887.44 / 304.26 |
| 10,000 + 128 MiB | 1779.83 / 788.85 | 8151.03 / 3032.35 | 1028.13 / 885.13 | 4204.79 / 779.93 |

本轮 128 MiB 场景包含 328 个合成白板，数据库 127.72 MiB。进程峰值 RSS 是整个 benchmark 的历史高水位，不是 Apply 增量。结束时 RSS 431.50 MiB，不证明长期运行一定无增长。最高事件循环延迟 4.20 秒说明同步事务及其周边计算在较慢机器上仍会影响响应；不能将 Mac 的 1.03 秒视为上限。不能通过削减校验、缩小对账范围或放宽容量限制改数字。

**生产验收仍为 Pending：** 在目标 NAS 独立测试实例，使用完整加密备份，验证实际内存余量、容器峰值和 OOM 退出风险、事件循环延迟、读写并发、成功/失败/中断流程、恢复及长时资源。生产账本和 NAS 本轮完全未触碰；Phase 3.1 的工程验证不等于生产发版许可。

## 4. 累计 Diff 审计

| 核查项 | 结论及依据 |
|---|---|
| 分支/范围 | main 为祖先；累计变更仅 Ledger exchange/apply、对应 API/认证/配对读入口、合成 benchmark、测试与文档，以及本轮单行 CI trigger。无 src/e2e 改动，无 Pets 独立提交。 |
| 依赖与存储 | package.json、package-lock.json、Schema 和 migrations 无差异；Schema v92 不变。复用现有 SQLite 实例管理、Service、Repository、idempotency。 |
| 跨模块依赖 | 对 main 和当前 server/shared 生产 TS/JS 模块解析相对静态/文字 dynamic imports，忽略 type-only、测试模块，强连通分量 1 → 1，无新循环；模块 405 → 413。此检查不代表任意动态表达式可静态判定。 |
| Owner/Session/CSRF | server/index.ts 全 API 先 instanceWriteBoundary 与 authBoundary。认证中间件仅新增 backup upload 的强 Origin 约束；原 Session、实例代次、CSRF 等逻辑保留。routes/import.ts 重查 Session/实例，备份需 owner 重认证和独立包密码，候选只读，Apply 前与写事务前查真实 Storage Pairing。 |
| Preview/Apply | importPlanner.ts 在单一 deferred 快照内序列化私有副本，只写隔离库并 finally 回滚/关闭；apply 复用同一规划并在真实 runLedgerWrite 同步 IMMEDIATE 事务中重新授权、逐行验证、对账、原子回执，最终复查期限或会话。无整库覆盖或绕开 Service。 |
| 财务与 Projects | 原 service/repository/balance/budgetCycle 无变化，projections.ts 仅导出已有分类函数；逐笔不变量包括金额、资金方向、稳定 ID、扣减金额、配对组、归档/删除、绑定集合；预算与 Activity 的原投影独立复核。 |
| 测试 | 原有断言未被删除；原测试仅 helper 及导入语句小改，新增实际 API/实例迁移/Exchange 测试。无伪造 UI 导入流程。 |
| 调试代码 | 生产新增 Ledger 源码未发现 console.log/debug/debugger 或 TODO/FIXME；benchmark 使用合成数据，观察参数不暴露给外部 API。 |

未发现需要扩展或重构的服务端逻辑问题；如完整 CI 暴露实际失败，按失败证据另行记录和修复。

## 5. 最终结论

**Phase 3.1 — Verified（代码基线 `e7f7f26365f1bc9e0bd67fac523d2b2583c3f9c5`）。** 首次 CI 的 14 项成功保留；Visual 因 macOS arm64 托管 Runner 容量被取消，Intel 停在 Node setup 添加缓存。按用户要求取消后只重跑这两项，第二次 attempt 两项均通过。2026-12-28 11:40（北京时间）GitHub 返回 CI #698 `completed/success`，16/16 job success。没有更改测试配置、超时、财务校验或服务端核心。报告随 Phase 4 提交，避免单独触发重复的 16 个任务；本报告验证对象始终是上述 Phase 3.1 SHA，后续 Phase 4 的新代码需独立 CI。

生产 NAS 的性能、资源及恢复验收仍为 Pending；不据此发版。
