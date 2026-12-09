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
          <!-- Both corner glyphs share the same visual bounds and weight. -->
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-role="icon" :data-corners="layout === 'focus' ? 'inward' : 'outward'">
            <path :d="layout === 'focus' ? 'M2 6h4V2 M10 2v4h4 M14 10h-4v4 M6 14v-4H2' : 'M2 6V2h4 M10 2h4v4 M14 10v4h-4 M6 14H2v-4'" />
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
