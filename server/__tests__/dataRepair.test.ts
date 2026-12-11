import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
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
import { hashPassword } from '../auth/password.js'
import { closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth.js'
import { DATA_REPAIR_BACKUP_PATH, DATA_REPAIR_PLAN_PATH } from '../../shared/dataIntegrity.js'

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
  issue = (await scanDataIntegrity({ db, vault, data })).issues.find(x => x.code === 'document-file-missing' && x.resource === resource)!.id
})

afterEach(async () => {
  setServingMigrationWorkspace(undefined)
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
