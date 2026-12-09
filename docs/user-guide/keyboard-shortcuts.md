# Nuvyn 快捷键参考及源码依据

以下清单来自当前产品事件监听与 Monaco 自定义动作，不来自旧提示文案。**Mod** 表示 macOS 的 Command 或 Windows / Linux 的 Ctrl；带箭头的是分两次按键。默认以常见键盘布局为准。

## Global

| 操作 | macOS | Windows / Linux | 条件 | 源码 |
| --- | --- | --- | --- | --- |
| 打开全局搜索 | <kbd>⌘P</kbd> | <kbd>Ctrl+P</kbd> | Note、Diary 和 Board 可用；Ledger 不启用。Diary 锁定时不显示日程及日记结果。 | [GlobalSearchHost.vue: `canOpen`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/search/GlobalSearchHost.vue#L44)<br>[GlobalSearchHost.vue: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/search/GlobalSearchHost.vue#L174) |
| 移动搜索结果焦点 | <kbd>↑</kbd> / <kbd>↓</kbd> | <kbd>↑</kbd> / <kbd>↓</kbd> | 搜索框内。 | [CommandPalette.vue: `onInputKey`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/CommandPalette.vue#L130) |
| 打开选中的搜索结果 | <kbd>↵</kbd> | <kbd>Enter</kbd> | 需要已有选中结果。 | [CommandPalette.vue: `onInputKey`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/CommandPalette.vue#L130) |
| 关闭全局搜索 | <kbd>⎋</kbd> | <kbd>Esc</kbd> | — | [CommandPalette.vue: `onKey`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/CommandPalette.vue#L125) |

## Note

| 操作 | macOS | Windows / Linux | 条件 | 源码 |
| --- | --- | --- | --- | --- |
| 保存当前文档 | <kbd>⌘S</kbd> | <kbd>Ctrl+S</kbd> | 编辑工作文档；历史、恢复和差异标签页不会保存。 | [useEditorShortcuts.ts: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/composables/vault/editor-tabs/useEditorShortcuts.ts#L19)<br>[VaultView.vue: `onVaultKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/VaultView.vue#L1668) |
| 切换编辑和阅读 | <kbd>⌘E</kbd> | <kbd>Ctrl+E</kbd> | 当前 Note 文档；历史、恢复和差异标签页不可切换。 | [VaultView.vue: `onVaultKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/VaultView.vue#L1668)<br>[useEditorShortcuts.ts: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/composables/vault/editor-tabs/useEditorShortcuts.ts#L19)<br>[EditorPane.vue: `nuvyn.toggle-view-mode`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1400) |
| 切换文件面板 | <kbd>⌘B</kbd> | <kbd>Ctrl+B</kbd> | 焦点在 Note 工作区；Monaco 编辑器内此键用于加粗。平板上会打开文件抽屉。 | [useEditorShortcuts.ts: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/composables/vault/editor-tabs/useEditorShortcuts.ts#L19)<br>[useVaultLayout.ts: `selectPanel`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/composables/vault/useVaultLayout.ts#L338)<br>[EditorPane.vue: `nuvyn.markdown-bold`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1357) |
| 加粗 | <kbd>⌘B</kbd> | <kbd>Ctrl+B</kbd> | 编辑器内。 | [EditorPane.vue: `nuvyn.markdown-bold`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1357) |
| 斜体 | <kbd>⌘I</kbd> | <kbd>Ctrl+I</kbd> | 编辑器内。 | [EditorPane.vue: `nuvyn.markdown-italic`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1358) |
| 行内代码 | <kbd>⌘`</kbd> | <kbd>Ctrl+`</kbd> | 编辑器内。 | [EditorPane.vue: `nuvyn.markdown-code`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1359) |
| 续写 Markdown 列表 | <kbd>↵</kbd> | <kbd>Enter</kbd> | 编辑列表项时；候选提示或输入法组合期间不触发。 | [EditorPane.vue: `nuvyn.markdown-enter`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1435) |
| 增加 Markdown 缩进 | <kbd>⇥</kbd> | <kbd>Tab</kbd> | 编辑器内；不抢占代码片段、候选提示或输入法组合。 | [EditorPane.vue: `nuvyn.markdown-indent`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1457) |
| 减少 Markdown 缩进 | <kbd>⇧⇥</kbd> | <kbd>Shift+Tab</kbd> | 编辑器内，用于列表或多行选择；代码片段和候选提示优先。 | [EditorPane.vue: `nuvyn.markdown-outdent`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1458) |
| 打开或创建 WikiLink 目标 | <kbd>⌘Click</kbd> | <kbd>Ctrl+Click</kbd> | 在编辑器内，按住修饰键点击 WikiLink。 | [EditorPane.vue: `onMouseDown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L1502) |
| 关闭当前标签页 | <kbd>⌘W</kbd> | <kbd>Ctrl+W</kbd> | 浏览器可能先关闭自己的标签页。 | [VaultView.vue: `onVaultKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/VaultView.vue#L1668) |
| 下一个工作区标签页 | <kbd>⌘⇥</kbd> / <kbd>⌃⇥</kbd> | <kbd>Ctrl+Tab</kbd> | 系统或浏览器可能拦截。Mac 上 ⌘⇥ 通常切换应用，⌃⇥ 也可能被浏览器占用。 | [VaultView.vue: `onVaultKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/VaultView.vue#L1668) |
| 上一个工作区标签页 | <kbd>⇧⌘⇥</kbd> / <kbd>⇧⌃⇥</kbd> | <kbd>Shift+Ctrl+Tab</kbd> | 与下一标签页相同，系统或浏览器可能拦截。 | [VaultView.vue: `onVaultKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/VaultView.vue#L1668) |
| 向左或向右移动标签页 | <kbd>⌥⇧←</kbd> / <kbd>⌥⇧→</kbd> | <kbd>Alt+Shift+←</kbd> / <kbd>Alt+Shift+→</kbd> | 焦点在标签页，且标签菜单未打开。 | [EditorTabs.vue: `onTabKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorTabs.vue#L93) |
| 打开标签页菜单 | <kbd>⇧F10</kbd> | <kbd>Shift+F10</kbd> / <kbd>Menu</kbd> | 焦点在标签页；菜单键须由键盘提供。 | [EditorTabs.vue: `onTabKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorTabs.vue#L93) |
| 进入专注布局或恢复侧栏 | <kbd>↵</kbd> / <kbd>␣</kbd> | <kbd>Enter</kbd> / <kbd>Space</kbd> | 焦点在桌面 Note 的「布局」按钮。 | [NoteLayoutButton.vue](../../src/components/vault/NoteLayoutButton.vue) |
| 打开左右侧栏菜单 | <kbd>↓</kbd> / <kbd>⇧F10</kbd> | <kbd>↓</kbd> / <kbd>Shift+F10</kbd> / <kbd>Menu</kbd> | 焦点在桌面 Note 的「布局」按钮；Esc 关闭。 | [NoteLayoutButton.vue](../../src/components/vault/NoteLayoutButton.vue) |
| 聚焦文件树筛选 | <kbd>⌘F</kbd> | <kbd>Ctrl+F</kbd> | 焦点在文件树行；编辑器与浏览器的查找不在此列。 | [FileTree.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileTree.vue#L364) |
| 浏览文件树和展开或折叠文件夹 | <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>←</kbd> / <kbd>→</kbd> | <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>←</kbd> / <kbd>→</kbd> | 焦点在文件树。 | [FileTree.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileTree.vue#L364) |
| 打开文件或展开、折叠文件夹 | <kbd>↵</kbd> | <kbd>Enter</kbd> | 焦点在文件树行；触屏多选模式中改为切换选择。 | [FileTree.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileTree.vue#L364) |
| 切换文件树条目的选择 | <kbd>⌘␣</kbd> | <kbd>Ctrl+Space</kbd> | 焦点在可选条目；触屏多选模式也可只按空格。Mac 可能由 Spotlight 或输入法拦截。 | [FileTree.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileTree.vue#L364) |
| 清除文件树选择 | <kbd>⎋</kbd> | <kbd>Esc</kbd> | 焦点在文件树且有选择。 | [FileTree.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileTree.vue#L364) |
| 打开移动对话框 | — | <kbd>Alt+M</kbd> | 焦点在文件树；有多选则批量移动。依赖键盘产生 M。 | [FileTree.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileTree.vue#L364) |
| 隐藏或取消隐藏文件树项目 | <kbd>H</kbd> | <kbd>H</kbd> | 悬停在 Note 文件树的普通项目上；不在输入、编辑或弹窗中触发。 | [FileTree.vue: `onVisibilityShortcut`](../../src/components/vault/FileTree.vue) |
| 重命名文件树条目 | <kbd>F2</kbd> | <kbd>F2</kbd> | 焦点在文件树行；部分键盘需要 Fn。 | [FileTree.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileTree.vue#L364) |
| 删除文件树条目 | <kbd>⌦</kbd> | <kbd>Delete</kbd> | 焦点在文件树行；支持多选。使用向前删除键。 | [FileTree.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileTree.vue#L364) |
| 切换代码组标签页 | <kbd>←</kbd> / <kbd>→</kbd> / <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>Home</kbd> / <kbd>End</kbd> | 同左 | 焦点在阅读器代码组标签上；方向键切换相邻标签，Home 或 End 跳到首尾。 | [useCodeGroupMount.ts: `handleKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/composables/useCodeGroupMount.ts#L103) |
| 保存文档属性 | <kbd>⌘↵</kbd> | <kbd>Ctrl+Enter</kbd> | 在可编辑的属性表单内。 | [DocumentMetadataForm.vue: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/DocumentMetadataForm.vue#L813) |
| 创建版本 | <kbd>⌘↵</kbd> | <kbd>Ctrl+Enter</kbd> | 焦点在版本说明框，且版本已可提交。 | [HistoryChangesPanel.vue: `onMessageKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/HistoryChangesPanel.vue#L84) |
| 在历史条目间移动焦点 | <kbd>↑</kbd> / <kbd>↓</kbd> | <kbd>↑</kbd> / <kbd>↓</kbd> | 焦点在全局版本或文件历史列表；Enter 可激活当前条目。 | [HistoryPanel.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/HistoryPanel.vue#L204)<br>[RightRailHistory.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/RightRailHistory.vue#L47)<br>[FileHistoryTimeline.vue: `onTreeKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/FileHistoryTimeline.vue#L54) |
| 切换编辑器专注宽度 | <kbd>⌘K → F</kbd> | <kbd>Ctrl+K → F</kbd> | Monaco 编辑器内，1 秒内按第二键；F 不加修饰键。 | [EditorPane.vue: `onFocusWidthChordKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L917) |
| 进入或退出禅模式 | <kbd>⌘K → Z</kbd> | <kbd>Ctrl+K → Z</kbd> | 打开普通文档，第二键不加修饰键；弹窗、菜单及编辑器候选提示会阻止触发。 | [zenModeChord.ts: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/zenModeChord.ts#L29)<br>[VaultView.vue: `zenModeChord`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/VaultView.vue#L2037)<br>[EditorPane.vue: `nuvyn.toggle-zen-mode`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L963) |
| 退出禅模式 | <kbd>⎋</kbd> | <kbd>Esc</kbd> | 已在禅模式中；先关闭占用焦点的弹层。 | [zenModeChord.ts: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/zenModeChord.ts#L29)<br>[EditorPane.vue: `nuvyn.exit-zen-mode`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/EditorPane.vue#L981) |
| 发送 Note AI 消息 | <kbd>↵</kbd> | <kbd>Enter</kbd> | Note AI 输入框内；Shift+Enter 保留换行，输入法组合期间不发送。 | [AiComposer.vue: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/vault/AiComposer.vue#L107) |

## Diary

| 操作 | macOS | Windows / Linux | 条件 | 源码 |
| --- | --- | --- | --- | --- |
| 打开 Diary 分析导出 | <kbd>E</kbd> | <kbd>E</kbd> | Diary 已解锁。鼠标悬停顶部当前日程工作区入口，焦点不在文本框或弹层。 | [NavBar.vue: `onAnalysisExportKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/NavBar.vue#L238)<br>[App.vue: `canExportDiary`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/App.vue#L191) |
| 拆开当前日记条目 | <kbd>↵</kbd> | <kbd>Enter</kbd> | 日记编辑框内，在光标处插入新条目。 | [DiaryBulletEditor.vue: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/diary/DiaryBulletEditor.vue#L117) |
| 删除空日记条目 | <kbd>⌫</kbd> | <kbd>Backspace</kbd> | 当前条目为空且还有其他条目；不会删除唯一条目。 | [DiaryBulletEditor.vue: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/diary/DiaryBulletEditor.vue#L117) |
| 移动心情选择焦点 | <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>←</kbd> / <kbd>→</kbd> | <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>←</kbd> / <kbd>→</kbd> | 心情选择器的选项上。 | [DiaryMoodPicker.vue: `onRadioKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/diary/DiaryMoodPicker.vue#L111) |

## Ledger

| 操作 | macOS | Windows / Linux | 条件 | 源码 |
| --- | --- | --- | --- | --- |
| 导出 Ledger 分析数据 | <kbd>E</kbd> | <kbd>E</kbd> | 鼠标悬停顶部当前账本工作区入口；焦点不在文本框或弹层。 | [NavBar.vue: `onAnalysisExportKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/NavBar.vue#L238)<br>[App.vue: `ledgerAnalysisExportCommand`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/App.vue#L66) |
| 进入或退出禅模式 | <kbd>⌘K → Z</kbd> | <kbd>Ctrl+K → Z</kbd> | Ledger 页面，无弹窗；在 1 秒内按 Z，不加修饰键。 | [App.vue: `ledgerZenChord`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/App.vue#L252)<br>[zenModeChord.ts: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/zenModeChord.ts#L29) |
| 退出禅模式 | <kbd>⎋</kbd> | <kbd>Esc</kbd> | 已在 Ledger 禅模式中。 | [App.vue: `ledgerZenChord`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/App.vue#L252)<br>[zenModeChord.ts: `onKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/zenModeChord.ts#L29) |
| 计算金额表达式 | <kbd>↵</kbd> | <kbd>Enter</kbd> | 在含加减表达式的金额框内；结果须为正，不提交交易。余额调整不适用。 | [LedgerTransactionFormFields.vue: `onAmountKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/ledger/LedgerTransactionFormFields.vue#L152) |
| 切换交易类型 | <kbd>←</kbd> / <kbd>→</kbd> / <kbd>Home</kbd> / <kbd>End</kbd> | <kbd>←</kbd> / <kbd>→</kbd> / <kbd>Home</kbd> / <kbd>End</kbd> | 焦点在交易表单的类型选项上；可切换相邻类型或跳到首尾。 | [LedgerTransactionSheet.vue: `onTypeTabKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/ledger/LedgerTransactionSheet.vue#L254) |
| 打开交易详情 | <kbd>↵</kbd> / <kbd>␣</kbd> | <kbd>Enter</kbd> / <kbd>Space</kbd> | 焦点在流水或概览的交易行。 | [LedgerTransactionsView.vue: `transactionRowProps`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/LedgerTransactionsView.vue#L663)<br>[LedgerDashboard.vue: `recentTransactionRowProps`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/components/ledger/LedgerDashboard.vue#L345) |
| 打开交易操作菜单 | <kbd>⇧F10</kbd> | <kbd>Shift+F10</kbd> / <kbd>Menu</kbd> | 焦点在流水行；菜单键须由键盘提供。 | [LedgerTransactionsView.vue: `transactionRowProps`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/LedgerTransactionsView.vue#L663) |

## Board

| 操作 | macOS | Windows / Linux | 条件 | 源码 |
| --- | --- | --- | --- | --- |
| 返回白板列表 | <kbd>G → B</kbd> | <kbd>G → B</kbd> | 在已加载的白板编辑器内，700 毫秒内依次按下；输入文字、重命名或打开面板时不触发。 | [BoardEditorView.vue: `handleGoShortcut`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/BoardEditorView.vue#L1213) |
| 确认白板或文件夹名称 | <kbd>↵</kbd> | <kbd>Enter</kbd> | 白板主页的重命名或文件夹名称输入框。输入法组合期间不提交。 | [BoardHomeView.vue: `onRenameKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/BoardHomeView.vue#L455)<br>[BoardHomeView.vue: `onFolderKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/BoardHomeView.vue#L527) |
| 取消白板名称操作 | <kbd>⎋</kbd> | <kbd>Esc</kbd> | 白板主页的重命名或文件夹名称输入框。 | [BoardHomeView.vue: `onRenameKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/BoardHomeView.vue#L455)<br>[BoardHomeView.vue: `onFolderKeydown`](https://github.com/tangxiangxiang/nuvyn/blob/f9ff17cc4570973ade305aca8c6679143d67ba3c/src/views/BoardHomeView.vue#L527) |

## 审计边界

- 未收录通用 Tab 焦点约束、常规弹层 Esc、原生按钮的 Enter/Space、操作系统或浏览器快捷键，以及 Monaco/Excalidraw 的原生默认键。列表中出现的 Enter/Space 等仅用于 Nuvyn 自定义行为。
- Ledger 顶部 AI 已改为记账，原 Finance Agent 的命令、历史快捷操作不属于当前可用入口。未将 Note 的工作区级键位推断到 Diary、Ledger 或 Board。
- Note 的移动使用字符判断：Mac 默认 Option 可能生成其他字符，故不将 Alt+M 自动转换为 Mac 绑定。Menu 指实际键盘菜单键，不将其假定为 Mac 物理按键。
- Board 的 `reactIsland.ts#onKeyDown` 对 Excalidraw 原生平移与缩放只追踪视口状态，不在本列表冒充 Nuvyn 键位。Markdown 链接插入是编辑器菜单动作，未注册 Ctrl/⌘+K；Ctrl/⌘+K 在 Note 和 Ledger 用于已列出的序列。
- 快捷键列表和平常使用的搜索、视图切换、文件面板提示共用显示键位常量。本次不改注册、操作系统或浏览器行为。
