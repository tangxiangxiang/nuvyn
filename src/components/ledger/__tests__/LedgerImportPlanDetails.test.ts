// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { NInput, NSelect } from 'naive-ui'
import Plan from '../LedgerImportPlanDetails.vue'
import { useI18n } from '../../../composables/useI18n'
import type { LedgerImportPlan } from '../../../../shared/ledgerImport'
import type { LedgerExchangeSnapshot } from '../../../../shared/ledgerExchange'

// The published examples are test inputs, not production build dependencies.
// Read them at test runtime, like the server's exchange contract tests.
const example = (name: string) => JSON.parse(readFileSync(new URL('../../../../docs/architecture/examples/' + name, import.meta.url), 'utf8'))
const snapshot: LedgerExchangeSnapshot = example('ledger-exchange-v1.json')
const base: LedgerImportPlan = example('ledger-import-preview-v1.json')
const account = snapshot.state.accounts[0]!
const category = snapshot.state.categories[0]!
const plan: LedgerImportPlan = { ...base, noOps: [
  { kind: 'account', id: account.id, expectedVersion: 1 },
  { kind: 'category', id: category.id, expectedVersion: 1 },
], warnings: ['ledger-exchange-no-changes'] }

afterEach(() => useI18n().setLocale('zh'))

describe('Ledger import plan presentation', () => {
  it.each(['zh', 'en'] as const)('searches the displayed unchanged names and warning text in %s', async locale => {
    useI18n().setLocale(locale)
    const { t } = useI18n()
    const wrapper = mount(Plan, { props: { plan, snapshot }, global: { stubs: { NSelect: true, NInput: true, NButton: true, NAlert: true } } })
    try {
      const choose = async (kind: string) => { wrapper.findAllComponents(NSelect)[0]!.vm.$emit('update:value', kind); await nextTick() }
      const search = async (text: string) => { wrapper.findComponent(NInput).vm.$emit('update:value', text); await nextTick() }
      const list = () => wrapper.get(`[aria-label="${t('ledger.import.noop_list')}"]`)
      await choose('noop')
      expect(list().text()).toContain(account.name)
      expect(list().text()).toContain(category.name)
      await search(account.name)
      expect(list().text()).toContain(account.name)
      await search('ZZ-NO-MATCH')
      expect(list().text()).toBe('')
      expect(wrapper.text()).toContain(t('ledger.import.no_matches'))
      await choose('warnings')
      const warningList = () => wrapper.get(`[aria-label="${t('ledger.import.warning_list')}"]`)
      expect(warningList().text()).not.toContain(t('ledger.import.notices_no_changes'))
      await search(t('ledger.import.notices_no_changes'))
      expect(warningList().text()).toContain(t('ledger.import.notices_no_changes'))
      await search('ledger-exchange-no-changes')
      expect(warningList().text()).toContain(t('ledger.import.notices_no_changes'))
      expect(wrapper.text()).toContain(t('ledger.import.reconciliation_ok'))
      // Detailed financial checks remain accessible in a collapsed section.
      const details = wrapper.findAll('details').find(el => el.find('summary').text() === t('ledger.import.reconciliation_detail'))!
      expect(details.attributes('open')).toBeUndefined()
      expect(details.text()).toContain(t('ledger.import.archived_accounts'))
    } finally { wrapper.unmount() }
  })
})
