// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { LEDGER_BUILTIN_CATEGORY_ICONS, LEDGER_INCOME_ADDITIONS_V72, LEDGER_CATEGORY_SUPPLEMENT_V76 } from '../../../../shared/ledgerProtocol'
import LedgerAccountIcon from '../LedgerAccountIcon.vue'

it('renders the complete Ledger catalog with scalable line icons', async () => {
  const icon = mount(LedgerAccountIcon, { props: { icon: 'custom_test_unknown', size: 18 } })
  try {
    expect(LEDGER_BUILTIN_CATEGORY_ICONS).toHaveLength(54)
    const added = new Set<string>([...LEDGER_INCOME_ADDITIONS_V72, ...LEDGER_CATEGORY_SUPPLEMENT_V76].map(entry => entry.id))
    const fallback = icon.get('svg').html()
    for (const entry of LEDGER_BUILTIN_CATEGORY_ICONS) {
      await icon.setProps({ icon: entry.id })
      const svg = icon.get('svg')
      expect(svg.html(), entry.id).toContain('stroke="currentColor"')
      if (entry.introducedIn === 3 || added.has(entry.id)) expect(svg.html(), entry.id).not.toBe(fallback)
    }
  } finally { icon.unmount() }
})
