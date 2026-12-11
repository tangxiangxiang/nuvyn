import { createHash, randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { applyMigrations } from '../db.js'
import { encryptApiKey } from '../ai/keyEncryption.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { scanDataIntegrity } from '../dataIntegrity.js'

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

  it('reports Board asset loss without deleting registry data', async () => {
    const id = randomUUID()
    db.prepare('INSERT INTO assets(id,mime_type,byte_size,sha256,storage_key,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, 'image/png', 3, createHash('sha256').update('abc').digest('hex'), id, 1)
    const report = await scanDataIntegrity({ db, vault, data })
    expect(report.issues).toContainEqual(expect.objectContaining({
      domain: 'board', code: 'board-asset-missing', status: 'missing', resource: `asset/${id}`,
    }))
    expect(db.prepare('SELECT id FROM assets').pluck().get()).toBe(id)
  })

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
