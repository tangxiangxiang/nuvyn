<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { NButton, NIcon, NPopover } from 'naive-ui'
import { Check } from '@vicons/tabler'
import { useVaultLayout } from '../../composables/vault/useVaultLayout'
import { useI18n } from '../../composables/useI18n'

const { t } = useI18n()
const {
  leftSidebarVisible: left, rightRailVisible: right, workspaceRightPanelAvailable,
  toggleNoteFocusLayout, toggleNoteLayoutSidebar,
} = useVaultLayout()
const show = ref(false)
const trigger = ref<{ $el: HTMLButtonElement } | null>(null)
const tooltip = computed(() => t(left.value || right.value ? 'nav.layout_focus' : 'nav.layout_restore'))
const layout = computed(() => left.value ? (right.value ? 'full' : 'left') : right.value ? 'right' : 'focus')
const options = computed(() => [
  { side: 'left', checked: left.value, disabled: false, label: t('nav.layout_left') },
  { side: 'right', checked: right.value, disabled: !workspaceRightPanelAvailable.value, label: t('nav.layout_right') },
] as const)
const menu = ref<HTMLElement | null>(null)

function closeMenu(restoreFocus = false) {
  // Return focus before Naive UI removes the focused option or the
  // sidebar update changes the trigger's DOM.
  if (restoreFocus) trigger.value?.$el.focus({ preventScroll: true })
  show.value = false
  if (restoreFocus) void nextTick(() => {
    if (document.activeElement === document.body) {
      document.querySelector<HTMLElement>('[data-testid="note-layout"]')?.focus({ preventScroll: true })
    }
  })
}

function choices(): HTMLElement[] {
  return Array.from(menu.value?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])
}

async function openMenu() {
  trigger.value?.$el.focus({ preventScroll: true })
  show.value = true
  await nextTick()
  if (show.value) choices()[0]?.focus({ preventScroll: true })
}

function onMenuKey(event: KeyboardEvent) {
  const items = choices()
  const index = items.findIndex(item => item === document.activeElement)
  if (event.key === 'Tab') {
    closeMenu()
    trigger.value?.$el.focus({ preventScroll: true })
    return
  }
  if (event.key === 'Escape') closeMenu(true)
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const step = event.key === 'ArrowDown' ? 1 : -1
    items[(index + step + items.length) % items.length]?.focus({ preventScroll: true })
  } else return
  event.preventDefault()
  event.stopPropagation()
}

function select(side: string) {
  closeMenu(true)
  if (side === 'left' || side === 'right') toggleNoteLayoutSidebar(side)
}

function onTriggerKey(event: KeyboardEvent) {
  if (show.value && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeMenu(true)
  } else if (show.value && event.key === 'Tab') {
    closeMenu()
  } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
    || (!show.value && event.key === 'ArrowDown')) {
    event.preventDefault()
    event.stopPropagation()
    openMenu()
  }
}

function onClick() {
  if (show.value) closeMenu(true)
  toggleNoteFocusLayout()
}
</script>

<template>
  <NPopover
    trigger="manual"
    placement="bottom-end"
    :show="show"
    :animated="false"
    :show-arrow="false"
    :style="{ padding: '4px' }"
    @clickoutside="closeMenu()"
    @update:show="value => { if (!value) closeMenu(true) }"
  >
    <template #trigger>
      <NButton
        ref="trigger"
        class="note-layout-toggle"
        attr-type="button"
        size="small"
        quaternary
        :bordered="false"
        :title="tooltip"
        :aria-label="t('nav.layout') + ': ' + tooltip"
        aria-haspopup="menu"
        :aria-expanded="show"
        :data-layout="layout"
        data-testid="note-layout"
        @click="onClick"
        @contextmenu.prevent="openMenu"
        @keydown="onTriggerKey"
      >
        <NIcon aria-hidden="true">
          <!-- One outline and fixed dividers give all four states the same box and stroke. -->
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-role="icon">
            <rect x="2" y="3.5" width="12" height="9" rx="1.3" />
            <path v-if="left" d="M6 3.5v9" data-side="left" />
            <path v-if="right" d="M10 3.5v9" data-side="right" />
          </svg>
        </NIcon>
      </NButton>
    </template>
    <div ref="menu" class="note-layout-menu" role="menu" :aria-label="t('nav.layout')" @keydown="onMenuKey">
      <NButton
        v-for="option in options"
        :key="option.side"
        attr-type="button"
        role="menuitemcheckbox"
        tabindex="-1"
        size="small"
        quaternary
        :aria-checked="option.checked"
        :data-note-layout-side="option.side"
        :disabled="option.disabled"
        @click="select(option.side)"
      >
        <template #icon><NIcon v-show="option.checked" aria-hidden="true"><Check /></NIcon></template>
        {{ option.label }}
      </NButton>
    </div>
  </NPopover>
</template>

<style scoped>
.note-layout-menu {
  display: grid;
}
.note-layout-menu .n-button {
  justify-content: flex-start;
}
</style>
