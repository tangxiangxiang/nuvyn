import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, expect, it } from 'vitest'
import { NoteTtsCache, noteTtsCacheKey } from '../speech/cache.js'
import { openApplicationDatabase } from '../db.js'
import { INSTANCE_GENERATION_SETTING } from '../auth/instanceGeneration.js'
import { ensureRepo } from '../history/repo.js'
import { planInPlaceReset, RESET_CONTROL_DIR } from '../instanceReset/plan.js'
import { openResetJournal } from '../instanceReset/journal.js'
import { recoverInPlaceReset } from '../instanceReset/offline.js'
import { verifyWindowsResetDirectory } from '../instanceReset/windowsControl.js'
import { enrollStoragePairing } from '../migration/pairing.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'

const cleanup: string[] = []
afterEach(async () => { for (const root of cleanup.splice(0)) await rm(root, { recursive: true, force: true }) })

it('binds both roots and current Owner and rejects unrelated data without changing the source', async () => {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'nuvyn-in-place-plan-'))
  cleanup.push(root)
  if (process.platform === 'win32') await verifyWindowsResetDirectory(root, true)
  const checkout = path.join(root, 'checkout')
  const vault = path.join(checkout, 'vault')
  const data = path.join(checkout, 'data')
  await mkdir(path.join(vault, 'inbox'), { recursive: true })
  await mkdir(data)
  const note = path.join(vault, 'inbox/owned.md')
  const control = path.join(data, RESET_CONTROL_DIR)
  const unrelated = path.join(data, 'external.backup')
  await writeFile(note, '# Managed note')
  await writeFile(unrelated, 'do not delete')
  const lease = await acquireInstanceWriterOwnership(vault, data)
  const db = openApplicationDatabase(path.join(data, 'nuvyn.db'))
  let plan: Awaited<ReturnType<typeof planInPlaceReset>> | undefined
  try {
    const pairing = await enrollStoragePairing(db, vault, data, 'new-instance')
    await ensureRepo(vault)
    db.exec(`INSERT INTO users(id,username,username_normalized,password_hash,created_at,updated_at) VALUES(1,'owner','owner','fixture',1,1);
      INSERT INTO auth_instance VALUES(1,1,1,1);
      INSERT INTO documents(id,path,title,created_at,updated_at) VALUES('note','inbox/owned','Managed note',1,1);`)
    const instance = randomUUID()
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(INSTANCE_GENERATION_SETTING, instance)
    db.close()
    const signal = new AbortController().signal
    await expect(planInPlaceReset({ checkout, vault, data }, signal)).rejects.toThrow('reset-storage-unrecognized-entry')
    expect(await readFile(unrelated, 'utf8')).toBe('do not delete')
    await rm(unrelated)
    const cache = new NoteTtsCache(() => data)
    const audio = Buffer.alloc(417)
    audio.set([0xff, 0xfb, 0x90, 0x64])
    const parameters = { format: 'mp3' }
    const identity = { profileId: 'fixture', profileVersion: 1, provider: 'fixture', baseURL: 'https://example.test' }
    await cache.get(1, 'fixture', undefined, parameters, identity, async () => audio)
    const hash = noteTtsCacheKey('fixture', parameters, identity)
    const bucket = 'cache/tts/user-1/' + hash.slice(0, 2)
    const mp3 = bucket + '/' + hash + '.mp3'
    const temp = bucket + '/' + hash + '.' + randomUUID() + '.tmp'
    await writeFile(path.join(data, temp), 'partial')
    const misplaced = path.join(data, bucket, (hash.startsWith('0') ? '1' : '0') + hash.slice(1) + '.mp3')
    await writeFile(misplaced, 'unrelated')
    await expect(planInPlaceReset({ checkout, vault, data }, signal)).rejects.toThrow('reset-storage-unrecognized-entry')
    expect(await readFile(misplaced, 'utf8')).toBe('unrelated')
    await rm(misplaced)
    plan = await planInPlaceReset({ checkout, vault, data }, signal)
    expect(plan).toMatchObject({ owner: 1, instance, pairing: pairing.id, vault: { root: vault }, data: { root: data } })
    expect(plan.data.entries.map(entry => entry.name)).toEqual(expect.arrayContaining([bucket, mp3, temp]))
    expect(plan.vault.entries).toContainEqual(expect.objectContaining({ kind: 'file', name: 'inbox/owned.md' }))
    expect(plan.vault.entries).not.toContainEqual(expect.objectContaining({ name: '.nuvyn/vault-writer.json' }))
    expect(await readFile(note, 'utf8')).toBe('# Managed note')
    await mkdir(control, { mode: 0o700 })
    if (process.platform === 'win32') await verifyWindowsResetDirectory(control, true)
    const journal = (await openResetJournal(control, true))!
    try { journal.begin(randomUUID(), JSON.stringify(plan)) }
    finally { journal.close() }
    const job = { control, vault, data, tokenFor: () => 'synthetic-reset-capability-at-least-32', sync: async () => {} }
    await expect(recoverInPlaceReset(job, signal, async point => {
      if (point === 'initializing') throw new Error('synthetic checkpoint')
    })).rejects.toThrow('synthetic checkpoint')
    await expect(readFile(note)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(recoverInPlaceReset(job, signal)).resolves.toMatchObject({ phase: 'completed' })
    await expect(readFile(path.join(data, mp3))).rejects.toMatchObject({ code: 'ENOENT' })
    const fresh = new Database(path.join(data, 'nuvyn.db'), { readonly: true, fileMustExist: true })
    try {
      expect(fresh.prepare('SELECT COUNT(*) FROM users').pluck().get()).toBe(0)
      expect(fresh.prepare('SELECT value FROM settings WHERE key=?').pluck().get(INSTANCE_GENERATION_SETTING)).not.toBe(instance)
    } finally { fresh.close() }
    await writeFile(note, '# After reset')
    await expect(recoverInPlaceReset(job, signal)).resolves.toMatchObject({ phase: 'completed' })
    expect(await readFile(note, 'utf8')).toBe('# After reset')
  } finally { if (db.open) db.close(); await lease.release() }
}, process.platform === 'win32' ? 30_000 : undefined)
