import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { resolveExistingMasterKey } from '../ai/settings.js'
import { captureSourceMasterKey } from '../migration/sourceMasterKey.js'
import { checkTargetKey } from '../migration/restore.js'
import { instanceMasterKeyFiles, resolveManagedStorage, servingMasterKeySource } from '../storageLayout.js'
import { NUVYN_MASTER_KEY_FILE_NAME } from '../technicalNamespace.js'

it('shares live key precedence and keeps unspecified offline and candidate roots isolated', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-source-key-'))
  try {
    const env = { NUVYN_STORAGE_LAYOUT: 'managed' }
    const managed = resolveManagedStorage(env, cwd)!
    const managedFiles = instanceMasterKeyFiles(env, cwd)
    const legacy = instanceMasterKeyFiles({}, cwd)
    expect(legacy.primary).toBe(managedFiles.historical)
    const rootValue = Buffer.alloc(32, 11)
    const activeValue = Buffer.alloc(32, 22)
    const explicitValue = Buffer.alloc(32, 33)
    const externalValue = Buffer.alloc(32, 44)
    const externalFile = path.join(cwd, 'external')
    const keyText = (value: Buffer) => value.toString('base64') + '\n'
    await mkdir(managed.data, { recursive: true })
    await writeFile(legacy.primary, keyText(rootValue))
    await writeFile(externalFile, keyText(externalValue))
    expect(resolveExistingMasterKey({}, legacy)).toEqual(rootValue)
    expect(captureSourceMasterKey({}, managed.dataMount).key).toEqual(rootValue)
    expect(captureSourceMasterKey({}, managed.data).key).toBeUndefined()
    // A keyless isolated restore cannot borrow the key next to its Data root.
    expect(() => checkTargetKey(managed.data, {})).not.toThrow()
    expect(() => checkTargetKey(managed.data, { NUVYN_MASTER_KEY_FILE: externalFile }))
      .toThrow('restore-target-master-key-mismatch')
    const source = servingMasterKeySource(managed, env, cwd)
    const fallback = captureSourceMasterKey(source, managed.data)
    expect(fallback.key).toEqual(rootValue)
    fallback.assertUnchanged()
    await writeFile(managedFiles.primary, keyText(activeValue))
    expect(() => fallback.assertUnchanged()).toThrow('master-key-source-changed')
    expect(resolveExistingMasterKey(env, managedFiles)).toEqual(activeValue)
    expect(captureSourceMasterKey(source, managed.data).key).toEqual(activeValue)
    const external = servingMasterKeySource(managed, { ...env, NUVYN_MASTER_KEY_FILE: externalFile }, cwd)
    expect(captureSourceMasterKey(external, managed.data).key).toEqual(externalValue)
    const explicit = servingMasterKeySource(managed, {
      ...env, NUVYN_MASTER_KEY: explicitValue.toString('hex'), NUVYN_MASTER_KEY_FILE: externalFile,
    }, cwd)
    expect(captureSourceMasterKey(explicit, managed.data).key).toEqual(explicitValue)
    await writeFile(path.join(managed.data, NUVYN_MASTER_KEY_FILE_NAME), 'invalid synthetic key')
    expect(() => resolveExistingMasterKey(env, managedFiles)).toThrow(/exactly 32 bytes/)
    expect(() => captureSourceMasterKey(source, managed.data)).toThrow(/exactly 32 bytes/)
    expect(await readFile(legacy.primary, 'utf8')).toBe(keyText(rootValue))
    expect(await readFile(externalFile, 'utf8')).toBe(keyText(externalValue))
  } finally { await rm(cwd, { recursive: true, force: true }) }
})
