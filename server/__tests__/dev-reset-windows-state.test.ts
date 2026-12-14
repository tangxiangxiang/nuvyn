import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import {
  deleteWindowsResetRecord, initializeWindowsResetState, publishWindowsResetRecord,
  readWindowsResetRecord, readWindowsResetSelection, selectWindowsResetGeneration, windowsResetMasterKeyFingerprint, windowsResetRoots,
} from '../migration/devResetWindows.js'

const fixtures: string[] = []
afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nuvyn-reset-selector-test-')))
  fixtures.push(root)
  const id = randomUUID()
  const original = windowsResetRoots(root)
  const next = windowsResetRoots(root, id)
  const control = path.join(root, 'control')
  for (const dir of [original.vault, original.data, next.vault, next.data, control]) await mkdir(dir, { recursive: true })
  const database = path.join(next.data, 'nuvyn.db')
  await writeFile(database, 'candidate-placeholder')
  await initializeWindowsResetState(root, control)
  return { root, id, original, next, control, database, selector: path.join(control, 'development-reset.sqlite') }
}

describe('Windows reset selector and control records', () => {
  it('selects a complete generation once without touching the old pair', async () => {
    const { root, original, next, control, id } = await fixture()
    expect(await readWindowsResetSelection(root, control)).toEqual({ id: null, roots: original })
    await selectWindowsResetGeneration(root, control, id)
    expect(await readWindowsResetSelection(root, control)).toEqual({ id, roots: next })
    await expect(selectWindowsResetGeneration(root, control, id)).rejects.toThrow('cutover-control-already-used')
    expect((await lstat(original.vault)).isDirectory()).toBe(true)
    expect((await lstat(original.data)).isDirectory()).toBe(true)
  })

  it('does not create a missing selector or fall back from a substituted database', async () => {
    const { root, control, id, database, selector } = await fixture()
    await selectWindowsResetGeneration(root, control, id)
    await rename(database, database + '.held')
    await writeFile(database, 'candidate-placeholder')
    await expect(readWindowsResetSelection(root, control)).rejects.toThrow('dev-reset-active-storage-identity-mismatch')
    await rename(selector, selector + '.held')
    await expect(readWindowsResetSelection(root, control)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(selector)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses a changed or missing active master key', async () => {
    const { next } = await fixture()
    const filename = path.join(next.data, '.nuvyn-master-key')
    await writeFile(filename, Buffer.alloc(32, 37).toString('base64'))
    const expected = windowsResetMasterKeyFingerprint({}, next.data)
    expect(windowsResetMasterKeyFingerprint({}, next.data, expected)).toBe(expected)
    await writeFile(filename, Buffer.alloc(32, 38).toString('base64'))
    expect(() => windowsResetMasterKeyFingerprint({}, next.data, expected)).toThrow('dev-reset-active-master-key-mismatch')
    await rm(filename)
    expect(() => windowsResetMasterKeyFingerprint({}, next.data, expected)).toThrow('dev-reset-active-master-key-mismatch')
  })

  it('rejects extra schema objects and only removes an exact unarmed record', async () => {
    const { control, selector } = await fixture()
    await publishWindowsResetRecord(control, 'intent', 'proof')
    await expect(publishWindowsResetRecord(control, 'intent', 'replacement')).rejects.toThrow()
    await expect(deleteWindowsResetRecord(control, 'intent', 'replacement')).rejects.toThrow('reset-plan-stale')
    expect(await readWindowsResetRecord(control, 'intent', 5)).toBe('proof')
    await deleteWindowsResetRecord(control, 'intent', 'proof')
    expect(await readWindowsResetRecord(control, 'intent', 10)).toBeNull()
    const db = new Database(selector)
    try { db.exec('CREATE TABLE unknown(extra)') } finally { db.close() }
    await expect(readWindowsResetRecord(control, 'intent', 10)).rejects.toThrow('dev-reset-windows-state-invalid')
  })
})
