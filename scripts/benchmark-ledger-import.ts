/** Synthetic scale benchmark; never opens the configured instance DB.
 * Usage: node --expose-gc --import tsx scripts/benchmark-ledger-import.ts
 *   <rows> <edits> <targetMiB:0|32|64|128|256> <live|free|mapping|near-response|over-response|wal-race> <repeats>
 * targetMiB=0 uses :memory: (Phase 2 comparison); larger fixtures use WAL
 * temp files holding only generated data and are removed in finally.
 */
import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { freemem, tmpdir } from 'node:os'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setImmediate as checkpoint, setTimeout as sleep } from 'node:timers/promises'
import { BOARD_ENGINE_EXCALIDRAW, CURRENT_BOARD_SCENE_VERSION } from '../shared/boardProtocol.js'
import { applyMigrations } from '../server/db.js'
import { createLedgerRepository } from '../server/ledger/repository.js'
import { createLedgerService } from '../server/ledger/service.js'
import { parseAccountCreateRequest, parseCategoryCreateRequest, parseSettingsCreateRequest } from '../server/ledger/validation.js'
import { createLedgerExchangeSnapshot } from '../server/ledger/exchange.js'
import { previewLedgerImport } from '../server/ledger/importPlanner.js'
import { LEDGER_IMPORT_LIMITS } from '../server/ledger/exchangeValidation.js'
import { isLedgerError } from '../server/ledger/errors.js'
import type { LedgerExchangeChangeSet } from '../shared/ledgerExchange.js'

const MiB = 1024 * 1024
const now = Date.parse('2026-12-25T01:00:00Z')
const count = Number(process.argv[2] ?? 400)
const edits = Number(process.argv[3] ?? 100)
const targetMiB = Number(process.argv[4] ?? 0)
const mode = process.argv[5] ?? 'live'
const repeats = Number(process.argv[6] ?? 1)
if (!Number.isInteger(count) || !Number.isInteger(edits) || count < edits || count > LEDGER_IMPORT_LIMITS.transactions
  || edits > LEDGER_IMPORT_LIMITS.expandedChanges || edits < 1 || ![0, 32, 64, 128, 256].includes(targetMiB)
  || !['live', 'free', 'mapping', 'near-response', 'over-response', 'wal-race'].includes(mode) || ![1, 2, 3].includes(repeats)
  || (mode === 'mapping' && count !== edits)
  || (mode.endsWith('-response') && (count !== 1 || edits !== 1 || targetMiB !== 0))
  || (mode === 'wal-race' && (!targetMiB || repeats !== 1))) throw new Error('Invalid benchmark dimensions')
// Conservative admission for the synthetic experiment, not a product limit.
// Source image + native copy + setup/verification/JS overhead, with reserve.
if (freemem() < (targetMiB * 4 + 1024) * MiB) throw new Error('Insufficient reported free memory for synthetic benchmark')
const directory = targetMiB ? mkdtempSync(join(tmpdir(), 'nuvyn-ledger-bench-')) : undefined
const db = new Database(directory ? join(directory, 'synthetic.sqlite') : ':memory:')
const pageBytes = () => Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true }))
const digest = () => createHash('sha256').update(db.serialize()).digest('hex')
const rounded = (n: number) => Math.round(n * 100) / 100
const memory = () => {
  const m = process.memoryUsage()
  return { rssMiB: rounded(m.rss / MiB), heapUsedMiB: rounded(m.heapUsed / MiB), externalMiB: rounded(m.external / MiB), arrayBuffersMiB: rounded(m.arrayBuffers / MiB),
    processPeakRssMiB: rounded(process.resourceUsage().maxRSS / 1024) }
}
async function settle() {
  global.gc?.()
  await checkpoint()
  await checkpoint()
}
/** Board stores ordinary Excalidraw scene JSON in SQLite. Generate scenes
 * consisting of normal rectangle elements, not a padding table or opaque BLOB.
 * Asset binaries and Note bodies live outside this database. */
function populateBoards(target: number) {
  if (!target) return 0
  const insertBoard = db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES (?,?,?,?)')
  const insertScene = db.prepare('INSERT INTO board_scenes(board_id,engine,scene_version,revision,engine_data_json,persistent_app_state_json) VALUES (?,?,?,?,?,?)')
  const engineData = JSON.stringify({ fileMap: {}, elements: Array.from({ length: 900 }, (_, i) => ({
    id: 'element-' + i, type: 'rectangle', x: (i % 30) * 120, y: Math.floor(i / 30) * 90, width: 100, height: 70,
    angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1,
    strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null,
    seed: i + 1, version: 1, versionNonce: i + 1, isDeleted: false, boundElements: null, updated: now, link: null, locked: false,
  })) })
  const estimated = Buffer.byteLength(engineData) + 32 * 1024
  const pages = target * MiB
  let boards = 0
  db.transaction(() => {
    while (pageBytes() + estimated <= pages) {
      const id = randomUUID()
      insertBoard.run(id, 'Synthetic whiteboard ' + ++boards, now, now)
      insertScene.run(id, BOARD_ENGINE_EXCALIDRAW, CURRENT_BOARD_SCENE_VERSION, 0, engineData, '{}')
    }
  }).immediate()
  if (mode === 'free') db.exec('DELETE FROM boards')
  return boards
}

try {
  db.pragma('foreign_keys = ON')
  if (directory) db.pragma('journal_mode = WAL')
  applyMigrations(db)
  db.prepare("INSERT INTO settings(key,value) VALUES ('storage.pairing',?)").run(JSON.stringify({ id: randomUUID(), origin: 'new-instance' }))
  const repo = createLedgerRepository(db)
  const service = createLedgerService(db, repo, { now: () => now })
  service.createSettings(parseSettingsCreateRequest({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }), 'settings')
  const account = JSON.parse(service.createAccount(parseAccountCreateRequest({ name: 'Synthetic account', type: 'bank', nature: 'asset', currency: 'CNY', openingDate: '2022-01-01', openingBalanceMinor: 0 }), 'account').responseBodyJson)
  const createCategory = (name: string) => JSON.parse(service.createCategory(parseCategoryCreateRequest({ name, kind: 'expense' }), name).responseBodyJson)
  const sources = Array.from({ length: mode === 'mapping' ? Math.min(count, LEDGER_IMPORT_LIMITS.mappings) : 1 }, (_, i) => createCategory('Synthetic category ' + i))
  const target = createCategory('Synthetic target')
  const longNote = mode.endsWith('-response')
    ? '旧'.repeat(Math.floor((LEDGER_IMPORT_LIMITS.previewBytes - (mode === 'near-response' ? 16 * 1024 : 1000)) / 3))
    : undefined
  db.transaction(() => {
    for (let i = 0; i < count; i++) repo.insertTransaction({ id: randomUUID(), type: 'expense', accountId: account.id, categoryId: sources[i % sources.length].id,
      amountMinor: 100 + i % 300, occurredAt: now - (i % 730) * 86400000, location: '', payee: 'Synthetic payee ' + i,
      note: longNote ?? 'Synthetic note', version: 1, deletedAt: null, createdAt: now, updatedAt: now })
  }).immediate()
  const boards = populateBoards(targetMiB)
  if (directory) db.pragma('wal_checkpoint(TRUNCATE)')
  const fixture = { count, edits, targetMiB, mode, boards, sqliteBytes: pageBytes(), freelistBytes: Number(db.pragma('freelist_count', { simple: true })) * Number(db.pragma('page_size', { simple: true })),
    journalMode: db.pragma('journal_mode', { simple: true }), limitMiB: LEDGER_IMPORT_LIMITS.databaseBytes / MiB, gc: Boolean(global.gc) }
  const start = performance.now()
  const snapshot = createLedgerExchangeSnapshot(db, { now: () => now })
  const exportMs = performance.now() - start
  const changeSet: LedgerExchangeChangeSet = {
    format: 'nuvyn-ledger-changeset', version: 1, baseline: { sourceLedgerId: snapshot.state.sourceLedgerId, fingerprint: snapshot.fingerprint },
    changes: mode === 'mapping' ? [] : snapshot.state.transactions.slice(0, edits).map(row => ({ kind: 'transaction', id: row.id, expectedVersion: row.version, fields: { categoryId: target.id, payee: 'Organized', ...(longNote ? { note: '整理' } : {}) } })),
    categoryMappings: mode === 'mapping' ? sources.map(source => ({ fromCategoryId: source.id, toCategoryId: target.id })) : [],
  }
  // Hash the source image rather than keeping an extra whole DB buffer alive.
  const before = digest()
  await settle()
  let previousFingerprint: string | undefined
  for (let repeat = 1; repeat <= repeats; repeat++) {
    const stages: Record<string, number> = {}
    const serializationMemory: { before?: ReturnType<typeof memory>; after?: ReturnType<typeof memory> } = {}
    let longestSyncMs = 0
    let syncSteps = 0
    const baselineMemory = memory()
    const sampledPeak = { ...baselineMemory }
    const sample = () => {
      const m = memory()
      for (const key of Object.keys(m) as (keyof typeof m)[]) sampledPeak[key] = Math.max(sampledPeak[key], m[key])
    }
    const histogram = monitorEventLoopDelay({ resolution: 10 })
    histogram.enable()
    await sleep(30)
    histogram.reset()
    const planStart = performance.now()
    let planBytes = 0
    let status = 'ok'
    let detail: unknown
    let committedWriterDigest: string | undefined
    try {
      const result = await previewLedgerImport(db, changeSet, new AbortController().signal, { now: () => now, observe: (stage, ms) => {
        sample()
        if (stage === 'planBuild') serializationMemory.before = memory()
        if (stage === 'planSerialize') serializationMemory.after = memory()
        if (stage === 'syncStep') {
          longestSyncMs = Math.max(longestSyncMs, ms)
          syncSteps++
          if (mode === 'wal-race' && syncSteps === 1) {
            // The live read transaction has ended at the first checkpoint.
            // A separate connection commits an ordinary Ledger edit to WAL.
            const writer = new Database(join(directory!, 'synthetic.sqlite'))
            try {
              writer.pragma('foreign_keys = ON')
              const row = snapshot.state.transactions[0]!
              createLedgerService(writer, undefined, { now: () => now }).patchTransaction(row.id, { expectedVersion: row.version, note: 'Concurrent synthetic writer' })
            } finally { writer.close() }
            committedWriterDigest = digest()
          }
        } else stages[stage] = (stages[stage] ?? 0) + ms
      } })
      if (!result.plan.reconciliation.equal || result.plan.overview.logicalTransactions !== edits) throw new Error('Benchmark invariant failed')
      if (previousFingerprint && previousFingerprint !== result.plan.planFingerprint) throw new Error('Non-deterministic repeated preview')
      previousFingerprint = result.plan.planFingerprint
      planBytes = Buffer.byteLength(result.json)
      if (mode === 'over-response' || mode === 'wal-race') throw new Error('Expected preview rejection')
      if (mode === 'near-response' && planBytes < LEDGER_IMPORT_LIMITS.previewBytes - 16 * 1024) throw new Error('Expected near-limit response')
    } catch (err) {
      if (!isLedgerError(err)) throw err
      const expectedLimit = err.code === 'ledger-exchange-limit'
        && (fixture.sqliteBytes > LEDGER_IMPORT_LIMITS.databaseBytes ? err.details?.field === 'databaseBytes'
          : mode === 'over-response' && err.details?.field === 'previewBytes' && serializationMemory.after)
      const expectedRace = mode === 'wal-race' && committedWriterDigest && err.code === 'ledger-exchange-baseline-stale'
      if (!expectedLimit && !expectedRace) throw err
      status = err.code
      detail = err.details
    }
    const planMs = performance.now() - planStart
    sample()
    const afterPlanMemory = memory()
    await sleep(30)
    histogram.disable()
    const loop = { maxMs: rounded(histogram.max / 1e6), p99Ms: rounded(histogram.percentile(99) / 1e6) }
    const sourceAfter = digest()
    if (sourceAfter !== (committedWriterDigest ?? before)) throw new Error('Source bytes changed by preview')
    if (committedWriterDigest && committedWriterDigest === before) throw new Error('Synthetic writer did not commit')
    await settle()
    console.log(JSON.stringify({ ...fixture, repeat, status, detail, inputBytes: Buffer.byteLength(JSON.stringify(changeSet)),
      planBytes, exportMs: rounded(exportMs), planMs: rounded(planMs), stagesMs: Object.fromEntries(Object.entries(stages).map(([key, val]) => [key, rounded(val)])),
      syncSteps, longestSyncMs: rounded(longestSyncMs), eventLoopDelay: loop, baselineMemory, sampledPeak, afterPlanMemory, serializationMemory,
      afterSettleMemory: memory(), concurrentWriterCommitted: !!committedWriterDigest, sourceUnchanged: sourceAfter === before, sourceUnchangedByPreview: true }))
  }
} finally {
  db.close()
  if (directory) rmSync(directory, { recursive: true, force: true })
}
