import { createHash, randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { applyMigrations } from '../db.js'
import { encryptApiKey } from '../ai/keyEncryption.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { SqliteBoardRepository } from '../board/repository.js'
import { SqliteAssetRepository } from '../assets/repository.js'
import { requirePairingEligibility } from '../migration/pairingEligibility.js'
import { migrationEligibility } from '../migration/partialIntegrity.js'
import { scanDataIntegrity } from '../dataIntegrity.js'
import { Hono } from 'hono'
import { authBoundary } from '../auth/middleware.js'
import { instanceWriteBarrier, instanceWriteBoundary } from '../migration/barrier.js'
import dataIntegrityRoutes from '../routes/dataIntegrity.js'
import { DATA_CLEANUP_PREVIEW_PATH, DATA_INTEGRITY_PATH } from '../../shared/dataIntegrity.js'
import { closeAuthTestContext, createAuthenticatedTestContext } from './helpers/auth.js'

vi.mock('../db.js', async importOriginal => ({
  ...await importOriginal<typeof import('../db.js')>(), getDataDir: () => data,
}))
vi.mock('../paths.js', async importOriginal => ({
  ...await importOriginal<typeof import('../paths.js')>(), get CONTENT_DIR() { return vault },
}))

let root: string
let vault: string
let data: string
let db: Database.Database

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-data-integrity-'))
  vault = path.join(root, 'vault')
  data = path.join(root, 'data')
  await fs.mkdir(vault, { recursive: true })
  await fs.mkdir(path.join(data, 'assets'), { recursive: true })
  await fs.mkdir(path.join(data, 'diary-attachments'), { recursive: true })
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
})

afterEach(async () => {
  vi.restoreAllMocks()
  db.close()
  await fs.rm(root, { recursive: true, force: true })
})

function addImageIdentity(vaultKey: string, id: string) {
  const resourcePath = `attachments/images/${id}.png`
  db.prepare(`INSERT INTO note_image_identity
    (vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(vaultKey, resourcePath, id, 'image/png', 8, 'a'.repeat(64), '1', '2', '3')
}

describe('read-only data integrity inspection', () => {
  it('flags invalid income composition without exposing deduction labels or editing the ledger', async () => {
    db.exec(`
      INSERT INTO ledger_accounts(id,name,type,nature,opening_balance_minor,opening_date,currency,created_at,updated_at)
        VALUES('bank','Bank','bank','asset',0,'2026-01-01','CNY',1,1);
      INSERT INTO ledger_categories(id,kind,name,normalized_name,icon,is_default,sort_order,created_at,updated_at)
        VALUES('salary','income','Salary','salary','wallet',0,1,1,1);
      INSERT INTO ledger_transactions(id,type,amount_minor,account_id,category_id,occurred_at,created_at,updated_at,income_deductions_json)
        VALUES('pay','income',100,'bank','salary',2,1,1,'[{"id":"a","name":"private deduction","amountMinor":0}]');
    `)
    const before = db.prepare('SELECT total_changes()').pluck().get()
    const report = await scanDataIntegrity({ db, vault, data })
    expect(report.issues).toContainEqual(expect.objectContaining({ domain: 'ledger', code: 'income-deductions-invalid', severity: 'critical' }))
    expect(JSON.stringify(report)).not.toContain('private deduction')
    expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(before)
  })

  it('checks an authenticated request through the production write and auth boundaries', async () => {
    const origin = 'http://127.0.0.1:3000'
    const auth = createAuthenticatedTestContext({ db, origin })
    const app = new Hono()
    app.use('/api/*', instanceWriteBoundary)
    app.use('/api/*', authBoundary)
    app.route('/', dataIntegrityRoutes)
    const inspect = (headers: Record<string, string>) => app.request(origin + DATA_INTEGRITY_PATH, { method: 'POST', headers })
    try {
      expect((await inspect({ Origin: origin })).status).toBe(401)
      expect((await inspect({ Origin: 'https://example.invalid', Cookie: auth.cookie })).status).toBe(403)
      db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
        .run(randomUUID(), 'inbox/missing', 'Missing', 1, 1)
      const before = db.prepare('SELECT total_changes()').pluck().get()
      const response = await inspect({ Origin: origin, Cookie: auth.cookie })
      expect(response.status, await response.clone().text()).toBe(200)
      expect(await response.json()).toMatchObject({
        complete: true,
        issues: expect.arrayContaining([expect.objectContaining({ code: 'document-file-missing', resource: 'inbox/missing.md' })]),
      })
      expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(before)
    } finally { closeAuthTestContext(auth) }
  })

  it('previews actual historical rows without changing data or counting each Vault twice', async () => {
    const origin = 'http://127.0.0.1:3000'
    const auth = createAuthenticatedTestContext({ db, origin })
    const app = new Hono()
    app.use('/api/*', instanceWriteBoundary)
    app.use('/api/*', authBoundary)
    app.route('/', dataIntegrityRoutes)
    const post = (url: string) => app.request(origin + url, { method: 'POST', headers: {
      Origin: origin, Cookie: auth.cookie,
    } })
    try {
      const id = randomUUID()
      const other = 'a'.repeat(64)
      db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
        .run(id, 'inbox/missing', 'Missing', 1, 1)
      db.exec("INSERT INTO tags(id,name,normalized_name) VALUES(1,'tag','tag')")
      db.prepare('INSERT INTO document_tags(document_id,tag_id) VALUES(?,1)').run(id)
      const overlap = randomUUID()
      addImageIdentity(attachmentVaultKey(vault), overlap)
      addImageIdentity(other, overlap)
      const trashId = randomUUID()
      addImageIdentity(other, trashId)
      db.prepare(`INSERT INTO attachment_trash
        (id,vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime,recycled_at,state)
        SELECT ?,vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime,1,'restored'
        FROM note_image_identity WHERE vault_key=? AND resource_id=?`).run(randomUUID(), other, trashId)
      const referenced = randomUUID()
      addImageIdentity(other, referenced)
      await fs.mkdir(path.join(vault, 'inbox'), { recursive: true })
      await fs.mkdir(path.join(vault, 'attachments/images'), { recursive: true })
      await fs.writeFile(path.join(vault, 'attachments/images', referenced + '.png'), 'synthetic')
      await fs.writeFile(path.join(vault, 'inbox/keep.md'), `![Keep this image](../attachments/images/${referenced}.png)`)
      for (let i = 0; i < 50; i++) addImageIdentity(other, randomUUID())

      const before = db.prepare('SELECT total_changes()').pluck().get()
      const response = await post(DATA_CLEANUP_PREVIEW_PATH)
      expect(response.status, await response.clone().text()).toBe(200)
      const preview = await response.json()
      expect(preview).toMatchObject({
        pairing: 'unpaired',
        complete: true,
        page: 1,
        pageSize: 50,
        missingNotes: { total: 1, items: [{ resource: 'inbox/missing.md', tagCount: 1 }] },
        foreignImages: { total: 53 },
      })
      expect(preview.foreignImages.items).toHaveLength(50)
      expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(before)
      // A newly registered row sorts before the first page. Paging the old
      // review must return exactly the original rows, without rescanning.
      const added = '00000000-0000-4000-8000-000000000001'
      addImageIdentity('0'.repeat(64), added)
      const afterInsert = db.prepare('SELECT total_changes()').pluck().get()
      const next = await instanceWriteBarrier.freeze(new AbortController().signal,
        () => post(DATA_CLEANUP_PREVIEW_PATH + '?page=2&review=' + preview.reviewId))
      expect(next.status).toBe(200)
      const second = await next.json()
      expect(second).toMatchObject({ reviewId: preview.reviewId, foreignImages: { total: 53 } })
      expect(second.missingNotes.items).toEqual([])
      expect(second.foreignImages.items).toHaveLength(3)
      const all = [...preview.foreignImages.items, ...second.foreignImages.items]
      expect(new Set(all.map(row => row.resource)).size).toBe(53)
      expect(all.find(row => row.resource.endsWith(overlap + '.png'))).toMatchObject({
        vaultKey: other, protection: 'current-registration',
      })
      expect(all.find(row => row.resource.endsWith(trashId + '.png'))).toMatchObject({ protection: 'trash-registration' })
      expect(all.find(row => row.resource.endsWith(referenced + '.png'))).toMatchObject({ protection: 'current-reference' })
      expect(all.filter(row => row.protection === 'review-required')).toHaveLength(50)
      expect((await post(DATA_CLEANUP_PREVIEW_PATH + '?page=0')).status).toBe(400)
      expect((await post(DATA_CLEANUP_PREVIEW_PATH + '?page=2')).status).toBe(400)
      const refreshed = await (await post(DATA_CLEANUP_PREVIEW_PATH)).json()
      expect(refreshed).toMatchObject({ foreignImages: { total: 54 } })
      expect(refreshed.reviewId).not.toBe(preview.reviewId)
      expect((await post(DATA_CLEANUP_PREVIEW_PATH + '?page=2&review=' + preview.reviewId)).status).toBe(409)
      expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(afterInsert)
      expect((await app.request(origin + DATA_CLEANUP_PREVIEW_PATH, { method: 'POST', headers: { Origin: origin } })).status).toBe(401)
    } finally { closeAuthTestContext(auth) }
  })

  it('classifies missing Notes, unregistered files, missing images and foreign Vault records separately', async () => {
    const missingId = randomUUID()
    db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(missingId, 'inbox/missing', 'Missing', 1, 1)
    await fs.mkdir(path.join(vault, 'inbox'), { recursive: true })
    await fs.writeFile(path.join(vault, 'inbox/unregistered.md'), 'UNREGISTERED_NOTE_BODY')

    const missingImageId = randomUUID()
    addImageIdentity(attachmentVaultKey(vault), missingImageId)
    const historicalImageId = randomUUID()
    addImageIdentity('f'.repeat(64), historicalImageId)
    addImageIdentity('f'.repeat(64), randomUUID())

    const changesBefore = db.prepare('SELECT total_changes() AS changes').get()
    const report = await scanDataIntegrity({ db, vault, data, now: () => 123 })
    const findings = report.issues.map(issue => [issue.domain, issue.code, issue.status, issue.occurrences])

    expect(findings).toContainEqual(['note', 'document-file-missing', 'missing', 1])
    expect(findings).toContainEqual(['note', 'document-registration-missing', 'unregistered', 1])
    expect(findings).toContainEqual(['attachments', 'registered-image-missing', 'missing', 1])
    expect(findings).toContainEqual(['attachments', 'foreign-vault-registration', 'unverified', 2])
    expect(findings).toContainEqual(['attachments', 'foreign-vault-records-retained', 'historical', 1])
    expect(report.checkedAt).toBe(123)
    expect(report.complete).toBe(true)
    expect(JSON.stringify(report)).not.toContain('UNREGISTERED_NOTE_BODY')
    expect(db.prepare('SELECT total_changes() AS changes').get()).toEqual(changesBefore)
    expect(db.prepare('SELECT COUNT(*) AS count FROM note_image_identity').get()).toEqual({ count: 3 })
  })

  it.each(['foreign', 'current-id-conflict', 'active-file-conflict'] as const)(
    'keeps live and recycled attachment identities distinct: %s', async scenario => {
      const id = randomUUID()
      const trashId = randomUUID()
      const resource = `attachments/images/${id}.png`
      const key = attachmentVaultKey(vault)
      const foreign = 'f'.repeat(64)
      const bytes = Buffer.from('fixture image')
      const trashDir = path.join(vault, '.nuvyn/attachment-trash')
      const file = path.join(trashDir, trashId + '.png')
      await fs.mkdir(trashDir, { recursive: true })
      await fs.writeFile(file, bytes)
      const stat = await fs.lstat(file, { bigint: true })
      const sha = createHash('sha256').update(bytes).digest('hex')
      const identity = [key, resource, id, 'image/png', bytes.length, sha, String(stat.dev), String(stat.ino), String(stat.mtimeNs)]
      db.prepare(`INSERT INTO attachment_trash
        (id,vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime,recycled_at,state)
        VALUES (?,?,?,?,?,?,?,?,?,?,1,'trashed')`).run(trashId, ...identity)
      db.prepare(`INSERT INTO note_image_identity
        (vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(...identity)
      if (scenario === 'foreign') addImageIdentity(foreign, id)
      else if (scenario === 'current-id-conflict') {
        db.prepare('UPDATE note_image_identity SET resource_id=? WHERE vault_key=? AND path=?').run(randomUUID(), key, resource)
      } else {
        await fs.mkdir(path.join(vault, 'attachments/images'), { recursive: true })
        await fs.writeFile(path.join(vault, resource), bytes)
      }
      const report = await scanDataIntegrity({ db, vault, data })
      const expected = {
        foreign: 'foreign-vault-registration',
        'current-id-conflict': 'trashed-image-registration-mismatch',
        'active-file-conflict': 'trashed-image-active-path-conflict',
      }[scenario]
      expect(report.issues).toContainEqual(expect.objectContaining({ code: expected, occurrences: 1 }))
      expect(report.issues).not.toContainEqual(expect.objectContaining({ code: 'registered-image-missing' }))
      if (scenario !== 'foreign') expect(report.issues).not.toContainEqual(expect.objectContaining({ code: 'foreign-vault-registration' }))
      expect(migrationEligibility(report)).toMatchObject({ completeExportAvailable: false, partialExportAvailable: false })
      expect(db.prepare('SELECT COUNT(*) FROM note_image_identity').pluck().get()).toBe(scenario === 'foreign' ? 2 : 1)
    })

  it.each(['absent-parent', 'replaced-parent', 'replaced-note'] as const)(
    'rechecks physical path identity for Note existence: %s', async scenario => {
      const parent = path.join(vault, 'inbox/project')
      const filename = path.join(parent, 'nested/item.md')
      const missingAt = path.dirname(filename)
      await fs.mkdir(parent, { recursive: true })
      if (scenario === 'replaced-note') {
        await fs.mkdir(missingAt)
        await fs.writeFile(filename, '# old')
      }
      db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
        .run('identity-test', 'inbox/project/nested/item', 'test', 1, 1)
      if (scenario !== 'absent-parent') {
        const lstat = fs.lstat.bind(fs)
        let swapped = false
        const trigger = scenario === 'replaced-parent' ? missingAt : filename
        vi.spyOn(fs, 'lstat').mockImplementation((async (...args: Parameters<typeof fs.lstat>) => {
          if (!swapped && args[0] === trigger) {
            swapped = true
            if (scenario === 'replaced-parent') {
              await fs.rename(parent, path.join(root, 'original-parent'))
              await fs.mkdir(parent)
            } else {
              const prior = await Reflect.apply(lstat, fs, args)
              await fs.rename(filename, path.join(root, 'original-note'))
              await fs.writeFile(filename, '# new')
              return prior
            }
          }
          return Reflect.apply(lstat, fs, args)
        }) as typeof fs.lstat)
      }
      const report = await scanDataIntegrity({ db, vault, data })
      const expected = scenario === 'absent-parent' ? 'document-file-missing' : 'document-file-unverifiable'
      expect(report.issues).toContainEqual(expect.objectContaining({ domain: 'note', code: expected,
        resource: 'inbox/project/nested/item.md', severity: scenario === 'absent-parent' ? 'missing-data' : 'critical' }))
      expect(migrationEligibility(report).partialExportAvailable).toBe(scenario === 'absent-parent')
    })

  function registerBoardAsset() {
    const id = randomUUID()
    db.prepare('INSERT INTO assets(id,mime_type,byte_size,sha256,storage_key,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, 'image/png', 3, createHash('sha256').update('abc').digest('hex'), id, 1)
    return { id, filename: path.join(data, 'assets', id), resource: `asset/${id}` }
  }

  it('accepts real Board scene references without mixing in thumbnail references', async () => {
    const drawing = registerBoardAsset()
    const thumbnail = registerBoardAsset()
    await Promise.all([drawing, thumbnail].map(asset => fs.writeFile(asset.filename, 'abc')))
    const boardId = randomUUID()
    const boards = new SqliteBoardRepository(db)
    const assets = new SqliteAssetRepository(db)
    boards.createBoardWithScene(boardId, 'Fixture', 1, null, {
      engineData: { elements: [{ type: 'image', fileId: 'drawing' }], fileMap: { drawing: drawing.id } },
      persistentAppState: {},
      assetRefs: [drawing.id],
    })
    assets.replaceReferences({ ownerType: 'board', ownerId: boardId, purpose: 'thumbnail' }, [thumbnail.id], 1)
    expect(boards.getBoard(boardId)?.sceneRecord.scene.assetRefs).toEqual([drawing.id])

    const scan = () => scanDataIntegrity({ db, vault, data })
    const valid = await scan()
    expect(valid.issues.filter(issue => issue.domain === 'board')).toEqual([])
    expect(() => requirePairingEligibility(valid, 'owner-enrollment')).not.toThrow()

    assets.replaceReferences({ ownerType: 'board', ownerId: boardId, purpose: 'scene' }, [], 1)
    const invalid = await scan()
    expect(invalid.issues).toContainEqual(expect.objectContaining({
      domain: 'board', code: 'board-scene-invalid', severity: 'critical', resource: `board/${boardId}`,
    }))
    expect(() => requirePairingEligibility(invalid, 'owner-enrollment')).toThrow('storage-pairing-integrity-blocked')
  })

  it('reports confirmed Board asset loss without deleting registry data', async () => {
    const { id, resource } = registerBoardAsset()
    const report = await scanDataIntegrity({ db, vault, data })
    expect(report.issues).toContainEqual(expect.objectContaining({
      domain: 'board', code: 'board-asset-missing', status: 'missing', severity: 'missing-data', resource,
    }))
    expect(migrationEligibility(report)).toMatchObject({ partialExportAvailable: true, completeExportAvailable: false })
    expect(db.prepare('SELECT id FROM assets').pluck().get()).toBe(id)
  })

  it.each(['unreadable', 'stat-denied', 'symlink', 'directory', 'removed-during-read', 'changed-during-read', 'mismatched', 'verified'] as const)(
    'correctly classifies a %s Board asset without allowing omission', async state => {
      const { filename, resource } = registerBoardAsset()
      if (state === 'symlink') {
        const target = path.join(root, 'target')
        await fs.writeFile(target, 'abc')
        await fs.symlink(target, filename, 'file')
      } else if (state === 'directory') {
        await fs.mkdir(filename)
      } else {
        await fs.writeFile(filename, state === 'mismatched' ? 'def' : 'abc')
      }

      if (state === 'stat-denied') {
        const lstat = fs.lstat.bind(fs)
        vi.spyOn(fs, 'lstat').mockImplementation((async (...args: Parameters<typeof fs.lstat>) => {
          if (args[0] === filename) throw Object.assign(new Error('fixture access denied'), { code: 'EACCES' })
          return Reflect.apply(lstat, fs, args)
        }) as typeof fs.lstat)
      }
      const open = fs.open.bind(fs)
      if (state === 'unreadable' || state === 'removed-during-read' || state === 'changed-during-read') {
        vi.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
          if (file !== filename) return open(file, flags, mode)
          if (state === 'unreadable') throw Object.assign(new Error('fixture access denied'), { code: 'EACCES' })
          const handle = await open(file, flags, mode)
          const read = handle.read.bind(handle)
          vi.spyOn(handle, 'read').mockImplementationOnce((async (...args: Parameters<typeof handle.read>) => {
            if (state === 'removed-during-read') await fs.unlink(filename)
            else await fs.writeFile(filename, 'new content')
            return Reflect.apply(read, handle, args)
          }) as typeof handle.read)
          return handle
        })
      }

      const report = await scanDataIntegrity({ db, vault, data })
      const issues = report.issues.filter(issue => issue.resource === resource)
      const eligibility = migrationEligibility(report)
      expect(eligibility.allowedMissing).toEqual([])
      expect(eligibility.partialExportAvailable).toBe(false)
      if (state === 'verified') {
        expect(issues).toEqual([])
        expect(eligibility.completeExportAvailable).toBe(true)
      } else {
        const suffix = state === 'unreadable' || state === 'stat-denied' ? 'unverifiable'
          : state === 'symlink' || state === 'directory' ? 'unsafe'
          : state === 'mismatched' ? 'content-mismatch' : 'changed-during-inspection'
        expect(issues).toEqual([expect.objectContaining({
          domain: 'board', code: `board-asset-${suffix}`, severity: 'critical',
          status: state === 'mismatched' ? 'mismatched' : 'unverified',
        })])
        expect(eligibility.completeExportAvailable).toBe(false)
        expect(eligibility.blockers).toEqual(issues)
      }
    },
  )

  it('keeps managed image files without registrations informational and does not remove them', async () => {
    const id = randomUUID()
    const resourcePath = `attachments/images/${id}.png`
    const bytes = Buffer.from('unregistered image')
    await fs.mkdir(path.join(vault, 'attachments/images'), { recursive: true })
    await fs.writeFile(path.join(vault, resourcePath), bytes)

    const report = await scanDataIntegrity({ db, vault, data })

    expect(report.issues).toContainEqual(expect.objectContaining({
      domain: 'attachments', code: 'image-file-unregistered', status: 'unregistered',
      severity: 'informational', resource: resourcePath,
    }))
    expect(await fs.readFile(path.join(vault, resourcePath))).toEqual(bytes)
  })

  it('reports encrypted credentials whose Master Key cannot be verified without changing them', async () => {
    const key = Buffer.alloc(32, 7)
    const ciphertext = encryptApiKey('synthetic-key', key)
    key.fill(0)
    db.prepare(`INSERT INTO ai_profiles(id,name,provider,encrypted_api_key,created_at,updated_at)
      VALUES('profile','Profile','openai',?,1,1)`).run(ciphertext)
    const before = db.prepare('SELECT encrypted_api_key FROM ai_profiles WHERE id=?').get('profile')

    const report = await scanDataIntegrity({ db, vault, data, masterKeyEnv: {} })

    expect(report.issues).toContainEqual(expect.objectContaining({
      domain: 'system', code: 'master-key-unavailable-or-mismatched', status: 'unverified', severity: 'critical',
    }))
    expect(db.prepare('SELECT encrypted_api_key FROM ai_profiles WHERE id=?').get('profile')).toEqual(before)
  })

  it('treats symlinked Note paths as unverifiable instead of missing', async () => {
    const id = randomUUID()
    db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(id, 'inbox/link', 'Link', 1, 1)
    await fs.mkdir(path.join(vault, 'inbox'), { recursive: true })
    await fs.writeFile(path.join(root, 'outside.md'), 'private')
    await fs.symlink(path.join(root, 'outside.md'), path.join(vault, 'inbox/link.md'))
    const report = await scanDataIntegrity({ db, vault, data })
    expect(report.issues).toContainEqual(expect.objectContaining({
      domain: 'note', code: 'document-file-unverifiable', status: 'unverified', severity: 'critical',
    }))
    expect(report.complete).toBe(false)
    expect(report.issues).not.toContainEqual(expect.objectContaining({ domain: 'note', code: 'document-file-missing' }))
  })
})
