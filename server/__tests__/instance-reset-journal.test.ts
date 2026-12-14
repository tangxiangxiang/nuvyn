import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openResetJournal } from '../instanceReset/journal.js'
import { verifyWindowsResetDirectory } from '../instanceReset/windowsControl.js'

const temp: string[] = []
afterEach(async () => {
  for (const directory of temp.splice(0)) await rm(directory, { force: true, recursive: true })
})

it('persists authorization and exact phase progression across openings without overwriting an active reset', async () => {
  const control = await mkdtemp(path.join(await realpath(os.tmpdir()), 'nuvyn-reset-control-'))
  temp.push(control)
  if (process.platform === 'win32') await verifyWindowsResetDirectory(control, true)
  expect(await openResetJournal(control)).toBeUndefined()
  const id = randomUUID()
  const first = (await openResetJournal(control, true))!
  try {
    first.begin(id, '{"scope":"synthetic"}')
    expect(() => first.begin(randomUUID(), '{}')).toThrow('reset-in-progress')
    expect(() => first.advance({ id, phase: 'authorized' }, 'verified')).toThrow('reset-intent-invalid')
    first.advance({ id, phase: 'authorized' }, 'deleting')
  } finally { first.close() }

  const reopened = (await openResetJournal(control))!
  try {
    expect(reopened.read()).toMatchObject({ id, phase: 'deleting', payload: '{"scope":"synthetic"}' })
    expect(() => reopened.advance({ id: randomUUID(), phase: 'deleting' }, 'initializing')).toThrow('reset-intent-invalid')
    reopened.advance({ id, phase: 'deleting' }, 'initializing')
    reopened.advance({ id, phase: 'initializing' }, 'verified')
    reopened.advance({ id, phase: 'verified' }, 'completed')
    expect(() => reopened.begin(id, '{}')).toThrow('reset-in-progress')
    const next = randomUUID()
    reopened.begin(next, '{}')
    expect(reopened.read()).toMatchObject({ id: next, phase: 'authorized' })
  } finally { reopened.close() }
})
