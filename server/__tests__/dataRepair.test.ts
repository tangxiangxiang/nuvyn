import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { authBoundary } from '../auth/middleware.js'
import { instanceWriteBoundary } from '../migration/barrier.js'
import dataRepairRoutes from '../routes/dataRepair.js'
import { applyMigrations } from '../db.js'
import { scanDataIntegrity } from '../dataIntegrity.js'
import { MissingNoteRepairPreparation } from '../dataRepair.js'
import { authenticateArchive } from '../migration/envelope.js'
import { acquireOnlineWorkspace, recoverOnlineWorkspace, setServingMigrationWorkspace } from '../migration/onlineWorkspace.js'
import { ensureNuvynVaultId, run } from '../history/git.js'
import { finalizeHistoryMetadataCapture, historicalBodySha, markHistoryMetadataCaptureCommitted, prepareHistoryMetadataCapture } from '../history/metadataRevisions.js'
import { enrollStoragePairing, PAIRING_VAULT_PATH } from '../migration/pairing.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { __setAtomicWriteTestHooksForTesting } from '../atomicTextWrite.js'
import { hashPassword } from '../auth/password.js'
import { closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth.js'
import { DATA_REPAIR_APPLY_PATH, DATA_REPAIR_BACKUP_PATH, DATA_REPAIR_CANDIDATES_PATH, DATA_REPAIR_PLAN_PATH } from '../../shared/dataIntegrity.js'

vi.mock('../db.js', async importOriginal => ({
  ...await importOriginal<typeof import('../db.js')>(), getDataDir: () => data,
}))
vi.mock('../paths.js', async importOriginal => {
  const original = await importOriginal<typeof import('../paths.js')>()
  return { ...original, get CONTENT_DIR() { return vault } }
})

const app = new Hono()
app.use('/api/*', instanceWriteBoundary)
app.use('/api/*', authBoundary)
app.route('/', dataRepairRoutes)

const signal = new AbortController().signal
const owner = { user: 3, session: 7 }
const resource = 'inbox/nested/missing.md'
const origin = 'http://127.0.0.1:3000'
const ownerPassword = 'synthetic-owner-password'
const backupPassword = 'synthetic-backup-password'
let root: string
let vault: string
let data: string
let db: Database.Database
let workspace: string
let issue: string
let migrateBytes: Buffer

beforeAll(() => {
  const memory = new Database(':memory:')
  try { applyMigrations(memory); migrateBytes = memory.serialize() } finally { memory.close() }
})

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-repair-test-'))
  vault = path.join(root, 'vault')
  data = path.join(root, 'data')
  workspace = path.join(root, 'repair-work')
  await mkdir(path.join(vault, 'inbox'), { recursive: true })
  await mkdir(data)
  await mkdir(workspace, { mode: 0o700 })
  const filename = path.join(data, 'nuvyn.db')
  await writeFile(filename, migrateBytes, { mode: 0o600 })
  db = new Database(filename)
  db.exec(`
    INSERT INTO documents(id, path, title, created_at, updated_at) VALUES ('original-doc', 'inbox/nested/missing', 'synthetic title', 1, 2);
    INSERT INTO tags(id, name, normalized_name) VALUES (1, 'Example', 'example');
    INSERT INTO document_tags(document_id, tag_id) VALUES ('original-doc', 1);
    INSERT INTO hidden_note_documents(document_id) VALUES ('original-doc');
  `)
  const lease = await acquireInstanceWriterOwnership(vault, data)
  try { await enrollStoragePairing(db, vault, data, 'new-instance') }
  finally { await lease.release() }
  issue = (await scanDataIntegrity({ db, vault, data })).issues.find(x => x.code === 'document-file-missing' && x.resource === resource)!.id
})

afterEach(async () => {
  setServingMigrationWorkspace(undefined)
  __setAtomicWriteTestHooksForTesting(null)
  db.close()
  await rm(root, { recursive: true, force: true })
})

describe('repair plan and independent backup', () => {
  it('uses the real HTTP owner session and password to return an authenticated scoped backup only', async () => {
    const auth = createAuthenticatedTestContext({ db, passwordHash: await hashPassword(ownerPassword) })
    setServingMigrationWorkspace({ directory: workspace, automatic: false })
    const req = (url: string, value: object, requestOrigin: string | null = origin) => app.request(origin + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(requestOrigin ? { Origin: requestOrigin } : {}) },
      body: JSON.stringify(value),
    })
    try {
      expect((await req(DATA_REPAIR_PLAN_PATH, { issueId: issue, resource }, 'https://example.invalid')).status).toBe(403)
      expect((await req(DATA_REPAIR_PLAN_PATH, { issueId: issue, resource }, null)).status).toBe(403)
      const preview = await req(DATA_REPAIR_PLAN_PATH, { issueId: issue, resource })
      expect(preview.status).toBe(200)
      const plan = await preview.json()
      expect(plan).toMatchObject({ issueId: issue, resource, appliesChanges: false, backupRequired: true,
        impact: { documentRecords: 1, tags: 1, body: 'missing' } })
      expect(JSON.stringify(plan)).not.toContain('synthetic title')
      const payload = { planId: plan.id, ownerPassword, backupPassword, confirmed: true, externalWritersPaused: true }
      expect((await req(DATA_REPAIR_BACKUP_PATH, { ...payload, confirmed: false })).status).toBe(400)
      expect((await req(DATA_REPAIR_BACKUP_PATH, { ...payload, ownerPassword: 'wrong password' })).status).toBe(401)
      const changes = db.prepare('SELECT total_changes()').pluck().get()
      const download = await req(DATA_REPAIR_BACKUP_PATH, payload)
      expect(download.status).toBe(200)
      expect(download.headers.get('Content-Disposition')).toContain('.nuvyn-repair')
      const encrypted = Buffer.from(await download.arrayBuffer())
      expect(encrypted.includes('synthetic title')).toBe(false)
      expect(Number(download.headers.get('Content-Length'))).toBe(encrypted.length)
      const saved = path.join(root, 'backed-up.nuvyn-repair')
      const decoded = path.join(root, 'decoded')
      await writeFile(saved, encrypted)
      await authenticateArchive(saved, decoded, Buffer.from(backupPassword), signal)
      expect(JSON.parse(await readFile(decoded, 'utf8'))).toMatchObject({ format: 'nuvyn-note-repair-backup', plan,
        rows: { document: { id: 'original-doc', title: 'synthetic title' }, tags: [{ id: 1 }], hidden: true } })
      expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(changes)
      await expect(lstat(path.join(vault, resource))).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await req(DATA_REPAIR_BACKUP_PATH, payload)).status).toBe(409)
      expect(await readdir(path.join(workspace, 'nuvyn-data-repair-v1'))).not.toContain('active-job')
    } finally { closeAuthTestContext(auth) }
  })

  it.each(['expiry', 'session', 'row', 'parent', 'file', 'authorization'] as const)('refuses stale or unauthorized plans: %s', async scenario => {
    let now = 10
    const service = new MissingNoteRepairPreparation(() => now)
    const source = { db, vault, data }
    const plan = await service.preview(source, owner, issue, resource, signal)
    if (scenario === 'expiry') now = plan.expiresAt
    if (scenario === 'row') db.exec("UPDATE documents SET title = 'changed'")
    if (scenario === 'parent') {
      await rename(path.join(vault, 'inbox'), path.join(vault, 'old'))
      await mkdir(path.join(vault, 'inbox'))
    }
    if (scenario === 'file') {
      await mkdir(path.join(vault, 'inbox/nested'))
      await writeFile(path.join(vault, resource), '# newly restored')
    }
    const expected = scenario === 'session' ? 'data-repair-plan-not-found'
      : scenario === 'file' ? 'data-repair-target-present'
        : scenario === 'authorization' ? 'reauth failed' : 'data-repair-plan-stale'
    await expect(service.backup({ source, planId: plan.id, owner: scenario === 'session' ? { ...owner, session: 8 } : owner,
      workspace, password: Buffer.from(backupPassword), signal, sessionValid: () => true,
      authorize: async () => { if (scenario === 'authorization') throw new Error('reauth failed') },
    })).rejects.toThrow(expected)
    expect(await readdir(workspace)).toEqual([])
  })

  it('refuses unavailable staging and clears interrupted repair plaintext on startup', async () => {
    const service = new MissingNoteRepairPreparation()
    const source = { db, vault, data }
    const plan = await service.preview(source, owner, issue, resource, signal)
    await expect(service.backup({ source, planId: plan.id, owner, workspace: data, password: Buffer.from(backupPassword),
      signal, authorize: async () => {}, sessionValid: () => true })).rejects.toThrow('overlapping-storage')
    const lease = await acquireOnlineWorkspace(workspace, source, 'repair')
    await mkdir(lease.job, { mode: 0o700 })
    await writeFile(path.join(lease.job, 'unpromoted'), 'synthetic')
    await lease.release()
    await recoverOnlineWorkspace({ directory: workspace, automatic: false }, source)
    await expect(lstat(lease.job)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(path.join(vault, resource))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

async function historyFixture(covered = true) {
  const git = async (...args: string[]) => {
    const result = await run(vault, ['-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture',
      '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args])
    expect(result.status, result.stderr).toBe(0)
    return result.stdout.trim()
  }
  await git('init')
  const vaultId = await ensureNuvynVaultId(vault)
  await mkdir(path.join(vault, 'inbox/nested'))
  const raw = '# Archived source\n\n[[related]]\n'
  await writeFile(path.join(vault, resource), raw)
  const capture = covered ? prepareHistoryMetadataCapture({ db, vaultId, expectedParentSha: null,
    paths: [resource], expectedHashes: { [resource]: historicalBodySha(raw) }, now: 1234 }) : null
  await git('add', '--', resource)
  await git('commit', '-m', 'Synthetic record')
  const commitSha = await git('rev-parse', 'HEAD')
  const treeSha = await git('rev-parse', 'HEAD^{tree}')
  if (capture) {
    await finalizeHistoryMetadataCapture({ db, repoRoot: vault, operationId: capture.operationId, commitSha, treeSha, parentSha: null })
    markHistoryMetadataCaptureCommitted({ db, operationId: capture.operationId, commitSha })
  }
  await unlink(path.join(vault, resource))
  return { commitSha, raw }
}

describe('identity-bound missing Note restore', () => {
  it('previews real Git history, requires the exact verified backup, and restores only the original body via HTTP', async () => {
    const { commitSha, raw } = await historyFixture()
    const auth = createAuthenticatedTestContext({ db, passwordHash: await hashPassword(ownerPassword) })
    setServingMigrationWorkspace({ directory: workspace, automatic: false })
    const req = (route: string, value: object) => app.request(origin + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: auth.cookie },
      body: JSON.stringify(value),
    })
    try {
      const plan = await (await req(DATA_REPAIR_PLAN_PATH, { issueId: issue, resource })).json()
      const values = { planId: plan.id, ownerPassword, confirmed: true, externalWritersPaused: true, commitSha }
      expect((await req(DATA_REPAIR_BACKUP_PATH, { ...values, backupPassword })).status).toBe(409)
      const found = await req(DATA_REPAIR_CANDIDATES_PATH, { planId: plan.id })
      expect(found.status).toBe(200)
      expect((await found.json()).candidates).toEqual([{ commitSha, source: 'git-history', resource, capturedAt: 1234,
        sha256: historicalBodySha(raw), bytes: Buffer.byteLength(raw), preview: raw, previewTruncated: false }])
      const encrypted = await req(DATA_REPAIR_BACKUP_PATH, { ...values, backupPassword })
      expect(encrypted.status).toBe(200)
      const backup = Buffer.from(await encrypted.arrayBuffer())
      const apply = { ...values, savedBackup: backup.toString('base64'), backupSaved: true }
      const wrong = Buffer.from(backup)
      wrong[0] ^= 1
      expect((await req(DATA_REPAIR_APPLY_PATH, { ...apply, savedBackup: wrong.toString('base64') })).status).toBe(409)
      expect((await req(DATA_REPAIR_APPLY_PATH, { ...apply, backupSaved: false })).status).toBe(400)
      expect((await req(DATA_REPAIR_APPLY_PATH, { ...apply, ownerPassword: 'wrong password' })).status).toBe(401)
      await expect(lstat(path.join(vault, resource))).rejects.toMatchObject({ code: 'ENOENT' })
      const before = db.prepare('SELECT * FROM documents').all()
      const associations = db.prepare('SELECT * FROM document_tags').all()
      const response = await req(DATA_REPAIR_APPLY_PATH, apply)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ result: 'note-body-restored', documentId: 'original-doc' })
      expect(await readFile(path.join(vault, resource), 'utf8')).toBe(raw)
      expect(db.prepare('SELECT * FROM documents').all()).toEqual(before)
      expect(db.prepare('SELECT * FROM document_tags').all()).toEqual(associations)
      expect(db.prepare('SELECT * FROM hidden_note_documents').all()).toEqual([{ document_id: 'original-doc' }])
      expect((await scanDataIntegrity({ db, vault, data })).issues.some(item => item.id === issue)).toBe(false)
      expect((await req(DATA_REPAIR_APPLY_PATH, apply)).status).toBe(409)
    } finally { closeAuthTestContext(auth) }
  })

  it.each(['legacy', 'different-id', 'unreachable', 'bad-digest'] as const)('does not offer unproven Git history: %s', async scenario => {
    const { commitSha } = await historyFixture(scenario !== 'legacy')
    if (scenario === 'different-id') db.prepare("UPDATE history_metadata_revisions SET document_id='other', generation_id='other'").run()
    if (scenario === 'bad-digest') db.prepare('UPDATE history_metadata_revisions SET body_sha=?').run('0'.repeat(64))
    if (scenario === 'unreachable') {
      // Create a different root commit and keep the original SHA unreachable.
      const tree = (await run(vault, ['rev-parse', commitSha + '^{tree}'])).stdout.trim()
      const other = await run(vault, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        'commit-tree', tree, '-m', 'Other root'])
      expect(other.status).toBe(0)
      expect((await run(vault, ['update-ref', 'HEAD', other.stdout.trim(), commitSha])).status).toBe(0)
    }
    const service = new MissingNoteRepairPreparation()
    const source = { db, vault, data }
    const plan = await service.preview(source, owner, issue, resource, signal)
    const candidates = service.candidates({ source, owner, planId: plan.id, signal, sessionValid: () => true })
    if (scenario === 'bad-digest') await expect(candidates).rejects.toThrow('data-repair-source-unverified')
    else await expect(candidates).resolves.toEqual([])
  })

  it('blocks repair when pairing is lost after preview', async () => {
    const service = new MissingNoteRepairPreparation()
    const source = { db, vault, data }
    const plan = await service.preview(source, owner, issue, resource, signal)
    db.prepare("DELETE FROM settings WHERE key='storage.pairing'").run()
    await unlink(path.join(vault, PAIRING_VAULT_PATH))
    await expect(service.candidates({ source, owner, planId: plan.id, signal, sessionValid: () => true }))
      .rejects.toThrow('data-repair-storage-unverified')
    await expect(service.preview(source, owner, issue, resource, signal)).rejects.toThrow('data-repair-storage-unverified')
  })

  it.each(['before-apply', 'just-before-link'] as const)('keeps an unrelated file that appears %s', async when => {
    const { commitSha } = await historyFixture()
    const service = new MissingNoteRepairPreparation()
    const source = { db, vault, data }
    const plan = await service.preview(source, owner, issue, resource, signal)
    const scope = { source, owner, planId: plan.id, signal, sessionValid: () => true }
    await service.candidates(scope)
    const options = { ...scope, commitSha, workspace, authorize: async () => {} }
    const backup = await service.backup({ ...options, password: Buffer.from(backupPassword) })
    const replacement = () => writeFile(path.join(vault, resource), '# unrelated replacement')
    if (when === 'before-apply') await replacement()
    else __setAtomicWriteTestHooksForTesting({ afterTemporaryCloseBeforeIdentity: replacement })
    await expect(service.restore({ ...options, backup })).rejects.toThrow('data-repair-target-present')
    expect(await readFile(path.join(vault, resource), 'utf8')).toBe('# unrelated replacement')
  })
})
