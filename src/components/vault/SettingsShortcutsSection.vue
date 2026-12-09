<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NButtonGroup } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { useShortcutDisplay, type ShortcutPlatform } from '../../composables/useShortcutDisplay'
import { shortcutCatalog, shortcutGroups } from '../../features/shortcuts/catalog'

const { t } = useI18n()
const { platform, formatKeys, format } = useShortcutDisplay()
const displayedPlatform = ref<ShortcutPlatform>(platform)
const platforms = ['mac', 'pc'] as const
const groups = computed(() => shortcutGroups.map(group => ({
  group,
  entries: shortcutCatalog.filter(row => row.group === group).map(row => ({
    ...row,
    visibleBindings: row.bindings.filter(binding => !binding.platform || binding.platform === displayedPlatform.value),
  })).filter(row => row.visibleBindings.length),
})).filter(group => group.entries.length))
</script>

<template>
  <section class="settings-section settings-shortcuts" aria-labelledby="settings-shortcuts-title">
    <header class="settings-section-header shortcuts-header">
      <h3 id="settings-shortcuts-title">{{ t('shortcuts.title') }}</h3>
      <NButtonGroup role="group" :aria-label="t('shortcuts.platform')" class="shortcuts-platform">
        <NButton
          v-for="choice in platforms"
          :key="choice"
          attr-type="button"
          size="small"
          :aria-pressed="displayedPlatform === choice"
          :type="displayedPlatform === choice ? 'primary' : 'default'"
          :secondary="displayedPlatform === choice"
          @click="displayedPlatform = choice"
        >{{ t(`shortcuts.platform.${choice}`) }}</NButton>
      </NButtonGroup>
    </header>
    <div class="settings-section-body shortcut-groups">
      <section v-for="{ group, entries } in groups" :key="group" :aria-labelledby="`shortcuts-${group}`">
        <h4 :id="`shortcuts-${group}`" class="settings-field-label shortcut-group-title">{{ t(`shortcuts.group.${group}`) }}</h4>
        <dl class="shortcut-list">
          <div v-for="row in entries" :key="row.id" class="shortcut-row" :data-shortcut-id="row.id">
            <dt class="shortcut-action">
              <span>{{ t(row.label) }}</span>
              <small v-if="row.condition">{{ t(row.condition) }}</small>
            </dt>
            <dd class="shortcut-bindings">
              <template v-for="(binding, index) in row.visibleBindings" :key="index">
                <span v-if="index" class="shortcut-separator">{{ t('shortcuts.or') }}</span>
                <template v-for="(step, strokeIndex) in binding.steps" :key="strokeIndex">
                  <span v-if="strokeIndex" class="shortcut-separator">{{ t('shortcuts.then') }}</span>
                  <span class="shortcut-stroke" :aria-label="format(step, displayedPlatform)">
                    <kbd v-for="(key, keyIndex) in formatKeys(step, displayedPlatform)" :key="keyIndex">{{ key }}</kbd>
                  </span>
                </template>
              </template>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  </section>
</template>

<style scoped>
.shortcuts-header { flex-wrap: wrap; align-items: center; }
.shortcuts-platform { max-width: 100%; }
.shortcut-groups { gap: 18px; }
.shortcut-group-title { margin: 0 0 5px; color: var(--settings-muted); }
.shortcut-list { margin: 0; }
.shortcut-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 44%);
  align-items: baseline;
  gap: 8px 10px;
  padding-block: 6px;
}
.shortcut-action { min-width: 0; color: var(--settings-text); overflow-wrap: anywhere; }
.shortcut-action small {
  display: block;
  margin-block-start: 2px;
  font-size: .78rem;
  line-height: 1.4;
  color: var(--settings-muted);
}
.shortcut-bindings, .shortcut-stroke {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: flex-end;
  gap: 3px;
  min-width: 0;
  margin: 0;
}
.shortcut-bindings kbd {
  padding: 1px 4px;
  border: 1px solid var(--settings-border);
  border-radius: var(--nuvyn-radius-sm);
  background: var(--bg-soft);
  color: var(--settings-text);
  font: inherit;
  font-size: .8rem;
  line-height: 1.25;
  white-space: nowrap;
}
.shortcut-separator { color: var(--settings-muted); font-size: .75rem; }
</style>
