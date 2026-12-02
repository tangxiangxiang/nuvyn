// @vitest-environment jsdom
import { defineComponent, h } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { NDatePicker, NInput, NTimePicker } from 'naive-ui'
import DiaryDatePicker from '../DiaryDatePicker.vue'
import DiaryTimePicker from '../DiaryTimePicker.vue'

const ModalStub = defineComponent({
  name: 'NModal',
  props: { show: { type: Boolean, default: false } },
  setup(_props, { slots }) {
    return () => h('div', { 'data-testid': 'modal-stub' }, slots.default?.())
  },
})

const DatePickerStub = defineComponent({
  name: 'NDatePicker',
  props: ['panel', 'value', 'isDateDisabled', 'disabled'],
  emits: ['update:formatted-value'],
  setup() {
    return () => h('div', { 'data-testid': 'date-panel-stub' })
  },
})

const TimePickerStub = defineComponent({
  name: 'NTimePicker',
  props: ['formattedValue', 'show', 'to', 'disabled'],
  emits: ['update:formatted-value', 'update:show'],
  setup() {
    return () => h('div', { 'data-testid': 'time-panel-stub' })
  },
})

const naiveStubs = { NModal: ModalStub, NDatePicker: DatePickerStub, NTimePicker: TimePickerStub }

if (!HTMLElement.prototype.scrollTo) {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { value: () => {}, configurable: true })
}

const pickerTestMountOptions = { global: { stubs: { ...naiveStubs, teleport: true } } }

describe('DiaryDatePicker', () => {
  it('rejects invalid and disabled dates while allowing a required field to be cleared for form validation', async () => {
    const blockedDate = '2027-12-09'
    const blockedTimestamp = new Date(2027, 11, 9, 12).getTime()
    const isDateDisabled = vi.fn((timestamp: number) => timestamp === blockedTimestamp)
    const wrapper = mount(DiaryDatePicker, {
      props: {
        modelValue: '2027-12-08',
        label: '重复结束日期',
        required: true,
        clearable: true,
        isDateDisabled,
      },
      ...pickerTestMountOptions,
    })
    const input = wrapper.findComponent(NInput)
    expect(input.props('inputProps')).toMatchObject({ 'aria-required': 'true', required: true })

    await input.vm.$emit('update:value', blockedDate)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(isDateDisabled).toHaveBeenLastCalledWith(blockedTimestamp, {
      type: 'date', year: 2027, month: 11, date: 9,
    })
    await input.vm.$emit('update:value', '2027-02-30')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await input.vm.$emit('update:value', '2027-12-10')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('2027-12-10')
    await input.vm.$emit('update:value', '')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBeNull()
    expect(input.props('inputProps')).toMatchObject({ 'aria-required': 'true', required: true })

    await wrapper.setProps({ clearable: false })
    const updatesBeforeClear = wrapper.emitted('update:modelValue')?.length
    await input.vm.$emit('update:value', '')
    expect(wrapper.emitted('update:modelValue')).toHaveLength(updatesBeforeClear ?? 0)

    await wrapper.setProps({ modelValue: '2027-12-08' })
    await wrapper.get('.diary-date-picker-calendar').trigger('click')
    const panel = wrapper.findComponent(NDatePicker)
    expect(panel.props('panel')).toBe(true)
    await panel.vm.$emit('update:formatted-value', blockedDate, blockedTimestamp)
    await wrapper.get('.diary-date-picker-actions button:last-child').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('2027-12-08')
    wrapper.unmount()
  })

  it('keeps manual date entry available, supports clearable/disabled/status props, and does not commit canceled panel changes', async () => {
    const wrapper = mount(DiaryDatePicker, {
      props: { modelValue: '2027-12-08', label: '截止日期', clearable: true, status: 'error' },
      ...pickerTestMountOptions,
    })
    const input = wrapper.findComponent(NInput)
    expect(input.props('status')).toBe('error')
    await input.vm.$emit('update:value', '2027-12-10')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('2027-12-10')

    await wrapper.get('.diary-date-picker-calendar').trigger('click')
    await wrapper.findComponent(NDatePicker).vm.$emit('update:formatted-value', '2027-12-11', new Date(2027, 11, 11).getTime())
    const emittedBeforeCancel = wrapper.emitted('update:modelValue')?.length
    await wrapper.get('.diary-date-picker-actions button:first-child').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toHaveLength(emittedBeforeCancel ?? 0)

    await wrapper.get('.diary-date-picker-clear').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBeNull()
    await wrapper.setProps({ disabled: true })
    expect(wrapper.get('.diary-date-picker-calendar').attributes('disabled')).toBeDefined()
    const emittedBeforeDisabledInput = wrapper.emitted('update:modelValue')?.length
    await input.vm.$emit('update:value', '2027-12-12')
    expect(wrapper.emitted('update:modelValue')).toHaveLength(emittedBeforeDisabledInput ?? 0)
    expect(input.props('value')).toBe('')
    wrapper.unmount()
  })
})

describe('DiaryTimePicker', () => {
  it('accepts only HH:mm manual values and commits panel selection only after confirmation', async () => {
    const wrapper = mount(DiaryTimePicker, {
      props: { modelValue: '09:30', label: '开始时间', clearable: true },
      ...pickerTestMountOptions,
    })
    const input = wrapper.findComponent(NInput)
    await input.vm.$emit('update:value', '25:30')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await input.vm.$emit('update:value', '10:45')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('10:45')
    await input.vm.$emit('update:value', '')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBeNull()

    await wrapper.get('.diary-time-picker-trigger').trigger('click')
    const panel = wrapper.findComponent(NTimePicker)
    expect(panel.props('show')).toBe(true)
    expect(panel.props('to')).toBe(false)
    await panel.vm.$emit('update:formatted-value', '11:20')
    const emittedBeforeCancel = wrapper.emitted('update:modelValue')?.length
    await wrapper.get('.diary-time-picker-actions button:first-child').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toHaveLength(emittedBeforeCancel ?? 0)

    await wrapper.get('.diary-time-picker-trigger').trigger('click')
    await wrapper.findComponent(NTimePicker).vm.$emit('update:formatted-value', '11:20')
    await wrapper.get('.diary-time-picker-actions button:last-child').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('11:20')
    await wrapper.get('.diary-time-picker-clear').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBeNull()
    wrapper.unmount()
  })
})
