import { ensureRepo } from '../history/repo.js'
import { verifyWindowsResetDirectory } from '../instanceReset/windowsControl.js'
import { planInPlaceReset, RESET_CONTROL_DIR } from '../instanceReset/plan.js'
import { recoverInPlaceReset } from '../instanceReset/offline.js'
import { validateResetRemainder } from '../instanceReset/ownedTree.js'
import { retainResetPath } from '../instanceReset/plan.js'
import { openResetJournal } from '../instanceReset/journal.js'
import { INSTANCE_GENERATION_SETTING } from '../auth/instanceGeneration.js'
import { buildFolderBundle } from '../../src/lib/markdownBundle'
import { inspectFolderBundle } from '../folderBundleInventory.js'
import { readMarkdownResource } from '../markdownResources.js'
import { analyzeDirectMarkdownReferences } from '../../shared/markdown/markdownDependencies.js'
import { planNoteBundle } from '../noteBundlePlan.js'
import { executeNoteBundle } from '../noteImportTransaction.js'
import { readBundleEntries } from '../noteBundleOwnership.js'
import { collectLegacyBundleReferences, reconcileLegacyBundleOwnership } from '../instanceReset/legacyBundleOwnership.js'
import { BOARD_TRASH_ID_PREFIX, BOARD_TRASH_OWNER, BOARD_TRASH_PURPOSE, restoreBoardImage } from '../attachments/boardTrash.js'
import { listBoardAssetCatalog } from '../attachments/adapters/boardAssets.js'
import { enrollStoragePairing, inspectStoragePairing } from '../migration/pairing.js'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, lstat, open, readFile, rename, rm, writeFile, readdir, realpath, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { pack } from 'tar-stream'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { applyMigrations, LATEST_SCHEMA_VERSION } from '../db.js'
import { scanDataIntegrity } from '../dataIntegrity.js'
import { saveDocumentMetadata } from '../documentMetadata.js'
import { ensureNuvynVaultId } from '../history/git.js'
import { finalizeHistoryMetadataCapture, markHistoryMetadataCaptureCommitted, prepareHistoryMetadataCapture } from '../history/metadataRevisions.js'
import { restoreHistoricalDocument } from '../history/restore.js'
import { enrollLegacySpeech, skipLegacySpeechEnrollment } from '../speech/legacyEnrollment.js'
import { encryptApiKey, decryptApiKey } from '../ai/keyEncryption.js'
import { assertStoredMasterKeyCompatibility, resolveExistingMasterKey } from '../ai/settings.js'
import { createCanonicalEmptyBoardScene } from '../../shared/boardProtocol.js'
import { SqliteBoardRepository } from '../board/repository.js'
import { diaryAttachmentCrypto } from '../diaryAccess/attachmentCrypto.js'
import { wrapDiaryDek, wrapDiaryDekWithMasterKey } from '../diaryAccess/crypto.js'
import { diaryLifeCrypto } from '../diaryAccess/lifeCrypto.js'
import { acquireInstanceWriterOwnership, acquireVaultWriterOwnership } from '../vaultWriterOwnership.js'
import { requirePairingEligibility } from '../migration/pairingEligibility.js'
import { captureLegacyCheckpointEvidence, captureLegacyEnrollmentEvidence, captureSnapshot } from '../migration/snapshot.js'
import * as snapshot from '../migration/snapshot.js'
import { createLedgerRepository, readLedgerTransactionSummaries } from '../ledger/repository.js'
import { createLedgerService } from '../ledger/service.js'
import { createLedgerExchangeSnapshot } from '../ledger/exchange.js'
import { createLedgerBudgetService } from '../ledger/budget.js'
import { parseAccountCreateRequest, parseTransactionCreateRequest } from '../ledger/validation.js'
import { captureResetSourceProof } from '../migration/resetSourceProof.js'
import { instanceMasterKeyFiles, resolveManagedStorage, servingMasterKeySource } from '../storageLayout.js'
import { exportPackage, stagePreEnrollmentBackup, stageRestorePackage, verifyPackage, writePreEnrollmentBackup } from '../migration/package.js'
import { migrationEligibility } from '../migration/partialIntegrity.js'
import { checkDatabase, SCHEMA_VERSION, storageTables, storageTablesAtVersion, validateDatabase } from '../migration/database.js'
import { AttachmentTrash, registerNoteImage } from '../attachments/trash.js'
import { attachmentVaultKey } from '../attachments/storageIdentity.js'
import { readNoteVisibility } from '../noteVisibility.js'
import { readInstanceGeneration } from '../auth/instanceGeneration.js'
import { applyOfflineRestore, recoverOfflineRestore } from '../migration/cutover.js'
import { cutoverSlot } from '../migration/cutoverGate.js'
import { acquireRuntimeInstanceWriterOwnership, RESTORE_CONTROL_ENV } from '../migration/cutoverRuntime.js'
import { readRange } from '../migration/readRange.js'
import { encryptArchive } from '../migration/envelope.js'
import { enrollFromKnownCheckpoint, fingerprintPairingCheckpoint } from '../migration/enrollLegacy.js'
import { assertSameScan, safeName, scan } from '../migration/inventory.js'
import { SCRYPT_MAXMEM, SCRYPT_N, SCRYPT_P, SCRYPT_R } from '../auth/password.js'

const password = Buffer.from('synthetic-passphrase-only')
const signal = new AbortController().signal
// Build the schema using the real migrations, then give each disk fixture its
// own copy. The cases below test migration packages, not repeated durable DDL
// commits, which are particularly expensive on Windows runners.
const emptyDatabases = new Map<number, Buffer>()
function migratedDatabaseBytes(version: number): Buffer {
  const cached = emptyDatabases.get(version)
  if (cached) return cached
  const db = new Database(':memory:')
  try {
    db.pragma('foreign_keys = ON')
    applyMigrations(db, version)
    const bytes = db.serialize()
    emptyDatabases.set(version, bytes)
    return bytes
  } finally { db.close() }
}

const temp: string[] = []
async function removeFixtures(roots: string[]) {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
}
afterEach(() => removeFixtures(temp))

async function fixture(roots = temp, paired = true, version = SCHEMA_VERSION, managed = false,
  beforeSeed?: (root: string) => Promise<void>) {
  const created = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-migration-test-'))
  const root = managed || beforeSeed ? await realpath(created) : created
  roots.push(root)
  await beforeSeed?.(root)
  const managedRoots = managed ? resolveManagedStorage({ NUVYN_STORAGE_LAYOUT: 'managed' }, root) : undefined
  const source = { vault: managedRoots?.vault ?? path.join(root, 'vault'), data: managedRoots?.data ?? path.join(root, 'data'),
    masterKeyEnv: {}, offlineConfirmed: true }
  const workspace = path.join(root, 'staging')
  const outputDir = path.join(root, 'output')
  const output = path.join(outputDir, 'instance.nuvyn')
  const filename = path.join(source.data, 'nuvyn.db')
  await Promise.all([source.vault, source.data, workspace, outputDir].map(dir => mkdir(dir, { mode: 0o700, recursive: managed })))
  await Promise.all(['inbox', 'archive', 'diary', 'literature'].map(dir => mkdir(path.join(source.vault, dir))))
  await writeFile(filename, migratedDatabaseBytes(version), { flag: 'wx', mode: 0o600 })
  if (paired) {
    const ownership = await acquireInstanceWriterOwnership(source.vault, source.data)
    const db = new Database(filename)
    try { await enrollStoragePairing(db, source.vault, source.data, 'new-instance') }
    finally { db.close(); await ownership.release() }
  }
  return { root, source, workspace, output, filename }
}
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

function git(vault: string, ...args: string[]): string {
  return execFileSync('git', ['-C', vault, '-c', 'user.name=Migration Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=.git/empty-hooks', '-c', 'gc.auto=0', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

async function populate(f: Awaited<ReturnType<typeof fixture>>, mode: 'standard' | 'protected') {
  const master = Buffer.alloc(32, 1)
  const dek = Buffer.alloc(32, 2)
  const diaryId = 'fixture-vault-id'
  const note = '# Fixture\n\n[[sample]]'
  const notePath = path.join(f.source.vault, 'inbox/sample.md')
  await writeFile(notePath, note)
  await mkdir(path.join(f.source.vault, 'literature/hidden-empty'))
  const dirStat = await lstat(path.join(f.source.vault, 'literature/hidden-empty'), { bigint: true })

  const asset = Buffer.from('fixture image bytes')
  const assetName = randomUUID()
  const trashId = randomUUID()
  const trashResource = randomUUID()
  const sourcePath = `attachments/images/${trashResource}.png`
  const trashFile = path.join(f.source.vault, '.nuvyn/attachment-trash', trashId + '.png')
  await mkdir(path.dirname(trashFile), { recursive: true })
  const historyVaultId = randomUUID()
  await writeFile(path.join(f.source.vault, '.nuvyn/vault-id'), JSON.stringify({ version: 1, id: historyVaultId }))
  await writeFile(trashFile, asset)
  const trashStat = await lstat(trashFile, { bigint: true })
  await mkdir(path.join(f.source.data, 'assets'))
  await writeFile(path.join(f.source.data, 'assets', assetName), asset)
  await mkdir(path.join(f.source.data, 'cache/tts'), { recursive: true })
  await writeFile(path.join(f.source.data, 'cache/tts', 'ignored.mp3'), 'generated cache')
  await writeFile(path.join(f.source.data, '.nuvyn-master-key'), master.toString('base64') + '\n', { mode: 0o600 })
  const diaryAttachment = randomUUID()
  const ctx = { owner: 1, date: '2026-07-01', id: diaryAttachment }
  const diaryCrypto = diaryAttachmentCrypto(dek, diaryId, () => {})
  const life = diaryLifeCrypto(dek, diaryId, () => {})
  const encrypted = diaryCrypto.encryptFile(Buffer.from('fixture diary attachment'), ctx)
  await mkdir(path.join(f.source.data, 'diary-attachments'))
  await writeFile(path.join(f.source.data, 'diary-attachments', diaryAttachment), encrypted)

  const db = new Database(f.filename)
  try {
    db.pragma('foreign_keys = ON')
    db.transaction(() => {
      db.exec(`
        INSERT INTO users(id,username,username_normalized,password_hash,created_at,updated_at) VALUES(1,'owner','owner','fixture-hash',1,1);
        INSERT INTO auth_instance VALUES(1,1,1,1);
        INSERT INTO auth_sessions(id,user_id,token_hash,created_at,expires_at,last_seen_at) VALUES(9,1,'fixture-session-hash',1,90000,1);
        INSERT INTO documents(id,path,title,created_at,updated_at) VALUES('doc','inbox/sample','Fixture',1,1);
        INSERT INTO tags(id,name,normalized_name) VALUES(3,'fixture','fixture');
        INSERT INTO document_tags(document_id,tag_id) VALUES('doc',3);
        INSERT INTO hidden_note_documents VALUES('doc');
        INSERT INTO ledger_settings(singleton_id,base_currency,timezone,created_at,updated_at) VALUES(1,'CNY','Asia/Shanghai',1,1);
        INSERT INTO ledger_accounts(id,name,type,nature,opening_balance_minor,opening_date,currency,created_at,updated_at)
          VALUES('account','Cash','cash','asset',9007199254740992,'2026-07-01','CNY',1,1);
        INSERT INTO ledger_categories(id,kind,name,normalized_name,created_at,updated_at) VALUES('meal','expense','Meal','meal',1,1);
        INSERT INTO ledger_transactions(id,type,amount_minor,account_id,category_id,occurred_at,payee,deleted_at,version,created_at,updated_at)
          VALUES('tx','expense',12345,'account','meal',1,'fixture meal',2,2,1,2);
        INSERT INTO ledger_transaction_deletion_batches VALUES('batch','tx',2,1);
        INSERT INTO ledger_transaction_deletion_members VALUES('tx','batch',2);
        INSERT INTO board_materials(id,name,kind,content,created_at,updated_at) VALUES('m','Symbol','svg','<svg/>',1,1);
      `)
      db.prepare('INSERT INTO hidden_note_directories VALUES (?, ?, ?)').run(String(dirStat.dev), String(dirStat.ino), String(dirStat.birthtimeNs))
      db.prepare('INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?)').run(assetName, 'image/png', asset.length, sha(asset), assetName, 1)
      const board = new SqliteBoardRepository(db)
      board.createBoardWithScene('fixture-board', 'Fixture Board', 1, null, createCanonicalEmptyBoardScene())
      db.prepare('INSERT INTO attachment_trash(id,vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime,recycled_at,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(trashId, sha(path.resolve(f.source.vault)), sourcePath, trashResource, 'image/png', asset.length, sha(asset),
          String(trashStat.dev), String(trashStat.ino), String(trashStat.mtimeNs), 1, 'trashed')
      db.prepare("INSERT INTO ai_profiles(id,name,provider,encrypted_api_key,created_at,updated_at) VALUES('p','Fixture','openai',?,1,1)")
        .run(encryptApiKey('fixture-ai-credential', master))
      db.prepare('INSERT INTO diary_days(owner_user_id,date,encrypted_fields,created_at,updated_at,version) VALUES(1,?,?,1,1,1)').run(ctx.date, life.encrypt({ entries: ['fixture text'] }, 'day-' + ctx.date))
      db.prepare("INSERT INTO diary_events(owner_user_id,id,start_date,end_date,recurrence,encrypted_fields,created_at,updated_at,version) VALUES(1,'event',?,?,'none',?,1,1,1)").run(ctx.date, ctx.date, life.encrypt({ title: 'event' }, 'event'))
      db.prepare("INSERT INTO diary_tasks(owner_user_id,id,due_date,encrypted_fields,created_at,updated_at,version) VALUES(1,'todo',?,?,1,1,1)").run(ctx.date, life.encrypt({ title: 'todo' }, 'todo'))
      db.prepare("INSERT INTO diary_day_attachments(id,owner_user_id,day_date,encrypted_metadata,status,display_order,created_at) VALUES(?,1,?,?,'attached',0,1)")
        .run(diaryAttachment, ctx.date, diaryCrypto.encryptMetadata({ name: 'fixture.bin' }, ctx))
      if (mode === 'standard') {
        const wrap = wrapDiaryDekWithMasterKey(master, dek, diaryId)
        db.prepare(`INSERT INTO diary_access_config(id,format_version,access_mode,server_wrap_algorithm,server_wrap_version,server_wrap_nonce,server_wrapped_dek,server_wrap_tag,vault_id,created_at,updated_at)
          VALUES(1,1,'standard','aes-256-gcm',1,?,?,?,?,1,1)`).run(wrap.nonce, wrap.wrappedDek, wrap.tag, diaryId)
      } else {
        const wrap = wrapDiaryDek(Buffer.alloc(32, 4), dek, diaryId)
        db.prepare(`INSERT INTO diary_access_config(id,format_version,access_mode,kdf_algorithm,kdf_version,kdf_n,kdf_r,kdf_p,kdf_maxmem,
          salt,wrap_algorithm,wrap_version,wrap_nonce,wrapped_dek,wrap_tag,vault_id,created_at,updated_at)
          VALUES(1,1,'protected','scrypt',1,?,?,?,?,?,'aes-256-gcm',1,?,?,?,?,1,1)`)
          .run(SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_MAXMEM, Buffer.alloc(16, 3), wrap.nonce, wrap.wrappedDek, wrap.tag, diaryId)
      }
    })()
  } finally {
    db.close()
  }
  return { note, diaryAttachment, encrypted, trashId, historyVaultId }
}

function allAuthoritativeRows(filename: string) {
  const db = new Database(filename, { readonly: true })
  try {
    const tables = storageTablesAtVersion(db.prepare('SELECT version FROM schema_version').pluck().get() as number)
    return Object.fromEntries(storageTables.authoritative.filter(table => tables.includes(table)).map(table => {
      const rows = db.prepare(`SELECT * FROM ${table}`).safeIntegers().all()
      return [table, rows.map(row => JSON.stringify(row, (_key, value) => typeof value === 'bigint' ? value.toString() : value)).sort()]
    }))
  } finally { db.close() }
}

describe('Instance Migration Phase 1A', () => {
  it('round-trips linked attachment generations without adopting a same-path replacement', async () => {
    const f = await fixture()
    const {statPublicVaultAttachment, registerVaultAttachmentIdentity, readPublicVaultAttachment} = await import('../attachments/vaultAttachmentIdentity.js')
    const projectId = randomUUID(), sharedProject = randomUUID()
    const file = 'inbox/travel.pdf'
    const replacement = 'inbox/replaced.pdf'
    const db = new Database(f.filename)
    const now = Date.UTC(2026,11,23,12)
    let savedId = '', staleId = '', activeLedger = '', recycledLedger = ''
    let exchangeBefore: ReturnType<typeof createLedgerExchangeSnapshot> | undefined
    try {
      await ensureRepo(f.source.vault)
      db.prepare('INSERT INTO projects (id,name,description,pinned,created_at,updated_at) VALUES (?, ?, ?, 1, 1, 1)').run(projectId, 'Documents','')
      for (const relative of [file, replacement]) {
        const bytes = Buffer.from('%PDF-1.4\n% original ' + relative + '\n%%EOF\n')
        await writeFile(path.join(f.source.vault, relative), bytes)
        const stat = (await statPublicVaultAttachment(db, f.source.vault, relative))!
        const stored = registerVaultAttachmentIdentity(db,f.source.vault,relative,stat,sha(bytes))
        db.prepare("INSERT INTO project_references VALUES (?, 'attachment-file', ?, 1)").run(projectId, stored.id)
        if (relative === file) savedId = stored.id
        else staleId = stored.id
      }
      await writeFile(path.join(f.source.vault,replacement),'%PDF-1.4\n% different bytes\n%%EOF')
      db.prepare("INSERT INTO projects (id,name,description,pinned,created_at,updated_at,status) VALUES (?, ?, ?, 1, 1, 1, 'closed')").run(sharedProject,'Shared documents','')
      db.prepare("INSERT INTO project_references VALUES (?, 'attachment-file', ?, 1)").run(sharedProject,savedId)
      const ledger = createLedgerService(db,undefined,{now:()=>now})
      ledger.createSettings({baseCurrency:'CNY',timezone:'Asia/Shanghai'},'closure-ledger-settings')
      const account = (name:string,liability:boolean) => JSON.parse(ledger.createAccount(parseAccountCreateRequest({
        name,type:liability?'loan':'bank',nature:liability?'liability':'asset',
        openingBalanceMinor:liability?200000:500000,openingDate:'2026-01-01',currency:'CNY',note:'',
      }),name).responseBodyJson)
      const bank=account('Closure bank',false), loan=account('Closure loan',true)
      const repayment=(key:string)=>JSON.parse(ledger.createTransaction(parseTransactionCreateRequest({
        type:'transfer',transferKind:'repayment',amountMinor:5000,feeMinor:300,fromAccountId:bank.id,toAccountId:loan.id,
        occurredAt:now-1000,payee:key,note:'',
      }),key).responseBodyJson)
      const active=repayment('closure-active'),recycled=repayment('closure-recycled')
      activeLedger=active.id;recycledLedger=recycled.id
      for(const project of [projectId,sharedProject]) for(const target of [activeLedger,recycledLedger]) {
        db.prepare("INSERT INTO project_references VALUES (?, 'ledger', ?, 1)").run(project,target)
      }
      ledger.deleteTransaction(recycled.id,{expectedVersion:recycled.version})
      exchangeBefore = createLedgerExchangeSnapshot(db, { now: () => now })
    } finally { db.close() }
    await exportPackage({...f,password,signal})
    const restored = await stageRestorePackage(f.output,f.workspace,password,signal,{})
    const vault = path.join(restored.directory,'vault')
    const copy = new Database(path.join(restored.directory,'data','nuvyn.db'))
    try {
      const active = copy.prepare('SELECT * FROM vault_attachment_identities WHERE id=?').get(savedId) as import('../attachments/vaultAttachmentIdentity.js').VaultAttachmentIdentity
      expect(active.available).toBe(1)
      expect(active.vault_key).toBe(attachmentVaultKey(vault))
      expect((await readPublicVaultAttachment(copy,vault,file,active))?.sha256).toBe(active.sha256)
      expect(copy.prepare('SELECT available FROM vault_attachment_identities WHERE id=?').pluck().get(staleId)).toBe(0)
      expect(copy.prepare('SELECT count(*) FROM project_references WHERE project_id=?').pluck().get(projectId)).toBe(4)
      expect(copy.prepare('SELECT count(*) FROM project_references WHERE project_id=?').pluck().get(sharedProject)).toBe(3)
      expect(copy.prepare('SELECT status FROM projects WHERE id=?').pluck().get(sharedProject)).toBe('closed')
      expect(readLedgerTransactionSummaries(copy,[activeLedger,recycledLedger])).toMatchObject([{id:activeLedger,amountMinor:5300}])
      expect(exchangeBefore).toBeDefined()
      expect(createLedgerExchangeSnapshot(copy, { now: () => now })).toEqual(exchangeBefore)
      const restoredLedger=createLedgerService(copy,undefined,{now:()=>now})
      const recycled=restoredLedger.listTransactionRecycleBin({legacy:false,limit:20,offset:0}).entries.find(row=>row.transaction.id===recycledLedger)!
      expect(recycled).toBeTruthy()
      restoredLedger.restoreDeletedTransaction(recycledLedger,{batchId:recycled.batchId,expectedVersion:recycled.transaction.version})
      expect(readLedgerTransactionSummaries(copy,[activeLedger,recycledLedger]).map(row=>row.id).sort()).toEqual([activeLedger,recycledLedger].sort())
      expect(checkDatabase(copy)).toBe(SCHEMA_VERSION)
    } finally {copy.close()}
  }, 30_000)

  it('round-trips recycled Bundle images through an encrypted instance package without losing ownership', async () => {
    const f = await fixture(temp, true, SCHEMA_VERSION, false, async root => {
      if (process.platform === 'win32') await verifyWindowsResetDirectory(root, true)
    })
    await ensureRepo(f.source.vault)
    const folder = 'inbox/project'
    const relative = folder + '/assets/old.svg'
    const note = folder + '/guide.md'
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/></svg>')
    const bundle = await buildFolderBundle({
      sourceFolder: folder, directories: [folder, folder + '/assets'],
      documents: [{ path: note, raw: '![Original](./assets/old.svg)' }],
      resources: [{ path: relative, kind: 'image' }], notePaths: [note.slice(0, -3)], excludedFiles: [],
    }, { notePaths: [], read: async () => ({ content: svg, verify: async () => true }),
      board: async () => { throw Error('Unexpected board') } }, signal)
    let trashId: string
    let owned: unknown
    let bytes: Buffer
    const db = new Database(f.filename)
    try {
      db.exec(`INSERT INTO users(id,username,username_normalized,password_hash,created_at,updated_at) VALUES(1,'owner','owner','fixture',1,1);
        INSERT INTO auth_instance VALUES(1,1,1,1)`)
      db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(INSTANCE_GENERATION_SETTING, randomUUID())
      const plan = await planNoteBundle(f.source.vault, db, 'inbox', 'keep-both', bundle.zip, randomUUID(), [], signal)
      await executeNoteBundle(f.source.vault, db, plan, 'bundle-trash-storage', 1, Date.now() + 45_000)
      owned = db.prepare('SELECT * FROM note_bundle_entries WHERE path=?').get(relative)
      bytes = await readFile(path.join(f.source.vault, relative))
      await writeFile(path.join(f.source.vault, note), '# Replaced')
      const { AttachmentReferenceIndex } = await import('../attachments/references.js')
      const index = new AttachmentReferenceIndex(db, { root: () => f.source.vault })
      await index.refresh()
      const bin = new AttachmentTrash(db, f.source.vault)
      vi.stubEnv('NODE_ENV', 'development')
      try {
        const preview = await bin.preview(await index.preview({ kind: 'vault-file', path: relative }), 1, true)
        expect(preview.quarantineAllowed, JSON.stringify(preview)).toBe(true)
        trashId = (await bin.quarantine(preview.quarantineToken!, 1, async () => {})).id
      } finally { vi.unstubAllEnvs() }
      expect(db.prepare('SELECT 1 FROM note_bundle_entries WHERE path=?').get(relative)).toBeUndefined()
      expect(migrationEligibility(await scanDataIntegrity({ db, ...f.source, signal })).blockers).toEqual([])
    } finally { db.close() }
    await exportPackage({ ...f, password, signal })
    const restored = await stageRestorePackage(f.output, f.workspace, password, signal, {})
    expect(restored).toMatchObject({ result: 'restore-staged', recycledImages: 1 })
    const vault = path.join(restored.directory, 'vault')
    const data = path.join(restored.directory, 'data')
    const restoredDb = new Database(path.join(data, 'nuvyn.db'))
    try {
      const bin = new AttachmentTrash(restoredDb, vault)
      expect(await bin.read(relative)).toEqual(bytes!)
      vi.stubEnv('NODE_ENV', 'development')
      try { await bin.restore(trashId!) } finally { vi.unstubAllEnvs() }
      expect(restoredDb.prepare('SELECT * FROM note_bundle_entries WHERE path=?').get(relative)).toEqual(owned)
      expect(await readFile(path.join(vault, relative))).toEqual(bytes!)
      expect(migrationEligibility(await scanDataIntegrity({ db: restoredDb, vault, data, signal })).blockers).toEqual([])
    } finally { restoredDb.close() }
  }, 30_000)

  it('round-trips a real folder import with 15 SVGs, verifies durable bytes and safely recovers legacy references', async () => {
    const f = await fixture(temp, true, SCHEMA_VERSION, false, async root => {
      // Windows only provisions a fresh empty root. Vault and Data inherit
      // its verified ACL when the fixture subsequently creates them.
      if (process.platform === 'win32') await verifyWindowsResetDirectory(root, true)
    })
    const checkout = f.root
    await ensureRepo(f.source.vault)
    const author = path.join(f.root, 'bundle-author')
    const project = 'archive/example/project'
    const names = Array.from({ length: 15 }, (_, i) => 'picture-' + i + '.svg')
    await mkdir(path.join(author, project, 'assets'), { recursive: true })
    await Promise.all(names.map((name, i) => writeFile(path.join(author, project, 'assets', name),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="${i + 1}" cy="12" r="1"/></svg>`)))
    await writeFile(path.join(author, project, 'guide.md'), names.slice(0, 14).map(name => `![Example](./assets/${name})`).join('\n\n'))
    const db = new Database(f.filename)
    let originalBundle: Uint8Array
    try {
      db.exec(`INSERT INTO users(id,username,username_normalized,password_hash,created_at,updated_at) VALUES(1,'owner','owner','fixture',1,1);
        INSERT INTO auth_instance VALUES(1,1,1,1)`)
      db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(INSTANCE_GENERATION_SETTING, randomUUID())
      const { inventory } = await inspectFolderBundle(author, db, project, signal)
      const archive = await buildFolderBundle(inventory, {
        notePaths: inventory.notePaths,
        async read({ kind, path: relative }) {
          const result = await readMarkdownResource(kind, relative, signal, author, async () => null, { exactBytes: true })
          return { content: result.content, verify: async () => true }
        },
        async board() { throw Error('unexpected board') },
      }, signal)
      await mkdir(path.join(f.source.vault, 'archive/example'))
      originalBundle = archive.zip
      const plan = await planNoteBundle(f.source.vault, db, 'archive/example', 'keep-both', archive.zip, randomUUID(), [], signal)
      await executeNoteBundle(f.source.vault, db, plan, 'bundle-storage', 1, Date.now() + 45_000)
      const registered = readBundleEntries(db, SCHEMA_VERSION)
      expect(registered.filter(x => x.kind === 'project-image')).toHaveLength(15)
      expect((await collectLegacyBundleReferences(db, f.source.vault, registered, signal)).resources.size).toBe(0)
      const syntheticLegacy = await collectLegacyBundleReferences(db, f.source.vault, [], signal)
      expect([...syntheticLegacy.resources.keys()].sort()).toEqual(names.slice(0, 14).map(name => project + '/assets/' + name).sort())
      const integrity = await scanDataIntegrity({ db, ...f.source, signal })
      expect(migrationEligibility(integrity).blockers).toEqual([])
      expect(migrationEligibility(integrity).completeExportAvailable).toBe(true)
    } finally { db.close() }
    const local = { checkout, vault: await realpath(f.source.vault), data: await realpath(f.source.data) }
    const unrelated = path.join(f.source.vault, project, 'assets', 'unknown.svg')
    await writeFile(unrelated, '<svg xmlns="http://www.w3.org/2000/svg"/>')
    await expect(planInPlaceReset(local, signal)).rejects.toMatchObject({
      code: 'reset-storage-unrecognized-entry', count: 1, paths: [{ store: 'vault', path: project + '/assets/unknown.svg' }],
    })
    await rm(unrelated)
    if (process.platform !== 'win32') {
      await symlink('picture-0.svg', unrelated)
      await expect(planInPlaceReset(local, signal)).rejects.toThrow('unsupported-file-type')
      await rm(unrelated)
    }
    const sealed = await planInPlaceReset(local, signal)
    expect(sealed.vault.entries.filter(entry => entry.name.endsWith('.svg'))).toHaveLength(15)
    // The unused registered SVG can move into Trash without making a
    // legitimate Reset inventory look corrupt or unowned.
    const recycleDb = new Database(f.filename)
    vi.stubEnv('NODE_ENV', 'development')
    try {
      const relative = project + '/assets/' + names[14]!
      const { AttachmentReferenceIndex } = await import('../attachments/references.js')
      const index = new AttachmentReferenceIndex(recycleDb, { root: () => local.vault })
      await index.refresh()
      const bin = new AttachmentTrash(recycleDb, local.vault)
      const preview = await bin.preview(await index.preview({ kind: 'vault-file', path: relative }), 1, true)
      expect(preview.quarantineAllowed).toBe(true)
      const item = await bin.quarantine(preview.quarantineToken!, 1, async () => {})
      const reset = await planInPlaceReset(local, signal)
      expect(reset.vault.entries.some(entry => entry.name === relative)).toBe(false)
      expect(reset.vault.entries.some(entry => entry.name === '.nuvyn/attachment-trash/' + item.id + '.svg')).toBe(true)
      await bin.restore(item.id)
      expect(readBundleEntries(recycleDb, SCHEMA_VERSION).filter(entry => entry.kind === 'project-image')).toHaveLength(15)
    } finally { recycleDb.close(); vi.unstubAllEnvs() }

    const historical = new Database(f.filename)
    const entries = historical.prepare('SELECT * FROM note_bundle_entries').all() as Record<string, unknown>[]
    const guide = path.join(local.vault, project, 'guide.md')
    const raw = await readFile(guide, 'utf8')
    try {
      historical.exec('DELETE FROM note_bundle_entries')
      // The boot reconciliation records only proved files, without requiring
      // the Owner to re-import or recover an unrelated unreferenced file.
      historical.prepare('INSERT INTO note_bundle_entries VALUES (?, ?, ?, ?, ?)')
        .run('../not-owned.svg', randomUUID(), 'project-image', 0, sha(''))
      expect(await reconcileLegacyBundleOwnership(historical, local.vault, signal)).toBe(0)
      expect((await scanDataIntegrity({ db: historical, ...f.source, signal })).issues)
        .toContainEqual(expect.objectContaining({ code: 'note-bundle-registration-invalid' }))
      historical.prepare('DELETE FROM note_bundle_entries WHERE path = ?').run('../not-owned.svg')
      expect(await reconcileLegacyBundleOwnership(historical, local.vault, signal)).toBe(14)
      expect(await reconcileLegacyBundleOwnership(historical, local.vault, signal)).toBe(0)
      const backfilled = readBundleEntries(historical, SCHEMA_VERSION)
      expect(backfilled).toHaveLength(14)
      for (const entry of backfilled) {
        expect(entry).toMatchObject({ kind: 'project-image', sha256: sha(await readFile(path.join(local.vault, entry.name))) })
      }
      // A legitimate but unreferenced old file has no verifiable per-entry
      // evidence. Neither the project scope nor its extension is sufficient.
      await expect(planInPlaceReset(local, signal)).rejects.toMatchObject({
        code: 'reset-storage-unrecognized-entry', count: 1,
        paths: [{ store: 'vault', path: project + '/assets/' + names[14] }],
      })
      await writeFile(guide, raw + '\n\n![Example](./assets/' + names[14]!.toUpperCase() + ')\n')
      expect(await reconcileLegacyBundleOwnership(historical, local.vault, signal)).toBe(0)
      await writeFile(guide, raw + '\n\n![Example](./assets/' + names[14] + ')\n')
      if (process.platform !== 'win32') {
        const candidate = path.join(local.vault, project, 'assets', names[14]!)
        const original = path.join(checkout, 'original.svg')
        await rename(candidate, original)
        try {
          await symlink(original, candidate)
          expect(await reconcileLegacyBundleOwnership(historical, local.vault, signal)).toBe(0)
          expect(readBundleEntries(historical, SCHEMA_VERSION)).toHaveLength(14)
        } finally {
          await rm(candidate, { force: true })
          await rename(original, candidate)
        }
      }
      expect(await reconcileLegacyBundleOwnership(historical, local.vault, signal)).toBe(1)
      expect(await reconcileLegacyBundleOwnership(historical, local.vault, signal)).toBe(0)
      await writeFile(guide, raw)
      expect((await planInPlaceReset(local, signal)).vault.entries.filter(entry => entry.name.endsWith('.svg'))).toHaveLength(15)
    } finally {
      await writeFile(guide, raw)
      const insert = historical.prepare('INSERT INTO note_bundle_entries VALUES (@path, @import_id, @kind, @byte_size, @sha256)')
      historical.transaction(() => {
        historical.exec('DELETE FROM note_bundle_entries')
        for (const row of entries) insert.run(row)
      })()
      historical.close()
    }

    const manifest = await exportPackage({ ...f, password, signal })
    const checked = await verifyPackage(f.output, f.workspace, password, signal)
    expect(checked).toEqual(manifest)
    const staged = await stageRestorePackage(f.output, f.workspace, password, signal, {})
    expect(staged.result).toBe('restore-staged')
    const stagedVault = path.join(staged.directory, 'vault')
    try {
      for (const name of names) {
        const relative = project + '/assets/' + name
        const contents = await readFile(path.join(stagedVault, relative))
        expect(contents).toEqual(await readFile(path.join(f.source.vault, relative)))
        expect(checked.entries).toContainEqual({ kind: 'file', name: 'vault/' + relative, size: contents.length, sha256: sha(contents) })
        const rendered = await readMarkdownResource('image', relative, signal, stagedVault, async () => null)
        expect(rendered.kind === 'image' && rendered.contentType).toBe('image/svg+xml')
      }
      // The genuine import registry remains the authority when a Note loses
      // its origin. Conversely, a restored export is not proof of ownership
      // for a legacy file whose per-entry record was never written.
      const restored = {
        checkout, vault: await realpath(stagedVault),
        data: await realpath(path.join(staged.directory, 'data')),
      }
      const lost = names.slice(0, 2).map(name => project + '/assets/' + name)
      const db = new Database(path.join(restored.data, 'nuvyn.db'))
      try {
        expect(db.prepare('UPDATE documents SET note_bundle_origin = NULL WHERE path = ?')
          .run(project + '/guide').changes).toBe(1)
        expect(await reconcileLegacyBundleOwnership(db, restored.vault, signal)).toBe(0)
        expect(readBundleEntries(db, SCHEMA_VERSION).filter(entry => entry.kind === 'project-image')).toHaveLength(15)
        expect((await planInPlaceReset(restored, signal)).vault.entries.filter(entry => entry.name.endsWith('.svg'))).toHaveLength(15)

        // Remove only the evidence that a pre-registry import would lack.
        // The saved Note references both, and the archive, staged files, and
        // original importer-generated SHA-256 values still agree exactly.
        const remove = db.prepare('DELETE FROM note_bundle_entries WHERE path = ?')
        for (const relative of lost) expect(remove.run(relative).changes).toBe(1)
        const duplicate = project + '/assets/copied.svg'
        const registeredImage = await readFile(path.join(restored.vault, project, 'assets', names[2]!))
        await writeFile(path.join(restored.vault, duplicate), registeredImage)
        await writeFile(path.join(restored.vault, project, 'guide.md'), raw + '\n\n![Copied](./assets/copied.svg)\n')
        for (let startup = 0; startup < 2; startup++) {
          expect(await reconcileLegacyBundleOwnership(db, restored.vault, signal)).toBe(0)
        }
        expect(readBundleEntries(db, SCHEMA_VERSION).filter(entry => entry.kind === 'project-image')).toHaveLength(13)
        await expect(planInPlaceReset(restored, signal)).rejects.toMatchObject({
          code: 'reset-storage-unrecognized-entry', count: 3,
          paths: [...lost, duplicate].sort().map(relative => ({ store: 'vault', path: relative })),
        })
        expect(await readFile(path.join(restored.vault, duplicate))).toEqual(registeredImage)
      } finally { db.close() }
      const legacyOutput = f.output + '.legacy.nuvyn'
      const legacyWorkspace = path.join(checkout, 'legacy-export')
      await mkdir(legacyWorkspace, { mode: 0o700 })
      await exportPackage({ ...f, source: { ...f.source, ...restored }, workspace: legacyWorkspace,
        output: legacyOutput, password, signal })
      const legacyPackage = await verifyPackage(legacyOutput, legacyWorkspace, password, signal)
      for (const relative of [...lost, project + '/assets/copied.svg']) {
        const bytes = await readFile(path.join(restored.vault, relative))
        expect(legacyPackage.entries).toContainEqual({
          kind: 'file', name: 'vault/' + relative, size: bytes.length, sha256: sha(bytes),
        })
      }

      // Isolated operator repair: independently supply the actual original
      // archive, not an export of the affected instance. Re-run the real
      // import planner to derive the normalized destination bytes, and tie
      // them to the existing project registrations and current saved Note.
      // Do not give startup or reset a new rule for unrecognized files.
      await rm(path.join(restored.vault, project, 'assets/copied.svg'))
      await writeFile(path.join(restored.vault, project, 'guide.md'), raw)
      const evidenceVault = path.join(checkout, 'repair-evidence')
      await mkdir(path.join(evidenceVault, 'archive/example'), { recursive: true, mode: 0o700 })
      const repairedDb = new Database(path.join(restored.data, 'nuvyn.db'))
      try {
        const evidenceDb = new Database(':memory:')
        let evidence
        try {
          applyMigrations(evidenceDb)
          evidence = await planNoteBundle(evidenceVault, evidenceDb, 'archive/example',
            'keep-both', originalBundle!, randomUUID(), [], signal)
        } finally { evidenceDb.close() }
        expect(evidence.preview.projectFolder).toBe(project)
        const entries = [...evidence.results.values()].filter(entry => entry.kinds.has('image'))
        expect(entries).toHaveLength(15)
        const saved = readBundleEntries(repairedDb, SCHEMA_VERSION, project).filter(entry => entry.kind === 'project-image')
        const group = new Set(saved.map(entry => entry.importId))
        expect(group.size).toBe(1)
        const importId = [...group][0]!
        const current = analyzeDirectMarkdownReferences(raw, project + '/guide')
        expect(current.unmapped).toBe(false)
        const pending = []
        for (const entry of entries) {
          const hash = sha(Buffer.from(entry.bytes))
          const bytes = await readFile(path.join(restored.vault, entry.path))
          expect(sha(bytes)).toBe(hash)
          const previous = saved.find(row => row.name === entry.path)
          if (previous) {
            expect(previous).toMatchObject({ sha256: hash, size: bytes.length })
          } else {
            expect(current.references.some(reference => reference.kind === 'image'
              && reference.target === entry.path && reference.rewrite)).toBe(true)
            pending.push({ path: entry.path, size: bytes.length, hash })
          }
        }
        expect(pending.map(entry => entry.path).sort()).toEqual(lost)
        const backup = path.join(checkout, 'before-legacy-registration-repair.db')
        await repairedDb.backup(backup)
        const backupDb = new Database(backup, { readonly: true, fileMustExist: true })
        try {
          expect(backupDb.pragma('quick_check', { simple: true })).toBe('ok')
          expect(readBundleEntries(backupDb, SCHEMA_VERSION, project).filter(entry => entry.kind === 'project-image')).toHaveLength(13)
        } finally { backupDb.close() }
        const insert = repairedDb.prepare(`INSERT INTO note_bundle_entries VALUES (?, ?, 'project-image', ?, ?)
          ON CONFLICT(path) DO NOTHING`)
        const apply = repairedDb.transaction(() => pending.reduce((count, entry) =>
          count + insert.run(entry.path, importId, entry.size, entry.hash).changes, 0))
        expect(apply.immediate()).toBe(2)
        expect(apply.immediate()).toBe(0)
        expect(await readFile(path.join(restored.vault, project, 'guide.md'), 'utf8')).toBe(raw)
        for (const entry of entries) expect(await readFile(path.join(restored.vault, entry.path))).toEqual(Buffer.from(entry.bytes))
        expect(repairedDb.prepare('SELECT note_bundle_origin FROM documents WHERE path = ?')
          .pluck().get(project + '/guide')).toBeNull()
        expect((await scanDataIntegrity({ db: repairedDb, ...restored, signal })).issues
          .filter(issue => issue.code.startsWith('note-bundle-entry-'))).toEqual([])
      } finally { repairedDb.close() }
      expect((await planInPlaceReset(restored, signal)).vault.entries.filter(entry => entry.name.endsWith('.svg'))).toHaveLength(15)
    } finally { await rm(path.dirname(staged.directory), { recursive: true, force: true }) }

    const broken = path.join(f.source.vault, project, 'assets', names[0]!)
    const original = await readFile(broken)
    const beforeReplacement = await planInPlaceReset(local, signal)
    await writeFile(broken, '<svg xmlns="http://www.w3.org/2000/svg"><circle r="9"/></svg>')
    await expect(validateResetRemainder(beforeReplacement.vault, (name, kind) => retainResetPath('vault', name, kind), signal)).rejects.toThrow()
    const reopened = new Database(f.filename)
    try {
      expect((await scanDataIntegrity({ db: reopened, ...f.source, signal })).issues)
        .toContainEqual(expect.objectContaining({ code: 'note-bundle-entry-mismatched' }))
      await expect(inspectFolderBundle(f.source.vault, reopened, project, signal)).rejects.toMatchObject({ code: 'resource-changed' })
      await rm(broken)
      expect((await scanDataIntegrity({ db: reopened, ...f.source, signal })).issues)
        .toContainEqual(expect.objectContaining({ code: 'note-bundle-entry-missing' }))
    } finally { reopened.close() }
    await expect(exportPackage({ ...f, output: f.output + '.invalid.nuvyn', password, signal })).rejects.toThrow('migration-integrity-blocked')
    await expect(planInPlaceReset(local, signal)).rejects.toMatchObject({ code: 'reset-note-bundle-entry-missing' })

    const control = path.join(local.data, RESET_CONTROL_DIR)
    await mkdir(control, { recursive: true, mode: 0o700 })
    if (process.platform === 'win32') await verifyWindowsResetDirectory(control, true)
    // The sealed plan of an actual reset is produced after the final bytes
    // have settled. Restore known bytes and recapture their physical identity.
    await writeFile(broken, original)
    const projectId = randomUUID()
    const oldProjectDb = new Database(f.filename)
    try {
      const noteId = oldProjectDb.prepare('SELECT id FROM documents WHERE path=?').pluck().get(project + '/guide')
      expect(noteId).toMatch(/^[0-9a-f-]{36}$/)
      oldProjectDb.prepare("INSERT INTO projects (id,name,description,pinned,created_at,updated_at) VALUES (?, 'Reset project', '', 1, 1, 1)").run(projectId)
      oldProjectDb.prepare("INSERT INTO project_references VALUES (?, 'note', ?, 1)").run(projectId, noteId)
      oldProjectDb.prepare('INSERT INTO note_recent_access VALUES (?, 100)').run(noteId)
      if (!createLedgerRepository(oldProjectDb).getSettings()) {
        createLedgerService(oldProjectDb, createLedgerRepository(oldProjectDb))
          .createSettings({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }, 'reset-budget-settings')
      }
      oldProjectDb.prepare("INSERT INTO ledger_budget_amounts (cycle_start, kind, amount_minor) VALUES ('2026-12-01', 'default', 300000)").run()
      oldProjectDb.prepare("INSERT INTO ledger_budget_cycle_config (ledger_id, start_day) VALUES (1, 15)").run()
      expect(checkDatabase(oldProjectDb)).toBe(SCHEMA_VERSION)
    } finally { oldProjectDb.close() }
    const final = await planInPlaceReset(local, signal)
    const journal = (await openResetJournal(control, true))!
    try { journal.begin(randomUUID(), JSON.stringify(final)) }
    finally { journal.close() }
    const lease = await acquireInstanceWriterOwnership(local.vault, local.data)
    try {
      await expect(recoverInPlaceReset({ control, ...local, tokenFor: () => 'isolated-reset-capability-at-least-32', sync: async () => {} }, signal))
        .resolves.toMatchObject({ phase: 'completed' })
      await expect(readFile(broken)).rejects.toMatchObject({ code: 'ENOENT' })
      const fresh = new Database(f.filename, { fileMustExist: true })
      try {
        expect(checkDatabase(fresh)).toBe(SCHEMA_VERSION)
        expect(fresh.prepare('SELECT * FROM projects').all()).toEqual([])
        expect(fresh.prepare('SELECT * FROM project_references').all()).toEqual([])
        expect(fresh.prepare('SELECT * FROM note_recent_access').all()).toEqual([])
        expect(fresh.prepare('SELECT * FROM ledger_budget_amounts').all()).toEqual([])
        expect(fresh.prepare('SELECT * FROM ledger_budget_cycle_config').all()).toEqual([])
      } finally { fresh.close() }
    } finally { await lease.release() }
  }, 90_000)

  it('round-trips built-in account icon overrides and archived icon resources without changing identities', async () => {
    const f = await fixture()
    const icon = 'custom_builtin_gold'
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'
    const db = new Database(f.filename)
    let saved: ReturnType<ReturnType<typeof createLedgerService>['getSettings']>
    let before: ReturnType<ReturnType<typeof createLedgerService>['listAccounts']>
    try {
      const ledger = createLedgerService(db, createLedgerRepository(db))
      ledger.createSettings({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }, 'fixture-settings')
      // Simulate a retained retired preset after the v75 one-time upgrade.
      db.prepare('UPDATE ledger_settings SET account_icon_available_json = ?, account_icon_archived_json = ?')
        .run(JSON.stringify([...ledger.getSettings().accountIcons!.availableIcons, icon]), JSON.stringify(['custom_builtin_etc']))
      ledger.createAccount(parseAccountCreateRequest({
        name: 'Migration account', type: 'bank', nature: 'asset', openingBalanceMinor: 0,
        openingDate: '2026-01-01', currency: 'CNY', icon,
      }), 'fixture-account')
      const { accountIcons, version } = ledger.getSettings()
      saved = ledger.patchSettings({ expectedVersion: version, accountIcons: {
        ...accountIcons, archivedIcons: ['custom_builtin_etc', 'custom_archived_fixture'], customIcons: { [icon]: svg, custom_archived_fixture: svg },
      } })
      before = ledger.listAccounts(true)
      const report = await scanDataIntegrity({ db, ...f.source, signal })
      expect(migrationEligibility(report).completeExportAvailable).toBe(true)
    } finally { db.close() }

    const manifest = await exportPackage({ ...f, password, signal })
    expect(await verifyPackage(f.output, f.workspace, password, signal)).toEqual(manifest)
    const restored = await stageRestorePackage(f.output, f.workspace, password, signal, {})
    const restoredDb = new Database(path.join(restored.directory, 'data', 'nuvyn.db'))
    try {
      const ledger = createLedgerService(restoredDb, createLedgerRepository(restoredDb))
      expect(ledger.getSettings()).toEqual(saved)
      expect(ledger.listAccounts(true)).toEqual(before)
    } finally { restoredDb.close() }
  })

  it('exports a verified package without including original-path reset coordination', async () => {
    const f = await fixture()
    const control = path.join(f.source.data, '.nuvyn', 'instance-reset')
    await mkdir(control, { recursive: true, mode: 0o700 })
    await writeFile(path.join(control, 'handoff.key'), 'synthetic control bytes')
    const manifest = await exportPackage({ ...f, password, signal })
    expect(manifest.entries.some(entry => entry.name.includes('instance-reset'))).toBe(false)
    expect(await verifyPackage(f.output, f.workspace, password, signal)).toEqual(manifest)
    await mkdir(control + '-unknown')
    await expect(captureSnapshot(f.source, f.workspace, signal)).rejects.toThrow('unclassified-data-path')
  })

  it('captures the effective Managed mount key for encrypted Diary and AI and seals that key in reset source proofs', async () => {
    const f = await fixture(temp, true, SCHEMA_VERSION, true)
    await populate(f, 'standard')
    const env = { NUVYN_STORAGE_LAYOUT: 'managed' }
    const files = instanceMasterKeyFiles(env, f.root)
    await rename(files.primary, files.historical!)
    const source = { ...f.source, ...servingMasterKeySource(f.source, env, f.root) }
    expect(servingMasterKeySource({ ...f.source, vault: path.join(f.root, 'unrelated') }, env, f.root)
      .historicalMasterKeyFile).toBeUndefined()
    const db = new Database(f.filename)
    const writer = await acquireInstanceWriterOwnership(source.vault, source.data)
    let proof: string | undefined
    let backupKeyFingerprint: string | undefined
    try {
      const runtimeKey = resolveExistingMasterKey(env, files)!
      try { expect(() => assertStoredMasterKeyCompatibility(db, runtimeKey)).not.toThrow() }
      finally { runtimeKey.fill(0) }
      const report = await scanDataIntegrity({ db, ...source, signal })
      expect(report.issues.map(issue => issue.code)).not.toContain('master-key-unavailable-or-mismatched')
      backupKeyFingerprint = sha(Buffer.alloc(32, 1))
      proof = await captureResetSourceProof(source, db, signal, backupKeyFingerprint)
      const captured = await snapshot.captureLiveSnapshot(source, db, f.workspace, signal, () => {}, () => {})
      expect(captured.manifest.entries).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'data/.nuvyn-master-key' })]))
      expect(proof).toMatch(/^[0-9a-f]{64}$/)
      expect(await captureResetSourceProof(source, db, signal)).toBe(proof)
      const note = path.join(source.vault, 'inbox/sample.md')
      const identical = await readFile(note)
      const original = path.join(f.root, 'held-original.md')
      await rename(note, original)
      await writeFile(note, identical)
      expect(await captureResetSourceProof(source, db, signal)).not.toBe(proof)
      await rm(note)
      await rename(original, note)
      expect(await captureResetSourceProof(source, db, signal)).toBe(proof)
      await writeFile(files.historical!, Buffer.alloc(32, 77).toString('base64') + '\n')
      expect(await captureResetSourceProof(source, db, signal)).not.toBe(proof)
      expect(backupKeyFingerprint).toMatch(/^[a-f0-9]{64}$/)
      await expect(captureResetSourceProof(source, db, signal, backupKeyFingerprint)).rejects.toMatchObject({ code: 'reset-source-changed' })
    } finally { db.close(); await writer.release() }
  })

  it('prefers the active Managed key over the older mount-root key', async () => {
    const f = await fixture(temp, true, SCHEMA_VERSION, true)
    const env = { NUVYN_STORAGE_LAYOUT: 'managed' }
    const files = instanceMasterKeyFiles(env, f.root)
    const old = Buffer.alloc(32, 17)
    const active = Buffer.alloc(32, 23)
    await writeFile(files.historical!, old.toString('base64'), { mode: 0o600 })
    expect(resolveExistingMasterKey(env, files)).toEqual(old)
    await writeFile(files.primary, active.toString('base64'), { mode: 0o600 })
    expect(resolveExistingMasterKey(env, files)).toEqual(active)
  })

  it('does not inherit the Managed mount key through the offline snapshot API', async () => {
    const f = await fixture(temp, true, SCHEMA_VERSION, true)
    await populate(f, 'standard')
    const env = { NUVYN_STORAGE_LAYOUT: 'managed' }
    const files = instanceMasterKeyFiles(env, f.root)
    await rename(files.primary, files.historical!)
    // Even if a live source is accidentally passed to the offline API, that
    // API cannot borrow the mount key; it needs an explicit external config.
    const source = { ...f.source, ...servingMasterKeySource(f.source, env, f.root) }
    await expect(captureSnapshot(source, f.workspace, signal)).rejects.toMatchObject({ code: 'master-key-unavailable-or-mismatched' })
  })

  it('covers every live table and refuses drift even without a schema-version bump', () => {
    const db = new Database(':memory:')
    try {
      applyMigrations(db)
      expect(LATEST_SCHEMA_VERSION).toBe(SCHEMA_VERSION)
      expect(Object.values(storageTables).flat()).toHaveLength(70)
      expect(storageTablesAtVersion(SCHEMA_VERSION)).toHaveLength(68)
      expect(storageTablesAtVersion(SCHEMA_VERSION)).not.toContain('ledger_monthly_budgets')
      expect(storageTablesAtVersion(SCHEMA_VERSION)).not.toContain('ledger_budget_cycle_rules')
      expect(storageTablesAtVersion(SCHEMA_VERSION)).toContain('ledger_budget_cycle_config')
      expect(() => checkDatabase(db)).not.toThrow()
      const assetId = randomUUID()
      db.prepare('INSERT INTO assets (id, mime_type, byte_size, sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(assetId, 'image/png', 1, sha('x'), assetId, 1)
      db.prepare('INSERT INTO asset_cleanup_journal (asset_id, storage_key, byte_size, sha256, requested_at) VALUES (?, ?, ?, ?, ?)')
        .run(assetId, assetId, 1, sha('x'), 1)
      expect(() => checkDatabase(db)).toThrow('pending-cross-store-operation')
      db.prepare('DELETE FROM assets WHERE id = ?').run(assetId)
      expect(() => checkDatabase(db)).not.toThrow()
      db.exec('CREATE TABLE sqliteXsynthetic (id INTEGER)')
      expect(() => checkDatabase(db)).toThrow('unknown-database-schema')
      db.exec('DROP TABLE sqliteXsynthetic; CREATE VIEW unexpected AS SELECT id FROM users')
      expect(() => checkDatabase(db)).toThrow('database-structure-mismatch')
    } finally { db.close() }
  })

  describe.each([67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 93, SCHEMA_VERSION])('with a canonical v%i package', schemaVersion => {
    const suiteRoots: string[] = []
    let f: Awaited<ReturnType<typeof fixture>>
    beforeAll(async () => {
      f = await fixture(suiteRoots, true, schemaVersion === 86 ? 85 : schemaVersion)
      const db = new Database(f.filename)
      try {
        db.prepare('INSERT INTO boards (id,title,created_at,updated_at) VALUES (?,?,?,?)').run('legacy-board','Legacy board',1,1)
        if (schemaVersion >= 70) db.exec(`
          INSERT INTO ledger_settings(singleton_id,base_currency,timezone,created_at,updated_at) VALUES(1,'CNY','UTC',1,1);
          INSERT INTO ledger_accounts(id,name,type,nature,opening_balance_minor,opening_date,currency,created_at,updated_at)
            VALUES('legacy-wallet','Cash','cash','asset',0,'2026-01-01','CNY',1,1);
          INSERT INTO ledger_categories(id,kind,name,normalized_name,icon,is_default,sort_order,created_at,updated_at)
            VALUES('legacy-salary','income','工资','工资','custom_salary',1,1,1,1);
          INSERT INTO ledger_transactions(id,type,amount_minor,account_id,category_id,occurred_at,created_at,updated_at,location,note)
            VALUES('legacy-pay','income',12345,'legacy-wallet','legacy-salary',2,1,1,'深圳','原备注');
        `)
        if (schemaVersion >= 85) {
          db.prepare("UPDATE ledger_transactions SET income_deductions_json = ? WHERE id = 'legacy-pay'")
            .run(JSON.stringify([{ id: 'tax', name: '个税', amountMinor: 100 }, { id: 'other', name: '社保', amountMinor: 320 }]))
        }
        if (schemaVersion >= 72) db.exec(`
          INSERT INTO ledger_categories(id,kind,name,normalized_name,icon,is_default,sort_order,created_at,updated_at)
            VALUES('latest-housing-fund','income','公积金提取','公积金提取','custom_builtin_category_income_housing_fund',1,14,1,1);
        `)
        if (schemaVersion === 74) {
          db.prepare("UPDATE ledger_settings SET account_icon_available_json = ?").run(
            JSON.stringify(['wallet', 'custom_builtin_paypal', 'custom_builtin_gold']),
          )
          db.prepare("UPDATE ledger_accounts SET icon = 'custom_builtin_gold' WHERE id = 'legacy-wallet'").run()
        }
        if (schemaVersion === 72) {
          db.prepare(`INSERT INTO ai_profiles (id,name,provider,encrypted_api_key,created_at,updated_at)
            VALUES ('speech-v72','Legacy credential','anthropic',?,1,1)`).run(encryptApiKey('sk-cp-test-packaged-credential', Buffer.alloc(32, 7)))
          db.prepare("INSERT INTO settings (key,value) VALUES ('ai.speech.profileId','speech-v72')").run()
        }
        if (schemaVersion >= 73) {
          db.prepare("INSERT INTO settings (key,value) VALUES ('ai.speech.profileId','missing-old-llm')").run()
          const blocked = enrollLegacySpeech(db, () => undefined)
          if (blocked.status !== 'blocked') throw new Error('expected blocked speech enrollment')
          expect(skipLegacySpeechEnrollment(db, blocked.confirmation)).toBe(true)
          db.prepare(`INSERT INTO speech_profiles (id,name,provider,encrypted_api_key,base_url,asr_model,created_at,updated_at)
            VALUES ('speech-v73','Standalone','minimax',?,'https://speech.example.test/v1','fixture-asr',1,1)`)
            .run(encryptApiKey('test-standalone-credential', Buffer.alloc(32, 7)))
          if (schemaVersion >= 74) db.prepare(`INSERT INTO speech_profiles (id,name,provider,encrypted_api_key,base_url,asr_model,created_at,updated_at)
            VALUES ('openai-fixture','Compatible','openai',?,'https://api.example.test/v1','fixture-asr',1,1)`)
            .run(encryptApiKey('compatible-test-credential', Buffer.alloc(32, 7)))
          db.prepare("INSERT INTO settings VALUES ('speech.active.asrProfileId', ?)").run(schemaVersion >= 74 ? 'openai-fixture' : 'speech-v73')
        }
        const { engineData, persistentAppState } = createCanonicalEmptyBoardScene()
        db.prepare('INSERT INTO board_scenes VALUES (?,?,?,?,?,?)').run('legacy-board','excalidraw',1,0,
          JSON.stringify(engineData), JSON.stringify(persistentAppState))
        if (schemaVersion >= 83) {
          const boards = new SqliteBoardRepository(db)
          boards.createBoard('native-board', 'Native board', 2, null)
          boards.createBoardWithScene('import-board', 'Imported board', 3, null, createCanonicalEmptyBoardScene())
          if (schemaVersion === 83) db.exec("UPDATE boards SET creation_source = 'native' WHERE id = 'native-board'; UPDATE boards SET creation_source = 'imported-scene' WHERE id = 'import-board'")
        }
        if (schemaVersion === 89) db.exec(`
          INSERT INTO ledger_budget_cycle_rules (effective_on,start_day) VALUES ('2024-03-20',20);
          INSERT INTO ledger_budget_amounts (cycle_start,kind,amount_minor) VALUES
            ('2024-02-01','default',300000), ('2024-02-01','cycle',120000);
        `)
        if (schemaVersion === 86) db.transaction(() => {
          db.exec(readFileSync(new URL('../migrations/0086_remove_ledger_transaction_location.sql', import.meta.url), 'utf8'))
          db.exec('UPDATE schema_version SET version = 86')
        })()
      } finally { db.close() }
      await writeFile(path.join(f.source.data, '.nuvyn-master-key'), Buffer.alloc(32, 7).toString('base64'))
      await exportPackage({ ...f, password, signal })
    })
    afterAll(() => removeFixtures(suiteRoots))

    it('independently verifies the v3 envelope and historical schema', async () => {
      expect(await verifyPackage(f.output, f.workspace, password, signal)).toMatchObject({ version: 3, schemaVersion })
    })

    describe('staged historical package', () => {
      let restored: Awaited<ReturnType<typeof stageRestorePackage>>
      // Prepare the real authenticated restore independently of the SQLite
      // upgrade. The existing fixture hook budget covers decryption and
      // filesystem validation; the test still verifies the staged schema and
      // every upgrade invariant against that exact extracted database.
      beforeAll(async () => {
        const staging = path.join(f.root, 'compatible-restore')
        await mkdir(staging)
        restored = await stageRestorePackage(f.output, staging, password, signal, {})
      })

      it('stages the original SQLite and can then upgrade existing boards as active', () => {
        const db = new Database(path.join(restored.directory, 'data', 'nuvyn.db'))
        try {
          expect(checkDatabase(db, schemaVersion)).toBe(schemaVersion)
          // Match the production startup connection. The package is staged
          // in DELETE mode, but upgrades normally run in WAL mode; repeated
          // rollback-journal flushes on Windows can dominate this fixture.
          db.pragma('journal_mode = WAL')
          db.pragma('foreign_keys = ON')
          applyMigrations(db)
          expect(checkDatabase(db)).toBe(SCHEMA_VERSION)
          if (schemaVersion === 89) {
            expect(db.prepare('SELECT start_day FROM ledger_budget_cycle_config').pluck().all()).toEqual([20])
            const budget = createLedgerBudgetService(db, () => Date.parse('2026-12-22T00:00Z'))
            expect(budget.read('2024-01-20')).toMatchObject({ source: 'cycle', budgetMinor: 120000 })
            expect(budget.readCurrent()).toMatchObject({ cycle: { start: '2026-12-20', end: '2027-01-19' }, budgetMinor: 300000 })
          }
          if (schemaVersion === 74) {
            const icons = createLedgerService(db, createLedgerRepository(db)).getSettings().accountIcons!
            expect(icons.availableIcons).toContain('custom_builtin_gold')
            expect(icons.availableIcons).not.toContain('custom_builtin_paypal')
            expect(db.prepare("SELECT icon FROM ledger_accounts WHERE id = 'legacy-wallet'").pluck().get()).toBe('custom_builtin_gold')
          }
          if (schemaVersion === 72) {
            expect(enrollLegacySpeech(db, () => Buffer.alloc(32, 7))).toEqual({ status: 'ready' })
            const encrypted = db.prepare('SELECT encrypted_api_key FROM speech_profiles').pluck().get()
            expect(decryptApiKey(encrypted as string, Buffer.alloc(32, 7))).toBe('sk-cp-test-packaged-credential')
          }
          if (schemaVersion >= 73) {
            expect(enrollLegacySpeech(db, () => Buffer.alloc(32, 7))).toEqual({ status: 'skipped' })
            expect(db.prepare("SELECT value FROM settings WHERE key = 'ai.speech.profileId'").pluck().get()).toBe('missing-old-llm')
            const encrypted = db.prepare("SELECT encrypted_api_key FROM speech_profiles WHERE id = 'speech-v73'").pluck().get()
            expect(decryptApiKey(encrypted as string, Buffer.alloc(32, 7))).toBe('test-standalone-credential')
            expect(db.prepare("SELECT value FROM settings WHERE key = 'speech.active.asrProfileId'").pluck().get())
              .toBe(schemaVersion >= 74 ? 'openai-fixture' : 'speech-v73')
            if (schemaVersion >= 74) {
              const row = db.prepare("SELECT provider, encrypted_api_key FROM speech_profiles WHERE id = 'openai-fixture'").get() as { provider: string; encrypted_api_key: string }
              expect(row.provider).toBe('openai')
              expect(decryptApiKey(row.encrypted_api_key, Buffer.alloc(32, 7))).toBe('compatible-test-credential')
            }
            expect(() => assertStoredMasterKeyCompatibility(db, Buffer.alloc(32, 8))).toThrow()
          }
          expect(db.prepare("SELECT title, deleted_at FROM boards WHERE id = 'legacy-board'").get())
            .toEqual({ title: 'Legacy board', deleted_at: null })
          expect(db.prepare('PRAGMA table_info(boards)').all()).not.toContainEqual(expect.objectContaining({ name: 'creation_source' }))
          if (schemaVersion >= 83) {
            expect(db.prepare("SELECT id, created_at FROM boards WHERE id IN ('native-board', 'import-board') ORDER BY id").all())
              .toEqual([{ id: 'import-board', created_at: 3 }, { id: 'native-board', created_at: 2 }])
          }
          if (schemaVersion >= 70) {
            const deductions = db.prepare("SELECT income_deductions_json FROM ledger_transactions WHERE id='legacy-pay'").pluck().get()
            expect(deductions).toBe(schemaVersion >= 85
              ? JSON.stringify([{ id: 'tax', name: '个税', amountMinor: 100 }, { id: 'other', name: '社保', amountMinor: 320 }])
              : null)
            expect(db.prepare("SELECT category_id, amount_minor, location, note FROM ledger_transactions WHERE id='legacy-pay'").get())
              .toEqual({ category_id: 'legacy-salary', amount_minor: 12345,
                location: schemaVersion === 86 ? '' : '深圳',
                note: schemaVersion === 86 ? '原备注\n交易地点：深圳' : '原备注' })
            expect(db.prepare("SELECT icon FROM ledger_categories WHERE id='legacy-salary'").pluck().get()).toBe('custom_salary')
            if (schemaVersion === 75) {
              expect(db.prepare("SELECT name FROM ledger_categories WHERE icon IN (?, ?, ?) AND is_default = 1 ORDER BY name")
                .pluck().all('custom_builtin_category_income_housing_fund_contribution',
                  'custom_builtin_category_expense_housing_fund', 'custom_builtin_category_expense_social_insurance'))
                .toEqual(['公积金', '公积金缴存', '社保'])
            }
            const interest = db.prepare("SELECT icon, system_key FROM ledger_categories WHERE kind='income' AND normalized_name='利息收入'").get()
            if (schemaVersion === 70) expect(interest).toEqual({ icon: 'custom_builtin_category_income_interest', system_key: null })
            else expect(interest).toBeUndefined()
            expect(db.prepare("SELECT icon, system_key FROM ledger_categories WHERE kind='income' AND normalized_name='公积金提取'").get())
              .toEqual({ icon: 'custom_builtin_category_income_housing_fund', system_key: null })
            if (schemaVersion >= 72) {
              expect(db.prepare("SELECT name FROM ledger_categories WHERE id='latest-housing-fund'").pluck().get()).toBe('公积金提取')
            }
          }
        } finally { db.close() }
      })
    })
  })

  it('rejects the current SQLite layout masquerading as a historical schema', () => {
    const db = new Database(':memory:')
    try {
      applyMigrations(db)
      db.exec('UPDATE schema_version SET version = 68')
      expect(() => checkDatabase(db, 68)).toThrow('unknown-database-schema')
    } finally { db.close() }
  })

  async function recycledBoardFixture(paired: boolean, version = SCHEMA_VERSION, roots = temp) {
    const f = await fixture(roots, paired, version)
    const boardId = randomUUID()
    const sceneImage = randomUUID()
    const thumbnail = randomUUID()
    const sceneBytes = Buffer.from('scene image fixture')
    const thumbnailBytes = Buffer.from('thumbnail fixture')
    const deletedAt = Date.now() - 86_400_000
    const scene = {
      engineData: { elements: [{ id: 'image', type: 'image', fileId: 'im', isDeleted: false }], fileMap: { im: sceneImage } },
      persistentAppState: { zoom: 1 },
      assetRefs: [sceneImage],
    }
    const assets = [[sceneImage, sceneBytes], [thumbnail, thumbnailBytes]] as const
    await mkdir(path.join(f.source.data, 'assets'))
    await writeFile(path.join(f.source.vault, 'inbox', 'board-reference.md'), `![Recycled board](board:${boardId})\n`)
    const db = new Database(f.filename)
    try {
      const insert = db.prepare('INSERT INTO assets (id,mime_type,byte_size,sha256,storage_key,created_at) VALUES (?,?,?,?,?,1)')
      for (const [id, bytes] of assets) {
        await writeFile(path.join(f.source.data, 'assets', id), bytes)
        insert.run(id, 'image/png', bytes.length, sha(bytes), id)
      }
      const boards = new SqliteBoardRepository(db)
      boards.createBoardWithScene(boardId, 'Recycled board', 1, null, scene)
      if (version === 83) db.prepare("UPDATE boards SET creation_source = 'imported-scene' WHERE id = ?").run(boardId)
      boards.replaceThumbnailReference(boardId, thumbnail, 1)
      db.prepare('UPDATE board_scenes SET revision = 5 WHERE board_id = ?').run(boardId)
      expect(boards.trashBoard(boardId, deletedAt)).toBe(true)
    } finally { db.close() }
    return { ...f, boardId, sceneImage, thumbnail, sceneBytes, deletedAt, scene, assets }
  }

  it('allows pairing of a referenced recycled board without ignoring corruption', async () => {
    const f = await recycledBoardFixture(false)
    const { sceneImage, sceneBytes } = f
    const db = new Database(f.filename)
    try {
      const report = await scanDataIntegrity({ db, ...f.source })
      expect(report.issues.filter(issue => issue.domain === 'board')).toEqual([
        expect.objectContaining({ domain: 'board', code: 'markdown-reference-board-in-trash', status: 'historical', severity: 'informational' }),
      ])
      expect(migrationEligibility(report).completeExportAvailable).toBe(true)
      for (const scope of ['owner-enrollment', 'historical-evidence'] as const) {
        expect(requirePairingEligibility(report, scope)).toEqual({ missing: [], legacyDiaryRegistrations: [] })
      }
      const scenePath = path.join(f.source.data, 'assets', sceneImage)
      await writeFile(scenePath, Buffer.from('corrupted board payload'))
      const damaged = await scanDataIntegrity({ db, ...f.source })
      expect(damaged.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ domain: 'board', code: 'markdown-reference-board-preview-unavailable' }),
        expect.objectContaining({ domain: 'board', code: 'board-asset-content-mismatch', severity: 'critical' }),
      ]))
      expect(migrationEligibility(damaged).completeExportAvailable).toBe(false)
      expect(() => requirePairingEligibility(damaged, 'owner-enrollment')).toThrow('storage-pairing-integrity-blocked')
      await writeFile(scenePath, sceneBytes)
      const repaired = await scanDataIntegrity({ db, ...f.source })
      expect(migrationEligibility(repaired).completeExportAvailable).toBe(true)
    } finally { db.close() }
  })

  describe('with a referenced recycled Board enrollment backup', () => {
    const roots: string[] = []
    let f: Awaited<ReturnType<typeof recycledBoardFixture>>
    let ownership: Awaited<ReturnType<typeof acquireInstanceWriterOwnership>> | undefined
    let enrollmentDb: InstanceType<typeof Database> | undefined
    let capture: Awaited<ReturnType<typeof captureLegacyCheckpointEvidence>>
    let backup: string
    let job: string
    let expectedDb: string

    // Create and authenticate the encrypted fixture first (writePreEnrollmentBackup
    // already verifies its output using a second real scrypt derivation).
    // The recovery test below exercises a third real authentication and then
    // enrolls the unchanged original; neither KDF nor integrity check is mocked.
    beforeAll(async () => {
      f = await recycledBoardFixture(false, SCHEMA_VERSION, roots)
      ownership = await acquireInstanceWriterOwnership(f.source.vault, f.source.data)
      enrollmentDb = new Database(f.filename)
      job = await mkdtemp(path.join(f.root, 'board-enrollment-'))
      capture = await captureLegacyCheckpointEvidence(f.source, enrollmentDb, job, signal)
      backup = path.join(job, 'board.nuvyn-enrollment-backup')
      await writePreEnrollmentBackup(capture, backup, job, password, signal)
      expectedDb = sha(enrollmentDb.serialize())
    })
    afterAll(async () => {
      try {
        enrollmentDb?.close()
        await ownership?.release()
      } finally { await removeFixtures(roots) }
    })

    it('restores the v1 enrollment backup and enrolls the unchanged original', async () => {
      const staging = await mkdtemp(path.join(job, 'board-enrollment-restore-'))
      const staged = await stagePreEnrollmentBackup(backup, staging, password, signal)
      expect(staged.manifest).toMatchObject({ version: 1, schemaVersion: SCHEMA_VERSION })
      expect(await readFile(path.join(staged.root, 'data', 'assets', f.sceneImage))).toEqual(f.sceneBytes)
      await enrollStoragePairing(enrollmentDb!, f.source.vault, f.source.data, 'owner-enrolled', undefined, {
        verifyFilesystem: capture.verifySourceUnchanged,
        assertDatabaseUnchanged: () => expect(sha(enrollmentDb!.serialize())).toBe(expectedDb),
      })
    })
  })

  it.each([83, 84, SCHEMA_VERSION])('exports and restores a v%i referenced recycled board, scene revision and retained assets', async version => {
    const f = await recycledBoardFixture(true, version)
    const { boardId, sceneImage, thumbnail, deletedAt, scene, assets } = f
    const retainedImage = randomUUID()
    const projectId = randomUUID()
    const holder = randomUUID()
    const retainedBytes = Buffer.from('recycled Board image fixture')
    const sourceDb = new Database(f.filename)
    try {
      await writeFile(path.join(f.source.data, 'assets', retainedImage), retainedBytes)
      sourceDb.prepare('INSERT INTO assets (id,mime_type,byte_size,sha256,storage_key,created_at) VALUES (?,?,?,?,?,1)')
        .run(retainedImage, 'image/png', retainedBytes.length, sha(retainedBytes), retainedImage)
      sourceDb.prepare('INSERT INTO asset_references (asset_id,owner_type,owner_id,purpose,created_at) VALUES (?,?,?,?,?)')
        .run(retainedImage, BOARD_TRASH_OWNER, holder, BOARD_TRASH_PURPOSE, deletedAt)
      sourceDb.prepare("INSERT INTO projects (id,name,description,pinned,created_at,updated_at) VALUES (?, 'Board project', '', 0, 1, 1)").run(projectId)
      sourceDb.prepare("INSERT INTO project_references VALUES (?, 'board', ?, 1)").run(projectId, boardId)
    } finally { sourceDb.close() }
    const manifest = await exportPackage({ ...f, password, signal })
    expect(manifest.schemaVersion).toBe(version)
    const restored = await stageRestorePackage(f.output, f.workspace, password, signal, {})
    const data = path.join(restored.directory, 'data')
    const stagedDb = new Database(path.join(data, 'nuvyn.db'))
    try {
      expect(checkDatabase(stagedDb, version)).toBe(version)
      applyMigrations(stagedDb)
      expect(checkDatabase(stagedDb)).toBe(SCHEMA_VERSION)
      expect(stagedDb.prepare('SELECT created_at, deleted_at FROM boards WHERE id = ?').get(boardId)).toEqual({ created_at: 1, deleted_at: deletedAt })
      expect(stagedDb.prepare('SELECT target_id FROM project_references WHERE project_id = ?').pluck().get(projectId)).toBe(boardId)
      expect(stagedDb.prepare('SELECT purpose,asset_id FROM asset_references WHERE owner_id = ? ORDER BY purpose').all(boardId))
        .toEqual([{ purpose: 'scene', asset_id: sceneImage }, { purpose: 'thumbnail', asset_id: thumbnail }])
      for (const [id, bytes] of assets) expect(await readFile(path.join(data, 'assets', id))).toEqual(bytes)
      expect(await readFile(path.join(data, 'assets', retainedImage))).toEqual(retainedBytes)
      expect(listBoardAssetCatalog(stagedDb)).not.toContainEqual(expect.objectContaining({ key: { kind: 'asset', id: retainedImage } }))
      restoreBoardImage(stagedDb, BOARD_TRASH_ID_PREFIX + holder)
      expect(listBoardAssetCatalog(stagedDb)).toContainEqual(expect.objectContaining({ key: { kind: 'asset', id: retainedImage } }))
      const boards = new SqliteBoardRepository(stagedDb)
      expect(boards.getBoard(boardId)).toBeNull()
      expect(boards.restoreTrashedBoard(boardId, deletedAt)).toMatchObject({ id: boardId, thumbnailAssetId: thumbnail })
      expect(stagedDb.prepare('SELECT deleted_at FROM boards WHERE id = ?').pluck().get(boardId)).toBeNull()
      expect(boards.getBoard(boardId)).toMatchObject({ metadata: { id: boardId, thumbnailAssetId: thumbnail, createdAt: 1 }, sceneRecord: { revision: 5, scene } })
    } finally { stagedDb.close() }
  })

  it.each([85, 86])('accepts native CRLF v%i DDL and upgrades it without accepting other schema changes', (version) => {
    const db = new Database(':memory:')
    try {
      db.pragma('foreign_keys = ON')
      db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
      const directory = path.resolve('server/migrations')
      // Build the historical SQL schema, including v86 only for the actual
      // v86 predecessor. Later migrations must use the real runner, not a
      // SQL-only replay that skips TypeScript migrations such as v87.
      for (const name of readdirSync(directory).filter(file => /^\d+_.+\.sql$/.test(file)).sort()) {
        if (Number.parseInt(name, 10) > version) continue
        db.exec(readFileSync(path.join(directory, name), 'utf8').replace(/\r?\n/g, '\r\n'))
      }
      db.prepare('INSERT INTO schema_version VALUES (?)').run(version)
      expect(db.prepare("SELECT instr(sql, char(13)) FROM sqlite_schema WHERE name='users'").pluck().get()).toBeGreaterThan(0)
      expect(checkDatabase(db, version)).toBe(version)
      applyMigrations(db)
      expect(checkDatabase(db)).toBe(SCHEMA_VERSION)
      db.exec('CREATE VIEW unsupported_layout AS SELECT id FROM users')
      expect(() => checkDatabase(db)).toThrow('database-structure-mismatch')
    } finally { db.close() }
  })

  it.skipIf(process.platform === 'win32')('accepts an aliased root while still refusing links within it', async () => {
    const f = await fixture()
    const alias = f.source.vault + '-alias'
    await symlink(f.source.vault, alias)
    const before = await scan(alias, () => 'keep', signal)
    expect(before.some(node => node.name === 'inbox')).toBe(true)
    await symlink(f.source.data, path.join(f.source.vault, 'nested-alias'))
    await expect(scan(alias, () => 'keep', signal)).rejects.toThrow('unsupported-file-type')
  })

  it.each(['standard', 'protected'] as const)('preserves actual authoritative values and key envelopes (%s Diary)', async mode => {
    const f = await fixture()
    const examples = await populate(f, mode)
    const before = allAuthoritativeRows(f.filename)
    const sourceDb = await readFile(f.filename)
    const job = path.join(f.workspace, 'inspection')
    await mkdir(job)
    let released = false
    const snapshot = await captureSnapshot(f.source, job, signal, () => { released = true })
    expect(released).toBe(true)
    // Native Buffer equality compares every byte without diffing each indexed property.
    expect((await readFile(f.filename)).equals(sourceDb)).toBe(true)
    expect(allAuthoritativeRows(path.join(snapshot.root, 'data/nuvyn.db'))).toEqual(before)
    expect(snapshot.manifest.historyVaultId).toBe(examples.historyVaultId)
    expect(snapshot.manifest.hiddenDirectoryBindings[0]?.[3]).toBe('literature/hidden-empty')
    expect(await readFile(path.join(snapshot.root, 'vault/inbox/sample.md'), 'utf8')).toBe(examples.note)
    expect(await readFile(path.join(snapshot.root, 'data/diary-attachments', examples.diaryAttachment))).toEqual(examples.encrypted)
    expect(snapshot.manifest.entries.some(entry => /vault-writer|cache\/tts/.test(entry.name))).toBe(false)
    const db = new Database(path.join(snapshot.root, 'data/nuvyn.db'), { readonly: true })
    try {
      expect(db.prepare('SELECT revoked_at FROM auth_sessions WHERE id = 9').pluck().get()).toEqual(expect.any(Number))
      expect(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='auth_sessions'").pluck().get()).toBe(9)
    } finally { db.close() }
  })

  it('preserves a real self-contained Git repository and its checked-in content', async () => {
    const f = await fixture()
    const note = '# Versioned fixture'
    await writeFile(path.join(f.source.vault, 'inbox/sample.md'), note)
    git(f.source.vault, 'init', '--template=')
    git(f.source.vault, 'add', 'inbox/sample.md')
    git(f.source.vault, 'commit', '-m', 'fixture history')
    const head = git(f.source.vault, 'rev-parse', 'HEAD')
    const job = path.join(f.workspace, 'git-inspection')
    await mkdir(job)
    const { root } = await captureSnapshot(f.source, job, signal)
    const snapshotVault = path.join(root, 'vault')
    expect(git(snapshotVault, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(snapshotVault, 'show', 'HEAD:inbox/sample.md')).toBe(note)
    expect(await readFile(path.join(snapshotVault, 'inbox/sample.md'), 'utf8')).toBe(note)
  })

  it('snapshots committed WAL, not a terminated process’s uncommitted write, without changing the source files', async () => {
    const f = await fixture()
    execFileSync(process.execPath, ['-e', `
      const D = require('better-sqlite3')
      const db = new D(process.argv[1])
      db.pragma('journal_mode = WAL')
      db.pragma('wal_autocheckpoint = 0')
      db.exec("INSERT INTO settings VALUES ('wal-committed', 'retained'); BEGIN; INSERT INTO settings VALUES ('wal-uncommitted', 'not committed')")
      process.exit(0)
    `, f.filename], { cwd: process.cwd() })
    const wal = f.filename + '-wal'
    const original = await readFile(wal)
    expect(original.length).toBeGreaterThan(32)
    const job = path.join(f.workspace, 'wal-inspection')
    await mkdir(job)
    const { root } = await captureSnapshot(f.source, job, signal)
    expect((await readFile(wal)).equals(original)).toBe(true)
    const db = new Database(path.join(root, 'data/nuvyn.db'), { readonly: true })
    try {
      expect(db.prepare("SELECT value FROM settings WHERE key LIKE 'wal-%'").pluck().all()).toEqual(['retained'])
    } finally { db.close() }
  })

  it('keeps an owned file handle available after a downstream pipeline error', async () => {
    const f = await fixture()
    await writeFile(f.output, Buffer.alloc(256 * 1024, 42))
    const file = await open(f.output, 'r')
    try {
      await expect(pipeline(readRange(file, 0, 256 * 1024, signal, 'fixture-short-read'),
        new Writable({ write(_chunk, _encoding, done) { done(new Error('fixture-downstream-error')) } })))
        .rejects.toThrow('fixture-downstream-error')
      expect((await file.stat()).size).toBe(256 * 1024)
      const byte = Buffer.alloc(1)
      expect((await file.read(byte, 0, 1, 0)).bytesRead).toBe(1)
      expect(byte[0]).toBe(42)
    } finally { await file.close() }
  })

  describe('with an authentic encrypted package', () => {
    const suiteRoots: string[] = []
    let authenticPackage: Buffer
    let authenticManifest: Awaited<ReturnType<typeof exportPackage>>
    const filename = 'a'.repeat(120) + '.md'
    beforeAll(async () => {
      const f = await fixture(suiteRoots)
      await writeFile(path.join(f.source.vault, 'inbox', filename), '# Long name fixture')
      authenticManifest = await exportPackage({ ...f, password, signal })
      authenticPackage = await readFile(f.output)
    })
    afterAll(async () => { await removeFixtures(suiteRoots) })

    it('exports and independently reads long portable names', async () => {
      const f = await fixture()
      expect(authenticPackage.includes(Buffer.from('Long name fixture'))).toBe(false)
      expect(authenticManifest.entries).toContainEqual(expect.objectContaining({ name: 'vault/inbox/' + filename }))
      await writeFile(f.output, authenticPackage)
      expect(await verifyPackage(f.output, f.workspace, password, signal)).toEqual(authenticManifest)
      expect(await readdir(f.workspace)).toEqual([])
    })
    it('authenticates the package even when its structure is otherwise valid', async () => {
      const f = await fixture()
      await writeFile(f.output, authenticPackage)
      await expect(verifyPackage(f.output, f.workspace, Buffer.from('incorrect fixture passphrase'), signal)).rejects.toThrow('package-authentication-failed')
      expect(await readdir(f.workspace)).toEqual([])
    })

    it.each(['tampering', 'truncation'] as const)('rejects %s without leaving staging files', async damage => {
      const f = await fixture()
      await writeFile(f.output, authenticPackage)
      const original = await readFile(f.output)
      const changed = damage === 'truncation' ? original.subarray(0, -20) : Buffer.from(original)
      if (damage === 'tampering') changed[12] = changed[12]! ^ 1
      await writeFile(f.output, changed)
      await expect(verifyPackage(f.output, f.workspace, password, signal)).rejects.toThrow('package-authentication-failed')
      expect(await readdir(f.workspace)).toEqual([])
    })

    it('does not overwrite an existing encrypted package', async () => {
      const f = await fixture()
      await writeFile(f.output, authenticPackage)
      const original = await readFile(f.output)
      await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('destination-already-exists')
      expect((await readFile(f.output)).equals(original)).toBe(true)
      expect(await readdir(f.workspace)).toEqual([])
    })
  })

  it('refuses active Data even with a different Vault', async () => {
    const f = await fixture()
    const otherVault = path.join(path.dirname(f.source.vault), 'other')
    const active = await acquireInstanceWriterOwnership(otherVault, f.source.data)
    try {
      await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('source-storage-not-exclusive')
      await expect(lstat(f.output)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      expect(await Promise.all([active.release(), active.release()])).toEqual([true, true])
      await expect(lstat(path.join(otherVault, '.nuvyn/vault-writer.json'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(lstat(path.join(f.source.data, '.nuvyn/vault-writer.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('never takes over an existing Vault ownership record', async () => {
    const f = await fixture()
    const owner = await acquireVaultWriterOwnership(f.source.vault)
    try {
      await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('source-storage-not-exclusive')
      const lock = await readFile(path.join(f.source.vault, '.nuvyn/vault-writer.json'), 'utf8')
      expect(JSON.parse(lock).nonce).toBe(owner.record.nonce)
    } finally { await owner.release() }
  })

  it('refuses unclassified data and external Git layouts', async () => {
    const f = await fixture()
    const unfamiliar = path.join(f.source.data, 'unclassified')
    await writeFile(unfamiliar, 'unknown authority')
    await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('unclassified-data-path')
    await rm(unfamiliar)
    await writeFile(path.join(f.source.vault, '.git'), 'gitdir: /other')
    await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('external-git-layout')
  })

  it.skipIf(process.platform === 'win32')('refuses external source symlinks', async () => {
    const f = await fixture()
    await symlink(f.filename, path.join(f.source.vault, 'attachment-link'))
    await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('unsupported-file-type')
  })

  it('refuses nonportable or escaping path names', () => {
    for (const name of ['../x', 'data/a/../../x', 'C:/x', 'vault/a\\b', 'vault/.', 'vault/NUL']) {
      expect(() => safeName(name)).toThrow('unsafe-path')
    }
  })

  it('does not publish a cancelled job and removes staging files', async () => {
    const f = await fixture()
    const cancel = new AbortController()
    await expect(exportPackage({ ...f, password, signal: cancel.signal, onCaptured: () => cancel.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    await expect(lstat(f.output)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(f.workspace)).toEqual([])
  })

  it('refuses unresolved cross-store records and Git repositories with external or missing objects', async () => {
    const f = await fixture()
    const db = new Database(f.filename)
    try { db.prepare("INSERT INTO note_import_journal VALUES(1,'{}')").run() } finally { db.close() }
    await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('pending-cross-store-operation')
    const cleaned = new Database(f.filename)
    try { cleaned.prepare('DELETE FROM note_import_journal').run() } finally { cleaned.close() }
    await writeFile(path.join(f.source.vault, 'inbox/sample.md'), '# Git sample')
    git(f.source.vault, 'init', '--template=')
    git(f.source.vault, 'add', 'inbox/sample.md')
    git(f.source.vault, 'commit', '-m', 'fixture')
    const alt = path.join(f.source.vault, '.git/objects/info/alternates')
    await mkdir(path.dirname(alt), { recursive: true })
    await writeFile(alt, '/external/objects\n')
    await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('external-or-dirty-git-layout')
    await rm(alt)
    const sha = git(f.source.vault, 'rev-parse', 'HEAD')
    await rm(path.join(f.source.vault, '.git/objects', sha.slice(0, 2), sha.slice(2)))
    await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('git-history-not-self-contained')
    expect(await readdir(f.workspace)).toEqual([])
  })

  it('detects a same-size source replacement and rejects an authenticated archive with an escaping entry', async () => {
    const f = await fixture()
    const name = path.join(f.source.vault, 'inbox/item.md')
    await writeFile(name, 'old')
    const before = await scan(f.source.vault, () => 'keep', signal)
    await writeFile(name + '.replacement', 'new')
    await rename(name + '.replacement', name)
    const after = await scan(f.source.vault, () => 'keep', signal)
    expect(() => assertSameScan(before, after)).toThrow('source-changed')

    const tar = pack()
    const manifest = { format: 'nuvyn-instance', version: 1, packageId: randomUUID(), schemaVersion: SCHEMA_VERSION,
      snapshotAt: '2026-07-01T00:00:00.000Z', sourceVaultKey: 'a'.repeat(64), historyVaultId: null, hiddenDirectoryBindings: [],
      entries: [{ name: 'vault', kind: 'directory' }, { name: 'data', kind: 'directory' }] }
    tar.entry({ name: 'manifest.json' }, JSON.stringify(manifest))
    tar.entry({ name: 'vault', type: 'directory' })
    tar.entry({ name: 'data', type: 'directory' })
    tar.entry({ name: '../outside' }, 'do not extract')
    tar.finalize()
    await encryptArchive(tar, f.output, password, signal)
    await expect(verifyPackage(f.output, f.workspace, password, signal)).rejects.toThrow('unexpected-package-entry')
    expect(await readdir(f.workspace)).toEqual([])
  })

  it('requires the original effective key, refuses changed file generations and does not publish a partial', async () => {
    const f = await fixture()
    const sample = await populate(f, 'standard')
    const fallback = path.join(f.source.data, '.nuvyn-master-key')
    const key = await readFile(fallback)
    await rm(fallback)
    await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('master-key-unavailable-or-mismatched')
    await writeFile(fallback, key)
    await expect(exportPackage({ ...f, source: { ...f.source, masterKeyEnv: { NUVYN_MASTER_KEY: Buffer.alloc(32, 5).toString('base64') } }, password, signal }))
      .rejects.toThrow('master-key-unavailable-or-mismatched')
    const file = path.join(f.source.vault, '.nuvyn/attachment-trash', sample.trashId + '.png')
    await rename(file, file + '.old')
    await writeFile(file, await readFile(file + '.old'))
    await rm(file + '.old')
    await expect(exportPackage({ ...f, password, signal })).rejects.toThrow('source-attachment-generation-mismatch')
    await expect(lstat(f.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  describe('partial export with a missing Note', () => {
    const suiteRoots: string[] = []

    async function seedMissingNote(roots = temp) {
      const f = await fixture(roots)
      const db = new Database(f.filename)
      try {
        db.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
          .run('missing-note-id', 'inbox/missing', 'Missing', 1, 1)
      } finally { db.close() }
      return f
    }

    it.each([
      [undefined, 'migration-partial-confirmation-required'],
      [['0'.repeat(24)], 'migration-preflight-changed'],
    ] as const)('rejects unconfirmed or stale missing-item approval (%j)', async (ids, code) => {
      const f = await seedMissingNote()
      await expect(exportPackage({ ...f, password, signal, confirmedPartialIssueIds: ids })).rejects.toThrow(code)
      await expect(lstat(f.output)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    describe('with an explicitly approved encrypted package', () => {
      const expectedIssues = [{ domain: 'note', code: 'document-file-missing', resource: 'inbox/missing.md' }]
      let f: Awaited<ReturnType<typeof fixture>>
      let manifest: Awaited<ReturnType<typeof exportPackage>>

      // Verify and stage the same immutable package in independent jobs.
      // Neither test should perform a second encrypted export just to set up.
      beforeAll(async () => {
        f = await seedMissingNote(suiteRoots)
        const db = new Database(f.filename, { readonly: true, fileMustExist: true })
        let issueId: string
        try {
          const report = await scanDataIntegrity({ db, vault: f.source.vault, data: f.source.data })
          const missing = report.issues.filter(issue => issue.domain === 'note' && issue.code === 'document-file-missing')
          expect(report.complete).toBe(true)
          expect(missing).toHaveLength(1)
          issueId = missing[0]!.id
        } finally { db.close() }
        manifest = await exportPackage({ ...f, password, signal, confirmedPartialIssueIds: [issueId] })
        expect(manifest).toMatchObject({ version: 4, completeness: 'partial', integrity: { issues: expectedIssues } })
        expect((await lstat(f.output)).size).toBeGreaterThan(0)
      })
      afterAll(async () => { await removeFixtures(suiteRoots) })

      it('independently verifies exactly the declared omission', async () => {
        expect(await verifyPackage(f.output, f.workspace, password, signal)).toEqual(manifest)
      })

      it('stages as partial and preserves registration without inventing a Note file', async () => {
        const restoreWork = path.join(f.workspace, 'restore-stage')
        await mkdir(restoreWork, { mode: 0o700 })
        const staged = await stageRestorePackage(f.output, restoreWork, password, signal, {})
        expect(staged).toMatchObject({ result: 'partial-package-staged', completeness: 'partial', issues: expectedIssues })
        if (staged.result !== 'partial-package-staged') throw new Error('expected a staged partial package')
        await expect(lstat(path.join(staged.directory, 'vault/inbox/missing.md'))).rejects.toMatchObject({ code: 'ENOENT' })
        const stagedDb = new Database(path.join(staged.directory, 'data/nuvyn.db'), { readonly: true })
        try {
          expect(stagedDb.prepare('SELECT path FROM documents WHERE id=?').pluck().get('missing-note-id')).toBe('inbox/missing')
        } finally { stagedDb.close() }
      })
    })
  })
})

describe('encrypted Diary attachment integrity findings', () => {
  it.each(['standard', 'protected'] as const)('does not report normal encrypted attachments in %s mode', async mode => {
    const f = await fixture()
    const seeded = await populate(f, mode)
    const db = new Database(f.filename, { readonly: true })
    try {
      const report = await scanDataIntegrity({ db, ...f.source })
      expect(report).toMatchObject({ complete: true, truncated: false })
      expect(report.domains).toContainEqual({ domain: 'diary', issueCount: 0, status: 'clean' })
      expect(report.issues.filter(issue => issue.domain === 'diary')).toEqual([])
      expect(JSON.stringify(report)).not.toContain(seeded.diaryAttachment)
      expect(migrationEligibility(report).completeExportAvailable).toBe(true)
    } finally { db.close() }
  })

  it('preserves v1 enrollment backup coverage without surfacing it in the report', async () => {
    const f = await fixture(temp, false)
    const { diaryAttachment: id } = await populate(f, 'protected')
    const job = await mkdtemp(path.join(f.workspace, 'diary-enrollment-backup-'))
    const archive = path.join(job, 'checkpoint.nuvyn-enrollment-backup')
    const ownership = await acquireInstanceWriterOwnership(f.source.vault, f.source.data)
    const db = new Database(f.filename, { readonly: true })
    try {
      const capture = await captureLegacyCheckpointEvidence(f.source, db, job, signal)
      expect(capture.integrity.issues.filter(issue => issue.domain === 'diary')).toEqual([])
      const backup = await writePreEnrollmentBackup(capture, archive, job, password, signal)
      expect(backup.findings.filter(issue => issue.domain === 'diary')).toEqual([{
        domain: 'diary', code: 'diary-attachment-encrypted-content-unverified', resource: `attachment/${id}`,
        status: 'unverified', severity: 'informational', occurrences: 1,
      }])
      const stage = await mkdtemp(path.join(f.workspace, 'stage-diary-enrollment-backup-'))
      const restored = await stagePreEnrollmentBackup(archive, stage, password, signal)
      expect(restored.manifest.findings).toEqual(backup.findings)
    } finally { db.close(); await ownership.release() }
  })

  it.each(['file version', 'file minimum', 'file maximum', 'metadata version', 'metadata minimum', 'metadata maximum'] as const)(
    'agrees on invalid Diary attachment %s across scan and migration validation',
    async field => {
      const f = await fixture()
      const { diaryAttachment: id } = await populate(f, 'protected')
      const captured = await captureSnapshot(f.source, await mkdtemp(path.join(f.workspace, 'diary-candidate-')), signal)
      const data = path.join(captured.root, 'data')
      const db = new Database(path.join(data, 'nuvyn.db'))
      const file = path.join(data, 'diary-attachments', id)
      const size = field.endsWith('minimum') ? 28 : field.endsWith('maximum') ? 20 * 1024 ** 2 + 30 : 30
      const envelope = Buffer.alloc(size)
      envelope[0] = field.endsWith('version') ? 2 : 1
      const entries = captured.manifest.entries.map(entry => entry.kind === 'file'
        && entry.name === `data/diary-attachments/${id}` && field.startsWith('file') ? { ...entry, size } : entry)
      try {
        if (field.startsWith('file')) await writeFile(file, envelope)
        else db.prepare('UPDATE diary_day_attachments SET encrypted_metadata = ? WHERE id = ?').run(envelope, id)
        const report = await scanDataIntegrity({ db, data, vault: path.join(captured.root, 'vault'), vaultKey: captured.manifest.sourceVaultKey })
        expect(report.issues.filter(issue => issue.domain === 'diary')).toEqual([
          expect.objectContaining({ code: 'diary-attachment-envelope-invalid', severity: 'critical' }),
        ])
        expect(migrationEligibility(report).completeExportAvailable).toBe(false)
        expect(migrationEligibility(report).partialExportAvailable).toBe(false)
      } finally { db.close() }
      await expect(validateDatabase(data, entries, captured.manifest.sourceVaultKey, undefined, captured.manifest.hiddenDirectoryBindings))
        .rejects.toThrow('diary-attachment-envelope-invalid')
    },
  )

  describe('with an explicitly approved missing encrypted Diary attachment', () => {
    const roots: string[] = []
    let f: Awaited<ReturnType<typeof fixture>>
    let manifest: Awaited<ReturnType<typeof exportPackage>>

    // Export already authenticates its output. As with partial Note packages,
    // prepare the real archive once and independently verify it in the test.
    beforeAll(async () => {
      f = await fixture(roots)
      const { diaryAttachment: id } = await populate(f, 'protected')
      await rm(path.join(f.source.data, 'diary-attachments', id))
      const db = new Database(f.filename)
      let missingId: string
      try {
        const report = await scanDataIntegrity({ db, ...f.source })
        const eligibility = migrationEligibility(report)
        expect(eligibility).toMatchObject({ completeExportAvailable: false, partialExportAvailable: true })
        expect(eligibility.allowedMissing).toEqual([
          expect.objectContaining({ domain: 'diary', code: 'diary-attachment-missing', resource: `attachment/${id}` }),
        ])
        missingId = eligibility.allowedMissing[0]!.id
      } finally { db.close() }
      manifest = await exportPackage({ ...f, password, signal, confirmedPartialIssueIds: [missingId] })
      expect(manifest).toMatchObject({ completeness: 'partial' })
    })
    afterAll(async () => removeFixtures(roots))

    it('independently verifies the declared missing Diary attachment', async () => {
      expect(await verifyPackage(f.output, f.workspace, password, signal)).toEqual(manifest)
    })
  })

  it('blocks missing Diary attachments with invalid metadata', async () => {
    const f = await fixture()
    const { diaryAttachment: id } = await populate(f, 'protected')
    await rm(path.join(f.source.data, 'diary-attachments', id))
    const sourceDb = new Database(f.filename)
    try {
      sourceDb.prepare('UPDATE diary_day_attachments SET encrypted_metadata = ? WHERE id = ?')
        .run(Buffer.alloc(30, 2), id)
      const report = await scanDataIntegrity({ db: sourceDb, ...f.source })
      expect(migrationEligibility(report)).toMatchObject({ completeExportAvailable: false, partialExportAvailable: false })
      expect(report.issues).toContainEqual(expect.objectContaining({ code: 'diary-attachment-envelope-invalid' }))
    } finally { sourceDb.close() }
  })

  it('rejects a noncanonical attachment ID and a pending lifecycle in both scans and database validation', async () => {
    const f = await fixture()
    const { diaryAttachment: id } = await populate(f, 'protected')
    const captured = await captureSnapshot(f.source, await mkdtemp(path.join(f.workspace, 'diary-candidate-')), signal)
    const data = path.join(captured.root, 'data')
    const db = new Database(path.join(data, 'nuvyn.db'))
    const scan = () => scanDataIntegrity({ db, data, vault: path.join(captured.root, 'vault'), vaultKey: captured.manifest.sourceVaultKey })
    const validate = () => validateDatabase(data, captured.manifest.entries, captured.manifest.sourceVaultKey,
      undefined, captured.manifest.hiddenDirectoryBindings)
    try {
      db.prepare("UPDATE diary_day_attachments SET status = 'deleting' WHERE id = ?").run(id)
      expect((await scan()).issues).toContainEqual(expect.objectContaining({ code: 'diary-attachment-transition-pending' }))
      await expect(validate()).rejects.toThrow('pending-cross-store-operation')
      db.prepare("UPDATE diary_day_attachments SET id = ?, status = 'attached' WHERE id = ?")
        .run('a'.repeat(36), id)
      expect((await scan()).issues).toContainEqual(expect.objectContaining({ code: 'diary-attachment-id-invalid' }))
      await expect(validate()).rejects.toThrow('diary-attachment-id-invalid')
    } finally { db.close() }
  })

  it('retains missing, unreadable, malformed, unsafe and in-flight attachment findings', async () => {
    const f = await fixture()
    const { diaryAttachment: id, encrypted } = await populate(f, 'protected')
    const file = path.join(f.source.data, 'diary-attachments', id)
    const db = new Database(f.filename)
    try {
      const expectDiaryIssue = async (code: string, severity: string) => {
        const report = await scanDataIntegrity({ db, ...f.source })
        expect(report.issues.filter(issue => issue.domain === 'diary')).toEqual([
          expect.objectContaining({ code, severity, occurrences: 1 }),
        ])
        expect(migrationEligibility(report).completeExportAvailable).toBe(false)
      }
      await writeFile(file, Buffer.concat([Buffer.from([0]), encrypted.subarray(1)]))
      await expectDiaryIssue('diary-attachment-envelope-invalid', 'critical')
      await rm(file)
      await expectDiaryIssue('diary-attachment-missing', 'missing-data')
      await mkdir(file)
      await expectDiaryIssue('diary-attachment-unverifiable', 'critical')
      await rm(file, { recursive: true })
      await writeFile(file, encrypted)
      db.prepare("UPDATE diary_day_attachments SET status = 'deleting' WHERE id = ?").run(id)
      await expectDiaryIssue('diary-attachment-transition-pending', 'critical')
      db.prepare("UPDATE diary_day_attachments SET id = '../invalid', status = 'attached' WHERE id = ?").run(id)
      await expectDiaryIssue('diary-attachment-id-invalid', 'critical')
    } finally { db.close() }
  })
})

describe('Instance Migration Phase 2A', () => {
  describe.each(['standard', 'protected'] as const)('%s Diary round trip', mode => {
    const suiteRoots: string[] = []
    async function prepare() {
      const f = await fixture(suiteRoots)
      const seeded = await populate(f, mode)
      const file = Buffer.from('independent fixture image for active registration')
      const active = 'attachments/images/' + randomUUID() + '.png'
      await mkdir(path.join(f.source.vault, 'attachments/images'), { recursive: true })
      await writeFile(path.join(f.source.vault, active), file)
      const sourceDb = new Database(f.filename)
      const trash = sourceDb.prepare('SELECT * FROM attachment_trash').get() as { path: string; resource_id: string }
      try {
        await registerNoteImage(sourceDb, f.source.vault, active)
        sourceDb.exec("INSERT INTO note_image_identity SELECT vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime FROM attachment_trash; INSERT INTO hidden_note_directories VALUES ('0','0','0')")
        // Completed history is intentionally not a live physical binding.
        sourceDb.prepare("INSERT INTO attachment_trash SELECT ?,vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime,recycled_at,2,'restored' FROM attachment_trash WHERE id=?").run(randomUUID(), seeded.trashId)
      } finally { sourceDb.close() }
      git(f.source.vault, 'init')
      git(f.source.vault, 'add', 'inbox/sample.md')
      git(f.source.vault, 'commit', '-m', 'fixture history')
      const original = allAuthoritativeRows(f.filename)
      await exportPackage({ ...f, password, signal })
      const inputHash = sha(await readFile(f.output))
      return { f, seeded, file, active, trash, original, inputHash }
    }

    let prepared: Awaited<ReturnType<typeof prepare>>
    // Export a real package in setup so the staging case measures restore, not
    // two additional scrypt derivations and Git fixture setup.
    beforeAll(async () => { prepared = await prepare() })
    afterAll(async () => { await removeFixtures(suiteRoots) })

    it('stages and validates the package without changing source storage', async () => {
      const { f, seeded, file, active, trash, original, inputHash } = prepared
      const result = await stageRestorePackage(f.output, f.workspace, password, signal, {})
      expect(result).toMatchObject({ result: 'restore-staged', schemaVersion: SCHEMA_VERSION,
        activeImages: 1, recycledImages: 1, hiddenDirectories: 1, unresolvedHiddenDirectories: 1 })
      const vault = path.join(result.directory, 'vault')
      const data = path.join(result.directory, 'data')
      const filename = path.join(data, 'nuvyn.db')
      expect(git(vault, 'rev-parse', 'HEAD')).toBe(git(f.source.vault, 'rev-parse', 'HEAD'))
      expect(await readFile(path.join(vault, 'inbox/sample.md'), 'utf8')).toBe(seeded.note)
      expect((await readFile(path.join(data, 'diary-attachments', seeded.diaryAttachment))).equals(seeded.encrypted)).toBe(true)
      expect(sha(await readFile(f.output))).toBe(inputHash)
      expect(allAuthoritativeRows(f.filename)).toEqual(original)
      const rebindingTables = new Set(['note_image_identity', 'attachment_trash', 'hidden_note_directories'])
      for (const [table, rows] of Object.entries(allAuthoritativeRows(filename))) {
        if (!rebindingTables.has(table)) expect(rows, table).toEqual(original[table])
      }
      const db = new Database(filename)
      try {
        expect(db.prepare('SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL').pluck().get()).toBe(0)
        const physical = await lstat(path.join(vault, active), { bigint: true })
        expect(db.prepare('SELECT * FROM note_image_identity WHERE path=?').get(active)).toMatchObject({
          vault_key: attachmentVaultKey(vault), dev: String(physical.dev), ino: String(physical.ino), mtime: String(physical.mtimeNs), sha256: sha(file),
        })
        const visibility = readNoteVisibility(db)
        expect(visibility.documentHidden('inbox/sample', 'doc')).toBe(true)
        expect(await visibility.directoryHidden('literature/hidden-empty', path.join(vault, 'literature/hidden-empty'))).toBe(true)
        expect(await visibility.directoryHidden('literature', path.join(vault, 'literature'))).toBe(false)
        expect(db.prepare("SELECT vault_key FROM attachment_trash WHERE state='restored'").pluck().get()).toBe(attachmentVaultKey(f.source.vault))
        const bin = new AttachmentTrash(db, vault)
        expect(bin.list('', 0, 10).items).toMatchObject([{ id: seeded.trashId, resourceId: trash.resource_id }])
        if (mode === 'standard') {
          // Use the actual quarantine recovery path, not a mocked attachment projection.
          // Windows dev supports directory sync with verified identity fallback.
          vi.stubEnv('NODE_ENV', 'development')
          try { await bin.restore(seeded.trashId) } finally { vi.unstubAllEnvs() }
          expect((await readFile(path.join(vault, trash.path))).toString()).toBe('fixture image bytes')
        }
      } finally { db.close() }
      await expect(stageRestorePackage(f.output, f.workspace, password, signal, {})).rejects.toThrow('restore-staging-not-empty')
    })
  })

  describe('target validation with an authenticated fixture', () => {
    const suiteRoots: string[] = []
    let encryptedFixture: Buffer
    let originalSource: string
    let originalSourceHash: string
    beforeAll(async () => {
      const f = await fixture(suiteRoots)
      await populate(f, 'standard')
      await exportPackage({ ...f, password, signal })
      encryptedFixture = await readFile(f.output)
      originalSource = f.filename
      originalSourceHash = sha(await readFile(originalSource))
    })
    afterAll(async () => { await removeFixtures(suiteRoots) })

    it.each(['wrong password', 'damaged tag', 'wrong target key', 'cancelled'] as const)(
      'discards the candidate for %s without changing the source', async scenario => {
        const f = await fixture()
        await writeFile(f.output, encryptedFixture)
        const original = sha(await readFile(f.filename))
        if (scenario === 'wrong password') {
          await expect(stageRestorePackage(f.output, f.workspace, Buffer.from('wrong-password-only'), signal, {}))
            .rejects.toThrow('package-authentication-failed')
        } else if (scenario === 'damaged tag') {
          const damaged = f.output + '.damaged'
          const encrypted = await readFile(f.output)
          encrypted[encrypted.length - 1] = encrypted[encrypted.length - 1]! ^ 1
          await writeFile(damaged, encrypted)
          await expect(stageRestorePackage(damaged, f.workspace, password, signal, {}))
            .rejects.toThrow('package-authentication-failed')
        } else if (scenario === 'wrong target key') {
          await expect(stageRestorePackage(f.output, f.workspace, password, signal,
            { NUVYN_MASTER_KEY: Buffer.alloc(32, 8).toString('base64') })).rejects.toThrow('restore-target-master-key-mismatch')
        } else {
          await expect(stageRestorePackage(f.output, f.workspace, password, AbortSignal.abort(new Error('cancel-fixture')), {}))
            .rejects.toThrow('cancel-fixture')
        }
        expect(await readdir(f.workspace)).toEqual([])
        expect(sha(await readFile(f.filename))).toBe(original)
        expect(sha(await readFile(originalSource))).toBe(originalSourceHash)
      },
    )

    it('accepts an explicit target key matching the encrypted package', async () => {
      const f = await fixture()
      await writeFile(f.output, encryptedFixture)
      const matching = await stageRestorePackage(f.output, f.workspace, password, signal,
        { NUVYN_MASTER_KEY: Buffer.alloc(32, 1).toString('base64') })
      expect(matching.result).toBe('restore-staged')
    })
  })
})

describe.runIf(process.platform === 'linux' && !!process.getuid?.())('Instance Migration Phase 2B package integration', () => {
  const suiteRoots: string[] = []
  let source: Awaited<ReturnType<typeof fixture>>
  let examples: Awaited<ReturnType<typeof populate>>
  let parent: string
  const projectId = randomUUID()
  const recycledBoard = randomUUID()
  beforeAll(async () => {
    source = await fixture(suiteRoots)
    examples = await populate(source, 'standard')
    const projectsDb = new Database(source.filename)
    try {
      new SqliteBoardRepository(projectsDb).createBoardWithScene(recycledBoard, 'Related recycled board', 1, null, createCanonicalEmptyBoardScene())
      projectsDb.prepare('UPDATE boards SET deleted_at=? WHERE id=?').run(2, recycledBoard)
      projectsDb.prepare("INSERT INTO note_recent_access SELECT id, 100 FROM documents WHERE path = 'inbox/sample'").run()
      expect(projectsDb.prepare('SELECT opened_at FROM note_recent_access').pluck().all()).toEqual([100])
      projectsDb.prepare("INSERT INTO projects (id,name,description,pinned,created_at,updated_at) VALUES (?, 'Exported project', 'Only references', 1, 1, 1)").run(projectId)
      projectsDb.prepare("INSERT INTO project_references VALUES (?, 'board', ?, 1)").run(projectId, recycledBoard)
      if (!createLedgerRepository(projectsDb).getSettings()) {
        createLedgerService(projectsDb, createLedgerRepository(projectsDb))
          .createSettings({ baseCurrency: 'CNY', timezone: 'Asia/Shanghai' }, 'restore-budget-settings')
      }
      projectsDb.prepare("INSERT INTO ledger_budget_amounts (cycle_start, kind, amount_minor) VALUES ('2026-12-01', 'default', 300000), ('2027-01-15', 'cycle', 0)").run()
      projectsDb.prepare("INSERT INTO ledger_budget_cycle_config (ledger_id, start_day) VALUES (1, 15)").run()
      const budget = createLedgerBudgetService(projectsDb, () => Date.parse('2026-12-22T00:00Z'))
      const preview = budget.previewStartDay(15)
      expect(budget.change({ kind: 'start-day', startDay: 15, previewToken: preview.previewToken }))
        .toMatchObject({ cycle: { start: '2026-12-15', end: '2027-01-14' }, overrideConflict: null, budgetMinor: 300000 })
      expect((await scanDataIntegrity({ db: projectsDb, ...source.source, signal })).issues
        .filter(issue => issue.code.startsWith('project-reference-'))).toEqual([])
    } finally { projectsDb.close() }
    await exportPackage({ ...source, password, signal })
    // Cloud /tmp can be tmpfs. Use the persistent checkout mount only for a
    // dedicated generated test directory, not for any real storage.
    parent = await mkdtemp(path.join(process.cwd(), '.cutover-integration-test-'))
    suiteRoots.push(parent)
  })
  afterAll(async () => { await removeFixtures(suiteRoots) })

  async function destination() {
    const target = await mkdtemp(path.join(parent, 'instance-'))
    const vaultParent = path.join(target, 'vault-parent')
    const dataParent = path.join(target, 'data-parent')
    const workspace = path.join(target, 'workspace')
    const control = path.join(target, 'control')
    for (const dir of [vaultParent, dataParent, workspace, control]) await mkdir(dir, { mode: 0o700 })
    const roots = { vault: path.join(vaultParent, 'vault'), data: path.join(dataParent, 'data') }
    for (const dir of Object.values(roots)) {
      await mkdir(dir, { mode: 0o700 })
      await writeFile(path.join(dir, 'old.txt'), 'synthetic target')
    }
    const input = path.join(target, 'copy.nuvyn')
    await writeFile(input, await readFile(source.output))
    return { input, workspace, control, roots, signal, targetKeyEnv: {}, password, stoppedAndIsolatedConfirmed: true }
  }

  it('authenticates, publishes the new pair and rebinds attachments to the actual final root', async () => {
    const f = await destination()
    vi.stubEnv(RESTORE_CONTROL_ENV, f.control)
    try {
      const original = sha(await readFile(f.input))
      const sourceData = sha(await readFile(source.filename))
      const result = await applyOfflineRestore(f)
      expect(result).toEqual({ result: 'restored', schemaVersion: SCHEMA_VERSION, activeImages: 0, recycledImages: 1 })
      expect(sha(await readFile(f.input))).toBe(original)
      expect(sha(await readFile(source.filename))).toBe(sourceData)
      expect(await readdir(f.workspace)).toEqual([])
      expect(await readFile(path.join(f.roots.vault, 'inbox/sample.md'), 'utf8')).toBe(examples.note)
      for (const root of Object.values(f.roots)) {
        expect(await readFile(path.join(cutoverSlot(root), 'previous/old.txt'), 'utf8')).toBe('synthetic target')
      }
      const db = new Database(path.join(f.roots.data, 'nuvyn.db'), { readonly: true, fileMustExist: true })
      try {
        const actual = await lstat(path.join(f.roots.vault, '.nuvyn/attachment-trash', examples.trashId + '.png'), { bigint: true })
        expect(db.prepare('SELECT vault_key,dev,ino,mtime,state FROM attachment_trash WHERE id=?').get(examples.trashId))
          .toEqual({ vault_key: attachmentVaultKey(f.roots.vault), dev: String(actual.dev), ino: String(actual.ino),
            mtime: String(actual.mtimeNs), state: 'trashed' })
        expect(db.prepare('SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL').pluck().get()).toBe(0)
        expect(db.prepare('SELECT id, name, pinned FROM projects').all()).toEqual([{ id: projectId, name: 'Exported project', pinned: 1 }])
        expect(db.prepare('SELECT project_id, kind, target_id FROM project_references').all())
          .toEqual([{ project_id: projectId, kind: 'board', target_id: recycledBoard }])
        expect(db.prepare('SELECT deleted_at FROM boards WHERE id=?').pluck().get(recycledBoard)).toBe(2)
        expect(db.prepare('SELECT cycle_start, kind, amount_minor FROM ledger_budget_amounts ORDER BY cycle_start').all())
          .toEqual([{ cycle_start: '2026-12-01', kind: 'default', amount_minor: 300000 }, { cycle_start: '2027-01-15', kind: 'cycle', amount_minor: 0 }])
        expect(db.prepare('SELECT ledger_id, start_day FROM ledger_budget_cycle_config').all())
          .toEqual([{ ledger_id: 1, start_day: 15 }])
        const restoredBudget = createLedgerBudgetService(db, () => Date.parse('2026-12-22T00:00Z'))
        expect(restoredBudget.readCurrent()).toMatchObject({ cycle: { start: '2026-12-15', end: '2027-01-14' }, overrideConflict: null, budgetMinor: 300000 })
        expect(restoredBudget.read('2027-01-15')).toMatchObject({ source: 'cycle', budgetMinor: 0 })
        expect(db.prepare('SELECT d.path, r.opened_at FROM note_recent_access r JOIN documents d ON d.id = r.document_id').all())
          .toEqual([{ path: 'inbox/sample', opened_at: 100 }])
        expect(await readNoteVisibility(db).directoryHidden('literature/hidden-empty', path.join(f.roots.vault, 'literature/hidden-empty'))).toBe(true)
      } finally { db.close() }
      await expect(recoverOfflineRestore(f.roots, true)).resolves.toEqual({ result: 'committed' })
    } finally { vi.unstubAllEnvs() }
  })

  it('rotates browser identity for each installation of the same package and preserves it through recovery', async () => {
    const seen = new Set(['legacy'])
    for (let i = 0; i < 2; i++) {
      const f = await destination()
      vi.stubEnv(RESTORE_CONTROL_ENV, f.control)
      try {
        await applyOfflineRestore(f)
        const generation = () => {
          const db = new Database(path.join(f.roots.data, 'nuvyn.db'), { readonly: true, fileMustExist: true })
          try { return readInstanceGeneration(db) } finally { db.close() }
        }
        const installed = generation()
        expect(seen.has(installed)).toBe(false)
        seen.add(installed)
        await expect(recoverOfflineRestore(f.roots, true)).resolves.toEqual({ result: 'committed' })
        expect(generation()).toBe(installed)
      } finally { vi.unstubAllEnvs() }
    }
  })

  it('refuses an active instance and leaves the old pair untouched on authentication failure', async () => {
    const f = await destination()
    vi.stubEnv(RESTORE_CONTROL_ENV, f.control)
    try {
      const running = await acquireRuntimeInstanceWriterOwnership(f.roots.vault, f.roots.data)
      try { await expect(applyOfflineRestore(f)).rejects.toMatchObject({ code: 'HISTORY_VAULT_WRITER_ACTIVE' }) }
      finally { expect(await running.release()).toBe(true) }
      await expect(applyOfflineRestore({ ...f, password: Buffer.from('wrong-fixture-password') }))
        .rejects.toThrow('package-authentication-failed')
      for (const root of Object.values(f.roots)) {
        expect(await readFile(path.join(root, 'old.txt'), 'utf8')).toBe('synthetic target')
        await expect(lstat(cutoverSlot(root))).rejects.toMatchObject({ code: 'ENOENT' })
      }
      expect(await readdir(f.workspace)).toEqual([])
    } finally { vi.unstubAllEnvs() }
  })
})

describe('Phase C package pairing', () => {
  const suiteRoots: string[] = []
  let f: Awaited<ReturnType<typeof fixture>>
  let output: string
  let identity: Awaited<ReturnType<typeof import('../migration/enrollLegacy.js').enrollFromKnownBackup>>

  beforeAll(async () => {
    f = await fixture(suiteRoots, false)
    const ownership = await acquireInstanceWriterOwnership(f.source.vault, f.source.data)
    const db = new Database(f.filename, { readonly: true, fileMustExist: true })
    try {
      const job = await mkdir(path.join(f.workspace, 'legacy-fixture'), { mode: 0o700 }).then(() => path.join(f.workspace, 'legacy-fixture'))
      try {
        const captured = await captureLegacyEnrollmentEvidence(f.source, db, job, signal)
        // Genuine legacy wire shape, built from scratch; no changing the
        // version or adding an identity to an existing signed package.
        const tar = pack()
        const writing = encryptArchive(tar, f.output, password, signal)
        const add = async (header: Parameters<typeof tar.entry>[0], body?: Buffer) =>
          new Promise<void>((resolve, reject) => tar.entry(header, body, error => error ? reject(error) : resolve()))
        await add({ name: 'manifest.json' }, Buffer.from(JSON.stringify({
          ...captured.manifest, version: 1, format: 'nuvyn-instance', packageId: randomUUID(),
        })))
        for (const e of captured.manifest.entries) {
          if (e.kind === 'directory') await add({ name: e.name, type: 'directory' })
          else await add({ name: e.name, type: 'file' }, await readFile(path.join(captured.root, e.name)))
        }
        tar.finalize()
        await writing
      } finally { await rm(job, { recursive: true, force: true }) }
    } finally { db.close(); await ownership.release() }
    const { enrollFromKnownBackup } = await import('../migration/enrollLegacy.js')
    identity = await enrollFromKnownBackup({ ...f, input: f.output, password, signal })
    expect(identity.origin).toBe('verified-backup')
    output = path.join(path.dirname(f.output), 'paired.nuvyn')
    expect(await exportPackage({ ...f, output, password, signal })).toMatchObject({ version: 3, pairing: identity })
  })
  afterAll(() => removeFixtures(suiteRoots))

  it('rejects a distinct legacy Vault before writing even a single marker', async () => {
    const { enrollFromKnownBackup } = await import('../migration/enrollLegacy.js')
    const { PAIRING_VAULT_PATH } = await import('../migration/pairing.js')
    const different = await fixture(temp, false)
    await writeFile(path.join(different.source.vault, 'inbox/unrelated.md'), '# Unrelated')
    await expect(enrollFromKnownBackup({ ...different, input: f.output, password, signal }))
      .rejects.toMatchObject({ code: 'storage-pairing-backup-differs' })
    await expect(lstat(path.join(different.source.vault, PAIRING_VAULT_PATH))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('blocks full export for a healthy but unpaired legacy instance', async () => {
    const unpaired = await fixture(temp, false)
    await expect(exportPackage({ ...unpaired, password, signal })).rejects.toMatchObject({ code: 'storage-pairing-required' })
    await expect(lstat(unpaired.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('retains independent verification for a legacy package', async () => {
    // Keep long, independent validations in separate jobs and give the
    // staging test its own directory even if verification is interrupted.
    const workspace = await mkdtemp(path.join(path.dirname(f.workspace), 'verify-legacy-'))
    expect(await verifyPackage(f.output, workspace, password, signal)).toMatchObject({ version: 1 })
  })

  it('retains independent verification for a Phase C package', async () => {
    const workspace = await mkdtemp(path.join(path.dirname(f.workspace), 'verify-paired-'))
    expect(await verifyPackage(output, workspace, password, signal)).toMatchObject({ version: 3, pairing: identity })
  })

  it('keeps the pair intact when staging changes the physical Vault path', async () => {
    const { inspectStoragePairing } = await import('../migration/pairing.js')
    const workspace = await mkdtemp(path.join(path.dirname(f.workspace), 'stage-paired-'))
    const staged = await stageRestorePackage(output, workspace, password, signal, {})
    expect(staged.result).toBe('restore-staged')
    const db = new Database(path.join(staged.directory, 'data', 'nuvyn.db'), { readonly: true })
    try {
      expect(await inspectStoragePairing(db, path.join(staged.directory, 'vault'))).toEqual({ state: 'paired', identity })
    } finally { db.close() }
  })
})

describe('Phase D trusted standalone checkpoint pairing', () => {
  async function checkpointFixture(options: { missingNote?: boolean; missingImage?: boolean; foreign?: number;
    invalid?: 'pending' | 'corrupt' | 'unsafe-path' | 'unknown-schema' | 'foreign-keys' } = {}, roots = temp) {
    const f = await fixture(roots, false)
    f.source.vault = await realpath(f.source.vault)
    if (!options.missingNote) await writeFile(path.join(f.source.vault, 'inbox/checkpoint.md'), '# Checkpoint\n')
    // Build the synthetic checkpoint rows without committing each seed change
    // to the runner's disk. Serialize once, then exercise enrollment against
    // two real, independent on-disk databases with normal durability settings.
    const sourceDb = new Database(migratedDatabaseBytes())
    let standalone: Buffer
    try {
      sourceDb.prepare('INSERT INTO documents(id,path,title,created_at,updated_at) VALUES(?,?,?,?,?)')
        .run('checkpoint-note', options.invalid === 'unsafe-path' ? 'inbox/../other' : 'inbox/checkpoint', 'Checkpoint', 1, 1)
      const addImage = sourceDb.prepare(`INSERT INTO note_image_identity
        (vault_key,path,resource_id,mime_type,byte_size,sha256,dev,ino,mtime) VALUES (?,?,?,?,?,?,?,?,?)`)
      function register(vaultKey: string) {
        const id = randomUUID()
        addImage.run(vaultKey, 'attachments/images/' + id + '.png', id, 'image/png', 5, sha('image'), '1', '2', '3')
      }
      sourceDb.transaction(() => {
        if (options.missingImage) register(attachmentVaultKey(f.source.vault))
        for (let index = 0; index < (options.foreign ?? 0); index++) register(sha('other-vault-' + index))
      })()
      if (options.invalid === 'pending') sourceDb.prepare("INSERT INTO note_batch_journal VALUES(1,'fixture','{}')").run()
      if (options.invalid === 'unknown-schema') sourceDb.exec('CREATE TABLE unknown_test_table(id INTEGER)')
      if (options.invalid === 'foreign-keys') {
        sourceDb.pragma('foreign_keys = OFF')
        sourceDb.prepare('INSERT INTO document_tags(document_id,tag_id) VALUES(?,?)').run('nonexistent-note', 99999)
      }
      standalone = options.invalid === 'corrupt' ? Buffer.alloc(4096, 1) : sourceDb.serialize()
    } finally { sourceDb.close() }
    const directory = await mkdtemp(path.join(os.tmpdir(), 'nuvyn-trusted-checkpoint-'))
    roots.push(directory)
    const copiedData = path.join(directory, 'data')
    await mkdir(copiedData, { mode: 0o700 })
    await Promise.all([
      cp(f.source.vault, path.join(directory, 'vault'), { recursive: true }),
      writeFile(f.filename, standalone),
      writeFile(path.join(copiedData, 'nuvyn.db'), standalone, { flag: 'wx', mode: 0o600 }),
    ])
    const { digest } = await fingerprintPairingCheckpoint(directory, signal)
    return { ...f, signal, checkpoint: directory, trustedDigest: digest }
  }

  describe('pre-enrollment recovery checkpoint', () => {
    const roots: string[] = []
    let archive: string
    let workspace: string
    let findings: Awaited<ReturnType<typeof writePreEnrollmentBackup>>['findings']
    let unchanged = false
    let unpaired = false

    // Generate one sealed fixture for independent consumers. Each test still
    // exercises its own real scrypt authentication and archive validation.
    beforeAll(async () => {
      const f = await checkpointFixture({ missingNote: true, foreign: 2 }, roots)
      workspace = f.workspace
      await writeFile(path.join(f.source.vault, 'inbox/retained.md'), '# Retained')
      const job = await mkdtemp(path.join(workspace, 'pre-enroll-'))
      archive = path.join(job, 'checkpoint.nuvyn-enrollment-backup')
      const ownership = await acquireInstanceWriterOwnership(f.source.vault, f.source.data)
      const db = new Database(f.filename, { readonly: true, fileMustExist: true })
      try {
        const before = sha(await readFile(f.filename))
        const capture = await captureLegacyCheckpointEvidence(f.source, db, job, signal)
        const result = await writePreEnrollmentBackup(capture, archive, job, password, signal)
        findings = result.findings
        unchanged = sha(await readFile(f.filename)) === before
        unpaired = (await inspectStoragePairing(db, f.source.vault)).state === 'unpaired'
      } finally { db.close(); await ownership.release() }
    })
    afterAll(() => removeFixtures(roots))

    it('extracts a checkpoint offline only to a new, isolated directory', async () => {
      const run = (destination: string) => JSON.parse(execFileSync(process.execPath, [
        '--import', 'tsx', 'server/migration/cli.ts', 'stage-enrollment-backup', '--input', archive,
        '--staging', destination, '--isolated-staging-confirmed', '--password-stdin',
      ], { input: password, encoding: 'utf8', stdio: 'pipe', env: { ...process.env,
        VAULT_DIR: path.dirname(archive), NUVYN_E2E_DB_PATH: path.join(workspace, 'active', 'nuvyn.db') } }))
      const target = path.join(workspace, 'extracted')
      await mkdir(path.join(workspace, 'active'))
      expect(run(target)).toMatchObject({ result: 'enrollment-backup-staged', pairing: 'unpaired', findings: findings.length })
      expect(() => run(target)).toThrow()
      expect(() => run(path.join(path.dirname(archive), 'nested'))).toThrow()
      expect(() => run(path.join(workspace, 'active', 'nested'))).toThrow()
    }, 30000)

    it('seals retained findings without changing or pairing the original storage', async () => {
      expect(findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'document-file-missing' }),
        expect.objectContaining({ code: 'foreign-vault-registration', occurrences: 2 })]))
      expect((await lstat(archive)).size).toBeGreaterThan(52)
      expect(unchanged).toBe(true)
      expect(unpaired).toBe(true)
    })

    it('is not accepted by the formal migration validator', async () => {
      await expect(verifyPackage(archive, workspace, password, signal)).rejects.toMatchObject({ code: 'invalid-package-manifest' })
    })

    it('does not leave a staged copy after failed archive authentication', async () => {
      const stage = await mkdtemp(path.join(workspace, 'wrong-password-'))
      await expect(stagePreEnrollmentBackup(archive, stage, Buffer.from('incorrect-test-password'), signal))
        .rejects.toMatchObject({ code: 'package-authentication-failed' })
      expect(await readdir(stage)).toEqual([])
    })

    it('authenticates and restores retained files and rows without pairing', async () => {
      const stage = await mkdtemp(path.join(workspace, 'restore-isolated-'))
      const recovered = await stagePreEnrollmentBackup(archive, stage, password, signal)
      expect(recovered.manifest).toMatchObject({ format: 'nuvyn-pre-enrollment-backup', version: 1 })
      const copied = new Database(path.join(recovered.root, 'data/nuvyn.db'), { readonly: true, fileMustExist: true })
      try {
        expect(await inspectStoragePairing(copied, path.join(recovered.root, 'vault'))).toEqual({ state: 'unpaired' })
        expect(copied.prepare('SELECT path FROM documents').pluck().all()).toEqual(['inbox/checkpoint'])
        expect(copied.prepare('SELECT count(*) FROM note_image_identity').pluck().get()).toBe(2)
        expect(await readFile(path.join(recovered.root, 'vault/inbox/retained.md'), 'utf8')).toBe('# Retained')
        await expect(lstat(path.join(recovered.root, 'vault/inbox/checkpoint.md'))).rejects.toMatchObject({ code: 'ENOENT' })
      } finally { copied.close() }
    })
  })

  it('does not publish a pre-enrollment backup after source files change', async () => {
    const f = await checkpointFixture({ missingNote: true })
    const job = await mkdtemp(path.join(f.workspace, 'pre-enroll-'))
    const archive = path.join(job, 'checkpoint.nuvyn-enrollment-backup')
    const ownership = await acquireInstanceWriterOwnership(f.source.vault, f.source.data)
    const db = new Database(f.filename, { readonly: true, fileMustExist: true })
    try {
      const capture = await captureLegacyCheckpointEvidence(f.source, db, job, signal)
      await writeFile(path.join(f.source.vault, 'inbox/checkpoint.md'), '# Back')
      await expect(writePreEnrollmentBackup(capture, archive, job, password, signal))
        .rejects.toMatchObject({ code: 'source-changed' })
      expect(await inspectStoragePairing(db, f.source.vault)).toEqual({ state: 'unpaired' })
      await expect(lstat(archive)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { db.close(); await ownership.release() }
  })


  it('preserves committed History Restore journals through enrollment, verified recovery and re-export', async () => {
    const f = await fixture(temp, false)
    f.source.vault = await realpath(f.source.vault)
    const { vault, data } = f.source
    const note = 'inbox/history.md'
    const logical = note.slice(0, -3)
    const raw = '# History restore fixture\n'
    await writeFile(path.join(data, '.nuvyn-master-key'), Buffer.alloc(32, 1).toString('base64') + '\n', { mode: 0o600 })
    git(vault, 'init', '--template=')
    const vaultId = await ensureNuvynVaultId(vault)
    await writeFile(path.join(vault, note), raw)
    const db = new Database(f.filename)
    const restoreRows = (connection: Database.Database) => connection.prepare(`
      SELECT j.*, o.state, o.error_code FROM history_metadata_restore_journal j
      JOIN history_metadata_operations o USING (operation_id) ORDER BY j.operation_id
    `).all()
    let history: unknown[]
    try {
      const id = randomUUID()
      saveDocumentMetadata(db, { id, path: logical, title: 'Historical title' })
      const capture = prepareHistoryMetadataCapture({ db, vaultId, expectedParentSha: null, paths: [note], expectedHashes: { [note]: sha(raw) } })
      git(vault, 'add', note)
      git(vault, 'commit', '-m', 'Capture fixture metadata')
      const commitSha = git(vault, 'rev-parse', 'HEAD')
      await finalizeHistoryMetadataCapture({ db, repoRoot: vault, operationId: capture.operationId, commitSha,
        parentSha: null, treeSha: git(vault, 'rev-parse', 'HEAD^{tree}') })
      markHistoryMetadataCaptureCommitted({ db, operationId: capture.operationId, commitSha })
      for (const title of ['Later edit one', 'Later edit two']) {
        await writeFile(path.join(vault, note), '# ' + title + '\n')
        saveDocumentMetadata(db, { id, path: logical, title })
        await expect(restoreHistoricalDocument({ db, repoRoot: vault, path: note, ref: commitSha }))
          .resolves.toMatchObject({ metadataRestored: true, raw })
      }
      history = restoreRows(db)
      expect(history).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
        state: 'committed', error_code: null, vault_id: vaultId, commit_sha: commitSha, path_at_revision: note,
      })))

      expect(checkDatabase(db)).toBe(SCHEMA_VERSION)
      const pending = async () => (await scanDataIntegrity({ db, vault, data })).issues
        .filter(issue => issue.code === 'cross-store-operation-pending')
      expect(await pending()).toEqual([])
      const idFor = db.prepare('SELECT operation_id FROM history_metadata_restore_journal ORDER BY operation_id LIMIT 1').pluck().get()
      const setState = db.prepare('UPDATE history_metadata_operations SET state = ? WHERE operation_id = ?')
      for (const state of ['recovered', 'aborted']) {
        setState.run(state, idFor)
        expect(checkDatabase(db)).toBe(SCHEMA_VERSION)
      }
      setState.run('committed', idFor)
      for (const sql of [
        ...['prepared', 'compensating', 'ambiguous', 'failed'].map(state => `UPDATE history_metadata_operations SET state = '${state}' WHERE operation_id = ?`),
        "UPDATE history_metadata_operations SET state = 'aborted', error_code = 'HISTORY_METADATA_CONFLICT' WHERE operation_id = ?",
        "UPDATE history_metadata_operations SET error_message = 'unverified' WHERE operation_id = ?",
        "UPDATE history_metadata_operations SET kind = 'capture', commit_sha = NULL WHERE operation_id = ?",
        "UPDATE history_metadata_operations SET vault_id = 'wrong-vault' WHERE operation_id = ?",
        "UPDATE history_metadata_operations SET commit_sha = NULL WHERE operation_id = ?",
        "UPDATE history_metadata_operations SET paths_json = 'invalid' WHERE operation_id = ?",
        "DELETE FROM history_metadata_restore_journal WHERE operation_id = ?",
        "DELETE FROM history_metadata_operations WHERE operation_id = ?",
      ]) {
        db.pragma('foreign_keys = OFF') // Include a legacy orphan, not a cascading delete.
        db.exec('SAVEPOINT invalid_history')
        try {
          db.prepare(sql).run(idFor)
          expect(() => checkDatabase(db)).toThrow('pending-cross-store-operation')
          expect(await pending()).toEqual([expect.objectContaining({
            resource: 'history_metadata_restore_journal', occurrences: 1,
          })])
        } finally { db.exec('ROLLBACK TO invalid_history; RELEASE invalid_history') }
      }
      db.pragma('foreign_keys = ON')
    } finally { db.close() }

    const job = await mkdtemp(path.join(f.workspace, 'history-pre-enrollment-'))
    const backup = path.join(job, 'backup.nuvyn-enrollment-backup')
    const ownership = await acquireInstanceWriterOwnership(vault, data)
    const sourceDb = new Database(f.filename, { readonly: true })
    try {
      const capture = await captureLegacyCheckpointEvidence(f.source, sourceDb, job, signal)
      await writePreEnrollmentBackup(capture, backup, job, password, signal)
    } finally { sourceDb.close(); await ownership.release() }

    const recovered = await stagePreEnrollmentBackup(backup, await mkdtemp(path.join(f.workspace, 'recover-')), password, signal)
    const recoveredDb = new Database(path.join(recovered.root, 'data/nuvyn.db'), { readonly: true })
    try { expect(restoreRows(recoveredDb)).toEqual(history) }
    finally { recoveredDb.close() }

    const checkpoint = path.join(f.root, 'trusted-checkpoint')
    await mkdir(checkpoint, { mode: 0o700 })
    await cp(vault, path.join(checkpoint, 'vault'), { recursive: true })
    await mkdir(path.join(checkpoint, 'data'), { mode: 0o700 })
    for (const name of ['nuvyn.db', '.nuvyn-master-key']) {
      await cp(path.join(data, name), path.join(checkpoint, 'data', name), { preserveTimestamps: true })
    }
    const { digest } = await fingerprintPairingCheckpoint(checkpoint, signal)
    const { identity } = await enrollFromKnownCheckpoint({ ...f, checkpoint, trustedDigest: digest, signal })
    await exportPackage({ ...f, password, signal })
    expect(await verifyPackage(f.output, f.workspace, password, signal)).toMatchObject({ pairing: identity })

    const workspace = await mkdtemp(path.join(f.root, 'restore-history-'))
    const staged = await stageRestorePackage(f.output, workspace, password, signal, {})
    if (staged.result !== 'restore-staged') throw new Error('expected complete restore')
    const restoredSource = { ...f.source, vault: path.join(staged.directory, 'vault'), data: path.join(staged.directory, 'data') }
    const restoredDb = new Database(path.join(restoredSource.data, 'nuvyn.db'), { readonly: true })
    try {
      expect(restoreRows(restoredDb)).toEqual(history)
      expect(await readFile(path.join(restoredSource.vault, note), 'utf8')).toBe(raw)
      expect(await inspectStoragePairing(restoredDb, restoredSource.vault)).toEqual({ state: 'paired', identity })
    } finally { restoredDb.close() }
    const exportedAgain = path.join(path.dirname(f.output), 'restored.nuvyn')
    await exportPackage({ ...f, source: restoredSource, output: exportedAgain, password, signal })
    expect(await verifyPackage(exportedAgain, f.workspace, password, signal)).toMatchObject({ pairing: identity })
  }, 30_000)

  it('enrolls an exact same-checkpoint pair without a v1 package and exports a verified complete package', async () => {
    const f = await checkpointFixture()
    const { identity } = await enrollFromKnownCheckpoint(f)
    expect(identity.origin).toBe('verified-backup')
    expect(await fingerprintPairingCheckpoint(f.checkpoint, signal)).toMatchObject({ digest: f.trustedDigest })
    await exportPackage({ ...f, password })
    expect(await verifyPackage(f.output, f.workspace, password, signal)).toMatchObject({ version: 3, pairing: identity })
  })

  it.each([
    [{ missingNote: true }, [['document-file-missing', 1]], true],
    [{ missingImage: true }, [['registered-image-missing', 1]], true],
    [{ foreign: 2 }, [['foreign-vault-registration', 2], ['foreign-vault-records-retained', 2]], false],
    [{ missingNote: true, foreign: 1697 }, [
      ['document-file-missing', 1], ['foreign-vault-registration', 1697], ['foreign-vault-records-retained', 1697],
    ], false],
  ] as const)('pairs exact historical evidence with retained findings (%j)', async (options, expected, partial) => {
    const f = await checkpointFixture(options)
    const rows = (db: Database.Database) => ({
      documents: db.prepare('SELECT * FROM documents ORDER BY id').all(),
      images: db.prepare('SELECT * FROM note_image_identity ORDER BY vault_key,path').all(),
      trash: db.prepare('SELECT * FROM attachment_trash ORDER BY id').all(),
    })
    const db = new Database(f.filename, { readonly: true })
    try {
      const before = rows(db)
      const integrity = () => scanDataIntegrity({ db, vault: f.source.vault, data: f.source.data })
      const beforeReport = await integrity()
      const { identity, evidence } = await enrollFromKnownCheckpoint(f)
      expect(await inspectStoragePairing(db, f.source.vault)).toEqual({ state: 'paired', identity })
      expect(rows(db)).toEqual(before)
      const afterReport = await integrity()
      const findings = (report: typeof evidence) => report.issues.map(issue => [issue.code, issue.occurrences])
      expect(findings(evidence)).toEqual(expected)
      expect(afterReport.issues).toEqual(beforeReport.issues)
      expect(migrationEligibility(afterReport)).toMatchObject({ completeExportAvailable: false, partialExportAvailable: partial })
      await expect(exportPackage({ ...f, password })).rejects.toMatchObject({
        code: partial ? 'migration-partial-confirmation-required' : 'migration-integrity-blocked',
      })
      await expect(lstat(f.output)).rejects.toMatchObject({ code: 'ENOENT' })
      if (options.missingNote) await expect(lstat(path.join(f.source.vault, 'inbox/checkpoint.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { db.close() }
  }, 25_000)

  it.each([
    ['pending', 'pending-cross-store-operation'],
    ['unknown-schema', 'unknown-database-schema'],
    ['unsafe-path', 'storage-pairing-integrity-blocked'],
    ['foreign-keys', 'database-foreign-key-failed'],
    ['corrupt', 'storage-pairing-not-unpaired'],
  ] as const)('blocks an exact checkpoint with %s, without enrollment', async (invalid, code) => {
    const f = await checkpointFixture({ invalid })
    const original = await readFile(f.filename)
    await expect(enrollFromKnownCheckpoint(f)).rejects.toMatchObject({ code })
    await expect(lstat(path.join(f.source.vault, '.nuvyn/storage-identity.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readFile(f.filename)).equals(original), 'source SQLite bytes must remain unchanged').toBe(true)
    expect(await readdir(f.workspace)).toEqual([])
  })

  it.each(['checkpoint', 'vault', 'sqlite'] as const)('rejects a changed %s without writing pairing', async changed => {
    const f = await checkpointFixture()
    if (changed === 'sqlite') {
      const db = new Database(f.filename)
      try { db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('test.checkpoint', 'changed') }
      finally { db.close() }
    } else {
      const root = changed === 'vault' ? f.source.vault : path.join(f.checkpoint, 'vault')
      await writeFile(path.join(root, 'inbox/checkpoint.md'), '# Changed\n')
    }
    const original = await readFile(f.filename)
    await expect(enrollFromKnownCheckpoint(f)).rejects.toMatchObject({ code: changed === 'checkpoint'
      ? 'storage-pairing-checkpoint-digest-mismatch' : 'storage-pairing-backup-differs' })
    const db = new Database(f.filename, { readonly: true })
    try {
      expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'storage.pairing%'").all()).toEqual([])
    } finally { db.close() }
    expect((await readFile(f.filename)).equals(original), 'source SQLite bytes must remain unchanged').toBe(true)
    await expect(lstat(path.join(f.source.vault, '.nuvyn/storage-identity.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(f.workspace)).toEqual([])
  })

  it.each(['filesystem', 'sqlite'] as const)('rechecks %s after taking the evidence snapshot', async changed => {
    const f = await checkpointFixture({ missingNote: true })
    const original = snapshot.captureLegacyCheckpointEvidence
    const spy = vi.spyOn(snapshot, 'captureLegacyCheckpointEvidence').mockImplementationOnce(async (...args) => {
      const captured = await original(...args)
      if (changed === 'filesystem') await writeFile(path.join(f.source.vault, 'inbox/checkpoint.md'), '# Late write')
      else {
        const external = new Database(f.filename)
        try { external.prepare('UPDATE documents SET title=?').run('Late write') }
        finally { external.close() }
      }
      return captured
    })
    try {
      await expect(enrollFromKnownCheckpoint(f)).rejects.toMatchObject({ code: 'source-changed' })
      const db = new Database(f.filename, { readonly: true })
      try { expect(await inspectStoragePairing(db, f.source.vault)).toEqual({ state: 'unpaired' }) }
      finally { db.close() }
    } finally { spy.mockRestore() }
  })

  it('cannot replace a Vault pairing marker or a conflicting SQLite identity', async () => {
    const f = await checkpointFixture({ missingNote: true })
    const marker = path.join(f.source.vault, '.nuvyn/storage-identity.json')
    await mkdir(path.dirname(marker), { recursive: true })
    const existing = JSON.stringify({ id: randomUUID(), origin: 'verified-backup' }) + '\n'
    await writeFile(marker, existing)
    const db = new Database(f.filename)
    try {
      const setting = JSON.stringify({ id: randomUUID(), origin: 'verified-backup' })
      db.prepare("INSERT INTO settings VALUES ('storage.pairing', ?)").run(setting)
      await expect(enrollFromKnownCheckpoint(f)).rejects.toMatchObject({ code: 'storage-pairing-not-unpaired' })
      expect(db.prepare("SELECT value FROM settings WHERE key LIKE 'storage.pairing%'").pluck().all()).toEqual([setting])
      expect(await readFile(marker, 'utf8')).toBe(existing)
    } finally { db.close() }
  })

  it('rejects evidence from an overlapping location and an unrecorded digest', async () => {
    const f = await checkpointFixture()
    await expect(enrollFromKnownCheckpoint({ ...f, checkpoint: path.dirname(f.source.vault) }))
      .rejects.toMatchObject({ code: 'overlapping-storage' })
    await expect(enrollFromKnownCheckpoint({ ...f, trustedDigest: '' }))
      .rejects.toMatchObject({ code: 'storage-pairing-checkpoint-digest-required' })
  })

  it('refuses to enroll while the live Vault and SQLite writer leases are held', async () => {
    const f = await checkpointFixture()
    const running = await acquireInstanceWriterOwnership(f.source.vault, f.source.data)
    try {
      await expect(enrollFromKnownCheckpoint(f)).rejects.toMatchObject({ code: 'HISTORY_VAULT_WRITER_ACTIVE' })
      expect(await readdir(f.workspace)).toEqual([])
    } finally { expect(await running.release()).toBe(true) }
  })
})
