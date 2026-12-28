<script setup lang="ts">
import { ref } from 'vue'
import { NModal } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import LedgerBudgetManagement from './LedgerBudgetManagement.vue'

defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const { t } = useI18n()
const settings = ref<InstanceType<typeof LedgerBudgetManagement> | null>(null)

function close(): void {
  if (!settings.value?.saving) emit('close')
}
</script>

<template>
  <NModal :show="open" preset="card" class="ledger-budget-settings-dialog ledger-scroll-area"
    :title="t('ledger.budget.settings')" :aria-label="t('ledger.budget.settings')"
    :style="{ width: 'min(680px, calc(100vw - 24px))', maxHeight: 'calc(100dvh - 32px)', overflow: 'auto' }"
    :closable="!settings?.saving" :mask-closable="!settings?.saving" :close-on-esc="!settings?.saving"
    @update:show="show => !show && close()">
    <LedgerBudgetManagement v-if="open" ref="settings" @navigate="close" @saved="emit('saved')" />
  </NModal>
</template>
