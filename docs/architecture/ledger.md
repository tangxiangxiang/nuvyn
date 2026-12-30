# Ledger Architecture

> [!IMPORTANT]
> 本文是 Ledger 当前运行时架构的技术 authority，依据 shared contracts、server implementation、SQLite migrations 和 tests 编写。历史 PRD 记录设计来源，但不能覆盖当前 runtime facts。

## 预算排除

v93 在普通支出上保存 `excluded_from_budget`，默认 0。v94 在还款主交易上保存 `interest_excluded_from_budget`，默认 0；仅有正利息的还款可排除利息，不改变本金、实际支出、优惠或账户余额。预算投影先应用统计排除，再按交易属性分摊带符号的支出贡献。Ledger 预算、首页预算和导入对账共享 `projectLedgerBudgetExpenseSources`。首页分类和周期明细仅包含计入预算的贡献，Ledger 实际收支统计保留全部实际贡献，交易历史通过 `budget-expense` 和 `budget-excluded` 分别查看计入和排除的记录。组合交易按原交易归集，附属项不可单独编辑。

## Ledger as a Personal OS Workspace

Ledger 是 Nuvyn Personal OS 中负责个人财务事件的一级 Workspace：

```text
Ledger → What happens to my money
```

它与 Note、Diary、Board 共享同一个 owner 和系统边界，但保留适合账户、交易、分类和余额投影的领域模型。Ledger 不是专业会计系统或银行聚合器；本文件只定义其当前运行时架构。完整的 Workspace 语义见 [Nuvyn — Personal OS](../product.md)。

## 1. Module Map

- shared/ledgerProtocol.ts：浏览器与服务端共用的 DTO、请求类型、枚举和内置图标目录。
- server/ledger/：validation 负责边界解析，repository 负责 SQLite，service 负责写入与生命周期，balance 负责自然余额，projections 负责读模型，routes/ 暴露 HTTP API，idempotency 与 writeTransaction 负责可靠写入。
- src/features/ledger/：API client、store、金额/时间适配、错误和新建恢复。
- src/components/ledger/：初始化、账户、交易表单、统一交易详情、图标和选择器渲染。
- src/views/LedgerView.vue、LedgerTransactionsView.vue、LedgerAccountsView.vue、LedgerAccountDetailView.vue、LedgerFinanceCalendarView.vue：Ledger 页面级入口。
- server/migrations/ 中 0013_*–0029_*、0035_*、0052_*–0056_* 和 0059_*：Ledger SQLite schema 演进；0030_*–0034_* 与 0057_*–0058_* 属于其他模块。

## 2. Domain Model

核心实体是 LedgerSettings、LedgerAccount、LedgerCategory 和 LedgerTransaction。

~~~text
Account nature:  asset | liability
Category kind:   income | expense
Transaction:     income | expense | transfer | adjustment
Transfer kind:   general | repayment | withdrawal
Fee mode:        extra | deducted
System key:      interest | fee
~~~

金额在跨运行时协议和数据库中都使用安全整数 minor units；显示层根据 currency exponent 转换为小数金额。Account 保存期初余额和期初日期，current balance 由有效交易投影得到。Category 的身份是 kind 加 trim/lowercase 后的 normalized name。

Transfer 的 amountMinor 表示实际 transfer principal：`general` 和 `repayment` 直接表示转账 / 还款本金；withdrawal 在 `extra` 下表示提现请求金额，在 `deducted` 下表示扣除手续费后的到账金额。feeMinor 是独立的 companion Expense 金额；它在写入时由 transfer kind 决定系统分类。

### 收入构成

独立收入的 `amountMinor` 始终为实际到账。带扣减的表单同时发送 `grossAmountMinor` 和按显示顺序排列的 `deductions`（交易内唯一的稳定 ID、名称、正整数金额）。服务端计算净额并校验请求中的到账金额，拒绝零到账、负值和不安全整数。PATCH 省略构成时保留原明细，显式提交应发金额和空数组可清空。

v85 将明细保存到同一交易行的可空 `income_deductions_json`，空明细存 NULL。应发金额由到账金额加明细合计还原。明细随父交易原子变更、删除和恢复，不关联支出分类，不生成伴随交易。分析 JSON 导出保留明细，实例迁移随 SQLite 快照恢复。旧数据不自动转换。

## 3. Natural Balance Model

server/ledger/balance.ts 的 transactionEffectForAccount 是 TypeScript/domain 层的 natural-balance authority。repository 为账户位置余额查询维护等价的 SQL effect projection；两者必须保持相同的账务语义。不能用“转出账户减、转入账户加”概括所有账户：

- 资产：收入和转入增加自然余额；支出和转出减少自然余额。
- 负债：支出和转出增加债务自然余额；收入和转入减少债务自然余额。

因此资产 → 负债的 repayment 会同时得到资产减少和负债减少。还款本金不会进入 Expense；若有利息，利息 Expense 另行作用于转出资产账户。删除的交易效果为零，调整记录的 amountMinor 必须等于目标余额减计算余额。

创建和编辑组合转账时，用最终请求金额校验还款实际扣款、额外付费提现总扣款或内扣提现到账额。会改变余额的交易变更在原 SQLite 写入事务内验证账户余额。整组写入完成后，每个受影响账户仅流式读取一次有效交易，并复用 `deriveCurrentBalance()`。有效交易的影响以精确整数累加，净额及加入期初后的余额都必须在安全整数范围内，判定与读取顺序无关。超限会回滚本次变更，删除批次、统计排除记录、AI revision 及本次创建的幂等记录也随事务回滚。此校验不重算全部历史截止点或跨账户统计汇总，极端金额仍可能使这些投影独立报告溢出。

## 4. Transfer Semantics

服务端 assertTransferKindAccounts 是最终校验，前端只负责根据子类型收窄选择项：

- general：允许合法的账户组合，表示普通资金移动。
- repayment：只允许 asset → liability。
- withdrawal：只允许 asset → asset。

账户必须不同、属于同一基础货币且处于可用状态。普通 transfer 不产生收支；服务器拒绝 general 携带 fee。repayment 不接受 feeMode。新建 withdrawal 的当前表单默认使用 `deducted`；对已持久化的 legacy withdrawal，如果已有 fee 且缺少 feeMode，则按 `extra` 解释。已有 withdrawal 没有 fee 且缺少 feeMode 时，编辑表单在首次增加手续费时仍默认 `deducted`。

## 5. Composite Transactions

还款和提现在账务层是多条 atomic rows，在产品层是一次操作。存在附加金额时，服务端在同一个写事务中创建 parent Transfer 和 companion Expense，并用同一个 groupId 绑定：

~~~text
repayment  = transfer(principal) + optional expense(interest)
withdrawal = transfer(requested amount, adjusted by feeMode) + optional expense(fee)
~~~

利息、手续费从不直接加进 transfer.amountMinor。group 的编辑会校验并同步更新 companion row；group 的删除会把仍有效的相关 rows 一起 soft-delete。

正 repayment fee 作为 companion Expense 计入利息支出；负 repayment fee（优惠 / 抵扣）保存为 companion Income row，以正确恢复转出账户余额。统计投影、分类分析与分析导出会将该 group Income 解释为负支出，而不是普通收入；因此它抵扣利息，但不会增加收入指标。负 fee 只允许用于 repayment。

## 6. Interest / Fee

系统分类是 expense kind 的受保护 Category：

- systemKey interest 对应“利息”，由 repayment 的 feeMinor 使用。
- systemKey fee 对应“手续费”，由 withdrawal 的 feeMinor 使用。

服务端通过 systemKey 查找，而不是通过可变的中文名称查找。系统分类不能重命名、改 kind、归档或删除；普通分类仍按 kind 加 normalized name 保持唯一。

## 7. feeMode

提现的 feeMode 只影响 transfer row 的金额与两个账户的效果：

| 模式 | transfer.amountMinor | 转出资产 | 转入资产 | Expense |
| --- | ---: | ---: | ---: | ---: |
| extra | 请求金额 | 请求金额 + 手续费 | 请求金额 | 手续费 |
| deducted | 请求金额 - 手续费 | 请求金额 | 请求金额 - 手续费 | 手续费 |

deducted 必须保证扣费后 transfer 金额仍为正数。读取时 bundle.totalMinor 为 transfer.amountMinor 加 chargeMinor：`extra` 下表示实际总扣款，`deducted` 下还原为提现请求金额。

## 8. Read Projection / Bundle

LedgerTransferBundleSummary 提供 chargeMinor 和 totalMinor，只属于读取投影，不改变原子交易的 amountMinor。交易表格和详情可以把 parent Transfer 渲染成一行完整业务；账户余额仍逐行通过 balance engine 计算。对 repayment，目标负债只受本金 Transfer 影响；对 withdrawal，目标资产只受 transfer 金额影响。

分类金额仍是类别在当前筛选范围内的净额。Dashboard 占比仅以正值分类净额之和为分母，正值分类显示百分比和进度条；零值与负值分类保留真实金额，但不显示普通占比或进度条，并使用占位区域维持行高。该展示规则不改变 `expenseMinor` 的净额。趋势图保留服务端 signed `expenseMinor`：负利息净额画在零轴下方，tooltip、流出和结余按 signed 值计算。

Overview 投影提供当前资产、负债、净资产、收支、账户、分类切片、四个固定期间、趋势和最近交易。固定期间按 Ledger 时区计算，过去日期可以作为 anchor；趋势是 anchor 所在月份及其前 11 个连续日历月。Overview cashflow、四个 period summary 和 trend 都由同一套 cashflow 聚合 authority 输出 `incomeMinor`、`expenseMinor`、`repaymentMinor` 与 `balanceMinor`：`repaymentMinor` 只统计 repayment transfer principal，`expenseMinor` 继续统计普通 Expense 及利息 / 手续费 companion，`balanceMinor` 始终是 `incomeMinor - expenseMinor`，不减 repayment。Dashboard 在 presentation 层由这些字段计算流出和含还款的“结余”（`incomeMinor - expenseMinor - repaymentMinor`）。Transaction query summary 也在 repository 的同一筛选 SQL 上返回完整结果集的 `incomeMinor`、`expenseMinor` 和 `repaymentMinor`，不受分页影响。Dashboard 最近交易、Account Detail 最近交易和 Transactions View 的交易行都复用 `LedgerTransactionDetailSheet.vue`，页面只负责选中交易与刷新自己的 projection，不复制详情或 grouped transaction 逻辑。current snapshot 与期间收支是不同语义，系统没有把历史期间伪装成历史资产负债表快照。

Finance Calendar is a Ledger view, not a Diary feature. `GET /api/ledger/finance-calendar?month=YYYY-MM&from=YYYY-MM-DD&to=YYYY-MM-DD` returns an owner-scoped, `no-store` projection from one deferred SQLite read snapshot. The client derives the exact 42 local dates from the shared calendar adapter and sends that inclusive range; the server reads active atomic transactions and exclusion sidecars with bounded range queries and groups them by Ledger-local date. The response contains a daily entry for each visible date, while monthly totals are accumulated only from dates in `month`. Income, expense and repayment principal follow the same semantics as Dashboard projections; ordinary transfers, withdrawal principal and adjustments do not contribute. Deleted and excluded statistical rows are omitted according to existing Ledger rules. No schema or persistence changes are involved.

The Finance Calendar reuses the presentation-only `SharedMonthCalendar.vue` with Diary. Ledger provides financial labels and markers; the generic calendar owns no workspace data. The calendar surface shows daily inflow and outflow for all 42 visible dates without a month-summary block; adjacent-month amounts are visually muted, and amounts smaller than one major currency unit are omitted from cells only. Monthly totals remain scoped to the selected month and are presented by Ledger Dashboard. A selected day opens its three server-projected totals and a logical transaction list; selecting a row hands off to the existing transaction detail sheet and lifecycle. Day rows are queried only on demand in the Ledger timezone. The selected month is retained in memory while switching Ledger views and is cleared with loaded projection data when the view unmounts or the owner changes.

## 9. Grouped Transaction Visibility

还款 / 提现 group 在数据库中保留真实的 atomic accounting rows：parent Transfer 与可选 companion Income / Expense 共享 `groupId`。普通交易记录页按 logical transaction 展示，隐藏 companion row，并将 parent 显示为一笔组合交易；因此列表 `total` 是可见业务交易数，不是数据库原子行数。搜索命中 parent 或 companion 的有效字段 / 金额时，普通列表返回 parent 一次，不重复展示 companion。

按 `groupId` 的内部查询会显式返回 group 内的原子行，供组合投影、内部检查和需要原始账务事实的调用使用。`includeDeleted` 也是内部完整性读取选项，不改变普通页面的 grouped presentation。`/analysis-export` 保留原始 atomic rows、groupId 与 exclusion state，由消费方按账务规则重建结果，不导出 UI 的合并展示金额。

搜索决定哪个 logical transaction 可见；它不直接决定每条原子行是否贡献汇总。普通交易列表的账户筛选按组合交易整体匹配：任一转账端账户命中 parent 时，相关利息 / 手续费（含负值优惠）也纳入该筛选的支出汇总，即使其原子记录登记在另一端账户。列表 summary 仍逐原子行应用显式 type、category、date、group 与 statistics-exclusion 条件；本金只计入还款，不计入支出。显式 groupId 或 includeDeleted=true 的原子查询仍按原子账户筛选。`total`、收入、支出、还款和 exclusion count 均是完整筛选集的结果，不受排序或分页影响；每个 atomic contribution 最多聚合一次。账户余额和账户 movement 始终按原子记录计算，不受搜索影响。

companion Expense 不作为独立业务对象编辑或删除。用户通过 parent Transfer 修改或删除 grouped operation 时，服务端在同一事务中维护整个 group；direct get、patch、delete companion 仍受保护。companion 的 category、历史 payee 等字段仍参与账务分类与 logical transaction 搜索。

companion Expense 的 payee 是写入 `ledger_transactions.payee`、并在交易发生时固定下来的 snapshot：withdrawal fee 使用 `${fromAccount.name}提现手续费`，repayment interest 使用 `${toAccount.name}还款利息`。账户改名不会修改已有 snapshot。普通的 note、location、amount、feeMinor 或 feeMode 修改也保留现有 payee；只有 transferKind、fromAccountId 或 toAccountId 真正改变交易 identity 时，才根据新的交易事实重新生成 snapshot。

## 6.1 Statistics Exclusion

“不计入统计”是持久化、可逆的 analytics sidecar，不是 `LedgerTransaction` 的财务字段。`ledger_transaction_statistics_exclusions` 以 `transaction_id` 关联交易；存在 row 表示排除，不存在表示计入。它不修改 amount、类型、账户关系、时间、删除状态、version 或 updatedAt，且通过外键随交易物理删除级联清理。

只有 `income`、`expense` 和 `transfer + repayment` 原子行允许设置 exclusion。普通 transfer、withdrawal、Adjustment 原本就不进入 income / expense / repayment 指标，因此服务端拒绝对它们设置 exclusion。还款 parent 与正利息 / 负利息 companion 分别保存 exclusion sidecar；排除状态不在 group 内传播。服务端 API 可独立设置 eligible companion 的状态；但它不是普通列表中的独立交易行。查询 rows、search、total、pagination、账户余额、账户 movement、running balance 和 account trend 不受 exclusion 影响；transaction summary、cashflow、category breakdown、period summary、12 个月 trend 和 `/trend` 会从匹配全集中逐 atomic row 排除 eligible sidecar rows。

可见 eligible row 的详情 sheet 和 Transactions 页面右键、Shift+F10 或 ContextMenu key 都提供“不计入统计 / 恢复计入统计”入口。排除记录仍显示在 transaction rows 中，并通过 muted / 灰化 row presentation 表达状态，不额外在 row 内显示状态文字。footer 的 `statisticsExcludedCount` 统计当前筛选集中可见的 eligible business rows；隐藏的 grouped companion 不单独增加该显示计数，但它自己的 exclusion 仍会影响对应 analytics contribution。计数显示在列表 footer 左侧，与 total 并列，例如“共 145 条 · 已排除 1 笔”；顶部 financial summary 只展示收入、支出和还款。排除记录仍可搜索、分页和打开详情。PUT/DELETE set-state endpoint 天然幂等，成功后前端从服务端刷新 projection。

## 10. Transaction Query & Pagination

transaction query 支持 type、accountId、categoryId、groupId、from、to、search、includeDeleted、limit、cursor 和 offset。cursor 是按 occurredAt、createdAt、id 排序的 keyset cursor；offset 供页码式读取使用，两者不能同时提供。服务端默认 limit 为 50，最大为 200。全局交易列表的 page summary 由同一组筛选条件在 repository 中聚合完整结果，包含 total、incomeMinor、expenseMinor 和 repaymentMinor；repaymentMinor 只统计 transfer + repayment 的本金。

交易记录页当前使用服务端 offset 分页，UI 页大小为 5、10、25、50、100；桌面默认 25 条，手机默认 10 条。repository 会多取一行判断 nextCursor。普通页面返回未删除的 logical transactions，并隐藏 grouped companion；指定 `groupId` 或内部 `includeDeleted` 查询可读取原子 rows。

金额排序由服务端按交易行的有符号展示金额排序，并在完整筛选结果上完成后再分页。普通支出按负数排序；有 companion 的 Transfer 按 principal 加 signed companion charge 排序，与 `bundle.totalMinor` 一致；其它交易保持原展示金额语义，并以发生时间、创建时间和 ID 做确定性次级排序。presentation amount 仅用于查询，不写入原始交易。

search 在 repository / SQL 层完成，采用文本模糊、结构化类型展示语义和精确金额语义的 OR 关系：至少匹配持久化的 `location`、`payee`、`note`，并通过关联账户和分类匹配 `account.name`、`fromAccount.name`、`toAccount.name` 与分类名称；展示类型词汇映射为 `收入` → 未分组的 `income`、`支出` → `expense` 和表示负利息的 grouped companion `income`、`还款` → `transfer + repayment`、`提现` → `transfer + withdrawal`、`转账` → `transfer + general`、`余额调整` → `adjustment`。金额按当前 Ledger `baseCurrency` 通过 `parseDecimalToMinor()` 解析后，按 minor-unit magnitude 精确匹配，例如 CNY 的 `38`、`38.00`、`+38`、`-38` 都匹配 magnitude `3800`，包括 signed Adjustment；grouped Transfer 还匹配本金、companion charge 和 signed 展示总额。匹配逻辑定位完整 logical transaction，普通列表只返回 parent 一次；summary 则对该 group 中满足显式筛选与 exclusion 规则的原子贡献聚合一次。指定 `groupId` 或 `includeDeleted=true` 时，列表与汇总使用相同的原子行搜索条件，汇总不扩展到组内其他行。这不是 `CAST(amount_minor AS TEXT) LIKE` 或 substring search。因此搜索“微信”可以命中“微信零钱 → 招商银行储蓄卡” transfer，也可以通过 companion 的 persisted payee 命中该组合交易；搜索“招商”可以命中该 transfer。`queryTransactions()` 与 `summarizeTransactions()` 共用筛选语义，summary 来自完整结果而不受排序及分页影响。

## 11. Lifecycle

- Settings 首次创建时同时生成默认 Category；第一个账户创建后 hasCreatedAccount 单调变为 true，base currency 和 timezone 锁定。
- Account 创建校验 type/nature 配对和 currency；有历史后 type、nature、opening balance、opening date 不可改。账户的 UI lifecycle 与 backend domain safety rule 分开定义：

### Account UI lifecycle

Account Detail 的当前 UI 操作是：

~~~text
Active Account
├─ Edit
└─ Archive（currentBalanceMinor === 0）

Archived Account
├─ Restore
└─ Delete（仅 hasHistory === false）
~~~

- Active account 可以编辑和归档，但不直接提供物理删除入口。要从 UI 删除账户，流程是 `Active → Archive → Archived → Delete`。因此无历史但余额非 0 的 active account 需要先编辑期初余额为 0，再归档，最后删除。
- Archived account 的 Account Detail 不显示 Edit；需要先 Restore 才能继续使用编辑入口。服务端仍保留 archived account 的有限非财务字段 patch whitelist，但这不是当前详情页的编辑流程。
- Archive 要求 `currentBalanceMinor === 0`。Archive 是可逆状态变更，不删除 Account，不删除 Transaction；历史记录继续保留，归档账户不能用于新的财务操作，之后可以 Restore。
- UI 中的删除按钮文案是“删除账户”，但它执行的是不可逆的 physical / permanent delete，不是 Archive，也不是回收站。确认弹窗会明确说明操作无法撤销；Account lifecycle 没有 recycle bin。

### 账户详情的状态与生命周期

- `LedgerAccountDetailView` 持有路由账户、账户/历史标志、账户变动汇总、趋势请求/范围和数据，以及编辑与交易详情 Sheet。完整加载并行请求交易历史和余额趋势；编辑、删除及恢复后的刷新由页面协调。交易行布局、滚动与错误提示也留在页面。
- `useAccountTransactionHistory` 只持有当前详情的已加载行、服务端历史余额映射、Cursor、展开范围及请求代次。初次读取 5 条，后续每次请求 10 条；完整刷新按当前展开数量重新读取，单次最多 200 条。它不读取 Store 的最近一次响应缓存，不排序或重算余额；历史余额来自 `transactionBalances`，缺项仍显示 `—`。
- `useAccountBalanceChart` 只消费服务端趋势点和账户展示所需字段，使用页面提供的绘图区 refs，持有 ECharts 实例、动画、ResizeObserver/窗口监听及销毁。新趋势数据按原策略重建图表，主题刷新只应用 Option；单独追加交易不请求或重建趋势图。渲染空值、坐标轴与 tooltip 仍遵循原规则。
- 账户当前余额及变动汇总、每笔交易后余额、趋势点的权威仍分别来自 Ledger 服务端的账户交易与余额趋势投影。新增模块不拥有领域计算，不互相访问状态。

### Account domain safety rule

物理删除最终由服务端根据账户是否存在任何持久化交易引用决定：

~~~text
repository.hasAccountHistory(accountId) === false
→ 允许物理删除

repository.hasAccountHistory(accountId) === true
→ 必须保留 Account identity
→ DELETE 返回 409 ledger-account-has-history
~~~

历史引用包括 income / expense / adjustment 的 `accountId`，以及 transfer 的 `fromAccountId` / `toAccountId`；soft-deleted transaction 也算历史。服务端的 `hasHistory` 是 `repository.hasAccountHistory(accountId)` 的 authoritative projection，不受最近流水分页、`includeDeleted` 默认值或当前页面是否显示交易影响。backend DELETE 不要求 `archivedAt !== null`；“先归档后删除”是 UI workflow，不是 backend 仅允许 archived account 删除的领域规则。

如果账户已有历史，仍只能修改当前 backend 允许的资料字段，不能修改 type、nature、opening balance 或 opening date 等 financial interpretation fields。

### Lifecycle consistency

如果 Account Detail 初始显示无历史，但另一个页面或标签页随后创建了新的交易，删除请求会由 backend 拒绝并返回 `ledger-account-has-history`。Account Detail 随后重新读取 authoritative state，将 `hasHistory` 更新为 true 并隐藏删除入口；UI 不通过本地猜测覆盖服务端 projection。

- Category 可创建、改名、换图标、移入回收站、恢复或永久删除；已有交易记录的分类不能移入回收站或永久删除，所有内置默认分类受保护。当前设置 UI 将无历史分类的删除操作放入回收站，并在回收站提供恢复和永久删除入口；服务端负责最终历史记录校验。旧版本误归档且已有历史的分类会在迁移时恢复。
- Income、Expense、Transfer 可创建和 PATCH。Adjustment 只能通过 account adjust endpoint 产生。Transaction 先软删除，组合交易按有效成员原子删除。

### Transaction recovery

账本设置中的交易回收站通过 `GET /transactions/recycle-bin` 分页读取。软删除在同一写入事务内保存删除批次、根交易 ID、成员 ID 及删除后的成员版本。`POST /transactions/:id/restore` 和 `DELETE /transactions/:id/permanent` 使用批次 ID 与根交易版本校验请求，再检查全部批次成员。恢复重新激活批次成员并保留统计排除状态，需要先恢复涉及的归档账户和分类。

0059 前软删除的数据没有可信恢复批次，迁移不会为它们推断恢复身份。服务端仅在确认不存在有效引用冲突时允许彻底删除历史组合或编辑产生的失效 companion。彻底删除仅作用于软删除行，在同一写入事务中清理交易、统计排除 sidecar、删除批次及成员。创建请求的幂等键与指纹继续保留，原成功快照被清除，同一请求重放返回 HTTP 410。

恢复窗口从服务端 `deletedAt` 起算 30 × 24 小时。到期即停止恢复，恢复后再次删除会取得新批次及新的删除时间。服务启动及之后每 24 小时清理过期记录，历史记录继续使用原有 `deletedAt`。旧组合交易在全部待删除成员均到期后一起清理。`DELETE /transactions/recycle-bin` 使用同一清理规则处理整个回收站，包括历史记录，返回成功数量及逐条失败原因。清理在逐笔写入事务中复核记录状态、版本与组合成员。单笔失败不影响其他记录，失败数据供后续重试。

`hasAccountHistory()` 与 `hasCategoryHistory()` 仍检查所有持久化交易引用。有效或已软删除的余额调整继续保护账户历史。彻底删除已经退出账务计算的行不会改变余额、收支统计或资产趋势。
- PATCH、archive、restore、delete 使用 expectedVersion 做乐观并发控制。

## 12. Idempotency / Recovery

交易详情的“再记一笔”使用一次性前端 prefill 打开原有新建表单。转账组合使用详情同一次 group read 的有效 parent 和 companion：还款使用本金及带正负号的利息或优惠，额外支付手续费的提现使用 parent 金额，扣除手续费的提现以 parent 到账金额加手续费还原请求金额。预填充保留业务字段，失效账户及分类留空；时间按 Ledger 时区取当前时间。详情退场后才打开新建表单。保存沿用标准创建及待确认意图恢复流程，生成独立的交易 ID、组合 ID 和幂等键，统计排除状态及历史元数据不进入新建请求。

POST settings、accounts、categories 和 transactions 通过 operation scope、规范化请求指纹和 Idempotency-Key 保护。客户端把新建 intent 暂存于当前标签页 sessionStorage；结果不明确时进入 UNCERTAIN，必须用原 intent 和原 key 重试或确认，不能直接创建第二笔相同操作。服务端事务边界保证 parent 与 companion 一起提交或回滚。

## 13. Routes

页面 canonical routes 是 /ledger、/ledger/transactions、/ledger/accounts 和 /ledger/accounts/:id。旧 /bills、/bills/transactions 只在 router 层重定向到相应 Ledger 页面。

API 以 /api/ledger 为前缀，包含 settings、accounts、categories、transactions、overview、trend 和 `GET /analysis-export`；账户还提供 /:id/transactions、/:id/balance-trend、/:id/adjust、archive 和 restore。交易还提供 `PUT/DELETE /transactions/:id/statistics-exclusion`，用于设置或恢复 analytics sidecar，不要求 Idempotency-Key 或 expectedVersion。`/analysis-export` 在单个 SQLite deferred read transaction 中读取 settings、全部账户、分类、有效交易和统计排除状态，并由这些原子交易重建与同一快照一致的账户余额。它返回现有 v1 JSON contract，保留归档账户、原始 group rows 和 exclusion 标记，不包含删除交易、bundle 展示总额或银行卡号，也不依赖 AI 配置、模型请求或缓存。账户详情的最近流水、服务端计算的逐笔余额、余额趋势和 `hasHistory` 由服务端 projection 提供。`hasHistory` 直接来自 `repository.hasAccountHistory(accountId)`，表示持久化交易表中是否曾经有任何交易引用该账户，包括 soft-deleted transaction；它不受最近流水分页、`includeDeleted` 默认值或当前页面是否为空影响。Ledger route 统一使用 no-store，并继承服务端 owner-auth 边界。

Ledger Exchange v1 provides an owner-only, read-only `GET /api/ledger/exchange-export` snapshot and a separate validated change-set workflow (preview, independent complete-instance backup verification, transactional Apply and exact idempotent replay). The Import / Export workspace is embedded in Settings → Ledger. The existing analysis export is a distinct read-only format, not an import proposal or backup. See [Ledger Exchange v1](ledger-exchange.md) for the protocol, baseline and financial invariants, and recovery contract.

### 历史资产趋势

单账户余额趋势在每个采样点按 Ledger 本地日期判断账户是否已到期初日期。期初日期之前返回 `balanceMinor: null`，真实零余额返回 `0`。历史点取本地日末，今天取请求捕获时刻，包含当时已生效的交易。当前账户余额采用已有的全量有效交易口径，允许与趋势在处理未来期初或未来交易时不同。余额趋势 API 的路径和范围不变，7、30、90、365 天均逐日返回余额点，避免漏掉两次采样之间已经发生并结清的资金变化。图表仅限制横轴标签数量，JSON v1 分析导出不受影响。

Owner-only `GET /api/ledger/wealth-trend?months=12&anchorDate=YYYY-MM-DD` 复用趋势参数校验和 Ledger 时区。响应包含币种、精度、时区、实际 anchor 与连续月份的数据点。每点包含 `month`、含该毫秒的 `asOf`、`isPartial`、`hasData` 及三项 minor-unit 金额。已结束月份截止到下月开始前一毫秒，当前月截止到请求捕获的时刻，历史月中 anchor 截止到该 Ledger 本地日结束。账户在 Ledger 期初日期进入投影。尚无任何账户的月份返回 `hasData: false` 及三个 `null`，有账户的真实零余额则返回整数零。

投影在单个 SQLite deferred read snapshot 中获取设置与全部账户，按发生时间、创建时间和 ID 流式读取最终截止点之前的有效原子交易，每笔最多应用到两个账户。窗口前的交易建立历史起始余额，同一批累计值用于各月截止点，之后按账户性质聚合并计算资产减负债。计算复用 `transactionEffectForAccount()` 与安全整数运算，包含已归档账户和不计入统计的交易。已删除交易不参与计算。历史趋势依据当前有效账务事实重建，补记、修改或删除历史交易会改变相关月份。现有总览余额计入所有有效交易和账户期初余额，在存在未来交易或未来期初时可与当前月趋势不同。

Dashboard 在切换到资产趋势后才请求此投影，两种趋势共享年份。AI 的 `wealth` 查询复用同一计算核心，从本轮快照提供有序原子交易。Dashboard 继续从 SQLite 流式读取。现有 `/overview`、`/trend` 和 analysis export v1 契约沿用原定义。

## 14. Schema Evolution

收入扣减从 SQLite v85 起支持。v86 的地点移除已撤回，升级时跳过该历史迁移；v87 将 v85 和已执行 v86 的实例收敛至同一结构并恢复以后交易的地点字段。v85 原有地点保持独立存储；已在 v86 迁入备注的地点原样保留，不猜测历史备注来源、不批量回填。早期 Ledger 相关迁移如下（0057–0058 属于 Diary）：

~~~text
0013_ledger_foundation
0014_ledger_account_icon
0015_ledger_account_icon_preferences
0016_ledger_account_card_number
0017_seed_demo_card_numbers
0018_ledger_category_icon
0019_ledger_transaction_location
0020_ledger_transfer_kind
0021_ledger_transaction_groups
0022_ledger_system_categories
0023_ledger_system_category_icons
0024_ledger_default_categories
0025_ledger_recycle_bin_semantics
0026_ledger_account_icon_recycle_bin
0027_ledger_default_category_catalog
0028_ledger_transfer_payee
0029_ledger_companion_payees
0030_asset_foundation
0031_board_foundation
0032_board_last_opened_at
0033_board_folders
0034_board_materials
0035_ledger_transaction_statistics_exclusions
0052_ledger_repayment_rebate_groups
0053_ledger_ai_revision
0054_ai_finance_memory
0055_ai_finance_memory_revision
0056_ai_finance_custom_skills
0059_ledger_transaction_recovery
~~~

`0029_ledger_companion_payees` 回填历史 repayment / withdrawal companion Expense 的 payee。它只处理明确的 legacy representation（空 payee，以及 repayment 中只保存 destination name 的旧格式），不覆盖已经存在的历史 snapshot；只有实际被修改的 row 才递增 version。

0030–0034 和 0057–0058 属于其他模块。0052 引入 repayment rebate group；0053 建立 AI Ledger Revision 日志；0054–0056 分别增加财务 Memory、Memory revision 与自定义 Skills。0059 建立交易删除批次及成员表，并为回收站分页与幂等键查询建立索引，不改写旧交易。

后续 schema 变更必须新增迁移，不应回写已执行文件；领域字段仍需同步 shared protocol、repository、service、projection 和测试。

## 15. Core Invariants

- 所有金额计算使用 minor units 和 checked safe-integer arithmetic。
- transaction records 是 source of truth，余额与概览数字是可重建 projections。
- Transfer principal 不属于 income 或 expense；repayment principal 不会污染支出。
- interest 和 fee 是 Expense，且分别绑定受保护 system category。
- grouped companion payee 是持久化的 transaction-time snapshot；projection 和 UI 不创造数据库中不存在的 companion business label。
- 普通 transaction list 将 grouped Transfer 作为一笔 logical transaction 展示并隐藏 companion；按 groupId 的内部查询与 analysis export 保留原子交易事实。
- composite group 的写入、修改和删除保持原子性。
- search 同时覆盖持久化 transaction fields、结构化账户/分类关系、presentation type vocabulary 和按 baseCurrency 解析的精确金额语义；命中 grouped member 后显示完整 parent，并按原子筛选规则计算汇总。
- Statistics Exclusion 是独立 sidecar：rows / pagination / accounting truth 与 analytics inclusion 分离；parent repayment 与 companion Expense 可独立排除，且 exclusion 不递增 transaction version 或 updatedAt。
- 服务端拥有账户性质、transfer kind、货币、时间和生命周期校验。
- Entity mutation 遵循 expectedVersion；create 遵循幂等重放。

## 16. Known Boundaries

- Transfer、repayment 和 withdrawal 的 payee 可以真实持久化到 transaction record。表格标题优先为真实 payee，留空则按 transferKind 展示类型名称；当前 from/to 账户关系仅生成账户流向。
- /bills 是已确认的兼容路径，不是当前 Ledger product surface。

## 17. Tests

服务端 Ledger 测试覆盖 migration/API/auth/concurrency，以及 balance.test.ts、validation.test.ts、service.test.ts、projections.test.ts、idempotency.test.ts、time.test.ts 和 money.test.ts。客户端测试覆盖 API、store/recovery、时间与金额、初始化、Dashboard/period navigation、transaction sheet、transactions view、accounts view 和 account detail；相关测试位于 src/**/__tests__/ 和 src/views/__tests__/。

## AI 只读上下文

已登录的实例所有者在账本工作区发送消息时，服务端才同步 AI 上下文。每个服务进程为自己的 SQLite 连接维护一个按所有者隔离的内存基线，包含所有有效交易、归档账户和分类、统计排除标记以及账本设置。重启、退出登录、所有者变化、遇到 Revision 缺口或读取失败都会使旧基线失效。每个进程独立从同一份 SQLite 日志追赶，不依赖跨进程缓存消息。

迁移 0053 通过 SQLite 触发器记录影响分析的实体 ID 和 Revision，保留最近 16,384 条变更。日志与账本写入处于同一事务，统计排除 sidecar 和组合交易也适用。第一次在一致性读事务内读取完整状态；后续比较 Revision，并以 256 条为一页读取日志。对同一实体合并变更后，按 ID 读取它在该 Revision 下的最终状态。软删除或实体已不存在时，从基线移除该记录。出现缺口时，在同一读视图内重建基线。

每轮分析固定在发送时同步到的 Revision。关键词搜索在快照内检索完整有效交易，分页只限制明细传输，统计口径沿用 Ledger 投影。组合交易以父记录展示，利息、抵扣和手续费作为组内信息，资金流按实际扣款和到账金额分别给出。账户总览用 Balance Engine 计算全部账户的自然余额，与 Dashboard 一样纳入有效的未来日期交易，`asOf` 表示捕获时间。历史财富趋势按 Ledger 时区回放到每个截止点，今天的点以请求时间为上限。参见 [Finance Agent 查询协议](./ai.md#finance-agent-data-access)。

工具结果只在本轮模型请求中使用，聊天记录保存用户消息、模型回答和活动元数据。AI 财务使用按所有者隔离的固定会话，自动压缩已完成的较早对话。当前财务事实以本轮账本工具结果为准。`/clear` 在同一事务中删除固定会话的消息并重置摘要和 checkpoint。

### AI 记账草稿

`POST /api/ledger/bookkeeping` 只生成单笔草稿，不写交易、不建账户或分类，也不保存识别文本。服务端只向默认 AI Profile 发送本次描述、Ledger 币种/时区/日期，以及可用账户与分类的最小候选字段；不发送余额、历史记录或分析上下文。Provider 只调用一次，无工具、会话或自动重试。响应经过严格校验，金额表达式使用与交易表单相同的 minor-unit 计算；无效或不唯一的字段留给用户。输入和草稿保留在当前交互中，离开页面或关闭时取消尚未完成的识别。

识别结果带入现有交易表单，普通记账入口保留；只有用户保存才进入既有 Ledger 请求及幂等恢复流程。余额调整复用账户调整接口、账户当前余额冲突检查和同一标签页的提交恢复机制。Ledger 顶部原有 AI 图标是记账唯一入口。当前子页沿用自身交易表单和草稿交接，不跳转财务概览；无有效账户、交易或恢复流程占用时不可开启。旧 Finance Agent 处于 Frozen 状态，入口与后端边界见 [AI 架构](./ai.md#finance-agent-data-access)。语音输入通过同一弹窗录音、转写，将可编辑文字追加到原有输入框。只有用户点击识别才调用相同的草稿接口，再由用户确认是否保存；不修改交易类型规则或表单。

语音使用浏览器安全上下文和 MediaRecorder，录制最长 30 秒，兼容容器优先直接上传，部分浏览器的 Opus 录音可在内存中解码为 16 kHz 单声道 PCM WAV，不改文件名伪装格式。`POST /api/ledger/bookkeeping/transcribe` 只接收音频，不访问账本业务数据；关闭弹窗、切换 Workspace 或退出页面时取消本轮并释放麦克风。详见 [Ledger voice input](./ai.md#ledger-voice-input)。
