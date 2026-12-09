<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { darkTheme, NConfigProvider, NDialogProvider, NMessageProvider, NNotificationProvider } from 'naive-ui'
import AiPanel from '../../src/components/vault/AiPanel.vue'
import ToastHost from '../../src/components/ToastHost.vue'
import { useTheme } from '../../src/composables/useTheme'
import type { WorkspaceKind } from '../../src/lib/workspace'
import { createNuvynNaiveThemeOverrides } from '../../src/ui/naiveTheme'

const { theme, brandTheme, toggle } = useTheme()
const overrides = computed(() => createNuvynNaiveThemeOverrides(theme.value, brandTheme.value))
const storageKey = 'nuvyn:e2e:frozen-finance-scope'
const previous = sessionStorage.getItem(storageKey)
const scope = ref<WorkspaceKind>(previous === 'ledger' || previous === 'board' ? previous : 'vault')
const open = ref(false)

function change(next: WorkspaceKind): void {
  if (next === 'board') open.value = false
  scope.value = next
  sessionStorage.setItem(storageKey, next ?? '')
}

watch(scope, value => {
  document.body.classList.toggle('ledger-mode', value === 'ledger')
  document.documentElement.classList.toggle('ledger-mode', value === 'ledger')
}, { immediate: true })
</script>

<template>
  <NConfigProvider :theme="theme === 'dark' ? darkTheme : null" :theme-overrides="overrides">
    <NDialogProvider>
      <NMessageProvider>
        <NNotificationProvider>
          <nav class="navbar" style="height: 36px">
            <button type="button" data-testid="fixture-scope-note" @click="change('vault')">Note fixture</button>
            <button type="button" data-testid="fixture-scope-ledger" @click="change('ledger')">Finance fixture</button>
            <button type="button" data-testid="fixture-scope-board" @click="change('board')">No AI fixture</button>
            <button v-if="scope !== 'board'" type="button" data-testid="global-ai-trigger" @click="open = !open">AI fixture</button>
            <button type="button" class="theme-toggle" @click="toggle()">Theme fixture</button>
          </nav>
          <AiPanel
            :open="open"
            :workspace-kind="scope"
            model-preference-storage-key="nuvyn:e2e:frozen-finance-model"
            @close="open = false"
          />
          <ToastHost />
        </NNotificationProvider>
      </NMessageProvider>
    </NDialogProvider>
  </NConfigProvider>
</template>
