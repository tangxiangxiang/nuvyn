// @vitest-environment jsdom
import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import LedgerIncomeDeductionsDialog from '../LedgerIncomeDeductionsDialog.vue'

const wrappers: VueWrapper[] = []
afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()))

function mountDialog(grossAmount = '100', deductions = [{ id: 'tax', name: '个税', amount: '10' }]) {
  const wrapper = mount(LedgerIncomeDeductionsDialog, {
    props: { currency: 'CNY', grossAmount, deductions, show: true },
    global: { stubs: { teleport: true, Modal: { props: ['show'], template: '<div v-if="show"><slot /></div>' } } },
  })
  wrappers.push(wrapper)
  return wrapper
}

function button(wrapper: VueWrapper, name: string) {
  return wrapper.findAll('button').find(button => button.text().trim() === name)!
}

describe('LedgerIncomeDeductionsDialog', () => {
  it('isolates editing and deletion until confirmation, and reopens from committed data', async () => {
    const original = [{ id: 'tax', name: '个税', amount: '10' }]
    const wrapper = mountDialog('100', original)
    await wrapper.get('input[aria-label="扣减名称 1"]').setValue('未确认')
    await wrapper.get('input[aria-label="扣减金额 1"]').setValue('20')
    await button(wrapper, '取消').trigger('click')
    expect(wrapper.emitted('update:deductions')).toBeUndefined()
    expect(original).toEqual([{ id: 'tax', name: '个税', amount: '10' }])
    await wrapper.setProps({ show: false })
    await wrapper.setProps({ show: true })
    expect((wrapper.get('input[aria-label="扣减名称 1"]').element as HTMLInputElement).value).toBe('个税')
    expect((wrapper.get('input[aria-label="扣减金额 1"]').element as HTMLInputElement).value).toBe('10')
    await wrapper.get('button[aria-label="删除扣减 1"]').trigger('click')
    await button(wrapper, '确认').trigger('click')
    expect(wrapper.emitted('update:deductions')).toEqual([[[]]])
    expect(wrapper.emitted('update:show')).toEqual([[false], [false]])
  })

  it('preserves stable IDs and validates positive net income before publishing', async () => {
    const wrapper = mountDialog()
    await wrapper.get('input[aria-label="扣减金额 1"]').setValue('100')
    await button(wrapper, '确认').trigger('click')
    expect(wrapper.text()).toContain('实际到账金额必须大于 0。')
    expect(wrapper.emitted('update:deductions')).toBeUndefined()
    await wrapper.get('input[aria-label="扣减金额 1"]').setValue('19.99+0.01')
    await wrapper.get('input[aria-label="扣减金额 1"]').trigger('blur')
    expect(wrapper.text()).toContain('¥80')
    await button(wrapper, '确认').trigger('click')
    expect(wrapper.emitted('update:deductions')).toEqual([[ [{ id: 'tax', name: '个税', amount: '20.00' }] ]])
  })

  it('can configure valid deductions before entering the gross amount without inventing a net amount', async () => {
    const wrapper = mountDialog('', [])
    await wrapper.get('button[aria-label="添加扣减"]').trigger('click')
    await wrapper.get('input[aria-label="扣减金额 1"]').setValue('12')
    await button(wrapper, '确认').trigger('click')
    expect(wrapper.text()).toContain('请填写扣减名称。')
    expect(wrapper.emitted('update:deductions')).toBeUndefined()
    await wrapper.get('input[aria-label="扣减名称 1"]').setValue('社保')
    await button(wrapper, '确认').trigger('click')
    expect(wrapper.emitted('update:deductions')).toEqual([[ [{ id: expect.any(String), name: '社保', amount: '12' }] ]])
  })
})
