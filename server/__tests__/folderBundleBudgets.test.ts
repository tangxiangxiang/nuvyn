import { expect, it } from 'vitest'
import { NOTE_BUNDLE_LIMITS } from '../../shared/noteBundleLimits'
import { buildFolderBundle } from '../../src/lib/markdownBundle'
import { createMarkdownBundleZip } from '../../src/lib/markdownBundleZip'

const root = 'inbox/budget'
const signal = () => new AbortController().signal
const sources = {
  notePaths: [],
  async read(): Promise<never> { throw Error('No resource read expected') },
  async board(): Promise<never> { throw Error('No Board expected') },
}
const build = (documents: Array<{ path: string; raw: string }>) => buildFolderBundle({
  sourceFolder: root, directories: [root], documents, resources: [], excludedFiles: [], notePaths: [],
}, sources, signal())

it('rejects a Folder Bundle with more than 128 business files before archive creation', async () => {
  const docs = Array.from({ length: NOTE_BUNDLE_LIMITS.resources + 1 }, (_, i) => ({ path: root + '/note-' + i + '.md', raw: '# A' }))
  await expect(build(docs)).rejects.toMatchObject({ code: 'resource-limit' })
})

it('rejects a combined list above the ZIP entry limit and input above the expanded limit', () => {
  const directories = Array.from({ length: NOTE_BUNDLE_LIMITS.entries }, (_, i) => 'vault/dir-' + i)
  expect(() => createMarkdownBundleZip(new Map([['manifest.json', new Uint8Array()]]), signal(), directories)).toThrow('resource-limit')
  const sameData = new Uint8Array(NOTE_BUNDLE_LIMITS.entryBytes)
  const files = new Map(Array.from({ length: Math.floor(NOTE_BUNDLE_LIMITS.expandedBytes / sameData.length) + 1 },
    (_, i) => ['vault/asset-' + i + '.png', sameData]))
  expect(() => createMarkdownBundleZip(files, signal())).toThrow('resource-limit')
})

it('rejects the aggregate reference budget even though each individual project Note is under its limits', async () => {
  const count = Math.ceil((NOTE_BUNDLE_LIMITS.projectReferences + 1) / 32)
  const docs = Array.from({ length: 32 }, (_, i) => ({
    path: root + '/part-' + i + '.md', raw: '[[not-bundled]]\n\n'.repeat(count),
  }))
  await expect(build(docs)).rejects.toMatchObject({ code: 'resource-limit' })
})
