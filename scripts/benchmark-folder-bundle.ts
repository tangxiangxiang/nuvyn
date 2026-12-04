// Synthetic local benchmark; no real Vault, host networking or production database.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import Database from 'better-sqlite3'
import { buildFolderBundle } from '../src/lib/markdownBundle'
import { applyMigrations } from '../server/db'
import { inspectFolderBundle } from '../server/folderBundleInventory'
import { readMarkdownResource } from '../server/markdownResources'
import { planNoteBundle } from '../server/noteBundlePlan'
import { executeNoteBundle } from '../server/noteImportTransaction'

const mib = 1024 ** 2
const signal = new AbortController().signal
const workload = {
  small: { notes: 5, images: 2, side: 48 },
  medium: { notes: 100, images: 18, side: 256 },
  large: { notes: 36, images: 84, side: 418 },
}
const name = process.argv[2] ?? 'small'
const spec = workload[name as keyof typeof workload]
if (!spec) throw Error('Choose small, medium or large')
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
const targetDb = new Database(path.join(temp, 'target.db'))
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
  for (let i = 0; i < spec.notes; i++) {
    await writeFile(path.join(source, folder, 'part-' + i + '.md'),
      '# Part ' + i + '\n\n[[./part-' + ((i + 1) % spec.notes) + ']]\n\n![Shared](./assets/image-0.png)\n')
  }
  for (let i = 0; i < spec.images; i++) {
    await writeFile(path.join(source, folder, 'assets', 'image-' + i + '.png'), image(spec.side, i))
  }
  const start = performance.now()
  const inspected = await inspectFolderBundle(source, sourceDb, folder, signal)
  const archive = await buildFolderBundle(inspected.inventory, {
    notePaths: inspected.inventory.notePaths,
    async read({ kind, path, signal }) {
      const data = await readMarkdownResource(kind, path, signal, source, undefined, { exactBytes: true })
      return { content: data.content, verify: async () => true }
    },
    async board() { throw Error('Unexpected Board') },
    async verifyRoot() { return (await inspectFolderBundle(source, sourceDb, folder, signal)).revision === inspected.revision },
  }, signal)
  const exported = performance.now()
  const plan = await planNoteBundle(target, targetDb, 'inbox', 'keep-both', archive.zip, 'benchmark', [], signal)
  const previewed = performance.now()
  await executeNoteBundle(target, targetDb, plan, 'benchmark', 1, Date.now() + 60_000)
  const imported = performance.now()
  console.log(JSON.stringify({
    workload: name, ...spec, node: process.version, arch: process.arch, cpuCount: cpus().length,
    zipMiB: Number((archive.zip.length / mib).toFixed(2)),
    exportMs: Math.round(exported - start), previewMs: Math.round(previewed - exported), applyMs: Math.round(imported - previewed),
    peakRssMiB: Number((process.resourceUsage().maxRSS / 1024).toFixed(1)),
    resourceReads: archive.metrics.resourceReads,
  }))
} finally {
  sourceDb.close()
  targetDb.close()
  await rm(temp, { recursive: true, force: true })
}
