// Synthetic local benchmark; no real Vault, host networking or production database.
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, release, tmpdir, totalmem } from 'node:os'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import Database from 'better-sqlite3'
import { buildFolderBundle, buildMarkdownBundle } from '../src/lib/markdownBundle'
import { applyMigrations } from '../server/db'
import { inspectFolderBundle } from '../server/folderBundleInventory'
import { readMarkdownResource } from '../server/markdownResources'
import { planNoteBundle } from '../server/noteBundlePlan'
import { executeNoteBundle } from '../server/noteImportTransaction'
import { __setNoteBundleTestHook } from '../server/noteBundleTransaction'
import { readNoteBundleArchive } from '../server/noteBundleZip'
import { readPortableBundle } from '../server/noteBundleManifest'
import { analyzeNoteBundleGraph } from '../server/noteBundleGraph'
import { validateNoteBundleRaster, noteBundleRasterBudget } from '../server/noteBundleRaster'
import { benchmarkBundleHttp } from './benchmark-note-bundle-http'


const mib = 1024 ** 2
const signal = new AbortController().signal
const workload = {
  small: { notes: 5, images: 2, side: 48, empty: 3, external: false },
  medium: { notes: 100, images: 18, side: 256, empty: 30, external: false },
  large: { notes: 36, images: 84, side: 443, empty: 180, external: false },
  roundtrip: { notes: 20, images: 14, side: 160, empty: 30, external: true },
}
const name = process.argv[2] ?? 'small'
const spec = workload[name as keyof typeof workload]
if (!spec) throw Error('Choose small, medium, large or roundtrip')
function chunk(type: string, payload: Buffer) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(payload.length)
  const data = Buffer.concat([Buffer.from(type), payload])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(data))
  return Buffer.concat([length, data, crc])
}
function image(side: number, seed: number) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(side, 0)
  header.writeUInt32BE(side, 4)
  header[8] = 8
  header[9] = 6
  const stride = 4 * side + 1
  const pixels = Buffer.alloc(stride * side)
  let state = 9023719 + seed
  for (let y = 0; y < side; y++) for (let x = 1; x < stride; x++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    pixels[y * stride + x] = state >>> 24
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}

const temp = await mkdtemp(path.join(tmpdir(), 'nuvyn-folder-bench-'))
const source = path.join(temp, 'source')
const target = path.join(temp, 'target')
const sourceDb = new Database(path.join(temp, 'source.db'))
let checkpointWrites = 0
const targetDb = new Database(path.join(temp, 'target.db'), {
  verbose(sql) { if (/^(?:INSERT INTO|UPDATE|DELETE FROM) note_import_journal\b/iu.test(sql)) checkpointWrites++ },
})
const round = (n: number) => Math.round(n)
async function directoryBytes(dir: string): Promise<number> {
  let size = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    size += entry.isDirectory() ? await directoryBytes(file) : (await stat(file)).size
  }
  return size
}
try {
  for (const db of [sourceDb, targetDb]) {
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    applyMigrations(db)
  }
  const folder = 'inbox/project'
  await mkdir(path.join(source, folder, 'assets'), { recursive: true })
  await mkdir(path.join(source, folder, 'empty/nested'), { recursive: true })
  await mkdir(path.join(target, 'inbox'), { recursive: true })
  const images = Array.from({ length: spec.images }, (_, i) => image(spec.side, i))
  for (let i = 0; i < spec.empty; i++) await mkdir(path.join(source, folder, 'empty', 'area-' + i))
  for (let i = 0; i < spec.notes; i++) {
    const shared = Array.from({ length: Math.min(12, spec.images) }, (_, j) => '![Shared](./assets/image-' + j + '.png)').join('\n')
    const include = spec.external ? '\n\n<!--@include: ../shared/common.md{' + (i % 2 ? '5-7' : '1-3') + '}-->' : ''
    await writeFile(path.join(source, folder, 'part-' + i + '.md'),
      '# Part ' + i + '\n\n[[./part-' + ((i + 1) % spec.notes) + ']]\n\n' + shared + include + '\n')
  }
  for (const [i, data] of images.entries()) await writeFile(path.join(source, folder, 'assets', 'image-' + i + '.png'), data)
  if (spec.external) {
    const shared = path.join(source, 'inbox/shared')
    await mkdir(shared)
    await writeFile(path.join(shared, 'common.md'), '## A\n\n<!--@include: ./nested.md{1-3}-->\n\n## B\n\n![Other](../project/assets/image-1.png)\n\n![Outside coverage](./unused.png)\n')
    await writeFile(path.join(shared, 'nested.md'), '### Nested\n\n![Included](../project/assets/image-0.png)\n')
    await writeFile(path.join(shared, 'unused.png'), image(16, 314))
    await mkdir(path.join(source, folder, 'bundle-dependencies'))
    await writeFile(path.join(source, folder, 'bundle-dependencies', 'ordinary.md'), '# Normal project Note\n')
  }
  async function pack(root: string, db: Database.Database, rel: string) {
    const start = performance.now()
    const inspected = await inspectFolderBundle(root, db, rel, signal)
    const inventoryMs = round(performance.now() - start)
    let validatorMs = 0
    const archive = await buildFolderBundle(inspected.inventory, {
      notePaths: inspected.inventory.notePaths,
      async read({ kind, path, signal }) {
        const data = await readMarkdownResource(kind, path, signal, root, async () => null, { exactBytes: true })
        return { content: data.content, verify: async () => true }
      },
      async board() { throw Error('Unexpected Board') },
      async verifyRoot() { return (await inspectFolderBundle(root, db, rel, signal)).revision === inspected.revision },
      async verifyArchive(bytes) {
        const start = performance.now()
        await analyzeNoteBundleGraph(await readPortableBundle(bytes, signal), signal)
        validatorMs = round(performance.now() - start)
      },
    }, signal)
    return { archive, inventoryMs, validatorMs, exportMs: round(performance.now() - start) }
  }
  const packed = await pack(source, sourceDb, folder)
  const archive = packed.archive
  const zipStart = performance.now()
  await readNoteBundleArchive(archive.zip, signal)
  const zipReadMs = round(performance.now() - zipStart)
  const imageStart = performance.now()
  const budget = noteBundleRasterBudget()
  for (const data of images) await validateNoteBundleRaster(data, 'image/png', signal, budget)
  const imageMs = round(performance.now() - imageStart)
  const previewStart = performance.now()
  const plan = await planNoteBundle(target, targetDb, 'inbox', 'keep-both', archive.zip, 'benchmark', [], signal)
  const previewed = performance.now()
  let preCommitDiskMiB = 0
  __setNoteBundleTestHook(async point => {
    if (point === 'before-metadata') preCommitDiskMiB = Number(((await directoryBytes(temp)) / mib).toFixed(2))
  })
  let applied
  try { applied = await executeNoteBundle(target, targetDb, plan, 'benchmark', 1, Date.now() + 60_000) }
  finally { __setNoteBundleTestHook() }
  const imported = performance.now()
  const reexport = spec.external ? await pack(target, targetDb, applied.projectFolder!) : undefined
  if (reexport && (reexport.archive.manifest.resources.some(item => item.bundlePath.endsWith('/unused.png'))
    || reexport.archive.manifest.documents.length !== spec.notes + 1)) throw Error('External Include semantics changed during round trip')
  let http
  if (process.argv.includes('--http')) {
    const single = await buildMarkdownBundle({
      path: 'inbox/editor', title: 'Editor snapshot', filename: 'editor.md', origin: 'editor',
      raw: '![Inline sampled PNG](data:image/png;base64,' + images[0]!.toString('base64') + ')\n',
    }, { notePaths: [], read: async () => { throw Error('No resource reads') },
      board: async () => { throw Error('No Board') } }, signal)
    http = await benchmarkBundleHttp(temp, archive.zip, single.zip)
  }
  console.log(JSON.stringify({
    workload: name, ...spec, node: process.version, arch: process.arch, cpuCount: cpus().length, cpu: cpus()[0]?.model,
    kernel: release(), reportedRamMiB: round(totalmem() / mib), zipMiB: Number((archive.zip.length / mib).toFixed(2)),
    inventoryMs: packed.inventoryMs, exportMs: packed.exportMs, analysisMs: round(archive.metrics.analysisMs),
    zipBuildMs: round(archive.metrics.packingMs), zipReadMs, imageMs, validatorMs: packed.validatorMs,
    previewMs: round(previewed - previewStart), transactionApplyMs: round(imported - previewed), checkpointWrites,
    preCommitDiskMiB, reexportMs: reexport?.exportMs, http,
    peakRssMiB: Number((process.resourceUsage().maxRSS / 1024).toFixed(1)), resourceReads: archive.metrics.resourceReads,
  }))
} finally {
  sourceDb.close()
  targetDb.close()
  await rm(temp, { recursive: true, force: true })
}
