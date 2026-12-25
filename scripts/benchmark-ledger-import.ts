/** Synthetic scale benchmark; never opens the configured instance database. */
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { applyMigrations } from '../server/db.js'
import { createLedgerRepository } from '../server/ledger/repository.js'
import { createLedgerService } from '../server/ledger/service.js'
import { parseAccountCreateRequest, parseCategoryCreateRequest, parseSettingsCreateRequest } from '../server/ledger/validation.js'
import { createLedgerExchangeSnapshot } from '../server/ledger/exchange.js'
import { createLedgerImportPlan } from '../server/ledger/importPlanner.js'
import type { LedgerExchangeChangeSet } from '../shared/ledgerExchange.js'

const now = Date.parse('2026-12-25T01:00:00Z')
const count = Number(process.argv[2] ?? 400)
const edits = Number(process.argv[3] ?? 100)
if (!Number.isInteger(count) || !Number.isInteger(edits) || count < edits || count > 10000 || edits > 1000 || edits < 1) throw new Error('Invalid benchmark dimensions')
const db = new Database(':memory:')
try {
  db.pragma('foreign_keys = ON')
  applyMigrations(db)
  db.prepare("INSERT INTO settings(key,value) VALUES ('storage.pairing',?)").run(JSON.stringify({ id: randomUUID(), origin: 'new-instance' }))
  const repo = createLedgerRepository(db)
  const service = createLedgerService(db, repo, { now: () => now })
  service.createSettings(parseSettingsCreateRequest({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }), 'settings')
  const account = JSON.parse(service.createAccount(parseAccountCreateRequest({ name: 'Synthetic account', type: 'bank', nature: 'asset', currency: 'CNY', openingDate: '2022-01-01', openingBalanceMinor: 0 }), 'account').responseBodyJson)
  const category = JSON.parse(service.createCategory(parseCategoryCreateRequest({ name: 'Synthetic category', kind: 'expense' }), 'category').responseBodyJson)
  const target = JSON.parse(service.createCategory(parseCategoryCreateRequest({ name: 'Synthetic target', kind: 'expense' }), 'target').responseBodyJson)
  db.transaction(() => {
    for (let i = 0; i < count; i++) repo.insertTransaction({ id: randomUUID(), type: 'expense', accountId: account.id, categoryId: category.id,
      amountMinor: 100 + i % 300, occurredAt: now - (i % 730) * 86400000, location: '', payee: 'Synthetic payee ' + i,
      note: 'Synthetic note', version: 1, deletedAt: null, createdAt: now, updatedAt: now })
  }).immediate()
  const start = performance.now()
  const snapshot = createLedgerExchangeSnapshot(db, { now: () => now })
  const exportMs = performance.now() - start
  const changeSet: LedgerExchangeChangeSet = {
    format: 'nuvyn-ledger-changeset', version: 1, baseline: { sourceLedgerId: snapshot.state.sourceLedgerId, fingerprint: snapshot.fingerprint },
    changes: snapshot.state.transactions.slice(0, edits).map(row => ({ kind: 'transaction', id: row.id, expectedVersion: row.version, fields: { categoryId: target.id, payee: 'Organized' } })), categoryMappings: [],
  }
  const before = db.serialize()
  const rss = process.memoryUsage().rss
  const planStart = performance.now()
  const result = createLedgerImportPlan(db, changeSet, { now: () => now })
  const planMs = performance.now() - planStart
  if (!result.reconciliation.equal || result.overview.logicalTransactions !== edits || !db.serialize().equals(before)) throw new Error('Benchmark invariant failed')
  console.log(JSON.stringify({ count, edits, sqliteBytes: before.length, inputBytes: Buffer.byteLength(JSON.stringify(changeSet)),
    planBytes: Buffer.byteLength(JSON.stringify(result)), exportMs: Math.round(exportMs), planMs: Math.round(planMs),
    rssBeforeMiB: Math.round(rss / 1048576), rssAfterMiB: Math.round(process.memoryUsage().rss / 1048576), sourceUnchanged: true }))
} finally { db.close() }
