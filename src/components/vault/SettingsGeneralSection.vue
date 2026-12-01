<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NSelect, type SelectOption } from 'naive-ui'
import { useAuth } from '../../composables/useAuth'
import { useI18n } from '../../composables/useI18n'
import {
  DEFAULT_WORKSPACES,
  isDefaultWorkspace,
  readDefaultWorkspace,
  writeDefaultWorkspace,
} from '../../lib/defaultWorkspace'

const auth = useAuth()
const { t } = useI18n()
const selectedWorkspace = ref('note')

const options = computed<SelectOption[]>(() => DEFAULT_WORKSPACES.map((workspace) => ({
  value: workspace,
  label: t(`workspace.${workspace}`),
})))

watch(() => auth.user.value, (owner) => {
  selectedWorkspace.value = readDefaultWorkspace(owner)
}, { immediate: true })

function updateWorkspace(value: unknown): void {
  if (!isDefaultWorkspace(value)) {
    selectedWorkspace.value = readDefaultWorkspace(auth.user.value)
    return
  }
  selectedWorkspace.value = value
  writeDefaultWorkspace(value, auth.user.value)
}
</script>

<template>
  <section class="settings-section" aria-labelledby="settings-general-title">
    <header class="settings-section-header">
      <div>
        <h3 id="settings-general-title">{{ t('settings.category_general') }}</h3>
      </div>
    </header>
    <div class="settings-section-body">
      <div class="settings-card">
        <label class="settings-field">
          <span class="settings-field-label">{{ t('settings.default_workspace') }}</span>
          <NSelect
            :value="selectedWorkspace"
            :options="options"
            :to="'.settings-backdrop'"
            size="medium"
            :aria-label="t('settings.default_workspace')"
            data-testid="default-workspace-select"
            @update:value="updateWorkspace"
          />
        </label>
      </div>
    </div>
  </section>
</template>
