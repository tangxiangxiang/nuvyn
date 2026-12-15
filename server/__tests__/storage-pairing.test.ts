import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile, link } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { captureDurableDirectoryIdentity } from '../durableDirectoryIdentity.js'
import { enrollStoragePairing, inspectStoragePairing, isFreshStorage, PAIRING_VAULT_PATH, prepareStoragePairingForStartup, recoverStoragePairing } from '../migration/pairing.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'

async function fixture(run: (f: { db: Database.Database; vault: string; data: string; marker: string }) => Promise<void>) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'pairing-fixture-'))
  const data = path.join(parent, 'data'), vault = path.join(parent, 'vault')
  const db = new Database(':memory:')
  const owner = await acquireInstanceWriterOwnership(vault, data)
  try {
    db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    await run({ db, vault, data, marker: path.join(vault, PAIRING_VAULT_PATH) })
  } finally {
    db.close()
    await owner.release()
    await rm(parent, { recursive: true, force: true })
  }
}

describe('stable storage pairing', () => {
  it('pairs truly empty roots once and preserves identity after moving a paired Vault', async () => fixture(async ({ db, vault, data, marker }) => {
    expect(await isFreshStorage(vault, data)).toBe(true)
    expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'unpaired' })
    const identity = await enrollStoragePairing(db, vault, data, 'new-instance')
    expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual(identity)
    expect(await isFreshStorage(vault, data)).toBe(false)
    await expect(enrollStoragePairing(db, vault, data, 'new-instance')).rejects.toMatchObject({ code: 'storage-pairing-not-unpaired' })
    const moved = path.join(path.dirname(vault), 'other-path')
    // Release is performed by the fixture; move back before shutdown.
    await rename(vault, moved)
    try {
      expect(await inspectStoragePairing(db, moved)).toEqual({ state: 'paired', identity })
    } finally { await rename(moved, vault) }
  }))

  it('does not pair legacy content or infer a match from one side', async () => fixture(async ({ db, vault, data, marker }) => {
    await mkdir(path.join(vault, 'inbox'))
    expect(await isFreshStorage(vault, data)).toBe(false)
    await recoverStoragePairing(db, vault, data)
    expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'unpaired' })
    const identity = { id: randomUUID(), origin: 'verified-backup' }
    await writeFile(marker, JSON.stringify(identity))
    expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'incomplete' })
    await recoverStoragePairing(db, vault, data)
    expect(db.prepare('SELECT value FROM settings').all()).toEqual([])
    db.prepare('INSERT INTO settings VALUES (?, ?)').run('storage.pairing', JSON.stringify({ ...identity, id: randomUUID() }))
    expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'mismatched' })
  }))

  for (const interrupted of ['before-file', 'during-stage', 'after-link', 'after-publish', 'conflict'] as const) {
    it('handles an interrupted initialization: ' + interrupted, async () => fixture(async ({ db, vault, data, marker }) => {
      const identity = { id: randomUUID(), origin: 'new-instance' }
      const pending = { identity, expected: 'unpaired', database: null, vault: await captureDurableDirectoryIdentity(vault), data: await captureDurableDirectoryIdentity(data) }
      db.prepare('INSERT INTO settings VALUES (?, ?)').run('storage.pairing.pending', JSON.stringify(pending))
      const temporary = marker + '.' + identity.id + '.pending'
      if (interrupted === 'during-stage') await writeFile(temporary, '{"id":"')
      if (interrupted === 'after-link') {
        await writeFile(temporary, JSON.stringify(identity) + '\n')
        await link(temporary, marker)
      }
      if (interrupted === 'after-publish') await writeFile(marker, JSON.stringify(identity))
      if (interrupted === 'conflict') {
        const unrelated = JSON.stringify({ ...identity, id: randomUUID() })
        await writeFile(marker, unrelated)
        await expect(recoverStoragePairing(db, vault, data)).rejects.toMatchObject({ code: 'storage-pairing-mismatched' })
        expect(await readFile(marker, 'utf8')).toBe(unrelated)
        expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'incomplete' })
        return
      }
      expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'incomplete' })
      await recoverStoragePairing(db, vault, data)
      expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'paired', identity })
      await expect(readFile(temporary)).rejects.toMatchObject({ code: 'ENOENT' })
    }))
  }
})


describe('pairing process termination', () => {
  for (const [checkpoint, origin] of [
    ['journal-committed', 'new-instance'], ['vault-published', 'new-instance'],
    ['journal-committed', 'owner-enrolled'], ['vault-published', 'owner-enrolled'],
  ]) {
    it('finishes the exact ' + origin + ' intent after killing the writer at ' + checkpoint, async () => fixture(async ({ vault, data, marker }) => {
      const filename = path.join(data, 'pairing-test.db')
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
        import Database from 'better-sqlite3';
        import { enrollStoragePairing } from './server/migration/pairing.ts';
        const [filename, vault, data, checkpoint, origin] = process.argv.slice(1);
        const db = new Database(filename);
        db.pragma('journal_mode = WAL');
        db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
        await enrollStoragePairing(db, vault, data, origin, async (step) => {
          if (step !== checkpoint) return;
          console.log('ready');
          await new Promise(() => setInterval(() => {}, 1000));
        }, origin === 'owner-enrolled' ? { verifyFilesystem: async () => {}, assertDatabaseUnchanged: () => {} } : undefined);
      `, filename, vault, data, checkpoint, origin], { stdio: ['ignore', 'pipe', 'pipe'] })
      const lines = createInterface({ input: child.stdout })
      let stderr = ''
      child.stderr.on('data', chunk => { stderr += chunk })
      const exited = new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', () => resolve())
      })
      try {
        const first = await lines[Symbol.asyncIterator]().next()
        expect(first.value, stderr).toBe('ready')
        expect(child.kill('SIGKILL')).toBe(true)
        await exited
      } finally {
        lines.close()
        child.kill('SIGKILL')
        await exited
      }
      const db = new Database(filename, { fileMustExist: true })
      try {
        const intent = JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get('storage.pairing.pending') as string)
        expect(intent.identity.origin).toBe(origin)
        expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'incomplete' })
        await prepareStoragePairingForStartup(vault, data, filename, () => {
          throw new Error('startup recovery must not run application database initialization')
        })
        expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'paired', identity: intent.identity })
        expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual(intent.identity)
      } finally { db.close() }
    }))
  }
})


describe('startup pairing fence', () => {
  it.each(['invalid-marker', 'invalid-sql', 'unexplained-one-sided', 'mismatched', 'invalid-pending', 'marker-without-db'] as const)(
    'blocks %s before opening the application database', async kind => fixture(async ({ vault, data, marker }) => {
      const filename = path.join(data, 'startup.db')
      const record = { id: randomUUID(), origin: 'new-instance' }
      if (kind !== 'marker-without-db') {
        const db = new Database(filename)
        try {
          db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
          const key = kind === 'invalid-pending' ? 'storage.pairing.pending' : 'storage.pairing'
          db.prepare('INSERT INTO settings VALUES (?, ?)').run(key, kind === 'invalid-sql' || kind === 'invalid-pending' ? '{' : JSON.stringify(record))
        } finally { db.close() }
      }
      if (kind !== 'unexplained-one-sided') await writeFile(marker, kind === 'invalid-marker' ? '{'
        : JSON.stringify(kind === 'mismatched' ? { ...record, id: randomUUID() } : record))
      const before = await readFile(filename).catch(() => undefined)
      let opened = false
      const code = kind === 'mismatched' ? 'storage-pairing-mismatched'
        : kind === 'unexplained-one-sided' || kind === 'marker-without-db' ? 'storage-pairing-incomplete' : 'storage-pairing-unverified'
      await expect(prepareStoragePairingForStartup(vault, data, filename, () => {
        opened = true
        throw new Error('application database must remain closed')
      })).rejects.toMatchObject({ code })
      expect(opened).toBe(false)
      expect(await readFile(filename).catch(() => undefined)).toEqual(before)
    }),
  )

  it('allows legacy startup without adding a pairing marker', async () => fixture(async ({ vault, data, marker }) => {
    const filename = path.join(data, 'startup.db')
    const db = new Database(filename)
    try { db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)') }
    finally { db.close() }
    await expect(prepareStoragePairingForStartup(vault, data, filename, () => {
      throw new Error('the pairing guard does not initialize a legacy DB')
    })).resolves.toBeUndefined()
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  }))
})
