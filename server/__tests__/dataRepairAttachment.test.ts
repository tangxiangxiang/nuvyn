import { createHash, randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DATA_REPAIR_ATTACHMENT_APPLY_PATH as applyPath, DATA_REPAIR_ATTACHMENT_BACKUP_PATH as backupPath,
  DATA_REPAIR_ATTACHMENT_PLAN_PATH as planPath } from '../../shared/dataIntegrity.js'
import { authBoundary } from '../auth/middleware.js'
import { hashPassword } from '../auth/password.js'
import { registerNoteImage } from '../attachments/trash.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { dataIntegrityIssueId, scanDataIntegrity } from '../dataIntegrity.js'
import { recoverAttachmentCopy } from '../dataRepairRecovery.js'
import { applyMigrations } from '../db.js'
import { instanceWriteBoundary } from '../migration/barrier.js'
import { authenticateArchive } from '../migration/envelope.js'
import { acquireOnlineWorkspace, setServingMigrationWorkspace } from '../migration/onlineWorkspace.js'
import { exportPackage, verifyPackage } from '../migration/package.js'
import { enrollStoragePairing } from '../migration/pairing.js'
import { migrationEligibility } from '../migration/partialIntegrity.js'
import routes from '../routes/dataRepair.js'
import { acquireInstanceWriterOwnership } from '../vaultWriterOwnership.js'
import { closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth.js'

vi.mock('../db.js', async importOriginal => ({ ...await importOriginal<typeof import('../db.js')>(),
  getDataDir: () => data }))
vi.mock('../paths.js', async importOriginal => ({ ...await importOriginal<typeof import('../paths.js')>(),
  get CONTENT_DIR() { return vault } }))

const app = new Hono()
app.use('/api/*', instanceWriteBoundary)
app.use('/api/*', authBoundary)
app.route('/', routes)
const origin = 'http://127.0.0.1:3000'
const ownerPassword = 'synthetic-owner-password'
const backupPassword = 'synthetic-backup-password'
const packagePassword = Buffer.from('synthetic-package-password')
const signal = new AbortController().signal
const resourceId = randomUUID()
const resource = 'attachments/images/' + resourceId + '.png'
const bytes = Buffer.from('synthetic image bytes used only for identity tests')
const issueId = dataIntegrityIssueId({ domain: 'attachments', code: 'foreign-vault-registration', resource: 'other-vaults' })
const note = '# Fixture\n\n![fixture](@/' + resource + ')\n'
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
let root: string
let originalVault: string
let vault: string
let data: string
let workspace: string
let databaseBytes: Buffer
let encrypted: Buffer
let ownerHash: string

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nuvyn-attachment-repair-')))
  originalVault = path.join(root, 'original-vault')
  const originalData = path.join(root, 'original-data')
  workspace = path.join(root, 'workspace')
  const outputDir = path.join(root, 'output')
  const output = path.join(outputDir, 'package.nuvyn')
  await Promise.all([originalVault, originalData, workspace, outputDir].map(dir => mkdir(dir, { mode: 0o700 })))
  await Promise.all(['inbox', 'archive', 'literature', 'attachments/images'].map(dir => mkdir(path.join(originalVault, dir), { recursive: true })))
  const owner = await acquireInstanceWriterOwnership(originalVault, originalData)
  const db = new Database(path.join(originalData, 'nuvyn.db'))
  try {
    applyMigrations(db)
    await enrollStoragePairing(db, originalVault, originalData, 'new-instance')
    await writeFile(path.join(originalVault, '.nuvyn/vault-id'), JSON.stringify({ version: 1, id: randomUUID() }))
    await writeFile(path.join(originalVault, 'inbox/example.md'), note)
    db.exec("INSERT INTO documents(id, path, title, created_at, updated_at) VALUES ('example', 'inbox/example', 'Fixture', 1, 2)")
    await writeFile(path.join(originalVault, resource), bytes)
    await registerNoteImage(db, originalVault, resource)
    await db.backup(path.join(root, 'standalone.db'))
  } finally { db.close(); await owner.release() }
  await exportPackage({ source: { vault: originalVault, data: originalData, masterKeyEnv: {}, offlineConfirmed: true },
    workspace, output, password: packagePassword, signal })
  expect((await verifyPackage(output, workspace, packagePassword, signal)).version).toBe(3)
  databaseBytes = await readFile(path.join(root, 'standalone.db'))
  encrypted = await readFile(output)
  ownerHash = await hashPassword(ownerPassword)
}, 30000)
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })

async function fixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const f = await setup()
  try { await run(f) } finally {
    setServingMigrationWorkspace(undefined)
    await closeAuthTestContext(f.auth)
    if (f.db.open) f.db.close()
    await rm(f.dir, { recursive: true, force: true })
  }
}
async function setup() {
  const dir = await mkdtemp(path.join(root, 'isolated-'))
  vault = path.join(dir, 'moved')
  data = path.join(dir, 'data')
  await cp(originalVault, vault, { recursive: true })
  await mkdir(data)
  await writeFile(path.join(data, 'nuvyn.db'), databaseBytes)
  const db = new Database(path.join(data, 'nuvyn.db'))
  const auth = createAuthenticatedTestContext({ db, passwordHash: ownerHash })
  setServingMigrationWorkspace({ directory: workspace, automatic: false })
  const rows = () => db.prepare('SELECT * FROM note_image_identity ORDER BY vault_key,path').all()
  const preview = (headers: Record<string, string> = {}, requestOrigin: string | null = origin, body = encrypted) =>
    app.request(origin + planPath, { method: 'POST', headers: {
      'Content-Type': 'application/octet-stream', Cookie: auth.cookie,
      'x-nuvyn-package-size': String(body.length), 'x-nuvyn-owner-password': encodeURIComponent(ownerPassword),
      'x-nuvyn-package-password': encodeURIComponent(packagePassword.toString()), 'x-nuvyn-attachment-path': encodeURIComponent(resource),
      'x-nuvyn-issue-id': issueId, 'x-nuvyn-trusted-package-sha256': sha(encrypted),
      'x-nuvyn-trusted-historical-source': 'true', ...(requestOrigin ? { Origin: requestOrigin } : {}), ...headers,
    }, body: new Uint8Array(body) })
  const request = (url: string, value: object, requestOrigin: string | null = origin) => app.request(origin + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(requestOrigin ? { Origin: requestOrigin } : {}) },
    body: JSON.stringify(value),
  })
  return { dir, db, auth, preview, request, rows }
}
const confirmation = { ownerPassword, confirmed: true, externalWritersPaused: true }
async function plan(f: Awaited<ReturnType<typeof setup>>) {
  const response = await f.preview()
  const json = await response.json()
  expect(response.status, JSON.stringify(json)).toBe(200)
  return json
}
async function backup(f: Awaited<ReturnType<typeof setup>>, id: string) {
  const response = await f.request(backupPath, { ...confirmation, planId: id, backupPassword })
  if (response.status !== 200) throw new Error(await response.text())
  return Buffer.from(await response.arrayBuffer())
}

describe('verified attachment rebinding', () => {
  it('rebinds only an authenticated, individually proven active attachment after owner confirmation and verified backup', async () => fixture(async f => {
    const before = f.rows()
    const pre = await scanDataIntegrity({ db: f.db, vault, data })
    expect(migrationEligibility(pre).completeExportAvailable).toBe(false)
    expect((await f.preview({}, null)).status).toBe(403)
    const p = await plan(f)
    expect(p).toMatchObject({ resourceId, resource, originalVaultKey: attachmentVaultKey(originalVault),
      targetVaultKey: attachmentVaultKey(vault), references: 1, sha256: sha(bytes), backupRequired: true, appliesChanges: false })
    expect(f.rows()).toEqual(before)
    expect((await f.request(applyPath, { ...confirmation, planId: p.id, savedBackup: 'YQ==', backupSaved: true })).status).toBe(409)
    expect((await f.request(backupPath, { ...confirmation, planId: p.id, backupPassword, ownerPassword: 'wrong' })).status).toBe(401)
    const saved = await backup(f, p.id)
    expect(f.rows()).toEqual(before)
    const backupFile = path.join(f.dir, 'saved.nuvyn-repair')
    const decoded = path.join(f.dir, 'decoded')
    await writeFile(backupFile, saved)
    await authenticateArchive(backupFile, decoded, Buffer.from(backupPassword), signal)
    expect(JSON.parse(await readFile(decoded, 'utf8'))).toMatchObject({ format: 'nuvyn-attachment-rebind-backup',
      original: before[0], replacement: { resource_id: resourceId, vault_key: attachmentVaultKey(vault) } })
    const apply = { ...confirmation, planId: p.id, savedBackup: saved.toString('base64'), backupSaved: true }
    expect((await f.request(applyPath, apply, null)).status).toBe(403)
    const response = await f.request(applyPath, apply)
    expect(await response.json()).toMatchObject({ result: 'note-image-rebound', resourceId })
    expect(response.status).toBe(200)
    expect(f.rows()).toEqual([expect.objectContaining({ vault_key: attachmentVaultKey(vault), path: resource, resource_id: resourceId })])
    expect(await readFile(path.join(vault, resource))).toEqual(bytes)
    expect(await readFile(path.join(vault, 'inbox/example.md'), 'utf8')).toBe(note)
    expect((await f.request(applyPath, apply)).status).toBe(409)
    const after = await scanDataIntegrity({ db: f.db, vault, data })
    expect(migrationEligibility(after).completeExportAvailable).toBe(true)
    const copy = path.join(f.dir, 'restored-copy')
    const restore = () => recoverAttachmentCopy(f.db.name, vault, backupFile, copy, Buffer.from(backupPassword))
    const recovered = new Database(await restore(), { readonly: true })
    try { expect(recovered.prepare('SELECT * FROM note_image_identity').all()).toEqual(before) }
    finally { recovered.close() }
    await expect(restore()).rejects.toMatchObject({ code: 'EEXIST' })
    await rm(copy, { recursive: true })
    const previous = f.db.prepare('SELECT mtime FROM note_image_identity').pluck().get() as string
    f.db.prepare("UPDATE note_image_identity SET mtime='changed'").run()
    await expect(restore()).rejects.toThrow('data-repair-plan-stale')
    await expect(lstat(copy)).rejects.toMatchObject({ code: 'ENOENT' })
    f.db.prepare('UPDATE note_image_identity SET mtime=?').run(previous)
    f.db.close()
    const outDir = path.join(f.dir, 're-export')
    await mkdir(outDir, { mode: 0o700 })
    const output = path.join(outDir, 'after-rebind.nuvyn')
    await exportPackage({ source: { vault, data, masterKeyEnv: {}, offlineConfirmed: true },
      workspace, output, password: packagePassword, signal })
    expect((await lstat(output)).size).toBeGreaterThan(0)
    const verified = await verifyPackage(output, workspace, packagePassword, signal)
    expect(verified.sourceVaultKey).toBe(attachmentVaultKey(vault))
    expect(verified.version).toBe(3)
  }), 30000)

  it('retains unrelated foreign registrations and the resulting migration block', async () => fixture(async f => {
    const otherId = randomUUID()
    const otherKey = sha(Buffer.from('independent vault'))
    f.db.prepare(`INSERT INTO note_image_identity
      SELECT ?, ?, ?, mime_type, byte_size, sha256, dev, ino, mtime FROM note_image_identity WHERE path = ?`)
      .run(otherKey, 'attachments/images/' + otherId + '.png', otherId, resource)
    const retained = f.rows().find(row => (row as { vault_key: string }).vault_key === otherKey)
    const p = await plan(f)
    const saved = await backup(f, p.id)
    const response = await f.request(applyPath, { ...confirmation, planId: p.id, savedBackup: saved.toString('base64'), backupSaved: true })
    expect(response.status).toBe(200)
    expect(f.rows()).toContainEqual(retained)
    const report = await scanDataIntegrity({ db: f.db, vault, data })
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'foreign-vault-registration', occurrences: 1 }))
    expect(migrationEligibility(report).completeExportAvailable).toBe(false)
    expect(migrationEligibility(report).partialExportAvailable).toBe(false)
  }), 30000)

  it('rejects an untrusted digest, an unconfirmed source, mismatched live content or a conflicting target key', async () => fixture(async f => {
    expect((await f.preview({ 'x-nuvyn-trusted-package-sha256': '0'.repeat(64) })).status).toBe(409)
    expect((await f.preview({ 'x-nuvyn-trusted-historical-source': 'false' })).status).toBe(400)
    const wrongPass = await f.preview({ 'x-nuvyn-package-password': 'invalid-package-passphrase' })
    expect(wrongPass.status).toBe(409)
    expect(await wrongPass.json()).toMatchObject({ code: 'package-authentication-failed' })
    expect((await f.preview({}, origin, encrypted.subarray(0, encrypted.length - 1))).status).toBe(409)
    await writeFile(path.join(vault, resource), Buffer.alloc(bytes.length, 1))
    expect((await f.preview()).status).toBe(409)
    await writeFile(path.join(vault, resource), bytes)
    await registerNoteImage(f.db, vault, resource)
    expect((await f.preview()).status).toBe(409)
    expect(f.rows()).toHaveLength(2)
  }), 30000)

  it('does not apply a stale plan after a reference change or an identical-byte file replacement', async () => fixture(async f => {
    const p = await plan(f)
    const saved = await backup(f, p.id)
    const old = f.rows()
    await writeFile(path.join(vault, 'inbox/example.md'), '# Updated without attachment\n')
    const apply = { ...confirmation, planId: p.id, savedBackup: saved.toString('base64'), backupSaved: true }
    expect((await f.request(applyPath, apply)).status).toBe(409)
    expect(f.rows()).toEqual(old)
    await writeFile(path.join(vault, 'inbox/example.md'), note)
    const next = await plan(f)
    const nextBackup = await backup(f, next.id)
    const imagePath = path.join(vault, resource)
    await rename(imagePath, imagePath + '.old')
    await writeFile(imagePath, bytes)
    expect((await f.request(applyPath, { ...apply, planId: next.id, savedBackup: nextBackup.toString('base64') })).status).toBe(409)
    expect(f.rows()).toEqual(old)
  }), 30000)

  it('leaves rows intact on conflicting history, unfinished transactions and backup workspace contention', async () => fixture(async f => {
    const old = f.rows()
    const history = path.join(vault, '.nuvyn/vault-id')
    const original = await readFile(history)
    await writeFile(history, JSON.stringify({ version: 1, id: randomUUID() }))
    expect((await f.preview()).status).toBe(409)
    await writeFile(history, original)
    const stat = await lstat(path.join(vault, resource), { bigint: true })
    f.db.prepare(`INSERT INTO attachment_trash(id,vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime,recycled_at,state)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), attachmentVaultKey(originalVault), resource, resourceId, 'image/png', bytes.length,
      sha(bytes), String(stat.dev), String(stat.ino), String(stat.mtimeNs), 1, 'recycling')
    const pending = await f.preview()
    expect(pending.status).toBe(409)
    expect(await pending.json()).toMatchObject({ code: 'pending-cross-store-operation' })
    f.db.exec("UPDATE attachment_trash SET state = 'restored', restored_at = 2")
    const historicalTrash = await f.preview()
    expect(historicalTrash.status).toBe(409)
    expect(await historicalTrash.json()).toMatchObject({ code: 'data-repair-attachment-trash-conflict' })
    f.db.exec('DELETE FROM attachment_trash')
    const p = await plan(f)
    const lease = await acquireOnlineWorkspace(workspace, { vault, data }, 'repair')
    try { expect((await f.request(backupPath, { ...confirmation, planId: p.id, backupPassword })).status).not.toBe(200) }
    finally { await lease.release() }
    expect(f.rows()).toEqual(old)
  }), 30000)
})
