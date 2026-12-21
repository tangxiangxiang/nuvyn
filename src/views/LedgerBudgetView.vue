<script setup lang="ts">
import { RouterLink } from 'vue-router'
import LedgerBudgetManagement from '../components/ledger/LedgerBudgetManagement.vue'
import { useI18n } from '../composables/useI18n'
const { t } = useI18n()
</script>

<template>
  <article class="ledger-budget-page">
    <RouterLink :to="{ name: 'ledger' }">{{ t('ledger.budget.back') }}</RouterLink>
    <LedgerBudgetManagement />
  </article>
</template>

<style scoped>
.ledger-budget-page { width: min(100% - 32px, 680px); margin: 22px auto; }
.ledger-budget-page > a { display: inline-block; margin-bottom: 14px; font-size: .8rem; }
</style>
