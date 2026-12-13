import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { applyMigrations } from '../db.js'
import { readCleanupNote } from '../dataCleanupNotes.js'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import { CLEANUP_APPLY, CLEANUP_BACKUP, CLEANUP_PLAN, DATA_CLEANUP_PREVIEW_PATH, type HistoricalCleanupPreview } from '../../shared/dataIntegrity.js'
import { authBoundary } from '../auth/middleware.js'
import { hashPassword } from '../auth/password.js'
import { registerNoteImage } from '../attachments/trash.js'
import { recoverHistoricalImageCleanupCopy } from '../dataCleanupArchive.js'
import { scanDataIntegrity } from '../dataIntegrity.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { finalizeHistoryMetadataCapture, historicalBodySha, markHistoryMetadataCaptureCommitted, prepareHistoryMetadataCapture } from '../history/metadataRevisions.js'
import { ensureNuvynVaultId, run } from '../history/git.js'
import { instanceWriteBarrier, instanceWriteBoundary } from '../migration/barrier.js'
import { setServingMigrationWorkspace } from '../migration/onlineWorkspace.js'
import { exportPackage, verifyPackage } from '../migration/package.js'
import { enrollStoragePairing } from '../migration/pairing.js'
import { migrationEligibility } from '../migration/partialIntegrity.js'
import integrity from '../routes/dataIntegrity.js'
import repair from '../routes/dataRepair.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth.js'

let vault: string, data: string
vi.mock('../db.js', async original => ({ ...await original<typeof import('../db.js')>(), getDataDir: () => data }))
vi.mock('../paths.js', async original => ({ ...await original<typeof import('../paths.js')>(), get CONTENT_DIR() { return vault } }))

async function seedHistory(db: Database.Database) {
  const git = async (...args: string[]) => {
    const result = await run(vault, ['-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture',
      '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args])
    expect(result.status, result.stderr).toBe(0)
    return result.stdout.trim()
  }
  await git('init')
  const vaultId = await ensureNuvynVaultId(vault)
  const resource = 'inbox/doc4.md'
  const raw = '# Archived source\n\n[[related]]\n'
  await writeFile(path.join(vault, resource), raw)
  const capture = prepareHistoryMetadataCapture({ db, vaultId, expectedParentSha: null,
    paths: [resource], expectedHashes: { [resource]: historicalBodySha(raw) }, now: 1234 })
  await git('add', '--', resource)
  await git('commit', '-m', 'Synthetic record')
  const commitSha = await git('rev-parse', 'HEAD')
  const treeSha = await git('rev-parse', 'HEAD^{tree}')
  {
    await finalizeHistoryMetadataCapture({ db, repoRoot: vault, operationId: capture.operationId, commitSha, treeSha, parentSha: null })
    markHistoryMetadataCaptureCommitted({ db, operationId: capture.operationId, commitSha })
  }
  await unlink(path.join(vault, resource))
}

async function fixture(protectedRows: boolean) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nuvyn-cleanup-api-')))
  vault = path.join(root, 'vault')
  data = path.join(root, 'data')
  const workspace = path.join(root, 'work')
  const database = path.join(data, 'nuvyn.db')
  const signal = new AbortController().signal
  const origin = 'http://127.0.0.1:3000'
  const ownerPassword = 'synthetic-cleanup-owner'
  const backupPassword = 'synthetic-cleanup-archive'
  const password = Buffer.from(backupPassword)
  await Promise.all([vault, data, workspace, path.join(root, 'output')].map(dir => mkdir(dir, { mode: 0o700 })))
  await Promise.all(['inbox','literature','archive','attachments/images'].map(dir => mkdir(path.join(vault, dir), { recursive: true })))
  const lease = await acquireInstanceWriterOwnership(vault, data)
  const db = new Database(database)
  const auth = createAuthenticatedTestContext({ db, passwordHash: await hashPassword(ownerPassword) })
  setServingMigrationWorkspace({ directory: workspace, automatic: false })
  const app = new Hono()
  app.use('/api/*', instanceWriteBoundary)
  app.use('/api/*', authBoundary)
  app.route('/', integrity)
  app.route('/', repair)
  const post = (url: string, input = {}, from = origin) => app.request(origin + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, Origin: from }, body: JSON.stringify(input),
  })
  const json = async (url: string, input = {}) => {
    const res = await post(url, input)
    const result = await res.json()
    expect(res.status, JSON.stringify(result).slice(0, 500)).toBe(200)
    return result
  }
  let released = false
  try {
    await enrollStoragePairing(db, vault, data, 'new-instance')
    await ensureNuvynVaultId(vault)
    const current = randomUUID()
    const image = 'attachments/images/' + current + '.png'
    await writeFile(path.join(vault, image), 'fixture')
    await registerNoteImage(db, vault, image)
    for (let i = 0; i < 21; i++) {
      const name = i === 1 ? 'gone/nested/doc1' : 'inbox/doc' + i
      db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,1,2)').run('doc' + i, name, name)
      if (i >= 5) await writeFile(path.join(vault, name + '.md'), '# Test\n![image](@/' + image + ')')
    }
    db.exec(`INSERT INTO tags VALUES(1,'tag','tag');
      INSERT INTO document_tags(document_id,tag_id) VALUES('doc0',1),('doc6',1);
      INSERT INTO hidden_note_documents VALUES('doc0');
      INSERT INTO metadata_migrations(path,original_path,status,updated_at,frontmatter_backup)
        VALUES('@deleted/previous','inbox/doc0','orphaned',1,'preserved')`)
    const add = db.prepare("INSERT INTO note_image_identity VALUES(?,?,?,'image/png',12,?,'1','2','3')")
    db.transaction(() => {
      for (let i = 0; i < 1697; i++) {
        const id = protectedRows && i === 0 ? current : randomUUID()
        add.run('a'.repeat(64), 'attachments/images/' + id + '.png', id, 'e'.repeat(64))
      }
    })()
    if (protectedRows) {
      await seedHistory(db)
      const trashId = randomUUID()
      const trash = Buffer.from('preserve trash')
      const dir = path.join(vault, '.nuvyn/attachment-trash')
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, trashId + '.png'), trash)
      const foreign = db.prepare('SELECT path,resource_id FROM note_image_identity WHERE resource_id<>? LIMIT 2')
        .all(current) as Array<{ path: string; resource_id: string }>
      db.prepare(`INSERT INTO attachment_trash(id,vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime,recycled_at,state)
        VALUES(?,?,?,?,'image/png',?,?,'1','2','3',1,'trashed')`).run(trashId, attachmentVaultKey(vault),
        foreign[0]!.path, foreign[0]!.resource_id, trash.length, createHash('sha256').update(trash).digest('hex'))
      await writeFile(path.join(vault, 'inbox/doc7.md'), '![ref](@/' + foreign[1]!.path + ')')
    }
    const state = (connection = db) => ['documents','metadata_migrations','document_tags','tags','hidden_note_documents','note_image_identity','attachment_trash']
      .map(table => connection.prepare('SELECT * FROM ' + table + (table === 'hidden_note_documents' ? '' : ' ORDER BY 1,2')).all())
    const original = state()
    const eligibility = async () => migrationEligibility(await scanDataIntegrity({ db, vault, data, signal }))
    expect((await eligibility()).completeExportAvailable).toBe(false)
    const preview: HistoricalCleanupPreview = await json(DATA_CLEANUP_PREVIEW_PATH)
    expect(preview).toMatchObject({ complete: true, pairing: 'paired', pageCount: 34, missingNotes: { total: 5 }, foreignImages: { total: 1697 } })
    const { reviewId } = preview
    const rows = [...preview.foreignImages.items]
    for (let page = 2; page <= 34; page++) {
      rows.push(...(await json(DATA_CLEANUP_PREVIEW_PATH + '?review=' + reviewId + '&page=' + page)).foreignImages.items)
    }
    const ids = [...rows, ...preview.missingNotes.items].flatMap(item => item.selection ? [item.selection] : [])
    if (protectedRows) {
      expect(preview.missingNotes.items.find(item => item.recoverable)?.resource).toBe('inbox/doc4.md')
      expect(rows.filter(item => !item.selection).map(item => item.protection).sort())
        .toEqual(['current-reference', 'current-registration', 'trash-registration'])
    }
    expect(ids).toHaveLength(protectedRows ? 1698 : 1702)
    expect((await post(CLEANUP_PLAN, { reviewId, ids: [ids[0], ids[0]] })).status).toBe(409)
    const single = await json(CLEANUP_PLAN, { reviewId, ids: [ids[0]] })
    expect(single).toMatchObject({ images: 1, notes: 0 })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(single.expiresAt + 1)
    try {
      expect((await post(CLEANUP_BACKUP, { planId: single.id, ownerPassword, backupPassword,
        externalWritersPaused: true, confirmed: true })).status).toBe(409)
    } finally { clock.mockRestore() }
    const plan = await json(CLEANUP_PLAN, { reviewId, ids })
    expect(plan).toMatchObject({ notes: protectedRows ? 4 : 5, images: protectedRows ? 1694 : 1697 })
    const confirm = { planId: plan.id, ownerPassword, externalWritersPaused: true, confirmed: true }
    const response = await post(CLEANUP_BACKUP, { ...confirm, backupPassword })
    expect(response.status, response.ok ? '' : await response.text()).toBe(200)
    const bytes = Buffer.from(await response.arrayBuffer())
    const encrypted = path.join(root, 'saved')
    await writeFile(encrypted, bytes)
    const apply = { ...confirm, savedBackup: bytes.toString('base64'), backupSaved: true }
    expect((await post(CLEANUP_APPLY, apply, 'https://invalid.example')).status).toBe(403)
    expect((await post(CLEANUP_APPLY, confirm)).status).toBe(400)
    expect((await post(CLEANUP_APPLY, { ...apply, savedBackup: 'AAAA' })).status).toBe(409)
    expect((await post(CLEANUP_APPLY, { ...apply, ownerPassword: 'wrong' })).ok).toBe(false)
    expect(state()).toEqual(original)
    const selected = rows.find(row => row.selection)!
    const alter = db.prepare('UPDATE note_image_identity SET mtime=? WHERE vault_key=? AND path=?')
    alter.run('5', selected.vaultKey, selected.resource)
    expect((await post(CLEANUP_APPLY, apply)).status).toBe(409)
    alter.run('3', selected.vaultKey, selected.resource)
    expect(state()).toEqual(original)
    await instanceWriteBarrier.freeze(signal, async () => {
      expect((await post(CLEANUP_APPLY, apply)).status).toBe(409)
    })
    const changed = path.join(vault, 'inbox/doc6.md')
    const body = await readFile(changed)
    await writeFile(changed, '![new](@/' + rows.find(item => item.selection)!.resource + ')')
    expect((await post(CLEANUP_APPLY, apply)).status).toBe(409)
    expect(state()).toEqual(original)
    await writeFile(changed, body)
    if (protectedRows) {
      // Interrupt after the image deletes. Both kinds of row must survive.
      db.exec(`CREATE TEMP TRIGGER interrupt_cleanup BEFORE DELETE ON documents
        BEGIN SELECT RAISE(ABORT,'fixture rollback'); END`)
      expect((await post(CLEANUP_APPLY, apply)).ok).toBe(false)
      db.exec('DROP TRIGGER interrupt_cleanup')
      expect(state()).toEqual(original)
    }
    expect(await json(CLEANUP_APPLY, apply)).toEqual({ removed: ids.length })
    expect((await post(CLEANUP_APPLY, apply)).status).toBe(409)
    expect(await readFile(path.join(vault, image), 'utf8')).toBe('fixture')
    expect(db.prepare('SELECT count(*) FROM documents').pluck().get()).toBe(protectedRows ? 17 : 16)
    expect((await eligibility()).completeExportAvailable).toBe(!protectedRows)
    const damaged = path.join(root, 'damaged')
    const altered = Buffer.from(bytes)
    altered[altered.length - 1] = altered[altered.length - 1]! ^ 1
    await writeFile(damaged, altered)
    const destination = path.join(root, 'invalid-copy')
    await expect(recoverHistoricalImageCleanupCopy({ database, vault, encrypted: damaged, destination, password, signal })).rejects.toThrow()
    await expect(readFile(path.join(destination, 'nuvyn.db'))).rejects.toMatchObject({ code: 'ENOENT' })
    const copy = await recoverHistoricalImageCleanupCopy({ database, vault, encrypted, destination: path.join(root, 'copy'), password, signal })
    expect(copy.restored).toBe(ids.length)
    const recovered = new Database(copy.filename, { readonly: true })
    try {
      expect(state(recovered)).toEqual(original)
    } finally { recovered.close() }
    if (!protectedRows) {
      closeAuthTestContext(auth)
      db.close()
      await lease.release()
      released = true
      const cli = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/recover-cleanup-copy.ts',
        database, vault, encrypted, path.join(root, 'cli-copy')], { input: password, encoding: 'utf8' })
      expect(cli.status, cli.stderr).toBe(0)
      expect(cli.stdout).toContain('Restored 1702')
      const output = path.join(root, 'output', 'complete.nuvyn')
      await exportPackage({ source: { vault, data, masterKeyEnv: {}, offlineConfirmed: true }, workspace, output, password, signal })
      expect((await verifyPackage(output, workspace, password, signal)).version).toBe(3)
    }
  } finally {
    setServingMigrationWorkspace(undefined)
    if (!released) { closeAuthTestContext(auth); db.close(); await lease.release() }
    await rm(root, { recursive: true, force: true })
  }
}

it('cleans a full reviewed batch, restores it independently and verifies complete export', () => fixture(false), 90000)
it('keeps overlapping identities and migration blockers after cleanup', () => fixture(true), 90000)

it('only ignores detached migration tombstones from another generation', () => {
  const db = new Database(':memory:')
  try {
    applyMigrations(db)
    db.exec("INSERT INTO documents(id,path,title,created_at,updated_at) VALUES('current','a','a',1,2)")
    const add = db.prepare(`INSERT INTO metadata_migrations(path,original_path,status,document_id,updated_at)
      VALUES(?,'a',?,?,1)`)
    for (const row of [
      ['@deleted/current', 'orphaned', null],
      ['@deleted/old', 'orphaned', 'current'],
      ['@deleted/old', 'verified', null],
      ['a', 'orphaned', null],
      ['@deleted/old/other', 'orphaned', null],
    ]) {
      add.run(...row)
      expect(readCleanupNote(db, 'a')).toBeUndefined()
      db.exec('DELETE FROM metadata_migrations')
    }
    add.run('@deleted/old', 'orphaned', null)
    expect(readCleanupNote(db, 'a')).toBeDefined()
  } finally { db.close() }
})
