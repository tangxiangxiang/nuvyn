import { describe, expect, it } from 'vitest'
import {
  LEDGER_BUILTIN_ACCOUNT_ICONS,
  LEDGER_DEFAULT_ACCOUNT_ICONS,
  LEDGER_BUILTIN_ACCOUNT_ICON_NAMES,
  isRemovableLedgerAccountIcon,
  mergeLedgerAccountIconCatalog,
} from '../ledgerProtocol'

describe('Ledger account icon catalog', () => {
  it('offers exactly 30 ordered defaults while keeping the legacy render registry', () => {
    expect(new Set(LEDGER_DEFAULT_ACCOUNT_ICONS).size).toBe(30)
    expect(LEDGER_DEFAULT_ACCOUNT_ICONS.map(id => LEDGER_BUILTIN_ACCOUNT_ICON_NAMES[id])).toEqual([
      '钱包', '现金', '银行卡', '信用卡', '其他',
      '工商银行', '农业银行', '中国银行', '建设银行', '交通银行', '邮政银行', '招商银行', '平安银行', '中信银行', '广发银行',
      '微信钱包', '支付宝', '云闪付', '数字人民币', '花呗', '借呗', '京东白条',
      '京东', '美团', '抖音', '股票', '基金', '理财', '公积金', '医保',
    ])
    expect(LEDGER_BUILTIN_ACCOUNT_ICONS).toHaveLength(75)
    expect(isRemovableLedgerAccountIcon('custom_builtin_gold')).toBe(true)
    expect(isRemovableLedgerAccountIcon('custom_builtin_bocom')).toBe(false)
    expect(isRemovableLedgerAccountIcon('custom_builtin_category_expense_food')).toBe(false)
    expect(LEDGER_BUILTIN_ACCOUNT_ICONS.filter((entry) => 'src' in entry)).toHaveLength(0)
    for (const slug of ['boc', 'icbc', 'cmb', 'abc', 'psbc', 'ccb', 'wechat-pay', 'alipay', 'unionpay']) {
      expect(LEDGER_BUILTIN_ACCOUNT_ICONS).toContainEqual(expect.objectContaining({
        id: `custom_builtin_${slug.replaceAll('-', '_')}`,
        glyph: expect.any(String),
      }))
    }
  })

  it('expands old settings without replacing uploaded icons or resurrecting their archived equivalents', () => {
    const stored = ['wallet', 'custom_old_jd', 'custom_builtin_boc', 'custom_builtin_icbc'] as const
    const archived = ['custom_archived_didi', 'custom_builtin_icbc', 'custom_archived_baitiao'] as const
    const names = { custom_old_jd: '京东', custom_archived_didi: '滴滴出行', custom_archived_baitiao: '白条' }
    const merged = mergeLedgerAccountIconCatalog(stored, archived, names)
    expect(merged).not.toContain('custom_builtin_paypal')
    expect(merged).not.toContain('custom_builtin_baitiao')
    expect(merged).toContain('custom_builtin_boc')
    expect(merged).toContain('custom_old_jd')
    expect(merged).not.toContain('custom_builtin_jd')
    expect(merged).not.toContain('custom_archived_didi')
    expect(merged).not.toContain('custom_builtin_icbc')
    expect(merged).not.toContain('custom_builtin_didi')
    expect(mergeLedgerAccountIconCatalog(merged, archived, names)).toEqual(merged)
    expect(stored).toEqual(['wallet', 'custom_old_jd', 'custom_builtin_boc', 'custom_builtin_icbc'])
  })
})
