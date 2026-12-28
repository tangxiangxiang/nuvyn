# Ledger 预算排除验收

## 基线和数据模型

从 [main 82b9232](https://github.com/tangxiangxiang/nuvyn/commit/82b923262d24f9ca0cb6960296b2c8ef8100f16a) 创建 feature/ledger-budget-exclusion。基线 [CI](https://github.com/tangxiangxiang/nuvyn/actions/runs/52269030438) 已通过。将本分支加入现有 push 工作流，沿用原任务、断言和并发策略。

v92 的 excludedFromStatistics 同时影响收支统计。复用它会让实际支出消失。v93 仅为 ledger_transactions 增加 excluded_from_budget，默认为 0，数据库约束只允许无组合 ID 的支出设为 1。旧交易不自动分类。登记新结构指纹并保留旧指纹。未增加关联表、缓存、依赖、交易类型或批量入口。

## 计算和交互

- 新建支出默认计入，历史支出可在原编辑表单切换。仅切换时提交版本和开关，服务端检查归属及版本，重复设置相同值不改版本。回收站保留标记。
- 同一时区、周期和统计范围内，先排除已删除及不计入统计的记录，再将实际净支出拆成计入预算与主动排除两部分。还款和提现本金不计支出，利息、费用和抵扣沿用原符号，内部项不能单独排除。
- Ledger、首页和导入对账共用服务端投影。首页分类及周期明细保留实际支出。双环几何、颜色阈值和周期进度不变。排除额非零时才展示拆分，链接复用交易历史、详情和编辑。切换日期或预算起始日后按新周期重算。
- SQLite 用例中预算 ¥3,000，日常支出 ¥1,800，手机 ¥4,000。排除前剩余 −¥2,800，排除后计入 ¥1,800、排除 ¥4,000、实际 ¥5,800、剩余 ¥1,200（40%）。测试还覆盖全部排除、取消、统计排除叠加、跨期、删除及恢复。

## 财务与迁移

测试比较了切换前后的账户、收支校验值、Projects 引用和年度活动数据。未修改余额、趋势、交易金额和时间、扣减、归还本金或净变动的计算路径。趋势图逐点比对未单独执行。

Exchange v1 快照中普通支出可携带 excludedFromBudget，缺省为 false。该属性纳入指纹，Change Set 不允许写入。切换后旧备份基线与旧提案均被拒绝。测试验证映射分类、修改交易对象、地点和备注、对账、Apply 重放和整库备份恢复后仍保留标记。未改变证明、幂等、恢复或事务架构。旧客户端若严格拒绝陌生快照字段，需要同步升级。

## 浏览器验收

使用隔离的真实服务、SQLite 和 Chromium。截图使用测试账号和独立的单笔支出样例。覆盖勾选、保存、首页余额、实际支出跳转、预算筛选、刷新、详情及取消排除。

| 环境 | 录入 | 周期汇总 |
| --- | --- | --- |
| 1440 × 900 浅色 | [支出表单](assets/ledger-budget-exclusion/desktop-form.png) | [预算详情](assets/ledger-budget-exclusion/desktop-budget.png) |
| 430 × 932 深色 | [支出表单](assets/ledger-budget-exclusion/mobile-form.png) | [预算详情](assets/ledger-budget-exclusion/mobile-budget.png) |

## 本地验证与限制

- 主套件 7,612 通过、33 按既有条件跳过。历史 185、恢复 229、平台冒烟 85、标签规模 6 均通过。
- TypeScript、生产构建、品牌和图标检查通过。构建体积及图标软提示仍存在。
- 统一表单原测试发现高度多出 2.39px，调整复选框行高后与预算排除共 4 项通过，保留 1px 标准。迁移测试显式检查新增列默认值，普通编辑不再提交未变更的开关。
- 独立草稿、认证、首次使用分别通过 38、7、2 项。生产迁移浏览器 8 项通过，另 2 项要求 Linux 非 root 环境，macOS 被 managed-storage-linux-non-root-required 拒绝。Linux 与 Docker 结果以提交对应的 CI 为准。
- 浏览器主套件首轮 736/742 通过（36.6 分钟），Ledger 用例全部通过。单独复测时 AI 浮窗、移动文档导航和 3 项 Markmap 数学渲染用例通过（后者首轮外部 KaTeX 请求未完成）。Projects 关联按钮的精确位置断言仍失败，原始 main 归档在同机也复现了动画中的坐标偏差。未改动这些组件或测试，未将复测视为全套一次通过。
- 未连接生产 NAS，未迁移用户数据库。移动端为浏览器视口模拟。

## 修改文件

- `.github/workflows/ci.yml`
- `docs/architecture/ledger-exchange.md`
- `docs/architecture/ledger.md`
- `docs/user-guide/ledger.md`
- `server/__tests__/ledger-migration.test.ts`
- `server/__tests__/online-migration.test.ts`
- `server/databaseSchema.ts`
- `server/ledger/budget.test.ts`
- `server/ledger/budget.ts`
- `server/ledger/domain.ts`
- `server/ledger/exchange.test.ts`
- `server/ledger/exchangeValidation.ts`
- `server/ledger/idempotency.ts`
- `server/ledger/projections.ts`
- `server/ledger/repository.ts`
- `server/ledger/service.ts`
- `server/ledger/validation.ts`
- `shared/ledgerBudget.ts`
- `shared/ledgerProtocol.ts`
- `src/components/ledger/LedgerBudgetManagement.vue`
- `src/components/ledger/LedgerBudgetSettingsDialog.vue`
- `src/components/ledger/LedgerBudgetSummary.vue`
- `src/components/ledger/LedgerTransactionDetailSheet.vue`
- `src/components/ledger/LedgerTransactionEditForm.vue`
- `src/components/ledger/LedgerTransactionFormFields.vue`
- `src/components/ledger/LedgerTransactionSheet.vue`
- `src/composables/useI18n.ts`
- `src/features/home/HomeBudgetExpenseDetails.vue`
- `src/features/home/HomeBudgetRing.vue`
- `src/features/ledger/api.ts`
- `src/features/ledger/recovery.ts`
- `src/views/LedgerTransactionsView.vue`
- `server/migrations/0093_ledger_budget_exclusion.sql`
- `e2e/ledger-budget-exclusion.spec.ts`
- 本报告及上表链接的四张截图
