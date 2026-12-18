import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import type { NoteImportResult } from '../shared/noteImportProtocol.js'
import { registerVerifiedNoteImage, verifyNoteImageForRegistration, type VerifiedNoteImage } from './attachments/trash.js'
import { sha256HexBuffer } from './atomicTextWrite.js'
import { createDocumentMetadataWithinTransaction } from './documentMetadata.js'
import { withDocumentWriteLocks } from './documentWriteLock.js'
import { writeCreateOnlyDurableFile } from './durableCreateOnlyFile.js'
import { captureDurableDirectoryIdentity, isDurableDirectoryIdentity } from './durableDirectoryIdentity.js'
import { noteBundleDependencyRevision } from './noteBundleOrigin.js'
import { recordNewImportFrontmatter } from './metadataMigration.js'
import {
  bundleParent, inspectBundleArtifact, removeBundleArtifact, syncBundleDirectory,
} from './noteBundleJournal.js'
import { bundleStageName, validateBundleJournal, type BundleJournal } from './noteImportJournalRead.js'
import type { planNoteBundle } from './noteBundlePlan.js'
import { NoteImportError, validateNoteImportInput } from './noteImportPlan.js'

type Plan = Awaited<ReturnType<typeof planNoteBundle>>
type Directory = BundleJournal['directories'][number]
type Checkpoints = {
  start(record: BundleJournal): void
  save(record: BundleJournal): void
  commit(result: NoteImportResult, transact: () => void): NoteImportResult
  recoverFailure(error: unknown): Promise<NoteImportResult>
}

type BundleTestHook = (...args:
  | [point: 'staging' | 'published', file: { path: string; stage?: string; bytes: Uint8Array }]
  | [point: 'before-metadata']
  | [point: 'before-mkdir' | 'after-mkdir' | 'directory-owned' | 'directory-ready', directory: { path: string }]
) => void | Promise<void>
let testHook: BundleTestHook | undefined
export function __setNoteBundleTestHook(hook?: BundleTestHook): void { testHook = hook }

const alias = (value: string) => value.normalize('NFC').toLowerCase()

async function finalIsFree(parent: string, file: BundleJournal['files'][number]) {
  const name = path.posix.basename(file.path)
  const wanted = file.kind !== 'document' ? [alias(name)] : [alias(name), alias(name.slice(0, -3))]
  if ((await fs.readdir(parent)).some(existing => wanted.includes(alias(existing)))) throw new NoteImportError('stale', 409)
}

/** Reuses the Markdown Import journal and receipt coordinator. Caller is
 * already inside the Vault mutation and structure locks. */
export async function writeBundlePlan(root: string, db: Database, plan: Plan, deadline: number, coordinator: Checkpoints) {
  const check = () => { if (Date.now() >= deadline) throw new NoteImportError('execution-limit', 503) }
  const inputs = [...plan.results.values()]
  const folder = plan.preview.folder
  const docs = inputs.flatMap(item => {
    if (item.raw === undefined) return []
    const draft = validateNoteImportInput({ bytes: item.bytes, name: path.posix.basename(item.path) })
    if (!draft.metadata || draft.entry.issue) throw new NoteImportError('invalid-bundle-text')
    return [{ ...draft, portableMetadata: item.metadata, path: item.path.slice(0, -3), projectMember: item.kinds.has('document') }]
  })
  const result: NoteImportResult = {
    paths: docs.map(doc => doc.path),
    ...(plan.preview.projectFolder ? (plan.preview.skipped ? { projectSkipped: true } : { projectFolder: plan.preview.projectFolder }) : {}),
    skipped: plan.preview.skipped ? 1 : 0,
    warnings: [...new Set(docs.flatMap(doc => doc.entry.warnings))],
    degradedNavigation: plan.preview.degradedNavigation,
  }
  const directories = new Map<string, Directory>()
  directories.set(folder, { path: folder, owned: false, generation: plan.parent.generation })
  for (const relative of ['attachments', 'attachments/images']) {
    if (!inputs.some(file => file.path.startsWith(relative + '/'))) continue
    const observed = plan.imageParents.find(item => item[0] === relative)?.[1]
    const generation = Array.isArray(observed) ? { dev: observed[0]!, ino: observed[1]!, birthtimeNs: observed[2]! } : null
    directories.set(relative, { path: relative, owned: generation === null, generation })
  }
  for (const initial of [...plan.projectDirectories, ...inputs.map(item => path.posix.dirname(item.path))]) {
    for (let dir = initial; !directories.has(dir); dir = path.posix.dirname(dir)) {
      if (!dir.startsWith(folder + '/')) throw new NoteImportError('invalid-bundle-destination')
      directories.set(dir, { path: dir, owned: true, generation: null })
    }
  }
  const record: BundleJournal = {
    version: 3, id: randomUUID(), folder, vaultRoot: await captureDurableDirectoryIdentity(root), ancestors: plan.parent.resolution.identities,
    directories: [...directories.values()].sort((a, b) => a.path.split('/').length - b.path.split('/').length),
    files: inputs.map(item => ({
      path: item.path, kind: item.raw !== undefined ? 'document' : item.path.startsWith('attachments/images/') ? 'image'
        : item.kinds.has('image') ? 'project-image' : 'snippet',
      hash: sha256HexBuffer(item.bytes), size: item.bytes.length, phase: 'planned',
    })),
  }
  validateBundleJournal(record)
  return withDocumentWriteLocks(result.paths, async () => {
    check()
    await bundleParent(root, record, folder)
    coordinator.start(record)
    try {
      for (const directory of record.directories) {
        check()
        if (!directory.owned) {
          await bundleParent(root, record, directory.path)
          continue
        }
        const relativeParent = path.posix.dirname(directory.path)
        const parent = relativeParent === '.' ? root : await bundleParent(root, record, relativeParent)
        const name = path.posix.basename(directory.path)
        const parentIdentity = relativeParent === '.' ? record.vaultRoot : directories.get(relativeParent)!.generation!
        if ((await fs.readdir(parent)).some(existing => [alias(name), alias(name + '.md')].includes(alias(existing)))) {
          throw new NoteImportError('stale', 409)
        }
        const absolute = path.join(parent, name)
        directory.creation = 'creating'
        coordinator.save(record)
        await testHook?.('before-mkdir', { path: directory.path })
        if (relativeParent === '.') await bundleParent(root, record, folder)
        else await bundleParent(root, record, relativeParent)
        await fs.mkdir(absolute, { mode: 0o700 })
        const generation = await captureDurableDirectoryIdentity(absolute)
        await testHook?.('after-mkdir', { path: directory.path })
        directory.generation = generation
        directory.creation = 'owned'
        await bundleParent(root, record, directory.path)
        coordinator.save(record)
        await testHook?.('directory-owned', { path: directory.path })
        await syncBundleDirectory(parent, parentIdentity)
        directory.creation = 'ready'
        coordinator.save(record)
        await testHook?.('directory-ready', { path: directory.path })
      }
      for (const [index, file] of record.files.entries()) {
        check()
        const relative = path.posix.dirname(file.path)
        const parent = await bundleParent(root, record, relative)
        const parentIdentity = directories.get(relative)!.generation!
        await finalIsFree(parent, file)
        const stage = bundleStageName(record, index)
        await writeCreateOnlyDurableFile(path.join(parent, stage), inputs[index]!.bytes, {
          mode: 0o600,
          stage: { async onOwned(ownership) {
            await bundleParent(root, record, relative)
            const generation = { ...ownership.fileIdentity, birthtimeNs: ownership.fileBirthtimeNs }
            if (ownership.parentIdentity.dev !== parentIdentity.dev || ownership.parentIdentity.ino !== parentIdentity.ino
              || !isDurableDirectoryIdentity(generation)) throw Error('Bundle staging ownership changed')
            file.generation = generation
            file.phase = 'staging'
            coordinator.save(record)
            await testHook?.('staging', { path: file.path, stage: path.join(parent, stage), bytes: inputs[index]!.bytes })
          } },
        })
        if ((await inspectBundleArtifact(root, record, file, stage)).state !== 'owned') throw Error('Bundle staging bytes changed')
        await syncBundleDirectory(parent, parentIdentity)
        file.phase = 'prepared'
        coordinator.save(record)
      }
      for (const [index, file] of record.files.entries()) {
        check()
        const relative = path.posix.dirname(file.path)
        const parent = await bundleParent(root, record, relative)
        const stage = bundleStageName(record, index)
        await finalIsFree(parent, file)
        if ((await inspectBundleArtifact(root, record, file, stage)).state !== 'owned') throw Error('Bundle staged generation changed')
        await fs.link(path.join(parent, stage), path.join(parent, path.posix.basename(file.path)))
        await removeBundleArtifact(root, record, file, stage)
        file.phase = 'published'
        coordinator.save(record)
        await testHook?.('published', { path: file.path, bytes: inputs[index]!.bytes })
      }
      await testHook?.('before-metadata')
      for (const directory of record.directories) await bundleParent(root, record, directory.path)
      const images: VerifiedNoteImage[] = []
      const occupied = new Map<string, Map<string, number>>()
      for (const file of record.files) {
        check()
        const relative = path.posix.dirname(file.path)
        let names = occupied.get(relative)
        if (!names) {
          names = new Map()
          for (const file of await fs.readdir(await bundleParent(root, record, relative))) {
            names.set(alias(file), (names.get(alias(file)) ?? 0) + 1)
          }
          occupied.set(relative, names)
        }
        const basename = alias(path.posix.basename(file.path))
        if (names.get(basename) !== 1 || (file.kind === 'document' && names.has(basename.slice(0, -3)))) {
          throw new NoteImportError('stale', 409)
        }
        const observed = await inspectBundleArtifact(root, record, file, path.posix.basename(file.path))
        if (observed.state !== 'owned') throw Error('Bundle published bytes changed')
        if (file.kind === 'image') {
          const image = await verifyNoteImageForRegistration(root, file.path)
          if (image.dev !== file.generation!.dev || image.ino !== file.generation!.ino || image.sha256 !== file.hash
            || image.mtime !== String(observed.stat!.mtimeNs)) throw Error('Bundle attachment identity changed')
          images.push(image)
        }
      }
      return coordinator.commit(result, () => {
        const now = Date.now()
        const projectFolder = result.projectFolder
        const origin = projectFolder && docs.length
          ? db.prepare('UPDATE documents SET note_bundle_origin = ? WHERE id = ?') : null
        // The journal UUID is assigned here, never supplied by the archive.
        for (const doc of docs) {
          const metadata = createDocumentMetadataWithinTransaction(db, {
            ...doc.metadata!, ...doc.portableMetadata, path: doc.path,
            updatedAt: doc.portableMetadata?.updatedAt ?? Math.max(now, doc.metadata!.updatedAt ?? now),
          }, now)
          if (origin) {
            const depth = doc.path.split('/').length - projectFolder!.split('/').length
            if (depth <= 0 || !doc.path.startsWith(projectFolder! + '/')) throw Error('Bundle origin escaped project')
            const scope = record.id + ':' + depth
            origin.run(doc.projectMember ? 'm:' + scope
              : 'i:' + scope + ':' + noteBundleDependencyRevision(doc.raw, metadata, projectFolder!, doc.path), metadata.id)
          }
          if (!doc.entry.warnings.includes('metadata')) recordNewImportFrontmatter(db, doc.path, doc.raw)
        }
        const register = db.prepare('INSERT INTO note_bundle_entries(path, import_id, kind, byte_size, sha256) VALUES (?, ?, ?, ?, ?)')
        for (const directory of record.directories) {
          if (directory.owned && !['attachments', 'attachments/images'].includes(directory.path)) {
            register.run(directory.path, record.id, 'directory', null, null)
          }
        }
        for (const file of record.files) {
          if (file.kind === 'project-image' || file.kind === 'snippet') {
            register.run(file.path, record.id, file.kind, file.size, file.hash)
          }
        }
        for (const image of images) registerVerifiedNoteImage(db, root, image)
      })
    } catch (error) { return coordinator.recoverFailure(error) }
  })
}
