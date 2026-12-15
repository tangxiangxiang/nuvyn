import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openResetJournal } from '../instanceReset/journal.js'
import { verifyWindowsResetDirectory } from '../instanceReset/windowsControl.js'
import { recoverResetForLauncher, refuseIncompleteInPlaceReset } from '../instanceReset/runtime.js'
import { resetControlPath } from '../instanceReset/paths.js'

const temp: string[] = []
afterEach(async () => {
  for (const directory of temp.splice(0)) await rm(directory, { force: true, recursive: true })
})

it('allows startup with unused reset control, but refuses ambiguous or incomplete journal state', async () => {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'nuvyn-reset-control-'))
  temp.push(root)
  const data = path.join(root, 'data')
  const control = resetControlPath(data)
  await mkdir(path.dirname(control), { recursive: true, mode: 0o700 })
  // On Windows this inherits normal ACLs; on POSIX it is not private.
  await mkdir(control, { mode: 0o755 })
  const scope = { checkout: root, data, vault: path.join(root, 'absent-vault'), env: {} }
  const signal = new AbortController().signal
  await expect(recoverResetForLauncher(scope, signal)).resolves.toBeUndefined()
  await expect(refuseIncompleteInPlaceReset(data)).resolves.toBeUndefined()
  const orphan = path.join(control, 'instance-reset.sqlite-journal')
  await writeFile(orphan, 'orphaned reset sidecar')
  await expect(recoverResetForLauncher(scope, signal)).rejects.toThrow('reset-journal-invalid')
  await expect(refuseIncompleteInPlaceReset(data)).rejects.toThrow('reset-journal-invalid')
  await rm(orphan)
  if (process.platform !== 'win32') {
    await expect(openResetJournal(control, true)).rejects.toThrow('reset-control-unverified')
    await rm(control, { recursive: true })
    await mkdir(control, { mode: 0o700 })
  } else await verifyWindowsResetDirectory(control, true)
  const journal = (await openResetJournal(control, true))!
  try { journal.begin(randomUUID(), '{}') }
  finally { journal.close() }
  await expect(refuseIncompleteInPlaceReset(data)).rejects.toThrow('reset-forward-recovery-required')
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
