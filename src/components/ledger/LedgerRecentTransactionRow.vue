<script setup lang="ts">
import { computed } from 'vue'
import type { LedgerTransactionType, LedgerTransferKind } from '../../../shared/ledgerProtocol'
import { formatLedgerMoney, formatLedgerSignedMoney } from '../../features/ledger/money'
import { ledgerTransactionPresentationKind } from '../../features/ledger/presentation'
import { formatLedgerDateTime, formatLedgerTransactionDateTime } from '../../features/ledger/time'

const props = withDefaults(defineProps<{
  transaction: {
    type: LedgerTransactionType
    transferKind?: LedgerTransferKind
    title: string
    category: string
    account: string
    at: number
    /** Signed display amount (including a logical transfer’s fees or rebates). */
    amountMinor: number
    currency: string
    timezone: string
  }
  timeOnly?: boolean
  locale?: string
}>(), { timeOnly: false, locale: 'zh-CN' })
const emit = defineEmits<{ activate: [] }>()
const kind = computed(() => ledgerTransactionPresentationKind(props.transaction))
const title = computed(() => {
  const tx = props.transaction
  if (tx.type === 'income' || tx.type === 'expense') return tx.title || tx.category
  if (tx.type === 'transfer') return tx.account
  return '余额调整'
})
const meta = computed(() => {
  const tx = props.transaction
  if (tx.type === 'income' || tx.type === 'expense') return `${tx.category} · ${tx.account}`
  if (tx.type === 'transfer') return tx.transferKind === 'repayment' ? '还款' : tx.transferKind === 'withdrawal' ? '提现' : '账户之间转账'
  return tx.account
})
const timestamp = computed(() => props.timeOnly
  ? formatLedgerTransactionDateTime(props.transaction.at, props.transaction.timezone).slice(-5)
  : formatLedgerDateTime(props.transaction.at, props.transaction.timezone))
const amount = computed(() => {
  const { type, amountMinor, currency } = props.transaction
  return type === 'income' || type === 'expense'
    ? formatLedgerSignedMoney(amountMinor, currency, props.locale)
    : formatLedgerMoney(amountMinor, currency, props.locale)
})
const mark = computed(() => ({ income: '↑', expense: '↓', repayment: '↘', transfer: '→', adjustment: '=' })[kind.value])
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    emit('activate')
  }
}
</script>

<template>
  <div class="ledger-recent-row" role="button" tabindex="0" :aria-label="`查看${title}交易详情`" @click="emit('activate')" @keydown="onKeydown">
    <span :class="['ledger-recent-icon', `is-${kind}`]" aria-hidden="true">{{ mark }}</span>
    <span class="ledger-recent-info">
      <strong>{{ title }}</strong>
      <small>{{ timestamp }} · {{ meta }}</small>
    </span>
    <strong :class="['ledger-recent-amount', `is-${kind}`]">{{ amount }}</strong>
  </div>
</template>

<style scoped>
.ledger-recent-row {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  min-height: 58px;
  border-radius: 7px;
  cursor: pointer;
  outline-offset: -1px;
}

.ledger-recent-row:hover { background: var(--ledger-row-hover, color-mix(in srgb, var(--accent) 5%, transparent)); }
.ledger-recent-row:focus-visible { outline: 1px solid color-mix(in srgb, var(--accent) 34%, transparent); }

.ledger-recent-icon {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 9px;
  background: color-mix(in srgb, var(--accent) 11%, var(--bg));
  color: var(--accent);
  font-size: .94rem;
  font-weight: 700;
}

.ledger-recent-icon.is-income {
  background: color-mix(in srgb, var(--ledger-income) 11%, var(--bg));
  color: var(--ledger-income);
}

.ledger-recent-icon.is-expense {
  background: color-mix(in srgb, var(--ledger-expense) 11%, var(--bg));
  color: var(--ledger-expense);
}

.ledger-recent-icon.is-transfer {
  background: color-mix(in srgb, var(--ledger-transfer) 11%, var(--bg));
  color: var(--ledger-transfer);
}

.ledger-recent-icon.is-repayment {
  background: color-mix(in srgb, var(--ledger-repayment) 11%, var(--bg));
  color: var(--ledger-repayment);
}

.ledger-recent-info {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.ledger-recent-info strong {
  overflow: hidden;
  color: var(--text-h);
  font-size: .8rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ledger-recent-info small {
  overflow: hidden;
  color: var(--text-muted);
  font-size: .67rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ledger-recent-amount {
  flex: 0 0 auto;
  color: var(--text-h);
  font-size: .8rem;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.ledger-recent-amount.is-income { color: var(--ledger-income); }
.ledger-recent-amount.is-expense { color: var(--ledger-expense); }
.ledger-recent-amount.is-repayment { color: var(--ledger-repayment); }
.ledger-recent-amount.is-transfer { color: var(--ledger-transfer); }

@media (max-width: 440px) {
  .ledger-recent-row {
    grid-template-columns: 30px minmax(0, 1fr) auto;
    gap: 8px;
  }
  .ledger-recent-icon {
    width: 29px;
    height: 29px;
  }
  .ledger-recent-amount { font-size: .74rem; }
}
</style>
