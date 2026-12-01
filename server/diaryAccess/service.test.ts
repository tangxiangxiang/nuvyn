import Database from 'better-sqlite3'
import { randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { applyMigrations, LATEST_SCHEMA_VERSION } from '../db.js'
import { KdfGuard } from '../auth/kdfGuard.js'
import { AuthRateLimiter } from '../auth/rateLimit.js'
import { SCRYPT_KEY_BYTES, SCRYPT_MAXMEM, SCRYPT_N, SCRYPT_P, SCRYPT_R, SCRYPT_SALT_BYTES } from '../auth/password.js'
import { encryptDiaryBody } from './body.js'
import { deriveDiaryKek, unwrapDiaryDek, wrapDiaryDek } from './crypto.js'
import {
  DIARY_ACCESS_CAPABILITY_HEADER,
  DiaryAccessService,
  readDiaryAccessCapability,
  type DiaryAccessServiceOptions,
  type DiaryBodyOperation,
} from './service.js'

const PASSWORD = 'diary-access-test-password'
const VAULT_ID = 'test-vault-01'
const TEST_MASTER_KEY = Buffer.alloc(SCRYPT_KEY_BYTES, 0x5a)

function masterKeyOptions() {
  return {
    getExistingMasterKey: () => Buffer.from(TEST_MASTER_KEY),
    getOrCreateMasterKey: () => Buffer.from(TEST_MASTER_KEY),
  }
}

function makeService(
  db: Database.Database,
  now = 1_700_000_000_000,
  vaultId = VAULT_ID,
  resolveAuthSession: (sessionId: number) => { valid: boolean; expiresAt?: number } = () => ({
    valid: true,
    expiresAt: now + 60_000,
  }),
  options: Pick<DiaryAccessServiceOptions, 'unwrapDek' | 'getExistingMasterKey' | 'getOrCreateMasterKey'> = {},
): DiaryAccessService {
  return new DiaryAccessService({
    db,
    kdfGuard: new KdfGuard({ concurrency: 1, maxQueue: 2, maxQueueWaitMs: 10_000 }),
    now: () => now,
    getVaultId: () => vaultId,
    resolveAuthSession,
    ...options,
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

describe('D8.1 Diary access foundation', () => {
  it('accepts the canonical capability header', () => {
    const capability = 'test-capability'
    expect(readDiaryAccessCapability(new Headers({ [DIARY_ACCESS_CAPABILITY_HEADER]: capability }))).toBe(capability)
    expect(readDiaryAccessCapability(new Headers())).toBeUndefined()
  })

  it('starts uninitialized, stores only wrapped key material, and unlocks with an in-memory capability', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const service = makeService(db)

    await expect(service.status(7)).resolves.toEqual({ state: 'UNINITIALIZED', mode: 'standard' })
    const setup = await service.setup(7, PASSWORD)
    expect(setup.state).toBe('UNLOCKED')
    expect(setup.capability).not.toContain(PASSWORD)
    await expect(service.status(7, setup.capability)).resolves.toMatchObject({ state: 'UNLOCKED', mode: 'protected' })
    expect(service.isCapabilityValid(7, setup.capability)).toBe(true)
    expect(service.isCapabilityValid(8, setup.capability)).toBe(false)

    const row = db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get() as Record<string, unknown>
    expect(row).toBeTruthy()
    expect(row.password).toBeUndefined()
    expect(row.kek).toBeUndefined()
    expect(row.dek).toBeUndefined()
    expect(row.wrapped_dek).toBeTruthy()

    await service.lock(7)
    await expect(service.status(7, setup.capability)).resolves.toMatchObject({ state: 'LOCKED', mode: 'protected' })
    db.close()
  })

  it('rejects a wrong password and loses unlocked state on a new process owner', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const first = makeService(db)
    await first.setup(7, PASSWORD)

    await expect(first.unlock(7, 'wrong-diary-password')).rejects.toMatchObject({
      code: 'diary-access-invalid-password',
      status: 401,
    })

    const restarted = makeService(db)
    await expect(restarted.status(7)).resolves.toMatchObject({ state: 'LOCKED', mode: 'protected' })
    const unlocked = await restarted.unlock(7, PASSWORD)
    await expect(restarted.status(7, unlocked.capability)).resolves.toMatchObject({ state: 'UNLOCKED', mode: 'protected' })
    db.close()
  })

  it('keeps the persisted cryptographic identity authoritative after Vault relocation', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const oldVaultId = '08b028093bdd'
    const relocatedVaultId = 'dfd3fdaaacda'
    const context = {
      documentId: 'relocated-diary-document',
      logicalPath: 'diary/2026-09-17',
    }
    const original = makeService(db, 1_700_000_000_000, oldVaultId)
    const setup = await original.setup(7, PASSWORD)
    let originalBody!: Buffer
    await original.withBodyOperation(7, setup.capability, (operation) => {
      originalBody = operation.encrypt('# before relocation\n', context)
    })
    await original.lock(7)

    const relocated = makeService(db, 1_700_000_000_000, relocatedVaultId)
    await expect(relocated.status(7)).resolves.toMatchObject({ state: 'LOCKED', mode: 'protected' })
    const unlocked = await relocated.unlock(7, PASSWORD)
    expect(unlocked.state).toBe('UNLOCKED')

    const restored = await relocated.withBodyOperation(7, unlocked.capability, (operation) =>
      operation.decrypt(originalBody, context))
    expect(restored).toMatchObject({ raw: '# before relocation\n', encrypted: true })

    const writtenAfterRelocation = await relocated.withBodyOperation(7, unlocked.capability, (operation) => {
      const encrypted = operation.encrypt('# after relocation\n', context)
      return operation.decrypt(encrypted, context)
    })
    expect(writtenAfterRelocation).toMatchObject({ raw: '# after relocation\n', encrypted: true })
    expect(db.prepare('SELECT vault_id FROM diary_access_config WHERE id = 1').get()).toEqual({ vault_id: oldVaultId })
    db.close()
  })

  it('migrates existing v60 Diary access rows as Protected Mode without changing their password envelope', async () => {
    const db = new Database(':memory:')
    applyMigrations(db, 60)
    const salt = randomBytes(SCRYPT_SALT_BYTES)
    const dek = randomBytes(SCRYPT_KEY_BYTES)
    const guard = new KdfGuard({ concurrency: 1, maxQueue: 2, maxQueueWaitMs: 10_000 })
    const kek = await deriveDiaryKek(PASSWORD, salt, guard)
    const envelope = wrapDiaryDek(kek, dek, VAULT_ID)
    const context = { documentId: 'pre-upgrade-diary', logicalPath: 'diary/2026-01-01' }
    const encoded = encryptDiaryBody('preserved', { ...context, vaultId: VAULT_ID }, dek)
    db.prepare(`
      INSERT INTO diary_access_config (
        id, format_version, kdf_algorithm, kdf_version, kdf_n, kdf_r, kdf_p,
        kdf_maxmem, salt, wrap_algorithm, wrap_version, wrap_nonce, wrapped_dek,
        wrap_tag, vault_id, created_at, updated_at
      ) VALUES (1, 1, 'scrypt', 1, ?, ?, ?, ?, ?, 'aes-256-gcm', 1, ?, ?, ?, ?, 1, 1)
    `).run(SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_MAXMEM, salt, envelope.nonce, envelope.wrappedDek, envelope.tag, VAULT_ID)
    kek.fill(0)

    applyMigrations(db)
    expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(LATEST_SCHEMA_VERSION)
    const migrated = db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get() as Record<string, unknown>
    expect(migrated.access_mode).toBe('protected')
    expect(migrated.wrapped_dek).toEqual(envelope.wrappedDek)
    expect(migrated.server_wrapped_dek).toBeNull()

    const service = makeService(db)
    await expect(service.status(7)).resolves.toMatchObject({ state: 'LOCKED', mode: 'protected' })
    const unlocked = await service.unlock(7, PASSWORD)
    await expect(service.withBodyOperation(7, unlocked.capability, (operation) => operation.decrypt(encoded, context)))
      .resolves.toMatchObject({ raw: 'preserved', encrypted: true })
    dek.fill(0)
    db.close()
  })

  it('initializes new Diaries in Standard Mode and recovers the same DEK after a service restart', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const options = masterKeyOptions()
    const first = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, options)
    expect(first.accessPolicy(7)).toEqual({ mode: 'standard' })
    const initialized = await first.initializeStandard(7)
    expect(initialized).toMatchObject({ state: 'UNLOCKED', mode: 'standard' })
    const context = { documentId: 'standard-diary', logicalPath: 'diary/2026-01-02' }
    const ciphertext = await first.withBodyOperation(7, initialized.capability, (operation) => operation.encrypt('same key', context))
    await first.lock(7)

    const restarted = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, options)
    const resumed = await restarted.status(7)
    expect(resumed).toMatchObject({ state: 'UNLOCKED', mode: 'standard' })
    await expect(restarted.withBodyOperation(7, resumed.capability, (operation) => operation.decrypt(ciphertext!, context)))
      .resolves.toMatchObject({ raw: 'same key', encrypted: true })
    db.close()
  })

  it('fails closed when a Standard Mode Diary cannot access its original server master key', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const options = masterKeyOptions()
    const first = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, options)
    const initialized = await first.initializeStandard(7)
    const context = { documentId: 'missing-master-key', logicalPath: 'diary/2026-01-03' }
    const ciphertext = await first.withBodyOperation(7, initialized.capability, (operation) => operation.encrypt('preserved ciphertext', context))

    const unavailable = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, {
      getExistingMasterKey: () => undefined,
      getOrCreateMasterKey: () => { throw new Error('must not replace a missing key') },
    })
    await expect(unavailable.status(7)).rejects.toMatchObject({ code: 'diary-access-unavailable', status: 503 })
    expect(unavailable.accessPolicy(7)).toEqual({ mode: 'standard' })

    const restored = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, options)
    const resumed = await restored.status(7)
    await expect(restored.withBodyOperation(7, resumed.capability, (operation) => operation.decrypt(ciphertext!, context)))
      .resolves.toMatchObject({ raw: 'preserved ciphertext', encrypted: true })
    db.close()
  })

  it('rewraps one DEK from Protected to Standard and removes the password envelope', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const options = masterKeyOptions()
    const service = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, options)
    const protectedSession = await service.setup(7, PASSWORD)
    const remembered = service.rememberDevice(7, protectedSession.capability)
    const originalConfig = db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get() as Record<string, unknown>
    const context = { documentId: 'rewrap-diary', logicalPath: 'diary/2026-02-03' }
    const ciphertext = await service.withBodyOperation(7, protectedSession.capability, (operation) => operation.encrypt('not rewritten', context))

    await expect(service.changeAccessMode(7, 'standard', 'wrong-diary-access-password'))
      .rejects.toMatchObject({ code: 'diary-access-invalid-password', status: 401 })
    expect(service.isCapabilityValid(7, protectedSession.capability)).toBe(true)
    expect(service.resumeRememberedDevice(7, remembered.token)).toEqual(protectedSession)
    expect(db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get()).toEqual(originalConfig)

    await expect(service.changeAccessMode(7, 'standard', PASSWORD)).resolves.toEqual({ mode: 'standard' })
    expect(service.isCapabilityValid(7, protectedSession.capability)).toBe(false)
    const row = db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get() as Record<string, unknown>
    expect(row.access_mode).toBe('standard')
    expect(row.salt).toBeNull()
    expect(row.wrapped_dek).toBeNull()
    expect(row.server_wrapped_dek).toBeTruthy()
    await expect(service.unlock(7, PASSWORD)).rejects.toMatchObject({ code: 'diary-access-invalid-state' })

    const status = await service.status(7)
    await expect(service.withBodyOperation(7, status.capability, (operation) => operation.decrypt(ciphertext!, context)))
      .resolves.toMatchObject({ raw: 'not rewritten', encrypted: true })
    db.close()
  })

  it('applies the existing unlock rate limit to password reverification before disabling Protected Mode', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const now = 1_700_000_000_000
    const limiter = new AuthRateLimiter({ threshold: 1, baseRetryMs: 1_000, now: () => now })
    const service = new DiaryAccessService({
      db,
      kdfGuard: new KdfGuard({ concurrency: 1, maxQueue: 2, maxQueueWaitMs: 10_000 }),
      now: () => now,
      getVaultId: () => VAULT_ID,
      resolveAuthSession: () => ({ valid: true, expiresAt: now + 60_000 }),
      getExistingMasterKey: masterKeyOptions().getExistingMasterKey,
      getOrCreateMasterKey: masterKeyOptions().getOrCreateMasterKey,
      unlockLimiter: limiter,
    })
    const protectedSession = await service.setup(7, PASSWORD)
    const originalConfig = db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get() as Record<string, unknown>

    await expect(service.changeAccessMode(7, 'standard', 'wrong-diary-access-password'))
      .rejects.toMatchObject({ code: 'diary-access-rate-limited', status: 429, retryAfterMs: 1_000 })
    await expect(service.changeAccessMode(7, 'standard', PASSWORD))
      .rejects.toMatchObject({ code: 'diary-access-rate-limited', status: 429 })
    expect(service.isCapabilityValid(7, protectedSession.capability)).toBe(true)
    expect(db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get()).toEqual(originalConfig)
    db.close()
  })

  it('preserves the password envelope when a verified Protected-to-Standard conversion fails', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const options = masterKeyOptions()
    const configured = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, options)
    const protectedSession = await configured.setup(7, PASSWORD)
    const originalConfig = db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get()
    const unavailable = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, {
      ...options,
      getOrCreateMasterKey: () => { throw new Error('master key unavailable') },
    })

    await expect(unavailable.changeAccessMode(7, 'standard', PASSWORD))
      .rejects.toMatchObject({ code: 'diary-access-unavailable', status: 503 })
    expect(unavailable.accessPolicy(7)).toEqual({ mode: 'protected' })
    expect(db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get()).toEqual(originalConfig)
    expect(configured.isCapabilityValid(7, protectedSession.capability)).toBe(true)
    db.close()
  })

  it('rewraps the same Standard DEK under a new password and revokes automatic access', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const options = masterKeyOptions()
    const service = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, options)
    const standard = await service.initializeStandard(7)
    const context = { documentId: 'rewrap-back-diary', logicalPath: 'diary/2026-02-04' }
    const ciphertext = await service.withBodyOperation(7, standard.capability, (operation) => operation.encrypt('still encrypted', context))

    await expect(service.changeAccessMode(7, 'protected', PASSWORD)).resolves.toEqual({ mode: 'protected' })
    expect(service.isCapabilityValid(7, standard.capability)).toBe(false)
    await expect(service.status(7)).resolves.toMatchObject({ state: 'LOCKED', mode: 'protected' })
    await expect(service.unlock(7, 'another-diary-password'))
      .rejects.toMatchObject({ code: 'diary-access-invalid-password' })
    const protectedSession = await service.unlock(7, PASSWORD)
    await expect(service.withBodyOperation(7, protectedSession.capability, (operation) => operation.decrypt(ciphertext!, context)))
      .resolves.toMatchObject({ raw: 'still encrypted', encrypted: true })

    const row = db.prepare('SELECT * FROM diary_access_config WHERE id = 1').get() as Record<string, unknown>
    expect(row.access_mode).toBe('protected')
    expect(row.server_wrapped_dek).toBeNull()
    expect(row.wrapped_dek).toBeTruthy()
    db.close()
  })

  it('waits for active Diary operations before changing the access mode and rejects new leases', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const service = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, masterKeyOptions())
    const standard = await service.initializeStandard(7)
    const hold = deferred<void>()
    const entered = deferred<void>()
    const active = service.withBodyOperation(7, standard.capability, async (operation) => {
      entered.resolve()
      await hold.promise
      operation.assertCurrent()
      return 'finished'
    })
    await entered.promise
    let changed = false
    const transition = service.changeAccessMode(7, 'protected', PASSWORD).then((value) => {
      changed = true
      return value
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(changed).toBe(false)
    await expect(service.withBodyOperation(7, standard.capability, () => 'new lease')).resolves.toBeNull()
    hold.resolve()
    await expect(active).resolves.toBe('finished')
    await expect(transition).resolves.toEqual({ mode: 'protected' })
    expect(changed).toBe(true)
    db.close()
  })

  it('rejects an automatic Standard grant queued before the switch to Protected', async () => {
    const db = new Database(':memory:')
    try {
      applyMigrations(db)
      const service = makeService(db, undefined, VAULT_ID, undefined, masterKeyOptions())
      await service.initializeStandard(7)
      const queued = service.status(8)
      const rejected = expect(queued).rejects.toMatchObject({ code: 'diary-access-issuance-invalidated' })
      await service.changeAccessMode(7, 'protected', PASSWORD)
      await rejected
      await expect(service.status(8)).resolves.toMatchObject({ mode: 'protected', state: 'LOCKED' })
    } finally {
      db.close()
    }
  })

  it.each(['logout', 'expiry', 'abort'] as const)('preserves protection when %s interrupts password verification', async (interruption) => {
    const db = new Database(':memory:')
    try {
      applyMigrations(db)
      const now = 1_700_000_000_000
      let auth = { valid: true, expiresAt: now + 60_000 }
      const started = deferred<void>()
      const result = deferred<Buffer>()
      const keys = masterKeyOptions()
      const getOrCreateMasterKey = vi.fn(keys.getOrCreateMasterKey)
      const service = makeService(db, now, VAULT_ID, () => auth, {
        ...keys, getOrCreateMasterKey,
        unwrapDek: () => { started.resolve(); return result.promise },
      })
      await service.setup(7, PASSWORD)
      const before = db.prepare('SELECT * FROM diary_access_config').get()
      const controller = new AbortController()
      const change = service.changeAccessMode(7, 'standard', PASSWORD, controller.signal)
      const check = expect(change).rejects.toMatchObject({
        code: interruption === 'abort' ? 'diary-access-unavailable' : 'diary-access-auth-session-invalid',
      })
      await started.promise
      if (interruption === 'logout') {
        auth = { ...auth, valid: false }
        await service.invalidateAuthSession(7)
      } else if (interruption === 'expiry') {
        auth = { ...auth, expiresAt: now }
      } else {
        controller.abort()
      }
      result.resolve(Buffer.alloc(SCRYPT_KEY_BYTES, 0x42))
      await check
      expect(getOrCreateMasterKey).not.toHaveBeenCalled()
      expect(db.prepare('SELECT * FROM diary_access_config').get()).toEqual(before)
    } finally {
      db.close()
    }
  })

  it('rejects a concurrent policy update and discards a delayed Protected unlock', async () => {
    const db = new Database(':memory:')
    try {
      applyMigrations(db)
      const keys = masterKeyOptions()
      const service = makeService(db, undefined, VAULT_ID, undefined, keys)
      await service.setup(7, PASSWORD)
      const started = deferred<void>()
      const releaseUnlock = deferred<void>()
      const unwrap = vi.fn<typeof unwrapDiaryDek>()
        .mockImplementationOnce(async (...args) => {
          const dek = await unwrapDiaryDek(...args)
          started.resolve()
          await releaseUnlock.promise
          return dek
        })
        .mockImplementation(unwrapDiaryDek)
      // A new process has no live capabilities, but uses the same wrapped DEK.
      const restarted = makeService(db, undefined, VAULT_ID, undefined, { ...keys, unwrapDek: unwrap })
      const pending = restarted.unlock(8, PASSWORD)
      const unlockRejected = expect(pending).rejects.toMatchObject({ code: 'diary-access-issuance-invalidated' })
      await started.promise
      const transition = restarted.changeAccessMode(7, 'standard', PASSWORD)
      await expect(restarted.changeAccessMode(8, 'protected', PASSWORD))
        .rejects.toMatchObject({ code: 'diary-access-invalid-state' })
      await expect(transition).resolves.toEqual({ mode: 'standard' })
      releaseUnlock.resolve()
      await unlockRejected
      await expect(restarted.status(8)).resolves.toMatchObject({ mode: 'standard', state: 'UNLOCKED' })
    } finally {
      db.close()
    }
  })

  it('does not overwrite a concurrently initialized singleton', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const first = makeService(db)
    const second = makeService(db)
    const [a, b] = await Promise.allSettled([
      first.setup(7, PASSWORD),
      second.setup(8, `${PASSWORD}-other`),
    ])
    expect([a.status, b.status].filter((status) => status === 'fulfilled')).toHaveLength(1)
    expect([a.status, b.status].filter((status) => status === 'rejected')).toHaveLength(1)
    expect(db.prepare('SELECT COUNT(*) AS count FROM diary_access_config').get()).toEqual({ count: 1 })
    db.close()
  })

  it('fails closed for malformed KDF, format, and persisted vault identity', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const service = makeService(db)
    await service.setup(7, PASSWORD)

    db.prepare('UPDATE diary_access_config SET kdf_n = ? WHERE id = 1').run(1)
    await expect(service.status(7)).rejects.toMatchObject({
      code: 'diary-access-unavailable',
      status: 503,
    })

    db.prepare('UPDATE diary_access_config SET kdf_n = ?, format_version = ? WHERE id = 1')
      .run(32_768, 99)
    await expect(service.status(7)).rejects.toMatchObject({
      code: 'diary-access-unavailable',
      status: 503,
    })

    db.prepare('UPDATE diary_access_config SET format_version = ?, vault_id = ? WHERE id = 1')
      .run(1, '')
    await expect(service.status(7)).rejects.toMatchObject({
      code: 'diary-access-unavailable',
      status: 503,
    })

    db.prepare('UPDATE diary_access_config SET vault_id = ?, wrapped_dek = ? WHERE id = 1')
      .run(VAULT_ID, Buffer.alloc(1))
    await expect(service.status(7)).rejects.toMatchObject({
      code: 'diary-access-unavailable',
      status: 503,
    })
    db.close()
  })

  it('uses a fresh random wrapping nonce for each key-wrap operation', () => {
    const kek = randomBytes(SCRYPT_KEY_BYTES)
    const dek = randomBytes(SCRYPT_KEY_BYTES)
    const first = wrapDiaryDek(kek, dek, VAULT_ID)
    const second = wrapDiaryDek(kek, dek, VAULT_ID)
    expect(first.nonce).toHaveLength(12)
    expect(second.nonce).toHaveLength(12)
    expect(second.nonce.equals(first.nonce)).toBe(false)
    kek.fill(0)
    dek.fill(0)
  })

  it('waits for an active body lease before reporting a successful lock', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const service = makeService(db)
    const unlocked = await service.setup(7, PASSWORD)
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const operation = service.withBodyOperation(7, unlocked.capability, async (body) => {
      body.assertCurrent()
      await hold
      body.assertCurrent()
      return 'completed'
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    let lockSettled = false
    const lock = Promise.resolve(service.lock(7)).then((result) => {
      lockSettled = true
      return result
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(lockSettled).toBe(false)
    release()
    await expect(operation).resolves.toBe('completed')
    await expect(lock).resolves.toEqual({ state: 'LOCKED' })
    expect(service.isCapabilityValid(7, unlocked.capability)).toBe(false)
    db.close()
  })

  it('waits for logout quiescence while allowing the current body response to finish', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const service = makeService(db)
    const unlocked = await service.setup(7, PASSWORD)
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const bodyResponse = service.withBodyOperation(7, unlocked.capability, async (body) => {
      body.assertCurrent()
      await hold
      body.assertCurrent()
      return 'plaintext-conflict-or-body-response'
    })
    await new Promise<void>((resolve) => setImmediate(resolve))

    let logoutSettled = false
    const logout = service.invalidateAuthSession(7).then(() => {
      logoutSettled = true
    })
    expect(service.isCapabilityValid(7, unlocked.capability)).toBe(false)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(logoutSettled).toBe(false)

    release()
    await expect(bodyResponse).resolves.toBe('plaintext-conflict-or-body-response')
    await logout
    expect(logoutSettled).toBe(true)
    expect(service.isCapabilityValid(7, unlocked.capability)).toBe(false)
    db.close()
  })

  it('keeps capability replacement behind the same-session body lease boundary', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const service = makeService(db)
    const unlocked = await service.setup(7, PASSWORD)
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const active = service.withBodyOperation(7, unlocked.capability, async (body) => {
      await hold
      body.assertCurrent()
      return 'completed'
    })
    await new Promise<void>((resolve) => setImmediate(resolve))

    let replacementSettled = false
    const replacement = service.unlock(7, PASSWORD).then((result) => {
      replacementSettled = true
      return result
    })
    await vi.waitFor(() => {
      expect(service.isCapabilityValid(7, unlocked.capability)).toBe(false)
    }, { timeout: 5_000 })
    expect(replacementSettled).toBe(false)

    release()
    await expect(active).resolves.toBe('completed')
    const next = await replacement
    expect(next.capability).not.toBe(unlocked.capability)
    expect(next.epoch).toBeGreaterThan(unlocked.epoch)
    expect(service.isCapabilityValid(7, next.capability)).toBe(true)
    db.close()
  })

  it('quiesces an active lease when capability expiry is observed', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    let now = 1_700_000_000_000
    const service = new DiaryAccessService({
      db,
      kdfGuard: new KdfGuard({ concurrency: 1, maxQueue: 2, maxQueueWaitMs: 10_000 }),
      now: () => now,
      getVaultId: () => VAULT_ID,
      resolveAuthSession: () => ({ valid: true, expiresAt: now + 10_000 }),
    })
    const unlocked = await service.setup(7, PASSWORD)
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const active = service.withBodyOperation(7, unlocked.capability, async (body) => {
      await hold
      body.assertCurrent()
      return 'completed-before-expiry-finalization'
    })
    await new Promise<void>((resolve) => setImmediate(resolve))

    now = 1_700_000_000_001
    expect(service.isCapabilityValid(7, unlocked.capability)).toBe(true)
    now = 1_700_000_010_000
    expect(service.isCapabilityValid(7, unlocked.capability)).toBe(false)
    release()
    await expect(active).resolves.toBe('completed-before-expiry-finalization')
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(service.isCapabilityValid(7, unlocked.capability)).toBe(false)
    db.close()
  })

  it('does not allow a captured body operation to outlive its callback', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const service = makeService(db)
    const unlocked = await service.setup(7, PASSWORD)
    let captured!: DiaryBodyOperation
    await expect(service.withBodyOperation(7, unlocked.capability, (body) => {
      captured = body
      body.assertCurrent()
      return 'done'
    })).resolves.toBe('done')

    expect(captured.isCurrent()).toBe(false)
    expect(() => captured.assertCurrent()).toThrowError(expect.objectContaining({
      code: 'diary-access-invalid-state',
    }))
    db.close()
  })

  it('keeps session quiescence isolated between sessions', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const service = makeService(db)
    const first = await service.setup(7, PASSWORD)
    const second = await service.unlock(8, PASSWORD)
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const active = service.withBodyOperation(7, first.capability, async (body) => {
      await hold
      body.assertCurrent()
      return 'session-a'
    })
    await new Promise<void>((resolve) => setImmediate(resolve))

    const logoutA = service.invalidateAuthSession(7)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(service.isCapabilityValid(7, first.capability)).toBe(false)
    expect(service.isCapabilityValid(8, second.capability)).toBe(true)
    const sessionB = await service.withBodyOperation(8, second.capability, () => 'session-b')
    expect(sessionB).toBe('session-b')

    release()
    await expect(active).resolves.toBe('session-a')
    await logoutA
    expect(service.isCapabilityValid(8, second.capability)).toBe(true)
    db.close()
  })

  it('fails closed when auth is invalidated during KDF and expires capabilities per session', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    let now = 1_700_000_000_000
    const valid = new Map<number, boolean>([[7, true], [8, true]])
    const expiresAt = new Map<number, number>([[7, now + 10_000], [8, now + 20_000]])
    const service = makeService(db, now, VAULT_ID, (sessionId) => ({
      valid: valid.get(sessionId) === true,
      expiresAt: expiresAt.get(sessionId),
    }))
    const first = await service.setup(7, PASSWORD)
    const second = await service.unlock(8, PASSWORD)

    await service.lock(7)
    const pending = service.unlock(7, PASSWORD)
    valid.set(7, false)
    await expect(pending).rejects.toMatchObject({
      code: 'diary-access-auth-session-invalid',
      status: 401,
    })
    expect(service.isCapabilityValid(7, first.capability)).toBe(false)
    expect(service.isCapabilityValid(8, second.capability)).toBe(true)

    now += 20_001
    // The service clock is captured by makeService, so create a second owner
    // over the same config to prove absolute auth-session expiry cleanup.
    const expiring = new DiaryAccessService({
      db,
      kdfGuard: new KdfGuard({ concurrency: 1, maxQueue: 2, maxQueueWaitMs: 10_000 }),
      now: () => now,
      getVaultId: () => VAULT_ID,
      resolveAuthSession: (sessionId) => ({
        valid: valid.get(sessionId) === true,
        expiresAt: expiresAt.get(sessionId),
      }),
    })
    await expect(expiring.unlock(8, PASSWORD)).rejects.toMatchObject({
      code: 'diary-access-auth-session-invalid',
    })
    db.close()
  })

  it('does not publish a paused unlock after an explicit lock and zeroizes its unpublished DEK', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const paused = deferred<Buffer>()
    const unwrap = vi.fn<typeof unwrapDiaryDek>(() => paused.promise)
    const service = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, { unwrapDek: unwrap })
    await service.setup(7, PASSWORD)
    await service.lock(7)

    const pending = service.unlock(7, PASSWORD)
    await vi.waitFor(() => expect(unwrap).toHaveBeenCalledOnce())

    const lock = service.lock(7)
    const unpublishedDek = randomBytes(SCRYPT_KEY_BYTES)
    paused.resolve(unpublishedDek)

    await expect(pending).rejects.toMatchObject({
      code: 'diary-access-issuance-invalidated',
      status: 409,
    })
    await expect(lock).resolves.toEqual({ state: 'LOCKED' })
    expect(unpublishedDek.every((byte) => byte === 0)).toBe(true)
    await expect(service.status(7)).resolves.toMatchObject({ state: 'LOCKED', mode: 'protected' })
    db.close()
  })

  it('does not republish a paused unlock after auth logout invalidates its session', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const paused = deferred<Buffer>()
    const unwrap = vi.fn<typeof unwrapDiaryDek>(() => paused.promise)
    const service = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, { unwrapDek: unwrap })
    await service.setup(7, PASSWORD)
    await service.lock(7)

    const pending = service.unlock(7, PASSWORD)
    await vi.waitFor(() => expect(unwrap).toHaveBeenCalledOnce())

    const logout = service.invalidateAuthSession(7)
    const unpublishedDek = randomBytes(SCRYPT_KEY_BYTES)
    paused.resolve(unpublishedDek)

    await expect(pending).rejects.toMatchObject({
      code: 'diary-access-issuance-invalidated',
      status: 409,
    })
    await expect(logout).resolves.toBeUndefined()
    expect(unpublishedDek.every((byte) => byte === 0)).toBe(true)
    await expect(service.status(7)).resolves.toMatchObject({ state: 'LOCKED', mode: 'protected' })
    db.close()
  })

  it('does not republish a paused unlock after capability expiry invalidates its session', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    let now = 1_700_000_000_000
    const paused = deferred<Buffer>()
    const unwrap = vi.fn<typeof unwrapDiaryDek>(() => paused.promise)
    const service = new DiaryAccessService({
      db,
      kdfGuard: new KdfGuard({ concurrency: 1, maxQueue: 2, maxQueueWaitMs: 10_000 }),
      now: () => now,
      getVaultId: () => VAULT_ID,
      resolveAuthSession: () => ({ valid: true, expiresAt: now + 60_000 }),
      unwrapDek: unwrap,
    })
    const initial = await service.setup(7, PASSWORD)
    const pending = service.unlock(7, PASSWORD)
    await vi.waitFor(() => expect(unwrap).toHaveBeenCalledOnce())

    now += 60_000
    expect(service.isCapabilityValid(7, initial.capability)).toBe(false)
    const unpublishedDek = randomBytes(SCRYPT_KEY_BYTES)
    paused.resolve(unpublishedDek)

    await expect(pending).rejects.toMatchObject({
      code: 'diary-access-issuance-invalidated',
      status: 409,
    })
    expect(unpublishedDek.every((byte) => byte === 0)).toBe(true)
    await expect(service.status(7)).resolves.toMatchObject({ state: 'LOCKED', mode: 'protected' })
    db.close()
  })

  it('makes concurrent same-session unlocks deterministic: the newest issuance wins', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const older = deferred<Buffer>()
    const newer = deferred<Buffer>()
    const unwrap = vi.fn<typeof unwrapDiaryDek>()
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise)
    const service = makeService(db, 1_700_000_000_000, VAULT_ID, undefined, { unwrapDek: unwrap })
    const initial = await service.setup(7, PASSWORD)

    const olderUnlock = service.unlock(7, PASSWORD)
    const newerUnlock = service.unlock(7, PASSWORD)
    await vi.waitFor(() => expect(unwrap).toHaveBeenCalledTimes(2))

    const newerDek = randomBytes(SCRYPT_KEY_BYTES)
    newer.resolve(newerDek)
    const current = await newerUnlock
    expect(current.capability).not.toBe(initial.capability)
    expect(service.isCapabilityValid(7, current.capability)).toBe(true)

    const olderDek = randomBytes(SCRYPT_KEY_BYTES)
    older.resolve(olderDek)
    await expect(olderUnlock).rejects.toMatchObject({
      code: 'diary-access-issuance-invalidated',
      status: 409,
    })
    expect(olderDek.every((byte) => byte === 0)).toBe(true)
    expect(service.isCapabilityValid(7, current.capability)).toBe(true)
    db.close()
  })

  it('remembers only a session-bound process-local grant and revokes it on lock or restart', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    const now = 1_700_000_000_000
    const service = makeService(db, now, VAULT_ID, () => ({ valid: true, expiresAt: now + 2 * 24 * 60 * 60 * 1000 }))
    const unlocked = await service.setup(7, PASSWORD)
    const remembered = service.rememberDevice(7, unlocked.capability)
    expect(remembered.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(remembered.expiresAt).toBe(now + 2 * 24 * 60 * 60 * 1000)
    expect(service.resumeRememberedDevice(7, remembered.token)).toEqual(unlocked)
    expect(service.resumeRememberedDevice(8, remembered.token)).toEqual({ state: 'LOCKED' })
    expect(service.resumeRememberedDevice(7, 'guess')).toEqual({ state: 'LOCKED' })
    const restarted = makeService(db, now)
    expect(restarted.resumeRememberedDevice(7, remembered.token)).toEqual({ state: 'LOCKED' })
    await service.lock(7)
    expect(service.resumeRememberedDevice(7, remembered.token)).toEqual({ state: 'LOCKED' })
    db.close()
  })

  it('cannot revive an old grant after capability replacement, expiration or auth logout', async () => {
    const db = new Database(':memory:')
    applyMigrations(db)
    let now = 1_700_000_000_000
    const service = new DiaryAccessService({
      db,
      kdfGuard: new KdfGuard({ concurrency: 1, maxQueue: 2, maxQueueWaitMs: 10_000 }),
      now: () => now,
      getVaultId: () => VAULT_ID,
      resolveAuthSession: () => ({ valid: true, expiresAt: 1_700_000_000_000 + 14 * 24 * 60 * 60 * 1000 }),
    })
    const unlocked = await service.setup(7, PASSWORD)
    const first = service.rememberDevice(7, unlocked.capability)
    expect(first.expiresAt).toBe(now + 7 * 24 * 60 * 60 * 1000)
    const replaced = await service.unlock(7, PASSWORD)
    expect(service.resumeRememberedDevice(7, first.token)).toEqual({ state: 'LOCKED' })
    const second = service.rememberDevice(7, replaced.capability)
    now += 7 * 24 * 60 * 60 * 1000 + 1
    expect(service.resumeRememberedDevice(7, second.token)).toEqual({ state: 'LOCKED' })
    now -= 7 * 24 * 60 * 60 * 1000 + 1
    const third = service.rememberDevice(7, replaced.capability)
    await service.invalidateAuthSession(7)
    expect(service.resumeRememberedDevice(7, third.token)).toEqual({ state: 'LOCKED' })
    db.close()
  })
})
