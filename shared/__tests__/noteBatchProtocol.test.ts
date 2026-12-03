import { describe, expect, it } from 'vitest'
import { normalizeNoteBatchEntries } from '../noteBatchProtocol'

describe('Note batch selection', () => {
  it('removes duplicate and covered descendants, but preserves a file beside a same-name folder', () => {
    const folder = { kind: 'folder', path: 'inbox/java' } as const
    const file = { kind: 'file', path: 'inbox/java' } as const
    const side = { kind: 'file', path: 'inbox/java-other/topic' } as const
    expect(normalizeNoteBatchEntries([
      folder, { kind: 'folder', path: 'inbox/java/nested' }, file, folder,
      { kind: 'file', path: 'inbox/java/nested/topic' }, side,
    ])).toEqual([file, folder, side])
  })
})
