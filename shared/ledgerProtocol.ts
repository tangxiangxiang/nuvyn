/**
 * Transport-safe Ledger contracts.
 *
 * Database rows use snake_case and nullable discriminator columns. These
 * camelCase DTOs are the shared public boundary for the future API and UI;
 * persistence/domain conversion belongs on the server.
 */

export type LedgerAccountType =
  | 'cash'
  | 'bank'
  | 'wallet'
  | 'credit_card'
  | 'loan'
  | 'other'

export type LedgerAccountNature = 'asset' | 'liability'
const generalAccountIcons = [
  { id: 'custom_builtin_savings_card', name: '储蓄卡', glyph: 'Pig' },
  { id: 'custom_builtin_debit_card', name: '借记卡', glyph: 'Id' },
  { id: 'custom_builtin_e_wallet', name: '电子钱包', glyph: 'DeviceMobile' },
  { id: 'custom_builtin_cash_red_packet', name: '现金红包', glyph: 'CashBanknote' },
  { id: 'custom_builtin_family_card', name: '亲情卡', glyph: 'Users' },
  { id: 'custom_builtin_gift_card', name: '礼品卡', glyph: 'Gift' },
  { id: 'custom_builtin_campus_card', name: '校园卡', glyph: 'School' },
] as const

const brandedAndSpecialAccountIcons = [
  { id: 'custom_builtin_boc', name: '中国银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_icbc', name: '工商银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_ccb', name: '建设银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_abc', name: '农业银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_cmb', name: '招商银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_bocom', name: '交通银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_psbc', name: '邮政银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_citic', name: '中信银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_ceb', name: '光大银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_cmbc', name: '民生银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_spdb', name: '浦发银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_cgb', name: '广发银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_pingan', name: '平安银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_cib', name: '兴业银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_hxb', name: '华夏银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_bank_of_beijing', name: '北京银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_bank_of_shanghai', name: '上海银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_bank_of_ningbo', name: '宁波银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_czbank', name: '浙商银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_hengfeng_bank', name: '恒丰银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_cbhb', name: '渤海银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_webank', name: '微众银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_mybank', name: '网商银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_bank_of_dongguan', name: '东莞银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_bank_of_guangzhou', name: '广州银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_huizhou_rcb', name: '惠州农商银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_dongguan_rcb', name: '东莞农商银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_guangzhou_rcb', name: '广州农商银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_shenzhen_rcb', name: '深圳农商银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_gdnanyue', name: '广东南粤银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_ghb', name: '广东华兴银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_hsbc', name: '汇丰银行', glyph: 'BuildingBank' },
  { id: 'custom_builtin_standard_chartered', name: '渣打银行', glyph: 'BuildingBank' },

  { id: 'custom_builtin_wechat_pay', name: '微信钱包', glyph: 'Wallet' },
  { id: 'custom_builtin_alipay', name: '支付宝', glyph: 'Wallet' },
  { id: 'custom_builtin_unionpay', name: '云闪付', glyph: 'CreditCard' },
  { id: 'custom_builtin_digital_cny', name: '数字人民币', glyph: 'Wallet' },
  { id: 'custom_builtin_huabei', name: '花呗', glyph: 'CreditCard' },
  { id: 'custom_builtin_jiebei', name: '借呗', glyph: 'CreditCard' },
  { id: 'custom_builtin_baitiao', name: '京东白条', glyph: 'CreditCard' },
  { id: 'custom_builtin_yuebao', name: '余额宝', glyph: 'Wallet' },
  { id: 'custom_builtin_tenpay', name: '财付通', glyph: 'Wallet' },
  { id: 'custom_builtin_paypal', name: 'PayPal', glyph: 'Wallet' },
  { id: 'custom_builtin_bestpay', name: '翼支付', glyph: 'Wallet' },
  { id: 'custom_builtin_jd_finance', name: '京东金融', glyph: 'Wallet' },
  { id: 'custom_builtin_duxiaoman', name: '度小满', glyph: 'Wallet' },

  { id: 'custom_builtin_jd', name: '京东', glyph: 'ShoppingCart' },
  { id: 'custom_builtin_taobao', name: '淘宝', glyph: 'ShoppingCart' },
  { id: 'custom_builtin_tmall', name: '天猫', glyph: 'ShoppingCart' },
  { id: 'custom_builtin_pinduoduo', name: '拼多多', glyph: 'ShoppingCart' },
  { id: 'custom_builtin_xianyu', name: '闲鱼', glyph: 'ShoppingCart' },
  { id: 'custom_builtin_suning', name: '苏宁', glyph: 'ShoppingCart' },
  { id: 'custom_builtin_vipshop', name: '唯品会', glyph: 'ShoppingCart' },
  { id: 'custom_builtin_meituan', name: '美团', glyph: 'ToolsKitchen2' },
  { id: 'custom_builtin_douyin', name: '抖音', glyph: 'DeviceMobile' },

  { id: 'custom_builtin_didi', name: '滴滴', glyph: 'Car' },
  { id: 'custom_builtin_railway_12306', name: '铁路12306', glyph: 'Train' },
  { id: 'custom_builtin_etc', name: 'ETC', glyph: 'RoadSign' },
  { id: 'custom_builtin_transit_card', name: '交通一卡通', glyph: 'Train' },

  { id: 'custom_builtin_securities', name: '股票', glyph: 'ChartLine' },
  { id: 'custom_builtin_fund', name: '基金', glyph: 'ChartPie' },
  { id: 'custom_builtin_wealth_management', name: '理财', glyph: 'ChartBar' },
  { id: 'custom_builtin_gold', name: '黄金', glyph: 'Diamond' },
  { id: 'custom_builtin_housing_fund', name: '公积金', glyph: 'BuildingCommunity' },
  { id: 'custom_builtin_medical_insurance', name: '医保', glyph: 'FirstAidKit' },
  { id: 'custom_builtin_social_security', name: '社保', glyph: 'ShieldCheck' },
  { id: 'custom_builtin_housing_subsidy', name: '住房补贴', glyph: 'Home2' },
  { id: 'custom_builtin_pension', name: '养老金', glyph: 'Coin' },
] as const

export const LEDGER_BUILTIN_ACCOUNT_ICONS = [...generalAccountIcons, ...brandedAndSpecialAccountIcons] as const

export type LedgerBuiltinAccountIcon = typeof LEDGER_BUILTIN_ACCOUNT_ICONS[number]['id']
export type LedgerAccountIcon = 'wallet' | 'credit_card' | 'cash' | 'building_bank' | 'briefcase' | LedgerBuiltinAccountIcon | `custom_${string}`

// V75 is used by the one-time catalog upgrade. Keep its IDs and order stable.
export const LEDGER_DEFAULT_ACCOUNT_ICONS_V75: readonly LedgerAccountIcon[] = [
  'wallet', 'cash', 'building_bank', 'credit_card', 'briefcase',
  'custom_builtin_icbc', 'custom_builtin_abc', 'custom_builtin_boc', 'custom_builtin_ccb', 'custom_builtin_bocom',
  'custom_builtin_psbc', 'custom_builtin_cmb', 'custom_builtin_pingan', 'custom_builtin_citic', 'custom_builtin_cgb',
  'custom_builtin_wechat_pay', 'custom_builtin_alipay', 'custom_builtin_unionpay', 'custom_builtin_digital_cny',
  'custom_builtin_huabei', 'custom_builtin_jiebei', 'custom_builtin_baitiao',
  'custom_builtin_jd', 'custom_builtin_meituan', 'custom_builtin_douyin',
  'custom_builtin_securities', 'custom_builtin_fund', 'custom_builtin_wealth_management',
  'custom_builtin_housing_fund', 'custom_builtin_medical_insurance',
]
export const LEDGER_DEFAULT_ACCOUNT_ICONS = LEDGER_DEFAULT_ACCOUNT_ICONS_V75

export const LEDGER_BUILTIN_ACCOUNT_ICON_NAMES: Readonly<Record<string, string>> = {
  wallet: '钱包',
  cash: '现金',
  building_bank: '银行卡',
  credit_card: '信用卡',
  briefcase: '其他',
  ...Object.fromEntries(LEDGER_BUILTIN_ACCOUNT_ICONS.map(({ id, name }) => [id, name])),
}

export function isBuiltinLedgerAccountIcon(icon: string): boolean {
  return Object.hasOwn(LEDGER_BUILTIN_ACCOUNT_ICON_NAMES, icon)
}

const defaultAccountIconIds = new Set(LEDGER_DEFAULT_ACCOUNT_ICONS)
export function isRetiredLedgerAccountIcon(icon: LedgerAccountIcon): boolean {
  return isBuiltinLedgerAccountIcon(icon) && !defaultAccountIconIds.has(icon)
}

export function isRemovableLedgerAccountIcon(icon: LedgerAccountIcon): boolean {
  return isRetiredLedgerAccountIcon(icon) || (icon.startsWith('custom_') && !icon.startsWith('custom_builtin_'))
}

const accountIconNameAliases: Readonly<Record<string, readonly string[]>> = {
  custom_builtin_baitiao: ['白条'],
  custom_builtin_suning: ['苏宁易购'],
  custom_builtin_didi: ['滴滴出行'],
  custom_builtin_railway_12306: ['铁路 12306'],
  custom_builtin_securities: ['证券', '股票 / 证券'],
  custom_builtin_cash_red_packet: ['红包'],
}

export const LEDGER_ACCOUNT_ICON_SVG_MAX_BYTES = 256 * 1024

/** Keep locally configured IDs and names while exposing the current catalog without re-adding retired presets. */
export function mergeLedgerAccountIconCatalog(
  available: readonly LedgerAccountIcon[],
  archived: readonly LedgerAccountIcon[],
  names: Readonly<Record<string, string>>,
): LedgerAccountIcon[] {
  const availableIds = new Set(available)
  const archivedIds = new Set(archived)
  const customNames = new Set([...available, ...archived]
    .filter((id) => !isBuiltinLedgerAccountIcon(id))
    .map((id) => names[id]))
  const defaults = LEDGER_DEFAULT_ACCOUNT_ICONS.filter((id) => {
    const name = LEDGER_BUILTIN_ACCOUNT_ICON_NAMES[id]
    return !archivedIds.has(id) && (availableIds.has(id)
      || ((!name || !customNames.has(name)) && !accountIconNameAliases[id]?.some((alias) => customNames.has(alias))))
  })
  return [...new Set([...defaults, ...available.filter((id) => !archivedIds.has(id))])]
}

export interface LedgerAccountIconConfig {
  readonly defaultIcon: LedgerAccountIcon
  readonly availableIcons: readonly LedgerAccountIcon[]
  /** User icons removed from the picker but retained for restore/permanent deletion. */
  readonly archivedIcons?: readonly LedgerAccountIcon[]
  /** User SVGs, keyed by stable icon ID; built-in IDs represent overrides. */
  readonly customIcons: Readonly<Record<string, string>>
  readonly customIconNames: Readonly<Record<string, string>>
}
export type LedgerCategoryKind = 'income' | 'expense'
export type LedgerCategorySystemKey = 'interest' | 'fee'
interface LedgerBuiltinCategoryDefinition {
  readonly kind: LedgerCategoryKind
  readonly name: string
  readonly id: LedgerAccountIcon
  readonly sortOrder: number
  readonly systemKey?: LedgerCategorySystemKey
  readonly introducedIn?: 3
}

/** V3 is also the input to migration 71; future upgrades must preserve it. */
export const LEDGER_BUILTIN_CATEGORY_ICONS_V3 = [
  { kind: 'income', name: '工资', id: 'custom_builtin_category_income_salary', sortOrder: 1 },
  { kind: 'income', name: '奖金', id: 'custom_builtin_category_income_bonus', sortOrder: 2 },
  { kind: 'income', name: '兼职', id: 'custom_builtin_category_income_part_time', sortOrder: 3 },
  { kind: 'income', name: '投资收益', id: 'custom_builtin_category_income_investment', sortOrder: 4 },
  { kind: 'income', name: '利息收入', id: 'custom_builtin_category_income_interest', sortOrder: 5, introducedIn: 3 },
  { kind: 'income', name: '红包 / 礼金', id: 'custom_builtin_category_income_red_packet', sortOrder: 6 },
  { kind: 'income', name: '退款', id: 'custom_builtin_category_income_refund', sortOrder: 7 },
  { kind: 'income', name: '报销', id: 'custom_builtin_category_income_reimbursement', sortOrder: 8, introducedIn: 3 },
  { kind: 'income', name: '补贴', id: 'custom_builtin_category_income_subsidy', sortOrder: 9, introducedIn: 3 },
  { kind: 'income', name: '租金收入', id: 'custom_builtin_category_income_rental', sortOrder: 10, introducedIn: 3 },
  { kind: 'income', name: '闲置出售', id: 'custom_builtin_category_income_resale', sortOrder: 11, introducedIn: 3 },
  { kind: 'income', name: '赔偿 / 理赔', id: 'custom_builtin_category_income_compensation', sortOrder: 12, introducedIn: 3 },
  { kind: 'income', name: '其他', id: 'custom_builtin_category_income_other', sortOrder: 13 },
  { kind: 'expense', name: '餐饮', id: 'custom_builtin_category_expense_food', sortOrder: 1 },
  { kind: 'expense', name: '食材', id: 'custom_builtin_category_expense_ingredients', sortOrder: 2, introducedIn: 3 },
  { kind: 'expense', name: '水果', id: 'custom_builtin_category_expense_fruit', sortOrder: 3, introducedIn: 3 },
  { kind: 'expense', name: '零食 / 饮料', id: 'custom_builtin_category_expense_snacks_drinks', sortOrder: 4, introducedIn: 3 },
  { kind: 'expense', name: '交通', id: 'custom_builtin_category_expense_transport', sortOrder: 5 },
  { kind: 'expense', name: '汽车', id: 'custom_builtin_category_expense_car', sortOrder: 6, introducedIn: 3 },
  { kind: 'expense', name: '充电 / 加油', id: 'custom_builtin_category_expense_vehicle_energy', sortOrder: 7, introducedIn: 3 },
  { kind: 'expense', name: '购物', id: 'custom_builtin_category_expense_shopping', sortOrder: 8 },
  { kind: 'expense', name: '数码', id: 'custom_builtin_category_expense_electronics', sortOrder: 9, introducedIn: 3 },
  { kind: 'expense', name: '服饰', id: 'custom_builtin_category_expense_clothing', sortOrder: 10, introducedIn: 3 },
  { kind: 'expense', name: '日用', id: 'custom_builtin_category_expense_daily', sortOrder: 11 },
  { kind: 'expense', name: '美容 / 个护', id: 'custom_builtin_category_expense_personal_care', sortOrder: 12, introducedIn: 3 },
  { kind: 'expense', name: '住房', id: 'custom_builtin_category_expense_home', sortOrder: 13 },
  { kind: 'expense', name: '水电燃气', id: 'custom_builtin_category_expense_utilities', sortOrder: 14, introducedIn: 3 },
  { kind: 'expense', name: '物业', id: 'custom_builtin_category_expense_property', sortOrder: 15, introducedIn: 3 },
  { kind: 'expense', name: '通讯', id: 'custom_builtin_category_expense_communication', sortOrder: 16 },
  { kind: 'expense', name: '订阅', id: 'custom_builtin_category_expense_subscription', sortOrder: 17 },
  { kind: 'expense', name: '娱乐', id: 'custom_builtin_category_expense_entertainment', sortOrder: 18 },
  { kind: 'expense', name: '运动健身', id: 'custom_builtin_category_expense_fitness', sortOrder: 19, introducedIn: 3 },
  { kind: 'expense', name: '医疗', id: 'custom_builtin_category_expense_medical', sortOrder: 20 },
  { kind: 'expense', name: '教育', id: 'custom_builtin_category_expense_education', sortOrder: 21 },
  { kind: 'expense', name: '旅行', id: 'custom_builtin_category_expense_travel', sortOrder: 22 },
  { kind: 'expense', name: '宠物', id: 'custom_builtin_category_expense_pets', sortOrder: 23, introducedIn: 3 },
  { kind: 'expense', name: '家庭', id: 'custom_builtin_category_expense_family', sortOrder: 24, introducedIn: 3 },
  { kind: 'expense', name: '人情往来', id: 'custom_builtin_category_expense_gift', sortOrder: 25 },
  { kind: 'expense', name: '维修', id: 'custom_builtin_category_expense_repairs', sortOrder: 26, introducedIn: 3 },
  { kind: 'expense', name: '保险', id: 'custom_builtin_category_expense_insurance', sortOrder: 27 },
  { kind: 'expense', name: '税费', id: 'custom_builtin_category_expense_taxes', sortOrder: 28, introducedIn: 3 },
  { kind: 'expense', name: '利息', id: 'custom_builtin_category_expense_interest', sortOrder: 29, systemKey: 'interest' },
  { kind: 'expense', name: '手续费', id: 'custom_builtin_category_expense_fee', sortOrder: 30, systemKey: 'fee' },
  { kind: 'expense', name: '其他', id: 'custom_builtin_category_expense_other', sortOrder: 31 },
] as const satisfies readonly LedgerBuiltinCategoryDefinition[]

/** Migration 72 adds these seven ordinary income categories. Keep the data pinned. */
export const LEDGER_INCOME_ADDITIONS_V72 = [
  { kind: 'income', name: '经营收入', id: 'custom_builtin_category_income_business', sortOrder: 4 },
  { kind: 'income', name: '股息 / 分红', id: 'custom_builtin_category_income_dividends', sortOrder: 7 },
  { kind: 'income', name: '家庭支持', id: 'custom_builtin_category_income_family_support', sortOrder: 10 },
  { kind: 'income', name: '公积金提取', id: 'custom_builtin_category_income_housing_fund', sortOrder: 14 },
  { kind: 'income', name: '养老金', id: 'custom_builtin_category_income_pension', sortOrder: 15 },
  { kind: 'income', name: '返现', id: 'custom_builtin_category_income_cashback', sortOrder: 18 },
  { kind: 'income', name: '中奖', id: 'custom_builtin_category_income_prize', sortOrder: 19 },
] as const satisfies readonly LedgerBuiltinCategoryDefinition[]

// Index by the 1-based income rank in the frozen v71 catalog.
export const LEDGER_INCOME_ORDER_V72 = [0, 1, 2, 3, 5, 6, 9, 11, 12, 13, 8, 16, 17, 20] as const

export const LEDGER_BUILTIN_CATEGORY_ICONS_V72: readonly LedgerBuiltinCategoryDefinition[] = [
  ...[
    ...LEDGER_BUILTIN_CATEGORY_ICONS_V3
      .filter(entry => entry.kind === 'income')
      .map(entry => ({ ...entry, sortOrder: LEDGER_INCOME_ORDER_V72[entry.sortOrder] })),
    ...LEDGER_INCOME_ADDITIONS_V72,
  ].sort((left, right) => left.sortOrder - right.sortOrder),
  ...LEDGER_BUILTIN_CATEGORY_ICONS_V3.filter(entry => entry.kind === 'expense'),
]
/** Frozen V76 supplement identities, also used for system protection in V77. */
export const LEDGER_CATEGORY_SUPPLEMENT_V76 = [
  { kind: 'income', name: '公积金缴存', id: 'custom_builtin_category_income_housing_fund_contribution', sortOrder: 14 },
  { kind: 'expense', name: '公积金', id: 'custom_builtin_category_expense_housing_fund', sortOrder: 31 },
  { kind: 'expense', name: '社保', id: 'custom_builtin_category_expense_social_insurance', sortOrder: 32 },
] as const satisfies readonly LedgerBuiltinCategoryDefinition[]

export const LEDGER_BUILTIN_CATEGORY_ICONS_V76: readonly LedgerBuiltinCategoryDefinition[] = [
  ...LEDGER_BUILTIN_CATEGORY_ICONS_V72.map(entry => {
    const rank = entry.sortOrder
    const sortOrder = entry.kind === 'income' ? (rank >= 14 ? rank + 1 : rank)
      : rank === 9 ? 10 : rank === 10 ? 9 : rank === 31 ? 33 : rank
    return { ...entry, sortOrder }
  }),
  ...LEDGER_CATEGORY_SUPPLEMENT_V76,
].sort((a, b) => a.kind === b.kind ? a.sortOrder - b.sortOrder : a.kind === 'income' ? -1 : 1)

export const LEDGER_BUILTIN_CATEGORY_ICONS = LEDGER_BUILTIN_CATEGORY_ICONS_V76
export type LedgerBuiltinCategoryIcon = typeof LEDGER_BUILTIN_CATEGORY_ICONS_V3[number]['id']
  | typeof LEDGER_INCOME_ADDITIONS_V72[number]['id']
  | typeof LEDGER_CATEGORY_SUPPLEMENT_V76[number]['id']

export type LedgerTransactionType = 'income' | 'expense' | 'transfer' | 'adjustment'
export type LedgerTransactionFilterType = 'income' | 'expense' | 'transfer' | 'budget-expense' | 'budget-excluded'
export type LedgerTransferKind = 'general' | 'repayment' | 'withdrawal'
export type LedgerTransferFeeMode = 'extra' | 'deducted'
export type LedgerTransactionSortBy = 'occurredAt' | 'amount'
export type LedgerTransactionSortDirection = 'asc' | 'desc'
export type LedgerPeriodName = 'today' | 'week' | 'month' | 'year'
export type LedgerOverviewScope = LedgerPeriodName | 'all'

export interface LedgerSettingsDto {
  readonly baseCurrency: string
  readonly currencyExponent: number
  readonly timezone: string
  /** Monotonic lifecycle marker; never inferred from an Account list. */
  readonly hasCreatedAccount: boolean
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly accountIcons?: LedgerAccountIconConfig
}

export interface LedgerAccountDto {
  readonly id: string
  readonly name: string
  readonly type: LedgerAccountType
  readonly nature: LedgerAccountNature
  readonly icon?: LedgerAccountIcon
  readonly openingBalanceMinor: number
  readonly openingDate: string
  readonly currency: string
  readonly currencyExponent: number
  readonly note: string
  readonly cardNumber?: string
  readonly archivedAt: number | null
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly currentBalanceMinor: number
}

export interface LedgerCategoryDto {
  readonly id: string
  readonly kind: LedgerCategoryKind
  readonly name: string
  readonly normalizedName: string
  /** True when the category is a built-in default protected from lifecycle changes. */
  readonly systemKey?: LedgerCategorySystemKey
  readonly protected?: boolean
  readonly icon?: LedgerAccountIcon
  readonly archivedAt: number | null
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
}

interface LedgerTransactionDtoBase {
  readonly id: string
  /** Signed net contribution, only on included or excluded budget history views. Positive is spend. */
  readonly budgetExpenseMinor?: number
  /** Links atomic rows that belong to one product-level operation. */
  readonly groupId?: string
  /** True when this row remains visible but is omitted from financial analytics. */
  readonly excludedFromStatistics: boolean
  readonly amountMinor: number
  readonly occurredAt: number
  readonly location?: string
  readonly note: string
  readonly deletedAt: number | null
  readonly version: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface LedgerTransferBundleSummary {
  readonly chargeExcludedFromStatistics?: boolean
  /** Signed companion adjustment: positive for a charge, negative for a rebate. */
  readonly chargeMinor: number
  readonly totalMinor: number
}

export interface LedgerIncomeDeduction {
  /** Stable within the parent transaction. Array position determines display order. */
  readonly id: string
  readonly name: string
  readonly amountMinor: number
}

export interface LedgerIncomeTransactionDto extends LedgerTransactionDtoBase {
  readonly deductions?: readonly LedgerIncomeDeduction[]
  readonly type: 'income'
  readonly accountId: string
  readonly categoryId: string
  readonly payee: string
}

export interface LedgerExpenseTransactionDto extends LedgerTransactionDtoBase {
  readonly excludedFromBudget?: boolean
  readonly type: 'expense'
  readonly accountId: string
  readonly categoryId: string
  readonly payee: string
}

export interface LedgerTransferTransactionDto extends LedgerTransactionDtoBase {
  /** Excludes positive repayment interest only; never affects principal or actual spend. */
  readonly interestExcludedFromBudget?: boolean
  readonly type: 'transfer'
  readonly transferKind: LedgerTransferKind
  readonly feeMode?: LedgerTransferFeeMode
  /** Present on read projections when a charge or repayment rebate is attached. */
  readonly bundle?: LedgerTransferBundleSummary
  readonly fromAccountId: string
  readonly toAccountId: string
  readonly payee: string
}

export interface LedgerAdjustmentTransactionDto extends LedgerTransactionDtoBase {
  readonly type: 'adjustment'
  readonly accountId: string
  readonly adjustmentCalculatedBalanceMinor: number
  readonly adjustmentTargetBalanceMinor: number
}

export type LedgerTransactionDto =
  | LedgerIncomeTransactionDto
  | LedgerExpenseTransactionDto
  | LedgerTransferTransactionDto
  | LedgerAdjustmentTransactionDto

export interface LedgerAdjustmentAppliedDto {
  readonly adjustment: LedgerAdjustmentTransactionDto
  readonly account: LedgerAccountDto
  readonly noOp: false
}

export interface LedgerAdjustmentNoOpDto {
  readonly adjustment: null
  readonly account: LedgerAccountDto
  readonly noOp: true
}

export type LedgerAdjustmentMutationDto =
  | LedgerAdjustmentAppliedDto
  | LedgerAdjustmentNoOpDto

export interface LedgerIncomeCreateRequest {
  /** Supplied together for deducted income. amountMinor always means net. */
  readonly grossAmountMinor?: number
  readonly deductions?: readonly LedgerIncomeDeduction[]
  readonly type: 'income'
  readonly amountMinor: number
  readonly accountId: string
  readonly categoryId: string
  readonly occurredAt: number
  readonly location?: string
  readonly payee: string
  readonly note: string
}

export interface LedgerExpenseCreateRequest {
  readonly excludedFromBudget?: boolean
  readonly type: 'expense'
  readonly amountMinor: number
  readonly accountId: string
  readonly categoryId: string
  readonly occurredAt: number
  readonly location?: string
  readonly payee: string
  readonly note: string
}

export interface LedgerTransferCreateRequest {
  /** Excludes positive repayment interest only; never affects principal or actual spend. */
  readonly interestExcludedFromBudget?: boolean
  readonly type: 'transfer'
  readonly transferKind?: LedgerTransferKind
  /** Principal, or requested withdrawal amount before a fee is applied. */
  readonly amountMinor: number
  /** Signed companion adjustment. Negative values are repayment rebates; it is never included in amountMinor. */
  readonly feeMinor?: number
  /** Only applies to withdrawal fees; defaults to extra during migration. */
  readonly feeMode?: LedgerTransferFeeMode
  readonly fromAccountId: string
  readonly toAccountId: string
  readonly occurredAt: number
  readonly location?: string
  readonly payee: string
  readonly note: string
}

export interface LedgerAdjustmentCreateRequest {
  readonly type: 'adjustment'
  readonly accountId: string
  readonly targetBalanceMinor: number
  readonly expectedCalculatedBalanceMinor: number
  readonly occurredAt: number
  readonly location?: string
  readonly note: string
}

export type LedgerTransactionCreateRequest =
  | LedgerIncomeCreateRequest
  | LedgerExpenseCreateRequest
  | LedgerTransferCreateRequest
  | LedgerAdjustmentCreateRequest

export interface LedgerSettingsCreateRequest {
  readonly baseCurrency: string
  readonly timezone: string
}

export interface LedgerAccountCreateRequest {
  readonly name: string
  readonly type: LedgerAccountType
  readonly nature: LedgerAccountNature
  readonly icon?: LedgerAccountIcon
  readonly openingBalanceMinor: number
  readonly openingDate: string
  readonly currency: string
  readonly note: string
  readonly cardNumber?: string
}

export interface LedgerCategoryCreateRequest {
  readonly kind: LedgerCategoryKind
  readonly name: string
  readonly icon?: LedgerAccountIcon
}

export interface LedgerAdjustmentEndpointRequest {
  readonly targetBalanceMinor: number
  readonly expectedCalculatedBalanceMinor: number
  readonly occurredAt: number
  readonly note: string
}

export interface LedgerPageInfo {
  /** Compare before appending pages from independent read snapshots. */
  readonly revision?: number
  readonly nextCursor: string | null
  /** Total matching rows before pagination. Present on the global transaction list. */
  readonly total?: number
  /** Matching income total before pagination. Present on the global transaction list. */
  readonly incomeMinor?: number
  /** Matching expense total before pagination. Present on the global transaction list. */
  readonly expenseMinor?: number
  /** Matching repayment principal before pagination. Present on the global transaction list. */
  readonly repaymentMinor?: number
  /** Matching eligible rows excluded from statistics before pagination. */
  readonly statisticsExcludedCount?: number
}

export interface LedgerTransactionStatisticsExclusionDto {
  readonly transactionId: string
  readonly excludedFromStatistics: boolean
}

export type LedgerTransactionRecoveryBlockedReason =
  | 'adjustment-history'
  | 'inconsistent-batch'
  | 'inconsistent-group'
  | 'group-parent-required'

export interface LedgerTransactionRecycleBinEntry {
  /** A transfer's optional bundle is projected from a verified deletion batch. */
  readonly transaction: LedgerTransactionDto & { readonly deletedAt: number }
  readonly batchId: string | null
  readonly accountNames: readonly string[]
  readonly categoryName: string | null
  readonly companionTombstone: boolean
  readonly relatedCount: number
  readonly remainingDays: number
  readonly purgeBlockedReason: LedgerTransactionRecoveryBlockedReason | null
}

export interface LedgerTransactionRecycleBinPage {
  readonly entries: readonly LedgerTransactionRecycleBinEntry[]
  readonly total: number
  readonly canClear: boolean
  readonly currency: string
  readonly timezone: string
}

export interface LedgerTransactionRecycleBinQuery {
  readonly legacy: boolean
  readonly limit: number
  readonly offset: number
}

export interface LedgerTransactionRecoveryCommand {
  readonly batchId: string | null
  readonly expectedVersion: number
}

export interface LedgerTransactionCleanupFailure {
  readonly transactionId: string
  readonly reason: LedgerTransactionRecoveryBlockedReason | 'changed' | 'write-busy' | 'write-failed'
}

export interface LedgerTransactionCleanupResult {
  readonly purgedCount: number
  readonly failures: readonly LedgerTransactionCleanupFailure[]
}

/** The decoded keyset position used by the Ledger transaction query. */
export interface LedgerTransactionCursor {
  readonly occurredAt: number
  readonly createdAt: number
  readonly id: string
}

export interface LedgerTransactionQuery {
  readonly type?: LedgerTransactionFilterType | 'all'
  readonly accountId?: string
  readonly categoryId?: string
  readonly groupId?: string
  readonly from?: number
  readonly to?: number
  readonly search?: string
  readonly includeDeleted?: boolean
  readonly limit?: number
  readonly cursor?: string
  readonly offset?: number
  readonly sortBy?: LedgerTransactionSortBy
  readonly sortDirection?: LedgerTransactionSortDirection
}

/** Compact read-only presentation of a logical transaction for linked records. */
export interface LedgerTransactionSummary {
  readonly id: string
  readonly updatedAt: number
  readonly type: LedgerTransactionType
  readonly transferKind?: LedgerTransferKind
  readonly title: string
  readonly category: string
  readonly account: string
  readonly at: number
  readonly amountMinor: number
  readonly currency: string
  readonly timezone: string
}

export interface LedgerTransactionPageDto {
  readonly transactions: readonly LedgerTransactionDto[]
  readonly page: LedgerPageInfo
}

export interface LedgerPeriodSummary {
  readonly period: LedgerPeriodName
  readonly startAt: number
  readonly endAt: number
  readonly incomeMinor: number
  readonly expenseMinor: number
  /** Repayment principal is shown separately and is not part of expenseMinor. */
  readonly repaymentMinor: number
  /** Cashflow balance remains income minus expense; repayment stays separate. */
  readonly balanceMinor: number
}

export interface LedgerWealthTrendPoint {
  readonly month: string
  /** Inclusive UTC epoch millisecond of the projected balance. */
  readonly asOf: number
  readonly isPartial: boolean
  readonly hasData: boolean
  readonly assetTotalMinor: number | null
  readonly liabilityTotalMinor: number | null
  readonly netWorthMinor: number | null
}

export interface LedgerWealthTrendDto {
  readonly currency: string
  readonly currencyExponent: number
  readonly timezone: string
  readonly anchorDate: string
  readonly points: readonly LedgerWealthTrendPoint[]
}

export interface LedgerTrendPoint {
  readonly month: string
  readonly startAt: number
  readonly endAt: number
  readonly incomeMinor: number
  readonly expenseMinor: number
  /** Repayment principal is shown separately and is not part of expenseMinor. */
  readonly repaymentMinor: number
  /** Cashflow balance remains income minus expense; repayment stays separate. */
  readonly balanceMinor: number
}

export interface LedgerFinanceCalendarDayDto {
  readonly date: string
  readonly incomeMinor: number
  readonly expenseMinor: number
  readonly repaymentMinor: number
}

export interface LedgerFinanceCalendarDto {
  readonly month: string
  readonly visibleStartDate: string
  readonly visibleEndDate: string
  readonly currency: string
  readonly currencyExponent: number
  readonly timezone: string
  readonly incomeMinor: number
  readonly expenseMinor: number
  readonly repaymentMinor: number
  readonly days: readonly LedgerFinanceCalendarDayDto[]
}

export interface LedgerCategorySlice {
  readonly categoryId: string
  readonly name: string
  readonly kind: LedgerCategoryKind
  readonly amountMinor: number
}

export interface LedgerCashflowSummary {
  readonly incomeMinor: number
  readonly expenseMinor: number
  /** Repayment principal is shown separately and is not part of expenseMinor. */
  readonly repaymentMinor: number
  /** Cashflow balance remains income minus expense; it does not subtract repaymentMinor. */
  readonly balanceMinor: number
}

export interface LedgerAccountSummary extends LedgerAccountDto {
  readonly balanceIncreaseMinor: number
  readonly balanceDecreaseMinor: number
}

export interface LedgerOverviewContext {
  readonly anchorDate: string
  readonly todayDate: string
  readonly isToday: boolean
  readonly scope: LedgerOverviewScope
}

export interface LedgerOverviewDto {
  readonly context: LedgerOverviewContext
  readonly currency: string
  readonly currencyExponent: number
  readonly assetTotalMinor: number
  readonly liabilityTotalMinor: number
  readonly netWorthMinor: number
  readonly accounts: readonly LedgerAccountSummary[]
  readonly cashflow: LedgerCashflowSummary
  readonly categoryBreakdown: {
    readonly income: readonly LedgerCategorySlice[]
    readonly expense: readonly LedgerCategorySlice[]
  }
  readonly periods: readonly LedgerPeriodSummary[]
  readonly trend: readonly LedgerTrendPoint[]
  readonly recentTransactions: readonly LedgerTransactionDto[]
}

export interface LedgerMovementSummary {
  readonly balanceIncreaseMinor: number
  readonly balanceDecreaseMinor: number
}

export type LedgerAccountBalanceTrendRange = 7 | 30 | 90 | 365

export interface LedgerAccountBalanceTrendPoint {
  /** Ledger-local calendar date represented by this point. */
  readonly date: string
  /** Next local-day start for historical points; the captured instant for today. */
  readonly timestamp: number
  /** Null when the represented local date precedes the account opening date. */
  readonly balanceMinor: number | null
}

export interface LedgerAccountBalanceTrendDto {
  readonly range: LedgerAccountBalanceTrendRange
  readonly points: readonly LedgerAccountBalanceTrendPoint[]
}

export interface LedgerAccountTransactionBalance {
  readonly transactionId: string
  readonly balanceMinor: number
}

export interface LedgerAccountTransactionsDto {
  readonly account: LedgerAccountDto
  /** True when any persisted transaction has ever referenced this account. */
  readonly hasHistory: boolean
  readonly movement: LedgerMovementSummary
  readonly transactions: readonly LedgerTransactionDto[]
  /** Running balances for the returned page, calculated by the server. */
  readonly transactionBalances: readonly LedgerAccountTransactionBalance[]
  readonly page: LedgerPageInfo
}

export function ledgerAccountAdjustmentOperationScope(accountId: string): string {
  return `POST:/api/ledger/accounts/${accountId}/adjust`
}
