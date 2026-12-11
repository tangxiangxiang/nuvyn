import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertNotManagedStorage, prepareManagedStorage } from '../migration/managedStorage.js'
import { resolveManagedStorage } from '../storageLayout.js'

let dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0).reverse()) await rm(dir, { recursive: true, force: true })
})

async function mountPair() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-managed-test-'))
  dirs.push(cwd)
  const control = path.join(cwd, 'migration', 'state')
  const roots = resolveManagedStorage({ NUVYN_STORAGE_LAYOUT: 'managed', NUVYN_MIGRATION_RESTORE_CONTROL_DIR: control }, cwd)!
  for (const dir of [roots.vaultMount, roots.dataMount, path.dirname(control)]) await mkdir(dir, { mode: 0o700, recursive: true })
  return roots
}

describe('storage layout selection', () => {
  it('keeps legacy opt-out and rejects ambiguous overrides', () => {
    expect(resolveManagedStorage({})).toBeUndefined()
    expect(resolveManagedStorage({ NUVYN_STORAGE_LAYOUT: 'legacy' })).toBeUndefined()
    expect(() => resolveManagedStorage({ NUVYN_STORAGE_LAYOUT: 'unknown' })).toThrow('invalid-storage-layout')
    expect(() => resolveManagedStorage({ NUVYN_STORAGE_LAYOUT: 'managed', VAULT_DIR: '/legacy' }))
      .toThrow('managed-storage-path-override-not-supported')
    expect(() => resolveManagedStorage({ NUVYN_STORAGE_LAYOUT: 'managed', NUVYN_E2E_DB_PATH: '/legacy.nuvyn' }))
      .toThrow('managed-storage-path-override-not-supported')
  })
})

describe.skipIf(process.platform !== 'linux' || !process.getuid?.())('managed storage provisioning', () => {
  it('restarts the identical mount pair and keeps existing data unchanged', async () => {
    const roots = await mountPair()
    await prepareManagedStorage(roots)
    await writeFile(path.join(roots.vault, 'note.md'), '# still here')
    await writeFile(path.join(roots.data, 'database-fixture'), 'data root')
    await prepareManagedStorage(roots)
    expect(await readFile(path.join(roots.vault, 'note.md'), 'utf8')).toBe('# still here')
    expect(await readFile(path.join(roots.data, 'database-fixture'), 'utf8')).toBe('data root')
    expect((await lstat(path.dirname(roots.vault))).mode & 0o777).toBe(0o700)
    await expect(assertNotManagedStorage([roots.vaultMount, roots.dataMount]))
      .rejects.toThrow('managed-storage-volume-requires-managed-layout')
  })

  it('rejects a legacy volume instead of opening a clean replacement', async () => {
    const roots = await mountPair()
    await writeFile(path.join(roots.dataMount, 'nuvyn.db'), 'existing database')
    await expect(prepareManagedStorage(roots)).rejects.toThrow('managed-storage-requires-fresh-volumes')
    expect(await readdir(roots.vaultMount)).toEqual([])
    expect(await readFile(path.join(roots.dataMount, 'nuvyn.db'), 'utf8')).toBe('existing database')
  })

  it('rejects a replaced parent or missing active root', async () => {
    const roots = await mountPair()
    const different = await mountPair()
    await prepareManagedStorage(roots)
    await prepareManagedStorage(different)
    await expect(prepareManagedStorage({ ...roots, dataMount: different.dataMount, data: different.data }))
      .rejects.toThrow('managed-storage-pair-mismatch')
    await rename(roots.vault, path.join(path.dirname(roots.vault), 'preserved'))
    await expect(prepareManagedStorage(roots)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(roots.vault)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
