<script setup lang="ts">
import { computed } from 'vue'
import { NIcon, NSelect } from 'naive-ui'
import { Check } from '@vicons/tabler'
import { useI18n } from '../../composables/useI18n'
import { useTheme } from '../../composables/useTheme'
import { BRAND_THEMES, brandTokenStyles, isDisplayMode, type DisplayMode } from '../../ui/appearance'
import BrandLogo from '../BrandLogo.vue'

const { t } = useI18n()
const { theme, displayMode, brandTheme, set, setBrandTheme } = useTheme()
const modes = ['light', 'dark', 'system'] as const satisfies readonly DisplayMode[]
const modeOptions = computed(() => modes.map((value) => ({ value, label: t(`appearance.${value}`) })))

function updateDisplayMode(value: unknown): void {
  if (isDisplayMode(value)) set(value)
}
</script>

<template>
  <section class="settings-section" aria-labelledby="settings-appearance-title">
    <header class="settings-section-header">
      <h3 id="settings-appearance-title">{{ t('appearance.title') }}</h3>
    </header>
    <div class="settings-section-body">
      <div class="settings-card">
        <label class="settings-field">
          <span class="settings-field-label">{{ t('appearance.display_mode') }}</span>
          <NSelect
            :value="displayMode"
            :options="modeOptions"
            :to="'.settings-backdrop'"
            size="medium"
            :aria-label="t('appearance.display_mode')"
            data-testid="appearance-display-mode"
            @update:value="updateDisplayMode"
          />
        </label>
      </div>
      <div class="settings-card appearance-brand-card">
        <span id="appearance-brand-label" class="settings-field-label">{{ t('appearance.brand_theme') }}</span>
        <div class="appearance-choices" role="group" aria-labelledby="appearance-brand-label">
          <button
            v-for="brand in BRAND_THEMES"
            :key="brand"
            type="button"
            class="appearance-choice"
            :aria-pressed="brandTheme === brand"
            :data-testid="`appearance-brand-${brand}`"
            @click="setBrandTheme(brand)"
          >
            <span class="appearance-preview" :style="brandTokenStyles(brand, theme)" aria-hidden="true">
              <span class="appearance-preview-nav">
                <BrandLogo class="appearance-preview-logo" :brand="brand" :scheme="theme" :width="14" :height="14" />
                <span class="appearance-preview-tab" />
              </span>
              <span class="appearance-preview-content">
                <span class="appearance-preview-line" />
                <span class="appearance-preview-button" />
              </span>
            </span>
            <span class="appearance-choice-label">
              {{ t(`appearance.${brand}`) }}
              <NIcon v-if="brandTheme === brand" aria-hidden="true"><Check /></NIcon>
            </span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.appearance-brand-card { display: grid; gap: 10px; }
.appearance-choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.appearance-choice {
  min-width: 0;
  padding: 6px;
  border: 1px solid var(--settings-border);
  border-radius: var(--nuvyn-radius-md);
  background: var(--bg);
  color: var(--settings-text);
  text-align: start;
  font: inherit;
  cursor: pointer;
}
.appearance-choice:hover { background: var(--nuvyn-accent-subtle); }
.appearance-choice[aria-pressed='true'] {
  background: var(--nuvyn-accent-selected);
  border-color: var(--nuvyn-accent-focus);
}
.appearance-choice:focus-visible { outline: 2px solid var(--nuvyn-accent-focus); outline-offset: 2px; }
.appearance-preview {
  display: block;
  overflow: hidden;
  border: 1px solid var(--nuvyn-accent-border);
  border-radius: var(--nuvyn-radius-sm);
  background: var(--bg);
}
.appearance-preview-nav {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-soft);
}
.appearance-preview-logo { display: block; width: 14px; height: 14px; }
.appearance-preview-tab { width: 27px; height: 8px; border-radius: 2px; background: var(--nuvyn-accent-selected); }
.appearance-preview-content { display: grid; gap: 6px; padding: 8px; }
.appearance-preview-line { width: 58%; height: 4px; border-radius: 2px; background: var(--border); }
.appearance-preview-button { width: 24px; height: 8px; border-radius: 2px; background: var(--nuvyn-accent); }
.appearance-choice-label {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px;
  padding: 4px 2px 0;
  font-size: .875rem;
}
.appearance-choice-label .n-icon { color: var(--nuvyn-accent); }
</style>
