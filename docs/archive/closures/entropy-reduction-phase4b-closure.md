# Nuvyn Entropy Reduction · Phase 4B 严格目录同步

## 基准、范围与结论

以 `main` 的 `8e651a71d55eecdb467a2f8375ef18a83b642afd` 为基准，[CI #475 第二次运行](https://github.com/tangxiangxiang/nuvyn/actions/runs/47996879343/attempts/2) 16/16。发布版本 Alpha.21，SQLite v65。只抽取共用的 descriptor 同步机制：`open('r') → stat({ bigint: true }) → identity → sync → 可选后置校验 → await close`。两个领域 wrapper 和所有上层调用点保留；未改 API、UI、数据库、锁、测试配置、Docker、CI 与依赖。现行权威说明见 [Strict import directory sync](../../architecture/crash-recovery.md#strict-import-directory-sync)。

## 保持的领域边界

- **Markdown Import**：`syncImportParent(root, record)` 先运行 `checkedParent`，沿用原 `record.directory` 及祖先验证。descriptor 不符仍报 `NoteImportError('stale', 409)`。成功同步或容忍 fsync 不受支持之后，再执行原 `checkedParent`，其间 descriptor 仍打开。Windows open 提前返回不执行后置验证；非容忍失败不进入后置验证。
- **Bundle Import**：公开 `syncBundleDirectory(target, identity)` 继续只负责传入的目标，不增加同步后的路径验证；descriptor 不符仍报 `Error('Bundle directory replaced')`。Vault root、目标及祖先、拥有目录、恢复范围校验仍在 `bundleParent` 和上层，比较的 identity 来源未变。
- **底层**：`syncVerifiedDirectory(target, identity, { identityMismatchError, afterSync? })` 只依赖 Node fs 及既有 Durable Directory Identity。检查 descriptor 的目录/非符号链接、dev、ino、birthtimeNs，使用 BigInt stat。每次成功 open 后仅一次 close、显式 await；open 失败不 close。close 的错误仍可覆盖前序错误。不引入通用 I/O 适配器或可配置的错误白名单。
- `durableCreateOnlyFile` 与 `atomicTextWrite` 的 best-effort 父目录同步及文件写入/rename/回退路径保留。它们不要求这里的 descriptor 身份校验，错误及 close 策略不同。没有将严格同步降级或把 best-effort 强行迁移。项目的路径威胁模型不变，未宣称消除所有可移植路径竞态。

| 阶段 | 平台 | 唯一容忍的错误 | 后续动作 |
| --- | --- | --- | --- |
| open | Windows | EISDIR、EPERM、EACCES | 立即返回，无 stat、sync、后置校验、close |
| open | Linux/macOS 等 | 无 | 原错误传播 |
| fsync | 所有平台 | EINVAL、ENOTSUP、EOPNOTSUPP | Import 执行后置校验，Bundle 直接收尾 |
| fsync | Windows 附加 | EPERM、EBADF | 同上 |
| stat、前/后校验、close | 所有平台 | 无 | 原错误传播；已有 handle 的异常走 finally |
| I/O、资源耗尽、路径消失等 | 所有平台 | EIO、ENOSPC、EMFILE、ENFILE、ENOMEM、ENOENT 及其他未列代码不豁免 | 不继续依赖同步成功的 checkpoint；无 errno 的异常也传播 |

## 调用点、状态及锁顺序

行号以候选为准。公共原语不自行获取锁，不并发额外的同步。

| 领域与位置 | 同步目标及发生时机 |
| --- | --- |
| `noteImportTransaction.ts:265` 准备 | 已验证导入目录；暂存所有权/内容核对完成后，prepared checkpoint 前 |
| 同文件 :285 发布 | 同一目录；create-only staged commit 后、published checkpoint 前 |
| 同文件 :156 v1/v2 回滚 | 同一目录；逆序逐文件回滚无错误后、FULL 删除 journal 行之前 |
| `noteBundleTransaction.ts:121` 创建目录 | 已验证父目录；mkdir 后 identity 及 owned 落盘之后、ready checkpoint 之前 |
| 同文件 :147 准备文件 | 目的文件父目录；staging 所有权及内容校验后、prepared checkpoint 前 |
| `noteBundleJournal.ts:74` 移除 artifact | 经过上层校验的父目录；经双重所有权/内容检查后 unlink，先执行原 afterUnlink；用于发布时 link 后清 stage、也用于回滚 |
| 同文件 :145 回滚重同步 | 逆序清理文件后，从既有集合重同步仍在的各父目录，包括上次已 unlink 却未同步的情况 |
| 同文件 :167 回滚目录 | 按子到父处理后同步父目录；子目录已无也不能省略，仍保护不明或非空目录 |

原 Vault mutation → Vault structure → 排序后的 Document write locks 持有范围不改。普通导入的 planned → staging → prepared → published 顺序、Bundle v3 的 creating → owned → ready 以及 staging/prepare/publish 顺序都保留。SQLite 单行 journal、同步阶段临时 FULL 与恢复 synchronous 的 finally、metadata/receipt/journal 删除同 SQLite 事务保留；没有引入跨 SQLite 和文件系统的“原子提交”承诺。失败关闭的所有权判定、缺失重同步、外部或已修改文件保护、失败保留 Journal、恢复后再次恢复同样保持。Journal v1/v2/v3 格式无差异，Board 引用及共享资源语义不在修改范围。

## 定量与对照证据

| 指标 | 基线 | 候选 |
| --- | ---: | ---: |
| 严格目录同步 / Open 白名单 / Sync 白名单 / descriptor identity 流程 | 各 2 | 各 1 |
| 两种领域 wrapper / 公共原语消费者 | 2 / 0 | 2 / 2 |
| 普通导入协调文件物理行 / 有效行 | 407 / 358 | 392 / 343 |
| Bundle journal 文件物理行 / 有效行 | 180 / 162 | 169 / 151 |
| 原语物理行 / 有效行 | 0 / 0 | 37 / 31 |
| 全仓生产源文件 / 近似有效行 | 724 / 167,177 | 725 / 167,182 |
| 全仓测试近似有效行 | 167,846 | 168,038 |
| 实测严格 open / BigInt stat / fsync / close | 各 120 | 各 120 |
| 探针记录的 link / unlink / mkdir / rmdir | 30 / 39 / 22 / 11 | 30 / 39 / 22 / 11 |
| Journal INSERT / UPDATE / DELETE | 9 / 184 / 9 | 9 / 184 / 9 |

全仓以相同 src/server/shared/e2e 范围去空行和独占注释，排除生成 Emoji、内容和非代码夹具；比较包含两个领域装配点的实际净变化。生产净增 5 行，换来仅一处控制错误策略和 descriptor 语义；测试净增 192 行。新模块入边 2；出边为 Node 内置 fs 和现有身份模块（仓内 1），无上层反向引用。模块边界审计 512 条生产跨层去重边逐项相同，server→src 运行时 0，原 9 条 AI 类型边保持；src→server 与 shared→src/server 运行时均为 0。唯一 SCC 仍为 AI profiles/settings；Docker 手工前端源码文件 COPY 0，直接依赖 42/16。

- **故障轨迹**：基线生产代码与候选均通过同一份 78 项公开入口矩阵（75 个故障/顺序模拟及 3 个真实文件系统场景）。每项固定预期调用顺序、BigInt stat、错误类型/对象/errno、关闭数量与 Journal 结果。两次 checkedParent、容忍错误之后的后置验证、提前返回、真实失败，以及 close 盖过前序错误均包含。真实目录测试验证正常 fsync、同路径替换时拒绝旧 identity、在真实 fsync 后换目录会保留 Journal；仅使用隔离临时 Vault，不使用生产文件。
- **正常及恢复轨迹**：同锁依赖（package-lock SHA-256 一致），分别构建无 `src/` 的生产形态，从真实 `server/prod.ts` 启动。在 Markdown v2 部分暂存、单文档 Bundle v3 和 Folder Bundle v3 元数据提交前，经 READY 握手由父进程实际 SIGKILL，重用同一临时 Vault/SQLite 重启。验证回滚、部分 staging 保留、已提交 ID、再导入、回执幂等、资源摘要及再导出。前后结果 JSON 逐字节一致，SHA-256 `4db6bd5d5d59f5960215b86bf8ab8ab0d4e7edaa8fd1365cec5ad8945dae4aea`。
- **调用数与时序**：上述真实进程的 784 条操作/Journal 事件逐项相同；仅对每端的临时路径/随机 ID 作保持身份关系的归一化。计数覆盖严格 descriptor 调用及选录的导入/回滚 link、unlink、mkdir、rmdir，不宣称是全进程 syscall 数。记录的 Journal 操作都在 synchronous=FULL 下，保留各阶段及身份是否落盘的关系。轨迹 SHA-256 `3ffea487d90638fc52afcab85274bff8eaaa679927819a2744e62fa564c01900`。同步前后查验及异常优先级另由确定性矩阵验证，不以哈希替代断言。

## 验证状态与交接

- 定向 Vitest 10 文件、202 项通过，含上述矩阵、普通和 Bundle 导入、Journal、导航、资源预算、项目身份和 fencing。候选和基线的 26 项真实 Note/Bundle 崩溃专项均通过。含目录 owned/ready、暂存、准备、发布、unlink/rmdir 后再次中断恢复、外部变化和 fail-closed。
- 客户端/服务端类型检查、生产构建、架构审计和补丁空白检查通过。Linux 上实测 Node 24；确定性 Windows errno 覆盖不算 Windows 实机。
- 较宽的 recovery-integration 本地尝试为 195 通过、34 未通过：34 个失败均在旧 `tsx` CLI 创建 Unix IPC socket 时被环境以 EPERM 拒绝，子进程尚未达 READY；在干净基线用原命令复现同一阻塞。未改测试门禁、启动器、超时或断言；受影响 Note/Bundle 专项使用仓库原有 `node --import tsx` 路径通过。没有把整套恢复称为通过。
- 云端无 Docker；候选的真实 Docker、macOS/Windows（及完整 GitHub Actions）等正式门禁未执行，待审查授权提交后验证。SIGKILL、真实 fsync 与测试故障不能证明硬件断电后的绝对持久性。未操作生产 NAS、真实 Vault、发布或部署。
- 本阶段确立了单一严格同步实现，保留不同事务的安全语义；**ER-04 实施完成，待完整 CI 验收，不提前标为 Resolved**。ER-01/02/06/09 保持 Resolved；ER-03 保持 Partially Resolved；ER-07 保持 Phase 3C 边界；ER-05/08/10 未扩大。Final Closure 等 Owner 审查及本次正式 CI/Docker/平台证据后另行授权；不自动展开或提交推送。
