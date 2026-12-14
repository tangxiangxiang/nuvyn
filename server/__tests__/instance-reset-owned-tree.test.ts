import { lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { captureOwnedResetTree, deleteOwnedResetTree } from '../instanceReset/ownedTree.js'
import { rejectRetiredDevelopmentAdoption } from '../migration/retiredDevelopmentAdoption.js'

const temp: string[] = []
const signal = new AbortController().signal
const retained = (name: string) => name === '.nuvyn/writer-lock'
afterEach(async () => {
  for (const directory of temp.splice(0)) await rm(directory, { force: true, recursive: true })
})

async function fixture() {
  const base = await mkdtemp(path.join(await realpath(os.tmpdir()), 'nuvyn-owned-reset-'))
  temp.push(base)
  const root = path.join(base, 'vault')
  await mkdir(path.join(root, '.nuvyn'), { recursive: true })
  await mkdir(path.join(root, 'inbox'))
  await writeFile(path.join(root, '.nuvyn/writer-lock'), 'writer')
  await writeFile(path.join(root, 'inbox/note.md'), '# Note')
  const state = await captureOwnedResetTree(root, name => retained(name) ? 'retain'
    : name === '.nuvyn' ? 'container' : 'owned', signal)
  return { base, root, state }
}

describe('owned in-place reset inventory', () => {
  it('can resume deletion after a file is removed without removing original roots or retained files', async () => {
    const { root, state } = await fixture()
    await expect(deleteOwnedResetTree(state, retained, signal, async name => {
      if (name.endsWith('.md')) throw new Error('simulated stop')
    })).rejects.toThrow('simulated stop')
    await deleteOwnedResetTree(state, retained, signal)
    await deleteOwnedResetTree(state, retained, signal)
    expect((await lstat(root)).isDirectory()).toBe(true)
    expect(await readFile(path.join(root, '.nuvyn/writer-lock'), 'utf8')).toBe('writer')
    await expect(lstat(path.join(root, 'inbox'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses an unexpected or changed file before deleting any planned file', async () => {
    const { root, state } = await fixture()
    await writeFile(path.join(root, 'backup.nuvyn'), 'external backup')
    await expect(deleteOwnedResetTree(state, retained, signal)).rejects.toThrow('reset-storage-unrecognized-entry')
    await rm(path.join(root, 'backup.nuvyn'))
    expect(await readFile(path.join(root, 'inbox/note.md'), 'utf8')).toBe('# Note')
    await writeFile(path.join(root, 'inbox/note.md'), '# New!')
    await expect(deleteOwnedResetTree(state, retained, signal)).rejects.toThrow('reset-storage-content-changed')
  })

  it.runIf(process.platform === 'win32')('blocks changes to pending files and directories during deletion', async () => {
    const { root, base } = await fixture()
    const note = path.join(root, 'inbox/note.md')
    await writeFile(path.join(root, 'z.md'), 'first')
    const tree = await captureOwnedResetTree(root, name => retained(name) ? 'retain'
      : name === '.nuvyn' ? 'container' : 'owned', signal)
    const writer = await open(note, 'r+')
    try {
      await expect(deleteOwnedResetTree(tree, retained, signal)).rejects.toThrow('reset-windows-handle-unavailable')
      expect(await readFile(path.join(root, 'z.md'), 'utf8')).toBe('first')
    } finally { await writer.close() }
    let attempted = false
    await deleteOwnedResetTree(tree, retained, signal, async name => {
      if (name !== 'z.md') return
      attempted = true
      await expect(rename(root, path.join(base, 'other'))).rejects.toThrow()
      await expect(rename(path.join(root, 'inbox'), path.join(root, 'other'))).rejects.toThrow()
      await expect(rename(note, path.join(root, 'replacement'))).rejects.toThrow()
      await expect(writeFile(note, 'new')).rejects.toThrow()
    })
    expect(attempted).toBe(true)
  }, 20_000)

  it('cannot replay into a newly created storage root or a different checkout', async () => {
    const { base, root, state } = await fixture()
    await rename(root, path.join(base, 'archived'))
    await mkdir(root)
    await expect(deleteOwnedResetTree(state, retained, signal)).rejects.toThrow('reset-storage-identity-changed')
    await mkdir(path.join(base, '.nuvyn-dev-adoption'))
    await writeFile(path.join(base, '.nuvyn-dev-adoption', 'active.json'), 'old selector')
    await expect(rejectRetiredDevelopmentAdoption(base)).rejects.toThrow('retired-dev-adoption-active')
  })

  it('rejects an aliased root before inspecting the target', async () => {
    const { base, root, state } = await fixture()
    const alias = path.join(base, 'alias')
    await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(deleteOwnedResetTree({ ...state, root: alias }, retained, signal)).rejects.toThrow('reset-storage-unsafe-path')
    expect(await readFile(path.join(root, 'inbox/note.md'), 'utf8')).toBe('# Note')
  })
})
