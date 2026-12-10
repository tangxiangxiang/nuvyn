import { describe, expect, it } from 'vitest'
import { findVisualTable, serializeVisualTable } from '../noteVisualTable'

describe('visual Markdown table source ownership', () => {
  for (const eol of ['\n', '\r\n']) {
    it(`round trips escaped and mixed Markdown using ${JSON.stringify(eol)}`, () => {
      const tableLines = [
        '  名称  | 类型 | 说明 ',
        ' :----  | ---: | :----: ',
        '  `a\\|b` | :badge[熟悉]{success} | [[inbox/java#intro\\|Java]] / [连接](../note.md#x) ',
        '  图像 | ![说明](assets/a.png) | 粗体 **中文**<br> ~~删除~~ ',
      ]
      const before = ['---', 'title: Note', '---', '# 文档', '', ...tableLines, '', '未改变'].join(eol)
      const table = findVisualTable(before, 8)!
      expect(table.startLine).toBe(6)
      expect(table.draft.alignments).toEqual(['left', 'right', 'center'])
      expect(table.source).toBe(tableLines.join(eol))
      expect(serializeVisualTable(before, table, table.draft, false)).toBe(table.source)
      const modified = structuredClone(table.draft)
      modified.rows[1]![1] = ':badge[精通]{purple}'
      const result = serializeVisualTable(before, table, modified, false)!
      expect(result).toBe(table.source.replace(':badge[熟悉]{success}', ':badge[精通]{purple}'))
      expect(before.slice(0, table.start) + result + before.slice(table.end))
        .toBe(before.replace(':badge[熟悉]{success}', ':badge[精通]{purple}'))
    })
  }

  it.each([
    ['```md\n| a | b |\n| --- | --- |\n| x | y |\n```', 2],
    ['> | a | b |\n> | --- | --- |\n> | x | y |', 2],
    ['- item\n  | a | b |\n  | --- | --- |\n  | x | y |', 2],
    ['a | b\nordinary line', 1],
    ['| a | b |\n| --- | --- |\n| x |', 2],
    ['| a | b |\n| --- | --- |\n| x | y | z |', 2],
    ['| a |\n| --- |\na continuation that looks like prose', 2],
    ['| a |\n| --- |\n' + '| x |\n'.repeat(100), 1],
    ['| a | b |\r\n| --- | --- |\n| x | y |', 2],
  ])('refuses a source range with an unsafe or non-table shape (%#)', (raw, line) => {
    expect(findVisualTable(raw, line)).toBeNull()
  })

  it('handles alignment, optional empty cells, and a table with no body rows', () => {
    const raw = '| x | y |\n| ---- | --- |\n| | |\n\nAfter'
    const table = findVisualTable(raw, 3)!
    expect(table.draft.rows).toEqual([['x', 'y'], ['', '']])
    const result = serializeVisualTable(raw, table, { rows: [['y', 'x']], alignments: ['right', 'left'] }, true)
    expect(result).toBe('| y | x |\n| ---: | :--- |')
    expect(findVisualTable(result!, 2)?.draft.rows).toEqual([['y', 'x']])
  })

  it('escapes changed cell pipes but refuses stale ranges and unexpected syntax', () => {
    const raw = 'x | y\n--- | ---\n1 | 2\n\nAfter'
    const table = findVisualTable(raw, 2)!
    const draft = structuredClone(table.draft)
    draft.rows[1]![0] = 'one | two'
    expect(serializeVisualTable(raw, table, draft, false)).toBe('x | y\n--- | ---\none \\| two | 2')
    expect(serializeVisualTable(raw.replace('x | y', 'b | y'), table, draft, false)).toBeNull()
    draft.rows[1]![0] = 'line one\nline two'
    expect(serializeVisualTable(raw, table, draft, false)).toBeNull()
    draft.rows[1]![0] = '> quote'
    expect(serializeVisualTable(raw, table, draft, false)).toBeNull()
  })
})

describe('structural table edits', () => {
  it('keeps untouched row formatting when reordering and inserting rows', () => {
    const raw = '| Head  | Label |\n| :---- | ---- |\n| item  | First |\n| other |  Second |\n\nTail'
    const table = findVisualTable(raw, 4)!
    const result = serializeVisualTable(raw, table, {
      rows: [table.draft.rows[0]!, table.draft.rows[2]!, ['', ''], table.draft.rows[1]!],
      alignments: table.draft.alignments,
      rowOrigins: [0, 2, null, 1],
    }, true)
    expect(result).toBe('| Head  | Label |\n| :---- | ---- |\n| other |  Second |\n|  |  |\n| item  | First |')
  })
})
