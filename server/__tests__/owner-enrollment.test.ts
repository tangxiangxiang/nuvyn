import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { STORAGE_ENROLLMENT_APPLY, STORAGE_ENROLLMENT_BACKUP, STORAGE_ENROLLMENT_STATUS } from '../../shared/dataIntegrity.js'
import { applyLegacyLedgerSchema } from './helpers/legacyLedgerSchema.js'
import { checkDatabase, SCHEMA_VERSION } from '../migration/database.js'
import { authBoundary } from '../auth/middleware.js'
import { hashPassword } from '../auth/password.js'
import { createSession } from '../auth/session.js'
import { instanceWriteBoundary } from '../migration/barrier.js'
import { checkedManifest, exportPackage, stagePreEnrollmentBackup, stageRestorePackage, verifyPackage } from '../migration/package.js'
import { inspectStoragePairing } from '../migration/pairing.js'
import { createOwnerEnrollmentRoutes } from '../routes/ownerEnrollment.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth.js'

const origin = 'http://127.0.0.1:3000'
const password = 'fixture-owner-password-for-tests'
const backupPassword = 'fixture-archive-password-for-tests'
const signal = new AbortController().signal
const legacyWithBody = 'diary/2026-11-03'
const legacyWithoutBody = 'diary/2000-04-04'
const legacyBackupBytes = '# Synthetic legacy Diary body; preserve it exactly\n'

describe('owner enrollment over the production HTTP boundaries', () => {
  let root: string, vault: string, data: string, work: string
  let db: Database.Database
  let ownership: Awaited<ReturnType<typeof acquireInstanceWriterOwnership>>
  let auth: ReturnType<typeof createAuthenticatedTestContext>
  let app: Hono
  let archive: Uint8Array<ArrayBuffer>
  let planId: string
  let imageId: string

  function request(url: string, init: RequestInit = {}, cookie = auth.cookie, requestOrigin = origin) {
    const headers = new Headers(init.headers)
    if (cookie) headers.set('Cookie', cookie)
    if (requestOrigin) headers.set('Origin', requestOrigin)
    return app.request(origin + url, { ...init, method: 'POST', headers })
  }

  function prepare(ownerPassword = password) {
    return request(STORAGE_ENROLLMENT_BACKUP, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerPassword, backupPassword, confirmed: true, externalWritersPaused: true }),
    })
  }

  function apply({ bytes = archive, saved = true, ownerPassword = password, cookie = auth.cookie, id = planId } = {}) {
    return request(STORAGE_ENROLLMENT_APPLY, {
      headers: { 'Content-Type': 'application/octet-stream', 'X-Nuvyn-Enrollment-Id': id,
        'X-Nuvyn-Owner-Password': encodeURIComponent(ownerPassword), 'X-Nuvyn-Backup-Saved': String(saved),
        'X-Nuvyn-Enrollment-Confirmed': 'true', 'X-Nuvyn-External-Writers-Paused': 'true' },
      body: bytes,
    }, cookie)
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-owner-enroll-'))
    vault = path.join(root, 'vault')
    data = path.join(root, 'data')
    work = path.join(root, 'work')
    await mkdir(path.join(vault, 'inbox'), { recursive: true })
    await mkdir(data, { mode: 0o700 })
    await mkdir(work, { mode: 0o700 })
    ownership = await acquireInstanceWriterOwnership(vault, data)
    db = new Database(path.join(data, 'nuvyn.db'))
    db.pragma('journal_mode = WAL')
    applyLegacyLedgerSchema(db)
    expect(() => checkDatabase(db, 67)).toThrow('database-structure-mismatch')
    const ledgerSettings = db.prepare('SELECT * FROM ledger_settings').get()
    auth = createAuthenticatedTestContext({ db, origin, passwordHash: await hashPassword(password) })
    expect(checkDatabase(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT * FROM ledger_settings').get()).toEqual(ledgerSettings)
    db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run('fixture-doc', 'inbox/gone', 'Missing', 1, 1)
    const insertLegacy = db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
    insertLegacy.run('legacy-present', legacyWithBody, 'Legacy fixture', 1, 1)
    insertLegacy.run('legacy-absent', legacyWithoutBody, 'Legacy fixture without file', 1, 1)
    await mkdir(path.join(vault, 'diary'))
    await writeFile(path.join(vault, legacyWithBody + '.md'), legacyBackupBytes)
    imageId = randomUUID()
    db.prepare(`INSERT INTO note_image_identity (vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime)
      VALUES (?,?,?,'image/png',7,?,'1','2','3')`).run('a'.repeat(64), 'attachments/images/' + imageId + '.png', imageId, 'b'.repeat(64))
    await writeFile(path.join(vault, 'inbox/keep.md'), '# Keep this Note')
    app = new Hono()
    app.use('/api/*', instanceWriteBoundary)
    app.use('/api/*', authBoundary)
    app.route('/', createOwnerEnrollmentRoutes({ vault: () => vault, data: () => data, db: () => db, workspace: () => work }))

    expect((await request(STORAGE_ENROLLMENT_STATUS, {}, '', origin)).status).toBe(401)
    expect((await request(STORAGE_ENROLLMENT_STATUS, {}, auth.cookie, 'http://example.invalid')).status).toBe(403)
    expect(await (await request(STORAGE_ENROLLMENT_STATUS)).json()).toMatchObject({ state: 'unpaired', available: true })
    expect((await prepare('wrong-owner-password')).status).toBe(401)
    const other = createSession(db, auth.userId)
    const otherCookie = auth.runtime.config.cookie.name + '=' + other.rawToken
    const response = await prepare()
    expect(response.status, response.status === 200 ? '' : await response.clone().text()).toBe(200)
    archive = new Uint8Array(await response.arrayBuffer())
    planId = response.headers.get('X-Nuvyn-Enrollment-Id')!
    expect(archive.byteLength).toBe(Number(response.headers.get('content-length')))
    expect(archive.byteLength).toBeGreaterThan(52)
    expect((await apply({ cookie: otherCookie })).status).toBe(409)
    expect((await apply({ saved: false })).status).toBe(409)
    expect((await apply({ ownerPassword: 'wrong-owner-password' })).status).toBe(401)
    const altered = archive.slice()
    altered[altered.length - 1] ^= 1
    expect(await (await apply({ bytes: altered })).json()).toMatchObject({ code: 'storage-enrollment-backup-mismatch' })
  })

  afterAll(async () => {
    if (auth) closeAuthTestContext(auth)
    db?.close()
    await ownership?.release()
    if (root) await rm(root, { force: true, recursive: true })
  })

  it('authenticates a backup that preserves both old registrations and only the existing Diary Markdown', async () => {
    const filename = path.join(root, 'downloaded.nuvyn-enrollment-backup')
    const stage = path.join(root, 'pre-enrollment-stage')
    await mkdir(stage, { mode: 0o700 })
    await writeFile(filename, archive)
    const saved = await stagePreEnrollmentBackup(filename, stage, Buffer.from(backupPassword), signal)
    expect(saved.manifest.findings).toEqual(expect.arrayContaining([legacyWithBody, legacyWithoutBody].map(resource =>
      expect.objectContaining({ domain: 'note', code: 'document-path-invalid', resource }))))
    expect(await readFile(path.join(saved.root, 'vault', legacyWithBody + '.md'), 'utf8')).toBe(legacyBackupBytes)
    await expect(readFile(path.join(saved.root, 'vault', legacyWithoutBody + '.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    const backupDb = new Database(path.join(saved.root, 'data/nuvyn.db'), { readonly: true, fileMustExist: true })
    try {
      expect(backupDb.prepare("SELECT * FROM documents WHERE id LIKE 'legacy-%' ORDER BY id").all())
        .toEqual(db.prepare("SELECT * FROM documents WHERE id LIKE 'legacy-%' ORDER BY id").all())
    } finally { backupDb.close() }
  })

  it('does not treat a directory at an old Diary Markdown path as an absent body', async () => {
    const fakeBody = path.join(vault, legacyWithoutBody + '.md')
    await mkdir(fakeBody)
    try {
      const refused = await prepare()
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ code: 'invalid-legacy-diary-registration' })
      expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'unpaired' })
    } finally { await rm(fakeBody, { recursive: true }) }
  })

  it.each(['inbox/gone', legacyWithoutBody])('refuses enrollment after a file reappears at %s', async logicalPath => {
    const note = path.join(vault, logicalPath + '.md')
    await writeFile(note, '# An external writer restored me')
    try {
      const refused = await apply()
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ code: 'source-changed' })
      expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'unpaired' })
      expect(await readFile(note, 'utf8')).toContain('restored me')
    } finally { await unlink(note) }
  })

  describe('after Owner enrollment', () => {
    let result: { identity: { id: string; origin: string }; integrity: { issues: unknown[] } }
    beforeAll(async () => {
      const response = await apply()
      expect(response.status, await response.clone().text()).toBe(200)
      result = await response.json()
    })

    it('stores a distinct origin without removing business records and rejects a second enrollment', async () => {
      expect(result.identity).toMatchObject({ origin: 'owner-enrolled' })
      expect(result.integrity.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'document-file-missing' }),
        expect.objectContaining({ code: 'foreign-vault-registration' }),
        expect.objectContaining({ code: 'document-path-invalid', resource: legacyWithBody }),
        expect.objectContaining({ code: 'document-path-invalid', resource: legacyWithoutBody }),
      ]))
      expect(await inspectStoragePairing(db, vault)).toEqual({ state: 'paired', identity: result.identity })
      expect(db.prepare('SELECT resource_id FROM note_image_identity').pluck().get()).toBe(imageId)
      expect(await readFile(path.join(vault, 'inbox/keep.md'), 'utf8')).toBe('# Keep this Note')
      expect(await readFile(path.join(vault, legacyWithBody + '.md'), 'utf8')).toBe(legacyBackupBytes)
      expect(db.prepare("SELECT count(*) FROM documents WHERE id LIKE 'legacy-%'").pluck().get()).toBe(2)
      expect((await apply()).status).toBe(409)
      expect((await prepare()).status).toBe(409)
    })

    it('continues blocking both migration modes while legacy Diary registrations remain', async () => {
      await writeFile(path.join(vault, 'inbox/gone.md'), '# Restored by the fixture')
      db.prepare('DELETE FROM note_image_identity WHERE resource_id=?').run(imageId)
      await ownership.release()
      const options = { workspace: work, output: path.join(work, 'export.nuvyn'), password: Buffer.from(backupPassword), signal,
        source: { vault, data, masterKeyEnv: {}, offlineConfirmed: true } }
      try {
        await expect(exportPackage(options)).rejects.toMatchObject({ code: 'migration-integrity-blocked' })
        await expect(exportPackage({ ...options, confirmedPartialIssueIds: ['d'.repeat(24)] }))
          .rejects.toMatchObject({ code: 'migration-integrity-blocked' })
      } finally { ownership = await acquireInstanceWriterOwnership(vault, data) }
    })

    it('verifies and stages a complete v5 archive with the original Owner-enrolled identity', async () => {
      // Resolve only synthetic rows for this fixture; Owner enrollment itself does not remove them.
      db.prepare("DELETE FROM documents WHERE id IN ('legacy-present', 'legacy-absent')").run()
      const identity = (await inspectStoragePairing(db, vault)).identity
      await ownership.release()
      const options = { workspace: work, output: path.join(work, 'eligible.nuvyn'), password: Buffer.from(backupPassword), signal,
        source: { vault, data, masterKeyEnv: {}, offlineConfirmed: true } }
      try {
        await exportPackage(options)
        const manifest = await verifyPackage(options.output, work, options.password, signal)
        expect(manifest).toMatchObject({ version: 5, schemaVersion: SCHEMA_VERSION, pairing: { origin: 'owner-enrolled' } })
        expect(() => checkedManifest(Buffer.from(JSON.stringify({ ...manifest, version: 3 }))))
          .toThrow('invalid-package-manifest')
        const stage = path.join(root, 'stage')
        await mkdir(stage, { mode: 0o700 })
        const result = await stageRestorePackage(options.output, stage, options.password, signal, {})
        const restored = new Database(path.join(result.directory, 'data/nuvyn.db'), { readonly: true })
        try { expect(await inspectStoragePairing(restored, path.join(result.directory, 'vault'))).toEqual({ state: 'paired', identity }) }
        finally { restored.close() }
      } finally { ownership = await acquireInstanceWriterOwnership(vault, data) }
    })
  })
})
