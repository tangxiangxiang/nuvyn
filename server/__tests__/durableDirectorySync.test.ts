import { randomUUID } from 'node:crypto'
import { promises as fs, type BigIntStats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncBundleDirectory } from '../noteBundleJournal.js'
import * as noteImportPlan from '../noteImportPlan.js'
import { recoverNoteImport } from '../noteImportTransaction.js'

const err = (code?: string) => Object.assign(new Error(code ?? 'uncoded failure'), code ? { code } : {})
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const originalInspect = noteImportPlan.inspectNoteImportFolder

let root: string
let parent: string
let plan: Awaited<ReturnType<typeof originalInspect>>
let db: Database.Database
let calls: string[]

const journalPresent = () => db.prepare('SELECT 1 FROM note_import_journal WHERE id = 1').get() !== undefined

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-directory-sync-')))
  parent = path.join(root, 'inbox')
  await fs.mkdir(parent)
  plan = await originalInspect(root, 'inbox')
  db = new Database(':memory:')
  db.pragma('synchronous = NORMAL')
  db.exec('CREATE TABLE note_import_journal (id INTEGER PRIMARY KEY, manifest TEXT NOT NULL)')
  db.prepare('INSERT INTO note_import_journal VALUES (1, ?)').run(JSON.stringify({
    version: 2, id: randomUUID(), folder: 'inbox',
    directory: plan.generation, ancestors: plan.resolution.identities, files: [],
  }))
  calls = []
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', originalPlatform)
  vi.restoreAllMocks()
  db?.close()
  if (root) await fs.rm(root, { force: true, recursive: true })
})

type Faults = {
  open?: Error
  stat?: Error
  identity?: 'dev' | 'ino' | 'birthtimeNs' | 'isDirectory' | 'isSymbolicLink'
  sync?: Error
  post?: Error
  close?: Error
}

function instrument(faults: Faults) {
  const fsOpen = fs.open.bind(fs)
  const actual = awaitableStat()
  let parentChecks = 0
  vi.spyOn(noteImportPlan, 'inspectNoteImportFolder').mockImplementation(async (vault, folder) => {
    calls.push('validate')
    if (++parentChecks === 2 && faults.post) throw faults.post
    return originalInspect(vault, folder)
  })
  const stat = vi.fn(async (options: unknown) => {
    calls.push('stat')
    expect(options).toStrictEqual({ bigint: true })
    if (faults.stat) throw faults.stat
    const observed = await actual
    const identity = faults.identity
    if (identity === 'isDirectory') observed.isDirectory = () => false
    else if (identity === 'isSymbolicLink') observed.isSymbolicLink = () => true
    else if (identity) observed[identity] += 1n
    return observed
  })
  const sync = vi.fn(async () => {
    calls.push('sync')
    if (faults.sync) throw faults.sync
  })
  const close = vi.fn(async () => {
    calls.push('close')
    // The coordinator must not clear the Journal while the descriptor is held.
    expect(journalPresent()).toBe(true)
    expect(db.pragma('synchronous', { simple: true })).toBe(1)
    if (faults.close) throw faults.close
  })
  vi.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
    if (target !== parent) return fsOpen(target, flags, mode)
    calls.push('open')
    expect(flags).toBe('r')
    if (faults.open) throw faults.open
    return { stat, sync, close } as unknown as Awaited<ReturnType<typeof fs.open>>
  })
  return { close }
}

function awaitableStat(): Promise<BigIntStats> {
  return fs.lstat(parent, { bigint: true })
}

const full = ['open', 'stat', 'sync', 'post', 'close']
const openOnly = ['open']
const statOnly = ['open', 'stat', 'close']
const syncFailure = ['open', 'stat', 'sync', 'close']

describe.each(['Import', 'Bundle'] as const)('%s strict directory synchronization contract', domain => {
  const invoke = () => domain === 'Import'
    ? recoverNoteImport(root, db)
    : syncBundleDirectory(parent, plan.generation)

  async function run(platform: NodeJS.Platform, faults: Faults, trace: string[], result?: Error | 'identity') {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform })
    const { close } = instrument(faults)
    if (result === 'identity') {
      const promise = invoke()
      if (domain === 'Import') {
        await expect(promise).rejects.toBeInstanceOf(noteImportPlan.NoteImportError)
        await expect(promise).rejects.toMatchObject({ code: 'stale', status: 409 })
      } else {
        await expect(promise).rejects.toMatchObject({ name: 'Error', message: 'Bundle directory replaced' })
      }
    } else if (result) await expect(invoke()).rejects.toBe(result)
    else await expect(invoke()).resolves.toBeUndefined()
    const expected = trace.flatMap(step => step === 'post' ? (domain === 'Import' ? ['validate'] : []) : [step])
    if (domain === 'Import') expected.unshift('validate')
    expect(calls).toEqual(expected)
    expect(close).toHaveBeenCalledTimes(trace.includes('close') ? 1 : 0)
    expect(journalPresent()).toBe(domain === 'Bundle' || result !== undefined)
    expect(db.pragma('synchronous', { simple: true })).toBe(1)
  }

  it('orders normal validation, read-only open, BigInt stat, sync and close', () => run('linux', {}, full))

  it.each(['EISDIR', 'EPERM', 'EACCES'])('skips only Windows open incompatibility %s', async code => {
    await run('win32', { open: err(code) }, openOnly)
  })

  it.each(['EISDIR', 'EPERM', 'EACCES', 'EIO', 'EMFILE', 'ENFILE', 'ENOMEM', 'ENOENT', undefined])(
    'propagates non-Windows open failure %s without stat, sync or close',
    async code => { const error = err(code); await run('linux', { open: error }, openOnly, error) },
  )
  it('propagates resource failures even on Windows', async () => {
    const error = err('EMFILE')
    await run('win32', { open: error }, openOnly, error)
  })

  it.each(['dev', 'ino', 'birthtimeNs', 'isDirectory', 'isSymbolicLink'] as const)(
    'rejects a descriptor mismatch (%s) without issuing fsync',
    identity => run('linux', { identity }, statOnly, 'identity'),
  )
  it.each(['EINVAL', 'EIO'])('does not classify descriptor stat %s as fsync incompatibility', async code => {
    const error = err(code)
    await run('linux', { stat: error }, statOnly, error)
  })
  it.each(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'])('continues only after a known unsupported fsync (%s)', code =>
    run('linux', { sync: err(code) }, full))
  it.each(['EPERM', 'EBADF'])('preserves the Windows-only sync behavior for %s', code =>
    run('win32', { sync: err(code) }, full))
  it.each(['EPERM', 'EBADF', 'EACCES', 'EIO', 'ENOSPC', 'ENOENT', 'ENOMEM', undefined])(
    'propagates fsync error %s without post-validation or journal removal',
    async code => { const error = err(code); await run('linux', { sync: error }, syncFailure, error) },
  )
  it('does not suppress a close error even when Windows accepts its errno at sync', async () => {
    const error = err('EPERM')
    await run('win32', { close: error }, full, error)
  })
  it('retains the finally error precedence', async () => {
    const error = err('EBADF')
    await run('linux', { stat: err('EIO'), close: error }, statOnly, error)
  })

  if (domain === 'Import') {
    it.each([undefined, 'EINVAL'])('runs post-validation before close even after accepted fsync error %s', async code => {
      const post = err('EINVAL')
      await run('linux', { sync: code ? err(code) : undefined, post }, full, post)
    })
    it('retains close precedence over a second path-validation error', async () => {
      const close = err('EIO')
      await run('linux', { post: err('EINVAL'), close }, full, close)
    })
  }
})

describe('real filesystem at strict directory sync boundaries', () => {
  it('opens a real directory, syncs it and clears the v2 recovery row on success', async () => {
    await recoverNoteImport(root, db)
    expect(journalPresent()).toBe(false)
    expect(db.pragma('synchronous', { simple: true })).toBe(1)
  })
  it.skipIf(process.platform === 'win32')('rejects a replaced directory at the same Bundle path', async () => {
    await fs.rename(parent, path.join(root, 'previous'))
    await fs.mkdir(parent)
    await expect(syncBundleDirectory(parent, plan.generation)).rejects.toThrow('Bundle directory replaced')
    await expect(fs.readdir(root)).resolves.toEqual(expect.arrayContaining(['previous', 'inbox']))
  })
  it.skipIf(process.platform === 'win32')('keeps the recovery row when the path changes after real fsync', async () => {
    const fsOpen = fs.open.bind(fs)
    vi.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
      const handle = await fsOpen(target, flags, mode)
      if (target !== parent || flags !== 'r') return handle
      const sync = handle.sync.bind(handle)
      vi.spyOn(handle, 'sync').mockImplementationOnce(async () => {
        await sync()
        await fs.rename(parent, path.join(root, 'previous'))
        await fs.mkdir(parent)
      })
      return handle
    })
    await expect(recoverNoteImport(root, db)).rejects.toMatchObject({ code: 'stale', status: 409 })
    expect(journalPresent()).toBe(true)
  })
})
