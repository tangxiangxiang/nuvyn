import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { promises as fs } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { applyMigrations, __setDbForTesting } from '../db.js'
import { CONTENT_DIR, setContentDir } from '../paths.js'
import { captureDurableDirectoryIdentity } from '../durableDirectoryIdentity.js'
import { AttachmentTrash, registerNoteImage, ATTACHMENT_TRASH_DIRECTORY } from '../attachments/trash.js'
import { managedNoteImage } from '../attachments/managedNoteImage.js'
import { readMarkdownResource } from '../markdownResources.js'
import { scanVaultAttachments } from '../attachments/adapters/vaultFiles.js'
import { recordAttachmentOperation } from '../attachments/audit.js'
import { ensureRepo } from '../history/repo.js'
import type { AttachmentCleanupPreview } from '../../shared/attachmentProtocol.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')
let root: string
let db: Database.Database
let dbPath: string
let service: AttachmentTrash
let oldRoot: string
function preview(resourcePath: string): AttachmentCleanupPreview {
  return { resource: { kind: 'vault-file', path: resourcePath }, currentFinding: 'no-current-reference', riskLevel: 'review-required',
    referenceCount: 0, ownerCount: 0, stale: false, coverage: { currentNotes: 'complete', boardReferences: 'complete', historicalVersions: 'not-checked',
      unsavedDrafts: 'not-checked', protectedDiary: 'restricted', boardCheckpoints: 'not-checked', externalChanges: 'not-checked' },
    riskReasons: ['historical-versions-not-checked', 'draft-recovery-not-checked'], deletionAllowed: false, snapshotId: 'test-snapshot', checkedAt: Date.now() }
}
async function image(extension = '.png', bytes = PNG): Promise<string> {
  const resourcePath = `attachments/images/${randomUUID()}${extension}`
  await fs.writeFile(path.join(root, resourcePath), bytes)
  await registerNoteImage(db, root, resourcePath)
  return resourcePath
}
async function recycle(resourcePath: string) {
  const prepared = await service.preview(preview(resourcePath), 1, true)
  expect(prepared).toMatchObject({ quarantineAllowed: true, deletionAllowed: false })
  return service.quarantine(prepared.quarantineToken!, 1, async () => {})
}

describe('Note image recoverable trash', () => {
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-trash-test-'))
    await fs.mkdir(path.join(root, 'attachments/images'), { recursive: true })
    dbPath = path.join(root, 'test.sqlite')
    db = new Database(dbPath)
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = FULL')
    applyMigrations(db)
    __setDbForTesting(db)
    oldRoot = CONTENT_DIR
    setContentDir(root)
    service = new AttachmentTrash(db, root)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    __setDbForTesting(null)
    setContentDir(oldRoot)
    db.close()
    await fs.rm(root, { recursive: true, force: true })
  })

  async function bundleImage() {
    const relative = 'inbox/project/assets/diagram.svg'
    const importId = randomUUID()
    await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true })
    await fs.writeFile(path.join(root, relative), SVG)
    db.prepare("INSERT INTO note_bundle_entries VALUES (?, ?, 'project-image', ?, ?)")
      .run(relative, importId, SVG.length, createHash('sha256').update(SVG).digest('hex'))
    return { relative, importId }
  }

  it.each(['before-link', 'link', 'unlink'])('recovers Bundle ownership after real SIGKILL at recycle %s', async (boundary) => {
    const { relative, importId } = await bundleImage()
    await crash(boundary, 'quarantine', relative)
    await service.reconcile()
    const item = service.list().items[0]!
    expect(item).toMatchObject({ state: 'trashed', resourceId: importId })
    expect(db.prepare('SELECT 1 FROM note_bundle_entries WHERE path=?').get(relative)).toBeUndefined()
    expect(await service.read(relative)).toEqual(SVG)
    await service.restore(item.id)
    expect(db.prepare('SELECT import_id FROM note_bundle_entries WHERE path=?').pluck().get(relative)).toBe(importId)
    expect(await fs.readFile(path.join(root, relative))).toEqual(SVG)
  })

  it.each(['before-link', 'link', 'unlink'])('recovers Bundle ownership after real SIGKILL at restore %s', async (boundary) => {
    const { relative, importId } = await bundleImage()
    const item = await recycle(relative)
    await crash(boundary, 'restore', relative, item.id)
    await service.reconcile()
    expect(service.list().total).toBe(0)
    expect(db.prepare('SELECT import_id FROM note_bundle_entries WHERE path=?').pluck().get(relative)).toBe(importId)
    expect(await fs.readFile(path.join(root, relative))).toEqual(SVG)
  })

  it.each(['before-unlink', 'unlink'])('recovers Bundle trash after real SIGKILL at purge %s', async (boundary) => {
    const { relative } = await bundleImage()
    const item = await recycle(relative)
    await crash(boundary, 'purge', relative, item.id)
    await service.reconcile()
    expect(db.prepare('SELECT 1 FROM note_bundle_entries WHERE path=?').get(relative)).toBeUndefined()
    if (boundary === 'before-unlink') {
      expect(service.list().items[0]?.state).toBe('trashed')
      expect(await service.read(relative)).toEqual(SVG)
    } else {
      expect(service.list().total).toBe(0)
      expect(await service.read(relative)).toBeNull()
    }
  })

  it('recovers the purge journal without deleting remaining bytes on startup', async () => {
    const resourcePath = await image()
    const item = await recycle(resourcePath)
    const file = path.join(root, ATTACHMENT_TRASH_DIRECTORY, item.id + '.png')
    const unlink = vi.spyOn(fs, 'unlink').mockRejectedValueOnce(Object.assign(new Error('no access'), { code: 'EPERM' }))
    try {
      await expect(service.purge(item.id, async () => {}, new AbortController().signal)).rejects.toMatchObject({ code: 'EPERM' })
      expect(service.list().items[0]).toMatchObject({ id: item.id, state: 'trashed' })
    } finally { unlink.mockRestore() }
    db.prepare("UPDATE attachment_trash SET state = 'purging' WHERE id = ?").run(item.id)
    await service.reconcile()
    expect(service.list().items[0]).toMatchObject({ id: item.id, state: 'trashed' })
    expect(await fs.readFile(file)).toEqual(PNG)

    // Simulate process termination after unlink and before database finalization.
    db.prepare("UPDATE attachment_trash SET state = 'purging' WHERE id = ?").run(item.id)
    await fs.unlink(file)
    await service.reconcile()
    await service.reconcile()
    expect(service.list().total).toBe(0)
    expect(db.prepare("SELECT 1 FROM note_image_identity WHERE path = ?").get(resourcePath)).toBeUndefined()
  })

  it.each([['.png', PNG], ['.svg', SVG], ['.jpg', Buffer.from([255, 216, 255])], ['.jpeg', Buffer.from([255, 216, 255])],
    ['.gif', Buffer.from('GIF89a')], ['.webp', Buffer.from('RIFF0000WEBP')], ['.avif', Buffer.from('0000ftypavif')]])('recycles and restores %s with unchanged bytes and original generation', async (extension, bytes) => {
    const resourcePath = await image(extension, bytes)
    const stat = await fs.stat(path.join(root, resourcePath))
    const item = await recycle(resourcePath)
    await expect(fs.stat(path.join(root, resourcePath))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(service.list().items).toHaveLength(1)
    expect((await scanVaultAttachments(root)).items).toHaveLength(0)
    expect(await service.read(resourcePath)).toEqual(bytes)
    const read = await readMarkdownResource('image', resourcePath)
    expect(read.kind).toBe('image')
    await service.restore(item.id)
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(bytes)
    expect((await fs.stat(path.join(root, resourcePath))).ino).toBe(stat.ino)
    expect(service.list().total).toBe(0)
    expect((await scanVaultAttachments(root)).items).toHaveLength(1)
    await service.restore(item.id) // Idempotent retry.
  })

  it('revalidates a legacy image before recycling and rejects other resource classes', async () => {
    const raw = `attachments/images/${randomUUID()}.png`
    await fs.writeFile(path.join(root, raw), PNG)
    const prepared = await service.preview(preview(raw), 1, true)
    await fs.writeFile(path.join(root, raw), Buffer.concat([PNG, PNG]))
    await expect(service.quarantine(prepared.quarantineToken!, 1, async () => {})).rejects.toThrow()
    const trashed = await recycle(raw)
    await service.restore(trashed.id)
    expect(await fs.readFile(path.join(root, raw))).toEqual(Buffer.concat([PNG, PNG]))
    for (const resource of [{ kind: 'asset', id: randomUUID() }, { kind: 'board-material', id: randomUUID() },
      { kind: 'vault-file', path: 'diary/image.png' }, { kind: 'vault-file', path: '../images/a.png' },
      { kind: 'vault-file', path: 'inbox/file.md' }, { kind: 'vault-file', path: 'inbox/image.png' }] as const) {
      expect(await service.preview({ ...preview(raw), resource }, 1, true)).toMatchObject({ quarantineAllowed: false, quarantineReason: 'unsupported' })
    }
    expect(managedNoteImage('attachments/images/../../x.png')).toBeNull()
  })

  it('fails closed for current use, stale/partial indexes, session/token changes and a newly added reference', async () => {
    const resourcePath = await image()
    const base = preview(resourcePath)
    for (const value of [{ ...base, stale: true }, { ...base, currentFinding: 'in-use' as const },
      { ...base, coverage: { ...base.coverage, currentNotes: 'partial' as const } }]) {
      expect((await service.preview(value, 1, true)).quarantineAllowed).toBe(false)
    }
    expect((await service.preview(base, 1, false)).quarantineAllowed).toBe(false)
    const prepared = await service.preview(base, 1, true)
    await expect(service.quarantine(prepared.quarantineToken!, 2, async () => {})).rejects.toThrow()
    await expect(service.quarantine(`${prepared.quarantineToken}changed`, 1, async () => {})).rejects.toThrow()
    await expect(service.quarantine(prepared.quarantineToken!, 1, async () => { throw new Error('new reference') })).rejects.toThrow('new reference')
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    expect(service.list().total).toBe(0)
  })

  it('blocks a preflight token and a restore when a Bundle journal reserves the same attachment', async () => {
    const resourcePath = await image()
    const prepared = await service.preview(preview(resourcePath), 1, true)
    expect(prepared.quarantineAllowed).toBe(true)
    await fs.mkdir(path.join(root, 'inbox'))
    const directories = await Promise.all(['inbox', 'attachments', 'attachments/images'].map(async relative => ({
      path: relative, owned: false, generation: await captureDurableDirectoryIdentity(path.join(root, relative)),
    })))
    const manifest = JSON.stringify({
      version: 3, id: randomUUID(), folder: 'inbox', ancestors: [], directories,
      vaultRoot: await captureDurableDirectoryIdentity(root),
      files: [{
        path: resourcePath, kind: 'image', phase: 'planned', size: PNG.byteLength,
        hash: createHash('sha256').update(PNG).digest('hex'),
      }],
    })
    const reserve = () => db.prepare('INSERT INTO note_import_journal(id, manifest) VALUES (1, ?)').run(manifest)
    const release = () => db.prepare('DELETE FROM note_import_journal WHERE id = 1').run()

    reserve()
    const checkReferences = vi.fn(async () => {})
    await expect(service.quarantine(prepared.quarantineToken!, 1, checkReferences))
      .rejects.toMatchObject({ code: 'NOTE_IMPORT_RECOVERY_REQUIRED', status: 409 })
    expect(checkReferences).not.toHaveBeenCalled()
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    expect(service.list().total).toBe(0)
    release()

    const item = await service.quarantine(prepared.quarantineToken!, 1, checkReferences)
    reserve()
    await expect(service.restore(item.id)).rejects.toMatchObject({ code: 'NOTE_IMPORT_RECOVERY_REQUIRED', status: 409 })
    expect(await service.read(resourcePath)).toEqual(PNG)
    expect(service.list().items[0]?.state).toBe('trashed')
    release()

    await service.restore(item.id)
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    expect(service.list().total).toBe(0)
  })

  it('does not recycle a replaced generation, modified content, or a symbolic link', async () => {
    const resourcePath = await image()
    const prepared = await service.preview(preview(resourcePath), 1, true)
    await fs.unlink(path.join(root, resourcePath))
    await fs.writeFile(path.join(root, resourcePath), PNG)
    await expect(service.quarantine(prepared.quarantineToken!, 1, async () => {})).rejects.toThrow()
    const changed = await image()
    await fs.writeFile(path.join(root, changed), Buffer.from('changed'))
    expect(await service.preview(preview(changed), 1, true)).toMatchObject({
      quarantineAllowed: false, quarantineReason: 'identity-changed',
    })
    await fs.unlink(path.join(root, resourcePath))
    await fs.symlink(path.join(root, changed), path.join(root, resourcePath))
    expect((await service.preview(preview(resourcePath), 1, true)).quarantineAllowed).toBe(false)
  })

  it.each([
    ['EACCES', 'storage-permission'],
    ['EROFS', 'storage-read-only'],
  ])('fails safely and classifies %s without exposing raw storage errors', async (code, reason) => {
    const resourcePath = await image()
    const mkdir = vi.spyOn(fs, 'mkdir').mockRejectedValueOnce(Object.assign(new Error('/private/storage'), { code }))
    try {
      const result = await service.preview(preview(resourcePath), 1, true)
      expect(result).toMatchObject({ quarantineAllowed: false, quarantineReason: reason })
      expect(result).not.toHaveProperty('quarantineToken')
      expect(JSON.stringify(result)).not.toContain('/private/storage')
      expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    } finally {
      mkdir.mockRestore()
    }
  })

  it('reports that source and recycle directories are on different filesystems', async () => {
    const resourcePath = await image()
    const lstat = fs.lstat.bind(fs)
    const spy = vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
      const stat = await lstat(...args)
      if (args[0] !== path.join(root, 'attachments/images')) return stat
      const change = Object.create(stat)
      Object.defineProperty(change, 'dev', { value: Number(stat.dev) + 1 })
      return change
    })
    try {
      const result = await service.preview(preview(resourcePath), 1, true)
      expect(result).toMatchObject({ quarantineAllowed: false, quarantineReason: 'storage-cross-device' })
      expect(result).not.toHaveProperty('quarantineToken')
      expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    } finally {
      spy.mockRestore()
    }
  })

  it('identifies an unsupported directory sync without allowing recycling', async () => {
    const resourcePath = await image()
    const open = fs.open.bind(fs)
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args)
      if (args[0] === path.join(root, '.nuvyn')) {
        vi.spyOn(handle, 'sync').mockRejectedValueOnce(Object.assign(new Error('/private/storage'), { code: 'EOPNOTSUPP' }))
      }
      return handle
    })
    try {
      const result = await service.preview(preview(resourcePath), 1, true)
      expect(result).toMatchObject({ quarantineAllowed: false, quarantineReason: 'storage-sync-unsupported' })
      expect(result).not.toHaveProperty('quarantineToken')
      expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    } finally {
      spy.mockRestore()
    }
  })

  it.each([
    ['win32', 'development', 'EPERM', true],
    ['win32', 'development', 'EIO', false],
    ['win32', 'production', 'EPERM', false],
    ['linux', 'development', 'EPERM', false],
  ] as const)('handles directory sync for %s %s (%s) with the intended safety boundary', async (platform, env, code, allowed) => {
    const resourcePath = await image()
    const open = fs.open.bind(fs)
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform })
    vi.stubEnv('NODE_ENV', env)
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args)
      if (args[1] === 'r' && (await handle.stat()).isDirectory()) {
        vi.spyOn(handle, 'sync').mockRejectedValueOnce(Object.assign(new Error('directory sync failed'), { code }))
      }
      return handle
    })
    try {
      const prepared = await service.preview(preview(resourcePath), 1, true)
      expect(prepared.quarantineAllowed).toBe(allowed)
      if (allowed) {
        const item = await service.quarantine(prepared.quarantineToken!, 1, async () => {})
        expect(await service.read(resourcePath)).toEqual(PNG)
        await service.restore(item.id)
        expect(service.list().total).toBe(0)
      } else {
        expect(prepared).not.toHaveProperty('quarantineToken')
        expect(service.list().total).toBe(0)
      }
      expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    } finally {
      spy.mockRestore()
      vi.unstubAllEnvs()
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })

  it('rejects restore conflicts even with identical bytes and rejects historical reads of replacements', async () => {
    const resourcePath = await image()
    const item = await recycle(resourcePath)
    await fs.writeFile(path.join(root, resourcePath), PNG)
    await expect(service.restore(item.id)).rejects.toThrow()
    await expect(readMarkdownResource('image', resourcePath)).rejects.toThrow()
    expect(await fs.readFile(path.join(root, `${ATTACHMENT_TRASH_DIRECTORY}/${item.id}.png`))).toEqual(PNG)
    await fs.unlink(path.join(root, resourcePath))
    await service.restore(item.id)
  })

  it('keeps SVG safety validation on fallback reads', async () => {
    const resourcePath = await image('.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))
    await recycle(resourcePath)
    await expect(readMarkdownResource('image', resourcePath)).rejects.toMatchObject({ code: 'resource-invalid-svg' })
  })

  it('keeps historical image reads working when the empty active image directory is removed', async () => {
    const resourcePath = await image()
    await recycle(resourcePath)
    await fs.rmdir(path.join(root, 'attachments/images'))
    expect((await readMarkdownResource('image', resourcePath)).content).toEqual(PNG)
  })

  it('preserves the original when linking fails and retries its journal after restart', async () => {
    const resourcePath = await image()
    const link = vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
    await expect(recycle(resourcePath)).rejects.toThrow('disk full')
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    expect(service.list().items[0]?.state).toBe('recycling')
    expect(await service.preview(preview(resourcePath), 1, true)).toMatchObject({
      quarantineAllowed: false, quarantineReason: 'trash-operation-pending',
    })
    link.mockRestore()
    await new AttachmentTrash(db, root).reconcile()
    expect(service.list().items[0]?.state).toBe('trashed')
    expect(await service.read(resourcePath)).toEqual(PNG)
  })

  it('uses FULL journal durability for a WAL NORMAL connection and restores its setting', async () => {
    db.pragma('synchronous = NORMAL')
    const resourcePath = await image()
    const link = fs.link.bind(fs)
    vi.spyOn(fs, 'link').mockImplementation(async (...args) => {
      expect(db.pragma('synchronous', { simple: true })).toBe(2)
      return link(...args)
    })
    const item = await recycle(resourcePath)
    expect(db.pragma('synchronous', { simple: true })).toBe(1)
    await service.restore(item.id)
    expect(db.pragma('synchronous', { simple: true })).toBe(1)
  })

  it('does not lose trash records when audit retention removes old events', async () => {
    const resourcePath = await image()
    await recycle(resourcePath)
    for (let index = 0; index < 510; index += 1) {
      recordAttachmentOperation(db, { operation: 'attachment-manager-upload', resourceType: 'vault-image', resourceId: randomUUID(), sourceWorkspace: 'local-file', targetWorkspace: 'note-library', result: 'success' })
    }
    expect(db.prepare('SELECT count(*) AS n FROM attachment_operation_audit').get()).toEqual({ n: 500 })
    expect(service.list().total).toBe(1)
    expect(await service.read(resourcePath)).toEqual(PNG)
  })

  it('expires confirmation tokens without moving files', async () => {
    const resourcePath = await image()
    const prepared = await service.preview(preview(resourcePath), 1, true)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    await expect(service.quarantine(prepared.quarantineToken!, 1, async () => {})).rejects.toThrow()
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
  })

  it('reads an actual old Git Markdown version after recycling and excludes trash from history', async () => {
    const resourcePath = await image()
    await fs.mkdir(path.join(root, 'archive'))
    await fs.writeFile(path.join(root, 'archive/historical.md'), `# History\n\n![old](@/${resourcePath})`)
    await fs.writeFile(path.join(root, '.gitignore'), '') // Existing user policy must still gain trash exclusion.
    await ensureRepo(root)
    const git = promisify(execFile)
    await git('git', ['-C', root, 'add', 'archive/historical.md', resourcePath])
    await git('git', ['-C', root, '-c', 'user.name=Test Owner', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'test: historical image fixture'])
    await fs.writeFile(path.join(root, 'archive/historical.md'), '# No current image')
    await recycle(resourcePath)
    const old = await git('git', ['-C', root, 'show', 'HEAD:archive/historical.md'])
    expect(old.stdout).toContain(`@/${resourcePath}`)
    const result = await readMarkdownResource('image', resourcePath)
    expect(result.content).toEqual(PNG)
    expect(await fs.readFile(path.join(root, '.git/info/exclude'), 'utf8')).toContain('/.nuvyn/attachment-trash/')
    const untracked = await git('git', ['-C', root, 'ls-files', '--others', '--exclude-standard'])
    expect(untracked.stdout).not.toContain('attachment-trash')
  })

  it('preserves source and unknown incumbent when a trash destination conflicts', async () => {
    const resourcePath = await image()
    const link = vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
    await expect(recycle(resourcePath)).rejects.toThrow()
    link.mockRestore()
    const record = service.list().items[0]!
    const destination = path.join(root, ATTACHMENT_TRASH_DIRECTORY, `${record.id}.png`)
    await fs.writeFile(destination, PNG) // Same content, wrong generation.
    await service.reconcile()
    expect(service.list().items[0]?.state).toBe('recycling')
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
    expect(await fs.readFile(destination)).toEqual(PNG)
  })

  it('serializes duplicate recycle requests without losing or duplicating the binary', async () => {
    const resourcePath = await image()
    const prepared = await service.preview(preview(resourcePath), 1, true)
    const results = await Promise.allSettled([
      service.quarantine(prepared.quarantineToken!, 1, async () => {}),
      service.quarantine(prepared.quarantineToken!, 1, async () => {}),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(service.list().items).toHaveLength(1)
    expect(await service.read(resourcePath)).toEqual(PNG)
  })

  it('rejects hidden-directory symlinks and never follows them', async () => {
    const resourcePath = await image()
    await fs.symlink(path.join(root, 'attachments'), path.join(root, '.nuvyn'))
    expect((await service.preview(preview(resourcePath), 1, true)).quarantineAllowed).toBe(false)
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
  })

  it('paginates/searches trash separately from active storage and persists across reopening SQLite', async () => {
    const first = await image()
    await recycle(first)
    await recycle(await image('.svg', SVG))
    expect(service.list('', 0, 1)).toMatchObject({ total: 2, knownBytes: PNG.length + SVG.length })
    expect(service.list('', 1, 1).items).toHaveLength(1)
    expect(service.list(first).items).toHaveLength(1)
    db.close()
    db = new Database(dbPath)
    __setDbForTesting(db)
    service = new AttachmentTrash(db, root)
    expect(service.list().total).toBe(2)
    expect(await service.read(first)).toEqual(PNG)
    expect(db.prepare('SELECT count(*) AS n FROM attachment_operation_audit').get()).toEqual({ n: 2 })
  })

  it.each(['before-link', 'link', 'unlink'])('recovers after real SIGKILL at recycle %s boundary', async (boundary) => {
    const resourcePath = await image()
    await crash(boundary, 'quarantine', resourcePath)
    await service.reconcile()
    expect(service.list().items[0]?.state).toBe('trashed')
    expect(await service.read(resourcePath)).toEqual(PNG)
    await service.restore(service.list().items[0]!.id)
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
  })
  it.each(['before-unlink', 'unlink'])('recovers after real SIGKILL at permanent delete %s boundary', async (boundary) => {
    const resourcePath = await image()
    const item = await recycle(resourcePath)
    await crash(boundary, 'purge', resourcePath, item.id)
    expect(service.list().items[0]?.state).toBe('purging')
    await service.reconcile()
    await service.reconcile()
    if (boundary === 'before-unlink') {
      expect(service.list().items[0]?.state).toBe('trashed')
      expect(await service.read(resourcePath)).toEqual(PNG)
    } else {
      expect(service.list().total).toBe(0)
      expect(await service.read(resourcePath)).toBeNull()
      expect(db.prepare('SELECT 1 FROM note_image_identity WHERE path = ?').get(resourcePath)).toBeUndefined()
    }
  })
  it.each(['before-link', 'link', 'unlink'])('recovers after real SIGKILL at restore %s boundary', async (boundary) => {
    const resourcePath = await image()
    const item = await recycle(resourcePath)
    await crash(boundary, 'restore', resourcePath, item.id)
    await service.reconcile()
    expect(service.list().total).toBe(0)
    expect(await fs.readFile(path.join(root, resourcePath))).toEqual(PNG)
  })
})

async function crash(boundary: string, operation: string, resourcePath: string, recordId = ''): Promise<void> {
  const child = spawn(process.execPath, ['--import', 'tsx', path.resolve('server/__tests__/fixtures/attachment-trash-crash.ts'), root, dbPath, boundary, operation, resourcePath, recordId], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', (code, signal) => resolve({ code, signal }))
  })
  expect(result.signal, stderr).toBe('SIGKILL')
}
