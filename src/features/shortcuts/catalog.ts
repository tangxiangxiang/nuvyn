import type { ShortcutPlatform } from '../../composables/useShortcutDisplay'

export const noteTreeHideKey = 'H'

export const shortcutGroups = ['global', 'note', 'diary', 'ledger', 'board'] as const
type ShortcutGroup = typeof shortcutGroups[number]

interface ShortcutBinding {
  readonly steps: readonly string[]
  readonly platform?: ShortcutPlatform
}

interface ShortcutEntry {
  readonly id: string
  readonly group: ShortcutGroup
  readonly label: string
  readonly bindings: readonly ShortcutBinding[]
  readonly condition?: string
}

// Shared by the read-only reference and existing tooltips. Runtime key
// dispatch stays in the owning Workspace/Monaco action.
export const commonShortcutCombos = {
  search: 'mod+P',
  view: 'mod+E',
  files: 'mod+B',
} as const

export const shortcutCatalog: readonly ShortcutEntry[] = [
  { id: 'search', group: 'global', label: 'shortcuts.action.search',
    bindings: [{ steps: [commonShortcutCombos.search] }], condition: 'shortcuts.condition.search', },
  { id: 'search-navigate', group: 'global', label: 'shortcuts.action.search-navigate',
    bindings: [{ steps: ['Up'] }, { steps: ['Down'] }], condition: 'shortcuts.condition.search-navigate', },
  { id: 'search-open', group: 'global', label: 'shortcuts.action.search-open',
    bindings: [{ steps: ['Enter'] }], condition: 'shortcuts.condition.search-open', },
  { id: 'search-close', group: 'global', label: 'shortcuts.action.search-close',
    bindings: [{ steps: ['Esc'] }], },
  { id: 'save', group: 'note', label: 'shortcuts.action.save',
    bindings: [{ steps: ['mod+S'] }], condition: 'shortcuts.condition.save', },
  { id: 'view', group: 'note', label: 'shortcuts.action.view',
    bindings: [{ steps: [commonShortcutCombos.view] }], condition: 'shortcuts.condition.view', },
  { id: 'files', group: 'note', label: 'shortcuts.action.files',
    bindings: [{ steps: [commonShortcutCombos.files] }], condition: 'shortcuts.condition.files', },
  { id: 'note-layout-toggle', group: 'note', label: 'shortcuts.action.note-layout-toggle',
    bindings: [{ steps: ['Enter'] }, { steps: ['Space'] }], condition: 'shortcuts.condition.note-layout', },
  { id: 'note-layout-menu', group: 'note', label: 'shortcuts.action.note-layout-menu',
    bindings: [{ steps: ['Down'] }, { steps: ['shift+F10'] }, { steps: ['Menu'], platform: 'pc' }], condition: 'shortcuts.condition.note-layout', },
  { id: 'bold', group: 'note', label: 'shortcuts.action.bold',
    bindings: [{ steps: ['mod+B'] }], condition: 'shortcuts.condition.bold', },
  { id: 'italic', group: 'note', label: 'shortcuts.action.italic',
    bindings: [{ steps: ['mod+I'] }], condition: 'shortcuts.condition.italic', },
  { id: 'code', group: 'note', label: 'shortcuts.action.code',
    bindings: [{ steps: ['mod+`'] }], condition: 'shortcuts.condition.code', },
  { id: 'continue-list', group: 'note', label: 'shortcuts.action.continue-list',
    bindings: [{ steps: ['Enter'] }], condition: 'shortcuts.condition.continue-list', },
  { id: 'indent', group: 'note', label: 'shortcuts.action.indent',
    bindings: [{ steps: ['Tab'] }], condition: 'shortcuts.condition.indent', },
  { id: 'outdent', group: 'note', label: 'shortcuts.action.outdent',
    bindings: [{ steps: ['shift+Tab'] }], condition: 'shortcuts.condition.outdent', },
  { id: 'wiki', group: 'note', label: 'shortcuts.action.wiki',
    bindings: [{ steps: ['mod+Click'] }], condition: 'shortcuts.condition.wiki', },
  { id: 'close-tab', group: 'note', label: 'shortcuts.action.close-tab',
    bindings: [{ steps: ['mod+W'] }], condition: 'shortcuts.condition.close-tab', },
  { id: 'next-tab', group: 'note', label: 'shortcuts.action.next-tab',
    bindings: [{ steps: ['mod+Tab'] }, { steps: ['ctrl+Tab'], platform: 'mac' }], condition: 'shortcuts.condition.next-tab', },
  { id: 'previous-tab', group: 'note', label: 'shortcuts.action.previous-tab',
    bindings: [{ steps: ['shift+mod+Tab'] }, { steps: ['shift+ctrl+Tab'], platform: 'mac' }], condition: 'shortcuts.condition.previous-tab', },
  { id: 'reorder-tab', group: 'note', label: 'shortcuts.action.reorder-tab',
    bindings: [{ steps: ['alt+shift+Left'] }, { steps: ['alt+shift+Right'] }], condition: 'shortcuts.condition.reorder-tab', },
  { id: 'tab-menu', group: 'note', label: 'shortcuts.action.tab-menu',
    bindings: [{ steps: ['shift+F10'] }, { steps: ['Menu'], platform: 'pc' }], condition: 'shortcuts.condition.tab-menu', },
  { id: 'tree-filter', group: 'note', label: 'shortcuts.action.tree-filter',
    bindings: [{ steps: ['mod+F'] }], condition: 'shortcuts.condition.tree-filter', },
  { id: 'tree-nav', group: 'note', label: 'shortcuts.action.tree-nav',
    bindings: [{ steps: ['Up'] }, { steps: ['Down'] }, { steps: ['Left'] }, { steps: ['Right'] }], condition: 'shortcuts.condition.tree-nav', },
  { id: 'tree-open', group: 'note', label: 'shortcuts.action.tree-open',
    bindings: [{ steps: ['Enter'] }], condition: 'shortcuts.condition.tree-open', },
  { id: 'tree-select', group: 'note', label: 'shortcuts.action.tree-select',
    bindings: [{ steps: ['mod+Space'] }], condition: 'shortcuts.condition.tree-select', },
  { id: 'tree-clear', group: 'note', label: 'shortcuts.action.tree-clear',
    bindings: [{ steps: ['Esc'] }], condition: 'shortcuts.condition.tree-clear', },
  { id: 'tree-move', group: 'note', label: 'shortcuts.action.tree-move',
    bindings: [{ steps: ['alt+M'], platform: 'pc' }], condition: 'shortcuts.condition.tree-move', },
  { id: 'tree-hide', group: 'note', label: 'shortcuts.action.tree-hide',
    bindings: [{ steps: [noteTreeHideKey] }], condition: 'shortcuts.condition.tree-hide', },
  { id: 'tree-rename', group: 'note', label: 'shortcuts.action.tree-rename',
    bindings: [{ steps: ['F2'] }], condition: 'shortcuts.condition.tree-rename', },
  { id: 'tree-delete', group: 'note', label: 'shortcuts.action.tree-delete',
    bindings: [{ steps: ['Delete'] }], condition: 'shortcuts.condition.tree-delete', },
  { id: 'code-group', group: 'note', label: 'shortcuts.action.code-group',
    bindings: [{ steps: ['Left'] }, { steps: ['Right'] }, { steps: ['Up'] }, { steps: ['Down'] }, { steps: ['Home'] }, { steps: ['End'] }], condition: 'shortcuts.condition.code-group' },
  { id: 'metadata-save', group: 'note', label: 'shortcuts.action.metadata-save',
    bindings: [{ steps: ['mod+Enter'] }], condition: 'shortcuts.condition.metadata-save', },
  { id: 'history-commit', group: 'note', label: 'shortcuts.action.history-commit',
    bindings: [{ steps: ['mod+Enter'] }], condition: 'shortcuts.condition.history-commit', },
  { id: 'history-move', group: 'note', label: 'shortcuts.action.history-move',
    bindings: [{ steps: ['Up'] }, { steps: ['Down'] }], condition: 'shortcuts.condition.history-move', },
  { id: 'focus-width', group: 'note', label: 'shortcuts.action.focus-width',
    bindings: [{ steps: ['mod+K', 'F'] }], condition: 'shortcuts.condition.focus-width', },
  { id: 'zen', group: 'note', label: 'shortcuts.action.zen',
    bindings: [{ steps: ['mod+K', 'Z'] }], condition: 'shortcuts.condition.zen', },
  { id: 'zen-exit', group: 'note', label: 'shortcuts.action.zen-exit',
    bindings: [{ steps: ['Esc'] }], condition: 'shortcuts.condition.zen-exit', },
  { id: 'ai-send', group: 'note', label: 'shortcuts.action.ai-send',
    bindings: [{ steps: ['Enter'] }], condition: 'shortcuts.condition.ai-send', },
  { id: 'diary-export', group: 'diary', label: 'shortcuts.action.diary-export',
    bindings: [{ steps: ['E'] }], condition: 'shortcuts.condition.diary-export', },
  { id: 'diary-split', group: 'diary', label: 'shortcuts.action.diary-split',
    bindings: [{ steps: ['Enter'] }], condition: 'shortcuts.condition.diary-split', },
  { id: 'diary-backspace', group: 'diary', label: 'shortcuts.action.diary-backspace',
    bindings: [{ steps: ['Backspace'] }], condition: 'shortcuts.condition.diary-backspace', },
  { id: 'diary-mood', group: 'diary', label: 'shortcuts.action.diary-mood',
    bindings: [{ steps: ['Up'] }, { steps: ['Down'] }, { steps: ['Left'] }, { steps: ['Right'] }], condition: 'shortcuts.condition.diary-mood', },
  { id: 'ledger-export', group: 'ledger', label: 'shortcuts.action.ledger-export',
    bindings: [{ steps: ['E'] }], condition: 'shortcuts.condition.ledger-export', },
  { id: 'ledger-zen', group: 'ledger', label: 'shortcuts.action.ledger-zen',
    bindings: [{ steps: ['mod+K', 'Z'] }], condition: 'shortcuts.condition.ledger-zen', },
  { id: 'ledger-zen-exit', group: 'ledger', label: 'shortcuts.action.ledger-zen-exit',
    bindings: [{ steps: ['Esc'] }], condition: 'shortcuts.condition.ledger-zen-exit', },
  { id: 'ledger-amount', group: 'ledger', label: 'shortcuts.action.ledger-amount',
    bindings: [{ steps: ['Enter'] }], condition: 'shortcuts.condition.ledger-amount', },
  { id: 'ledger-type', group: 'ledger', label: 'shortcuts.action.ledger-type',
    bindings: [{ steps: ['Left'] }, { steps: ['Right'] }, { steps: ['Home'] }, { steps: ['End'] }], condition: 'shortcuts.condition.ledger-type', },
  { id: 'ledger-row', group: 'ledger', label: 'shortcuts.action.ledger-row',
    bindings: [{ steps: ['Enter'] }, { steps: ['Space'] }], condition: 'shortcuts.condition.ledger-row', },
  { id: 'ledger-menu', group: 'ledger', label: 'shortcuts.action.ledger-menu',
    bindings: [{ steps: ['shift+F10'] }, { steps: ['Menu'], platform: 'pc' }], condition: 'shortcuts.condition.ledger-menu', },
  { id: 'board-home', group: 'board', label: 'shortcuts.action.board-home',
    bindings: [{ steps: ['G', 'B'] }], condition: 'shortcuts.condition.board-home', },
  { id: 'board-input', group: 'board', label: 'shortcuts.action.board-input',
    bindings: [{ steps: ['Enter'] }], condition: 'shortcuts.condition.board-input', },
  { id: 'board-input-cancel', group: 'board', label: 'shortcuts.action.board-input-cancel',
    bindings: [{ steps: ['Esc'] }], condition: 'shortcuts.condition.board-input-cancel', },
]
