// @vitest-environment jsdom
import { AppShellContextKey, type LedgerBookkeepingEntry } from '../../../composables/appShellContext'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, type Ref, type VNodeChild, ref, shallowRef } from 'vue'
import type { AuthUser } from '../../../lib/auth-api'
import type { SelectOption } from 'naive-ui'
import type {
  LedgerAccountDto,
  LedgerCategoryDto,
  LedgerExpenseTransactionDto,
  LedgerOverviewDto,
  LedgerSettingsDto,
  LedgerTransactionDto,
  LedgerTransferTransactionDto,
} from '../../../../shared/ledgerProtocol'
import type { LedgerBookkeepingDraft } from '../../../../shared/ledgerBookkeeping'
import { LedgerApiError } from '../../../features/ledger/ledgerErrors'
import { useConfirm } from '../../../composables/useConfirm'
import { useAuth } from '../../../composables/useAuth'
import { useToast } from '../../../composables/useToast'
import { resetLedgerStoreForTesting, useLedgerStore } from '../../../features/ledger/ledgerStore'
import { recordCategoryUsage } from '../../../features/ledger/categoryUsage'
import { localDateTimeInputFromInstant } from '../../../features/ledger/time'
import LedgerView from '../../../views/LedgerView.vue'
import LedgerDateTimePicker from '../LedgerDateTimePicker.vue'
import LedgerTransactionFormFields from '../LedgerTransactionFormFields.vue'
import LedgerTransactionDetailSheet from '../LedgerTransactionDetailSheet.vue'
import { getNaiveSelect, naiveSelectValue, setNaiveSelect } from './selectTestUtils'

const api = vi.hoisted(() => ({
  getLedgerSettings: vi.fn(),
  listLedgerAccounts: vi.fn(),
  listLedgerCategories: vi.fn(),
  getLedgerOverview: vi.fn(),
  listLedgerTransactions: vi.fn(),
  createLedgerTransaction: vi.fn(),
  recognizeLedgerBookkeeping: vi.fn(),
  createLedgerCategory: vi.fn(),
}))

vi.mock('../../../features/ledger/api', () => api)
vi.mock('../../../composables/useAuth', async () => {
  const { ref } = await import('vue')
  const user = ref({ id: 1, username: 'test-owner' })
  return { useAuth: () => ({ user }) }
})

const settings: LedgerSettingsDto = {
  baseCurrency: 'CNY',
  currencyExponent: 2,
  timezone: 'Asia/Shanghai',
  hasCreatedAccount: true,
  version: 2,
  createdAt: 1,
  updatedAt: 2,
}

function account(id: string, name: string): LedgerAccountDto {
  return {
    id,
    name,
    type: 'bank',
    nature: 'asset',
    openingBalanceMinor: 1_000_000,
    openingDate: '2026-01-01',
    currency: 'CNY',
    currencyExponent: 2,
    note: '',
    archivedAt: null,
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    currentBalanceMinor: 1_000_000,
  }
}

function category(id: string, kind: 'income' | 'expense', name: string, archivedAt: number | null = null): LedgerCategoryDto {
  return { id, kind, name, normalizedName: name.toLowerCase(), archivedAt, version: 1, createdAt: 1, updatedAt: 1 }
}

const expense = category('food', 'expense', '餐饮')
const income = category('salary', 'income', '工资')

const overview = (): LedgerOverviewDto => ({
  context: { anchorDate: '2026-09-05', todayDate: '2026-09-05', isToday: true, scope: 'month' },
  currency: 'CNY',
  currencyExponent: 2,
  assetTotalMinor: 2_000_000,
  liabilityTotalMinor: 0,
  netWorthMinor: 2_000_000,
  accounts: [],
  cashflow: { incomeMinor: 0, expenseMinor: 0, repaymentMinor: 0, balanceMinor: 0 },
  categoryBreakdown: { income: [], expense: [] },
  periods: [],
  trend: [],
  recentTransactions: [],
})

const savedTransaction = { id: 'tx-1', type: 'expense', accountId: 'bank-1', categoryId: 'food' } as const
const historicalExpense: LedgerExpenseTransactionDto = {
  ...savedTransaction, amountMinor: 3800, occurredAt: Date.UTC(2025, 2, 1), location: '上海',
  payee: '便利店', note: '补给', deletedAt: null, createdAt: 1, updatedAt: 2, version: 3, excludedFromStatistics: true,
}
const historicalTransfer: LedgerTransferTransactionDto = {
  ...historicalExpense, id: 'withdrawal', type: 'transfer', transferKind: 'withdrawal',
  amountMinor: 9800, feeMode: 'deducted', groupId: 'withdrawal-group',
  fromAccountId: 'bank-1', toAccountId: 'wallet-1',
}
const historicalFee = { ...historicalExpense, id: 'fee', groupId: 'withdrawal-group', amountMinor: 200 }
const recentAccountKey = 'nuvyn.ledger.recent-transaction-account:1:test-owner'
const owner = { id: 1, username: 'test-owner' }
const testUser = useAuth().user as Ref<AuthUser | null>
const usageKey = 'nuvyn.ledger.category-usage:1:test-owner'
const wrappers: VueWrapper[] = []
let categories: LedgerCategoryDto[] = [expense, income, category('old', 'expense', '旧分类', 10)]

function setup(accounts: LedgerAccountDto[] = [account('bank-1', '招商银行'), account('wallet-1', '现金钱包')]): void {
  api.getLedgerSettings.mockResolvedValue(settings)
  api.listLedgerAccounts.mockResolvedValue(accounts)
  api.listLedgerCategories.mockImplementation(() => Promise.resolve(categories))
  api.getLedgerOverview.mockResolvedValue(overview())
  api.listLedgerTransactions.mockResolvedValue({ transactions: [], page: { nextCursor: null } })
}

async function openSheet(): Promise<VueWrapper> {
  const wrapper = mount(LedgerView)
  wrappers.push(wrapper)
  await flushPromises()
  await wrapper.get('[data-testid="ledger-record-button"]').trigger('click')
  await flushPromises()
  return wrapper
}

async function inspectHistoricalTransaction(transaction: LedgerTransactionDto): Promise<VueWrapper> {
  api.getLedgerOverview.mockResolvedValue({ ...overview(), recentTransactions: [transaction] })
  const wrapper = mount(LedgerView)
  wrappers.push(wrapper)
  await flushPromises()
  await wrapper.get(`[data-testid="ledger-recent-transaction-row-${transaction.id}"]`).trigger('click')
  await flushPromises()
  return wrapper
}

function repeatButton() {
  return new DOMWrapper(document.body).get('[data-testid="ledger-transaction-detail-sheet"]')
    .findAll('button').find((button) => button.text() === '再记一笔')!
}

async function openPrefilledSheet(wrapper: VueWrapper): Promise<InstanceType<typeof DOMWrapper>> {
  await repeatButton().trigger('click')
  const detail = wrapper.getComponent(LedgerTransactionDetailSheet)
  expect(detail.props('open')).toBe(false)
  expect(document.body.querySelector('.ledger-sheet')).toBeNull()
  // Vue Test Utils stubs transitions. The browser test exercises the actual leave hook.
  detail.vm.$emit('afterLeave')
  await flushPromises()
  return getSheet()
}

function getSheet(): InstanceType<typeof DOMWrapper> {
  const element = document.body.querySelector<HTMLElement>('.ledger-sheet')
  if (!element) throw new Error('transaction sheet is not mounted')
  return new DOMWrapper(element)
}

async function setLedgerDateTime(sheet: InstanceType<typeof DOMWrapper>, value: string): Promise<void> {
  const picker = sheet.findComponent(LedgerDateTimePicker)
  if (!picker.exists()) throw new Error('Ledger datetime picker is not mounted')
  await picker.vm.$emit('update:modelValue', value)
  await nextTick()
}

function ledgerDateTimeValue(sheet: InstanceType<typeof DOMWrapper>): string {
  return (sheet.get('[data-testid="ledger-transaction-occurred-at"] input').element as HTMLInputElement).value.replace(' ', 'T')
}

type OptionRenderer = (option: SelectOption, selected?: boolean) => VNodeChild

describe('Ledger transaction creation sheet', () => {
  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    testUser.value = owner
    resetLedgerStoreForTesting()
    vi.clearAllMocks()
    categories = [expense, income, category('old', 'expense', '旧分类', 10)]
    setup()
  })

  it('ignores the unscoped key and restores only the current owner’s account', async () => {
    localStorage.setItem('nuvyn.ledger.recent-transaction-account', 'bank-1')
    const wrapper = await openSheet()
    expect(naiveSelectValue(getSheet(), '账户')).toBe('')
    localStorage.setItem(recentAccountKey, 'bank-1')
    localStorage.setItem('nuvyn.ledger.recent-transaction-account:2:other-owner', 'wallet-1')

    testUser.value = { id: 2, username: 'other-owner' }
    await nextTick()
    expect(naiveSelectValue(getSheet(), '账户')).toBe('wallet-1')
    testUser.value = null
    await nextTick()
    expect(naiveSelectValue(getSheet(), '账户')).toBe('')

    testUser.value = owner
    await nextTick()
    await getSheet().get('.ledger-secondary-button').trigger('click')
    await wrapper.get('[data-testid="ledger-record-button"]').trigger('click')
    expect(naiveSelectValue(getSheet(), '账户')).toBe('bank-1')
  })

  afterEach(() => {
    for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  })

  it('prefills once, sets the current Ledger time, and cancels a clean copy without writing', async () => {
    localStorage.setItem(recentAccountKey, 'wallet-1')
    const timezone = 'Pacific/Honolulu'
    api.getLedgerSettings.mockResolvedValue({ ...settings, timezone })
    const wrapper = await inspectHistoricalTransaction(historicalExpense)
    const before = Date.now()
    const sheet = await openPrefilledSheet(wrapper)
    expect([before, Date.now()].map((time) => localDateTimeInputFromInstant(time, timezone))).toContain(ledgerDateTimeValue(sheet))
    expect(naiveSelectValue(sheet, '账户')).toBe('bank-1')
    expect(naiveSelectValue(sheet, '分类')).toBe('food')
    expect((sheet.get('input[name="amount"]').element as HTMLInputElement).value).toBe('38.00')
    expect((sheet.get('input[name="location"]').element as HTMLInputElement).value).toBe('上海')
    expect((sheet.get('input[name="payee"]').element as HTMLInputElement).value).toBe('便利店')
    expect((sheet.get('textarea[name="note"]').element as HTMLTextAreaElement).value).toBe('补给')
    await sheet.get('.ledger-form-actions .ledger-secondary-button').trigger('click')
    expect(useConfirm().queue.value).toHaveLength(0)
    expect(api.createLedgerTransaction).not.toHaveBeenCalled()
    expect(document.body.querySelector('.ledger-sheet')).toBeNull()
    await wrapper.get('[data-testid="ledger-record-button"]').trigger('click')
    expect(naiveSelectValue(getSheet(), '账户')).toBe('wallet-1')
    expect(naiveSelectValue(getSheet(), '分类')).toBe('')
    expect((getSheet().get('input[name="amount"]').element as HTMLInputElement).value).toBe('')
    expect((getSheet().get('textarea[name="note"]').element as HTMLTextAreaElement).value).toBe('')
  })

  it('keeps the historical transfer payee editable and sends it when repeating the transaction', async () => {
    api.listLedgerTransactions.mockImplementation(async (query) => ({
      transactions: query?.groupId ? [historicalTransfer, historicalFee] : [], page: { nextCursor: null },
    }))
    const sheet = await openPrefilledSheet(await inspectHistoricalTransaction(historicalTransfer))
    expect(sheet.find('input[name="location"]').exists()).toBe(false)
    const payee = sheet.get('input[name="payee"]')
    expect((payee.element as HTMLInputElement).value).toBe(historicalTransfer.payee)
    await payee.setValue('旧交易对象已修改')
    api.createLedgerTransaction.mockResolvedValue({ ...historicalTransfer, id: 'repeat-1' })
    await sheet.get('form').trigger('submit')
    await flushPromises()
    expect(api.createLedgerTransaction).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'transfer', transferKind: 'withdrawal', payee: '旧交易对象已修改', location: '上海', note: historicalTransfer.note,
    }), expect.any(String))
  })

  it('leaves invalid copied choices empty and requires valid choices after a catalog refresh', async () => {
    const bank = account('bank-1', '招商银行')
    const wallet = account('wallet-1', '现金钱包')
    localStorage.setItem(recentAccountKey, 'wallet-1')
    setup([{ ...bank, archivedAt: 1 }, wallet])
    categories = [{ ...expense, archivedAt: 1 }, income]
    const sheet = await openPrefilledSheet(await inspectHistoricalTransaction(historicalExpense))
    expect(naiveSelectValue(sheet, '账户')).toBe('')
    expect(naiveSelectValue(sheet, '分类')).toBe('')
    await sheet.get('form').trigger('submit')
    expect(api.createLedgerTransaction).not.toHaveBeenCalled()

    const replacement = category('restaurant', 'expense', '外食')
    categories = [replacement, income]
    await useLedgerStore().bootstrap()
    await setNaiveSelect(sheet, '账户', wallet.id)
    await setNaiveSelect(sheet, '分类', replacement.id)
    api.listLedgerAccounts.mockResolvedValue([bank, { ...wallet, archivedAt: 5 }])
    categories = [expense, income, { ...replacement, archivedAt: 5 }]
    await useLedgerStore().bootstrap()
    expect(naiveSelectValue(sheet, '账户')).toBe('')
    expect(naiveSelectValue(sheet, '分类')).toBe('')
    expect((sheet.get('input[name="amount"]').element as HTMLInputElement).value).toBe('38.00')
    await sheet.get('form').trigger('submit')
    expect(api.createLedgerTransaction).not.toHaveBeenCalled()
  })

  it('keeps the withdrawal mode through form initialization and discards a modified copy on owner change', async () => {
    const parent = { ...historicalTransfer, feeMode: 'extra' as const, amountMinor: 10_000 }
    api.listLedgerTransactions.mockImplementation(async (query) => ({
      transactions: query?.groupId ? [parent, historicalFee] : [], page: { nextCursor: null },
    }))
    const wrapper = await inspectHistoricalTransaction(parent)
    const sheet = await openPrefilledSheet(wrapper)
    expect(api.listLedgerTransactions.mock.calls.filter(([query]) => query?.groupId)).toHaveLength(1)
    expect(sheet.get('[role="tab"][aria-selected="true"]').text()).toBe('转账')
    expect(naiveSelectValue(sheet, '转出账户')).toBe('bank-1')
    expect(naiveSelectValue(sheet, '转入账户')).toBe('wallet-1')
    expect(sheet.find('[aria-label="修改手续费方式：额外扣除"]').exists()).toBe(true)
    expect((sheet.get('input[name="feeAmount"]').element as HTMLInputElement).value).toBe('2.00')
    await sheet.get('input[name="amount"]').setValue('110')
    await sheet.get('.ledger-form-actions .ledger-secondary-button').trigger('click')
    expect(useConfirm().queue.value).toHaveLength(1)
    testUser.value = { ...owner, id: 2, username: 'other-owner' }
    await flushPromises()
    expect(useConfirm().queue.value).toHaveLength(0)
    expect(document.body.querySelector('.ledger-sheet')).toBeNull()
    expect(api.createLedgerTransaction).not.toHaveBeenCalled()
  })

  it('clears each unavailable transfer account independently and keeps valid choices and fees', async () => {
    const bank = account('bank-1', '招商银行')
    const wallet = account('wallet-1', '现金钱包')
    const alternative = account('alternative', '备用账户')
    setup([{ ...bank, archivedAt: 1 }, wallet, alternative])
    localStorage.setItem(recentAccountKey, alternative.id)
    api.listLedgerTransactions.mockImplementation(async (query) => ({
      transactions: query?.groupId ? [historicalTransfer, historicalFee] : [], page: { nextCursor: null },
    }))
    const sheet = await openPrefilledSheet(await inspectHistoricalTransaction(historicalTransfer))
    expect(naiveSelectValue(sheet, '转出账户')).toBe('')
    expect(naiveSelectValue(sheet, '转入账户')).toBe(wallet.id)
    await setNaiveSelect(sheet, '转出账户', alternative.id)
    api.listLedgerAccounts.mockResolvedValue([bank, alternative, { ...wallet, archivedAt: 5 }])
    await useLedgerStore().bootstrap()
    expect(naiveSelectValue(sheet, '转出账户')).toBe(alternative.id)
    expect(naiveSelectValue(sheet, '转入账户')).toBe('')
    expect((sheet.get('input[name="amount"]').element as HTMLInputElement).value).toBe('100.00')
    expect((sheet.get('input[name="feeAmount"]').element as HTMLInputElement).value).toBe('2.00')
    expect(sheet.find('[aria-label="修改手续费方式：从提现金额中扣除"]').exists()).toBe(true)
  })

  it('ignores a stale group response and keeps a failed group unavailable until retry succeeds', async () => {
    await useLedgerStore().bootstrap()
    let resolveOldGroup!: (result: { transactions: LedgerTransactionDto[] }) => void
    const oldGroup = new Promise<{ transactions: LedgerTransactionDto[] }>((resolve) => { resolveOldGroup = resolve })
    const next = { ...historicalTransfer, id: 'next-withdrawal', groupId: 'next-group' }
    const nextFee = { ...historicalFee, groupId: 'next-group' }
    api.listLedgerTransactions
      .mockReturnValueOnce(oldGroup)
      .mockRejectedValueOnce(new Error('group unavailable'))
      .mockResolvedValueOnce({ transactions: [next, nextFee] })
    const detail = mount(LedgerTransactionDetailSheet, { props: { open: true, transaction: historicalTransfer } })
    wrappers.push(detail)
    await flushPromises()
    expect(repeatButton().attributes('disabled')).toBeDefined()
    await detail.setProps({ transaction: next })
    await flushPromises()
    resolveOldGroup({ transactions: [historicalTransfer, historicalFee] })
    await flushPromises()
    expect(repeatButton().attributes('disabled')).toBeDefined()
    const retry = new DOMWrapper(document.body).findAll('button').find((button) => button.text() === '重试')!
    await retry.trigger('click')
    await flushPromises()
    await repeatButton().trigger('click')
    expect(detail.emitted('repeat')).toEqual([[expect.objectContaining({ amount: '100.00', transferFeeAmount: '2.00', transferFeeMode: 'deducted' })]])
    expect(api.listLedgerTransactions.mock.calls.filter(([query]) => query?.groupId).map(([query]) => query.groupId))
      .toEqual(['withdrawal-group', 'next-group', 'next-group'])
  })

  it('saves an expense, remembers its account across mounts, and resets the draft without marking it dirty', async () => {
    localStorage.setItem(recentAccountKey, 'wallet-1')
    await openSheet()
    const sheet = getSheet()

    expect(sheet.get('[role="tab"][aria-selected="true"]').text()).toBe('支出')
    expect(naiveSelectValue(sheet, '账户')).toBe('wallet-1')
    expect(ledgerDateTimeValue(sheet)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    expect(getNaiveSelect(sheet, '分类').props('placeholder')).toBe('请选择分类')
    expect(getNaiveSelect(sheet, '分类').props('options')).toEqual([{ value: 'food', label: '餐饮' }])

    await sheet.get('input[name="amount"]').setValue('38')
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    await sheet.get('input[name="location"]').setValue('东莞')
    await sheet.get('input[name="payee"]').setValue('午餐')
    await sheet.get('textarea[name="note"]').setValue('午餐备注')
    api.createLedgerTransaction.mockResolvedValue(savedTransaction)
    await sheet.get('form').trigger('submit')
    await flushPromises()

    expect(api.createLedgerTransaction).toHaveBeenCalledWith(expect.objectContaining({
      type: 'expense',
      amountMinor: 3800,
      accountId: 'bank-1',
      categoryId: 'food',
      payee: '午餐',
      location: '东莞',
      note: '午餐备注',
      occurredAt: expect.any(Number),
    }), expect.any(String))
    expect(document.body.querySelector('.ledger-sheet')).toBeNull()
    expect(localStorage.getItem(recentAccountKey)).toBe('bank-1')
    expect(JSON.parse(localStorage.getItem(usageKey)!)).toMatchObject({
      expense: [{ categoryId: 'food', useCount: 1 }],
    })

    wrappers.pop()!.unmount()
    resetLedgerStoreForTesting()
    await openSheet()
    const reopened = getSheet()
    expect(naiveSelectValue(reopened, '账户')).toBe('bank-1')
    expect(getNaiveSelect(reopened, '分类').props('options')).toEqual([
      { type: 'group', key: 'recent', label: '最近常用', children: [{ value: 'food', label: '餐饮' }] },
    ])
    expect(naiveSelectValue(reopened, '分类')).toBe('')
    expect((reopened.get('input[name="amount"]').element as HTMLInputElement).value).toBe('')
    expect((reopened.get('textarea[name="note"]').element as HTMLTextAreaElement).value).toBe('')
    await reopened.get('.ledger-secondary-button').trigger('click')
    expect(useConfirm().queue.value).toHaveLength(0)
    expect(document.body.querySelector('.ledger-sheet')).toBeNull()
  })

  it('previews amount arithmetic, commits it with Enter, and saves the evaluated minor units', async () => {
    await openSheet()
    const sheet = getSheet()
    const amountInput = sheet.get('input[name="amount"]')

    await amountInput.setValue('20-5.28')
    expect(sheet.get('[data-testid="ledger-amount-expression-preview"]').text()).toBe('计算结果：¥14.72')
    await amountInput.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect((amountInput.element as HTMLInputElement).value).toBe('14.72')
    expect(api.createLedgerTransaction).not.toHaveBeenCalled()

    await amountInput.setValue('12.5+3.2')
    await amountInput.trigger('focusin')
    await amountInput.trigger('focusout')
    await flushPromises()
    expect((amountInput.element as HTMLInputElement).value).toBe('15.70')

    await amountInput.setValue('20-5.28')
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    api.createLedgerTransaction.mockResolvedValue(savedTransaction)
    await sheet.get('form').trigger('submit')
    await flushPromises()

    expect(api.createLedgerTransaction).toHaveBeenCalledWith(expect.objectContaining({
      type: 'expense',
      amountMinor: 1472,
    }), expect.any(String))
  })

  it('shows the amount expression result beside its label without an extra row or operator buttons', async () => {
    await openSheet()
    const sheet = getSheet()
    const amountInput = sheet.get('input[name="amount"]')
    await amountInput.setValue('20-5.28')

    const label = sheet.get('.ledger-amount-label-row')
    expect(label.get('[data-testid="ledger-amount-expression-preview"]').text()).toBe('计算结果：¥14.72')
    expect(sheet.find('.ledger-amount-expression-row').exists()).toBe(false)
    expect(sheet.find('[aria-label="加法"]').exists()).toBe(false)
    expect(sheet.find('[aria-label="减法"]').exists()).toBe(false)

    await amountInput.trigger('focusout')
    await flushPromises()
    expect((amountInput.element as HTMLInputElement).value).toBe('14.72')
    expect(label.find('[data-testid="ledger-amount-expression-preview"]').exists()).toBe(false)
  })

  it('does not submit an earlier preview when the current expression is incomplete', async () => {
    await openSheet()
    const sheet = getSheet()
    const amountInput = sheet.get('input[name="amount"]')
    await amountInput.setValue('20-5.28')
    expect(sheet.find('[data-testid="ledger-amount-expression-preview"]').exists()).toBe(true)
    await amountInput.setValue('20-')
    expect(sheet.find('[data-testid="ledger-amount-expression-preview"]').exists()).toBe(false)
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    await sheet.get('form').trigger('submit')
    await flushPromises()

    expect(api.createLedgerTransaction).not.toHaveBeenCalled()
    expect(document.body.querySelector('.ledger-sheet')).not.toBeNull()
  })

  it.each(['5-20', '20-20'])('rejects a non-positive evaluated amount without replacing the input: %s', async (expression) => {
    await openSheet()
    const sheet = getSheet()
    const amountInput = sheet.get('input[name="amount"]')
    await amountInput.setValue(expression)
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    await sheet.get('form').trigger('submit')
    await flushPromises()

    expect(api.createLedgerTransaction).not.toHaveBeenCalled()
    expect((amountInput.element as HTMLInputElement).value).toBe(expression)
  })

  it('keeps category groups stable on reopen and switches to the other kind without selecting a category', async () => {
    categories.push(category('shop', 'expense', '购物'), category('travel', 'expense', '交通'), category('bonus', 'income', '奖金'))
    recordCategoryUsage(owner, savedTransaction as LedgerTransactionDto, 'expense-key')
    recordCategoryUsage(owner, { ...savedTransaction, type: 'income', categoryId: 'bonus' } as LedgerTransactionDto, 'income-key')
    const wrapper = await openSheet()
    const sheet = getSheet()
    const expenseOptions = getNaiveSelect(sheet, '分类').props('options')
    expect(expenseOptions).toEqual([
      { type: 'group', key: 'recent', label: '最近常用', children: [{ value: 'food', label: '餐饮' }] },
      { type: 'group', key: 'other', label: '其他分类', children: [
        { value: 'shop', label: '购物' }, { value: 'travel', label: '交通' },
      ] },
    ])
    await sheet.get('.ledger-secondary-button').trigger('click')
    await wrapper.get('[data-testid="ledger-record-button"]').trigger('click')
    const reopened = getSheet()
    expect(getNaiveSelect(reopened, '分类').props('options')).toEqual(expenseOptions)
    await setNaiveSelect(reopened, '分类', 'food')
    await reopened.get('[data-ledger-tab="income"]').trigger('click')
    expect(naiveSelectValue(reopened, '分类')).toBe('')
    expect(getNaiveSelect(reopened, '分类').props('options')).toEqual([
      { type: 'group', key: 'recent', label: '最近常用', children: [{ value: 'bonus', label: '奖金' }] },
      { type: 'group', key: 'other', label: '其他分类', children: [{ value: 'salary', label: '工资' }] },
    ])
  })

  it('keeps account and category renderers as stable option rows', async () => {
    await openSheet()
    const sheet = getSheet()
    const fields = sheet.findComponent(LedgerTransactionFormFields)
    const renderAccountLabel = fields.props('renderAccountLabel') as OptionRenderer | undefined
    const renderCategoryLabel = fields.props('renderCategoryLabel') as OptionRenderer | undefined
    if (!renderAccountLabel || !renderCategoryLabel) throw new Error('Ledger option renderers are not provided')

    const accountOption = mount({
      render: () => renderAccountLabel({
        value: 'bank-1',
        label: '招商银行 · ¥10,000',
        accountName: '招商银行',
        balanceLabel: '¥10,000',
      } as SelectOption, false),
    })
    const selectedAccount = mount({
      render: () => renderAccountLabel({
        value: 'bank-1',
        label: '招商银行 · ¥10,000',
        accountName: '招商银行',
        balanceLabel: '¥10,000',
      } as SelectOption, true),
    })
    const categoryOption = mount({
      render: () => renderCategoryLabel({ value: 'food', label: '餐饮' }),
    })
    wrappers.push(accountOption, selectedAccount, categoryOption)

    expect(accountOption.find('.ledger-account-select-option').exists()).toBe(true)
    expect(accountOption.find('.ledger-account-select-icon').exists()).toBe(true)
    expect(accountOption.find('.ledger-account-select-label').text()).toBe('招商银行')
    expect(accountOption.find('.ledger-account-select-balance').text()).toBe('¥10,000')
    expect(selectedAccount.find('.ledger-account-select-label').text()).toBe('招商银行')
    expect(selectedAccount.find('.ledger-account-select-balance').text()).toBe('¥10,000')
    expect(categoryOption.find('.ledger-category-select-option').exists()).toBe(true)
    expect(categoryOption.find('.ledger-category-select-icon').exists()).toBe(true)
    expect(categoryOption.find('.ledger-category-select-label').text()).toBe('餐饮')
    expect(categoryOption.find('.ledger-account-select-label').exists()).toBe(false)

    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    expect(sheet.find('.ledger-account-select-label').text()).toContain('招商银行')
    expect(sheet.find('.n-base-selection-input__content .ledger-account-select-balance').exists()).toBe(true)
    expect(sheet.find('.ledger-category-select-label').text()).toContain('餐饮')
  })

  it('preselects the only active account', async () => {
    localStorage.setItem(recentAccountKey, 'deleted-bank')
    setup([account('only-bank', '唯一账户')])
    await openSheet()
    expect(naiveSelectValue(getSheet(), '账户')).toBe('only-bank')
  })

  it('leaves the selection empty when the remembered account is archived and multiple active accounts remain', async () => {
    localStorage.setItem(recentAccountKey, 'archived-bank')
    setup([
      account('bank-1', '招商银行'),
      account('wallet-1', '现金钱包'),
      { ...account('archived-bank', '旧账户'), archivedAt: 10 },
    ])
    await openSheet()
    expect(naiveSelectValue(getSheet(), '账户')).toBe('')
  })

  it('does not guess an account when multiple active accounts are available', async () => {
    await openSheet()
    const sheet = getSheet()
    expect(naiveSelectValue(sheet, '账户')).toBe('')
    await sheet.get('input[name="amount"]').setValue('5')
    await setNaiveSelect(sheet, '分类', 'food')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    await sheet.get('form').trigger('submit')
    expect(useToast().toasts.value.at(-1)?.message).toBe('请选择账户。')
    expect(sheet.text()).not.toContain('请选择账户。')
    expect(api.createLedgerTransaction).not.toHaveBeenCalled()
    expect(localStorage.getItem(usageKey)).toBeNull()
  })

  it('closes after confirming that a dirty draft should be discarded', async () => {
    localStorage.setItem(recentAccountKey, 'wallet-1')
    await openSheet()
    const sheet = getSheet()
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    await sheet.get('[aria-label="关闭记账窗口"]').trigger('click')
    await flushPromises()

    const { queue, answer } = useConfirm()
    expect(queue.value).toHaveLength(1)
    answer(queue.value[0]!.id, true)
    await flushPromises()

    expect(document.body.querySelector('.ledger-sheet')).toBeNull()
    expect(localStorage.getItem(recentAccountKey)).toBe('wallet-1')
    expect(localStorage.getItem(usageKey)).toBeNull()
  })

  it('switches to income and transfer with their applicable fields', async () => {
    localStorage.setItem(recentAccountKey, 'wallet-1')
    const wrapper = await openSheet()
    const sheet = getSheet()

    await sheet.findAll('[role="tab"]').find((button) => button.text() === '收入')!.trigger('click')
    expect(naiveSelectValue(sheet, '账户')).toBe('wallet-1')
    expect(getNaiveSelect(sheet, '分类').props('options')).toEqual([{ value: 'salary', label: '工资' }])
    expect(getNaiveSelect(sheet, '分类').props('placeholder')).toBe('请选择分类')
    await sheet.get('input[name="amount"]').setValue('12.50')
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'salary')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    api.createLedgerTransaction.mockResolvedValue({ ...savedTransaction, type: 'income', categoryId: 'salary' })
    await sheet.get('form').trigger('submit')
    await flushPromises()

    expect(api.createLedgerTransaction).toHaveBeenCalledWith(expect.objectContaining({ type: 'income', amountMinor: 1250 }), expect.any(String))

    await wrapper.get('[data-testid="ledger-record-button"]').trigger('click')
    const transferSheet = getSheet()
    expect(naiveSelectValue(transferSheet, '账户')).toBe('bank-1')
    await transferSheet.findAll('[role="tab"]').find((button) => button.text() === '转账')!.trigger('click')
    expect(transferSheet.find('[aria-label="分类"]').exists()).toBe(false)
    expect(transferSheet.find('input[name="payee"]').exists()).toBe(true)
    expect(naiveSelectValue(transferSheet, '转账类型')).toBe('general')
    await transferSheet.get('input[name="payee"]').setValue('生活费划转')
    expect(naiveSelectValue(transferSheet, '转出账户')).toBe('')
    expect(naiveSelectValue(transferSheet, '转入账户')).toBe('')
    await transferSheet.get('input[name="amount"]').setValue('5')
    await setNaiveSelect(transferSheet, '转出账户', 'bank-1')
    await setNaiveSelect(transferSheet, '转入账户', 'wallet-1')
    await setLedgerDateTime(transferSheet, '2026-09-05T12:30')
    api.createLedgerTransaction.mockResolvedValue({ id: 'tx-2', type: 'transfer' } as unknown as LedgerTransactionDto)
    await transferSheet.get('form').trigger('submit')
    await flushPromises()

    expect(api.createLedgerTransaction).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'transfer', transferKind: 'general', amountMinor: 500, fromAccountId: 'bank-1', toAccountId: 'wallet-1', payee: '生活费划转',
    }), expect.any(String))
    expect(localStorage.getItem(recentAccountKey)).toBe('bank-1')
  })

  it('filters repayment account choices and saves the selected account IDs', async () => {
    const credit = {
      ...account('credit-1', '信用卡'),
      type: 'credit_card' as const,
      nature: 'liability' as const,
      currentBalanceMinor: -50_000,
    }
    setup([account('bank-1', '招商银行'), account('wallet-1', '现金钱包'), credit])
    await openSheet()
    const sheet = getSheet()
    await sheet.findAll('[role="tab"]').find((button) => button.text() === '转账')!.trigger('click')
    await sheet.get('[aria-label="转出账户"] .n-base-selection').trigger('click')
    await flushPromises()
    const initialFromDialog = new DOMWrapper(document.body).get('[role="dialog"][aria-label="选择转出账户"]')
    await initialFromDialog.get('[data-ledger-option="credit-1"]').trigger('click')
    await flushPromises()
    await setNaiveSelect(sheet, '转账类型', 'repayment')
    await flushPromises()
    expect((sheet.get('input[name="payee"]').element as HTMLInputElement).value).toBe('')
    expect(naiveSelectValue(sheet, '转出账户')).toBe('')

    await sheet.get('[aria-label="转出账户"] .n-base-selection').trigger('click')
    await flushPromises()
    const fromDialog = new DOMWrapper(document.body).get('[role="dialog"][aria-label="选择转出账户"]')
    expect(fromDialog.text()).toContain('招商银行')
    expect(fromDialog.text()).toContain('现金钱包')
    expect(fromDialog.text()).not.toContain('信用卡')
    expect(fromDialog.text()).toContain('¥10,000')
    await fromDialog.get('[data-ledger-option="bank-1"]').trigger('click')
    await flushPromises()

    await sheet.get('[aria-label="转入账户"] .n-base-selection').trigger('click')
    await flushPromises()
    const toDialog = new DOMWrapper(document.body).get('[role="dialog"][aria-label="选择转入账户"]')
    expect(toDialog.text()).toContain('信用卡')
    expect(toDialog.text()).not.toContain('招商银行')
    await toDialog.get('[data-ledger-option="credit-1"]').trigger('click')
    await flushPromises()

    await sheet.get('input[name="amount"]').setValue('25')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    api.createLedgerTransaction.mockResolvedValue({ id: 'repayment-1', type: 'transfer' } as unknown as LedgerTransactionDto)
    await sheet.get('form').trigger('submit')
    await flushPromises()

    expect(api.createLedgerTransaction).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'transfer',
      transferKind: 'repayment',
      amountMinor: 2500,
      fromAccountId: 'bank-1',
      toAccountId: 'credit-1',
      payee: '',
    }), expect.any(String))
  })

  it.each([
    ['transfer', 'general', 'wallet-1', null, null],
    ['repayment', 'repayment', 'credit-1', '2.00', null],
    ['withdrawal', 'withdrawal', 'wallet-1', '2.00', 'extra'],
  ] as const)('uses the manual form and ignores the AI payee for %s', async (type, transferKind, toAccountId, fee, feeMode) => {
    const credit = { ...account('credit-1', '信用卡'), type: 'credit_card' as const, nature: 'liability' as const }
    setup([account('bank-1', '招商银行'), account('wallet-1', '现金钱包'), credit])
    const bookkeepingDraft: LedgerBookkeepingDraft = {
      type, amount: '25.00', accountId: null, categoryId: null, fromAccountId: 'bank-1', toAccountId, fee, feeMode,
      date: null, time: null, needsDateTime: false, location: '', payee: '不该覆盖的交易对象', note: '用户补充的原因',
    }
    api.recognizeLedgerBookkeeping.mockResolvedValue(bookkeepingDraft)
    api.createLedgerTransaction.mockResolvedValue({ ...historicalTransfer, id: 'ai-transfer-1', transferKind })
    const entry = shallowRef<LedgerBookkeepingEntry | null>(null)
    const wrapper = mount(LedgerView, {
      global: { provide: { [AppShellContextKey as symbol]: { settingsRequestTick: ref(0), ledgerBookkeepingEntry: entry } } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    expect(entry.value?.canOpen()).toBe(true)
    entry.value?.open(null)
    await nextTick()
    const dialog = new DOMWrapper(document.body).get('.ledger-bookkeeping-dialog')
    await dialog.get('textarea').setValue('这是一笔转账')
    await dialog.get('form').trigger('submit')
    await flushPromises()

    const sheet = getSheet()
    expect((sheet.get('input[name="payee"]').element as HTMLInputElement).value).toBe('')
    expect((sheet.get('textarea[name="note"]').element as HTMLTextAreaElement).value).toBe('用户补充的原因')
    expect(api.createLedgerTransaction).not.toHaveBeenCalled()
    await sheet.get('form').trigger('submit')
    await flushPromises()
    expect(api.createLedgerTransaction).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'transfer', transferKind, fromAccountId: 'bank-1', toAccountId, amountMinor: 2500, payee: '', note: '用户补充的原因',
    }), expect.any(String))
  })

  it('reveals a lightweight withdrawal fee mode picker only after a positive fee is entered', async () => {
    localStorage.setItem(recentAccountKey, 'bank-1')
    await openSheet()
    const sheet = getSheet()
    await sheet.findAll('[role="tab"]').find((button) => button.text() === '转账')!.trigger('click')
    await setNaiveSelect(sheet, '转账类型', 'repayment')
    expect(naiveSelectValue(sheet, '转出账户')).toBe('')
    expect(naiveSelectValue(sheet, '转入账户')).toBe('')
    await setNaiveSelect(sheet, '转账类型', 'withdrawal')
    expect(naiveSelectValue(sheet, '转出账户')).toBe('')
    expect(naiveSelectValue(sheet, '转入账户')).toBe('')

    expect(sheet.find('[aria-label="选择手续费方式"]').exists()).toBe(false)
    await sheet.get('input[name="feeAmount"]').setValue('1')
    await nextTick()

    const feeModeTrigger = sheet.get('[aria-label="修改手续费方式：从提现金额中扣除"]')
    expect(feeModeTrigger.text()).toBe('从提现金额中扣除')
    await feeModeTrigger.trigger('click')
    await nextTick()

    const body = new DOMWrapper(document.body)
    const deductedOption = body.findAll('[role="radio"]').find((button) => button.text() === '从提现金额中扣除')
    expect(deductedOption).toBeDefined()
    await deductedOption!.trigger('click')
    await nextTick()

    expect(sheet.get('[aria-label="修改手续费方式：从提现金额中扣除"]').text()).toBe('从提现金额中扣除')
    await sheet.get('input[name="amount"]').setValue('100')
    expect(sheet.find('.ledger-amount-field').text()).toContain('实际到账 ¥99')
    await setNaiveSelect(sheet, '转出账户', 'bank-1')
    await setNaiveSelect(sheet, '转入账户', 'wallet-1')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    api.createLedgerTransaction.mockResolvedValue({ id: 'withdrawal-1', type: 'transfer' } as unknown as LedgerTransactionDto)
    await sheet.get('form').trigger('submit')
    await flushPromises()

    expect(api.createLedgerTransaction).toHaveBeenCalledWith(expect.objectContaining({
      type: 'transfer',
      transferKind: 'withdrawal',
      amountMinor: 10_000,
      feeMinor: 100,
      feeMode: 'deducted',
    }), expect.any(String))
  })

  it('preserves the selected account across income and expense and resets type-specific fields', async () => {
    localStorage.setItem(recentAccountKey, 'wallet-1')
    await openSheet()
    const sheet = getSheet()
    await sheet.get('input[name="amount"]').setValue('12.50')
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    await sheet.get('input[name="payee"]').setValue('午餐')
    await sheet.get('textarea[name="note"]').setValue('共同备注')

    await sheet.findAll('[role="tab"]').find((button) => button.text() === '收入')!.trigger('click')
    expect((sheet.get('input[name="amount"]').element as HTMLInputElement).value).toBe('12.50')
    expect(ledgerDateTimeValue(sheet)).toBe('2026-09-05T12:30')
    expect((sheet.get('textarea[name="note"]').element as HTMLTextAreaElement).value).toBe('共同备注')
    expect(naiveSelectValue(sheet, '账户')).toBe('bank-1')
    expect(naiveSelectValue(sheet, '分类')).toBe('')
    expect((sheet.get('input[name="payee"]').element as HTMLInputElement).value).toBe('')

    await sheet.get('[data-ledger-tab="expense"]').trigger('click')
    expect(naiveSelectValue(sheet, '账户')).toBe('bank-1')
    await sheet.findAll('[role="tab"]').find((button) => button.text() === '转账')!.trigger('click')
    expect((sheet.get('input[name="amount"]').element as HTMLInputElement).value).toBe('12.50')
    expect(ledgerDateTimeValue(sheet)).toBe('2026-09-05T12:30')
    expect((sheet.get('textarea[name="note"]').element as HTMLTextAreaElement).value).toBe('共同备注')
    expect(naiveSelectValue(sheet, '转出账户')).toBe('')
    expect(naiveSelectValue(sheet, '转入账户')).toBe('')
  })

  it('keeps category lifecycle in settings instead of offering inline quick-create', async () => {
    await openSheet()
    const sheet = getSheet()
    expect(sheet.text()).not.toContain('如需新增分类，请前往设置中的“交易分类”。')
    expect(sheet.findAll('button').some((button) => button.text() === '新建分类')).toBe(false)
    expect(sheet.find('[data-testid="ledger-category-quick-create"]').exists()).toBe(false)
    expect(api.createLedgerCategory).not.toHaveBeenCalled()
  })

  it('keeps the same idempotency key and readonly recovery surface after response loss', async () => {
    localStorage.setItem(recentAccountKey, 'wallet-1')
    const wrapper = await openSheet()
    const sheet = getSheet()
    await sheet.get('input[name="amount"]').setValue('38')
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    api.createLedgerTransaction.mockRejectedValueOnce(new LedgerApiError('unknown', 0, 'ledger-network-error', null, true))
    await sheet.get('form').trigger('submit')
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="ledger-recovery"]').exists()).toBe(true)
    expect(localStorage.getItem(recentAccountKey)).toBe('wallet-1')
    expect(localStorage.getItem(usageKey)).toBeNull()
    expect(document.body.querySelector('input[name="amount"]')).toBeNull()
    const firstKey = api.createLedgerTransaction.mock.calls[0][1]
    const pending = sessionStorage.getItem('nuvyn.ledger.pending-create')!
    api.createLedgerTransaction.mockResolvedValue(savedTransaction)
    await wrapper.get('[data-testid="ledger-recovery"] button').trigger('click')
    await flushPromises()
    await nextTick()

    expect(api.createLedgerTransaction.mock.calls[1][1]).toBe(firstKey)
    expect(sessionStorage.getItem('nuvyn.ledger.pending-create')).toBeNull()
    expect(localStorage.getItem(recentAccountKey)).toBe('bank-1')
    expect(JSON.parse(localStorage.getItem(usageKey)!)).toMatchObject({
      expense: [{ categoryId: 'food', useCount: 1 }],
    })
    expect(document.body.querySelector('.ledger-sheet')).toBeNull()

    // The same intent can survive a page interruption after the preference
    // was written but before Recovery cleared its session record.
    wrappers.pop()!.unmount()
    sessionStorage.setItem('nuvyn.ledger.pending-create', pending)
    resetLedgerStoreForTesting()
    await useLedgerStore().retryPendingCreate()
    expect(api.createLedgerTransaction.mock.calls[2][1]).toBe(firstKey)
    expect(JSON.parse(localStorage.getItem(usageKey)!)).toMatchObject({
      expense: [{ categoryId: 'food', useCount: 1 }],
    })
  })

  it('keeps the remembered account after a rejected save', async () => {
    localStorage.setItem(recentAccountKey, 'wallet-1')
    await openSheet()
    const sheet = getSheet()
    await sheet.get('input[name="amount"]').setValue('5')
    await setNaiveSelect(sheet, '账户', 'bank-1')
    await setNaiveSelect(sheet, '分类', 'food')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    api.createLedgerTransaction.mockRejectedValueOnce(new LedgerApiError('Invalid transaction', 400, 'ledger-validation-failed'))
    await sheet.get('form').trigger('submit')
    await flushPromises()

    expect(sheet.find('[role="alert"]').exists()).toBe(true)
    expect(localStorage.getItem(recentAccountKey)).toBe('wallet-1')
    expect(localStorage.getItem(usageKey)).toBeNull()
  })

  it('treats a transfer to the same account as a user-correctable validation error', async () => {
    await openSheet()
    const sheet = getSheet()
    await sheet.findAll('[role="tab"]').find((button) => button.text() === '转账')!.trigger('click')
    await sheet.get('input[name="amount"]').setValue('5')
    await setNaiveSelect(sheet, '转出账户', 'bank-1')
    await setNaiveSelect(sheet, '转入账户', 'bank-1')
    await setLedgerDateTime(sheet, '2026-09-05T12:30')
    await sheet.get('form').trigger('submit')

    expect(useToast().toasts.value.at(-1)?.message).toBe('转出账户和转入账户必须不同。')
    expect(sheet.text()).not.toContain('转出账户和转入账户必须不同。')
    expect(api.createLedgerTransaction).not.toHaveBeenCalled()
  })
})
