// Synthetic instances only. Shared by the native and packaged HTTP harnesses.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import { encryptApiKey, decryptApiKey } from '../server/ai/keyEncryption.js'
import { attachmentVaultKey } from '../server/attachments/storageIdentity.js'
import { NoteTtsCache } from '../server/speech/cache.js'
import { registerNoteImage } from '../server/attachments/trash.js'
import { SqliteBoardRepository } from '../server/board/repository.js'
import { wrapDiaryDekWithMasterKey, unwrapDiaryDekWithMasterKey } from '../server/diaryAccess/crypto.js'
import { diaryLifeCrypto } from '../server/diaryAccess/lifeCrypto.js'
import { checkDatabase } from '../server/migration/database.js'
import { createCanonicalEmptyBoardScene } from '../shared/boardProtocol.js'

export async function seedMaintenanceFixture(vault: string, data: string) {
  const git = (at: string, ...args: string[]) => execFileSync('git', ['-C', at, '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  const image = 'attachments/images/' + randomUUID() + '.svg'
  const recycled = 'attachments/images/' + randomUUID() + '.svg'
  const trashId = randomUUID()
  const trashPath = '.nuvyn/attachment-trash/' + trashId + '.svg'
  await mkdir(path.dirname(path.join(vault, image)), { recursive: true })
  await writeFile(path.join(vault, image), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><circle cx="0.5" cy="0.5" r="0.4"/></svg>')
  const imageContent = await readFile(path.join(vault, image), 'utf8')
  await writeFile(path.join(vault, recycled), imageContent)
  await writeFile(path.join(vault, 'literature/reset-fixture.md'), '# Reset fixture\n\n![Fixture](/' + image + ')\n')
  git(vault, 'add', 'literature/reset-fixture.md')
  git(vault, 'commit', '-m', 'Synthetic reset fixture')
  const historyHead = git(vault, 'rev-parse', 'HEAD')
  const oldDb = new Database(path.join(data, 'nuvyn.db'), { fileMustExist: true })
  const metadata = oldDb.prepare("SELECT id,title,created_at FROM documents WHERE path='literature/reset-fixture'").get()
  const owner = oldDb.prepare('SELECT owner_user_id FROM auth_instance WHERE id=1').pluck().get() as number
  const hidden = 'literature/private'
  const date = '2026-12-14'
  const event = { title: 'Fixture event', type: 'milestone', emoji: '📆', description: '', startDate: date, endDate: date,
    recurrence: 'none', allDay: true, showCountdown: false, isPrimary: false, startTime: null, endTime: null }
  const task = { title: 'Fixture todo', dueDate: date, completedAt: null }
  const diaryId = randomUUID()
  const master = Buffer.alloc(32, 72)
  const dek = Buffer.alloc(32, 51)
  try {
    await registerNoteImage(oldDb, vault, image)
    await registerNoteImage(oldDb, vault, recycled)
    await mkdir(path.dirname(path.join(vault, trashPath)), { recursive: true })
    await rename(path.join(vault, recycled), path.join(vault, trashPath))
    oldDb.prepare(`INSERT INTO attachment_trash
      SELECT ?, vault_key, path, resource_id, mime_type, byte_size, sha256, dev, ino, mtime, 1, NULL, 'trashed'
      FROM note_image_identity WHERE path=?`).run(trashId, recycled)
    oldDb.prepare('DELETE FROM note_image_identity WHERE path=?').run(recycled)
    await writeFile(path.join(data, '.nuvyn-master-key'), master.toString('base64') + '\n', { flag: 'wx', mode: 0o600 })
    const wrap = wrapDiaryDekWithMasterKey(master, dek, diaryId)
    const diary = diaryLifeCrypto(dek, diaryId, () => {})
    await mkdir(path.join(vault, hidden))
    const directory = await lstat(path.join(vault, hidden), { bigint: true })
    oldDb.prepare('INSERT INTO hidden_note_directories VALUES(?,?,?)')
      .run(String(directory.dev), String(directory.ino), String(directory.birthtimeNs))
    oldDb.prepare("INSERT INTO ai_profiles(id,name,provider,encrypted_api_key,created_at,updated_at) VALUES('fixture','Fixture','openai',?,1,1)")
      .run(encryptApiKey('synthetic-ci-credential', master))
    oldDb.prepare("INSERT INTO diary_events(owner_user_id,id,start_date,end_date,recurrence,encrypted_fields,created_at,updated_at,version) VALUES(?,'event',?,?,'none',?,1,1,1)")
      .run(owner, date, date, diary.encrypt(event, JSON.stringify([owner, 'event', 'event', 1])))
    oldDb.prepare("INSERT INTO diary_tasks(owner_user_id,id,due_date,encrypted_fields,created_at,updated_at,version) VALUES(?,'todo',?,?,1,1,1)")
      .run(owner, date, diary.encrypt(task, JSON.stringify([owner, 'task', 'todo', 1])))
    // Viewing speech settings alone creates an empty per-user cache.
    await new NoteTtsCache(() => data).usage(owner)
    assert.ok((await lstat(path.join(data, 'cache/tts/user-' + owner))).isDirectory())
    const aad = JSON.stringify([owner, 'day', '2026-12-14', 1])
    oldDb.exec(`INSERT INTO ledger_settings(singleton_id,base_currency,timezone,created_at,updated_at) VALUES(1,'CNY','Asia/Shanghai',1,1)
      ON CONFLICT(singleton_id) DO UPDATE SET base_currency=excluded.base_currency,timezone=excluded.timezone;
      INSERT INTO ledger_accounts(id,name,type,nature,opening_balance_minor,opening_date,currency,created_at,updated_at)
      VALUES('fixture-account','Fixture','cash','asset',123456,'2026-01-01','CNY',1,1);
      INSERT INTO ledger_transactions(id,type,amount_minor,account_id,occurred_at,adjustment_calculated_balance_minor,
        adjustment_target_balance_minor,created_at,updated_at)
      VALUES('fixture-adjustment','adjustment',100,'fixture-account',1,123456,123556,1,1);`)
    new SqliteBoardRepository(oldDb).createBoardWithScene('fixture-board', 'Fixture board', 1, null,
      { ...createCanonicalEmptyBoardScene(), persistentAppState: { viewBackgroundColor: '#abcdef' } })
    oldDb.prepare(`INSERT INTO diary_access_config (id,format_version,access_mode,vault_id,server_wrap_algorithm,
      server_wrap_version,server_wrap_nonce,server_wrapped_dek,server_wrap_tag,created_at,updated_at)
      VALUES(1,1,'standard',?,'aes-256-gcm',1,?,?,?,1,1)`).run(diaryId, wrap.nonce, wrap.wrappedDek, wrap.tag)
    oldDb.prepare('INSERT INTO diary_days VALUES(?,?,?,1,1,1)').run(owner, '2026-12-14', diary.encrypt({ moodId: null, entries: ['fixture diary'] }, aad))
  } finally { oldDb.close(); master.fill(0); dek.fill(0) }

  async function verifyBusiness(restoredVault: string, restoredData: string) {
    assert.equal(git(restoredVault, 'rev-parse', 'HEAD'), historyHead)
    assert.equal(await readFile(path.join(restoredVault, trashPath), 'utf8'), imageContent)
    assert.equal(await readFile(path.join(restoredVault, 'literature/reset-fixture.md'), 'utf8'), '# Reset fixture\n\n![Fixture](/' + image + ')\n')
    const restoredDb = new Database(path.join(restoredData, 'nuvyn.db'), { readonly: true, fileMustExist: true })
    try {
      checkDatabase(restoredDb)
      assert.deepEqual(restoredDb.prepare("SELECT id,title,created_at FROM documents WHERE path='literature/reset-fixture'").get(), metadata)
      assert.equal(restoredDb.prepare('SELECT owner_user_id FROM auth_instance WHERE id=1').pluck().get(), owner)
      const directory = await lstat(path.join(restoredVault, hidden), { bigint: true })
      assert.deepEqual(restoredDb.prepare('SELECT device,inode,birthtime_ns FROM hidden_note_directories').raw().all(),
        [[String(directory.dev), String(directory.ino), String(directory.birthtimeNs)]])
      assert.equal(await readFile(path.join(restoredVault, image), 'utf8'), imageContent)
      for (const [table, file] of [['note_image_identity', image], ['attachment_trash', trashPath]] as const) {
        const stat = await lstat(path.join(restoredVault, file), { bigint: true })
        assert.deepEqual(restoredDb.prepare('SELECT vault_key,dev,ino,mtime FROM ' + table).raw().all(),
          [[attachmentVaultKey(restoredVault), String(stat.dev), String(stat.ino), String(stat.mtimeNs)]])
      }
      assert.equal(new SqliteBoardRepository(restoredDb).getBoard('fixture-board')?.sceneRecord.scene.persistentAppState.viewBackgroundColor, '#abcdef')
      assert.equal(restoredDb.prepare("SELECT opening_balance_minor + amount_minor FROM ledger_accounts a JOIN ledger_transactions t ON t.account_id=a.id WHERE t.id='fixture-adjustment'").pluck().get(), 123556)
      assert.equal(restoredDb.prepare("SELECT title FROM documents WHERE path='literature/reset-fixture'").pluck().get(), 'Reset fixture')
      assert.equal(restoredDb.prepare("SELECT opening_balance_minor FROM ledger_accounts WHERE id='fixture-account'").pluck().get(), 123456)
      assert.equal(restoredDb.prepare("SELECT amount_minor FROM ledger_transactions WHERE id='fixture-adjustment'").pluck().get(), 100)
      assert.equal(restoredDb.prepare("SELECT title FROM boards WHERE id='fixture-board'").pluck().get(), 'Fixture board')
      assert.equal(restoredDb.prepare('SELECT path FROM note_image_identity').pluck().get(), image)
      assert.equal(restoredDb.prepare("SELECT path FROM attachment_trash WHERE id=? AND state='trashed'").pluck().get(trashId), recycled)
      const wrap = restoredDb.prepare('SELECT * FROM diary_access_config WHERE id=1').get() as {
        vault_id: string; server_wrap_nonce: Buffer; server_wrapped_dek: Buffer; server_wrap_tag: Buffer
      }
      const innerKey = Buffer.from((await readFile(path.join(restoredData, '.nuvyn-master-key'), 'utf8')).trim(), 'base64')
      const savedDek = unwrapDiaryDekWithMasterKey(innerKey, {
        vaultId: wrap.vault_id, nonce: wrap.server_wrap_nonce,
        wrappedDek: wrap.server_wrapped_dek, tag: wrap.server_wrap_tag,
      })
      try {
        assert.ok(innerKey.equals(Buffer.alloc(32, 72)))
        const encrypted = restoredDb.prepare("SELECT encrypted_api_key FROM ai_profiles WHERE id='fixture' AND provider='openai'").pluck().get() as string
        assert.equal(decryptApiKey(encrypted, innerKey), 'synthetic-ci-credential')
        const life = diaryLifeCrypto(savedDek, wrap.vault_id, () => {})
        for (const [table, kind, id, fields] of [['diary_events', 'event', 'event', event], ['diary_tasks', 'task', 'todo', task]] as const) {
          const ciphertext = restoredDb.prepare('SELECT encrypted_fields FROM ' + table + ' WHERE owner_user_id=? AND id=? AND version=1').pluck().get(owner, id) as Buffer
          assert.deepEqual(life.decrypt(ciphertext, JSON.stringify([owner, kind, id, 1])), fields)
        }
        const row = restoredDb.prepare('SELECT owner_user_id, encrypted_fields FROM diary_days').get() as { owner_user_id: number; encrypted_fields: Buffer }
        assert.deepEqual(life.decrypt(row.encrypted_fields,
          JSON.stringify([row.owner_user_id, 'day', '2026-12-14', 1])), { moodId: null, entries: ['fixture diary'] })
      } finally { savedDek.fill(0); innerKey.fill(0) }
    } finally { restoredDb.close() }
  }
  await verifyBusiness(vault, data)
  return { image, trashPath, verifyBusiness }
}
