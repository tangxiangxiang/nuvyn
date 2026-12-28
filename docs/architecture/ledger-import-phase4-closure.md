# Nuvyn Ledger Import — Phase 4 Import Workspace

## 1. 基线和范围

开发分支：`feature/ledger-import`。Phase 3.1 验证基线为 `e7f7f26365f1bc9e0bd67fac523d2b2583c3f9c5`；[CI #698](https://github.com/tangxiangxiang/nuvyn/actions/runs/52212760591) 首次 14 项成功，取消 GitHub macOS runner 停滞后仅重跑 Visual 与 Intel 两项，最终 16/16。详细验证记录见 [Phase 3.1 Final Verification](ledger-import-phase3.1-final-verification.md)。

用户明确同意在剩余 CI 完成前开始工作；实际开发时最后一项已通过。仅新增客户端工作区、现有入口和测试，不改变冻结的 Phase 3.1 服务端、安全验证、Schema v92、API、第三方依赖或其他业务模块。

## 2. 信息架构

在 Ledger 现有账户菜单加入 Import / Export，进入同一 Ledger 工作区下的 `/ledger/import`，不增加一级导航或改变主页面布局。原分析导出仍然保持原语义。三个稳定 Tab：Exchange（导出、文件选择/拖放）、Preview（只读、差异、对账、备份及主动确认）、History（当前会话结果和不确定请求恢复）。

## 3. Exchange / Preview

原始文件字节直接发送 `POST /api/ledger/exchange-preview`；客户端的 2 MiB 提示不能替代服务端严格 JSON 字节、键、版本、字段和数据库边界校验。收到有效服务端计划后再解析原提案，另取同一指纹的 Exchange 基线用于名称、币种、业务时区和类别显示；指纹不同拒绝展示该计划为有效。不会客户端计算财务授权，也不维护副本数据库。

差异 25 项一页，基于完整返回结果本地搜索、对象类型及 direct/mapping/derived 筛选；收入扣减、no-op、全局警告均可单独查看；现有分类映射及组织统计变化同屏呈现。版本变化显示为派生。当前协议只有计划级警告，没有逐记录 warning，因此不虚构记录级风险。

财务对账展示权威前后总收入、净支出、还款本金、扣减总额/原始收入/实际到账、账户余额、预算周期、逐月及逐账户资金变化、Activity、Projects、回收及归档计数。净支出已按 Ledger 规则包含应计入的利息与费用和相应优惠；当前 reconciliation DTO 不暴露独立利息/费用小计，不在客户端重新统计。逐笔不变量及保护字段仍由冻结服务端验证。分类统计为允许变化的组织指标，与财务事实分开。

## 4. Backup

重用迁移导出的 preflight、完整模式、prepare、经过字节计数验证的下载及取消清理。用户确认暂停外部写入并输入 owner 密码、独立包密码；不允许部分包替代完整实例备份。生成后的用户持有文件必须重新选择，主动确认保存，并通过 `exchange-backup-verify` 上传认证。独立保存、完整性、实例匹配、基线匹配及签发 Proof 来自服务器成功响应；额外核对当前 Exchange 指纹才接受它与当前预览关联。密码不持久化；组件退出取消本地请求。恢复完整实例可能覆盖所有模块在该备份之后的变化，不是 Ledger 单独 Undo。

## 5. Apply 与恢复

`useLedgerImportWorkspace` 负责会话请求所有权、取消和明确状态。原始 proposal、服务端计划与签名证明仅在当前 UI 内存中持有。最终确认展示原始 Change Set/Plan/账本指纹及对账，通过用户勾选和主动点击 Apply Import 后才允许写入。客户端不构造可信计划、不更改服务器的期限、HMAC、Session、Storage Pairing、逐笔不变量或 IMMEDIATE 事务。

发起前将一个随机 key、文件字节 SHA-256、原基线/计划/Change Set 指纹、asOf 与原短时签名证明写入按 instance generation + owner ID 隔离的 **sessionStorage** 恢复记录。保存失败禁止发送；不保存原提案、完整计划、财务快照、备份文件或密码，不写入 localStorage/IndexedDB。短时证明在恢复记录中仅用于原请求重放，不能被当作新计划的有效凭证。关闭页面/重新载入后不自动执行。用户必须重新选择字节完全一致的提案，明确点击重放；先确认来源 Ledger 身份，再用原 key + 原完整请求，不更新 proof/asOf 或新建 key。实例或会话变化不允许跨实例提交；认证变化立即清除屏幕私密信息。

真实服务器回执必须匹配 key、原账本指纹、计划、备份 ID、对账标志和结果状态。网络（含客户端 120 秒请求期限）、网关、无效回执及无法确认的冲突保持 ApplyUncertain；明确的已查原回执之后的业务拒绝才解锁重新预检/复验。原子提交成功后只刷新 Ledger 读数据；其他工作区在访问时按既有机制重新加载，不重复写入。History 只保存本会话内真实成功与明确未提交记录，未新增导入历史表。关闭浏览器标签后 sessionStorage 生命周期结束，原文件丢失或无法读取恢复元数据时必须人工核对，禁止推测成功或新建请求盲目重复。

## 6. 测试、工程熵与发布门禁

- 本地生产构建通过（`npm run build`，包含项目 TypeScript references 与 Vite），最终版本客户端 `npm run typecheck:client` 独立检查 exit 0。
- 定向单测第一轮 56/56（原 API、Navbar 分析导出、恢复元数据）；最终状态机与恢复边界 11/11。覆盖不预览/不验证则不能 Apply、快速双击、原字节重放、重新挂载不自动写入、异实例拒绝、证明/预检过期、存储异常及 owner 生命周期。
- 品牌检查通过（2162 tracked files）；icon-lint CLI 直接执行时本机沙箱拒绝 tsx IPC，使用等价 `node --import tsx scripts/icon-lint.ts ...` 通过；10 项原有未改动文件的 advisory soft warnings 不变。
- 真实生产浏览器定向 E2E：**2/2 通过**，`PLAYWRIGHT_BROWSERS_PATH=<existing browser cache> npx playwright test --config playwright.migration.config.ts -g 'Ledger import workspace'`。1440px 浅色 47.0s、430px 暗色 31.1s，总计 1.7min。原始浏览器路径缺少可执行文件，使用已安装的同版本 Chromium 缓存后验证；首轮桌面真实提交和刷新恢复成功，但既有 Naive Tab 没有角色，测试等待不存在的 role=tab，已补 tab 键盘/按钮语义和实交互断言，最终完整复测通过，不放宽原断言。
- 桌面场景：26 笔真实交易，完整差异分页/搜索/滚轮内部滚动、原事务不改、错误包拒绝、真实完整加密包下载与重新上传、主动确认、截断提交响应、页面刷新后原始文件选择与键盘切换 History、原 key 重放成功，原版本仅递增一次、账户余额和金额统计一致。
- 移动端场景：430px 暗色不横向溢出；真实无效包拒绝及完整包验证；向真实 Apply API 注入过期 asOf，服务器返回 409 后重新预检与主动确认（不模拟成功响应），完成导入；取消新提案无写入，另一个实际交易改动导致原预检基线失效并拒绝。浏览器截图已实际检查。所有测试数据为临时隔离合成数据，未接触生产或 NAS。
- 最终分支 Push CI：Pending（本报告记录提交前状态，最终 CI 用实际 SHA 核验）。
- 无新增依赖、数据库/迁移、服务端计划缓存、AI Agent 或第二套财务计算。新状态机局限于当前路由；API wrapper 复用现有 authFetch/request 与 LedgerApiError；备份下载复用已有迁移读/导出能力。
- 生产 NAS 实测资源与恢复验收仍为 Pending，保留 Phase 3.1 128 MiB 峰值 RSS 与事件循环延迟风险。发版、main 合并、访问生产 NAS 均不在本阶段授权内。

## 7. 修改文件

- `src/views/LedgerImportView.vue`、`src/components/ledger/LedgerImportPlanDetails.vue`、`src/components/ledger/LedgerImportBackupCreate.vue`：工作区、完整差异与复用备份流程。
- `src/features/ledger/importWorkspace.ts`、`importWorkspaceRecovery.ts`、`api.ts`、`src/technicalNamespace.ts`：会话状态、最小恢复元数据、现有 API 客户端和实例隔离键。
- `src/router/index.ts`、`src/components/NavBar.vue`、`src/components/vault/AccountMenu.vue`：Ledger 入口。
- `src/features/ledger/__tests__/importWorkspace*.test.ts`、`e2e/instance-migration-production.spec.ts`：状态机、安全恢复和实际浏览器流程。
- 本报告、Phase 3.1 final verification 及主协议文档：阶段和边界说明。
