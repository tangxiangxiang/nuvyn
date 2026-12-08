# Nuvyn 软件熵治理 Phase 2C：解除 Note 导入事务循环

**ER-02：Implementation Complete / Pending CI。** 实施基准为 `main` 的 `a4eee1c370555714355e8327f48975b97d424842`（[CI #466](https://github.com/tangxiangxiang/nuvyn/actions/runs/47790650536)，16/16，含真实 Docker）。工作树从该 SHA 分出；尚未提交、推送、发版或部署。Phase 2B 的 ER-01 保持关闭。旧循环是可维护性问题，未发现由它引起的生产数据损坏或模块初始化故障。

## 基准依赖审计

下表路径均相对 `server/`。这九条都是该 SCC 中的直接值依赖，不把类型也算成运行时边。

| 导入方 → 被导入方 | 符号与实际调用时机 |
| --- | --- |
| `noteImportTransaction` → `noteBundleTransaction` | `writeBundlePlan`：Bundle Apply 执行，传入已存在的持久检查点/提交/回滚回调。 |
| `noteImportTransaction` → `noteBundleJournal` | `bundleStageName`：保护路径；`validateBundleJournal`：读取 v3；`rollbackNoteBundle`：失败后和启动时恢复。另有擦除的 `BundleJournal` 类型。 |
| `noteImportTransaction` → `metadataMigration` | `recordNewImportFrontmatter`：普通 Markdown 提交的 SQLite 事务内保存已验证备份。 |
| `noteBundleTransaction` → `noteBundleJournal` | `bundleParent`、`inspectBundleArtifact`、`removeBundleArtifact`、`syncBundleDirectory`：写入/准备/发布阶段的父目录与文件证明、清理、同步；`bundleStageName`、`validateBundleJournal`：编号临时文件、验证计划日志。另有擦除的 `BundleJournal` 类型。 |
| `noteBundleTransaction` → `attachments/trash` | `verifyNoteImageForRegistration`：准备提交前验证实际文件内容和身份；`registerVerifiedNoteImage`：SQLite 提交内记录来源。另有擦除的 `VerifiedNoteImage` 类型。 |
| `noteBundleTransaction` → `metadataMigration` | `recordNewImportFrontmatter`：Bundle 提交的 SQLite 事务内保存备份。 |
| `noteBundleJournal` → `attachments/trash` | `managedNoteImage`：v3 日志中 `image` 类型的词法路径/扩展名检查，不提供文件所有权证明。 |
| `attachments/trash` → `noteImportTransaction` | `isPendingNoteImportPath`：回收与恢复拿到 Vault mutation 锁、进入已有 durable 包装后，阻止已被导入预留的图片。 |
| `metadataMigration` → `noteImportTransaction` | `isPendingNoteImportPath`：两处在持有相应文档写锁后检查，分别跳过受保护文件和孤立记录整理。 |

没有在这些边上发现模块加载时执行导入或恢复。Trash 的回收令牌密钥及各执行器已有的测试钩子保持原模块、原生命周期；没有通过移动或复制可变状态消除环。

## 实际切口与依赖方向

- **`noteImportJournalRead.ts`**：从事务协调器迁移 v1/v2 类型、`readJournal`（现 `readNoteImportJournal`）、`stageName`（现 `noteImportStageName`）、`pendingNoteImportPaths`、`hasPendingNoteImport`、`pendingNoteImportFence`、`isPendingNoteImportPath`、`pendingBundleFolders`、`pendingBundleResources`、`isPendingBundleResource`；将 v3 类型、`validateBundleJournal`、`bundleStageName`、原私有 `scope`（现 `isBundleJournalScope`）自 Bundle 回滚模块移入同一只读边界。采用同一共享 Bundle 限额模块，不另经 ZIP 读取器再导出；v1/v2 仍调用原 `assertNoteImportFolder`，不复制路径规则。
- **`attachments/managedNoteImage.ts`**：逐字迁移原分类函数，供日志校验、Trash、附件目录路由、Markdown 资源路由使用。它不读文件、不要求 DB、不授权、不确认归属。放回 Trash 会重建 `JournalRead → Trash → JournalRead`；放在纯服务端附件叶子模块，不将服务端栅栏或执行权放入 `shared/`。
- **写入不动。** `noteImportTransaction.ts` 仍持有日志写入/删除、回执和普通 Markdown 回滚，仍派发 Bundle 执行与 v3 恢复；`noteBundleJournal.ts` 仍持有 v3 文件系统回滚、读取实际文件/目录身份和目录同步。所有只读消费者改直接引用，不加转发层、不用动态加载规避分析；没有新增 HTTP 或客户端接口。用 TypeScript AST 逐个对照三个原文件的 49 个顶层函数体，迁移前后在映射三个改名标识符及两项类型名后全部相同（包括保留的执行/回滚函数）。

```text
前：Import → BundleTxn → BundleJournal → Trash → Import
    Import、BundleTxn → MetadataMigration → Import
    Import → BundleJournal；BundleTxn → Trash
后：Import → BundleTxn / BundleJournal（回滚）/ MetadataMigration / JournalRead
    BundleTxn → BundleJournal / Trash / MetadataMigration / JournalRead
    BundleJournal、Trash、MetadataMigration → JournalRead
    JournalRead → 附件词法分类 / 原导入路径规则 / 身份形状 / 现有限额
    Trash → 附件词法分类（并保留原所有权校验）
```

## 事务与安全不变量

| 行为 | 权威来源、不变量与证据 |
| --- | --- |
| 栅栏 | SQLite 单行 `note_import_journal` 是唯一权威。每次取新快照都读当前行；已有快照仍是已捕获的范围。v1/v2 保护成稿/临时路径及包围它们的操作，v3 还保护计划中的自有目录和资源；相邻兄弟和另一 Vault 不受同一快照影响。非法 JSON、未知版本、缺字段、错误路径或身份形状、读表失败时保守阻挡；恢复仍抛错并保留记录。未新增缓存、共享注册表或写入。 |
| 顺序和锁 | Apply 的 Vault mutation → 结构锁 → 文档锁、恢复同序，未改；Bundle 的记录 intent → 独占 mkdir → 所有权 → 父目录同步 → 写文件、准备、发布不变。普通 Markdown 的计划、暂存、准备、发布也不变。成功时元数据、回执与删除日志仍在同一 SQLite 提交；失败时先按旧规则清理，再删日志。fsync、平台异常和 FULL pragma 段未改。 |
| 所有权与恢复 | v1 未推断暂存阶段；v2 未证明的暂存保留不可见；v3 旧目录记录和新建目录细分状态兼容。替换文件/目录和不可证明的内容不被认领、删除或回放。失败保留栅栏；成功回滚后才解除。原有同挂载、重复恢复和无覆盖测试未削弱。 |
| 附件与元数据 | 回收凭据即使先预检，只要生效前后遇到 v3 预留，回收/恢复仍返回 409；凭据不等于归属。迁移同时跳过尚未提交的文件及受保护的旧记录，不影响不冲突的文档。两个回归夹具在基准与候选均通过。 |
| 兼容与安全 | Journal v1/v2/v3、SQLite v65、所有 Migration、API 与回执、Bundle v1 线格式、SVG/Raster/ZIP/SHA、Diary 权限、symlink 防护和 Vault 边界不改。编排、回滚、目录同步方法未合并。 |

## 验证与量化

- **专项：** 基准和候选均为 23 个定向文件、334 个测试通过，包含同一新增日志矩阵、附件凭据/恢复及元数据栅栏断言。Folder Bundle 子进程测试中，真实杀进程并替换目录后验证 409、未受保护兄弟仍可写、作用域资源不泄露、复原身份后恢复及解锁。并发 Apply、丢响应后的幂等回执、重复回收、Note/文件夹移动、Bundle Origin、SVG 静态验证沿用既有测试。
- **专项恢复：** 基准和候选同一子集均 42 项通过（其余无关用例不运行）。覆盖 Journal/暂存或文件发布、部分二进制资源、元数据提交前、目录创建/所有权检查点、回滚途中再次终止、保留替代物、以及真正的服务重启请求；没有增加测试超时或放宽断言。
- **隔离生产 Node：** 前后分别按产物目录部署，使用同锁所对应的一份已安装生产依赖副本，不包含 `src/`，启动真正的 `server/prod.ts`。每端分别在 v2 部分暂存、单文档 Bundle v3 元数据前、Folder Bundle v3 元数据前收到现有夹具的 READY 检查点后实际 SIGKILL；从相同 Vault/SQLite 启动，断言日志已清、回滚/保留内容匹配、旧已提交 Note ID 未变，并安全重导入、验证回执、附件身份和再导出的字节摘要。比较包含 HTTP 状态/结构化错误、逻辑路径、日志版本及状态、资源 SHA、元数据形状、Bundle Origin 角色/深度/归属根与 Include 修订。只规范化独立运行必然不同的生成 ID（先检验唯一、稳定及 ID 到资源路径的关系）和不具有比较意义的文件 inode/绝对目录/时间。证据 JSON 前后逐字节相同，SHA-256 `4db6bd5d5d59f5960215b86bf8ab8ab0d4e7edaa8fd1365cec5ad8945dae4aea`。
- **静态与集成：** 客户端及服务端 TypeScript、Vite 生产构建、Git diff 检查、Brand audit 与架构审计通过。History 路由及文件夹协调专项 85 项通过。
- **未运行：** 云端没有 Docker/Podman，不能证明真实镜像、Docker 挂载和容器入口行为。完整 CI 与 Docker Smoke 等待获准提交后运行；没有仅为该改动跑无关浏览器全量测试。未用生产 Vault、NAS 或用户数据库。此阶段不新增原实现不存在的提交后杀进程注入点；已提交状态的保留以真实重启和回执重试验证。

| 指标 | 基准 | 候选 |
| --- | ---: | ---: |
| 静态运行时 SCC | 2 | 1 |
| Note SCC / AI SCC | 1 / 1 | 0 / 1 |
| Server → src 运行时值导入 / 值再导出 | 0 / 0 | 0 / 0 |
| Server → src 类型 | 9 | 9 |
| Src → server、Shared → src、Shared → server 运行时反向边 | 0 / 0 / 0 | 0 / 0 / 0 |
| Shared → src 类型 | 0 | 0 |
| Docker 手工前端源码 COPY | 0 | 0 |
| 直接运行／开发依赖 | 42 / 16 | 42 / 16 |
| SQLite schema | v65 | v65 |
| 生产源码文件 / 有效行 | 713 / 157,753 | 715 / 157,768 |
| 测试有效行 | 165,886 | 166,065 |

沿用前期范围：不计生成数据、脚本或历史文档，有效行增量按变动 TypeScript 的非空、非独占注释行重算；移动不计删减。沿用同一 `scripts/audit-module-boundaries.mjs` 未改扫描规则，唯一 SCC 的两条边仍为 `server/ai/profiles.ts` ↔ `server/ai/settings.ts`；九条原生产类型逆向边逐条相同，无新增运行时越界。架构文档只更新当前恢复及文档生命周期页，不修改旧报告。

**延后：** ER-02 需同一候选提交的完整 CI 和真实 Docker Smoke 后才能关闭。ER-04 目录同步和其他持久化原语仍留 Phase 4；ER-05 AI 循环及类型依赖独立治理；不自动进入 Phase 3。既有外部磁盘写入与平台断电持久性风险不因模块移动而消失，不在本阶段重写。
