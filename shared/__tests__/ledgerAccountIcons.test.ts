import { describe, expect, it } from 'vitest'
import {
  LEDGER_BUILTIN_ACCOUNT_ICONS,
  LEDGER_DEFAULT_ACCOUNT_ICONS,
  mergeLedgerAccountIconCatalog,
} from '../ledgerProtocol'

describe('Ledger account icon catalog', () => {
  it('keeps the original IDs while offering 80 unique, locally rendered options', () => {
    expect(LEDGER_DEFAULT_ACCOUNT_ICONS).toHaveLength(80)
    expect(new Set(LEDGER_DEFAULT_ACCOUNT_ICONS).size).toBe(80)
    expect(LEDGER_DEFAULT_ACCOUNT_ICONS.slice(0, 8)).toEqual([
      'wallet', 'credit_card', 'custom_builtin_savings_card', 'custom_builtin_debit_card',
      'cash', 'building_bank', 'custom_builtin_e_wallet', 'briefcase',
    ])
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
    const archived = ['custom_archived_didi', 'custom_builtin_icbc'] as const
    const names = { custom_old_jd: '京东', custom_archived_didi: '滴滴出行', custom_builtin_paypal: 'PayPal' }
    const merged = mergeLedgerAccountIconCatalog(stored, archived, names)
    expect(merged).toContain('custom_builtin_paypal')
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
