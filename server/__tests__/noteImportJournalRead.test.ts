import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import {
  hasPendingNoteImport, isPendingBundleResource, pendingBundleFolders, pendingBundleResources,
  pendingNoteImportFence, pendingNoteImportPaths,
} from '../noteImportJournalRead'

const id = '01234567-89ab-4def-8123-456789abcdef'
const image = `attachments/images/${id}.svg`
const digest = 'a'.repeat(64)
const identity = { dev: '1', ino: '2', birthtimeNs: '3' }

function dbFixture(run: (db: Database.Database, setJournal: (manifest: string) => void) => void) {
  const db = new Database(':memory:')
  try {
    db.exec('CREATE TABLE note_import_journal (id INTEGER PRIMARY KEY CHECK (id = 1), manifest TEXT NOT NULL)')
    const insert = db.prepare('INSERT OR REPLACE INTO note_import_journal (id, manifest) VALUES (1, ?)')
    run(db, manifest => { insert.run(manifest) })
  } finally { db.close() }
}

function markdownJournal(version: 1 | 2) {
  const file = (path: string) => ({
    path, hash: digest, size: 0,
    ...(version === 2 ? { phase: 'planned' } : {}),
  })
  return { version, id, folder: 'inbox', directory: identity, ancestors: [], files: [file('inbox/cafe'), file('inbox/other')] }
}

function bundleJournal() {
  return {
    version: 3, id, folder: 'inbox', vaultRoot: identity, ancestors: [],
    directories: [
      { path: 'inbox', owned: false, generation: identity },
      { path: 'inbox/project', owned: true, generation: null },
      { path: 'attachments', owned: false, generation: identity },
      { path: 'attachments/images', owned: false, generation: identity },
    ],
    files: [
      { path: 'inbox/project/readme.md', kind: 'document', phase: 'planned', size: 0, hash: digest },
      { path: image, kind: 'image', phase: 'planned', size: 0, hash: digest },
    ],
  }
}

describe('Note import journal read boundary', () => {
  it.each([1, 2] as const)('keeps v%i path, case, and snapshot semantics without mutating the journal', version => {
    dbFixture((db, set) => {
      expect(hasPendingNoteImport(db)).toBe(false)
      expect(pendingNoteImportFence(db)('inbox/cafe')).toBe(false)
      const encoded = JSON.stringify(markdownJournal(version))
      set(encoded)
      expect(hasPendingNoteImport(db)).toBe(true)
      expect([...pendingNoteImportPaths(db)]).toEqual(['inbox/cafe', 'inbox/other'])
      const fenced = pendingNoteImportFence(db)
      expect(fenced('INBOX/CAFE.md')).toBe(true)
      expect(fenced(`inbox/.nuvyn-import-${id}-0`)).toBe(true)
      expect(fenced('inbox/other')).toBe(true)
      expect(fenced('inbox', true)).toBe(true)
      expect(fenced('inbox')).toBe(false)
      expect(fenced('inbox/cafe-sibling', true)).toBe(false)
      expect(fenced('literature', true)).toBe(false)
      expect(db.prepare('SELECT manifest FROM note_import_journal').get()).toEqual({ manifest: encoded })
      db.exec('DELETE FROM note_import_journal')
      expect(fenced('inbox/cafe')).toBe(true)
      expect(pendingNoteImportFence(db)('inbox/cafe')).toBe(false)
      expect(hasPendingNoteImport(db)).toBe(false)
    })
  })

  it('reserves v3 planned subtrees and genuine managed image paths, but not siblings or another Vault', () => {
    dbFixture((db, set) => dbFixture(other => {
      const encoded = JSON.stringify(bundleJournal())
      set(encoded)
      const fenced = pendingNoteImportFence(db)
      expect([...pendingNoteImportPaths(db)]).toEqual(['inbox/project/readme'])
      expect([...pendingBundleFolders(db)]).toEqual(['inbox/project'])
      expect([...pendingBundleResources(db)]).toEqual([
        'inbox/project/readme.md', `inbox/project/.nuvyn-import-${id}-0`,
        image, `attachments/images/.nuvyn-import-${id}-1`,
      ])
      expect(fenced('inbox/project/nested/new.md')).toBe(true)
      expect(fenced('inbox/project-other', true)).toBe(false)
      expect(fenced('inbox', true)).toBe(true)
      expect(isPendingBundleResource(db, image)).toBe(true)
      expect(fenced('attachments', true)).toBe(true)
      expect(fenced('attachments/images')).toBe(false)
      expect(pendingNoteImportFence(other)(image)).toBe(false)
      expect(db.prepare('SELECT manifest FROM note_import_journal').get()).toEqual({ manifest: encoded })
    }))
  })

  it.each([
    ['bad JSON', '{'],
    ['unknown version', '{"version":99}'],
    ['missing fields', '{"version":2}'],
    ['bad parent path', JSON.stringify({ ...markdownJournal(1), folder: 'inbox/../archive' })],
    ['bad ownership proof', JSON.stringify({ ...bundleJournal(), vaultRoot: { ...identity, ino: '0' } })],
    ['non-managed image in v3', JSON.stringify({
      ...bundleJournal(), files: [{ ...bundleJournal().files[1], path: 'attachments/images/unknown.svg' }],
    })],
  ])('fails closed on %s without deleting the evidence', (_label, encoded) => {
    dbFixture((db, set) => {
      set(encoded)
      const fenced = pendingNoteImportFence(db)
      expect(fenced('literature/unrelated')).toBe(true)
      expect(fenced('', true)).toBe(true)
      expect(hasPendingNoteImport(db)).toBe(true)
      expect(() => pendingNoteImportPaths(db)).toThrow()
      expect(db.prepare('SELECT manifest FROM note_import_journal').get()).toEqual({ manifest: encoded })
    })
  })

  it('does not interpret an unavailable journal table as an empty Vault', () => {
    dbFixture(db => {
      db.exec('DROP TABLE note_import_journal')
      expect(pendingNoteImportFence(db)('inbox/unrelated')).toBe(true)
      expect(() => hasPendingNoteImport(db)).toThrow()
      expect(() => pendingNoteImportPaths(db)).toThrow()
    })
  })
})
