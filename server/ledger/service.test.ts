import { hasInvalidActiveTransferGroups } from './transferGroup.js'
import { createLedgerBudgetService } from './budget.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  LedgerAccountDto,
  LedgerAccountCreateRequest,
  LedgerCategoryDto,
  LedgerCategoryCreateRequest,
  LedgerSettingsCreateRequest,
  LedgerTransactionCreateRequest,
} from '../../shared/ledgerProtocol.js'
import { LEDGER_BUILTIN_ACCOUNT_ICONS, LEDGER_BUILTIN_CATEGORY_ICONS, LEDGER_DEFAULT_ACCOUNT_ICONS } from '../../shared/ledgerProtocol.js'
import { applyMigrations } from '../db.js'
import { DEFAULT_LEDGER_CATEGORIES } from './defaultCategories.js'
import { LedgerError } from './errors.js'
import { createLedgerProjections } from './projections.js'
import { createLedgerAnalysisExportSnapshot } from './analysisExport.js'
import { fingerprintLedgerMutation, LEDGER_IDEMPOTENCY_OPERATION_SCOPES, stableSerializeLedgerJson } from './idempotency.js'
import { runLedgerWrite } from './writeTransaction.js'
import { startLedgerRecycleBinMaintenance } from './recycleBinMaintenance.js'
import { LEDGER_RECYCLE_BIN_DAY_MS, LEDGER_TRANSACTION_RETENTION_MS } from './transactionRecovery.js'
import { createLedgerRepository, type LedgerRepository } from './repository.js'
import { createLedgerService, type LedgerService } from './service.js'
import {
  parseAccountCreateRequest,
  parseCategoryCreateRequest,
  parseSettingsCreateRequest,
  parseTransactionCreateRequest,
} from './validation.js'
import {
  createLedgerTestDatabase,
  type LedgerTestDatabase,
} from '../__tests__/helpers/ledgerDb.js'

const databases: LedgerTestDatabase[] = []
const TEST_NOW = Date.parse('2026-01-01T00:00:00.000Z')

const EXPECTED_DEFAULT_LEDGER_CATEGORIES = LEDGER_BUILTIN_CATEGORY_ICONS.map(({ kind, name, id: icon, sortOrder, systemKey }) => ({ kind, name, icon, sortOrder, ...(systemKey ? { systemKey } : {}) }))

function freshService(maxVersion?: number): {
  database: LedgerTestDatabase
  repository: LedgerRepository
  service: LedgerService
} {
  const database = createLedgerTestDatabase(maxVersion)
  databases.push(database)
  const repository = createLedgerRepository(database.db)
  let nextId = 0
  const service = createLedgerService(database.db, repository, {
    createId: () => `ledger-test-${++nextId}`,
    now: () => TEST_NOW,
  })
  return { database, repository, service }
}

afterEach(() => {
  for (const database of databases.splice(0)) database.cleanup()
})

function expectLedgerError(callback: () => unknown, code: LedgerError['code']): LedgerError {
  try {
    callback()
  } catch (error) {
    expect(error).toBeInstanceOf(LedgerError)
    expect((error as LedgerError).code).toBe(code)
    return error as LedgerError
  }
  throw new Error(`Expected LedgerError ${code}`)
}

function settingsRequest(overrides: Partial<LedgerSettingsCreateRequest> = {}) {
  return parseSettingsCreateRequest({
    baseCurrency: 'CNY',
    timezone: 'Asia/Shanghai',
    ...overrides,
  })
}

function initialize(service: LedgerService): void {
  const result = service.createSettings(settingsRequest(), 'settings-init')
  expect(result.responseStatus).toBe(201)
}

function accountRequest(
  overrides: Partial<LedgerAccountCreateRequest> = {},
) {
  return parseAccountCreateRequest({
    name: 'Test account',
    type: 'bank',
    nature: 'asset',
    openingBalanceMinor: 0,
    openingDate: '2026-01-01',
    currency: 'CNY',
    ...overrides,
  })
}

function categoryRequest(
  overrides: Partial<LedgerCategoryCreateRequest> = {},
) {
  return parseCategoryCreateRequest({
    kind: 'expense',
    name: 'Custom category',
    ...overrides,
  })
}

function createAccount(
  service: LedgerService,
  key: string,
  overrides: Parameters<typeof accountRequest>[0] = {},
): LedgerAccountDto {
  const result = service.createAccount(accountRequest(overrides), key)
  expect(result.responseStatus).toBe(201)
  return JSON.parse(result.responseBodyJson) as LedgerAccountDto
}

function createCategory(
  service: LedgerService,
  key: string,
  overrides: Parameters<typeof categoryRequest>[0] = {},
): LedgerCategoryDto {
  const result = service.createCategory(categoryRequest(overrides), key)
  expect(result.responseStatus).toBe(201)
  return JSON.parse(result.responseBodyJson) as LedgerCategoryDto
}

function transactionRequest(value: Record<string, unknown>): LedgerTransactionCreateRequest {
  return parseTransactionCreateRequest({
    occurredAt: TEST_NOW,
    payee: '',
    ...value,
  })
}

function transactionFromResult(result: ReturnType<LedgerService['createTransaction']>) {
  expect(result.responseStatus).toBe(201)
  return JSON.parse(result.responseBodyJson) as {
    id: string
    type: string
    amountMinor: number
    payee?: string
    version: number
    deletedAt: number | null
    accountId?: string
    fromAccountId?: string
    toAccountId?: string
    groupId?: string
    transferKind?: string
    feeMode?: string
  }
}

describe('Ledger account icon SVG resources', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'
  const replace = (service: LedgerService, customIcons: Record<string, string>) => {
    const { accountIcons, version } = service.getSettings()
    return service.patchSettings({ expectedVersion: version, accountIcons: { ...accountIcons, customIcons } })
  }

  it('updates and resets a shared builtin resource without mutating accounts, IDs or other uploads', () => {
    const { service, database } = freshService()
    initialize(service)
    const icon = 'custom_builtin_bocom'
    const account = createAccount(service, 'shared-a', { icon })
    const other = createAccount(service, 'shared-b', { icon })
    const unrelated = createAccount(service, 'custom-a', { icon: 'custom_old' })
    const legacySvg = '<svg viewBox="0 0 10 10"><circle r="2"/></svg>'
    database.db.prepare('UPDATE ledger_settings SET account_icon_custom_json = ?')
      .run(JSON.stringify({ custom_old: legacySvg }))
    const before = service.listAccounts(true)
    expect(replace(service, { custom_old: legacySvg, [icon]: svg }).accountIcons?.customIcons[icon]).toContain('<rect')
    expect(replace(service, { custom_old: legacySvg, [icon]: svg.replace('<rect', '<rect fill="red"') }).accountIcons?.customIcons[icon]).toContain('fill="red"')
    expect(replace(service, { custom_old: legacySvg }).accountIcons?.customIcons).toEqual({ custom_old: legacySvg })
    expect(service.listAccounts(true)).toEqual(before)
    expect(before.map(({ id }) => id)).toEqual(expect.arrayContaining([account.id, other.id, unrelated.id]))
    expectLedgerError(() => replace(service, {}), 'ledger-validation-failed')
    expect(service.getSettings().accountIcons?.customIcons).toEqual({ custom_old: legacySvg })
  })

  it('upgrades an old picker once and safely retires retained presets after references are released', () => {
    const { service, database: { db } } = freshService(74)
    initialize(service)
    const allIcons = ['wallet', 'cash', 'building_bank', 'credit_card', 'briefcase',
      ...LEDGER_BUILTIN_ACCOUNT_ICONS.map(({ id }) => id)]
    const customIcons = { custom_fixture: svg, custom_builtin_taobao: svg, custom_archived: svg }
    db.prepare(`UPDATE ledger_settings SET account_icon_default = 'custom_builtin_paypal',
      account_icon_available_json = ?, account_icon_archived_json = ?, account_icon_custom_json = ?, account_icon_names_json = ?`)
      .run(JSON.stringify(allIcons.filter(id => id !== 'custom_builtin_icbc').concat('custom_fixture')),
        JSON.stringify(['custom_builtin_icbc', 'custom_builtin_etc', 'custom_archived']), JSON.stringify(customIcons),
        JSON.stringify({ custom_builtin_baitiao: '白条', custom_builtin_securities: '证券', custom_fixture: '个人图标' }))
    const account = createAccount(service, 'retired-account', { icon: 'custom_builtin_gold' })
    const category = createCategory(service, 'retired-category', { icon: 'custom_builtin_gold' })
    const archivedCategory = service.archiveCategory(category.id, { expectedVersion: category.version })
    const archivedAccount = service.archiveAccount(account.id, { expectedVersion: account.version })

    applyMigrations(db)
    const current = service.getSettings()
    expect(current.accountIcons).toMatchObject({
      defaultIcon: 'custom_builtin_paypal',
      archivedIcons: ['custom_builtin_icbc', 'custom_builtin_etc', 'custom_archived'],
      customIcons,
      customIconNames: { custom_fixture: '个人图标' },
    })
    expect(current.accountIcons!.customIconNames).not.toHaveProperty('custom_builtin_baitiao')
    expect(current.accountIcons!.availableIcons).toEqual([
      ...LEDGER_DEFAULT_ACCOUNT_ICONS.filter(id => id !== 'custom_builtin_icbc'),
      'custom_builtin_paypal', 'custom_builtin_taobao', 'custom_builtin_gold', 'custom_fixture',
    ])
    expect(service.getAccount(account.id)).toEqual(archivedAccount)
    expect(service.listCategories(undefined, true)).toContainEqual(archivedCategory)
    applyMigrations(db)
    expect(service.getSettings()).toEqual(current)

    const archive = () => {
      const { version, accountIcons } = service.getSettings()
      return service.patchSettings({ expectedVersion: version, accountIcons: {
        ...accountIcons, availableIcons: accountIcons!.availableIcons.filter(id => id !== 'custom_builtin_gold'),
        archivedIcons: [...accountIcons!.archivedIcons ?? [], 'custom_builtin_gold'],
      } })
    }
    expect(expectLedgerError(archive, 'ledger-validation-failed').message).toBe('Account icon is still in use')
    const restoredAccount = service.restoreAccount(account.id, { expectedVersion: archivedAccount.version })
    service.patchAccount(account.id, { expectedVersion: restoredAccount.version, icon: 'wallet' })
    expect(expectLedgerError(archive, 'ledger-validation-failed').message).toBe('Account icon is still in use')
    const restoredCategory = service.restoreCategory(category.id, { expectedVersion: archivedCategory.version })
    service.patchCategory(category.id, { expectedVersion: restoredCategory.version, icon: 'wallet' })
    const removed = archive()
    expect(removed.accountIcons!.archivedIcons).toContain('custom_builtin_gold')
    expect(removed.accountIcons!.availableIcons).not.toContain('custom_builtin_gold')
    expectLedgerError(() => createAccount(service, 'stale-picker', { icon: 'custom_builtin_gold' }), 'ledger-validation-failed')
    const purged = service.patchSettings({ expectedVersion: removed.version, accountIcons: {
      ...removed.accountIcons, archivedIcons: removed.accountIcons!.archivedIcons!.filter(id => id !== 'custom_builtin_gold'),
    } })
    applyMigrations(db)
    expect(service.getSettings()).toEqual(purged)
    expect(purged.accountIcons!.archivedIcons).not.toContain('custom_builtin_gold')
    expect(purged.accountIcons!.availableIcons).not.toContain('custom_builtin_gold')
    expectLedgerError(() => service.patchSettings({ expectedVersion: purged.version, accountIcons: {
      ...purged.accountIcons, availableIcons: [...purged.accountIcons!.availableIcons, 'custom_builtin_gold'],
    } }), 'ledger-validation-failed')
  })

  it.each([
    '<svg xmlns="http://www.w3.org/2000/svg"><script>bad</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.invalid/image.png"/></svg>',
    'oversize',
  ])('atomically rejects invalid replacement bytes', (invalid) => {
    const { service } = freshService()
    initialize(service)
    const previous = replace(service, { wallet: svg })
    expectLedgerError(() => replace(service, { wallet: invalid === 'oversize' ? 'x'.repeat(256 * 1024 + 1) : invalid }), 'ledger-validation-failed')
    expect(service.getSettings()).toEqual(previous)
  })
})

describe('Ledger Settings and default Category service', () => {
  it('initializes Settings and seeds the exact ordered catalog once', () => {
    const { service } = freshService()

    initialize(service)

    expect(DEFAULT_LEDGER_CATEGORIES).toEqual(EXPECTED_DEFAULT_LEDGER_CATEGORIES)
    const categories = service.listCategories(undefined, true)
    expect(categories.filter(category => category.kind === 'income').map(category => category.name)).toEqual([
      '工资', '奖金', '兼职', '经营收入', '投资收益', '利息收入', '股息 / 分红', '租金收入', '红包 / 礼金', '家庭支持',
      '退款', '报销', '补贴', '公积金缴存', '公积金提取', '养老金', '闲置出售', '赔偿 / 理赔', '返现', '中奖', '其他',
    ])
    expect(categories.filter(category => category.kind === 'expense').map(category => category.name)).toEqual([
      '餐饮', '食材', '水果', '零食 / 饮料', '交通', '汽车', '充电 / 加油', '购物', '服饰', '数码', '日用', '美容 / 个护', '住房',
      '水电燃气', '物业', '通讯', '订阅', '娱乐', '运动健身', '医疗', '教育', '旅行', '宠物', '家庭', '人情往来',
      '维修', '保险', '税费', '利息', '手续费', '公积金', '社保', '其他',
    ])
    expect(new Set(categories.map(category => category.icon)).size).toBe(54)
    expect(categories.filter(category => category.systemKey).map(category => [category.name, category.systemKey])).toEqual([
      ['利息', 'interest'], ['手续费', 'fee'],
    ])
    expect(categories).toHaveLength(DEFAULT_LEDGER_CATEGORIES.length)
    expect(new Set(categories.map((category) => `${category.kind}:${category.name}`))).toEqual(
      new Set(DEFAULT_LEDGER_CATEGORIES.map((category) => `${category.kind}:${category.name}`)),
    )
    expect(categories.every(category => category.protected)).toBe(true)
    expect(service.getSettings()).toMatchObject({
      baseCurrency: 'CNY',
      currencyExponent: 2,
      timezone: 'Asia/Shanghai',
      version: 1,
    })
  })

  it('preserves an existing archived seed identity and never auto-unarchives it', () => {
    const { database, repository, service } = freshService()
    database.db.prepare(`
      INSERT INTO ledger_categories (
        id, kind, name, normalized_name, archived_at, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('existing-food', 'expense', '餐饮', '餐饮', 1_700_000_000_100, 7, 1_700_000_000_000, 1_700_000_000_000)

    initialize(service)

    const preserved = repository.getCategory('existing-food')
    expect(preserved).toMatchObject({
      id: 'existing-food',
      name: '餐饮',
      normalizedName: '餐饮',
      archivedAt: 1_700_000_000_100,
      version: 7,
    })
    expect(service.listCategories(undefined, true)).toHaveLength(DEFAULT_LEDGER_CATEGORIES.length)
  })

  it('keeps every system built-in category protected from lifecycle changes', () => {
    const { service } = freshService()
    initialize(service)

    for (const category of service.listCategories(undefined, true)) {
      expect(category.protected).toBe(true)
      expectLedgerError(
        () => service.patchCategory(category.id, { expectedVersion: category.version, name: `${category.name} 修改` }),
        'ledger-validation-failed',
      )
      expectLedgerError(
        () => service.archiveCategory(category.id, { expectedVersion: category.version }),
        'ledger-validation-failed',
      )
      expectLedgerError(
        () => service.deleteCategory(category.id, { expectedVersion: category.version }),
        'ledger-validation-failed',
      )
    }
  })

  it('keeps the three protected presets independently usable in ordinary Ledger transactions', () => {
    const { repository, service } = freshService()
    initialize(service)
    const account = createAccount(service, 'fund-account')
    const income = service.listCategories('income', false)
    const contribution = income.find(category => category.name === '公积金缴存')!
    const withdrawal = income.find(category => category.name === '公积金提取')!
    const expense = service.listCategories('expense', false)
    const fund = expense.find(category => category.name === '公积金')!
    const social = expense.find(category => category.name === '社保')!
    const editedIcon = service.patchCategory(social.id, { expectedVersion: social.version, icon: 'custom_user_social' })
    expect(editedIcon).toMatchObject({ protected: true, icon: 'custom_user_social' })
    for (const [category, amountMinor] of [[contribution, 2100], [withdrawal, 700], [fund, 900], [editedIcon, 400]] as const) {
      const request = transactionRequest({ type: category.kind, accountId: account.id, categoryId: category.id, amountMinor })
      expect(transactionFromResult(service.createTransaction(request, `classification-${category.id}`))).toMatchObject({ categoryId: category.id })
    }
    const overview = createLedgerProjections(repository, { now: () => TEST_NOW }).getOverview({ scope: 'month' })
    expect(overview.cashflow).toMatchObject({ incomeMinor: 2800, expenseMinor: 1300, balanceMinor: 1500 })
  })

  it('replays the original Settings snapshot and rejects a new identity after initialization', () => {
    const { service } = freshService()
    initialize(service)
    const first = service.createSettings(settingsRequest(), 'settings-init')
    expect(first.replayed).toBe(true)
    expect(first.responseStatus).toBe(201)

    expectLedgerError(
      () => service.createSettings(settingsRequest({ timezone: 'UTC' }), 'another-settings-key'),
      'ledger-settings-already-initialized',
    )
    expectLedgerError(
      () => service.createSettings(settingsRequest({ timezone: 'UTC' }), 'settings-init'),
      'ledger-idempotency-conflict',
    )
  })

  it('rolls back Settings, seed Categories, and the replay row as one mutation', () => {
    const database = createLedgerTestDatabase()
    databases.push(database)
    const repository = createLedgerRepository(database.db)
    let generatedIds = 0
    const failingService = createLedgerService(database.db, repository, {
      now: () => 1_700_000_000_000,
      createId: () => {
        generatedIds += 1
        if (generatedIds === 5) throw new Error('seed failure')
        return `failing-${generatedIds}`
      },
    })

    expect(() => failingService.createSettings(settingsRequest(), 'atomic-settings')).toThrow('seed failure')
    expect(repository.getSettings()).toBeNull()
    expect(repository.listCategories({ includeArchived: true })).toEqual([])
    expect(database.db.prepare('SELECT COUNT(*) AS count FROM ledger_idempotency').get()).toEqual({ count: 0 })

    let retryId = 0
    const retryService = createLedgerService(database.db, repository, {
      now: () => 1_700_000_000_100,
      createId: () => `retry-${++retryId}`,
    })
    expect(retryService.createSettings(settingsRequest(), 'atomic-settings').responseStatus).toBe(201)
    expect(repository.getSettings()).not.toBeNull()
    expect(repository.listCategories({ includeArchived: true })).toHaveLength(DEFAULT_LEDGER_CATEGORIES.length)
    expect(database.db.prepare('SELECT COUNT(*) AS count FROM ledger_idempotency').get()).toEqual({ count: 1 })
  })

  it('keeps Settings mutable before the first Account and locks both fields afterwards', () => {
    const { service } = freshService()
    initialize(service)

    const beforeAccount = service.patchSettings({
      expectedVersion: 1,
      timezone: 'UTC',
      baseCurrency: 'USD',
    })
    expect(beforeAccount).toMatchObject({
      timezone: 'UTC',
      baseCurrency: 'USD',
      currencyExponent: 2,
      version: 2,
    })

    const account = createAccount(service, 'account-freeze', { currency: 'USD' })
    expect(account.currentBalanceMinor).toBe(0)
    expect(service.getSettings().version).toBe(2)

    expectLedgerError(
      () => service.patchSettings({ expectedVersion: 1, timezone: 'Asia/Shanghai' }),
      'ledger-timezone-locked',
    )
    expectLedgerError(
      () => service.patchSettings({ expectedVersion: 1, baseCurrency: 'CNY' }),
      'ledger-base-currency-locked',
    )

    service.deleteAccount(account.id, { expectedVersion: account.version })
    expect(service.getSettings().version).toBe(2)
    expectLedgerError(
      () => service.patchSettings({ expectedVersion: 2, timezone: 'Asia/Shanghai' }),
      'ledger-timezone-locked',
    )
    expectLedgerError(
      () => service.patchSettings({ expectedVersion: 2, baseCurrency: 'CNY' }),
      'ledger-base-currency-locked',
    )
  })
})

describe('Ledger Account service lifecycle', () => {
  it('keeps optional card numbers consistent across account reads and patches', () => {
    const { service } = freshService()
    initialize(service)

    for (const type of ['cash', 'wallet', 'bank'] as const) {
      const created = createAccount(service, `account-without-card-${type}`, { type })
      expect(created.cardNumber).toBeUndefined()
      expect(service.listAccounts(false).find((account) => account.id === created.id)?.cardNumber).toBeUndefined()
      expect(service.listAccounts(true).find((account) => account.id === created.id)?.cardNumber).toBeUndefined()
      expect(service.getAccount(created.id).cardNumber).toBeUndefined()
    }

    const withCard = createAccount(service, 'account-with-card', { cardNumber: '6222021234567890' })
    expect(service.listAccounts(false).find((account) => account.id === withCard.id)?.cardNumber).toBe('6222021234567890')
    expect(service.listAccounts(true).find((account) => account.id === withCard.id)?.cardNumber).toBe('6222021234567890')
    expect(service.getAccount(withCard.id).cardNumber).toBe('6222021234567890')

    const renamed = service.patchAccount(withCard.id, {
      expectedVersion: withCard.version,
      name: 'Renamed card account',
    })
    expect(renamed.cardNumber).toBe('6222021234567890')
  })

  it('uses the balance engine for projections and enforces the account PATCH matrix', () => {
    const { repository, service } = freshService()
    initialize(service)
    const account = createAccount(service, 'account-matrix')

    const changed = service.patchAccount(account.id, {
      expectedVersion: account.version,
      openingBalanceMinor: 100,
    })
    expect(changed).toMatchObject({ version: 2, openingBalanceMinor: 100, currentBalanceMinor: 100 })

    expectLedgerError(
      () => service.archiveAccount(account.id, { expectedVersion: changed.version }),
      'ledger-account-nonzero-balance',
    )

    const expenseCategory = service.listCategories('expense', false)[0]!
    repository.insertTransaction({
      id: 'account-history',
      type: 'expense',
      amountMinor: 100,
      accountId: account.id,
      categoryId: expenseCategory.id,
      occurredAt: 1_700_000_001_000,
      payee: '',
      note: '',
      deletedAt: 1_700_000_002_000,
      version: 1,
      createdAt: 1_700_000_001_000,
      updatedAt: 1_700_000_002_000,
    })

    expectLedgerError(
      () => service.patchAccount(account.id, {
        expectedVersion: changed.version,
        openingBalanceMinor: 0,
      }),
      'ledger-validation-failed',
    )
    const renamed = service.patchAccount(account.id, {
      expectedVersion: changed.version,
      name: 'Renamed account',
    })
    expect(renamed).toMatchObject({ name: 'Renamed account', version: 3 })

    const archived = createAccount(service, 'account-archive')
    const archivedVersion = service.archiveAccount(archived.id, { expectedVersion: archived.version })
    expect(archivedVersion).toMatchObject({ archivedAt: expect.any(Number), currentBalanceMinor: 0, version: 2 })
    expect(service.listAccounts(false).some((value) => value.id === archived.id)).toBe(false)
    expect(service.listAccounts(true).some((value) => value.id === archived.id)).toBe(true)

    const archivedRename = service.patchAccount(archived.id, {
      expectedVersion: archivedVersion.version,
      name: 'Archived renamed',
    })
    expect(archivedRename.name).toBe('Archived renamed')
    for (const field of ['openingBalanceMinor', 'openingDate', 'nature', 'type', 'currency']) {
      expectLedgerError(
        () => service.patchAccount(archived.id, {
          expectedVersion: archivedRename.version,
          [field]: field === 'openingBalanceMinor' ? 1
            : field === 'openingDate' ? '2026-02-01'
              : field === 'nature' ? 'liability'
                : field === 'type' ? 'other'
                  : 'USD',
        }),
        'ledger-archived-account',
      )
    }

    const restored = service.restoreAccount(archived.id, { expectedVersion: archivedRename.version })
    expect(restored).toMatchObject({ archivedAt: null, version: archivedRename.version + 1 })
    const activeRestore = service.restoreAccount(archived.id, { expectedVersion: restored.version })
    expect(activeRestore.version).toBe(restored.version)
  })

  it('requires zero natural balance for both asset and liability archive', () => {
    const { service } = freshService()
    initialize(service)
    const asset = createAccount(service, 'zero-asset')
    const liability = createAccount(service, 'zero-liability', {
      type: 'credit_card',
      nature: 'liability',
    })
    expect(service.archiveAccount(asset.id, { expectedVersion: asset.version }).archivedAt).not.toBeNull()
    expect(service.archiveAccount(liability.id, { expectedVersion: liability.version }).archivedAt).not.toBeNull()
  })

  it('checks version before balance and history, and never unfreezes Settings on delete', () => {
    const { repository, service } = freshService()
    initialize(service)
    const nonZero = createAccount(service, 'nonzero', { openingBalanceMinor: 1 })
    expectLedgerError(
      () => service.archiveAccount(nonZero.id, { expectedVersion: 99 }),
      'ledger-version-conflict',
    )
    const category = service.listCategories('expense', false)[0]!
    repository.insertTransaction({
      id: 'delete-history',
      type: 'expense',
      amountMinor: 1,
      accountId: nonZero.id,
      categoryId: category.id,
      occurredAt: 1_700_000_001_000,
      payee: '',
      note: '',
      deletedAt: null,
      version: 1,
      createdAt: 1_700_000_001_000,
      updatedAt: 1_700_000_001_000,
    })
    expectLedgerError(
      () => service.deleteAccount(nonZero.id, { expectedVersion: nonZero.version }),
      'ledger-account-has-history',
    )
    expect(service.getSettings().version).toBe(1)
  })

  it('preserves Account identity for live, soft-deleted, transfer, and adjustment history', () => {
    const { repository, service } = freshService()
    initialize(service)
    const expenseCategory = service.listCategories('expense', false)[0]!
    const softDeletedAccount = createAccount(service, 'history-soft-deleted')
    const softDeletedExpense = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense',
      amountMinor: 10,
      accountId: softDeletedAccount.id,
      categoryId: expenseCategory.id,
    }), 'history-soft-deleted-expense'))
    service.deleteTransaction(softDeletedExpense.id, { expectedVersion: softDeletedExpense.version })

    const fromAccount = createAccount(service, 'history-transfer-from')
    const toAccount = createAccount(service, 'history-transfer-to')
    transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      amountMinor: 10,
      fromAccountId: fromAccount.id,
      toAccountId: toAccount.id,
    }), 'history-transfer'))

    const adjustmentAccount = createAccount(service, 'history-adjustment')
    const adjustment = service.adjustAccount(adjustmentAccount.id, {
      targetBalanceMinor: 10,
      expectedCalculatedBalanceMinor: 0,
      occurredAt: TEST_NOW,
      note: 'history adjustment',
    }, 'history-adjustment-write')
    expect(adjustment.responseStatus).toBe(201)

    for (const candidate of [softDeletedAccount, fromAccount, toAccount, adjustmentAccount]) {
      expect(repository.hasAccountHistory(candidate.id)).toBe(true)
      expectLedgerError(
        () => service.deleteAccount(candidate.id, { expectedVersion: candidate.version }),
        'ledger-account-has-history',
      )
      expect(repository.getAccount(candidate.id)).not.toBeNull()
    }
  })

  it('replays an Account snapshot after the Account is physically deleted', () => {
    const { service } = freshService()
    initialize(service)
    const request = accountRequest({ name: 'Replay account' })
    const first = service.createAccount(request, 'account-replay')
    const snapshot = first.responseBodyJson
    const account = JSON.parse(snapshot) as LedgerAccountDto
    service.deleteAccount(account.id, { expectedVersion: account.version })

    const replay = service.createAccount(request, 'account-replay')
    expect(replay.replayed).toBe(true)
    expect(replay.responseStatus).toBe(201)
    expect(replay.responseBodyJson).toBe(snapshot)
    expect(() => service.getAccount(account.id)).toThrow(LedgerError)
  })
})

describe('Ledger Transaction and Adjustment service lifecycle', () => {
  it.each([
    { type: 'income' as const, nature: 'asset' as const, expected: 100 },
    { type: 'income' as const, nature: 'liability' as const, expected: -100 },
    { type: 'expense' as const, nature: 'asset' as const, expected: -100 },
    { type: 'expense' as const, nature: 'liability' as const, expected: 100 },
  ])('applies $type to a $nature Account through the service', ({ type, nature, expected }) => {
    const { service } = freshService()
    initialize(service)
    const account = createAccount(service, `${type}-${nature}`, {
      type: nature === 'asset' ? 'bank' : 'credit_card',
      nature,
    })
    const category = service.listCategories(type, false)[0]!
    const result = service.createTransaction(transactionRequest({
      type,
      amountMinor: 100,
      accountId: account.id,
      categoryId: category.id,
    }), `${type}-${nature}-transaction`)

    expect(transactionFromResult(result)).toMatchObject({ type, amountMinor: 100, version: 1 })
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(expected)
  })

  it('enforces the archived transaction field whitelist by type without changing financial history', () => {
    const { service, database: { db } } = freshService()
    initialize(service)
    const account = createAccount(service, 'whitelist-income-expense')
    const from = createAccount(service, 'whitelist-from', { name: 'From', openingBalanceMinor: 100 })
    const to = createAccount(service, 'whitelist-to', { name: 'To', openingBalanceMinor: -100 })
    const adjustmentAccount = createAccount(service, 'whitelist-adjustment', { name: 'Adjusted', openingBalanceMinor: 100 })
    const incomeCategory = service.listCategories('income', false)[0]!
    const expenseCategory = service.listCategories('expense', false)[0]!
    const deductions = [{ id: 'tax', name: '个税', amountMinor: 20 }]
    const income = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'income', accountId: account.id, categoryId: incomeCategory.id,
      amountMinor: 100, grossAmountMinor: 120, deductions, location: '原收入地点',
    }), 'whitelist-income'))
    const expense = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense', accountId: account.id, categoryId: expenseCategory.id, amountMinor: 100, location: '原支出地点',
    }), 'whitelist-expense'))
    const transfer = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', fromAccountId: from.id, toAccountId: to.id, amountMinor: 100, location: '原转账地点',
    }), 'whitelist-transfer'))
    const adjustmentResult = service.adjustAccount(adjustmentAccount.id, {
      targetBalanceMinor: 0, expectedCalculatedBalanceMinor: 100, occurredAt: TEST_NOW, note: '原调整备注',
    }, 'whitelist-adjust')
    const adjustment = JSON.parse(adjustmentResult.responseBodyJson).adjustment as { id: string; version: number }

    // Existing active-account patch semantics are unchanged, including historical locations.
    const activeIncome = service.patchTransaction(income.id, { expectedVersion: income.version, location: '历史收入地点' })
    const activeTransfer = service.patchTransaction(transfer.id, { expectedVersion: transfer.version, location: '历史转账地点' })
    expect(activeIncome).toMatchObject({ location: '历史收入地点', deductions })
    expect(activeTransfer).toMatchObject({ location: '历史转账地点' })
    for (const entry of [account, from, to, adjustmentAccount]) {
      const current = service.getAccount(entry.id)
      expect(current.currentBalanceMinor).toBe(0)
      service.archiveAccount(entry.id, { expectedVersion: current.version })
    }

    const snapshot = () => ({
      rows: db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all(),
      changes: db.prepare('SELECT * FROM ledger_ai_changes ORDER BY revision').all(),
      balances: [account, from, to, adjustmentAccount].map(row => service.getAccount(row.id).currentBalanceMinor),
    })
    function reject(id: string, fields: Record<string, unknown>) {
      const before = snapshot()
      const beforeTransaction = service.getTransaction(id)
      expectLedgerError(() => service.patchTransaction(id, { expectedVersion: beforeTransaction.version, ...fields }), 'ledger-archived-account')
      expect(snapshot()).toEqual(before)
      expect(service.getTransaction(id)).toEqual(beforeTransaction)
    }
    function edit(id: string, fields: Record<string, unknown>) {
      const current = service.getTransaction(id)
      const balances = snapshot().balances
      const result = service.patchTransaction(id, { expectedVersion: current.version, ...fields })
      expect(result).toMatchObject({ ...fields, version: current.version + 1 })
      expect(snapshot().balances).toEqual(balances)
      expect(result.amountMinor).toBe(current.amountMinor)
      return result
    }
    edit(income.id, { payee: '收入对象' })
    expect(edit(income.id, { note: '收入备注' })).toMatchObject({ location: '历史收入地点', deductions })
    reject(income.id, { location: '禁止修改' })
    reject(income.id, { amountMinor: 1 })
    reject(income.id, { grossAmountMinor: 100, deductions: [] })
    edit(expense.id, { location: '新支出地点' })
    edit(expense.id, { payee: '支出对象' })
    edit(expense.id, { note: '支出备注' })
    reject(expense.id, { amountMinor: 1 })
    edit(transfer.id, { payee: '转账对象' })
    expect(edit(transfer.id, { note: '转账备注' })).toMatchObject({ location: '历史转账地点', fromAccountId: from.id, toAccountId: to.id })
    reject(transfer.id, { location: '禁止修改' })
    reject(transfer.id, { amountMinor: 1 })
    reject(transfer.id, { toAccountId: account.id })
    reject(transfer.id, { fromAccountId: account.id })
    edit(adjustment.id, { note: '调整备注' })
    edit(adjustment.id, { location: '调整地点' })
    reject(adjustment.id, { adjustmentTargetBalanceMinor: 1 })
    reject(adjustment.id, { amountMinor: 1 })
    reject(adjustment.id, { payee: '禁止修改' })
    expect(snapshot().balances).toEqual([0, 0, 0, 0])
  })

  it.each([
    { fromNature: 'asset' as const, toNature: 'asset' as const },
    { fromNature: 'asset' as const, toNature: 'liability' as const },
    { fromNature: 'liability' as const, toNature: 'asset' as const },
    { fromNature: 'liability' as const, toNature: 'liability' as const },
  ])('preserves net worth for $fromNature to $toNature Transfer', ({ fromNature, toNature }) => {
    const { service } = freshService()
    initialize(service)
    const from = createAccount(service, `from-${fromNature}`, {
      type: fromNature === 'asset' ? 'bank' : 'loan',
      nature: fromNature,
      openingBalanceMinor: 100,
    })
    const to = createAccount(service, `to-${toNature}`, {
      type: toNature === 'asset' ? 'wallet' : 'credit_card',
      nature: toNature,
      openingBalanceMinor: 50,
    })
    const before = (fromNature === 'asset' ? from.currentBalanceMinor : -from.currentBalanceMinor)
      + (toNature === 'asset' ? to.currentBalanceMinor : -to.currentBalanceMinor)
    const result = service.createTransaction(transactionRequest({
      type: 'transfer',
      amountMinor: 10,
      fromAccountId: from.id,
      toAccountId: to.id,
    }), `transfer-${fromNature}-${toNature}`)
    const transfer = transactionFromResult(result)

    expect(transfer).toMatchObject({ type: 'transfer', fromAccountId: from.id, toAccountId: to.id })
    const fromAfter = service.getAccount(from.id).currentBalanceMinor
    const toAfter = service.getAccount(to.id).currentBalanceMinor
    const after = (fromNature === 'asset' ? fromAfter : -fromAfter)
      + (toNature === 'asset' ? toAfter : -toAfter)
    expect(after).toBe(before)
  })

  it('enforces Transfer kind Account natures on create and patch', () => {
    const { service } = freshService()
    initialize(service)
    const bank = createAccount(service, 'transfer-kind-bank')
    const wallet = createAccount(service, 'transfer-kind-wallet', { type: 'wallet' })
    const card = createAccount(service, 'transfer-kind-card', {
      type: 'credit_card',
      nature: 'liability',
    })

    const repayment = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 10,
      fromAccountId: bank.id,
      toAccountId: card.id,
    }), 'valid-repayment'))
    expect(repayment).toMatchObject({ type: 'transfer', transferKind: 'repayment' })

    const withdrawal = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'withdrawal',
      amountMinor: 10,
      fromAccountId: bank.id,
      toAccountId: wallet.id,
    }), 'valid-withdrawal'))
    expect(withdrawal).toMatchObject({ type: 'transfer', transferKind: 'withdrawal' })

    expectLedgerError(() => service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 10,
      fromAccountId: bank.id,
      toAccountId: wallet.id,
    }), 'invalid-repayment'), 'ledger-validation-failed')

    expectLedgerError(() => service.patchTransaction(withdrawal.id, {
      expectedVersion: withdrawal.version,
      transferKind: 'repayment',
    }), 'ledger-validation-failed')
  })

  it('persists payees for general transfers, repayments, and withdrawals', () => {
    const { database, repository, service } = freshService()
    initialize(service)
    const bank = createAccount(service, 'payee-bank')
    const wallet = createAccount(service, 'payee-wallet', { type: 'wallet' })
    const card = createAccount(service, 'payee-card', {
      type: 'credit_card',
      nature: 'liability',
    })

    const general = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'general',
      amountMinor: 10,
      fromAccountId: bank.id,
      toAccountId: wallet.id,
      payee: '朋友转账',
      location: '历史地点',
    }), 'transfer-payee'))
    const repayment = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 10,
      feeMinor: 1,
      fromAccountId: bank.id,
      toAccountId: card.id,
      payee: '招商银行还款',
      location: '历史地点',
    }), 'repayment-payee'))
    const withdrawal = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'withdrawal',
      amountMinor: 10,
      feeMinor: 1,
      fromAccountId: bank.id,
      toAccountId: wallet.id,
      payee: '微信提现吗',
      location: '历史地点',
    }), 'withdrawal-payee'))

    expect(service.getTransaction(general.id)).toMatchObject({ type: 'transfer', payee: '朋友转账' })
    expect(service.getTransaction(repayment.id)).toMatchObject({ type: 'transfer', payee: '招商银行还款' })
    expect(service.getTransaction(withdrawal.id)).toMatchObject({ type: 'transfer', payee: '微信提现吗' })
    for (const row of [general, repayment, withdrawal]) {
      if (row.groupId) {
        // A historic companion may have a distinct location. Hiding the
        // transfer location must not overwrite either record.
        database.db.prepare("UPDATE ledger_transactions SET location = ? WHERE group_id = ? AND type <> 'transfer'")
          .run('历史附加费用地点', row.groupId)
      }
      const updated = service.patchTransaction(row.id, { expectedVersion: row.version, payee: '名称 → 保留' })
      expect(updated).toMatchObject({ payee: '名称 → 保留', amountMinor: row.amountMinor, location: '历史地点' })
      const cleared = service.patchTransaction(row.id, { expectedVersion: updated.version, payee: '' })
      expect(cleared).toMatchObject({ payee: '', amountMinor: row.amountMinor, location: '历史地点' })
      if (row.groupId) expect(repository.listTransactionsByGroupId(row.groupId).find(item => item.type !== 'transfer'))
        .toMatchObject({ location: '历史附加费用地点' })
    }
  })

  it('keeps transfer charges as a grouped expense and edits or deletes the bundle atomically', () => {
    const { repository, service } = freshService()
    initialize(service)
    const bank = createAccount(service, 'bundle-bank', {
      name: '招商银行储蓄卡',
      openingBalanceMinor: 10_000,
    })
    const wallet = createAccount(service, 'bundle-wallet', {
      name: '微信零钱',
      type: 'wallet',
      openingBalanceMinor: 10_000,
    })
    const loan = createAccount(service, 'bundle-loan', {
      name: '花呗',
      type: 'loan',
      nature: 'liability',
    })
    const interestCategory = service.listCategories('expense', false).find((category) => category.systemKey === 'interest')!

    const repayment = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 5_000,
      feeMinor: 300,
      fromAccountId: bank.id,
      toAccountId: loan.id,
    }), 'repayment-bundle'))
    expect(repayment).toMatchObject({
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 5_000,
      groupId: expect.any(String),
    })
    const groupId = repayment.groupId!
    expect(repository.listTransactionsByGroupId(groupId).map((item) => item.type).sort()).toEqual(['expense', 'transfer'])
    expect(repository.listTransactionsByGroupId(groupId).find((item) => item.type === 'expense')).toMatchObject({
      amountMinor: 300,
      accountId: bank.id,
      categoryId: interestCategory.id,
      payee: '花呗还款利息',
    })
    expect(service.getAccount(bank.id).currentBalanceMinor).toBe(4_700)
    expect(service.getAccount(loan.id).currentBalanceMinor).toBe(-5_000)

    service.patchAccount(loan.id, {
      expectedVersion: loan.version,
      name: '花呗账单',
    })
    const patched = service.patchTransaction(repayment.id, {
      expectedVersion: repayment.version,
      amountMinor: 5_500,
      feeMinor: 400,
      note: 'updated repayment',
    })
    expect(patched).toMatchObject({ amountMinor: 5_500, groupId, version: 2 })
    expect(repository.listTransactionsByGroupId(groupId).find((item) => item.type === 'expense')).toMatchObject({
      amountMinor: 400,
      categoryId: interestCategory.id,
      payee: '花呗还款利息',
      note: 'updated repayment',
    })
    expect(service.getAccount(bank.id).currentBalanceMinor).toBe(4_100)
    expect(service.getAccount(loan.id).currentBalanceMinor).toBe(-5_500)

    const rebatePatched = service.patchTransaction(repayment.id, {
      expectedVersion: patched.version,
      feeMinor: -1,
    })
    expect(rebatePatched).toMatchObject({ amountMinor: 5_500, groupId, version: 3 })
    const rebateGroup = repository.listTransactionsByGroupId(groupId, true)
    expect(rebateGroup).toHaveLength(2)
    expect(rebateGroup).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'income', amountMinor: 1, accountId: bank.id, groupId }),
      expect.objectContaining({ type: 'transfer', amountMinor: 5_500, groupId }),
    ]))
    expect(service.getAccount(bank.id).currentBalanceMinor).toBe(4_501)
    expect(service.getAccount(loan.id).currentBalanceMinor).toBe(-5_500)

    const cleared = service.patchTransaction(repayment.id, {
      expectedVersion: rebatePatched.version,
      feeMinor: 0,
    })
    expect(cleared.groupId).toBeUndefined()
    expect(repository.listTransactionsByGroupId(groupId, true)).toEqual([
      expect.objectContaining({ type: 'income', amountMinor: 1, deletedAt: expect.any(Number) }),
    ])
    expect(service.getAccount(bank.id).currentBalanceMinor).toBe(4_500)

    const withdrawal = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'withdrawal',
      amountMinor: 2_000,
      feeMinor: 50,
      fromAccountId: wallet.id,
      toAccountId: bank.id,
      payee: '微信提现吗',
    }), 'withdrawal-bundle'))
    const withdrawalFee = repository.listTransactionsByGroupId(withdrawal.groupId!).find((item) => item.type === 'expense')!
    expect(withdrawalFee.payee).toBe('微信零钱提现手续费')
    service.patchAccount(wallet.id, {
      expectedVersion: wallet.version,
      name: '微信钱包',
    })
    const patchedWithdrawal = service.patchTransaction(withdrawal.id, {
      expectedVersion: withdrawal.version,
      payee: '支付宝提现',
    })
    const patchedWithdrawalFee = repository.listTransactionsByGroupId(patchedWithdrawal.groupId!).find((item) => item.type === 'expense')!
    expect(patchedWithdrawalFee.payee).toBe('微信零钱提现手续费')

    const replacementSource = createAccount(service, 'bundle-replacement-source', {
      name: '支付宝余额',
      type: 'wallet',
      openingBalanceMinor: 10_000,
    })
    const movedWithdrawal = service.patchTransaction(patchedWithdrawal.id, {
      expectedVersion: patchedWithdrawal.version,
      fromAccountId: replacementSource.id,
    })
    const movedWithdrawalFee = repository.listTransactionsByGroupId(movedWithdrawal.groupId!).find((item) => item.type === 'expense')!
    expect(movedWithdrawal).toMatchObject({ fromAccountId: replacementSource.id })
    expect(movedWithdrawalFee).toMatchObject({
      accountId: replacementSource.id,
      payee: '支付宝余额提现手续费',
    })
    expectLedgerError(() => service.getTransaction(withdrawalFee.id), 'ledger-not-found')
    service.deleteTransaction(movedWithdrawal.id, { expectedVersion: movedWithdrawal.version })
    expect(repository.getTransaction(withdrawal.id)?.deletedAt).not.toBeNull()
    expect(repository.getTransaction(withdrawalFee.id)?.deletedAt).not.toBeNull()
    expect(service.getAccount(wallet.id).currentBalanceMinor).toBe(10_000)
    expect(service.getAccount(replacementSource.id).currentBalanceMinor).toBe(10_000)
    expect(service.getAccount(bank.id).currentBalanceMinor).toBe(4_500)
  })

  it('records repayment rebates as signed adjustments without changing principal accounting', () => {
    const { repository, service } = freshService()
    initialize(service)

    for (const [index, feeMinor] of [0, 2_000, -1, -1_000].entries()) {
      const principalMinor = 180_000
      const bank = createAccount(service, `rebate-bank-${index}`, {
        openingBalanceMinor: 500_000,
      })
      const loan = createAccount(service, `rebate-loan-${index}`, {
        type: 'loan',
        nature: 'liability',
      })
      const idempotencyKey = `repayment-adjustment-${index}`
      const request = transactionRequest({
        type: 'transfer',
        transferKind: 'repayment',
        amountMinor: principalMinor,
        feeMinor,
        fromAccountId: bank.id,
        toAccountId: loan.id,
      })
      const result = service.createTransaction(request, idempotencyKey)
      const repayment = transactionFromResult(result)
      const actualDebitMinor = principalMinor + feeMinor

      expect(service.getAccount(bank.id).currentBalanceMinor).toBe(500_000 - actualDebitMinor)
      expect(service.getAccount(loan.id).currentBalanceMinor).toBe(-principalMinor)
      if (feeMinor === 0) {
        expect(repayment.groupId).toBeUndefined()
      } else {
        const companion = repository.listTransactionsByGroupId(repayment.groupId!)
          .find((item) => item.type === (feeMinor < 0 ? 'income' : 'expense'))
        expect(companion).toMatchObject({
          amountMinor: Math.abs(feeMinor),
          accountId: bank.id,
          groupId: repayment.groupId,
        })
      }

      const replay = service.createTransaction(request, idempotencyKey)
      expect(replay.replayed).toBe(true)
      expect(repayment.groupId === undefined ? 1 : repository.listTransactionsByGroupId(repayment.groupId).length)
        .toBe(feeMinor === 0 ? 1 : 2)
    }

    const source = createAccount(service, 'rebate-invalid-source')
    const liability = createAccount(service, 'rebate-invalid-liability', { type: 'loan', nature: 'liability' })
    for (const [transferKind, feeMinor] of [['repayment', -180_000], ['repayment', -180_001], ['general', -1], ['withdrawal', -1]] as const) {
      expectLedgerError(
        () => service.createTransaction(transactionRequest({
          type: 'transfer',
          transferKind,
          amountMinor: 180_000,
          feeMinor,
          fromAccountId: source.id,
          toAccountId: liability.id,
        }), `invalid-repayment-adjustment-${transferKind}-${feeMinor}`),
        transferKind === 'repayment' ? 'ledger-money-non-positive' : 'ledger-validation-failed',
      )
    }
  })

  it('keeps statistics exclusion as an idempotent analytics sidecar', () => {
    const { repository, service } = freshService()
    initialize(service)
    const asset = createAccount(service, 'statistics-exclusion-asset', { openingBalanceMinor: 1_000 })
    const wallet = createAccount(service, 'statistics-exclusion-wallet', { type: 'wallet' })
    const liability = createAccount(service, 'statistics-exclusion-liability', {
      type: 'loan',
      nature: 'liability',
    })
    const expenseCategory = service.listCategories('expense', false)[0]!
    const incomeCategory = service.listCategories('income', false)[0]!
    const expense = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense', amountMinor: 100, accountId: asset.id, categoryId: expenseCategory.id,
    }), 'statistics-exclusion-expense'))
    const income = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'income', amountMinor: 100, accountId: asset.id, categoryId: incomeCategory.id,
    }), 'statistics-exclusion-income'))
    const general = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', amountMinor: 10, fromAccountId: asset.id, toAccountId: wallet.id,
    }), 'statistics-exclusion-general'))
    const withdrawal = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 10,
      fromAccountId: asset.id, toAccountId: wallet.id,
    }), 'statistics-exclusion-withdrawal'))
    const repayment = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 200,
      fromAccountId: asset.id, toAccountId: liability.id,
    }), 'statistics-exclusion-repayment'))
    const adjustment = JSON.parse(service.adjustAccount(asset.id, {
      targetBalanceMinor: 781,
      expectedCalculatedBalanceMinor: 780,
      occurredAt: TEST_NOW,
      note: 'statistics exclusion adjustment',
    }, 'statistics-exclusion-adjustment').responseBodyJson).adjustment
    const before = repository.getTransaction(expense.id)!

    expect(service.excludeTransactionFromStatistics(expense.id)).toEqual({
      transactionId: expense.id,
      excludedFromStatistics: true,
    })
    expect(service.excludeTransactionFromStatistics(expense.id)).toEqual({
      transactionId: expense.id,
      excludedFromStatistics: true,
    })
    expect(service.getTransaction(expense.id).excludedFromStatistics).toBe(true)
    expect(repository.getTransaction(expense.id)).toEqual(before)

    expect(service.restoreTransactionToStatistics(expense.id)).toEqual({
      transactionId: expense.id,
      excludedFromStatistics: false,
    })
    expect(service.restoreTransactionToStatistics(expense.id)).toEqual({
      transactionId: expense.id,
      excludedFromStatistics: false,
    })
    expect(repository.getTransaction(expense.id)).toEqual(before)

    for (const id of [general.id, withdrawal.id, adjustment.id]) {
      expectLedgerError(
        () => service.excludeTransactionFromStatistics(id),
        'ledger-validation-failed',
      )
    }

    const repaymentBefore = repository.getTransaction(repayment.id)!
    expect(service.excludeTransactionFromStatistics(repayment.id).excludedFromStatistics).toBe(true)
    const changedToGeneral = service.patchTransaction(repayment.id, {
      expectedVersion: repaymentBefore.version,
      transferKind: 'general',
    })
    expect(changedToGeneral.excludedFromStatistics).toBe(false)
    const changedBackToRepayment = service.patchTransaction(repayment.id, {
      expectedVersion: changedToGeneral.version,
      transferKind: 'repayment',
    })
    expect(changedBackToRepayment.excludedFromStatistics).toBe(false)

    const groupedRepayment = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 300, feeMinor: 20,
      fromAccountId: asset.id, toAccountId: liability.id,
    }), 'statistics-exclusion-grouped-repayment'))
    const companion = repository.listTransactionsByGroupId(groupedRepayment.groupId!)
      .find((transaction) => transaction.type === 'expense')!
    expect(service.excludeTransactionFromStatistics(companion.id)).toEqual({
      transactionId: companion.id,
      excludedFromStatistics: true,
    })
    expect(repository.isTransactionExcludedFromStatistics(companion.id)).toBe(true)

    const rebate = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 300, feeMinor: -1,
      fromAccountId: asset.id, toAccountId: liability.id,
    }), 'statistics-exclusion-grouped-rebate'))
    const rebateCompanion = repository.listTransactionsByGroupId(rebate.groupId!)
      .find((transaction) => transaction.type === 'income')!
    expect(service.excludeTransactionFromStatistics(rebateCompanion.id)).toEqual({
      transactionId: rebateCompanion.id,
      excludedFromStatistics: true,
    })
    expect(service.excludeTransactionFromStatistics(rebateCompanion.id)).toEqual({
      transactionId: rebateCompanion.id,
      excludedFromStatistics: true,
    })
    expect(service.restoreTransactionToStatistics(rebateCompanion.id)).toEqual({
      transactionId: rebateCompanion.id,
      excludedFromStatistics: false,
    })
    expectLedgerError(() => service.getTransaction(rebateCompanion.id), 'ledger-not-found')

    service.deleteTransaction(rebate.id, { expectedVersion: rebate.version })
    expectLedgerError(
      () => service.excludeTransactionFromStatistics(rebateCompanion.id),
      'ledger-transaction-deleted',
    )

    service.deleteTransaction(income.id, { expectedVersion: income.version })
    expectLedgerError(
      () => service.excludeTransactionFromStatistics(income.id),
      'ledger-transaction-deleted',
    )
    expectLedgerError(
      () => service.restoreTransactionToStatistics(income.id),
      'ledger-transaction-deleted',
    )
  })

  it('refreshes a repayment companion payee when its destination account changes', () => {
    const { repository, service } = freshService()
    initialize(service)
    const source = createAccount(service, 'repayment-identity-source', {
      name: '招商银行储蓄卡',
      openingBalanceMinor: 10_000,
    })
    const originalDestination = createAccount(service, 'repayment-identity-original-destination', {
      name: '花呗账单',
      type: 'loan',
      nature: 'liability',
    })
    const replacementDestination = createAccount(service, 'repayment-identity-replacement-destination', {
      name: '京东白条',
      type: 'loan',
      nature: 'liability',
    })

    const repayment = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 5_000,
      feeMinor: 300,
      fromAccountId: source.id,
      toAccountId: originalDestination.id,
    }), 'repayment-destination-identity-change'))
    const originalFee = repository.listTransactionsByGroupId(repayment.groupId!).find((item) => item.type === 'expense')!
    expect(originalFee.payee).toBe('花呗账单还款利息')

    const patched = service.patchTransaction(repayment.id, {
      expectedVersion: repayment.version,
      toAccountId: replacementDestination.id,
    })
    const patchedFee = repository.listTransactionsByGroupId(patched.groupId!).find((item) => item.type === 'expense')!

    expect(patched).toMatchObject({ toAccountId: replacementDestination.id })
    expect(patchedFee).toMatchObject({
      id: originalFee.id,
      accountId: source.id,
      payee: '京东白条还款利息',
    })
  })

  it('refreshes a companion payee when a transfer changes from repayment to withdrawal', () => {
    const { repository, service } = freshService()
    initialize(service)
    const source = createAccount(service, 'transfer-kind-identity-source', {
      name: '招商银行储蓄卡',
      openingBalanceMinor: 10_000,
    })
    const repaymentDestination = createAccount(service, 'transfer-kind-identity-repayment-destination', {
      name: '花呗账单',
      type: 'loan',
      nature: 'liability',
    })
    const withdrawalDestination = createAccount(service, 'transfer-kind-identity-withdrawal-destination', {
      name: '微信零钱',
      type: 'wallet',
    })

    const repayment = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 5_000,
      feeMinor: 300,
      fromAccountId: source.id,
      toAccountId: repaymentDestination.id,
    }), 'transfer-kind-identity-change'))
    const originalFee = repository.listTransactionsByGroupId(repayment.groupId!).find((item) => item.type === 'expense')!
    expect(originalFee.payee).toBe('花呗账单还款利息')

    const patched = service.patchTransaction(repayment.id, {
      expectedVersion: repayment.version,
      transferKind: 'withdrawal',
      toAccountId: withdrawalDestination.id,
    })
    const patchedFee = repository.listTransactionsByGroupId(patched.groupId!).find((item) => item.type === 'expense')!

    expect(patched).toMatchObject({
      transferKind: 'withdrawal',
      toAccountId: withdrawalDestination.id,
      feeMode: 'extra',
    })
    expect(patchedFee).toMatchObject({
      id: originalFee.id,
      accountId: source.id,
      payee: '招商银行储蓄卡提现手续费',
    })
  })

  it('applies withdrawal fees as either an extra debit or a deducted receipt', () => {
    const { repository, service } = freshService()
    initialize(service)
    const source = createAccount(service, 'withdrawal-source', { type: 'wallet', openingBalanceMinor: 10_000 })
    const destination = createAccount(service, 'withdrawal-destination', { openingBalanceMinor: 0 })

    const extra = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'withdrawal',
      amountMinor: 2_000,
      feeMinor: 50,
      feeMode: 'extra',
      fromAccountId: source.id,
      toAccountId: destination.id,
    }), 'withdrawal-extra'))
    expect(extra).toMatchObject({ amountMinor: 2_000, feeMode: 'extra' })
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(7_950)
    expect(service.getAccount(destination.id).currentBalanceMinor).toBe(2_000)

    const deducted = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      transferKind: 'withdrawal',
      amountMinor: 1_000,
      feeMinor: 25,
      feeMode: 'deducted',
      fromAccountId: source.id,
      toAccountId: destination.id,
    }), 'withdrawal-deducted'))
    expect(deducted).toMatchObject({ amountMinor: 975, feeMode: 'deducted' })
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(6_950)
    expect(service.getAccount(destination.id).currentBalanceMinor).toBe(2_975)
    expect(repository.listTransactionsByGroupId(deducted.groupId!).find((item) => item.type === 'expense')).toMatchObject({ amountMinor: 25 })
  })

  it('rejects generic Adjustment creation and validates current-state references and time boundaries', () => {
    const { service } = freshService()
    initialize(service)
    const account = createAccount(service, 'future-account', { openingDate: '2026-02-01' })
    const expenseCategory = service.listCategories('expense', false)[0]!

    expectLedgerError(
      () => service.createTransaction(transactionRequest({
        type: 'adjustment',
        accountId: account.id,
        targetBalanceMinor: 1,
        expectedCalculatedBalanceMinor: 0,
      }), 'generic-adjustment'),
      'ledger-validation-failed',
    )
    expectLedgerError(
      () => service.createTransaction(transactionRequest({
        type: 'expense',
        amountMinor: 1,
        accountId: account.id,
        categoryId: expenseCategory.id,
      }), 'opening-conflict'),
      'ledger-opening-date-conflict',
    )
    expectLedgerError(
      () => service.createTransaction(transactionRequest({
        type: 'expense',
        amountMinor: 1,
        accountId: account.id,
        categoryId: expenseCategory.id,
        occurredAt: TEST_NOW + 60_001,
      }), 'future-conflict'),
      'ledger-validation-failed',
    )

    const archived = createAccount(service, 'archived-for-transaction')
    service.archiveAccount(archived.id, { expectedVersion: archived.version })
    expectLedgerError(
      () => service.createTransaction(transactionRequest({
        type: 'expense',
        amountMinor: 1,
        accountId: archived.id,
        categoryId: expenseCategory.id,
      }), 'archived-account-create'),
      'ledger-archived-account',
    )
  })

  it('atomically patches a transaction across Accounts and Categories and enforces type/field rules', () => {
    const { service } = freshService()
    initialize(service)
    const first = createAccount(service, 'patch-first')
    const second = createAccount(service, 'patch-second')
    const firstCategory = createCategory(service, 'patch-category-first', { name: 'Patch first' })
    const secondCategory = createCategory(service, 'patch-category-second', { name: 'Patch second' })
    const created = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense',
      amountMinor: 100,
      accountId: first.id,
      categoryId: firstCategory.id,
    }), 'patch-transaction'))

    const patched = service.patchTransaction(created.id, {
      expectedVersion: created.version,
      amountMinor: 150,
      accountId: second.id,
      categoryId: secondCategory.id,
      note: 'moved',
    })
    expect(patched).toMatchObject({
      id: created.id,
      amountMinor: 150,
      accountId: second.id,
      categoryId: secondCategory.id,
      note: 'moved',
      version: 2,
    })
    expect(service.getAccount(first.id).currentBalanceMinor).toBe(0)
    expect(service.getAccount(second.id).currentBalanceMinor).toBe(-150)

    expectLedgerError(
      () => service.patchTransaction(created.id, { expectedVersion: 2, type: 'income' }),
      'ledger-transaction-type-immutable',
    )
    expectLedgerError(
      () => service.patchTransaction(created.id, { expectedVersion: 2, fromAccountId: first.id }),
      'ledger-validation-failed',
    )

    const archivedCategory = createCategory(service, 'archived-patch-category', { name: 'Archived patch' })
    service.archiveCategory(archivedCategory.id, { expectedVersion: archivedCategory.version })
    expectLedgerError(
      () => service.patchTransaction(created.id, {
        expectedVersion: 2,
        categoryId: archivedCategory.id,
      }),
      'ledger-archived-category',
    )
  })

  it('distinguishes missing and archived candidate Accounts before PATCH version checks', () => {
    const { service } = freshService()
    initialize(service)
    const account = createAccount(service, 'patch-candidate-source')
    const category = service.listCategories('expense', false)[0]!
    const transaction = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense',
      amountMinor: 1,
      accountId: account.id,
      categoryId: category.id,
    }), 'patch-candidate-transaction'))
    const archived = createAccount(service, 'patch-candidate-archived')
    service.archiveAccount(archived.id, { expectedVersion: archived.version })

    expectLedgerError(
      () => service.patchTransaction(transaction.id, {
        expectedVersion: transaction.version,
        accountId: 'missing-account',
      }),
      'ledger-not-found',
    )
    expectLedgerError(
      () => service.patchTransaction(transaction.id, {
        expectedVersion: 99,
        accountId: 'missing-account',
      }),
      'ledger-version-conflict',
    )
    expectLedgerError(
      () => service.patchTransaction(transaction.id, {
        expectedVersion: 99,
        accountId: archived.id,
      }),
      'ledger-archived-account',
    )
  })

  it('applies the same missing-versus-archived candidate contract to Transfer PATCH', () => {
    const { service } = freshService()
    initialize(service)
    const from = createAccount(service, 'transfer-candidate-from', { openingBalanceMinor: 100 })
    const to = createAccount(service, 'transfer-candidate-to', { openingBalanceMinor: -100 })
    const transfer = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      amountMinor: 100,
      fromAccountId: from.id,
      toAccountId: to.id,
    }), 'transfer-candidate-transaction'))
    const archived = createAccount(service, 'transfer-candidate-archived')
    service.archiveAccount(archived.id, { expectedVersion: archived.version })

    expectLedgerError(
      () => service.patchTransaction(transfer.id, {
        expectedVersion: transfer.version,
        toAccountId: 'missing-account',
      }),
      'ledger-not-found',
    )
    expectLedgerError(
      () => service.patchTransaction(transfer.id, {
        expectedVersion: 99,
        toAccountId: 'missing-account',
      }),
      'ledger-version-conflict',
    )
    expectLedgerError(
      () => service.patchTransaction(transfer.id, {
        expectedVersion: 99,
        toAccountId: archived.id,
      }),
      'ledger-archived-account',
    )
  })

  it('advances pagination once for changes to deductions even if the net income stays fixed', () => {
    const { service, repository } = freshService()
    initialize(service)
    const account = createAccount(service, 'composition')
    const category = service.listCategories('income', false)[0]!
    const income = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'income', accountId: account.id, categoryId: category.id, amountMinor: 80,
    }), 'composition-income'))
    const revision = repository.transactionRevision()
    const tax = { id: 'tax', name: '个税', amountMinor: 20 }
    service.patchTransaction(income.id, { expectedVersion: 1, grossAmountMinor: 100, deductions: [tax] })
    expect(repository.transactionRevision()).toBe(revision + 1)
    service.patchTransaction(income.id, { expectedVersion: 2, grossAmountMinor: 100,
      deductions: [{ ...tax, name: '扣款' }], note: 'updated' })
    expect(repository.transactionRevision()).toBe(revision + 2)
    service.patchTransaction(income.id, { expectedVersion: 3, grossAmountMinor: 80, deductions: [] })
    expect(repository.transactionRevision()).toBe(revision + 3)
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(80)
  })

  it('replays a withdrawn v86 transaction receipt only for the exact original request with no location', () => {
    const { service, database: { db } } = freshService()
    initialize(service)
    const account = createAccount(service, 'v86-replay-account')
    const category = service.listCategories('income', false)[0]!
    const input = parseTransactionCreateRequest({ type: 'income', accountId: account.id, categoryId: category.id, occurredAt: TEST_NOW,
      amountMinor: 80, grossAmountMinor: 100, deductions: [{ id: 'tax', name: '个税', amountMinor: 20 }], payee: '工资', note: '原备注' })
    const result = service.createTransaction(input, 'v86-replay')
    const { location: _location, ...legacyRequest } = input as Extract<LedgerTransactionCreateRequest, { type: 'income' }>
    const { location: _receiptLocation, ...legacyReceipt } = JSON.parse(result.responseBodyJson)
    // The actual v86 parser and receipt serializer omitted location altogether.
    db.prepare('UPDATE ledger_idempotency SET request_fingerprint = ?, response_body_json = ? WHERE idempotency_key = ?')
      .run(fingerprintLedgerMutation(legacyRequest), stableSerializeLedgerJson(legacyReceipt), 'v86-replay')
    const original = db.prepare('SELECT * FROM ledger_transactions').all()
    expect(service.createTransaction(input, 'v86-replay')).toMatchObject({ replayed: true, responseBodyJson: stableSerializeLedgerJson(legacyReceipt) })
    expectLedgerError(() => service.createTransaction(parseTransactionCreateRequest({ ...legacyRequest, location: 'different' }), 'v86-replay'), 'ledger-idempotency-conflict')
    expectLedgerError(() => service.createTransaction(parseTransactionCreateRequest({ ...legacyRequest, note: 'different' }), 'v86-replay'), 'ledger-idempotency-conflict')
    expect(db.prepare('SELECT * FROM ledger_transactions').all()).toEqual(original)
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(80)
  })

  it('retains and allows shortening a historical over-limit note without changing the new-note limit', () => {
    const { service, database: { db } } = freshService()
    initialize(service)
    const account = createAccount(service, 'long-note-account')
    const category = service.listCategories('expense', false)[0]!
    const input = transactionRequest({ type: 'expense', accountId: account.id, categoryId: category.id,
      amountMinor: 1, note: '原'.repeat(2000) })
    const transaction = transactionFromResult(service.createTransaction(input, 'long-note'))
    const historical = input.note + '\n交易地点：深圳'
    db.prepare('UPDATE ledger_transactions SET note = ? WHERE id = ?').run(historical, transaction.id)
    const saved = service.patchTransaction(transaction.id, { expectedVersion: transaction.version, payee: '新对象', note: historical })
    expect(saved).toMatchObject({ note: historical, amountMinor: 1, payee: '新对象' })
    expectLedgerError(() => service.patchTransaction(transaction.id, { expectedVersion: saved.version, note: historical + '长' }), 'ledger-validation-failed')
    expect(service.getTransaction(transaction.id)).toEqual(saved)
    const shortened = service.patchTransaction(transaction.id, { expectedVersion: saved.version, note: historical.slice(1) })
    expect(shortened.note).toBe(historical.slice(1))
    const canonical = service.patchTransaction(transaction.id, { expectedVersion: shortened.version, note: '已整理' })
    expectLedgerError(() => service.patchTransaction(transaction.id, { expectedVersion: canonical.version, note: historical }), 'ledger-validation-failed')
    expect(() => parseTransactionCreateRequest({ ...input, note: historical })).toThrow()
  })

  it('allows only text edits on transactions that reference an archived Account', () => {
    const { service } = freshService()
    initialize(service)
    const account = createAccount(service, 'archived-history-account')
    const expenseCategory = service.listCategories('expense', false)[0]!
    const incomeCategory = service.listCategories('income', false)[0]!
    const expense = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense',
      amountMinor: 100,
      accountId: account.id,
      categoryId: expenseCategory.id,
    }), 'archived-expense'))
    transactionFromResult(service.createTransaction(transactionRequest({
      type: 'income',
      amountMinor: 100,
      accountId: account.id,
      categoryId: incomeCategory.id,
    }), 'archived-income'))
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(0)
    service.archiveAccount(account.id, { expectedVersion: account.version })

    expectLedgerError(
      () => service.patchTransaction(expense.id, { expectedVersion: 99, amountMinor: 1 }),
      'ledger-archived-account',
    )
    expectLedgerError(
      () => service.deleteTransaction(expense.id, { expectedVersion: 99 }),
      'ledger-archived-account',
    )
    const renamed = service.patchTransaction(expense.id, {
      expectedVersion: expense.version,
      note: 'historical note',
      payee: 'historical payee',
    })
    expect(renamed).toMatchObject({ version: 2, note: 'historical note', payee: 'historical payee' })
  })

  it.each([
    { fromNature: 'asset' as const, toNature: 'asset' as const },
    { fromNature: 'asset' as const, toNature: 'liability' as const },
    { fromNature: 'liability' as const, toNature: 'asset' as const },
    { fromNature: 'liability' as const, toNature: 'liability' as const },
  ])('keeps archived Transfer references safe for $fromNature to $toNature', ({ fromNature, toNature }) => {
    const { service } = freshService()
    initialize(service)
    const from = createAccount(service, `archived-transfer-from-${fromNature}`, {
      type: fromNature === 'asset' ? 'bank' : 'loan',
      nature: fromNature,
      openingBalanceMinor: fromNature === 'asset' ? 100 : -100,
    })
    const to = createAccount(service, `archived-transfer-to-${toNature}`, {
      type: toNature === 'asset' ? 'wallet' : 'credit_card',
      nature: toNature,
      openingBalanceMinor: toNature === 'asset' ? -100 : 100,
    })
    const transfer = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer',
      amountMinor: 100,
      fromAccountId: from.id,
      toAccountId: to.id,
    }), `archived-transfer-${fromNature}-${toNature}`))
    expect(service.getAccount(from.id).currentBalanceMinor).toBe(0)
    expect(service.getAccount(to.id).currentBalanceMinor).toBe(0)

    service.archiveAccount(from.id, { expectedVersion: from.version })
    service.archiveAccount(to.id, { expectedVersion: to.version })
    const notePatch = service.patchTransaction(transfer.id, {
      expectedVersion: transfer.version,
      note: 'archived transfer note',
    })
    expect(notePatch).toMatchObject({ version: 2, note: 'archived transfer note' })
    expectLedgerError(
      () => service.deleteTransaction(transfer.id, { expectedVersion: notePatch.version }),
      'ledger-archived-account',
    )
  })

  it('soft deletes every transaction type and makes deletion terminal and balance-neutral', () => {
    const { repository, service } = freshService()
    initialize(service)
    const account = createAccount(service, 'delete-account')
    const other = createAccount(service, 'delete-other')
    const expenseCategory = service.listCategories('expense', false)[0]!
    const incomeCategory = service.listCategories('income', false)[0]!
    const income = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'income', amountMinor: 100, accountId: account.id, categoryId: incomeCategory.id,
    }), 'delete-income'))
    const expense = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense', amountMinor: 20, accountId: account.id, categoryId: expenseCategory.id,
    }), 'delete-expense'))
    const transfer = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', amountMinor: 30, fromAccountId: account.id, toAccountId: other.id,
    }), 'delete-transfer'))
    const adjustmentResult = service.adjustAccount(account.id, {
      targetBalanceMinor: 60,
      expectedCalculatedBalanceMinor: 50,
      occurredAt: TEST_NOW,
      note: 'delete adjustment',
    }, 'delete-adjustment')
    expect(adjustmentResult.responseStatus).toBe(201)
    const adjustment = (JSON.parse(adjustmentResult.responseBodyJson) as {
      adjustment: { id: string; version: number }
    }).adjustment

    for (const transaction of [income, expense, transfer, adjustment]) {
      const deleted = service.deleteTransaction(transaction.id, { expectedVersion: 1 })
      expect(deleted).toMatchObject({ id: transaction.id, version: 2 })
      expect(deleted.deletedAt).not.toBeNull()
      expectLedgerError(
        () => service.patchTransaction(transaction.id, null),
        'ledger-transaction-deleted',
      )
      expectLedgerError(
        () => service.patchTransaction(transaction.id, { expectedVersion: 2, note: 'blocked' }),
        'ledger-transaction-deleted',
      )
    }

    expect(service.getAccount(account.id).currentBalanceMinor).toBe(0)
    expect(service.getAccount(other.id).currentBalanceMinor).toBe(0)
    expect(repository.hasAccountHistory(account.id)).toBe(true)
    expect(repository.getTransaction(adjustment.id)?.deletedAt).not.toBeNull()
    const repeated = service.deleteTransaction(income.id, { expectedVersion: 1 })
    expect(repeated).toMatchObject({ id: income.id, version: 2 })
  })

  it('keeps terminal DELETE idempotent after the referenced Account is archived', () => {
    const { repository, service } = freshService()
    initialize(service)
    const account = createAccount(service, 'terminal-delete-account')
    const category = service.listCategories('expense', false)[0]!
    const expense = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense',
      amountMinor: 100,
      accountId: account.id,
      categoryId: category.id,
    }), 'terminal-delete-expense'))

    expect(service.getAccount(account.id).currentBalanceMinor).toBe(-100)
    const deleted = service.deleteTransaction(expense.id, { expectedVersion: 1 })
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(0)
    const deletedRow = repository.getTransaction(expense.id)
    expect(deletedRow).not.toBeNull()
    const archived = service.archiveAccount(account.id, { expectedVersion: account.version })
    expect(archived).toMatchObject({ archivedAt: expect.any(Number), currentBalanceMinor: 0 })

    const beforeRetry = repository.getTransaction(expense.id)
    expect(beforeRetry).toEqual(deletedRow)

    for (const expectedVersion of [1, 2, 999]) {
      expect(service.deleteTransaction(expense.id, { expectedVersion })).toEqual(deleted)
    }

    for (const command of [
      {},
      { expectedVersion: 0 },
      { expectedVersion: -1 },
      { expectedVersion: 1.5 },
      { expectedVersion: Number.MAX_SAFE_INTEGER + 1 },
      { expectedVersion: '1' },
    ]) {
      expectLedgerError(
        () => service.deleteTransaction(expense.id, command),
        'ledger-validation-failed',
      )
    }

    expect(repository.getTransaction(expense.id)).toEqual(beforeRetry)
    expect(service.getAccount(account.id)).toMatchObject({
      archivedAt: expect.any(Number),
      currentBalanceMinor: 0,
    })
    expect(repository.hasAccountHistory(account.id)).toBe(true)
  })

  it('replays immutable create snapshots and applies Adjustment no-op/concurrency semantics', () => {
    const { service } = freshService()
    initialize(service)
    const account = createAccount(service, 'adjustment-account')
    const expenseCategory = service.listCategories('expense', false)[0]!
    const noOpRequest = {
      targetBalanceMinor: 0,
      expectedCalculatedBalanceMinor: 0,
      occurredAt: TEST_NOW,
      note: 'already reconciled',
    }
    const noOp = service.adjustAccount(account.id, noOpRequest, 'adjustment-no-op')
    expect(noOp.responseStatus).toBe(200)
    expect(JSON.parse(noOp.responseBodyJson)).toMatchObject({ adjustment: null, noOp: true, account: { currentBalanceMinor: 0 } })

    const income = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'income', amountMinor: 10, accountId: account.id, categoryId: service.listCategories('income', false)[0]!.id,
    }), 'adjustment-balance-change'))
    expect(income.amountMinor).toBe(10)
    const replayNoOp = service.adjustAccount(account.id, noOpRequest, 'adjustment-no-op')
    expect(replayNoOp.replayed).toBe(true)
    expect(replayNoOp.responseBodyJson).toBe(noOp.responseBodyJson)

    const mismatchKey = 'adjustment-retry-after-conflict'
    expectLedgerError(
      () => service.adjustAccount(account.id, {
        targetBalanceMinor: 20,
        expectedCalculatedBalanceMinor: 0,
        occurredAt: TEST_NOW,
        note: '',
      }, mismatchKey),
      'ledger-balance-conflict',
    )
    const adjusted = service.adjustAccount(account.id, {
      targetBalanceMinor: 20,
      expectedCalculatedBalanceMinor: 10,
      occurredAt: TEST_NOW,
      note: 'reconciled',
    }, mismatchKey)
    expect(adjusted.responseStatus).toBe(201)
    const adjustedReplay = service.adjustAccount(account.id, {
      targetBalanceMinor: 20,
      expectedCalculatedBalanceMinor: 10,
      occurredAt: TEST_NOW,
      note: 'reconciled',
    }, mismatchKey)
    expect(adjustedReplay.replayed).toBe(true)
    expect(adjustedReplay.responseBodyJson).toBe(adjusted.responseBodyJson)
    const adjustment = JSON.parse(adjusted.responseBodyJson) as { adjustment: { id: string; version: number } }
    expect(adjustment.adjustment.version).toBe(1)

    const notePatch = service.patchTransaction(adjustment.adjustment.id, {
      expectedVersion: 1,
      note: 'corrected note',
    })
    expect(notePatch.version).toBe(2)
    expectLedgerError(
      () => service.patchTransaction(adjustment.adjustment.id, {
        expectedVersion: 2,
        adjustmentTargetBalanceMinor: 21,
      }),
      'ledger-adjustment-immutable',
    )
    const deleted = service.deleteTransaction(adjustment.adjustment.id, { expectedVersion: 2 })
    expect(deleted.deletedAt).not.toBeNull()
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(10)

    expectLedgerError(
      () => service.adjustAccount(account.id, {
        targetBalanceMinor: 11,
        expectedCalculatedBalanceMinor: 10,
        occurredAt: TEST_NOW,
        note: 'different payload',
      }, mismatchKey),
      'ledger-idempotency-conflict',
    )

    const createdResult = service.createTransaction(transactionRequest({
      type: 'expense', amountMinor: 3, accountId: account.id, categoryId: expenseCategory.id,
    }), 'transaction-replay')
    const created = transactionFromResult(createdResult)
    const snapshot = createdResult.responseBodyJson
    service.patchTransaction(created.id, { expectedVersion: 1, note: 'changed after create' })
    const replay = service.createTransaction(transactionRequest({
      type: 'expense', amountMinor: 3, accountId: account.id, categoryId: expenseCategory.id,
    }), 'transaction-replay')
    expect(replay.replayed).toBe(true)
    expect(replay.responseBodyJson).toBe(snapshot)
  })

  it('rejects Adjustment delta subtraction overflow without consuming the request key', () => {
    const { service } = freshService()
    initialize(service)
    const account = createAccount(service, 'adjustment-overflow', {
      openingBalanceMinor: -Number.MAX_SAFE_INTEGER,
    })
    const request = {
      targetBalanceMinor: Number.MAX_SAFE_INTEGER,
      expectedCalculatedBalanceMinor: -Number.MAX_SAFE_INTEGER,
      occurredAt: TEST_NOW,
      note: 'overflow',
    }
    expectLedgerError(
      () => service.adjustAccount(account.id, request, 'adjustment-overflow-key'),
      'ledger-money-overflow',
    )
    const row = service.getAccount(account.id)
    expect(row.currentBalanceMinor).toBe(-Number.MAX_SAFE_INTEGER)
  })
})

describe('Ledger financial write safety', () => {
  const max = Number.MAX_SAFE_INTEGER

  function setup() {
    const fixture = freshService()
    initialize(fixture.service)
    const income = createCategory(fixture.service, 'safe-income', { kind: 'income', name: 'Test income' })
    const expense = createCategory(fixture.service, 'safe-expense')
    const { db } = fixture.database
    const snapshot = () => ({
      transactions: db.prepare('SELECT * FROM ledger_transactions ORDER BY id').all(),
      exclusions: db.prepare('SELECT * FROM ledger_transaction_statistics_exclusions').all(),
      batches: db.prepare('SELECT * FROM ledger_transaction_deletion_batches').all(),
      members: db.prepare('SELECT * FROM ledger_transaction_deletion_members').all(),
      revisions: db.prepare('SELECT * FROM ledger_ai_changes ORDER BY revision').all(),
      idempotency: db.prepare('SELECT * FROM ledger_idempotency ORDER BY operation_scope, idempotency_key').all(),
    })
    return { ...fixture, income, expense, snapshot }
  }

  it.each([
    { type: 'income', nature: 'asset', openingBalanceMinor: max },
    { type: 'expense', nature: 'asset', openingBalanceMinor: -max },
    { type: 'expense', nature: 'liability', openingBalanceMinor: max },
  ] as const)('rolls back an overflowing $type for a $nature account', ({ type, nature, openingBalanceMinor }) => {
    const { service, income, expense, snapshot } = setup()
    const account = createAccount(service, 'safe-account', {
      nature, type: nature === 'asset' ? 'bank' : 'loan', openingBalanceMinor,
    })
    const request = transactionRequest({
      type, accountId: account.id, categoryId: (type === 'income' ? income : expense).id, amountMinor: 1,
    })
    const before = snapshot()
    expectLedgerError(() => service.createTransaction(request, 'safe-create'), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(openingBalanceMinor)
    const retry = transactionRequest({ ...request, type: type === 'income' ? 'expense' : 'income', categoryId: (type === 'income' ? expense : income).id })
    expect(service.createTransaction(retry, 'safe-create').responseStatus).toBe(201)
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(openingBalanceMinor - Math.sign(openingBalanceMinor))
  })

  it('rolls back a transfer when only the destination overflows', () => {
    const { service, snapshot } = setup()
    const source = createAccount(service, 'safe-source')
    const destination = createAccount(service, 'safe-destination', { name: 'Destination', openingBalanceMinor: max })
    const before = snapshot()
    expectLedgerError(() => service.createTransaction(transactionRequest({
      type: 'transfer', fromAccountId: source.id, toAccountId: destination.id, amountMinor: 1,
    }), 'safe-transfer'), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(0)
    expect(service.getAccount(destination.id).currentBalanceMinor).toBe(max)
  })

  it('checks withdrawal totals and restores the requested amount before editing', () => {
    const { service, repository, snapshot } = setup()
    // Both account balances would fit even if the actual debit did not.
    const source = createAccount(service, 'safe-source', { openingBalanceMinor: max })
    const destination = createAccount(service, 'safe-destination', { name: 'Destination' })
    const request = transactionRequest({
      type: 'transfer', transferKind: 'withdrawal', fromAccountId: source.id,
      toAccountId: destination.id, amountMinor: max, feeMinor: 1, feeMode: 'extra',
    })
    const before = snapshot()
    expectLedgerError(() => service.createTransaction(request, 'safe-withdrawal'), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    const deducted = transactionFromResult(service.createTransaction(
      transactionRequest({ ...request, feeMode: 'deducted' }), 'safe-withdrawal',
    ))
    expect(deducted.amountMinor).toBe(max - 1)
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(0)
    const deductedState = snapshot()
    expectLedgerError(() => service.patchTransaction(deducted.id, {
      expectedVersion: deducted.version, feeMode: 'extra',
    }), 'ledger-money-overflow')
    expect(snapshot()).toEqual(deductedState)
    const extra = service.patchTransaction(deducted.id, {
      expectedVersion: deducted.version, feeMode: 'extra', amountMinor: max - 1,
    })
    expect(extra).toMatchObject({ amountMinor: max - 1, feeMode: 'extra' })
    const back = service.patchTransaction(deducted.id, { expectedVersion: extra.version, feeMode: 'deducted' })
    expect(back).toMatchObject({ amountMinor: max - 2, feeMode: 'deducted' })
    expect(repository.listTransactionsByGroupId(deducted.groupId!)).toHaveLength(2)
  })

  it('validates a converted repayment using the original withdrawal request amount', () => {
    const { service, snapshot } = setup()
    const source = createAccount(service, 'safe-source')
    const destination = createAccount(service, 'safe-destination', { name: 'Destination' })
    const loan = createAccount(service, 'safe-loan', { name: 'Loan', type: 'loan', nature: 'liability' })
    const request = {
      type: 'transfer', fromAccountId: source.id, toAccountId: loan.id,
      transferKind: 'repayment', amountMinor: max, feeMinor: 1,
    }
    expectLedgerError(() => service.createTransaction(transactionRequest(request), 'safe-repayment'), 'ledger-money-overflow')
    expectLedgerError(() => service.createTransaction(transactionRequest({
      ...request, feeMinor: -max,
    }), 'safe-repayment'), 'ledger-money-non-positive')
    const deducted = transactionFromResult(service.createTransaction(transactionRequest({
      ...request, toAccountId: destination.id, transferKind: 'withdrawal', feeMode: 'deducted',
    }), 'safe-repayment'))
    const before = snapshot()
    const patch = { expectedVersion: deducted.version, transferKind: 'repayment', toAccountId: loan.id }
    expectLedgerError(() => service.patchTransaction(deducted.id, patch), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    const rebate = service.patchTransaction(deducted.id, { ...patch, feeMinor: -(max - 1) })
    expect(rebate.amountMinor).toBe(max)
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(-1)
  })

  it('checks the final grouped balance and rolls back companion and exclusion edits', () => {
    const { service, snapshot } = setup()
    const source = createAccount(service, 'safe-source', { openingBalanceMinor: -max + 1 })
    const destination = createAccount(service, 'safe-destination', { name: 'Destination' })
    const loan = createAccount(service, 'safe-loan', { name: 'Loan', type: 'loan', nature: 'liability' })
    const request = {
      type: 'transfer', fromAccountId: source.id, toAccountId: loan.id,
      transferKind: 'repayment', amountMinor: 2,
    }
    const beforeCreate = snapshot()
    expectLedgerError(() => service.createTransaction(transactionRequest({
      ...request, feeMinor: 1,
    }), 'safe-bundle'), 'ledger-money-overflow')
    expect(snapshot()).toEqual(beforeCreate)
    const repayment = transactionFromResult(service.createTransaction(transactionRequest({
      ...request, feeMinor: -1,
    }), 'safe-bundle'))
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(-max)
    service.excludeTransactionFromStatistics(repayment.id)
    const beforePatch = snapshot()
    expectLedgerError(() => service.patchTransaction(repayment.id, {
      expectedVersion: repayment.version, transferKind: 'withdrawal', toAccountId: destination.id, feeMinor: 1,
    }), 'ledger-money-overflow')
    expect(snapshot()).toEqual(beforePatch)
    expectLedgerError(() => service.patchTransaction(repayment.id, {
      expectedVersion: repayment.version, feeMinor: 1,
    }), 'ledger-money-overflow')
    expect(snapshot()).toEqual(beforePatch)
  })

  it('rejects a historical peak on both backfill and time-only edit without changing the ledger', () => {
    const { service, income, expense, snapshot } = setup()
    const bank = createAccount(service, 'bank', { openingBalanceMinor: max, openingDate: '2025-12-01' })
    service.createTransaction(transactionRequest({
      type: 'expense', accountId: bank.id, amountMinor: 1, categoryId: expense.id, occurredAt: TEST_NOW - 1,
    }), 'safe-debit')
    const credit = { type: 'income', accountId: bank.id, categoryId: income.id, amountMinor: 1 }
    const before = snapshot()
    expectLedgerError(() => service.createTransaction(transactionRequest({ ...credit, occurredAt: TEST_NOW - 2 }),
      'early-credit'), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    const saved = transactionFromResult(service.createTransaction(transactionRequest(credit), 'late-credit'))
    const after = snapshot()
    expectLedgerError(() => service.patchTransaction(saved.id, {
      expectedVersion: saved.version, occurredAt: TEST_NOW - 2,
    }), 'ledger-money-overflow')
    expect(snapshot()).toEqual(after)
  })

  it('keeps a budget editable if a later rebate takes its remaining amount out of range', () => {
    const { service, database } = setup()
    const bank = createAccount(service, 'bank')
    const loan = createAccount(service, 'loan', { name: 'Loan', type: 'loan', nature: 'liability' })
    const budget = createLedgerBudgetService(database.db, () => TEST_NOW)
    budget.change({ kind: 'default', amountMinor: max })
    service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', fromAccountId: bank.id, toAccountId: loan.id,
      amountMinor: 50, feeMinor: -1,
    }), 'rebate')
    expect(budget.readCurrent()).toMatchObject({ budgetMinor: max, spentMinor: -1, remainingMinor: null, dailyAllowanceMinor: null })
    expect(budget.change({ kind: 'default', amountMinor: max - 1 }).remainingMinor).toBe(max)
    expectLedgerError(() => budget.change({ kind: 'default', amountMinor: max }), 'ledger-money-overflow')
    expect(budget.readCurrent()?.remainingMinor).toBe(max)
  })

  it('accepts a safe final balance despite an out-of-range partial sum in reverse transaction order', () => {
    const { service, income, expense } = setup()
    const source = createAccount(service, 'safe-source', { openingDate: '2025-12-31' })
    const loan = createAccount(service, 'safe-loan', { name: 'Loan', type: 'loan', nature: 'liability' })
    service.createTransaction(transactionRequest({
      type: 'income', accountId: source.id, categoryId: income.id, amountMinor: max,
      occurredAt: TEST_NOW - 2,
    }), 'safe-earlier-credit')
    service.createTransaction(transactionRequest({
      type: 'expense', accountId: source.id, categoryId: expense.id, amountMinor: max,
      occurredAt: TEST_NOW - 1,
    }), 'safe-later-debit')
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(0)
    transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', fromAccountId: source.id, toAccountId: loan.id,
      amountMinor: 2, feeMinor: -1,
    }), 'safe-final-balance'))
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(-1)
  })

  it('validates both the original and new account on an edit and rolls back an unsafe deletion', () => {
    const { service, income, expense, snapshot } = setup()
    const original = createAccount(service, 'safe-original', { openingBalanceMinor: max })
    const other = createAccount(service, 'safe-other', { name: 'Other', openingBalanceMinor: -max })
    const third = createAccount(service, 'safe-third', { name: 'Third' })
    const debit = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense', accountId: original.id, categoryId: expense.id, amountMinor: 2,
    }), 'safe-debit'))
    const credit = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'income', accountId: original.id, categoryId: income.id, amountMinor: 1,
    }), 'safe-credit'))
    const before = snapshot()
    expectLedgerError(() => service.patchTransaction(debit.id, {
      expectedVersion: debit.version, accountId: third.id, amountMinor: 1,
    }), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    expectLedgerError(() => service.deleteTransaction(debit.id, { expectedVersion: debit.version }), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    expect(service.getAccount(original.id).currentBalanceMinor).toBe(max - 1)
    service.deleteTransaction(credit.id, { expectedVersion: credit.version })
    const beforeNewAccount = snapshot()
    expectLedgerError(() => service.patchTransaction(debit.id, {
      expectedVersion: debit.version, accountId: other.id,
    }), 'ledger-money-overflow')
    expect(snapshot()).toEqual(beforeNewAccount)
    expect(service.deleteTransaction(debit.id, { expectedVersion: debit.version }).deletedAt).toBe(TEST_NOW)
  })

  it('checks only affected account histories once and keeps opening edits and adjustments guarded', () => {
    const { service, income, repository, snapshot } = setup()
    const account = createAccount(service, 'safe-adjustment')
    const updated = service.patchAccount(account.id, { expectedVersion: account.version, openingBalanceMinor: -max })
    expect(updated.currentBalanceMinor).toBe(-max)
    expectLedgerError(() => service.patchAccount(account.id, {
      expectedVersion: updated.version, openingBalanceMinor: max + 1,
    }), 'ledger-validation-failed')
    const destination = createAccount(service, 'safe-destination', { name: 'Destination' })
    const unrelated = createAccount(service, 'safe-unrelated', { name: 'Unrelated' })
    const credit = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'income', accountId: account.id, categoryId: income.id, amountMinor: max,
    }), 'safe-adjustment-credit'))
    const iterate = vi.spyOn(repository, 'iterateActiveTransactionsForAccount')
    const transfer = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', fromAccountId: account.id, toAccountId: destination.id, amountMinor: 2,
      transferKind: 'withdrawal', feeMinor: 1, feeMode: 'deducted',
    }), 'safe-source-withdrawal'))
    expect(transfer.amountMinor).toBe(1)
    expect(iterate.mock.calls).toEqual([[account.id], [destination.id]])
    expect(iterate).not.toHaveBeenCalledWith(unrelated.id)
    expect(service.getAccount(account.id).currentBalanceMinor).toBe(-2)
    const before = snapshot()
    expectLedgerError(() => service.adjustAccount(account.id, {
      expectedCalculatedBalanceMinor: -2, targetBalanceMinor: 1, occurredAt: TEST_NOW, note: 'Safe delta only',
    }, 'safe-adjustment-request'), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    expectLedgerError(() => service.patchAccount(account.id, {
      expectedVersion: updated.version, openingBalanceMinor: 0,
    }), 'ledger-validation-failed')
    expect(service.getTransaction(credit.id).amountMinor).toBe(max)
  })

  it('keeps both members and the deletion batch intact when a grouped restore would overflow', () => {
    const { service, expense, snapshot } = setup()
    const source = createAccount(service, 'safe-source', { openingBalanceMinor: -max + 3 })
    const loan = createAccount(service, 'safe-loan', { name: 'Loan', type: 'loan', nature: 'liability' })
    const parent = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', fromAccountId: source.id, toAccountId: loan.id,
      amountMinor: 2, feeMinor: 1,
    }), 'safe-restore'))
    service.excludeTransactionFromStatistics(parent.id)
    service.deleteTransaction(parent.id, { expectedVersion: parent.version })
    const entry = service.listTransactionRecycleBin({ legacy: false, limit: 20, offset: 0 }).entries[0]!
    const debit = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'expense', accountId: source.id, categoryId: expense.id, amountMinor: 1,
    }), 'safe-restore-blocker'))
    const command = { batchId: entry.batchId, expectedVersion: entry.transaction.version }
    const before = snapshot()
    expectLedgerError(() => service.restoreDeletedTransaction(parent.id, command), 'ledger-money-overflow')
    expect(snapshot()).toEqual(before)
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(-max + 2)
    service.deleteTransaction(debit.id, { expectedVersion: debit.version })
    expect(service.restoreDeletedTransaction(parent.id, command)).toMatchObject({
      deletedAt: null, excludedFromStatistics: true,
    })
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(-max)
  })
})

describe('Ledger Category service lifecycle', () => {
  it('uses normalized identity for create/rename/kind changes, including archived rows', () => {
    const { service } = freshService()
    initialize(service)

    const category = createCategory(service, 'custom-category', { name: '  Foo  ' })
    expect(category.normalizedName).toBe('foo')
    expectLedgerError(
      () => createCategory(service, 'duplicate-category', { name: 'FOO' }),
      'ledger-duplicate-category',
    )
    const oppositeKind = createCategory(service, 'opposite-kind', { kind: 'income', name: 'FOO' })
    expect(oppositeKind.kind).toBe('income')

    const renamed = service.patchCategory(category.id, {
      expectedVersion: category.version,
      name: 'Bar',
    })
    expect(renamed).toMatchObject({ id: category.id, name: 'Bar', normalizedName: 'bar', version: 2 })
    const archived = service.archiveCategory(renamed.id, { expectedVersion: renamed.version })
    expect(archived.normalizedName).toBe('bar')
    expectLedgerError(
      () => createCategory(service, 'archived-duplicate', { name: ' BAR ' }),
      'ledger-duplicate-category',
    )
    expectLedgerError(
      () => service.patchCategory(category.id, { expectedVersion: archived.version, name: 'Other' }),
      'ledger-archived-category',
    )
    const restored = service.restoreCategory(category.id, { expectedVersion: archived.version })
    expect(restored).toMatchObject({ id: category.id, archivedAt: null, version: 4 })
    expect(service.restoreCategory(category.id, { expectedVersion: restored.version }).version)
      .toBe(restored.version)
    expect(service.deleteCategory(oppositeKind.id, { expectedVersion: oppositeKind.version })).toEqual({
      deleted: true,
      id: oppositeKind.id,
    })
  })

  it('freezes kind after any history and counts soft-deleted history for physical delete', () => {
    const { repository, service } = freshService()
    initialize(service)
    const account = createAccount(service, 'category-history-account')
    const category = createCategory(service, 'category-history', { name: 'Historical' })
    repository.insertTransaction({
      id: 'category-history-transaction',
      type: 'expense',
      amountMinor: 1,
      accountId: account.id,
      categoryId: category.id,
      occurredAt: 1_700_000_001_000,
      payee: '',
      note: '',
      deletedAt: 1_700_000_002_000,
      version: 1,
      createdAt: 1_700_000_001_000,
      updatedAt: 1_700_000_002_000,
    })

    expectLedgerError(
      () => service.patchCategory(category.id, { expectedVersion: category.version, kind: 'income' }),
      'ledger-validation-failed',
    )
    const renamed = service.patchCategory(category.id, {
      expectedVersion: category.version,
      name: 'Renamed historical',
    })
    expect(renamed.normalizedName).toBe('renamed historical')
    expectLedgerError(
      () => service.deleteCategory(category.id, { expectedVersion: renamed.version }),
      'ledger-category-has-history',
    )
  })

  it('does not move a category with history to the recycle bin', () => {
    const { repository, service } = freshService()
    initialize(service)
    const account = createAccount(service, 'recycle-bin-history-account')
    const category = createCategory(service, 'recycle-bin-history-category', { name: 'Used category' })
    repository.insertTransaction({
      id: 'recycle-bin-history-transaction',
      type: 'expense',
      amountMinor: 1,
      accountId: account.id,
      categoryId: category.id,
      occurredAt: 1_700_000_001_000,
      payee: '',
      note: '',
      deletedAt: null,
      version: 1,
      createdAt: 1_700_000_001_000,
      updatedAt: 1_700_000_001_000,
    })

    expectLedgerError(
      () => service.archiveCategory(category.id, { expectedVersion: category.version }),
      'ledger-category-has-history',
    )
    expect(repository.getCategory(category.id)?.archivedAt).toBeNull()
  })

  it('replays the original Category snapshot after later lifecycle changes', () => {
    const { service } = freshService()
    initialize(service)
    const request = categoryRequest({ name: 'Replay category' })
    const first = service.createCategory(request, 'category-replay')
    const category = JSON.parse(first.responseBodyJson) as LedgerCategoryDto
    service.archiveCategory(category.id, { expectedVersion: category.version })
    const replay = service.createCategory(request, 'category-replay')
    expect(replay.replayed).toBe(true)
    expect(replay.responseBodyJson).toBe(first.responseBodyJson)
  })
})

describe('Ledger service error priority', () => {
  it('applies lifecycle/version gates before lower-priority checks', () => {
    const { service } = freshService()
    initialize(service)
    const account = createAccount(service, 'priority-account', { openingBalanceMinor: 10 })
    expectLedgerError(
      () => service.archiveAccount(account.id, { expectedVersion: 99 }),
      'ledger-version-conflict',
    )

    const zero = createAccount(service, 'priority-archived')
    const archivedAccount = service.archiveAccount(zero.id, { expectedVersion: zero.version })
    expectLedgerError(
      () => service.patchAccount(zero.id, { expectedVersion: 99, openingBalanceMinor: 1 }),
      'ledger-archived-account',
    )
    expect(archivedAccount.currentBalanceMinor).toBe(0)

    expectLedgerError(
      () => service.patchAccount('missing-account', null),
      'ledger-not-found',
    )
    expectLedgerError(
      () => service.patchCategory('missing-category', { malformed: true }),
      'ledger-not-found',
    )
  })

  it('returns the canonical pair and currency errors for Account creation', () => {
    const { service } = freshService()
    initialize(service)
    expectLedgerError(
      () => service.createAccount(accountRequest({ type: 'credit_card', nature: 'asset' }), 'bad-pair'),
      'ledger-invalid-account-pair',
    )
    expectLedgerError(
      () => service.createAccount(accountRequest({ currency: 'USD' }), 'bad-currency'),
      'ledger-currency-mismatch',
    )
  })
})

describe('Ledger transaction recycle bin', () => {
  function setupRecovery(currency = 'CNY') {
    const fixture = freshService()
    const { service } = fixture
    expect(service.createSettings(settingsRequest({ baseCurrency: currency }), 'settings-init').responseStatus).toBe(201)
    const source = createAccount(service, 'recovery-source', { name: 'Recovery source', currency })
    const destination = createAccount(service, 'recovery-destination', { name: 'Recovery destination', currency })
    const liability = createAccount(service, 'recovery-liability', { name: 'Recovery loan', nature: 'liability', type: 'loan', currency })
    const category = createCategory(service, 'recovery-category')
    const expenseRequest = transactionRequest({
      type: 'expense', amountMinor: 75, accountId: source.id, categoryId: category.id, payee: 'Test expense',
    })
    return { ...fixture, source, destination, liability, category, expenseRequest }
  }

  function bin(service: LedgerService, legacy = false) {
    return service.listTransactionRecycleBin({ legacy, limit: 20, offset: 0 })
  }

  function recoveryCommand(service: LedgerService, id: string, legacy = false) {
    const entry = bin(service, legacy).entries.find((item) => item.transaction.id === id)
    expect(entry).toBeDefined()
    return { batchId: entry!.batchId, expectedVersion: entry!.transaction.version }
  }

  it.each([
    { currency: 'CNY', kind: 'general', amountMinor: 10_000, storedMinor: 10_000 },
    { currency: 'CNY', kind: 'repayment', amountMinor: 10_000, storedMinor: 10_000 },
    { currency: 'CNY', kind: 'withdrawal', amountMinor: 10_000, storedMinor: 10_000 },
    { currency: 'CNY', kind: 'repayment', amountMinor: 150_000, storedMinor: 150_000, feeMinor: 30_000, totalMinor: 180_000 },
    { currency: 'CNY', kind: 'repayment', amountMinor: 180_000, storedMinor: 180_000, feeMinor: -1, totalMinor: 179_999 },
    { currency: 'CNY', kind: 'withdrawal', amountMinor: 10_000, storedMinor: 10_000, feeMinor: 200, feeMode: 'extra', totalMinor: 10_200 },
    { currency: 'CNY', kind: 'withdrawal', amountMinor: 10_000, storedMinor: 9_800, feeMinor: 200, feeMode: 'deducted', totalMinor: 10_000 },
    { currency: 'JPY', kind: 'repayment', amountMinor: 1_500, storedMinor: 1_500, feeMinor: 300, totalMinor: 1_800 },
    { currency: 'KWD', kind: 'repayment', amountMinor: Number.MAX_SAFE_INTEGER - 1, storedMinor: Number.MAX_SAFE_INTEGER - 1, feeMinor: 1, totalMinor: Number.MAX_SAFE_INTEGER },
  ])('projects the pre-deletion amount for $currency $kind $amountMinor ($feeMinor, $feeMode)', ({
    currency, kind, amountMinor, storedMinor, feeMinor, feeMode, totalMinor,
  }) => {
    const { service, repository, source, destination, liability } = setupRecovery(currency)
    const parent = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: kind, amountMinor,
      ...(feeMinor !== undefined ? { feeMinor } : {}),
      ...(feeMode !== undefined ? { feeMode } : {}),
      fromAccountId: source.id, toAccountId: (kind === 'repayment' ? liability : destination).id,
    }), 'deleted-display-transfer'))
    const projections = createLedgerProjections(repository, { now: () => TEST_NOW })
    const [active] = projections.listTransactions({}).transactions
    service.deleteTransaction(parent.id, { expectedVersion: parent.version })
    const page = bin(service)
    const [deleted] = page.entries
    expect(page.currency).toBe(currency)
    expect(deleted?.transaction).toMatchObject({ id: parent.id, type: 'transfer', amountMinor: storedMinor })
    const bundle = totalMinor === undefined ? undefined : { chargeMinor: feeMinor, totalMinor }
    expect(active?.type === 'transfer' && active.bundle).toEqual(bundle)
    expect(deleted?.transaction.type === 'transfer' && deleted.transaction.bundle).toEqual(bundle)
  })

  it.each(['income', 'expense'] as const)('keeps the raw minor amount of a deleted standalone %s', (type) => {
    const { service, source, category } = setupRecovery()
    const categoryId = type === 'expense' ? category.id
      : createCategory(service, 'recovery-income-category', { kind: 'income' }).id
    const transaction = transactionFromResult(service.createTransaction(transactionRequest({
      type, amountMinor: 10_000, accountId: source.id, categoryId,
    }), 'deleted-display-standalone'))
    service.deleteTransaction(transaction.id, { expectedVersion: transaction.version })
    expect(bin(service).entries[0]?.transaction).toMatchObject({ id: transaction.id, type, amountMinor: 10_000 })
  })

  it('still lists a deletion batch when its total exceeds safe minor units', () => {
    const { service, database, source, destination } = setupRecovery()
    const parent = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'withdrawal', amountMinor: 100, feeMinor: 1,
      fromAccountId: source.id, toAccountId: destination.id,
    }), 'deleted-overflow'))
    service.deleteTransaction(parent.id, { expectedVersion: parent.version })
    database.db.prepare('UPDATE ledger_transactions SET amount_minor = ? WHERE id = ?')
      .run(Number.MAX_SAFE_INTEGER, parent.id)
    const [entry] = bin(service).entries
    expect(entry).toMatchObject({ purgeBlockedReason: null, transaction: { id: parent.id, amountMinor: Number.MAX_SAFE_INTEGER } })
    expect(entry?.transaction).not.toHaveProperty('bundle')
    expect(service.purgeDeletedTransaction(parent.id, recoveryCommand(service, parent.id))).toEqual({ deleted: true, id: parent.id })
  })

  it('enforces the 30-day boundary, preserves statistics exclusion and resets retention after re-deletion', () => {
    const { service, database, repository, source, expenseRequest } = setupRecovery()
    const transaction = transactionFromResult(service.createTransaction(expenseRequest, 'retention-restore'))
    service.excludeTransactionFromStatistics(transaction.id)
    service.deleteTransaction(transaction.id, { expectedVersion: transaction.version })
    const first = recoveryCommand(service, transaction.id)
    expect(first.batchId).toEqual(expect.any(String))
    expect(service.getAccount(source.id).currentBalanceMinor).toBe(0)

    let timestamp = TEST_NOW + LEDGER_TRANSACTION_RETENTION_MS - 1
    const laterService = createLedgerService(database.db, repository, { now: () => timestamp })
    expect(bin(laterService).entries[0]?.remainingDays).toBe(1)
    expect(laterService.purgeExpiredTransactions()).toEqual({ purgedCount: 0, failures: [] })
    const restored = laterService.restoreDeletedTransaction(transaction.id, first)
    expect(restored).toMatchObject({ deletedAt: null, version: 3, excludedFromStatistics: true })
    expect(laterService.getAccount(source.id).currentBalanceMinor).toBe(-75)
    expect(bin(service).total).toBe(0)

    laterService.deleteTransaction(transaction.id, { expectedVersion: restored.version })
    const second = recoveryCommand(laterService, transaction.id)
    expect(bin(laterService).entries[0]?.remainingDays).toBe(30)
    expect(second.batchId).not.toBe(first.batchId)
    expectLedgerError(() => laterService.restoreDeletedTransaction(transaction.id, {
      batchId: first.batchId, expectedVersion: second.expectedVersion,
    }), 'ledger-version-conflict')
    timestamp += LEDGER_TRANSACTION_RETENTION_MS
    expect(bin(laterService).entries[0]?.remainingDays).toBe(0)
    expect(expectLedgerError(() => laterService.restoreDeletedTransaction(transaction.id, second),
      'ledger-transaction-recovery-blocked').details).toEqual({ reason: 'recovery-window-expired' })
    expect(laterService.purgeExpiredTransactions()).toEqual({ purgedCount: 1, failures: [] })
    expect(laterService.purgeExpiredTransactions()).toEqual({ purgedCount: 0, failures: [] })
    expect(repository.getTransaction(transaction.id)).toBeNull()
  })

  it('only releases account and category protection after all persisted references are gone', () => {
    const { service, repository, database, source, destination, category, expenseRequest } = setupRecovery()
    const projections = createLedgerProjections(repository, { now: () => TEST_NOW })
    const expense = transactionFromResult(service.createTransaction(expenseRequest, 'lifecycle-expense'))
    const other = transactionFromResult(service.createTransaction(expenseRequest, 'lifecycle-other-expense'))
    const transfer = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', amountMinor: 100, fromAccountId: source.id, toAccountId: destination.id,
    }), 'lifecycle-transfer'))
    const returnTransfer = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', amountMinor: 100, fromAccountId: destination.id, toAccountId: source.id,
    }), 'lifecycle-return-transfer'))
    const deleteAndPurge = (transaction: typeof expense) => {
      service.deleteTransaction(transaction.id, { expectedVersion: transaction.version })
      service.purgeDeletedTransaction(transaction.id, recoveryCommand(service, transaction.id))
    }

    service.deleteTransaction(expense.id, { expectedVersion: expense.version })
    expect(projections.getAccountTransactions(source.id, {}).hasHistory).toBe(true)
    expectLedgerError(() => service.deleteAccount(source.id, { expectedVersion: source.version }), 'ledger-account-has-history')
    expectLedgerError(() => service.archiveCategory(category.id, { expectedVersion: category.version }), 'ledger-category-has-history')
    service.purgeDeletedTransaction(expense.id, recoveryCommand(service, expense.id))

    expect(projections.getAccountTransactions(source.id, {}).hasHistory).toBe(true)
    expect(repository.hasCategoryHistory(category.id)).toBe(true)
    service.deleteTransaction(other.id, { expectedVersion: other.version })
    expect(repository.hasCategoryHistory(category.id)).toBe(true)
    service.purgeDeletedTransaction(other.id, recoveryCommand(service, other.id))
    expect(repository.hasCategoryHistory(category.id)).toBe(false)

    expect(service.getAccount(source.id).currentBalanceMinor).toBe(0)
    const temporarilyArchived = service.archiveAccount(source.id, { expectedVersion: source.version })
    expectLedgerError(() => service.deleteAccount(source.id, { expectedVersion: temporarilyArchived.version }), 'ledger-account-has-history')
    const active = service.restoreAccount(source.id, { expectedVersion: temporarilyArchived.version })
    deleteAndPurge(transfer)
    expect(projections.getAccountTransactions(source.id, {}).hasHistory).toBe(true)
    service.deleteTransaction(returnTransfer.id, { expectedVersion: returnTransfer.version })
    const archived = service.archiveAccount(source.id, { expectedVersion: active.version })
    expectLedgerError(() => service.deleteAccount(source.id, { expectedVersion: archived.version }), 'ledger-account-has-history')
    service.purgeDeletedTransaction(returnTransfer.id, recoveryCommand(service, returnTransfer.id))

    expect(projections.getAccountTransactions(source.id, {}).hasHistory).toBe(false)
    expect(projections.getAccountTransactions(destination.id, {}).hasHistory).toBe(false)
    expect(service.deleteAccount(source.id, { expectedVersion: archived.version })).toEqual({ deleted: true, id: source.id })
    const archivedCategory = service.archiveCategory(category.id, { expectedVersion: category.version })
    expect(service.deleteCategory(category.id, { expectedVersion: archivedCategory.version })).toEqual({ deleted: true, id: category.id })
    expect(database.db.pragma('foreign_key_check')).toEqual([])
  })

  it.each([
    { transferKind: 'repayment', feeMinor: 20 },
    { transferKind: 'repayment', feeMinor: -1 },
    { transferKind: 'withdrawal', feeMinor: 20, feeMode: 'extra' },
    { transferKind: 'withdrawal', feeMinor: 20, feeMode: 'deducted' },
  ].flatMap((options) => [
    { options, action: 'manual' }, { options, action: 'automatic' },
  ] as const))('restores and purges complete $options.transferKind groups with fee $options.feeMinor ($options.feeMode, $action)', ({ options, action }) => {
    const { service, repository, database, source, liability, destination, expenseRequest } = setupRecovery()
    service.createTransaction(expenseRequest, 'group-recovery-unrelated-active-expense')
    const recipient = options.transferKind === 'repayment' ? liability : destination
    const request = transactionRequest({
      type: 'transfer', amountMinor: 180_000, fromAccountId: source.id, toAccountId: recipient.id, ...options,
    })
    const parent = transactionFromResult(service.createTransaction(request, 'group-recovery'))
    const groupId = parent.groupId!
    const originalMembers = repository.listTransactionsByGroupId(groupId)
    const companion = originalMembers.find((member) => member.id !== parent.id)!
    if (options.transferKind === 'repayment') service.excludeTransactionFromStatistics(parent.id)
    service.excludeTransactionFromStatistics(companion.id)

    const projections = createLedgerProjections(repository, { now: () => TEST_NOW })
    const financials = () => ({
      overview: projections.getOverview({ scope: 'month' }),
      transactions: projections.listTransactions({}),
      cashflow: projections.getTrend(12),
      wealth: projections.getWealthTrend(12),
      accountTrends: [source, recipient].map((account) => projections.getAccountBalanceTrend(account.id, 30)),
      accountBalances: service.listAccounts(true).map((account) => account.currentBalanceMinor),
      accountRunningBalances: [source, recipient].map(({ id }) => projections.getAccountTransactions(id, {}).transactions),
      export: createLedgerAnalysisExportSnapshot(database.db, { now: () => TEST_NOW }),
      aiAnalysis: projections.getAnalysisSnapshot({ kind: 'cashflow', from: '2026-01-01', to: '2026-01-31' }),
    })

    service.deleteTransaction(parent.id, { expectedVersion: parent.version })
    const first = recoveryCommand(service, parent.id)
    expect(bin(service).entries).toMatchObject([{ transaction: { id: parent.id }, relatedCount: 1 }])
    const restored = service.restoreDeletedTransaction(parent.id, first)
    expect(repository.listTransactionsByGroupId(groupId)).toMatchObject(
      originalMembers.map((member) => ({ id: member.id, type: member.type, amountMinor: member.amountMinor, version: 3 })),
    )
    expect(repository.isTransactionExcludedFromStatistics(companion.id)).toBe(true)

    service.deleteTransaction(parent.id, { expectedVersion: restored.version })
    const second = recoveryCommand(service, parent.id)
    const beforePurge = financials()
    if (action === 'manual') {
      expect(service.purgeDeletedTransaction(parent.id, second)).toEqual({ deleted: true, id: parent.id })
    } else {
      const laterService = createLedgerService(database.db, repository, {
        now: () => TEST_NOW + LEDGER_TRANSACTION_RETENTION_MS + LEDGER_RECYCLE_BIN_DAY_MS,
      })
      expect(laterService.purgeExpiredTransactions()).toEqual({ purgedCount: 1, failures: [] })
    }
    expect(financials()).toEqual(beforePurge)
    expect(repository.listTransactionsByGroupId(groupId, true)).toEqual([])
    expect(repository.isTransactionExcludedFromStatistics(companion.id)).toBe(false)
    expect(repository.isTransactionExcludedFromStatistics(parent.id)).toBe(false)
    expect(bin(service).total).toBe(0)
    expect(database.db.prepare('SELECT COUNT(*) FROM ledger_transaction_deletion_members').pluck().get()).toBe(0)
    expect(database.db.prepare('SELECT COUNT(*) FROM ledger_transaction_deletion_batches').pluck().get()).toBe(0)
    expectLedgerError(() => service.restoreDeletedTransaction(parent.id, second), 'ledger-not-found')
    expect(expectLedgerError(() => service.createTransaction(request, 'group-recovery'), 'ledger-transaction-purged').status).toBe(410)
    expect(repository.getIdempotencyRecord(LEDGER_IDEMPOTENCY_OPERATION_SCOPES.transactions, 'group-recovery')).toMatchObject({
      responseBodyJson: '{}', resultId: null, responseStatus: 410,
    })
    expect(database.db.pragma('foreign_key_check')).toEqual([])
  })

  it('purges a historical group and an edit tombstone without restoring either or touching the live transfer', () => {
    const { service, repository, database, source, liability } = setupRecovery()
    const request = transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 180_000,
      feeMinor: -1, fromAccountId: source.id, toAccountId: liability.id,
    })
    const edited = transactionFromResult(service.createTransaction(request, 'legacy-edited'))
    const live = service.patchTransaction(edited.id, { expectedVersion: edited.version, feeMinor: 0 })
    const tombstone = repository.listTransactionsByGroupId(edited.groupId!, true)[0]!
    const historical = transactionFromResult(service.createTransaction(request, 'legacy-repayment'))
    // Simulate the pre-batch delete path while leaving the live edit tombstone independent.
    database.db.prepare('UPDATE ledger_transactions SET deleted_at = ?, version = 2 WHERE group_id = ?')
      .run(TEST_NOW, historical.groupId!)
    const legacy = bin(service, true)
    expect(legacy.total).toBe(2)
    expect(legacy.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ transaction: expect.objectContaining({ id: tombstone.id, amountMinor: 1 }), companionTombstone: true, batchId: null }),
      expect.objectContaining({ transaction: expect.objectContaining({ id: historical.id, amountMinor: 180_000 }), relatedCount: 1, batchId: null }),
    ]))
    expect(legacy.entries.find(({ transaction }) => transaction.id === historical.id)?.transaction).not.toHaveProperty('bundle')
    expect(service.listTransactionRecycleBin({ legacy: true, limit: 1, offset: 1 })).toMatchObject({
      entries: [legacy.entries[1]], total: 2,
    })
    for (const id of [tombstone.id, historical.id]) {
      const command = recoveryCommand(service, id, true)
      expect(expectLedgerError(() => service.restoreDeletedTransaction(id, command), 'ledger-transaction-recovery-blocked').details)
        .toEqual({ reason: 'legacy-deletion' })
      service.purgeDeletedTransaction(id, command)
    }
    expect(service.getTransaction(live.id)).toEqual(live)
    expect(repository.listTransactionsByGroupId(historical.groupId!, true)).toEqual([])
    expect(repository.getTransaction(tombstone.id)).toBeNull()
    expectLedgerError(() => service.createTransaction(request, 'legacy-repayment'), 'ledger-transaction-purged')
  })

  it('purges an obsolete companion independently of the active or batched group members', () => {
    const { service, repository, source, liability } = setupRecovery()
    const parent = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 100, feeMinor: 3,
      fromAccountId: source.id, toAccountId: liability.id,
    }), 'group-with-obsolete-companions'))
    const active = repository.listTransactionsByGroupId(parent.groupId!)
    const companion = active.find((member) => member.id !== parent.id)!
    const older = { ...companion, id: 'older-companion', occurredAt: TEST_NOW - 10, deletedAt: TEST_NOW }
    const old = { ...companion, id: 'old-companion', amountMinor: 90, deletedAt: TEST_NOW }
    repository.insertTransaction(older)
    repository.insertTransaction(old)

    service.purgeDeletedTransaction(older.id, recoveryCommand(service, older.id, true))
    expect(repository.listTransactionsByGroupId(parent.groupId!)).toEqual(active)
    service.deleteTransaction(parent.id, { expectedVersion: parent.version })
    expect(bin(service).entries[0]?.transaction).toMatchObject({ bundle: { chargeMinor: 3, totalMinor: 103 } })
    expect(bin(service, true).entries[0]).toMatchObject({ companionTombstone: true, transaction: { id: old.id, amountMinor: 90 } })
    const batch = recoveryCommand(service, parent.id)
    service.purgeDeletedTransaction(old.id, recoveryCommand(service, old.id, true))
    expect(repository.listTransactionsByGroupId(parent.groupId!, true).map((member) => member.id)).toEqual(active.map((member) => member.id))
    expect(service.restoreDeletedTransaction(parent.id, batch).deletedAt).toBeNull()
    expect(repository.listTransactionsByGroupId(parent.groupId!, true)).toHaveLength(2)
  })

  it('keeps the batch intact when a restored transaction would affect an archived account', () => {
    const { service, repository, source, expenseRequest } = setupRecovery()
    const expense = transactionFromResult(service.createTransaction(expenseRequest, 'archived-account-restore'))
    service.deleteTransaction(expense.id, { expectedVersion: expense.version })
    const command = recoveryCommand(service, expense.id)
    const archived = service.archiveAccount(source.id, { expectedVersion: source.version })
    expectLedgerError(() => service.restoreDeletedTransaction(expense.id, command), 'ledger-archived-account')
    expect(recoveryCommand(service, expense.id)).toEqual(command)
    expect(repository.listActiveTransactionsForAccount(source.id)).toEqual([])
    service.restoreAccount(source.id, { expectedVersion: archived.version })
    expect(service.restoreDeletedTransaction(expense.id, command).deletedAt).toBeNull()
  })

  it('blocks purging an active transaction or an incomplete batch and preserves balance adjustment history', () => {
    const { service, repository, database, source, liability, expenseRequest } = setupRecovery()
    const expense = transactionFromResult(service.createTransaction(expenseRequest, 'active-purge'))
    expect(expectLedgerError(() => service.purgeDeletedTransaction(expense.id, { batchId: null, expectedVersion: 1 }),
      'ledger-transaction-recovery-blocked').details).toEqual({ reason: 'active-transaction' })
    expect(service.getTransaction(expense.id).deletedAt).toBeNull()

    const parent = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 100, feeMinor: 3,
      fromAccountId: source.id, toAccountId: liability.id,
    }), 'malformed-group'))
    const companion = repository.listTransactionsByGroupId(parent.groupId!).find((member) => member.id !== parent.id)!
    service.deleteTransaction(parent.id, { expectedVersion: parent.version })
    const command = recoveryCommand(service, parent.id)
    database.db.prepare('UPDATE ledger_transactions SET version = version + 1 WHERE id = ?').run(companion.id)
    expect(bin(service).entries[0]?.purgeBlockedReason).toBe('inconsistent-batch')
    expect(bin(service).entries[0]?.transaction).not.toHaveProperty('bundle')
    database.db.prepare('DELETE FROM ledger_transaction_deletion_members WHERE transaction_id = ?').run(companion.id)
    expect(bin(service).entries[0]).toMatchObject({ purgeBlockedReason: 'inconsistent-batch', transaction: { amountMinor: 100 } })
    expect(bin(service).entries[0]?.transaction).not.toHaveProperty('bundle')
    for (const mutate of [service.restoreDeletedTransaction, service.purgeDeletedTransaction]) {
      expect(expectLedgerError(() => mutate(parent.id, command), 'ledger-transaction-recovery-blocked').details)
        .toEqual({ reason: 'inconsistent-batch' })
    }
    expect(repository.listTransactionsByGroupId(parent.groupId!, true)).toHaveLength(2)

    const adjustment = JSON.parse(service.adjustAccount(source.id, {
      occurredAt: TEST_NOW, targetBalanceMinor: 0, expectedCalculatedBalanceMinor: -75, note: '',
    }, 'protected-adjustment').responseBodyJson).adjustment
    const deleted = service.deleteTransaction(adjustment.id, { expectedVersion: adjustment.version })
    expect(expectLedgerError(() => service.purgeDeletedTransaction(deleted.id, recoveryCommand(service, deleted.id)),
      'ledger-transaction-recovery-blocked').details).toEqual({ reason: 'adjustment-history' })
    expect(repository.hasAccountHistory(source.id)).toBe(true)
  })

  it.each(['account', 'category', 'time', 'multiple parents', 'deleted fee', 'deleted parent'])(
    'preserves malformed groups on edit and deletion (%s)', fault => {
      const { service, repository, database: { db }, source, destination, category, liability } = setupRecovery()
      const parent = transactionFromResult(service.createTransaction(transactionRequest({
        type: 'transfer', transferKind: 'repayment', amountMinor: 10000, feeMinor: 350,
        fromAccountId: source.id, toAccountId: liability.id,
      }), 'unsafe-group'))
      const members = () => repository.listTransactionsByGroupId(parent.groupId!, true)
      const fee = members().find(row => row.type === 'expense')!
      expect(hasInvalidActiveTransferGroups(db)).toBe(false)
      if (fault === 'account') db.prepare('UPDATE ledger_transactions SET account_id = ? WHERE id = ?').run(destination.id, fee.id)
      if (fault === 'category') db.prepare('UPDATE ledger_transactions SET category_id = ? WHERE id = ?').run(category.id, fee.id)
      if (fault === 'time') db.prepare('UPDATE ledger_transactions SET occurred_at = occurred_at - 1 WHERE id = ?').run(fee.id)
      if (fault === 'multiple parents') repository.insertTransaction({ ...repository.getTransaction(parent.id)!, id: 'duplicate' })
      if (fault.startsWith('deleted')) db.prepare('UPDATE ledger_transactions SET deleted_at = ? WHERE id = ?')
        .run(TEST_NOW, fault === 'deleted fee' ? fee.id : parent.id)
      expect(hasInvalidActiveTransferGroups(db)).toBe(true)
      const before = members()
      const revision = repository.transactionRevision()
      expectLedgerError(() => service.patchTransaction(parent.id, { expectedVersion: 1, note: 'memo' }),
        fault === 'deleted parent' ? 'ledger-transaction-deleted' : 'ledger-validation-failed')
      if (fault !== 'deleted parent') {
        expectLedgerError(() => service.deleteTransaction(parent.id, { expectedVersion: 1 }), 'ledger-transaction-recovery-blocked')
      }
      expect(members()).toEqual(before)
      expect(repository.transactionRevision()).toBe(revision)
    },
  )

  it('reports unsafe historical groups and leaves every active member alone', () => {
    const { service, repository, database, source, liability } = setupRecovery()
    const parent = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 100, feeMinor: 3,
      fromAccountId: source.id, toAccountId: liability.id,
    }), 'mixed-historical-group'))
    database.db.prepare('UPDATE ledger_transactions SET deleted_at = ?, version = 2 WHERE id = ?')
      .run(TEST_NOW, parent.id)
    expect(bin(service, true).entries[0]?.purgeBlockedReason).toBe('inconsistent-group')
    const command = recoveryCommand(service, parent.id, true)
    expect(expectLedgerError(() => service.purgeDeletedTransaction(parent.id, command),
      'ledger-transaction-recovery-blocked').details).toEqual({ reason: 'inconsistent-group' })
    expect(repository.listTransactionsByGroupId(parent.groupId!)).toHaveLength(1)
    expect(repository.listTransactionsByGroupId(parent.groupId!, true)).toHaveLength(2)
  })

  it('clears both sections in one request and reports each record that remains protected', () => {
    const { service, repository, database, source, destination, liability, expenseRequest } = setupRecovery()
    const legacy = transactionFromResult(service.createTransaction(expenseRequest, 'clear-legacy'))
    const current = transactionFromResult(service.createTransaction(expenseRequest, 'clear-current'))
    const active = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', amountMinor: 50, fromAccountId: destination.id, toAccountId: source.id,
    }), 'clear-keep-active'))
    const unsafe = transactionFromResult(service.createTransaction(transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 100, feeMinor: 3,
      fromAccountId: destination.id, toAccountId: liability.id,
    }), 'clear-keep-inconsistent'))
    database.db.prepare('UPDATE ledger_transactions SET deleted_at = ?, version = 2 WHERE id IN (?, ?)')
      .run(TEST_NOW, legacy.id, unsafe.id)
    expect(bin(service)).toMatchObject({ entries: [], canClear: true })
    service.deleteTransaction(current.id, { expectedVersion: current.version })
    const adjustment = JSON.parse(service.adjustAccount(source.id, {
      occurredAt: TEST_NOW, targetBalanceMinor: 0, expectedCalculatedBalanceMinor: 50, note: '',
    }, 'clear-keep-adjustment').responseBodyJson).adjustment
    service.deleteTransaction(adjustment.id, { expectedVersion: adjustment.version })

    expect(service.clearTransactionRecycleBin()).toEqual({
      purgedCount: 2,
      failures: expect.arrayContaining([
        { transactionId: adjustment.id, reason: 'adjustment-history' },
        { transactionId: unsafe.id, reason: 'inconsistent-group' },
      ]),
    })
    expect(repository.getTransaction(legacy.id)).toBeNull()
    expect(repository.getTransaction(current.id)).toBeNull()
    expect(repository.getTransaction(active.id)?.deletedAt).toBeNull()
    expect(repository.listTransactionsByGroupId(unsafe.groupId!)).toHaveLength(1)
    expect(service.clearTransactionRecycleBin()).toMatchObject({ purgedCount: 0 })
    expect(bin(service)).toMatchObject({ total: 1, canClear: false })
    expect(bin(service, true)).toMatchObject({ total: 1, canClear: false })
  })

  it('uses original historical deletion ages and waits for the youngest member before purging a legacy group', () => {
    const { service, repository, database, source, liability, expenseRequest } = setupRecovery()
    const expense = transactionFromResult(service.createTransaction(expenseRequest, 'old-expense'))
    const groupedRequest = transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 1000, feeMinor: -1,
      fromAccountId: source.id, toAccountId: liability.id,
    })
    const legacy = transactionFromResult(service.createTransaction(groupedRequest, 'legacy-mixed-ages'))
    const edited = transactionFromResult(service.createTransaction(groupedRequest, 'old-rebate-tombstone'))
    const live = service.patchTransaction(edited.id, { expectedVersion: edited.version, feeMinor: 0 })
    const tombstone = repository.listTransactionsByGroupId(edited.groupId!, true)[0]!
    const markDeleted = database.db.prepare('UPDATE ledger_transactions SET deleted_at = ?, version = 2 WHERE id = ?')
    markDeleted.run(TEST_NOW - 1, expense.id)
    markDeleted.run(TEST_NOW, legacy.id)
    const companion = repository.listTransactionsByGroupId(legacy.groupId!)[0]!
    markDeleted.run(TEST_NOW + LEDGER_RECYCLE_BIN_DAY_MS, companion.id)

    let timestamp = TEST_NOW + LEDGER_TRANSACTION_RETENTION_MS
    const maintenance = createLedgerService(database.db, repository, { now: () => timestamp })
    expect(maintenance.purgeExpiredTransactions()).toEqual({ purgedCount: 2, failures: [] })
    expect(repository.getTransaction(expense.id)).toBeNull()
    expect(repository.getTransaction(tombstone.id)).toBeNull()
    expect(service.getTransaction(live.id)).toEqual(live)
    expect(repository.listTransactionsByGroupId(legacy.groupId!, true)).toHaveLength(2)
    expect(bin(maintenance, true).entries[0]).toMatchObject({ transaction: { deletedAt: TEST_NOW }, remainingDays: 1 })
    timestamp += LEDGER_RECYCLE_BIN_DAY_MS
    expect(maintenance.purgeExpiredTransactions()).toEqual({ purgedCount: 1, failures: [] })
    expect(repository.listTransactionsByGroupId(legacy.groupId!, true)).toEqual([])
  })

  it('runs maintenance on startup and each 24 hours, stops cleanly and catches up after reopening SQLite', () => {
    const { service, repository, database, source, expenseRequest } = setupRecovery()
    const earliest = transactionFromResult(service.createTransaction(expenseRequest, 'maintenance-first'))
    const tomorrow = transactionFromResult(service.createTransaction(expenseRequest, 'maintenance-next'))
    const offline = transactionFromResult(service.createTransaction(expenseRequest, 'maintenance-offline'))
    service.deleteTransaction(earliest.id, { expectedVersion: earliest.version })
    const deleteAt = (id: string, offset: number) => createLedgerService(database.db, repository, {
      now: () => TEST_NOW + offset,
    }).deleteTransaction(id, { expectedVersion: 1 })
    deleteAt(tomorrow.id, LEDGER_RECYCLE_BIN_DAY_MS)
    deleteAt(offline.id, 2 * LEDGER_RECYCLE_BIN_DAY_MS)

    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    let stop: (() => void) | undefined
    try {
      vi.setSystemTime(TEST_NOW + LEDGER_TRANSACTION_RETENTION_MS)
      stop = startLedgerRecycleBinMaintenance(database.db)
      expect(repository.getTransaction(earliest.id)).toBeNull()
      expect(startLedgerRecycleBinMaintenance(database.db)).toBe(stop)
      vi.advanceTimersByTime(LEDGER_RECYCLE_BIN_DAY_MS - 1)
      expect(repository.getTransaction(tomorrow.id)).not.toBeNull()
      vi.advanceTimersByTime(1)
      expect(repository.getTransaction(tomorrow.id)).toBeNull()
      stop()
      vi.advanceTimersByTime(3 * LEDGER_RECYCLE_BIN_DAY_MS)
      expect(repository.getTransaction(offline.id)).not.toBeNull()
      database.close()
      const reopened = database.openConnection()
      expect(createLedgerProjections(createLedgerRepository(reopened)).getAccountTransactions(source.id, {}).hasHistory).toBe(true)
      stop = startLedgerRecycleBinMaintenance(reopened)
      const recoveredService = createLedgerService(reopened)
      expect(createLedgerProjections(createLedgerRepository(reopened)).getAccountTransactions(source.id, {}).hasHistory).toBe(false)
      const archived = recoveredService.archiveAccount(source.id, { expectedVersion: source.version })
      expect(recoveredService.deleteAccount(source.id, { expectedVersion: archived.version })).toEqual({ id: source.id, deleted: true })
      expect(info).toHaveBeenCalledTimes(3)
    } finally {
      stop?.()
      vi.useRealTimers()
      info.mockRestore()
    }
  })

  it('rolls back a partially completed physical purge, including batch, sidecar and idempotency changes', () => {
    const { service, repository, database, source, liability } = setupRecovery()
    const request = transactionRequest({
      type: 'transfer', transferKind: 'repayment', amountMinor: 100, feeMinor: -1,
      fromAccountId: source.id, toAccountId: liability.id,
    })
    const parent = transactionFromResult(service.createTransaction(request, 'rollback-group'))
    service.excludeTransactionFromStatistics(parent.id)
    service.deleteTransaction(parent.id, { expectedVersion: parent.version })
    const command = recoveryCommand(service, parent.id)
    const members = repository.listTransactionsByGroupId(parent.groupId!, true)
    database.db.exec(`
      CREATE TEMP TRIGGER fail_last_purge BEFORE DELETE ON ledger_transactions
      WHEN (SELECT COUNT(*) FROM ledger_transactions WHERE group_id = OLD.group_id) = 1
      BEGIN SELECT RAISE(ABORT, 'injected purge failure'); END;
    `)
    expect(() => service.purgeDeletedTransaction(parent.id, command)).toThrow('injected purge failure')
    expect(repository.listTransactionsByGroupId(parent.groupId!, true)).toEqual(members)
    expect(recoveryCommand(service, parent.id)).toEqual(command)
    expect(repository.isTransactionExcludedFromStatistics(parent.id)).toBe(true)
    expect(service.createTransaction(request, 'rollback-group').replayed).toBe(true)
    const later = createLedgerService(database.db, repository, { now: () => TEST_NOW + LEDGER_TRANSACTION_RETENTION_MS })
    expect(later.purgeExpiredTransactions()).toEqual({ purgedCount: 0, failures: [{ transactionId: parent.id, reason: 'write-failed' }] })
    expect(service.clearTransactionRecycleBin()).toEqual({ purgedCount: 0, failures: [{ transactionId: parent.id, reason: 'write-failed' }] })
    expect(repository.listTransactionsByGroupId(parent.groupId!, true)).toEqual(members)
    expect(recoveryCommand(service, parent.id)).toEqual(command)
    expect(repository.isTransactionExcludedFromStatistics(parent.id)).toBe(true)
    database.db.exec('DROP TRIGGER fail_last_purge')
    expect(later.purgeExpiredTransactions()).toEqual({ purgedCount: 1, failures: [] })
    expect(later.purgeExpiredTransactions()).toEqual({ purgedCount: 0, failures: [] })
  })

  it('serializes restore and purge across SQLite connections in both orders', () => {
    const { service, database, expenseRequest } = setupRecovery()
    const connection = database.openConnection({ timeout: 0 })
    const other = createLedgerService(connection, createLedgerRepository(connection), { now: () => TEST_NOW })
    const transaction = transactionFromResult(service.createTransaction(expenseRequest, 'race'))
    service.deleteTransaction(transaction.id, { expectedVersion: transaction.version })
    const first = recoveryCommand(other, transaction.id)
    runLedgerWrite(database.db, () => {
      service.restoreDeletedTransaction(transaction.id, first)
      expectLedgerError(() => other.purgeDeletedTransaction(transaction.id, first), 'ledger-write-busy')
    })
    expectLedgerError(() => other.purgeDeletedTransaction(transaction.id, first), 'ledger-transaction-recovery-blocked')
    service.deleteTransaction(transaction.id, { expectedVersion: 3 })
    const second = recoveryCommand(other, transaction.id)
    runLedgerWrite(database.db, () => {
      service.purgeDeletedTransaction(transaction.id, second)
      expectLedgerError(() => other.restoreDeletedTransaction(transaction.id, second), 'ledger-write-busy')
    })
    expectLedgerError(() => other.restoreDeletedTransaction(transaction.id, second), 'ledger-not-found')
  })

  it('serializes a restore at the deadline with automatic cleanup through SQLite write locks', () => {
    const { service, database, repository, expenseRequest } = setupRecovery()
    const connection = database.openConnection({ timeout: 0 })
    const other = createLedgerService(connection, undefined, { now: () => TEST_NOW + LEDGER_TRANSACTION_RETENTION_MS })
    const expense = transactionFromResult(service.createTransaction(expenseRequest, 'auto-restore-race'))
    service.deleteTransaction(expense.id, { expectedVersion: expense.version })
    const first = recoveryCommand(service, expense.id)
    runLedgerWrite(database.db, () => {
      service.restoreDeletedTransaction(expense.id, first)
      expect(other.purgeExpiredTransactions()).toEqual({ purgedCount: 0, failures: [{ transactionId: expense.id, reason: 'write-busy' }] })
    })
    expect(other.purgeExpiredTransactions()).toEqual({ purgedCount: 0, failures: [] })
    expect(service.getTransaction(expense.id).deletedAt).toBeNull()

    service.deleteTransaction(expense.id, { expectedVersion: 3 })
    const second = recoveryCommand(service, expense.id)
    const otherRestore = createLedgerService(connection, undefined, { now: () => TEST_NOW })
    const trigger = vi.fn(() => {
      expectLedgerError(() => otherRestore.restoreDeletedTransaction(expense.id, second), 'ledger-write-busy')
      return 0
    })
    database.db.function('try_concurrent_restore', trigger)
    database.db.exec('CREATE TEMP TRIGGER concurrent_restore BEFORE DELETE ON ledger_transactions BEGIN SELECT try_concurrent_restore(); END;')
    const maintenance = createLedgerService(database.db, repository, { now: () => TEST_NOW + LEDGER_TRANSACTION_RETENTION_MS })
    expect(maintenance.purgeExpiredTransactions()).toEqual({ purgedCount: 1, failures: [] })
    expect(trigger).toHaveBeenCalledOnce()
    expectLedgerError(() => otherRestore.restoreDeletedTransaction(expense.id, second), 'ledger-not-found')
  })
})
