/** Synthetic-only full-package + transactional Apply benchmark.
 * node --expose-gc --import tsx scripts/benchmark-ledger-import-apply.ts <rows> <edits> <targetMiB:0|128> <direct|mapping>
 * Never uses the configured Nuvyn data path. No production database or NAS.
 */
import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir, freemem, totalmem } from 'node:os'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { applyMigrations } from '../server/db.js'
import { BOARD_ENGINE_EXCALIDRAW, CURRENT_BOARD_SCENE_VERSION } from '../shared/boardProtocol.js'
import { createLedgerRepository } from '../server/ledger/repository.js'
import { createLedgerService } from '../server/ledger/service.js'
import { parseAccountCreateRequest, parseCategoryCreateRequest, parseSettingsCreateRequest } from '../server/ledger/validation.js'
import { createLedgerExchangeSnapshot, assertLedgerExchangeFinancialFactsUnchanged } from '../server/ledger/exchange.js'
import { previewLedgerImport } from '../server/ledger/importPlanner.js'
import { applyLedgerImport, issueLedgerBackupProof } from '../server/ledger/importApply.js'
import { LEDGER_IMPORT_LIMITS } from '../server/ledger/exchangeValidation.js'
import { acquireInstanceWriterOwnership } from '../server/vaultWriterOwnership.js'
import { enrollStoragePairing } from '../server/migration/pairing.js'
import { captureLiveSnapshot } from '../server/migration/snapshot.js'
import { exportCapturedPackage, withVerifiedCandidate, isPartialManifest } from '../server/migration/package.js'
import type { LedgerExchangeChangeSet } from '../shared/ledgerExchange.js'

const rows = Number(process.argv[2] ?? 400), edits = Number(process.argv[3] ?? 100), targetMiB = Number(process.argv[4] ?? 0)
const mode = process.argv[5] ?? 'direct'
if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(edits) || rows < edits || edits < 1
  || rows > LEDGER_IMPORT_LIMITS.transactions || edits > LEDGER_IMPORT_LIMITS.expandedChanges
  || ![0, 128].includes(targetMiB) || !['direct', 'mapping'].includes(mode) || mode === 'mapping' && rows !== edits) throw new Error('Invalid synthetic benchmark dimensions')
const MiB = 1024 * 1024
const required = (targetMiB * 5 + 1024) * MiB
if (freemem() < required) {
  // Darwin's free-page count excludes reclaimable memory. Require double
  // the reserve using the system pressure estimate, or fail closed.
  const report = process.platform === 'darwin' ? execFileSync('/usr/bin/memory_pressure', ['-Q'], { encoding: 'utf8' }) : ''
  const percent = Number(/System-wide memory free percentage: (\d+)%/.exec(report)?.[1])
  if (!(percent <= 100 && totalmem() * percent / 100 >= 2 * required)) throw new Error('Insufficient free memory for synthetic benchmark')
}
const root = await mkdtemp(join(tmpdir(), 'nuvyn-apply-bench-'))
const vault = join(root, 'vault'), data = join(root, 'data'), work = join(root, 'work'), output = join(root, 'output'), saved = join(output, 'saved.nuvyn')
await Promise.all([vault, data, work, output].map(dir => mkdir(dir, { mode: 0o700 })))
const source = { vault, data, masterKeyEnv: {} }
const db = new Database(join(data, 'nuvyn.db'))
const password = Buffer.from('synthetic-benchmark-only-password')
const signal = new AbortController().signal
const owner = { user: 1, session: 1, generation: 'synthetic-benchmark' }
const round = (x: number) => Math.round(x * 100) / 100
const pageBytes = () => Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true }))
const memory = () => {
  const m = process.memoryUsage()
  return { rssMiB: round(m.rss / MiB), heapMiB: round(m.heapUsed / MiB), externalMiB: round(m.external / MiB), arrayBuffersMiB: round(m.arrayBuffers / MiB), processPeakRssMiB: round(process.resourceUsage().maxRSS / 1024) }
}
const memoryStages: Record<string, ReturnType<typeof memory>> = {}
const stages: Record<string, number[]> = {}
const observe = (stage: string, ms: number) => {
  (stages[stage] ??= []).push(round(ms))
  const sample = memory()
  if (!memoryStages[stage] || sample.rssMiB > memoryStages[stage]!.rssMiB) memoryStages[stage] = sample
}
let lease: Awaited<ReturnType<typeof acquireInstanceWriterOwnership>> | undefined
try {
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
  lease = await acquireInstanceWriterOwnership(vault, data)
  await enrollStoragePairing(db, vault, data, 'new-instance')
  const now = Date.now()
  const repo = createLedgerRepository(db)
  const service = createLedgerService(db, repo, { now: () => now })
  service.createSettings(parseSettingsCreateRequest({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }), 'settings')
  const account = JSON.parse(service.createAccount(parseAccountCreateRequest({
    name: 'Synthetic account', type: 'bank', nature: 'asset', currency: 'CNY', openingDate: '2020-01-01', openingBalanceMinor: 10000000,
  }), 'account').responseBodyJson)
  const category = (name: string) => JSON.parse(service.createCategory(parseCategoryCreateRequest({ name, kind: 'expense' }), name).responseBodyJson)
  const sources = Array.from({ length: mode === 'mapping' ? Math.min(rows, LEDGER_IMPORT_LIMITS.mappings) : 1 }, (_, i) => category('Synthetic source ' + i))
  const target = category('Synthetic target')
  db.transaction(() => {
    for (let i = 0; i < rows; i++) repo.insertTransaction({
      id: randomUUID(), type: 'expense', accountId: account.id, categoryId: sources[i % sources.length].id,
      amountMinor: 100 + i % 500, occurredAt: now - (i % 730) * 86400000, location: '', note: 'Synthetic', payee: 'Synthetic ' + i,
      version: 1, deletedAt: null, createdAt: now, updatedAt: now,
    })
  }).immediate()
  let boards = 0
  if (targetMiB) {
    const engineData = JSON.stringify({ fileMap: {}, elements: Array.from({ length: 900 }, (_, i) => ({
      id: 'element-' + i, type: 'rectangle', x: (i % 30) * 120, y: Math.floor(i / 30) * 90, width: 100, height: 70,
      angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1,
      strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null,
      seed: i + 1, version: 1, versionNonce: i + 1, isDeleted: false, boundElements: null, updated: now, link: null, locked: false,
    })) })
    const board = db.prepare('INSERT INTO boards(id,title,created_at,updated_at) VALUES (?,?,?,?)')
    const scene = db.prepare('INSERT INTO board_scenes(board_id,engine,scene_version,revision,engine_data_json,persistent_app_state_json) VALUES (?,?,?,?,?,?)')
    db.transaction(() => {
      while (pageBytes() + Buffer.byteLength(engineData) + 32768 <= targetMiB * MiB) {
        const id = randomUUID()
        board.run(id, 'Synthetic board ' + ++boards, now, now)
        scene.run(id, BOARD_ENGINE_EXCALIDRAW, CURRENT_BOARD_SCENE_VERSION, 0, engineData, '{}')
      }
    }).immediate()
  }
  db.pragma('wal_checkpoint(TRUNCATE)')
  const sqliteBytes = pageBytes()
  const baseline = createLedgerExchangeSnapshot(db)
  const changeSet: LedgerExchangeChangeSet = {
    format: 'nuvyn-ledger-changeset', version: 1, baseline: { sourceLedgerId: baseline.state.sourceLedgerId, fingerprint: baseline.fingerprint },
    changes: mode === 'direct' ? baseline.state.transactions.slice(0, edits).map(row => ({
      kind: 'transaction', id: row.id, expectedVersion: row.version, fields: { categoryId: target.id, payee: 'Organized' },
    })) : [],
    categoryMappings: mode === 'mapping' ? sources.map(from => ({ fromCategoryId: from.id, toCategoryId: target.id })) : [],
  }
  global.gc?.()
  const baselineMemory = memory()
  const delay = monitorEventLoopDelay({ resolution: 10 }); delay.enable()
  await sleep(30); delay.reset()
  const start = performance.now()
  const { changeSetFingerprint, planFingerprint, asOf } = (await previewLedgerImport(db, changeSet, signal)).plan
  const previewMs = performance.now() - start
  memoryStages.previewDone = memory()
  const backupStart = performance.now()
  await exportCapturedPackage({ workspace: work, output: saved, password, signal }, source,
    job => captureLiveSnapshot(source, db, job, signal, () => {}, () => {}))
  const backupMs = performance.now() - backupStart
  memoryStages.backupDone = memory()
  const verifyStart = performance.now()
  const backup = await withVerifiedCandidate(saved, work, password, signal, async (candidateRoot, manifest) => {
    if (isPartialManifest(manifest)) throw new Error('Unexpected partial benchmark backup')
    const candidate = new Database(join(candidateRoot, 'data', 'nuvyn.db'), { readonly: true })
    try { return issueLedgerBackupProof(db, candidate, owner, manifest.packageId) }
    finally { candidate.close() }
  })
  const verifyMs = performance.now() - verifyStart
  memoryStages.verifyDone = memory()
  const applyStart = performance.now()
  let lockProbe: { readMs: number; writeMs: number; readerSawCommittedBaseline: boolean; writerBusy: boolean } | undefined
  const probeRow = baseline.state.transactions[0]!
  const probe = new Database(join(data, 'nuvyn.db'), { timeout: 0 })
  const applyObserve = (stage: string, ms: number) => {
    observe(stage, ms)
    if (stage !== 'serviceSimulationWall' || !db.inTransaction || lockProbe) return
    const readAt = performance.now()
    const visible = probe.prepare('SELECT payee, category_id, version FROM ledger_transactions WHERE id=?').get(probeRow.id) as Record<string, unknown>
    const readMs = performance.now() - readAt
    const writeAt = performance.now()
    let busy = false
    try { probe.exec('BEGIN IMMEDIATE'); probe.exec('ROLLBACK') }
    catch (error) { busy = (error as { code?: string }).code === 'SQLITE_BUSY' }
    const writeMs = performance.now() - writeAt
    const readerSawCommittedBaseline = visible.version === probeRow.version && probeRow.type === 'expense'
      && visible.payee === probeRow.payee && visible.category_id === probeRow.categoryId
    lockProbe = { readMs: round(readMs), writeMs: round(writeMs), readerSawCommittedBaseline, writerBusy: busy }
    if (!busy || !readerSawCommittedBaseline) throw new Error('Unexpected WAL isolation or writer lock')
  }
  const result = await (async () => {
    try {
      return await applyLedgerImport(db, {
        changeSet, confirmed: true, confirmedChangeSetFingerprint: changeSetFingerprint,
        confirmedPlanFingerprint: planFingerprint, asOf, backup,
      }, 'benchmark-apply', { owner, signal, checkInstance: () => {}, observe: applyObserve })
    } finally { probe.close() }
  })()
  const applyMs = performance.now() - applyStart
  if (!lockProbe) throw new Error('Missing transaction isolation probe')
  const after = createLedgerExchangeSnapshot(db)
  assertLedgerExchangeFinancialFactsUnchanged(baseline, after)
  if (result.changed.logicalTransactions !== edits || result.resultFingerprint !== after.fingerprint) throw new Error('Benchmark actual apply mismatch')
  await sleep(30); delay.disable()
  const stageTotalsMs = Object.fromEntries(Object.entries(stages).map(([key, times]) => [key, round(times.reduce((a,b) => a+b, 0))]))
  console.log(JSON.stringify({ rows, edits, mode, sqliteBytes, boards, savedBytes: (await stat(saved)).size,
    previewMs: round(previewMs), backupMs: round(backupMs), verifyMs: round(verifyMs), applyMs: round(applyMs), endToEndMs: round(performance.now()-start),
    stageTotalsMs, stageLastMs: Object.fromEntries(Object.entries(stages).map(([key, times]) => [key,times.at(-1)])),
    maxEventLoopMs: round(delay.max / 1e6), p99EventLoopMs: round(delay.percentile(99) / 1e6), baselineMemory, memoryStages, finalMemory: memory(),
    invariantPassed: true, actualCommit: true, lockProbe }))
} finally {
  password.fill(0)
  db.close()
  try { await lease?.release() } finally { await rm(root, { recursive: true, force: true }) }
}
