import { describe, expect, it } from 'vitest'
import { chooseNoteTreeEntries, restrictNoteTreeSelection } from '../noteTreeSelection'

describe('Note tree selection', () => {
  const visible = ['folder:inbox/notes', 'file:inbox/notes/a', 'file:inbox/z']
  it('extends and shrinks a visible range without selecting collapsed children', () => {
    const from = visible[0]!
    expect([...chooseNoteTreeEntries(new Set(), visible, visible[2]!, from, 'range')]).toEqual(visible)
    expect([...chooseNoteTreeEntries(new Set(visible), visible, visible[1]!, from, 'range')]).toEqual(visible.slice(0, 2))
  })
  it('toggles nodes and drops invisible or removed endpoints', () => {
    const target = visible[0]!
    const first = chooseNoteTreeEntries(new Set(), visible, target, null, 'toggle')
    expect([...first]).toEqual([target])
    expect([...chooseNoteTreeEntries(first, visible, target, target, 'toggle')]).toEqual([])
    expect([...restrictNoteTreeSelection(new Set(visible), [visible[2]!])]).toEqual([visible[2]])
  })
})
