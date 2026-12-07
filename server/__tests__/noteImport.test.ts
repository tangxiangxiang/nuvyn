import { randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import app, { __setMetadataDbForTesting } from '../index.js'
import { __setAtomicWriteTestHooksForTesting } from '../atomicTextWrite.js'
import { CONTENT_DIR, setContentDir } from '../paths.js'
import { __resetLinkIndexForTesting } from '../linkIndex.js'
import { getDocumentMetadata, saveDocumentMetadata } from '../documentMetadata.js'
import { planNoteImport, validateNoteImportInput } from '../noteImportPlan.js'
import { __setNoteImportHookForTesting, recoverNoteImport } from '../noteImportTransaction.js'
import { createSession } from '../auth/session.js'
import { closeAuthTestContext, createAuthenticatedTestContext, withAuthCookie } from './helpers/auth.js'
import { getMetadataMigrationRecord } from '../metadataMigration.js'
import { NOTE_IMPORT_LIMITS, type NoteImportPreview } from '../../shared/noteImportProtocol.js'

const origin = 'http://127.0.0.1:3000'
const originalRoot = CONTENT_DIR
let root: string
let auth: ReturnType<typeof createAuthenticatedTestContext>

function file(name: string, body: string | Uint8Array = '') {
  return { name, bytes: typeof body === 'string' ? Buffer.from(body) : body }
}

function upload(
  action: string,
  selected: ReturnType<typeof file>[],
  options: { folder?: string; strategy?: string; token?: string | null; cookie?: string | false; origin?: string; signal?: AbortSignal } = {},
) {
  const body = new FormData()
  body.set('manifest', JSON.stringify({
    folder: options.folder ?? 'inbox',
    strategy: options.strategy ?? 'keep-both',
    names: selected.map(item => item.name),
    token: options.token,
  }))
  for (const item of selected) body.append('file', new Blob([Buffer.from(item.bytes)]), 'upload.md')
  const request = new Request(origin + '/api/note-import/' + action, {
    method: 'POST', body, signal: options.signal, headers: { Origin: options.origin ?? origin },
  })
  return app.fetch(options.cookie === false ? request : withAuthCookie({ cookie: options.cookie ?? auth.cookie }, request))
}

async function preview(files: ReturnType<typeof file>[], options?: Parameters<typeof upload>[2]) {
  const response = await upload('preview', files, options)
  expect(response.status).toBe(200)
  return response.json() as Promise<NoteImportPreview>
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-note-import-'))
  setContentDir(root)
  await Promise.all(['inbox', 'literature', 'archive', 'diary'].map(folder => fs.mkdir(path.join(root, folder))))
  auth = createAuthenticatedTestContext()
  __setMetadataDbForTesting(auth.db)
  __resetLinkIndexForTesting()
})
afterEach(async () => {
  __setNoteImportHookForTesting()
  __setAtomicWriteTestHooksForTesting(null)
  vi.restoreAllMocks()
  __setMetadataDbForTesting(null)
  closeAuthTestContext(auth)
  setContentDir(originalRoot)
  __resetLinkIndexForTesting()
  await fs.rm(root, { recursive: true, force: true })
})

describe('Markdown import validation', () => {
  it('keeps valid UTF-8 bytes, including empty files, BOM, CRLF, Unicode and fenced content', () => {
    const raw = '\ufeff# 标题 🚀\r\n\r\n```text\r\nkeep me\r\n```'
    const checked = validateNoteImportInput(file('中文.MD', raw))
    expect(checked.raw).toBe(raw)
    expect(checked.entry).toMatchObject({ normalizedName: /^note-[a-f0-9]+\.md$/, title: '标题 🚀' })
    expect(validateNoteImportInput(file('Emoji 🚀.md')).entry.title).toBe('Emoji 🚀')
    expect(validateNoteImportInput(file('empty.md')).entry.issue).toBeUndefined()
    expect(validateNoteImportInput(file('CON.md')).entry.normalizedName).toBe('note-con.md')
    expect(validateNoteImportInput(file('notes.md', '```md\n# inside fence\n```\n# Actual title')).entry.title).toBe('Actual title')
  })

  it.each([
    ['../secret.md', '', 'invalid-name'], ['/absolute.md', '', 'invalid-name'],
    ['C:\\drive.md', '', 'invalid-name'], ['.git.md', '', 'invalid-name'],
    ['bad\0name.md', '', 'invalid-name'], ['bad\ud800.md', '', 'invalid-name'],
    ['file.txt', 'text', 'unsupported-format'], ['file.zip', 'text', 'unsupported-format'],
    ['broken.md', Uint8Array.of(0xc0, 0xaf), 'invalid-text'],
    ['binary.md', Uint8Array.of(0x50, 0x4b, 0, 5), 'invalid-text'],
    ['controls.md', 'a\u0001b', 'invalid-text'],
    ['legacy.md', '---javascript\n({ title: "legacy" })\n---\n# Body', 'unsupported-frontmatter'],
    ['alias.md', '---\ncustom: &value [*value]\n---\nBody', 'frontmatter-limit'],
    ['unclosed-alias.md', '---\ncustom: &value [*value]', 'frontmatter-limit'],
    ['oversized.md', new Uint8Array(NOTE_IMPORT_LIMITS.fileBytes + 1), 'too-large'],
  ] as const)('rejects unsupported input %s', (name, raw, code) => {
    expect(validateNoteImportInput(file(name, raw)).entry.issue).toBe(code)
  })

  it('parses supported metadata and preserves malformed YAML, unknown keys and untrusted IDs in source only', async () => {
    const malformed = '---\ntags: [invalid\n---\n# Still accessible\n\nContent'
    const raw = '\ufeff---\r\ntitle: 真正标题\r\ntags: [Java, java, 并发]\r\nsummary: A short summary\r\ncreated: 2026-01-23\r\nid: external-id\r\npermissions: admin\r\ncustom: retained\r\n---\r\n# Ignored title\r\n'
    const files = [file('标题.MD', raw), file('malformed.md', malformed), file('Empty.MD')]
    const plan = await preview(files)
    expect(await fs.readdir(path.join(root, 'inbox'))).toEqual([])
    expect(auth.db.prepare('SELECT COUNT(*) AS count FROM documents').get()).toEqual({ count: 0 })
    const result = await upload('apply', files, { token: plan.token })
    expect(result.status).toBe(200)
    const { paths } = await result.json() as { paths: string[] }
    const imported = getDocumentMetadata(auth.db, paths[0]!)!
    expect(imported).toMatchObject({ title: '真正标题', tags: ['Java', '并发'], summary: 'A short summary' })
    expect(imported.id).not.toBe('external-id')
    expect(imported.createdAt).toBe(Date.UTC(2026, 0, 23))
    expect(getMetadataMigrationRecord(auth.db, paths[0]!)).toMatchObject({ status: 'verified', documentId: imported.id })
    expect(new Set(paths.map(value => getDocumentMetadata(auth.db, value)?.id)).size).toBe(3)
    expect(await fs.readFile(path.join(root, paths[0]! + '.md'), 'utf8')).toBe(raw)
    const read = await app.fetch(withAuthCookie(auth, new Request(origin + '/api/posts/inbox/malformed')))
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ raw: malformed, metadata: { title: 'Still accessible' } })
    expect(await fs.readFile(path.join(root, 'inbox/empty.md'), 'utf8')).toBe('')
  })

  it('enforces total count and byte limits before validating the batch', async () => {
    const selected = Array.from({ length: NOTE_IMPORT_LIMITS.files + 1 }, (_, index) => file(index + '.md'))
    expect((await upload('preview', selected)).status).toBe(413)
    const large = new Uint8Array(NOTE_IMPORT_LIMITS.fileBytes)
    await expect(planNoteImport(root, auth.db, 'inbox', 'skip', Array.from({ length: 9 }, (_, index) => file(index + '.md', large))))
      .rejects.toMatchObject({ code: 'resource-limit' })
  })
})

describe('Markdown import plans and source references', () => {
  it('reserves original names, treats case aliases and folders as occupied, and keeps distinct identities', async () => {
    await fs.writeFile(path.join(root, 'inbox/FOO.MD'), 'external bytes')
    await fs.mkdir(path.join(root, 'inbox/bar'))
    saveDocumentMetadata(auth.db, { path: 'inbox/metadata-only', title: 'Stored title' })
    const selected = ['foo.md', 'foo-1.md', 'Foo.MD', 'bar.md', 'metadata-only.md'].map(name => file(name, '# New'))
    const plan = await preview(selected)
    expect(plan.entries.map(entry => entry.path)).toEqual([
      'inbox/foo-2', 'inbox/foo-1', 'inbox/foo-3', 'inbox/bar-1', 'inbox/metadata-only-1',
    ])
    const applied = await upload('apply', selected, { token: plan.token })
    expect(applied.status).toBe(200)
    expect(await fs.readFile(path.join(root, 'inbox/FOO.MD'), 'utf8')).toBe('external bytes')
    expect(getDocumentMetadata(auth.db, 'inbox/metadata-only')?.title).toBe('Stored title')
    const ids = plan.entries.map(entry => getDocumentMetadata(auth.db, entry.path!)?.id)
    expect(new Set(ids).size).toBe(selected.length)
    expect(ids.every(Boolean)).toBe(true)
  })

  it('updates only proven batch destinations and preserves shared definitions, anchors, aliases and other resources', async () => {
    await fs.writeFile(path.join(root, 'inbox/transaction.md'), '# Incumbent')
    const source = [
      '[transaction](./transaction.md#section)', '[[transaction#section|Alias]]',
      '[one][same], [two][same]', '', '[same]: transaction.md#section "A title"', '',
      '[Chinese](./%E4%B8%AD%E6%96%87.md#section)', '[unknown](../somewhere/transaction.md)',
      '![image](./missing.png)', '<<< ./snippet.ts', '<!--@include: ./missing.md-->',
      '[external](https://example.invalid/note.md)', '`[[transaction]]`',
      '```md', '[code](./transaction.md)', '```', '',
    ].join('\r\n')
    const files = [file('source.md', source), file('transaction.md', '# Section'), file('中文.md', '# Section')]
    const plan = await preview(files)
    expect(plan.entries[0]?.warnings).toEqual(expect.arrayContaining(['local-resources', 'unmapped-reference']))
    expect((await upload('apply', files, { token: plan.token })).status).toBe(200)
    const localName = plan.entries[2]!.normalizedName
    expect(await fs.readFile(path.join(root, 'inbox/source.md'), 'utf8')).toBe(source
      .replace('./transaction.md#section', './transaction-1.md#section')
      .replace('[[transaction#section', '[[@/inbox/transaction-1#section')
      .replace('[same]: transaction.md', '[same]: ./transaction-1.md')
      .replace('./%E4%B8%AD%E6%96%87.md', './' + localName))
  })

  it('warns about skipped and ambiguous sibling references and leaves their original expression intact', async () => {
    await fs.writeFile(path.join(root, 'inbox/skipped.md'), 'original')
    const source = '[[skipped]] and [ambiguous](./same.md)'
    const selected = [file('source.md', source), file('skipped.md'), file('same.md'), file('SAME.md')]
    const plan = await preview(selected, { strategy: 'skip' })
    expect(plan).toMatchObject({ createCount: 2, skipCount: 2 })
    expect(plan.entries[0]?.warnings).toEqual(['skipped-reference', 'ambiguous-reference'])
    expect((await upload('apply', selected, { strategy: 'skip', token: plan.token })).status).toBe(200)
    expect(await fs.readFile(path.join(root, 'inbox/source.md'), 'utf8')).toBe(source)
    expect(await fs.readFile(path.join(root, 'inbox/skipped.md'), 'utf8')).toBe('original')
  })

  it('rejects unowned, unsafe and stale plans before writing any user files', async () => {
    const files = [file('one.md')]
    expect((await upload('preview', files, { cookie: false })).status).toBe(401)
    expect((await upload('preview', files, { origin: 'https://example.invalid' })).status).toBe(403)
    for (const folder of ['../outside', 'diary', 'diary/folder', '.git', 'attachments/images']) {
      expect((await upload('preview', files, { folder })).status).toBe(422)
    }
    await fs.symlink(path.join(root, 'inbox'), path.join(root, 'alias'), 'dir')
    expect((await upload('preview', files, { folder: 'alias' })).status).toBe(409)
    const plan = await preview(files)
    const additional = createSession(auth.db, auth.userId, { now: Date.now() })
    const anotherCookie = auth.runtime.config.cookie.name + '=' + additional.rawToken
    expect((await upload('apply', files, { token: plan.token, cookie: anotherCookie })).status).toBe(409)
    expect((await upload('apply', [file('one.md', 'changed')], { token: plan.token })).status).toBe(409)
    await fs.writeFile(path.join(root, 'inbox/one.md'), 'external')
    expect((await upload('apply', files, { token: plan.token })).status).toBe(409)
    expect(await fs.readFile(path.join(root, 'inbox/one.md'), 'utf8')).toBe('external')
    const other = await preview([file('a.md')])
    await fs.rename(path.join(root, 'inbox'), path.join(root, 'old'))
    await fs.mkdir(path.join(root, 'inbox'))
    expect((await upload('apply', [file('a.md')], { token: other.token })).status).toBe(409)
    expect(await fs.readdir(path.join(root, 'inbox'))).toEqual([])
  })
})

describe('Markdown import transaction', () => {
  it('handles idempotent retries and updates the link index for still-open documents', async () => {
    await fs.writeFile(path.join(root, 'inbox/existing.md'), '[[retry]]')
    const indexUrl = new Request(origin + '/api/links/index')
    expect((await app.fetch(withAuthCookie(auth, indexUrl))).status).toBe(200)
    const files = [file('retry.md', '# Title\n#tag')]
    const plan = await preview(files)
    const first = await upload('apply', files, { token: plan.token })
    expect(first.status).toBe(200)
    const result = await first.json()
    const priorId = getDocumentMetadata(auth.db, 'inbox/retry')?.id
    expect(await (await upload('apply', files, { token: plan.token })).json()).toEqual(result)
    expect(getDocumentMetadata(auth.db, 'inbox/retry')?.id).toBe(priorId)
    expect(await fs.readdir(path.join(root, 'inbox'))).toEqual(['existing.md', 'retry.md'])
    const current = await (await app.fetch(withAuthCookie(auth, indexUrl))).json() as { outgoing: Record<string, Array<{ target: string }>> }
    expect(current.outgoing['inbox/existing']?.[0]?.target).toBe('inbox/retry')
  })

  it('rolls back on SQLite failure with no partial document metadata or files', async () => {
    const files = [file('a.md', 'A'), file('b.md', 'B')]
    const plan = await preview(files)
    auth.db.pragma('synchronous = NORMAL')
    auth.db.exec(`CREATE TRIGGER fail_note_import BEFORE INSERT ON documents
      WHEN NEW.path = 'inbox/b' BEGIN SELECT RAISE(ABORT, 'test failure'); END;`)
    expect((await upload('apply', files, { token: plan.token })).status).toBe(500)
    expect(auth.db.pragma('synchronous', { simple: true })).toBe(1)
    expect(auth.db.prepare('SELECT COUNT(*) AS count FROM documents').get()).toEqual({ count: 0 })
    expect(auth.db.prepare('SELECT COUNT(*) AS count FROM note_import_journal').get()).toEqual({ count: 0 })
    expect(await fs.readdir(path.join(root, 'inbox'))).toEqual([])
    auth.db.exec('DROP TRIGGER fail_note_import')
    expect((await upload('apply', files, { token: plan.token })).status).toBe(200)
  })

  it.each([
    ['create', 'ENOSPC', null],
    ['partial-write', 'ENOSPC', 'F'],
    ['write', 'EIO', ''],
    ['sync', 'EIO', null],
    ['close', 'EIO', null],
    ['ownership-checkpoint', 'SQLite trigger', ''],
    ['prepared-checkpoint', 'SQLite trigger', null],
    ['publication', 'EIO', null],
    ['publication-checkpoint', 'SQLite trigger', null],
  ] as const)('rolls back a %s failure (%s) without exposing an incomplete Note', async (fault, code, retained) => {
    const files = [file('first.md', 'First')]
    const plan = await preview(files)
    const error = Object.assign(new Error('simulated ' + code), { code })
    const open = fs.open.bind(fs)
    const link = fs.link.bind(fs)
    const faults = {
      'ownership-checkpoint': 'staging',
      'prepared-checkpoint': 'prepared',
      'publication-checkpoint': 'published',
    }
    const phase = faults[fault as keyof typeof faults]
    if (phase) {
      auth.db.exec(`CREATE TRIGGER fail_import_checkpoint BEFORE UPDATE ON note_import_journal
        WHEN json_extract(NEW.manifest, '$.files[0].phase') = '${phase}'
        BEGIN SELECT RAISE(ABORT, 'injected SQLite checkpoint write failure'); END;`)
    }
    if (fault === 'create') {
      vi.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
        if (String(target).includes('.nuvyn-import-') && (Number(flags) & constants.O_EXCL)) throw error
        return open(target, flags, mode)
      })
    }
    if (fault === 'publication') {
      vi.spyOn(fs, 'link').mockImplementation(async (source, target) => {
        if (String(source).includes('.nuvyn-import-') && String(target).endsWith('first.md')) throw error
        return link(source, target)
      })
    }
    __setAtomicWriteTestHooksForTesting({
      async duringImportStaging(point, _, handle) {
        if (point === 'before-write' && fault === 'partial-write') {
          expect((await handle.write(Buffer.from('F'))).bytesWritten).toBe(1)
          throw error
        }
        if (point === 'before-write' && fault === 'write') throw error
        if (point === 'before-sync' && fault === 'sync') vi.spyOn(handle, 'sync').mockRejectedValueOnce(error)
        if (point === 'before-close' && fault === 'close') vi.spyOn(handle, 'close').mockRejectedValueOnce(error)
      },
    })
    const response = await upload('apply', files, { token: plan.token })
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ code: 'write-failed' })
    expect(auth.db.prepare('SELECT COUNT(*) AS count FROM note_import_journal').get()).toEqual({ count: 0 })
    expect(auth.db.prepare('SELECT COUNT(*) AS count FROM note_import_receipts').get()).toEqual({ count: 0 })
    expect(getDocumentMetadata(auth.db, 'inbox/first')).toBeNull()
    const remaining = await fs.readdir(path.join(root, 'inbox'))
    if (retained === null) expect(remaining).toEqual([])
    else {
      expect(remaining).toEqual([expect.stringMatching(/^\.nuvyn-import-/u)])
      expect(await fs.readFile(path.join(root, 'inbox', remaining[0]!), 'utf8')).toBe(retained)
    }
    const listing = await app.fetch(withAuthCookie(auth, new Request(origin + '/api/posts')))
    expect(await listing.json()).toEqual([])
    await recoverNoteImport(root, auth.db)
    if (phase) auth.db.exec('DROP TRIGGER fail_import_checkpoint')
    vi.restoreAllMocks()
    __setAtomicWriteTestHooksForTesting(null)
    expect((await upload('apply', files, { token: plan.token })).status).toBe(200)
    expect(await fs.readFile(path.join(root, 'inbox/first.md'), 'utf8')).toBe('First')
  })

  it.skipIf(process.platform === 'win32')('keeps a pending journal when directory sync fails, then recovers when storage returns', async () => {
    const files = [file('first.md', 'First')]
    const plan = await preview(files)
    const open = fs.open.bind(fs)
    const openSpy = vi.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
      const handle = await open(target, flags, mode)
      if (String(target) === path.join(root, 'inbox')) {
        vi.spyOn(handle, 'sync').mockRejectedValue(Object.assign(new Error('simulated capacity failure'), { code: 'ENOSPC' }))
      }
      return handle
    })
    const response = await upload('apply', files, { token: plan.token })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'recovery-required' })
    expect(getDocumentMetadata(auth.db, 'inbox/first')).toBeNull()
    expect(auth.db.prepare('SELECT COUNT(*) AS count FROM note_import_journal').get()).toEqual({ count: 1 })
    await expect(recoverNoteImport(root, auth.db)).rejects.toMatchObject({ code: 'ENOSPC' })
    openSpy.mockRestore()
    await recoverNoteImport(root, auth.db)
    expect(auth.db.prepare('SELECT COUNT(*) AS count FROM note_import_journal').get()).toEqual({ count: 0 })
    expect(await fs.readdir(path.join(root, 'inbox'))).toEqual([])
    expect((await upload('apply', files, { token: plan.token })).status).toBe(200)
  })

  it.each(['replacement', 'prepared-edit', 'parent-replacement', 'legacy-partial', 'unexpected-public-link'] as const)(
    'does not release an unresolved %s conflict',
    async (fault) => {
      const input = [file('first.md', 'Original')]
      const plan = await preview(input)
      const parent = path.join(root, 'inbox')
      let artifact = ''
      const foreignContents = 'Foreign'
      async function interrupt(temporaryPath: string) {
        artifact = temporaryPath
        if (fault === 'parent-replacement') {
          await fs.rename(parent, path.join(root, 'moved'))
          await fs.mkdir(parent)
          await fs.writeFile(path.join(parent, path.basename(artifact)), foreignContents)
        } else if (fault === 'replacement') {
          await fs.rename(artifact, artifact + '.original')
          await fs.writeFile(artifact, foreignContents, { flag: 'wx' })
        } else if (fault === 'unexpected-public-link') {
          await fs.writeFile(artifact, foreignContents)
          await fs.link(artifact, path.join(parent, 'first.md'))
        } else {
          await fs.writeFile(artifact, foreignContents)
        }
        if (fault === 'legacy-partial') {
          const row = auth.db.prepare('SELECT manifest FROM note_import_journal').get() as { manifest: string }
          const legacy = JSON.parse(row.manifest)
          legacy.version = 1
          for (const entry of legacy.files) delete entry.phase
          auth.db.prepare('UPDATE note_import_journal SET manifest = ?').run(JSON.stringify(legacy))
        }
        throw new Error('interrupted fixture')
      }
      if (fault === 'prepared-edit' || fault === 'parent-replacement' || fault === 'replacement') {
        __setNoteImportHookForTesting(async point => {
          if (point !== 'after-prepared') return
          const name = (await fs.readdir(parent)).find(s => s.startsWith('.nuvyn-import-'))!
          await interrupt(path.join(parent, name))
        })
      } else {
        __setAtomicWriteTestHooksForTesting({
          async duringImportStaging(point, temporaryPath) {
            if (point === 'before-write') await interrupt(temporaryPath)
          },
        })
      }
      const response = await upload('apply', input, { token: plan.token })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ code: 'recovery-required' })
      expect(getDocumentMetadata(auth.db, 'inbox/first')).toBeNull()
      expect(auth.db.prepare('SELECT COUNT(*) AS count FROM note_import_journal').get()).toEqual({ count: 1 })
      await expect(recoverNoteImport(root, auth.db)).rejects.toThrow('requires review')
      expect(await fs.readFile(artifact, 'utf8')).toBe(foreignContents)
      if (fault === 'unexpected-public-link') expect(await fs.readFile(path.join(parent, 'first.md'), 'utf8')).toBe(foreignContents)
      if (fault === 'replacement') expect(await fs.readFile(artifact + '.original', 'utf8')).toBe('Original')
    },
  )

  it('preserves a foreign file at the planned technical name and does not expose it as a Note', async () => {
    const files = [file('first.md', 'Imported bytes')]
    const plan = await preview(files)
    let stage = ''
    __setNoteImportHookForTesting(async point => {
      if (point !== 'after-plan') return
      const row = auth.db.prepare('SELECT manifest FROM note_import_journal').get() as { manifest: string }
      stage = path.join(root, 'inbox', '.nuvyn-import-' + JSON.parse(row.manifest).id + '-0')
      await fs.writeFile(stage, 'Unrelated bytes', { flag: 'wx' })
    })
    const rejected = await upload('apply', files, { token: plan.token })
    expect(await rejected.json()).toMatchObject({ code: 'stale' })
    expect(await fs.readFile(stage, 'utf8')).toBe('Unrelated bytes')
    expect(await fs.readdir(path.join(root, 'inbox'))).toEqual([path.basename(stage)])
    expect(auth.db.prepare('SELECT COUNT(*) AS count FROM note_import_journal').get()).toEqual({ count: 0 })
    const listing = await app.fetch(withAuthCookie(auth, new Request(origin + '/api/posts')))
    expect(await listing.json()).toEqual([])
    __setNoteImportHookForTesting()
    expect((await upload('apply', files, { token: plan.token })).status).toBe(200)
    expect(await fs.readFile(stage, 'utf8')).toBe('Unrelated bytes')
  })

  it.each([1, 99])('checks legacy and unknown journal version %i without inventing phase evidence', async (version) => {
    const files = [file('first.md', 'Original')]
    const plan = await preview(files)
    __setNoteImportHookForTesting(async point => {
      if (point !== 'after-publish') return
      const row = auth.db.prepare('SELECT manifest FROM note_import_journal').get() as { manifest: string }
      const legacy = JSON.parse(row.manifest)
      legacy.version = version
      for (const entry of legacy.files) delete entry.phase
      auth.db.prepare('UPDATE note_import_journal SET manifest = ?').run(JSON.stringify(legacy))
      throw new Error('interrupted after writing old-format fixture')
    })
    const response = await upload('apply', files, { token: plan.token })
    const outstanding = auth.db.prepare('SELECT COUNT(*) AS count FROM note_import_journal').get()
    expect(getDocumentMetadata(auth.db, 'inbox/first')).toBeNull()
    if (version === 1) {
      expect(response.status).toBe(500)
      expect(outstanding).toEqual({ count: 0 })
      expect(await fs.readdir(path.join(root, 'inbox'))).toEqual([])
    } else {
      expect(response.status).toBe(409)
      expect(outstanding).toEqual({ count: 1 })
      await expect(recoverNoteImport(root, auth.db)).rejects.toThrow('Invalid Note import recovery record')
      expect(await fs.readFile(path.join(root, 'inbox/first.md'), 'utf8')).toBe('Original')
    }
  })

  it('preserves an external file created after the first publication', async () => {
    const files = [file('first.md', 'First'), file('second.md', 'Second')]
    const plan = await preview(files)
    __setNoteImportHookForTesting(async (stage, index) => {
      if (stage === 'after-publish' && index === 0) await fs.writeFile(path.join(root, 'inbox/second.md'), 'external')
    })
    const response = await upload('apply', files, { token: plan.token })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'stale' })
    expect(await fs.readdir(path.join(root, 'inbox'))).toEqual(['second.md'])
    expect(await fs.readFile(path.join(root, 'inbox/second.md'), 'utf8')).toBe('external')
  })

  it('fails closed when an imported generation is externally edited, then rolls back an ownership-proven retry', async () => {
    const files = [file('changed.md', 'original'), file('other.md', 'other')]
    const plan = await preview(files)
    const target = path.join(root, 'inbox/changed.md')
    __setNoteImportHookForTesting(async (stage) => {
      if (stage === 'before-metadata') await fs.writeFile(target, 'external edit')
    })
    const response = await upload('apply', files, { token: plan.token })
    expect(await response.json()).toMatchObject({ code: 'recovery-required' })
    expect(await fs.readFile(target, 'utf8')).toBe('external edit')
    await expect(recoverNoteImport(root, auth.db)).rejects.toThrow('requires review')
    expect(await fs.readFile(target, 'utf8')).toBe('external edit')
    await fs.writeFile(target, 'original')
    await recoverNoteImport(root, auth.db)
    await recoverNoteImport(root, auth.db)
    expect(await fs.readdir(path.join(root, 'inbox'))).toEqual([])
  })

  it('allows only one apply across concurrent requests and returns the committed receipt after a disconnect', async () => {
    const files = [file('retry-' + randomUUID() + '.md', 'same request')]
    const plan = await preview(files)
    const target = plan.entries[0]!.path
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    __setNoteImportHookForTesting(async stage => {
      if (stage === 'before-metadata') {
        started()
        await gate
      }
    })
    const connection = new AbortController()
    const first = upload('apply', files, { token: plan.token, signal: connection.signal })
    await entered
    try {
      const listing = await app.fetch(withAuthCookie(auth, new Request(origin + '/api/posts')))
      expect(await listing.json()).toEqual([])
      const pending = await app.fetch(withAuthCookie(auth, new Request(origin + '/api/posts/' + target)))
      expect(pending.status).toBe(409)
      const duplicate = await upload('apply', files, { token: plan.token })
      expect(await duplicate.json()).toMatchObject({ code: 'busy' })
      connection.abort()
    } finally { release() }
    expect((await first).status).toBe(200)
    expect((await upload('apply', files, { token: plan.token })).status).toBe(200)
    expect(await fs.readdir(path.join(root, 'inbox'))).toHaveLength(1)
  })
})

describe('Markdown Bundle import', () => {
  async function bundleExport() {
    const { buildMarkdownBundle } = await import('../../src/lib/markdownBundle.js')
    const boardId = '8a1c2544-dad0-4f20-a593-7bbc59882921'
    const snippet = '\uFEFF// source\r\nclass Main {}\r\n'
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64'))
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')
    const snapshot = {
      path: 'inbox/bundle-notes', title: 'Bundle Notes', filename: 'bundle-notes.md',
      raw: '# Bundle Notes\n\n<!--@include: ./chapter.md{1-2}-->\n\n<<< ./example.java{2-2}\n\n![Image](@/attachments/diagram.png)\n\n![Board](board:' + boardId + ')\n\n[[transaction#title|Other]]',
    }
    const output = await buildMarkdownBundle(snapshot, {
      notePaths: ['inbox/transaction'],
      read: async ({ kind }) => ({
        content: kind === 'include' ? '# Part\n\n![Omitted](./outside-selection.png)' : kind === 'snippet' ? snippet : png,
        verify: async () => true,
      }),
      board: async () => ({ bytes: svg, revision: 1, verify: async () => true }),
    }, new AbortController().signal)
    return { output, png, svg, snippet, snapshot }
  }

  it('runs the real Preview/Apply API, preserves resources, and can export the committed Note again', async () => {
    const { output, png, snippet, snapshot } = await bundleExport()
    await fs.writeFile(path.join(root, 'literature', 'transaction.md'), '# Different Note')
    const selected = [file('bundle.zip', output.zip)]
    const previewResponse = await upload('bundle-preview', selected, { folder: 'literature' })
    expect(previewResponse.status).toBe(200)
    const plan = await previewResponse.json() as import('../../shared/noteImportProtocol.js').NoteBundlePreview
    expect(plan).toMatchObject({ title: 'Bundle Notes', documentCount: 2, resourceCount: 3, missingNavigation: 1 })
    expect(await fs.readdir(path.join(root, 'literature'))).toEqual(['transaction.md'])
    const apply = () => upload('bundle-apply', selected, { folder: 'literature', token: plan.token })
    const response = await apply()
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toMatchObject({ paths: ['literature/bundle-notes/bundle-notes', 'literature/bundle-notes/chapter'], resourceCount: 3 })
    expect(await (await apply()).json()).toEqual(result)
    const other = await upload('bundle-apply', selected, { folder: 'archive', token: plan.token })
    expect(other.status).toBe(409)
    const changed = await upload('bundle-apply', [file('bundle.zip', output.zip.subarray(1))], { folder: 'literature', token: plan.token })
    expect(changed.status).toBe(409)
    const notePath = 'literature/bundle-notes/bundle-notes'
    const saved = await fs.readFile(path.join(root, notePath + '.md'), 'utf8')
    expect(saved).toContain('<!--@include: ./chapter.md{1-2}-->')
    expect(saved).toContain('<<< ./example.java{2-2}')
    expect(saved).toMatch(/\[\[@\/nuvyn-unbundled\/[^#]+#title\|Other\]\]/u)
    expect(await fs.readFile(path.join(root, 'literature/bundle-notes/example.java'), 'utf8')).toBe(snippet)
    expect(getDocumentMetadata(auth.db, notePath)?.title).toBe('Bundle Notes')
    const images = auth.db.prepare('SELECT path FROM note_image_identity ORDER BY path').all() as { path: string }[]
    expect(images).toHaveLength(2)
    const pngPath = images.find(item => item.path.endsWith('.png'))!.path
    expect(await fs.readFile(path.join(root, pngPath))).toEqual(Buffer.from(png))
    const svgPath = images.find(item => item.path.endsWith('.svg'))!.path
    expect(saved).toContain('![Board](@/' + svgPath + ')')
    const { buildMarkdownBundle } = await import('../../src/lib/markdownBundle.js')
    const again = await buildMarkdownBundle({ ...snapshot, path: notePath, raw: saved }, {
      notePaths: [notePath, 'literature/bundle-notes/chapter', 'literature/transaction'],
      read: async ({ kind, path: logical }) => ({
        content: await fs.readFile(path.join(root, logical), kind === 'image' ? undefined : 'utf8'),
        verify: async () => true,
      }),
      board: async () => { throw Error('Board was not restored') },
    }, new AbortController().signal)
    expect(again.manifest.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourcePath: pngPath, kinds: ['image'] }),
      expect.objectContaining({ sourcePath: svgPath, kinds: ['image'] }),
    ]))
  })

  it('distinguishes an invalid SVG from a digest mismatch and writes nothing on preview or apply failure', async () => {
    const { createHash } = await import('node:crypto')
    const { unzipSync, zipSync } = await import('fflate')
    const { output, svg } = await bundleExport()
    const intact = [file('bundle.zip', output.zip)]
    const plan = await upload('bundle-preview', intact, { folder: 'literature' })
    expect(plan.status).toBe(200)
    const { token } = await plan.json()
    const resource = output.manifest.resources.find(row => row.kinds.includes('board'))!.bundlePath
    const invalid = Buffer.from(svg.toString().replace('<rect ', '<rect fill-opacity="1.1" '))
    const files = { ...unzipSync(output.zip), [resource]: invalid }
    const rejected = await upload('bundle-preview', [file('bundle.zip', zipSync(files))], { folder: 'literature' })
    expect(rejected.status).toBe(422)
    expect(await rejected.json()).toMatchObject({
      code: 'bundle-integrity-failed', details: { kind: 'integrity', resource },
    })
    const resources = output.manifest.resources.map(row => row.bundlePath !== resource ? row : {
      ...row, bytes: invalid.byteLength, sha256: createHash('sha256').update(invalid).digest('hex'),
    })
    const selected = [file('bundle.zip', zipSync({ ...files, 'manifest.json': Buffer.from(JSON.stringify({ ...output.manifest, resources })) }))]
    for (const action of ['bundle-preview', 'bundle-apply']) {
      const error = await upload(action, selected, { folder: 'literature', token })
      expect(error.status).toBe(422)
      expect(error.headers.get('cache-control')).toBe('no-store')
      expect(await error.json()).toEqual({
        code: 'invalid-bundle-image', error: 'invalid-bundle-image',
        details: { kind: 'svg', resource, attribute: 'fill-opacity' },
      })
    }
    expect(await fs.readdir(path.join(root, 'literature'))).toEqual([])
    expect(await fs.stat(path.join(root, 'attachments')).catch(() => null)).toBeNull()
    expect(auth.db.prepare('SELECT * FROM note_import_journal').all()).toEqual([])
    expect(auth.db.prepare('SELECT * FROM note_image_identity').all()).toEqual([])
  })

  it('rolls back the entire Bundle if attachment provenance cannot commit', async () => {
    const { output } = await bundleExport()
    const selected = [file('bundle.zip', output.zip)]
    const preview = await upload('bundle-preview', selected, { folder: 'literature' })
    expect(preview.status).toBe(200)
    const { token } = await preview.json() as { token: string }
    auth.db.exec("CREATE TRIGGER refuse_image BEFORE INSERT ON note_image_identity BEGIN SELECT RAISE(ABORT, 'test'); END")
    const response = await upload('bundle-apply', selected, { folder: 'literature', token })
    expect(await response.json()).toMatchObject({ code: 'write-failed' })
    expect(await fs.readdir(path.join(root, 'literature'))).toEqual([])
    expect(await fs.stat(path.join(root, 'attachments')).catch(() => null)).toBeNull()
    expect(auth.db.prepare('SELECT * FROM note_import_journal').all()).toEqual([])
    expect(auth.db.prepare('SELECT * FROM note_image_identity').all()).toEqual([])
    expect(getDocumentMetadata(auth.db, 'literature/bundle-notes/bundle-notes')).toBeNull()
  })
})

it('round-trips effective dependencies between independent Vaults through real Bundle export and import', async () => {
  const { createHash } = await import('node:crypto')
  const { buildMarkdownBundle } = await import('../../src/lib/markdownBundle.js')
  const { createNoteMarkdownParser } = await import('../../shared/markdown/noteMarkdownParser.js')
  const { expandMarkdownResources } = await import('../../shared/markdown/markdownResources.js')
  const { analyzeNoteBundleGraph } = await import('../noteBundleGraph.js')
  const { readNoteBundle } = await import('../noteBundleManifest.js')
  const signal = new AbortController().signal
  const source = await fs.mkdtemp(path.join(os.tmpdir(), 'nuvyn-source-vault-'))
  const rootPath = 'inbox/project'
  const note = [
    '# Project',
    '[[lock#section|锁机制]] · [[./a/lock#section|Known]] · [[unbundled#heading|Missing]]',
    '<!--@include: ./a/lock.md-->',
    '<!--@include: ./b/lock.md-->',
    '![Image][sample]\n\n[Download][sample]\n\n[sample]: @/attachments/sample.png',
    '![Remote](https://example.invalid/not-downloaded.png)',
  ].join('\n\n')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')
  const snippet = '\ufeff// #region target\r\nconst keep = 17\r\n// #endregion target\r\nconst omit = 21\r\n'
  const sourceEntries = new Map<string, string | Uint8Array>([
    [rootPath + '.md', note],
    ['inbox/a/lock.md', '# Section\n\n<!--@include: @/literature/shared.md{1-2}-->\n\n<<< @/literature/example.ts#target'],
    ['inbox/b/lock.md', '# Section\n\nSecond candidate.'],
    ['literature/shared.md', 'Selected external-directory Include.\n\n![Outside range](./never-required.png)'],
    ['literature/example.ts', snippet],
    ['inbox/unbundled.md', '# Heading'],
    ['attachments/sample.png', png],
  ])
  const checked = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const paths = [...sourceEntries.keys()].filter(name => name.endsWith('.md')).map(name => name.slice(0, -3))
  const resolver = (vault: string) => async ({ kind, path: logical }: { kind: string; path: string }) => ({
    content: kind === 'image' ? await fs.readFile(path.join(vault, logical))
      : await fs.readFile(path.join(vault, logical), 'utf8'),
    verify: async () => true,
  })
  const exportFrom = (vault: string, logical: string, raw: string, notePaths: string[]) => buildMarkdownBundle({
    path: logical, raw, title: 'Project', filename: 'project.md',
  }, { notePaths, read: resolver(vault), board: async () => { throw Error('Unexpected editable Board') } }, signal)
  try {
    for (const [name, content] of sourceEntries) {
      const file = path.join(source, name)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, content)
    }
    await fs.writeFile(path.join(root, 'archive/lock.md'), 'Unrelated existing candidate')
    await fs.writeFile(path.join(root, 'archive/unbundled.md'), 'Unrelated existing link')
    const first = await exportFrom(source, rootPath, note, paths)
    expect(first.manifest.externalResources).toHaveLength(1)
    const zip = [file('project.zip', first.zip)]
    const check = await upload('bundle-preview', zip, { folder: 'archive' })
    expect(check.status, await check.clone().text()).toBe(200)
    const p = await check.json()
    expect(p).toMatchObject({ documentCount: 4, resourceCount: 2, externalImages: 1, degradedNavigation: 1 })
    expect(await fs.readdir(path.join(root, 'archive'))).toEqual(['lock.md', 'unbundled.md'])
    const apply = () => upload('bundle-apply', zip, { folder: 'archive', token: p.token })
    const res = await apply()
    expect(res.status, await res.clone().text()).toBe(200)
    const result = await res.json()
    expect(result).toMatchObject({ paths: expect.arrayContaining(['archive/project/project']), resourceCount: 2, degradedNavigation: 1 })
    const destination = 'archive/project/project'
    const id = getDocumentMetadata(auth.db, destination)!.id
    expect(id).toMatch(/^[a-f0-9-]+$/u)
    expect(await (await apply()).json()).toEqual(result)
    expect(getDocumentMetadata(auth.db, destination)!.id).toBe(id)
    const saved = await fs.readFile(path.join(root, destination + '.md'), 'utf8')
    expect(saved).toMatch(/\[\[@\/nuvyn-unbundled\/[^#]+#section\|锁机制\]\]/u)
    expect(await fs.readFile(path.join(root, 'archive/lock.md'), 'utf8')).toBe('Unrelated existing candidate')
    const provenance = auth.db.prepare('SELECT path, sha256, resource_id FROM note_image_identity').all()
    expect(provenance).toEqual([expect.objectContaining({ sha256: checked(png), resource_id: expect.any(String) })])

    const reader = async (raw: string, logical: string, vault: string) => expandMarkdownResources(raw, {
      md: createNoteMarkdownParser(), sourcePath: logical, signal,
      resourceResolver: { read: async ({ kind, path }) => ({ kind, path, ...await resolver(vault)({ kind, path }) }) },
    })
    const before = await reader(note, rootPath, source)
    const after = await reader(saved, destination, root)
    for (const expanded of [before, after]) {
      expect(expanded.markdown).toContain('Selected external-directory Include.')
      expect(expanded.markdown).toContain('const keep = 17')
      expect(expanded.markdown).not.toContain('const omit')
      expect(expanded.markdown).not.toContain('never-required')
    }

    const second = await exportFrom(root, destination, saved, ['archive/lock', 'archive/unbundled', ...result.paths])
    const reopened = await readNoteBundle(second.zip, signal)
    const graph = await analyzeNoteBundleGraph(reopened, signal)
    expect(graph.externalImages).toBe(1)
    expect(graph.navigation.filter(item => item.path === null).map(item => item.reference.wikiAlias)).toEqual(['锁机制', 'Missing'])
    expect(graph.navigation.find(item => item.reference.wikiAlias === 'Known')?.path).toMatch(/\/a\/lock\.md$/u)
    for (const row of second.manifest.resources) {
      const resource = reopened.resources.get(row.bundlePath)!
      expect(checked(resource.bytes)).toBe(row.sha256)
      if (resource.kinds.has('snippet')) expect(Buffer.from(resource.bytes).toString('utf8')).toBe(snippet)
      if (resource.kinds.has('image')) expect(Buffer.from(resource.bytes)).toEqual(png)
    }
  } finally { await fs.rm(source, { recursive: true, force: true }) }
})

it.each([false, true])('excludes retained Bundle staging files from Vault views and Git (existing repository: %s)', async existing => {
  const { ensureRepo } = await import('../history/repo.js')
  const git = await import('../history/git.js')
  const { scanKnowledgeIntegrity } = await import('../knowledgeIntegrity.js')
  const { listVaultNotePaths } = await import('../tree.js')
  const signal = new AbortController().signal
  const oldIgnore = '# user settings\ncustom-local-file\n'
  if (existing) {
    await git.initRepo(root)
    await fs.writeFile(path.join(root, '.gitignore'), oldIgnore)
  }
  await ensureRepo(root)
  if (existing) expect(await fs.readFile(path.join(root, '.gitignore'), 'utf8')).toBe(oldIgnore)

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAABlBMVEX/AAAAAP9sof2OAAAADElEQVQI12NgYHgAAADkAOF67cd7AAAAAElFTkSuQmCC', 'base64')
  const retained = [
    ['literature/nested/sub/.nuvyn-import-foreign.md', Buffer.from('[[not-a-real-link]]')],
    ['attachments/images/.nuvyn-import-opaque', png],
    ['attachments/images/nested/.nuvyn-import-foreign.png', png],
  ] as const
  for (const [name, content] of retained) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true })
    await fs.writeFile(path.join(root, name), content)
  }
  await fs.writeFile(path.join(root, 'literature/real.md'), '# Actual Note')
  await fs.writeFile(path.join(root, 'attachments/images/real.png'), png)
  const attachments = await app.fetch(withAuthCookie(auth, new Request(origin + '/api/attachments')))
  expect(attachments.status).toBe(200)
  const catalog = await attachments.text()
  expect(catalog).toContain('real.png')
  expect(catalog).not.toContain('.nuvyn-import-')
  expect(await listVaultNotePaths(root, signal)).toEqual(['literature/real'])
  expect(await scanKnowledgeIntegrity({ root, db: auth.db, signal })).toMatchObject({ total: 1, checked: 1, issues: [] })

  const listed = await git.status(root)
  expect(listed.some(item => item.path === 'literature/real.md')).toBe(true)
  expect(listed.some(item => item.path.includes('.nuvyn-import-'))).toBe(false)
  for (const [name, content] of retained) expect(await fs.readFile(path.join(root, name))).toEqual(content)
})
