# Ledger UI Language

> [!IMPORTANT]
> 这是当前 Ledger 的可复用 UI 语言。规则来自已提交的 Ledger 组件、页面和近期交互调整；它不是旧 PRD 的视觉草案，也不把偶然 CSS 当成规范。

## 1. Design Direction

Ledger 采用 compact、calm、personal finance 和 high information density 的方向，不做厚重的 admin-console。白/浅灰 surface、紫色 primary accent、柔和边框、轻阴影和足够留白共同构成基础层。内容优先，装饰只用于建立层级和状态。

## 2. Semantic Colors

Ledger 使用四种核心业务色；颜色表达指标或交易类型，金额符号继续表达方向：

| 颜色 | 业务语义 | 语义变量 |
| --- | --- | --- |
| 蓝色 | 总资产、当前余额、结余、普通转账、提现 | `--ledger-balance`、`--ledger-transfer` |
| 绿色 | 收入、资金流入、减少负债、净资产 | `--ledger-income` |
| 红色 | 支出、资金流出、新增负债、总负债 | `--ledger-expense`、`--ledger-liability` |
| 紫色 | 还款、本月净变动 | `--ledger-repayment`、`--ledger-net-movement` |

语义变量保持独立：`--ledger-balance` 与 `--ledger-transfer` 共享蓝色色值，`--ledger-net-movement` 与 `--ledger-repayment` 共享紫色色值，`--ledger-liability` 与 `--ledger-expense` 共享红色色值。净变动始终为紫色，通过正负号表达变化方向，不随正负切换颜色。黄色仅用于警告、风险等特殊状态，不用于常规财务指标。

普通转账和提现使用蓝色类型标记及蓝色金额；还款使用紫色类型标记及紫色金额。此规则在总览最近交易、交易记录桌面和移动布局、账户详情最近交易、交易详情 Sheet、财务日历当日交易详情中保持一致。余额调整使用中性色。同一笔还款在两个账户中的方向符号可以不同，但仍使用同一种紫色。

## 3. Action Button Size

Ledger 的普通 action NButton 统一使用 size="small"，形成约 32px 的 compact rhythm。适用范围包括返回概览、新增账户、记一笔、保存、取消、编辑、删除、恢复、重试、重新加载和清除筛选。

这条规则只约束 action button，不要求 Input、Select、DatePicker 或 Loading 也使用 small；表单控件可根据信息密度使用 medium。icon-only close button 可以保留独立的方形几何，但仍使用小尺寸和明确 aria-label。

交易弹窗普通按钮沿用创建表单的 7px 圆角、.78rem 字号和 650 字重。日期时间弹窗的确认和取消使用 small，手机端保持至少 44px 的触摸高度。

按钮语义保持简单：primary 用于主要提交或创建，基础/secondary 用于取消、编辑和次要动作，danger 只用于删除或归档等破坏性操作。不要在同一组操作中混用 default、medium、large 的 action 高度。

## 4. Forms

桌面表单优先采用两列布局：金额等核心字段占满宽度，账户/分类、转出/转入账户并列；收入和支出时间/地点并列，转账时间/类型并列，交易对象与备注按需占满宽度。label 紧凑但清晰，必填和可选状态直观可见。移动端保留基础交易的双列字段，特殊费用字段可换行；交易 sheet 是表单间距、按钮和焦点行为的 reference。

Ledger 日期选择器只显示日历图标，保留 date、week、month、year 等调用方指定的格式。输入框允许手动编辑和清空，不为清除按钮预留空间。

## 5. Transaction Type Hierarchy

一级交易类型始终是支出、收入、转账。普通转账、还款和提现只属于 Transfer 的二级业务子类型，不能升级为顶层 tab 或独立的 Transaction type。

交易记录类型 badge 保留轻量方向箭头：收入向上、支出向下、转账向右、还款向右下。“全部”使用上下箭头符号表示混合方向。

## 6. Account Select

账户选择器使用 icon-rich renderer：

- 已选值显示图标和账户名称，不持续显示余额。
- 下拉项显示图标、账户名称和右对齐余额。
- 资产账户与负债账户用 group header 分组。
- 名称过长使用 ellipsis；余额 nowrap 并形成统一的右侧数值列。
- builtin、银行和 custom icon 使用相同尺寸盒子垂直对齐。

交易筛选卡的紧凑布局可能已经在卡片左侧提供固定账户图标，因此可以隐藏已选值中的重复图标；下拉项仍必须使用同一套 icon、名称和余额 renderer。新账户选择器不得重新引入另一套文本选项。

## 7. Category Select

分类选择器的已选值和下拉项都使用图标加分类名称，不显示额外 description 或余额。收入、支出分类必须保持 kind 语义；系统分类图标也沿用同一尺寸和颜色处理。筛选卡如果已有固定前缀图标，可隐藏重复的 collapsed icon，但不能改变下拉项样式。

## 8. Transaction Table

Transactions workspace 使用 data table + pagination，而不是 timeline 或 infinite scrolling。主要列保持交易、类型、分类、账户、备注、时间和金额。桌面表格用固定高度区域承载滚动数据和固定表头，分页区独立固定在底部；当前控件通过 NDataTable 的 max-height 约束数据区。

表格不使用 vertical gridline；用轻量 horizontal separation、留白和 hover/selected surface 建立行层级。金额列右对齐，颜色按交易类型；时间显示 Ledger 时区下的完整年份、日期和时间。

全局交易以本金加带符号的费用或优惠展示组合金额。账户详情中，转出方展示实际扣款，转入方展示实际到账。负债账户中的正号表示资金转入，负债自然余额仍按本金减少。组合记录只占一行，流水余额使用服务端计算的组合完成后余额。查询原子记录时，本金和费用作为独立行展示。

常规只读金额使用币种自身精度，移除小数部分末尾无意义的零；小数全部为零时也移除小数点，不额外舍入或截断有效小数。静态金额与动画结束后的金额保持一致。例如 `¥1,200.00` 显示为 `¥1,200`，`¥1,200.50` 显示为 `¥1,200.5`，`¥1,200.01` 保持为 `¥1,200.01`。金额输入、计算、存储和导出继续遵循原有精度规范；财务日历及图表坐标轴等专用紧凑展示仍按各自规则处理。

账户详情的最近交易在宽栏使用表格，在窄栏使用双列列表。左列放摘要、类型、分类和日期，右列放完整金额及流水余额。手机端四个账户指标采用两列布局，大金额可以换行。

Ledger 的页面、独立列表、表格、弹窗、下拉菜单和设置区域始终隐藏滚动条。滚轮、触控板、触屏和键盘仍可滚动。表格保留固定表头和独立分页；弹窗内较长内容可以滚到操作按钮。

## 9. Transfer Badges

顶部筛选仍保持全部、收入、支出、转账四项。表格中可显示：

~~~text
→ 转账
↘ 还款
→ 提现
~~~

箭头保留方向提示但保持轻量；不要把“还款”或“提现”渲染成新的一级筛选体系。

## 10. Modal / Sheet

Ledger 弹窗保留操作上下文与当前操作标题。详情与编辑复用同一个容器、关闭按钮和焦点管理。桌面居中，窄屏使用底部弹窗。内容较长时在弹窗内部滚动，底部操作始终可以到达。

新建、详情及编辑使用同一套交易弹窗外壳，桌面最大宽度 620px，标题 1.35rem，玻璃模糊 22px。保留各自的字段和阅读间距。Dashboard、Accounts 和 Account Detail 的同级卡片标题使用 `1rem / 680 / -.01em` 和 `--text-h`；页面一级标题、内部小标题及弹窗标题沿用各自层级。

## 11. Empty / Loading / Error

- 初次加载使用明确的 loading/skeleton，不用演示数据填充主内容。
- 没有记录时使用 NEmpty，区分“暂无记录”和“当前筛选无结果”，并提供记第一笔或清除筛选动作。
- 请求失败使用就地错误提示和重试入口；保留用户可继续判断的上下文。
- 未确认的新建操作使用独立 recovery gate，不和普通空状态或普通 validation error 混淆。

## 12. Things To Avoid

- 不混用普通 action button 的尺寸和高度。
- 不把表格改回 activity timeline 或无限滚动。
- 不把还款/提现提升成一级 Transaction Type。
- 不在 collapsed account select 永久显示余额。
- 不让下拉余额贴着账户名；它必须右对齐。
- 不为 Ledger 引入 heavy admin-console chrome。
- 不把账户和分类的 icon-rich select 拆成多套 renderer。
- 不复制某个组件当前的偶然 CSS 作为新设计规则；先确认它是否属于共享语义或布局 invariant。
