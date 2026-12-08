# Nuvyn 软件熵治理：最终收口与架构复核

**2026-12-08 UTC｜结束本轮治理，恢复产品迭代｜Alpha.22：Ready with documented limitations**

## 1. Executive Summary 与审计范围

架构复杂度实际下降：服务端到浏览器层 **24 条生产运行时边归零**，运行镜像不再手工复制 16 个前端源码文件，Note 事务循环消失，Widget、Board Source、严格目录同步各统一到一个机制实现。近似生产有效行 **+182**、物理行 **+42**：三项指定 Hotfix **+55**，独立 SVG/Bundle Hotfix **+128**，治理阶段合计 **−1**。测试有效行 **+2,343**（治理 +1,469、四项 Hotfix +874）。Vault、Ledger、Board 的收益是职责聚焦、独立验证，不是删除业务编排。未发现尚未解决且可归因于本轮治理的回归或发布阻塞项；这不是完整人工验收或安全认证。不建议启动 Phase 5。

- 初始：Phase 0 只读审计基线 **e4423ef3537bed7cdf7e4db91171ff547526ee48**，也是最新的 [Alpha.21 预发布](https://github.com/tangxiangxiang/nuvyn/releases/tag/v0.1.0-alpha.21)。[main CI #461](https://github.com/tangxiangxiang/nuvyn/actions/runs/47497274037) 和 [tag Release #21](https://github.com/tangxiangxiang/nuvyn/actions/runs/47499465854) 对应同一 SHA。
- 最终：本地 phase4b-local、origin/main、GitHub main 及 [CI #476](https://github.com/tangxiangxiang/nuvyn/actions/runs/48002713315) SHA 一致：**c898c64b31d7f3b6c96677bef8f542125ee5d734**。开工工作区干净、无后续提交混入。核对 main 第一父链 15 个树，补入原清单未单列的 a6cae8d SVG/Bundle Hotfix（PR #463，main #464）。历史报告的“候选未提交”是当时交审状态；Phase 0 原始报告未进 Git，在证据包保留原件。
- [CHANGELOG](../../../CHANGELOG.md) 的 Unreleased 仍为空。Alpha.20→Alpha.21 的旧说明是 v61→v65；本次 Alpha.21→候选是 **v65→v65**。没有接触用户生产数据或 NAS。

## 2. 统一计量、历史基准、正式 CI

同一只读脚本对各阶段 Git blob 计量：src/server/shared 内 TS/JS、Vue、CSS、SQL 按用途区分，单测来源、专用集成、E2E、辅助、脚本、配置、现行与归档文档分列。构建产物、vendor、截图、二进制、非代码 fixture、示例/内容、生成 Emoji 独立排除；lock 单列，不用锁行替代依赖规模。物理按文本行，近似有效行减空行和独占注释（含块注释），保留行内混合代码，不是语法 token 数。旧报告绝对值不拼接；语种、注释边界、SFC 内容均使用本次同一规则。数据附件含各层、排除计数、逐文件变化和可重复脚本。下表不含这次文档改动。

### 初始和最终基线
| 类别 | Alpha.21：文件 / 物理 / 有效 / 空白 / 注释 | Phase 4B：同口径 | 有效净变化 |
| --- | --- | --- | --- |
| 生产 | 718 / 183,437 / 157,807 / 12,277 / 13,353 | 730 / 183,479 / 157,989 / 12,280 / 13,210 | +182 |
| 生产 · src | 398 / 108,845 / 93,736 / 7,275 / 7,834 | 390 / 104,563 / 90,432 / 6,847 / 7,284 | -3,304 |
| 生产 · server | 278 / 69,901 / 60,149 / 4,575 / 5,177 | 282 / 69,957 / 60,200 / 4,579 / 5,178 | +51 |
| 生产 · shared | 42 / 4,691 / 3,922 / 427 / 342 | 58 / 8,959 / 7,357 / 854 / 748 | +3,435 |
| 测试合计 | 597 / 189,143 / 165,832 / 16,864 / 6,447 | 607 / 191,638 / 168,175 / 17,027 / 6,436 | +2,343 |
| 单测来源¹ | 430 / 138,028 / 120,657 / 12,994 / 4,377 | 439 / 140,228 / 122,723 / 13,145 / 4,360 | +2,066 |
| 专用集成来源¹ | 12 / 11,387 / 9,439 / 1,117 / 831 | 12 / 11,387 / 9,439 / 1,117 / 831 | +0 |
| 应用及专用 E2E spec | 100 / 35,087 / 31,842 / 2,379 / 866 | 101 / 35,382 / 32,119 / 2,391 / 872 | +277 |
| 测试辅助 | 55 / 4,641 / 3,894 / 374 / 373 | 55 / 4,641 / 3,894 / 374 / 373 | +0 |
| 工具 / 构建脚本 | 11 / 2,438 / 2,183 / 193 / 62 | 12 / 2,556 / 2,294 / 198 / 64 | +111 |
| 配置 | 31 / 1,459 / 1,134 / 164 / 161 | 31 / 1,438 / 1,116 / 164 / 158 | -18 |
| 现行文档 | 124 / 66,455 / 48,854 / 17,590 / 11 | 96 / 40,626 / 29,475 / 11,149 / 2 | -19,379 |
| 历史归档文档 | 89 / 50,804 / 40,342 / 10,438 / 24 | 133 / 77,592 / 60,449 / 17,110 / 33 | +20,107 |

¹ 这是文件分类，不是测试执行：专用集成按专用配置的测试文件命名归属，单测在 CI 可与专用集成重叠；scale 文件归入单测来源但由专门 job 执行。E2E spec 是仓库文件数，不等于 Playwright 注册、参数化展开、project 或 shard 的执行数。

### 逐阶段统一重测与正式 CI
| 实际阶段、完整 SHA 与 Commit Title | 生产文件 / 物理 / 有效 | 测试文件 / 有效 | 有效 Δ 生产 / 测试 | CI # / Run ID / Attempt / Job |
| --- | --- | --- | --- | --- |
| Alpha.21 / Phase 0<br>`e4423ef3537bed7cdf7e4db91171ff547526ee48`<br>chore(release): prepare v0.1.0-alpha.21 | 718 / 183,437 / 157,807 | 597 / 165,832 | — | [461](https://github.com/tangxiangxiang/nuvyn/actions/runs/47497274037)（47497274037）；attempt 1；16/16 |
| Phase 1<br>`95c9011a5751a48e5239cee2fd09f5d49a2e1213`<br>chore: reduce repository entropy in phase 1 | 717 / 183,338 / 157,744 | 596 / 165,765 | -63 / -67 | [462](https://github.com/tangxiangxiang/nuvyn/actions/runs/47770322230)（47770322230）；attempt 1；16/16 |
| 独立 SVG / Bundle Hotfix<br>`a6cae8dcad189e8f0137e51e25b78173ed5789b3`<br>fix(note): accept valid SVG numeric syntax and improve bundle import diagnostics | 718 / 183,485 / 157,872 | 596 / 165,934 | +128 / +169 | [464](https://github.com/tangxiangxiang/nuvyn/actions/runs/47776691909)（47776691909）；attempt 1；16/16 |
| Phase 2A<br>`7fced0f70f68c7d1365559241897bde4b698be8c`<br>refactor(markdown): establish shared foundation | 718 / 183,482 / 157,873 | 596 / 165,934 | +1 / +0 | [465](https://github.com/tangxiangxiang/nuvyn/actions/runs/47779122095)（47779122095）；attempt 2；16/16 |
| Phase 2B<br>`a4eee1c370555714355e8327f48975b97d424842`<br>refactor(markdown): close shared runtime boundaries | 719 / 183,477 / 157,875 | 596 / 165,934 | +2 / +0 | [466](https://github.com/tangxiangxiang/nuvyn/actions/runs/47790650536)（47790650536）；attempt 1；16/16 |
| Phase 2C<br>`e54d00ab7c032f3986b574b8625d767defad29e7`<br>refactor(note): separate import journal reads from transactions | 721 / 183,494 / 157,890 | 597 / 166,113 | +15 / +179 | [467](https://github.com/tangxiangxiang/nuvyn/actions/runs/47952209699)（47952209699）；attempt 1；16/16 |
| Phase 3A<br>`7e7960e7ad1e7907284a17b1a5f52236d1de4046`<br>refactor(note): separate Vault presentation responsibilities | 724 / 183,561 / 157,947 | 600 / 166,376 | +57 / +263 | [468](https://github.com/tangxiangxiang/nuvyn/actions/runs/47957820152)（47957820152）；attempt 1；16/16 |
| Phase 3B<br>`fe3474ed46098c10e2d7b2c5a10bd0ecdf2d00c3`<br>refactor(ledger): separate account history and chart lifecycles | 726 / 183,633 / 158,007 | 602 / 166,671 | +60 / +295 | [469](https://github.com/tangxiangxiang/nuvyn/actions/runs/47962724155)（47962724155）；attempt 1；16/16 |
| Ledger 趋势 Hotfix<br>`8ec6e2e288152df24da2a9931593be83145b4fcb`<br>fix(ledger): reject stale account balance trend responses | 726 / 183,651 / 158,017 | 602 / 167,011 | +10 / +340 | [470](https://github.com/tangxiangxiang/nuvyn/actions/runs/47966417205)（47966417205）；attempt 1；16/16 |
| Phase 3C<br>`8fe600e3647a050c7af2d2d58bcd5f7e98f52137`<br>refactor(board): separate editor file export | 727 / 183,675 / 158,033 | 603 / 167,161 | +16 / +150 | [471](https://github.com/tangxiangxiang/nuvyn/actions/runs/47971174432)（47971174432）；attempt 1；16/16 |
| Board 导出 Hotfix<br>`7c2f54469b19b692220669eacc2baf4584f944e0`<br>fix(board): capture export title before rendering | 727 / 183,675 / 158,034 | 603 / 167,277 | +1 / +116 | [472](https://github.com/tangxiangxiang/nuvyn/actions/runs/47973901837)（47973901837）；attempt 1；16/16 |
| Phase 4A.1<br>`040598fe2624ed871db69909f2c8acebf1432121`<br>refactor(markdown): share widget mount lifecycle | 728 / 183,494 / 158,001 | 605 / 167,608 | -33 / +331 | [473](https://github.com/tangxiangxiang/nuvyn/actions/runs/47978183895)（47978183895）；attempt 1；16/16 |
| Material 认证 Hotfix<br>`5a26b0d7261508281fda233a7ad45f1126a451e0`<br>fix(board): isolate material cache across auth sessions | 728 / 183,542 / 158,045 | 606 / 167,857 | +44 / +249 | [474](https://github.com/tangxiangxiang/nuvyn/actions/runs/47981919430)（47981919430）；attempt 1；16/16 |
| Phase 4A.2<br>`8e651a71d55eecdb467a2f8375ef18a83b642afd`<br>refactor(board): share snapshot source lifecycle | 729 / 183,468 / 157,984 | 606 / 167,983 | -61 / +126 | [475](https://github.com/tangxiangxiang/nuvyn/actions/runs/47996879343)（47996879343）；attempt 2；16/16 |
| Phase 4B<br>`c898c64b31d7f3b6c96677bef8f542125ee5d734`<br>refactor(note): share verified directory sync | 730 / 183,479 / 157,989 | 607 / 168,175 | +5 / +192 | [476](https://github.com/tangxiangxiang/nuvyn/actions/runs/48002713315)（48002713315）；attempt 1；16/16 |

上表全部是实际 HEAD SHA 对齐的 `main / push / success`，不将 PR、tag 或其他 SHA 代用。

## 3. 归因与依赖

- [Phase 1](entropy-reduction-phase1-closure.md) −63：删无用 archive composable、旧一键入口的 handler/转发/文案；当前移动到 Archive 与批量流程仍有效。Board Spike 仅编译期 DEV，源文件不算删除。核对清单与锁根记录：运行依赖 44→42、开发 16→16；移除 @lucide/vue 和 @types/diff，未重新引入；diff@9 自带类型，其余顶层版本范围不变。现有图标、React Island、Monaco、KaTeX 与 TSX 仍有消费者。未展开漏洞或许可证普查。
- [2A](entropy-reduction-phase2a-closure.md)/[2B](entropy-reduction-phase2b-closure.md) +3：6+10 个 Markdown 对象（含生成索引）迁移，不算代码删除。2C +15 是只读 Journal、路径词法边界和接口装配。3A/3B/3C +133 是显式所有权与装配成本。Widget −33、Board Source −61，均含新抽象和适配器；4B +5，保持两个不同领域 wrapper。治理总计 −1。
- Hotfix 生产/测试有效行：Ledger +10/+340，Board 文件名 +1/+116，Material 会话 +44/+249，SVG/Bundle +128/+169。不把正确性修复计为治理开销。新增测试覆盖目录身份/errno/close、只读栅栏、独立生命周期、异步失效、复用/并发与生命周期等价；不以测试增长抵销治理收益。

## 4. Architecture boundary / SCC

在最终仓库运行 node scripts/audit-module-boundaries.mjs，再用**相同脚本、编译器、独立 Git 索引/树**重跑 15 SHA。忽略行号，逐条比较 from/to/kind 多重集合；最初 24 = 23 值 import + 1 re-export。R 含字面量动态运行边，SCC 仅静态值边。2B 消除越界，2C 增加合法只读 3 边，3B 增加两条 Ledger 类型边，之后所有跨层生产边逐条相同，不只比数量。

### 跨层边与 SCC
| 阶段 | server→src R/T | shared→src T | server→shared R/T | src→shared R/T | 生产跨层边 | 逐边增 / 删 | SCC | 运行镜像 src COPY |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Alpha.21 / Phase 0 | 24/12 | 1 | 153/38 | 114/115 | 457 | — | 2 | 16 |
| Phase 1 | 24/12 | 1 | 153/38 | 114/115 | 457 | +0 / −0 | 2 | 16 |
| 独立 SVG / Bundle Hotfix | 24/12 | 1 | 152/39 | 114/115 | 457 | +2 / −2 | 2 | 16 |
| Phase 2A | 16/11 | 0 | 160/40 | 136/120 | 483 | +36 / −10 | 2 | 10 |
| Phase 2B | 0/9 | 0 | 176/42 | 151/131 | 509 | +51 / −25 | 2 | 0 |
| Phase 2C | 0/9 | 0 | 178/43 | 151/131 | 512 | +7 / −4 | 1 | 0 |
| Phase 3A | 0/9 | 0 | 178/43 | 151/131 | 512 | +0 / −0 | 1 | 0 |
| Phase 3B | 0/9 | 0 | 178/43 | 151/133 | 514 | +2 / −0 | 1 | 0 |
| Ledger 趋势 Hotfix | 0/9 | 0 | 178/43 | 151/133 | 514 | +0 / −0 | 1 | 0 |
| Phase 3C | 0/9 | 0 | 178/43 | 151/133 | 514 | +0 / −0 | 1 | 0 |
| Board 导出 Hotfix | 0/9 | 0 | 178/43 | 151/133 | 514 | +0 / −0 | 1 | 0 |
| Phase 4A.1 | 0/9 | 0 | 178/43 | 151/133 | 514 | +0 / −0 | 1 | 0 |
| Material 认证 Hotfix | 0/9 | 0 | 178/43 | 151/133 | 514 | +0 / −0 | 1 | 0 |
| Phase 4A.2 | 0/9 | 0 | 178/43 | 151/133 | 514 | +0 / −0 | 1 | 0 |
| Phase 4B | 0/9 | 0 | 178/43 | 151/133 | 514 | +0 / −0 | 1 | 0 |

- src→server、shared→src/server 运行时均为 0；shared→src 类型 1→0。server→src 的 9 条剩余类型边：chat、live-context、tool-safety→Vault aiLiveContext（3）；live-context→tabs、draftRecoveryDecision（2）；compaction、messages、routes、sessions→ai-api（4）。只剩 server/ai/profiles.ts ↔ settings.ts 一个静态 SCC。
- [2C](entropy-reduction-phase2c-closure.md) 原 Note SCC 涉及导入事务、Bundle transaction/journal、附件 Trash 与 metadata migration；现在读 pending 使用 noteImportJournalRead，写入/恢复权威不复制；attachments/managedNoteImage 是词法识别，不是所有权或授权验证。SQLite 单行 Journal、v1/v2/v3、锁序不改。
- shared/markdown 是语法、依赖、Markdown-it parser 的单一权威，插件顺序依阶段对照保持；原薄类型/兼容出口不等于双实现。Browser 继续负责 DOM/Vue、Shiki/KaTeX、interactive widget、浏览器导出；服务端负责权限、磁盘与真实身份。共享 noteApiProtocol 仅搬移原类型契约。运行镜像正常 COPY dist/server/shared，构建阶段 COPY src 给 Vite 不算反向运行依赖。真实 Docker 日志支持无浏览器源码的生产启动和打包导入/恢复。
- 能力限制：21 个 opaque 位点都在测试；17 个未解析本地路径主要为 CSS、raw Markdown、URL SVG。Vite import.meta.glob（KaTeX 字体）、模板隐式关系、运行时注册、动态非字面量导入、反射、CSS/资产、第三方包内部均不能由该静态 SCC 图穷举。

## 5. Vault、Ledger、Board 职责与装配

| 切口 / 版本 | 物理行 | 有效行 | Script | Template | 本地运行引用¹ | Ref | Computed | Watch | 生命周期 | DOM/Observer |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| VaultView.vue 拆前 | 3304 | 2879 | 2906 | 393 | 105 | 34 | 37 | 25 | 15 | 10 |
| VaultView.vue 拆后页面 | 3065 | 2666 | 2667 | 393 | 105 | 32 | 36 | 24 | 11 | 4 |
| VaultView.vue 提取模块 | 306 | 270 | 306 | 0 | 3 | 2 | 2 | 1 | 4 | 6 |
| VaultView.vue 最终页面+模块 | 3371 | 2936 | 2973 | 393 | 108 | 34 | 38 | 25 | 15 | 10 |
| LedgerAccountDetailView.vue 拆前 | 1179 | 1112 | 594 | 215 | 18 | 20 | 12 | 5 | 2 | 3 |
| LedgerAccountDetailView.vue 拆后页面 | 923 | 874 | 338 | 215 | 19 | 15 | 8 | 3 | 2 | 0 |
| LedgerAccountDetailView.vue 提取模块 | 328 | 298 | 328 | 0 | 3 | 5 | 4 | 2 | 1 | 3 |
| LedgerAccountDetailView.vue 最终页面+模块 | 1269 | 1182 | 684 | 215 | 22 | 20 | 12 | 5 | 3 | 3 |
| BoardEditorView.vue 拆前 | 1415 | 1310 | 1266 | 115 | 28 | 23 | 12 | 4 | 2 | 2 |
| BoardEditorView.vue 拆后页面 | 1403 | 1298 | 1254 | 115 | 28 | 23 | 12 | 4 | 2 | 2 |
| BoardEditorView.vue 提取模块 | 36 | 28 | 36 | 0 | 2 | 0 | 0 | 0 | 0 | 0 |
| BoardEditorView.vue 最终页面+模块 | 1439 | 1327 | 1290 | 115 | 30 | 23 | 12 | 4 | 2 | 2 |

¹ 本次用同一 SFC 行口径，Refs、hooks、相对引用是字面量近似，不等同运行中实例；相对引用含可能的资源引用，合计不去重；与阶段 AST 数不直接混比。拆后快照与最终快照分开，Ledger/Board 最终含 Hotfix。

- [3A Vault](entropy-reduction-phase3a-closure.md)：只拆平板下拉、抽屉焦点、Reader 朗读失效三个独立寿命。依赖并未大幅减少；路由、编辑器、草稿/History、权限和 Zen 仍有共同编排理由。独立模块各有一个生产调用点，无镜像 refs。
- [3B Ledger](entropy-reduction-phase3b-closure.md)：历史模块拥有列表、分页 cursor 和合并发布，图表模块拥有渲染/尺寸/主题，无 HTTP 或财务 store 计算。页面继续协调交易更新；逐笔 transactionBalances 来自服务端权威，不用页面另算。趋势修复只管实际发布身份。
- [3C Board](entropy-reduction-phase3c-closure.md)：saveBoardExport 只处理已选场景/标题的文件动作，不另建 session 或保存流程；native 仍读 live Host、同步启动 picker，PNG/SVG 用已接纳 runtime。Save Coordinator、checkpoint、revision、Asset Session、viewport、Excalidraw React Island 留在原编排。这个单一生产调用的小 helper 收益有限，但文件/时序可单测，不值得扩大成任务框架。

## 6. 公共原语与数据安全

- [4A.1 Widget](entropy-reduction-phase4a-closure.md)：两个适配器、各自 Observer/Registry，首次同步扫描、Mermaid 60ms trailing debounce 与取消、Markmap 即时、离线安全检查都保留。旧报告 221→127；本次识别原文件的块注释后重计 **160→127**，不把旧注释算作删除逻辑。未新增 timer/Observer/请求；已有 mount/unmount 同轨迹和真实浏览器证据。
- [4A.2 Snapshot](entropy-reduction-phase4a2-closure.md)：**146→85**。两实例各有 snapshot、loaded、generation、inFlight；请求同步启动与 Promise identity 保留，Material 两组读取并行、整体发布；领域排序留 adapter，不加入 Auth、Router 或 API。旧同代整表覆盖局部 upsert/remove 仍是独立登记，不把它当已证实的页面缺陷。
- [4B](entropy-reduction-phase4b-closure.md)：syncVerifiedDirectory 用 FD 校验目录非 symlink 及 dev/ino/birthtimeNs，fsync 后等待 close。Import 两次 checkedParent 保留，第二次在 close 前（包括仅容许的 fsync 不支持情形）；Bundle 上层仍验证 owner/祖先，wrapper 保留领域错误。Windows open 仅 EISDIR/EPERM/EACCES，fsync EINVAL/ENOTSUP/EOPNOTSUPP，Windows 额外 EPERM/EBADF；真实 I/O、stat、close 错误乃至 close 错误优先级保持。best-effort 单独，Journal 状态机、SQLite FULL/checkpoint/恢复及锁序不变。
- 4B 有 78 原语契约案例（真 FS 与 mock 分开）、基线和候选受控路径的 784 事件同 trace、正式提交复验 202 定向与 26 真实子进程恢复；同挂载生产 Node 无 src 的 v2/v3 SIGKILL 后恢复。**历史本地整套 195 过、34 在 READY 前因 TSX IPC EPERM 失败**，干净基线可复现；不改写为通过。正式 [Recovery](https://github.com/tangxiangxiang/nuvyn/actions/runs/48002713315/job/147261481409) 229/229， [Docker](https://github.com/tangxiangxiang/nuvyn/actions/runs/48002713315/job/147261482002) 验证普通 Markdown、嵌套 Bundle、Folder Bundle 导入、强制终止后恢复及再导出；三平台是指定 smoke，并非原生全量恢复。SIGKILL 不证明真实硬件断电。

## 7. 独立 Hotfix 复核

| 独立提交 / 正式 CI | 发现、真实归因、现有验证 | 生产文件 |
|---|---|---|
| [Ledger 趋势](ledger-account-balance-trend-race-hotfix.md) 8ec6e2e / #470 | 3B 基线和候选均可复现：旧范围 A 夹在完整刷新 B 附近晚到，污染图表。请求对象、账户、范围在实际发布点校验，旧成功或失败无权覆盖。真实 430px 编辑/删除及逐笔余额；不取消网络、不改财务规则。 | src/views/LedgerAccountDetailView.vue |
| [Board 导出](board-export-filename-race-hotfix.md) 7c2f544 / #472 | 3C 后发现；复核 3C 父提交，PNG/SVG 在 await 后读 boardTitle，3C 的 callback 延续了问题，不应按发现时点算新回归。可控渲染中换板、改名红测转绿；发起固定标题，Scene、native 激活、MIME、保存次数不变。前于 3C 的归因是源码证据，未重新跑那次前版本浏览器。 | BoardEditorView.vue、saveBoardExport.ts |
| [Board 会话](board-material-auth-session-hotfix.md) 5a26b0d / #474 | 4A.1 实测在其基线也复现，同 owner SPA 重登命中旧素材。App 有效认证失效同步清源，Panel 每次写/确认/读反馈按 auth 代次挡旧发布；同有效会话保留缓存。两条真实重登回归，无服务端授权绕过或跨用户泄漏证据；不撤销已发生的服务端请求。 | src/App.vue、src/components/board/BoardMaterialPanel.vue |
| SVG / Bundle a6cae8d / #464 | 初始产品已有无前导零透明度被拒；完整数值解析和范围校验，不放宽白名单或 hash。附加可选受控错误 details，保持 error/code 和 HTTP 状态，资源为 ZIP 相对名。不提升 Bundle 版本；用合成等价包，不声称原文件已实测。 | shared/noteSvg.ts、Bundle manifest/ZIP/路由、导入协议、UI/i18n、API adapter（完整路径见 Git/附件） |

## 8. 用户功能保持与正式测试

- Note/Archive/Inbox：应用真浏览器覆盖阅读/编辑、草稿、树、移动到 Archive、导入导出；Integration History、打包导入/恢复、Folder Bundle 及资源继续验证。未人工走查每一种实际 Vault。
- Diary/Events/Todo、Ledger 和移动端：现有日历、财务/交易、余额投影、分页与移动入口保留；正式应用 E2E、430px Ledger 回归、历史余额、onboarding 与现有布局证据。不改隐藏滚动条、430px 样式或 Mac 日历规则；Linux 视口不等同真实 Windows/Mac/手机。
- Board/素材/附件：真实浏览器重登、Board 编辑/保存/重开资源与延迟导出证据，未新增 scene 状态或保存，未更改格式。Auth/Draft/visual 专用 job 继续覆盖；Note AI/TTS、Ledger Finance 仍可用现有入口及测试，不外推所有第三方服务/模型。
- #461→#476：History 185→185、Recovery 229→229，各 5 文件；tags-scale 6→6（2 文件），视觉 18→18，认证浏览器 7→7，Draft 38→38。应用 E2E 实际日志 **514→518**（134/127/136/117→136/127/138/117），均为 4 shard，另执行 onboarding 2→2。测试文件、注册实例、参数化展开、执行用例和 job 不是同一个量。两次 Unit job 均 success；官方大日志未返回可核实的执行计数。另在两份干净树上用 Node 24 与同一锁定工具链执行 Vitest list（只收集、不跑用例）：440→449 个有注册项的文件，6,752→6,960 条注册记录（含参数化，未区分 skip）；这不是 CI 通过数。
- #465 attempt 1：Draft E2E-9 的 Monaco 不可见，attempt 2 同 SHA 全绿，根因未知。#475 attempt 1：应用 shard 4 的恢复 AI E2E-7 在 POST /api/posts 夹具阶段 ECONNRESET，尚未进入目标断言；attempt 2 原 shard 117/117。均不隐去初轮失败，不把重跑认定为修复。
- 已定位本地环境限制：同基线/候选的 KaTeX CDN ERR_EMPTY_RESPONSE（正式 CI 通过）、定向 Chromium 字体路径、TSX IPC EPERM。素材测试早期复用并注销了 worker cookie，改为每次独立真实 session，未调整生产认证。组合运行中其他偶发 UI 波动不猜根因、不延长超时。

### GitHub job 时间（秒）
| CI | 所有有效 job 首开始至末结束 | Unit | E2E 1 / 2 / 3 / 4 | Docker | Recovery |
| --- | --- | --- | --- | --- | --- |
| 461 | 831 | 194 | 759 / 830 / 554 / 494 | 221 | 86 |
| 462 | 844 | 267 | 606 / 580 / 843 / 551 | 227 | 74 |
| 464 | 818 | 329 | 606 / 817 / 753 / 483 | 191 | 113 |
| 465 | 3004 | 344 | 665 / 826 / 594 / 524 | 222 | 87 |
| 466 | 835 | 338 | 813 / 602 / 834 / 482 | 224 | 107 |
| 467 | 672 | 309 | 619 / 672 / 659 / 475 | 180 | 93 |
| 468 | 698 | 348 | 624 / 698 / 583 / 496 | 168 | 108 |
| 469 | 762 | 354 | 687 / 695 / 761 / 469 | 191 | 91 |
| 470 | 808 | 334 | 572 / 577 / 808 / 516 | 158 | 105 |
| 471 | 797 | 206 | 793 / 797 / 744 / 513 | 201 | 108 |
| 472 | 822 | 258 | 586 / 822 / 708 / 677 | 203 | 104 |
| 473 | 873 | 342 | 814 / 549 / 872 / 664 | 179 | 85 |
| 474 | 685 | 228 | 617 / 612 / 679 / 684 | 203 | 115 |
| 475 | 1565 | 333 | 635 / 816 / 713 / 686 | 178 | 110 |
| 476 | 811 | 262 | 578 / 811 / 674 / 621 | 212 | 95 |

不含最早 job 启动前排队。重跑采用成功尝试返回的有效 job 集，可能复用上一尝试，跨度包含重跑间隔；非当次执行耗时。E2E shard 2 另含 Ledger onboarding；不是单个 Playwright 时间。

上述时长不用于证明产品变快或变慢；执行器负载、并行度、缓存、重跑和覆盖均会影响时间。

## 9. ER-01 至 ER-10 最终状态

| Finding / 原始风险 | 状态、实施与正式证据 | 剩余边界和触发条件（均不阻塞此 Alpha.22 候选） |
|---|---|---|
| ER-01 P1 Markdown 反向依赖、遗漏镜像 COPY | **Resolved** · 7fced0f/a4eee1c、#465–466/#476；24 条运行边与 16 个 COPY 归零，真 Docker 导入与解析对照。 | 新语法、依赖或镜像入口改动时重验 parity、Docker。 |
| ER-02 P1 Note 读/写事务环 | **Resolved** · e54d00a、#467/#476；只读 Journal 抽离、写入权威和真实恢复保留。 | 增读入口或 Journal 格式、出现待发布泄漏时复核。 |
| ER-03 P1 Vault 职责集中 | **Partially Resolved** · 7e7960e、#468/#476；三外围寿命独立可测。 | 保留 Vault 路由/编辑/安全/历史等中心协调；稳定切口出现反复回归或第二权威才再拆。 |
| ER-04 P2 两份严目录同步可能漂移 | **Resolved** · c898c64、#476；单 FD 原语、两 wrapper、打包恢复；本地历史限制留档。 | 持续保留 best-effort 的例外；换文件系统、平台或出现身份/errno 回归时复核。 |
| ER-05 P2 AI 模块环与产品成本 | **Deferred** · 各阶段均未改其 SCC，#476 保留当前测试与能力。 | 暂无运行阻塞。出现初始化/维护瓶颈单独评估；产品入口、Finance Memory/Skills 由 Owner 决策。 |
| ER-06 P2 无用依赖/入口/Spike | **Resolved** · 95c9011、#462/#476；两依赖删、Spike dev-only、保留真实 Archive。 | 若引入已删依赖或生产 Spike chunk 再查；不删仍有用户的兼容入口。 |
| ER-07 P2 Ledger/Board 过度集中 | **Partially Resolved** · fe3474e/8fe600e、#469/#471，后续 #470/#472/#476；分页、图表、文件导出独立验证。 | 保留业务编排，只有出现独立可复现的维护瓶颈或冗余权威才重开。 |
| ER-08 P2 CI/Release 验证口径差 | **Deferred** · Alpha.21 #461 与 Release #21 同 SHA；#476 完整门槛通过。发布工作流不自动查 CI，也不复跑 Bundle 恢复。 | 现行文档注明精确 SHA 人工 gate；绕开 gate、自动发布或更严格合规要求才考虑独立硬门槛。 |
| ER-09 P2 重复 widget/source 机制 | **Resolved（原切口）** · 040598f/8e651a7、#473/#475/#476；保留各消费者独立生命周期。 | 同代整表覆盖局部更新不等同新的重复权威；证实实际影响另修。 |
| ER-10 P3 权威文档/历史混放与 CI 漂移 | **Partially Resolved** · 95c9011/#462 修 2→4 shard、历史归档；后续维护域文档，本审计补发布门槛。 | 扫描 26 个权威文档中的 104 个相对目标路径，无缺失；不保证所有锚点/语义；改变工作流或权威实现时同步更新。 |

## 10. Remaining debt、必要复杂度与新抽象

| ID / 分类 | 证据与影响 | 保留原因与下一触发 |
|---|---|---|
| RD-01 可复现机制，真实 UI 影响未证实 | 同代 Board source 完整响应可能覆盖本地 upsert/remove，基线与现版均有 characterization，局部 UI 风险，没有持久数据覆盖证据。 | 现有缓存策略不改；故障真实可达、可重现时再选择版本/刷新语义。非阻塞。 |
| RD-02 架构债务 / 产品决策 | AI profiles/settings 环和 9 条类型边；多个 provider/上下文/权限是实际复杂度，使用率不能从代码推断。 | 无当前阻断。出现真实启动/迭代障碍才盘点；产品删减须 Owner。 |
| RD-03 流程债务 | tag 不自动检查完整 CI，理论上可对错误 SHA 发布；本候选已明确同 SHA 全绿。 | 先维持精确 SHA 发布门槛；出现绕过或自动化需求后再授权。 |
| RD-04 有限维护成本 | 大页面的核心协调依然集中，局部切口改善可验证性；未见第二数据权威。 | 有重复可归因回归、无法独立测试或明确收益时做小改，不机械拆文件。 |
| RD-05 环境与未知波动 | 两次 CI 初轮有实证但根因不明；CDN、字体、IPC 有具体本地线索。 | 反复复现再采集失效域与证据；不掩盖。非当前阻塞。 |
| RD-06 必要复杂度 / 数据安全 | Markdown 区间和资源预算、多格式 Bundle 鉴别、SQLite/FS 事务+锁+历史 Journal、Ledger 整数精度/时区/本金利息/幂等、Diary 民用日期与加密、Board checkpoint/资产以及 Draft/Auth 领域边界。 | 这些承载用户数据和兼容承诺；只在格式/平台实际变化时强化验证，不为了 DRY 合并有不同失败语义的实现。 |

未发现新过度设计：共享 Markdown/Journal reader 有明确多读者；Vault、Ledger、Board 的局部模块有真实生命周期或文件职责；三项公共机制各两个生产消费者，未增通用框架、全局缓存、第二权威、不必要请求、定时器或 Observer。判断限于这些变更切口。当前没有新增可证实、尚未解决的治理回归；已有三项竞态均关联各自确定性证据。

## 11. 长期规则与最终评估

| 观察维度 | 初始→最终与判断 |
|---|---|
| 分层与循环 | 24→0 反向运行时边，16→0 COPY，2→1 SCC：**明显改善**，动态边上限保留。 |
| 重复知识 | 两套 widget、source 和严格同步分别归一：**明显改善**，领域差异保留。 |
| 职责与状态 | 页面外围独立、核心协调保持：**有限改善**；没有机械减行、没有第二业务权威，同代列表旧行为存在。 |
| 持久化安全 | 协议、状态机、I/O 语义基本保持，SIGKILL/容器证据更强，**不等同**真实硬件断电持久性。 |
| 依赖 | 44→42，16 开发不变：**有限改善**；不声称全面依赖安全。 |
| 可验证性 | 新增可确定性复现、对照及边界测试：**明显改善**；不以执行时间评产品性能。 |
| 文档与维护效率 | 迁移后权威和 CI 说明更一致，真实变化可只触及局部：**有限改善**；没有团队长期用时样本。 |

现行权威仍是[架构](../../architecture/overview.md)、[Markdown](../../architecture/markdown-dependencies.md)、[Crash Recovery](../../architecture/crash-recovery.md)、[Folder Bundle](../../architecture/folder-bundle.md)与[CI](../../development/ci.md)。[AGENTS.md](../../../AGENTS.md)只补充分层、异步实际发布、资源清理、持久化优先和停止规则；保留定向开发/累计验证，不为文件长度再重构。现行[发布文档](../../deployment/docker-release.md)补充真实 tag 槛与精确 SHA 验证。归档索引只补本篇，不回写历史。

## 12. Alpha.22 Release Readiness / Final Verdict

**Ready with documented limitations**：c898c64 是已验证的候选 SHA，16/16 包含静态、Unit、四 shard、Visual、History、Recovery、Auth、Docker 以及 Ubuntu Node22 / Windows 与 macOS Node24 的兼容检查。不存在已证实发布阻塞。

1. SQLite schema **v65**；server/db.ts 和 65 个迁移文件、生产 Compose、CI/Release 工作流自 Alpha.21 字节不变。正常从 Alpha.21 升级不预期手工改 Vault；更早版本应遵循已有迁移与回退说明，不将 v65 当作可逆。
2. Note/Folder Bundle 与 Journal v1/v2/v3 的已有读写协议保持。更接受合规 SVG 并附加受控错误详情，不要求重打包；没有发现破坏性 HTTP/Board、财务或认证协议变化。未读取用户真实生产 Vault。
3. 由 Owner 另行授权发布，准备版本号或文档造成新 SHA 时先确认真正打 tag 的 SHA 有完整 main CI；发布检查实际 OCI digest、amd64/arm64 和隔离挂载的 smoke。生产前停服备份匹配的 Content、数据卷（含 SQLite WAL/SHM、附件和隐藏文件）和密钥；未实测候选 GHCR、原生 ARM、NAS 升级/回退。Tag 工作流不自动替代上述核对。
4. 建议说明：共享 Markdown 与 SVG Bundle 兼容诊断；分离 Note Journal 读取并统一严格目录同步；局部职责、Widget/Source 更易维护；修复 Ledger 趋势旧请求、Board 文件名及同 owner 素材隔离。不宣称性能提升。

**停止本轮重构，恢复正常产品迭代。** 本次生产代码只读：重测 Git 历史、边界、依赖与 schema、核对文档及 Actions 证据、Vitest 仅收集；没有重复执行全量单元/集成/E2E、Docker 或真实平台测试。提交前按仓库规范再统一检查。本次仅交付报告、必要文档和验证数据；未提交、未推送、未改版本、未发版、未部署。
