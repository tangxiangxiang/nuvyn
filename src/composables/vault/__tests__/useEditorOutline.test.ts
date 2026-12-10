// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import type { editor as Monaco } from 'monaco-editor'
import { defineComponent, h, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { useEditorOutline } from '../useEditorOutline'

it('debounces only text changes, rejects outdated jumps, and isolates model switches and teardown', () => {
  vi.useFakeTimers()
  const makeModel = (source: string) => ({
    source, version: 1,
    getValue: vi.fn(() => ''),
    getVersionId() { return this.version },
    isDisposed: () => false,
  })
  const first = makeModel('## First')
  const second = makeModel('## Second')
  for (const model of [first, second]) model.getValue.mockImplementation(() => model.source)
  let current = first
  let path = 'inbox/first'
  let line = 1
  const editor = {
    getModel: () => current,
    getPosition: () => ({ lineNumber: line }),
    setPosition: vi.fn(),
    revealLineInCenter: vi.fn(),
  }
  const enabled = ref(true)
  let state!: ReturnType<typeof useEditorOutline>
  const wrapper = mount(defineComponent({
    setup() {
      state = useEditorOutline(() => enabled.value, () => editor as unknown as Monaco.IStandaloneCodeEditor, () => path)
      return () => h('div')
    },
  }))
  try {
    state.refresh()
    expect(state.outline.value?.activeId).toBe('first')
    line = 2
    state.cursorChanged()
    expect(first.getValue).toHaveBeenCalledTimes(1)

    first.source = '\n\n## Updated'
    first.version += 1
    state.schedule()
    expect(state.outline.value?.navigate('first')).toBe(false)
    vi.advanceTimersByTime(249)
    expect(first.getValue).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(state.outline.value?.navigate('updated')).toBe(true)
    expect(editor.setPosition).toHaveBeenLastCalledWith({ lineNumber: 3, column: 1 })
    expect(editor.revealLineInCenter).toHaveBeenLastCalledWith(3)

    first.source = '## Preface\n##### Child\n# Same\n###### Unparented\n# Same\n### Repeat\n#### Repeat\n###### Deep'
    first.version += 1
    state.schedule()
    vi.advanceTimersByTime(250)
    expect(state.outline.value?.headings.map(({ text, line }) => [text, line]))
      .toEqual([['Preface', 1], ['Repeat', 6], ['Repeat', 7]])
    expect(state.outline.value?.activeId).toBe('preface')
    line = 4
    state.cursorChanged()
    expect(state.outline.value?.activeId).toBe('')
    line = 8
    state.cursorChanged()
    expect(state.outline.value?.activeId).toBe('repeat-2')
    expect(state.outline.value?.navigate('child')).toBe(false)
    expect(state.outline.value?.navigate('same-2')).toBe(false)
    expect(state.outline.value?.navigate('repeat-2')).toBe(true)
    expect(editor.setPosition).toHaveBeenLastCalledWith({ lineNumber: 7, column: 1 })

    first.source = '# Only title'
    first.version += 1
    state.schedule()
    vi.advanceTimersByTime(250)
    expect(state.outline.value?.headings).toEqual([])
    expect(state.outline.value?.activeId).toBe('')

    state.schedule()
    path = 'inbox/second'
    current = second
    expect(state.outline.value?.navigate('updated')).toBe(false)
    state.refresh()
    expect(state.outline.value?.path).toBe('inbox/second')
    expect(state.outline.value?.headings[0]?.text).toBe('Second')
    vi.advanceTimersByTime(250)
    expect(second.getValue).toHaveBeenCalledTimes(1)

    enabled.value = false
    expect(state.outline.value).toBeNull()
    enabled.value = true
    expect(second.getValue).toHaveBeenCalledTimes(2)
    state.schedule()
  } finally {
    wrapper.unmount()
    vi.advanceTimersByTime(250)
    vi.useRealTimers()
  }
  expect(second.getValue).toHaveBeenCalledTimes(2)
})
