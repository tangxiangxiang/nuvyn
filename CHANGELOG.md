# Changelog

All notable changes to Nuvyn are documented in this file. Entries dated before
the Nuvyn brand baseline may refer to Nuvyn as the historical product name.

## Unreleased

- Added an internal offline instance snapshot, encrypted package export, and read-only validation tool.

- Online instance migration discovers a private workspace by default in local development and standard Docker Compose, with an optional advanced override.
- Added read-only cross-store Data Integrity inspection and migration preflight, plus explicitly confirmed partial package export and isolated staging. Legacy instances can establish pairing from trusted evidence or explicit Owner enrollment. Added scoped recovery and archival removal, unregistered image navigation, verified archive downloads and offline pre-enrollment extraction. Schema 68 reconciles the known historical Ledger icon default.
- Made Board asset deletion retryable through a durable cleanup journal so failed binary cleanup does not discard the only recovery state.

## Nuvyn v0.1.0-alpha.23 — 2026-12-09

Changes since `v0.1.0-alpha.22`.

### Added

#### Note

- Added hidden Notes and folders, inline Markdown badges, visual table editing, sequential reading, and a live outline in the Markdown editor.

#### Ledger

- Added AI-assisted natural-language transaction drafts and voice input using MiniMax ASR.

#### Settings

- Added a searchable keyboard-shortcut reference with Windows/macOS key formatting and notes for conditional shortcuts.

### Changed

#### Note

- Refined focus layout, reading position, editor status, table alignment, and version-history presentation.
- Reader and editor now share the same H2–H4 outline rules; the document H1 is consistently excluded.

#### Ledger

- Unified AI bookkeeping with the existing transaction-entry semantics, including repayment, withdrawal fee/time, payment-channel, and account matching.
- Standardized asset overview colors and rounded the exposed ends of stacked cashflow bars.
- The existing Finance Agent is frozen while its implementation and historical data are retained.

#### Architecture and maintenance

- Shared Ledger amount-expression evaluation between browser and server.
- Resolved NE-01 by using the same visible H2–H4 outline rule in reading and editing modes.

### Migration

- SQLite schema advances from v65 to v66 through `server/migrations/0066_note_visibility.sql`. The additive migration creates tables for hidden Note and folder visibility preferences; it does not rewrite or delete existing Notes, Ledger transactions, or other workspace data.
- Before upgrading, stop Nuvyn and make a consistent backup of Content/Vault, the complete SQLite data volume including WAL/SHM files, attachments and Board assets, and matching key material and deployment configuration. After migration, changing only the image tag is not a safe rollback; restore the complete matching pre-upgrade backup before returning to Alpha.22.

### Known limitations

- Voice bookkeeping has not completed real-device and real-browser acceptance. Automated coverage uses mocks and is not device acceptance.
- The frozen Finance Agent implementation and its historical data remain; AI bookkeeping personalization Memory is not yet connected.
- NE-02 through NE-05 remain non-blocking maintenance and observation items.

## Nuvyn v0.1.0-alpha.22 — 2026-12-08

Changes since `v0.1.0-alpha.21`.

### Changed

#### Architecture

- Established a shared Markdown foundation for browser and server consumers, eliminating server runtime dependencies on frontend source modules.
- Separated Note import journal reads from transaction coordination, removing the Note transaction circular dependency.
- Removed manual frontend source copying from the production Docker runtime.
- Consolidated Markdown widget mounting, Board collection snapshot management, and verified directory synchronization while preserving their domain-specific behavior.

#### Maintainability

- Separated independent Vault tablet and speech behavior, Ledger account history and chart lifecycles, and Board file export responsibilities without changing their existing workflows.
- Removed unused dependencies and obsolete internal entry points while retaining the current Move to Archive workflow.
- Documented dependency boundaries, async ownership, and durability practices. See the [architecture reassessment](docs/archive/closures/entropy-reduction-final-closure.md).

### Fixed

#### Note

- Accepted valid SVG numeric syntax while retaining SVG safety validation and Bundle integrity checks.
- Improved Markdown Bundle and Folder Bundle import diagnostics.

#### Ledger

- Prevented stale account balance trend responses from replacing newer account or date-range results.

#### Board

- Preserved the original Board title for asynchronous PNG and SVG exports when switching or renaming Boards during rendering.
- Invalidated Material snapshots when authentication sessions end and prevented stale operations or confirmations from affecting the next session.

### Migration

- SQLite schema remains at v65. No new database migration or manual Vault conversion is required when upgrading from Alpha.21. Existing Bundle formats, import journals, and persisted data remain compatible.
- Stop Nuvyn and make a consistent backup of the complete Vault, persistent data volume, matching keys, and deployment configuration before upgrading. See the [Docker upgrade and rollback guide](docs/deployment/docker-release.md#upgrade).

## Nuvyn v0.1.0-alpha.21 — 2026-12-05

Changes since `v0.1.0-alpha.20`.

### Added

#### Note

- Added a searchable Markdown syntax guide with rendered examples and documentation for the current parser and slash-command registry.
- Added Knowledge Integrity checks for saved Notes, including reference verification and source navigation.
- Added cross-directory Note moves, file-tree multi-selection, and batch move and delete with impact previews.
- Added single-file and batch Markdown import, plus portable Markdown Bundle and full project Folder Bundle import and export with dependency validation and recoverable publication.

#### Ledger

- Added in-place loading of older account transactions while preserving each transaction's recorded post-transaction balance.

### Changed

#### Note

- Grouped slash commands into a searchable entry and refined the guide's examples, navigation and narrow-screen layout.

#### Ledger

- Refined read-only amount formatting, financial semantic colors, theme transitions and account detail presentation.

#### Diary

- Refined the shared Diary and Finance Calendar layout across desktop, tablet and mobile viewports.

#### Board

- Refined the responsive gallery, loading and empty states, and editor presentation.

### Fixed

#### Note

- Hardened Markdown and Folder Bundle validation, reference preservation, import recovery and crash-safe rollback for empty and resource-only projects.
- Kept the Tab key within Markdown snippet placeholders while editing.

#### Board

- Persisted user-triggered native viewport commands while retaining search positioning and cross-device viewport adaptation.

#### General

- Automatically dismissed the session-expired notice after it had been displayed.

### Migration

- SQLite schema advances from v61 to v65 through migrations `0062_ai_profile_reasoning_effort.sql` to `0065_note_bundle_origin.sql`. These migrations add AI profile reasoning configuration, durable Note batch and import recovery records, import receipts, and a nullable Note Bundle origin field. Existing Notes, attachments, Ledger transactions, balances, Diary data, Board assets and history are retained.
- **Backup recommended:** Before upgrading production, stop Nuvyn and make a consistent backup of the complete Content/Vault directory and `nuvyn-data` volume, including hidden files, Vault `.git` history, SQLite WAL/SHM files, Diary attachments, Board assets, and matching master-key material and deployment configuration. After the database advances to v65, switching only to the Alpha.20 image is not a safe rollback. Restore the complete matching pre-upgrade backup before starting Alpha.20.

## Nuvyn v0.1.0-alpha.20 — 2026-12-02

Changes since `v0.1.0-alpha.19`.

### Added

#### Board

- Added native `.excalidraw` import and export, preserving supported drawing elements, scene data and embedded images.
- Added global-search navigation that opens the matching Board and reveals the corresponding drawing element.
- Added responsive viewport restoration across phone, tablet and desktop sizes.

#### Diary

- Added date-scoped JSON analysis export for Diary, Events and Todo.
- Excluded annual recurring Events and records beyond the selected date range. Exports omit attachment files; recurring Todo exports include saved occurrence outcomes without expanding future occurrences.
- Added Standard and Protected access modes. New Diaries use Standard Mode; existing password-protected Diaries remain in Protected Mode.

#### General Settings

- Added a configurable default Workspace for Note, Diary, Ledger or Board. The preference is stored per user and browser; explicit internal destinations continue to take precedence.

#### Appearance

- Added Ink (玄水) as the default brand theme and Violet (紫韵) as the retained purple-blue theme. Both support Light, Dark and System display modes.
- Added the Water Seal (润木之印) logo with a fixed vermilion star, and regenerated the browser icons and PWA installation icons.
- Applied shared appearance tokens to Naive UI, Monaco and Excalidraw interface chrome while preserving drawing, syntax and Ledger financial-semantic colors.

### Changed

- Removed the AI entry points from Diary and Board. Note AI, Note text-to-speech and Ledger Finance AI remain available.
- Unified the outer layout, spacing and scrolling behavior of the Ledger and Diary calendars.
- Settings now opens on General by default.

### Fixed

- Fixed Board scene-version V1/V2 compatibility and related regressions.
- Fixed Finance Calendar's full visible date range, subunit-only amount labels and zero-value tooltips.
- Fixed Diary calendar focus restoration and stale visual highlighting, and hardened Diary key management and access-policy transitions.
- Revoked remembered Diary access across devices on policy changes and rejected stale authorization requests after session or generation changes.
- Fixed default-Workspace routing and authentication redirects.
- Validated the shared Master Key before AI credential writes so a missing or mismatched key cannot replace the key used by a Standard Mode Diary.
- Decoupled Markdown visual fixtures from the product logo and added explicit Ink/Violet Light/Dark baselines.
- Fixed intermittent Diary E2E unlock and keyboard-focus timing races.

### Migration

- SQLite advances from v60 to v61 through `0061_diary_access_modes.sql`. The migration rebuilds the Diary access configuration with mutually exclusive password-wrapped and server-master-key-wrapped DEK formats. Existing protected installations retain their password envelope; new Diaries use Standard Mode. Diary records and attachment ciphertext are not rewritten.
- Both modes retain encryption at rest. Changing modes rewraps the existing DEK rather than re-encrypting Diary data. Standard Mode relies on the persistent Nuvyn master key, which also protects AI credentials, and on the authenticated Nuvyn session; it does not provide the additional password barrier of Protected Mode. Disabling Protected Mode requires re-verifying the Diary password.
- **Before upgrading production, stop Nuvyn and make a consistent backup of the complete Content/Vault directory and `nuvyn-data` volume, including the Vault `.git` history and hidden state, SQLite WAL/SHM files, Diary and other persisted attachments, and the matching master-key material and deployment configuration.** Rollback to Alpha.19 requires restoring that matching full backup before starting the older image; changing only the image is not a safe downgrade.

## Nuvyn v0.1.0-alpha.19 — 2026-11-30

Changes since `v0.1.0-alpha.18`.

### Added

#### Ledger Finance Calendar

- Added a dedicated financial month calendar with daily inflow and outflow markers. Outflow includes expenses and repayment principal, using the existing Ledger projections and statistics rules for negative interest and transactions excluded from statistics.
- Added adaptive amount labels: rounded integers when they fit, followed by K/M/B compact values as space requires. Exact income, expense and repayment totals remain available in the daily detail dialog.
- Added daily income, expense, repayment and transaction details. Calendar rows reuse the existing transaction detail, edit, delete and repeat-entry flows.

#### Shared Calendar

- Extracted the month-grid presentation into a shared calendar component used by Diary and Ledger. Workspace data and business state remain independent; Diary, Events and Todo retain their existing calendar behavior and visual language.

#### AI Finance

- Expanded the Ledger Finance Agent with transaction search, financial detail, cashflow, spending, repayment, trend and wealth queries, using snapshot-consistent facts and bounded incremental context.
- Added model-aware context and output budgets. AI Profiles can override the context window and maximum output token limits; blank values use automatic model capabilities or the documented fallback.
- Added maximize and restore controls to the global AI panel.

### Changed

- Kept the Finance Calendar focused on daily visualization by removing its monthly summary block and persistent date-selection highlight.
- Refined daily amount fitting across narrow calendar cells while retaining the left-inflow/right-outflow layout and Ledger semantic colors.

### Fixed

- Preserved Finance Calendar transaction-detail and quick-entry handoffs, including closing and returning to the selected day without leaving stale detail state mounted.
- Improved calendar and AI regression coverage, and aligned migration test fixtures with the current schema.

### Migration

- SQLite schema advances from v59 to v60 through `0060_ai_profile_model_capabilities.sql`. It adds nullable `context_window_tokens` and `max_output_tokens` columns to `ai_profiles`, with range checks. Existing data is retained; Ledger transaction rows are not rewritten. The migration and schema-version update run transactionally.
- **Before upgrading production, stop Nuvyn and make a consistent backup of the complete Content directory and `nuvyn-data` volume, including SQLite WAL/SHM files, attachments and matching key material.** After the schema advances to v60, do not treat switching only to the Alpha.18 image as a safe rollback. Restore the matching pre-upgrade database, Content and key backup before starting Alpha.18.

## Nuvyn v0.1.0-alpha.18 — 2026-11-30

Changes since `v0.1.0-alpha.17`.

### Added

#### Ledger Wealth Analysis

- Added historical monthly asset, liability and net-worth trends. The projection respects account opening dates and distinguishes months before any account existed from months with a real zero balance.

#### Ledger Quick Entry

- Added a repeat-entry action that opens a new transaction prefilled from an existing income, expense, transfer, repayment or withdrawal. The new transaction has an independent identity and preserves the source transaction's interest, rebate and fee semantics.

#### Ledger Transaction Recovery

- Added a transaction recycle bin with restore, permanent deletion and a one-confirmation clear action. Grouped transactions are recovered and permanently deleted atomically.
- Added automatic permanent deletion after 30 days. The service checks on startup and every 24 hours; historical soft-deleted records use their original deletion time. Records blocked by safety rules, including balance adjustments, remain protected.

#### Diary Life Periods

- Added ongoing life-period events with a required start date and optional end date. Their duration updates dynamically in the selected-day event list, while the calendar marks only the start and end dates. Events now focus on birthdays, anniversaries, life moments and life periods.

### Changed

- Unified Ledger transaction amount presentation, card headings, dialog styling and hidden-scrollbar behavior across Dashboard, Transactions, Accounts, account details and Settings.
- Refined transaction date filters and sorting controls. Date filters retain manual editing, one-sided ranges and full `yyyy-MM-dd` display without a custom clear icon.
- Simplified Diary event creation and editing around the four life-event types; removed ordinary schedules and Events-specific attachments.

### Fixed

- Aligned grouped transaction search, amount sorting, list rows and summaries, including positive and negative repayment interest and withdrawal fees.
- Hardened Ledger writes with checked integer arithmetic and atomic rollback when grouped amounts or affected account balances cannot be represented safely.
- Kept transaction query summaries and analysis exports consistent with the same financial facts and read snapshot.
- Corrected historical opening-date boundaries and no-account versus zero-balance handling in wealth trends.
- Prevented retries of permanently deleted transactions from recreating them, and retained account-history protections until soft-deleted history is safely removed.
- Improved Ledger responsive layouts and regression coverage across desktop, tablet and phone sizes.

### Migration

- SQLite schema advances from v56 to v59 through migrations `0057`–`0059`. Migration 0057 allows life-period events to have no end date. Migration 0058 removes the Events-only attachment store and aborts if attachment records still exist; a database already at v57 with such records must export and clean them using the v57 application before retrying. Migration 0059 adds Ledger deletion-batch metadata and supporting indexes without rewriting active transaction rows.
- Deleted transactions are retained for 30 days. On the first Alpha.18 startup, historical soft-deleted rows whose original `deleted_at` is at least 30 days old and pass the recovery safety checks may be physically deleted; the same cleanup then runs every 24 hours. Permanently deleted transactions cannot be restored.
- **Before upgrading production, stop Nuvyn and make a consistent backup of the complete Content directory and `nuvyn-data` volume, including SQLite WAL/SHM files, attachments and the matching key material.** An image-only downgrade is not a safe rollback after migration or automatic cleanup; restore the matching pre-upgrade data and Content backup before starting the previous image.

## Nuvyn v0.1.0-alpha.17 — 2026-11-28

Changes since `v0.1.0-alpha.16`.

### Added

#### Global AI Assistant

- Added a shared AI assistant panel with workspace-aware entry points, model selection, conversation history and quick prompts. Note has the general assistant and Ledger has its dedicated Finance assistant; Diary and Board show a Coming Soon state without chat controls.

#### AI Finance

- Added a dedicated Ledger Finance conversation with multi-turn, tool-assisted analysis of Ledger data. The assistant reads an initial snapshot and then uses revision-based incremental reads as Ledger data changes.
- Added owner-scoped Finance Memory with user and agent entries, management controls and tombstones that prevent forgotten entries from being silently restored from stale context.
- Added built-in Finance Skills and owner-scoped custom skill management. The agent can maintain custom skills, with revision checks protecting concurrent edits and deletes.
- Added `/clear`, `/memory` and `/skills` Finance commands, plus automatic context budgeting and conversation compaction.

#### Diary Calendar

- Added a shared calendar with Diary, Events and Todo views, Gregorian and lunar dates, and a consistent date grid.
- Added a centered lunar details modal showing the year, month and day pillars, all twelve two-hour periods, and a highlight for the current period. The displayed hour pillars follow the Wu Shu Dun rule; the highlight updates across hour changes and midnight.

### Changed

- Refined calendar grid borders, spacing, date selection and lunar date presentation across Diary, Events and Todo. Lunar details now open in a centered modal rather than a hover tooltip or anchored popover.
- Unified the global AI panel presentation and improved Markdown rendering, session selection and workspace-specific model preferences.
- Finance conversation compaction now runs automatically in the background without blocking the next request. The manual `/compact` command is not available.
- Unified the Ledger module label and refined Ledger onboarding, workspace navigation and responsive interactions across desktop, tablet and phone layouts.

### Fixed

- Closed gaps in Finance conversation context and Ledger data refresh, including revision tracking for account, category, transaction, settings and statistics-exclusion changes.
- Hardened Finance compaction against concurrent requests, failures, retries and stale background writes; context history remains bounded by the configured budget.
- Added revision-aware Memory and custom Skill writes to reject stale updates, and tombstones to preserve explicit deletions across older conversation context.
- Isolated lunar-date actions from calendar date selection and business dialogs; improved modal focus, Escape and outside-click behavior.
- Updated Diary Search browser assertions to check the selected calendar cell and its date action after the calendar interaction structure changed.
- Improved Ledger Finance and onboarding regression coverage, including responsive and clean-onboarding scenarios.

### Migration

- SQLite schema advances from v52 to v56 through migrations `0053_ledger_ai_revision.sql` to `0056_ai_finance_custom_skills.sql`. Migration 0053 adds a bounded Ledger change-revision journal and triggers; 0054 adds Finance Memory and deletion-tombstone tables with an owner index; 0055 adds a revision column to Finance Memory (defaulting to 1); and 0056 adds custom Finance Skills and skill tombstones with an owner index. Existing Ledger transaction rows are not rewritten. There is no new AI session migration; Finance conversations use the existing session/message schema. Each migration and its `schema_version` update run in one SQLite transaction.
- **Before upgrading production, stop Nuvyn and make a consistent backup of the complete Content directory and `nuvyn-data` volume, including SQLite WAL/SHM files and attachments. Preserve the matching configuration and key material.** An image-only downgrade is not a safe rollback after the schema has advanced; restore the matching pre-upgrade database, Content and keys before starting the previous image.

### Known Limitations

- Finance analysis quality depends on the configured model. This release does not claim verification against every real AI provider.
- Automatic compaction and context budgeting do not guarantee complete retention of unlimited conversation history.
- AI for Diary and Board remains Coming Soon. This release does not add proactive financial analysis or scheduled AI tasks.

## Nuvyn v0.1.0-alpha.16 — 2026-11-21

Changes since `v0.1.0-alpha.15`.

### Added

- Added Ledger account and category selection dialogs, with account balances in the account list.
- Added `+` and `-` amount expressions to Ledger transaction entry. Valid expressions are evaluated in integer minor units and saved as the resulting amount; the calculation preview stays beside the amount label.
- Added repayment rebates. A negative repayment interest/discount is stored as a positive linked income companion and interpreted as a negative expense adjustment, so repayment principal, actual account debit and expense statistics reconcile.

### Changed

- Refined Ledger date/time controls and transaction form sizing across expense, income, transfer and repayment flows.
- Simplified Workspace switching on phones and tablets while keeping direct workspace navigation on desktop. Refined Note tablet drawers and the more-actions menu.

### Fixed

- Diary now derives its day boundary from a validated browser IANA timezone and server time, consistently across day policy, day reads/writes, attachments and date-based search. Clients without a timezone use UTC as a container-independent compatibility default.
- Prevented touch dismissal of Diary dialogs from opening a background calendar date, while retaining unsaved-change confirmation.
- Corrected Ledger repayment projections, grouped transaction filtering, account balances and statistics for linked rebate adjustments. Added coverage for the v51-to-v52 migration and responsive transaction controls.
- Improved Note and Ledger responsive interactions, including tablet drawer dismissal and mobile amount-expression editing.

### Migration

- SQLite schema advances from v51 to v52. Migration `0052_ledger_repayment_rebate_groups.sql` replaces Ledger group-validation triggers to permit an income companion only when it belongs to an active repayment group. It does not rewrite historical transactions or add tables or columns; the migration runner applies each version transactionally.
- **Alpha.16 includes a Ledger database migration. Back up the complete Content directory and the complete `nuvyn-data` volume, including SQLite WAL/SHM, attachments and matching key material, before upgrading production.** Alpha.15 does not understand the linked rebate semantics, so do not treat switching only to the older image as a safe rollback after creating rebate records; restore the matching pre-upgrade backup if rollback is needed.

## Nuvyn v0.1.0-alpha.15 — 2026-11-19

Changes since `v0.1.0-alpha.14`.

### Diary — Calendar & Life

- Rebuilt Diary around a shared calendar with Diary and Events views. Added birthdays, anniversaries, life moments and important schedules, including date-range schedules, yearly recurrence, Gregorian and lunar birthdays, age calculation and next-occurrence countdowns.
- Added Gregorian/lunar date entry for birthdays and anniversaries, including leap-month handling and lunar month-length rules. Existing encrypted day payloads using the older single-description shape remain readable.
- Extended the existing global search to Diary entries, Events and Todos while Diary is unlocked. Results locate the matching date and record in the calendar; the search does not add a plaintext index.
- The selected-day dialog now shows Todos and important Events as independent groups, each with its own empty state.

### Diary — Todo

- Added encrypted, owner-scoped Todo creation, editing, completion, reopening, deletion and calendar range queries. Ordinary Todos require a due date; an in-Diary repair prompt keeps historical undated records available for user repair or deletion.
- Added optional start dates/times, due times and notes, plus recurring task series with per-occurrence completion and skip state.
- Unified deadline and completion-time evaluation for overdue tasks, including overdue completion duration, and added calendar status markers and reminders.

### Diary — UI & Experience

- Added Ledger-inspired glass surfaces for Diary dialogs, a shared Event form, a dedicated Gregorian date picker and Fluent Emoji event markers. Refined the daily list, event and Todo forms, and date-picker quick-jump presentation.
- Adapted Diary calendars, dialogs and forms for desktop, tablet and phone, with light and dark theme support.

### Reliability & Compatibility

- Added Diary life, task, attachment and search coverage across unit, API and browser E2E suites, and stabilized affected application CI flows.
- Added SQLite migrations `0040`–`0051`, advancing the schema from v39 (alpha.14) to v51. They create the database-backed Diary day/event tables with encrypted private fields, encrypted attachment metadata and Todo storage, then add recurring task and occurrence state. Migration `0043` retires the prior Diary Plan and migration-state tables; the migration-state tables contain provenance and consent records, not Diary bodies. Migration `0051` removes the temporary task-to-event link table. Migrations run transactionally per version and roll back the current version if a SQL migration fails.
- The migration SQL does not rewrite files in the Content mount. Existing managed Diary Markdown remains there, but is not automatically imported into the new calendar-backed Diary. Before upgrading, stop the service and back up the complete Content directory together with the complete `nuvyn-data` volume, including SQLite WAL/SHM, `diary-attachments/`, hidden files and matching key material. Alpha.14 cannot read the new Diary database model, so image-only rollback is not a safe recovery plan. NAS deployment remains a separate manual operation.

## Nuvyn v0.1.0-alpha.14 — 2026-11-06

Changes since `v0.1.0-alpha.13`.

### Note — Smart Speech

- Added MiniMax Speech 2.8 Turbo read-aloud for selected text and whole Notes, including unsaved edits. Long Notes play in segments with next-segment preloading. The player supports pause, resume, stop, segment navigation, and playback speed. Playback and outstanding requests are cleaned up when leaving the current Note.
- Added phone read-aloud entry points for the whole Note and for selections in Monaco and the reader. The compact player adapts to narrow and landscape viewports and offers a manual playback action when the browser blocks autoplay.

### Speech Cache, Pronunciation & Voices

- Reuse MP3 audio across sessions when text and synthesis parameters match. The persistent cache is isolated by user, capped at 512 MiB per user, and can be cleared from AI Settings. Duplicate requests for the same audio share a synthesis job.
- Add custom readings for polyphonic words, names, and places. The dictionary prefers longer matching phrases, asks for confirmation before deleting an entry, and offers an explicit reset if stored dictionary data is damaged. Changes to matching rules affect only the relevant audio cache entries.
- Choose from six MiniMax voices. Each reading task keeps its starting voice for every segment and each voice has separate cache entries. The default remains `audiobook_male_1`.

### Workspace & Reliability

- Added touch pull-to-refresh in Diary, Ledger, and Board, and kept the Note status bar aligned while pulling on phones and tablets. Board galleries no longer overflow when short and can still scroll with the scrollbar hidden.
- Expanded the Diary mood picker to 76 bundled Microsoft Fluent Emoji moods with Common and All views. Improved remembered unlock and calendar restoration, date-title swipe reliability, and workspace routing for Note and Diary Wiki Links. Note link suggestions exclude Diary entries.
- Refined Markdown code and code-group copy controls for hover and touch, removed duplicate language labels in code groups, and cleaned up PDF code frames. Expanded CI coverage for phone playback, navigation, and touch behavior, and updated the Monaco unit-test mock to cover selection events.

### Migration & Deployment

- SQLite schema v39, the AI Profile schema, Vault document formats, and production Compose are unchanged. No new environment variables or irreversible migrations are required. Speech profile selection, consent, voice, and pronunciation settings use the existing SQLite settings store.
- Read-aloud requires a configured MiniMax subscription profile and explicit consent before selected text or Note content is sent to MiniMax. The server uses the existing encrypted credential store. MP3s are stored under `cache/tts` in the existing persistent data volume (`/app/data` in the production container).
- Before upgrading NAS, make a consistent backup of SQLite (including WAL/SHM), the complete Vault (including hidden files and `.git`), and the matching AI master key. A rollback to alpha.13 has no schema migration to undo. Retain the backup in case data restoration is needed.

## Nuvyn v0.1.0-alpha.13 — 2026-11-03

Changes since `v0.1.0-alpha.12`.

### Note Mobile

- Opened Note and Board navigation on phones. Phone Note reuses the compact tablet single-document layout, drawers and touch-editing controls, while retaining the existing Monaco editor, document state, save, draft recovery and tracked image insertion paths.
- Retain the last opened tablet Note when leaving for another workspace. Added tablet Note/Diary pull-to-refresh with visible content displacement, without replacing the editor or discarding unsaved content.

### Diary

- Swipe horizontally on the phone's date title to visit existing Diary entries. Missing dates are not created by a swipe; unsaved-change protections and Diary's single-document policy remain in place.

### Diary Security

- Added an optional, unchecked-by-default seven-day device-unlock memory. Its opaque cookie is HttpOnly and SameSite=Strict, uses Secure on HTTPS, and can restore only an existing process-local Diary authorization belonging to the same valid owner login session.
- Remembered access stores neither the Diary password nor DEK in browser storage and does not extend the login session or decryption authorization. Manual lock, logout and expiry invalidate access; remembered authorization does not survive a server restart, after which the Diary password is required again.

### Ledger

- Compacted phone asset and cashflow summaries, keeping amounts readable within card padding. Improved tablet filter touch access and transaction-table sizing, with category/note columns hidden and date-only display retaining the complete timestamp in its title.
- Refined tablet account-detail actions and information/notes layout. Desktop presentation and financial calculation rules remain unchanged.

### Board

- Refined phone gallery cards, complete thumbnail previews and compact folder rows. Simplified mobile pagination and hid the phone sort selector while retaining desktop controls and existing Board data operations.

### Reliability

- Added and aligned responsive browser coverage for Note editing/navigation/refresh, Diary swipe/access, Ledger table/filter geometry, Board phone pagination and the document-export modal. Made tablet header wrapping assertions depend on available space rather than platform font metrics.
- Preserved the existing PWA manifest, Service Worker and public-static-resource cache policy. Tailscale installation has user-reported validation; Ugreen proxy authentication redirects remain outside this release's code scope.
- Browser automation is not complete real-device acceptance. iPad Safari/Android system keyboards, native clipboard/file pickers, installed-PWA gestures and touch/scroll behavior still require device testing.

### Migration & Deployment

- No new SQLite migration was added; Schema v39 remains unchanged. The production Compose contract, release workflow and prerelease image-tag policy are unchanged.
- Before upgrading, make a consistent backup of SQLite (including WAL/SHM), the complete Vault (including hidden directories and Git history), and the AI master-key file or external master-key configuration. Preserve the matching pre-upgrade backup for rollback; browser-local unsaved drafts are not part of a server backup.
- This release publishes images only. NAS rollout remains a separate manual operation; restarting the server requires Diary password entry even on a previously remembered device.

## Nuvyn v0.1.0-alpha.12 — 2026-11-01

Changes since `v0.1.0-alpha.11`.

### Workspace & Navigation

- Unified Note, Diary and Ledger navigation spacing and responsive sizing. Restored documents are now filtered to the active workspace, preventing a Diary document from appearing when returning from Ledger to Note while preserving Diary's single-document policy and Note Tablet's single-document presentation.
- Added the simplified Ledger Zen presentation, which hides only the global Navbar and keeps Ledger content and financial state visible. It uses `Ctrl/Cmd+K → Z`, supports Escape on desktop, and returns to the regular layout through navigation or refresh on mobile.

### Note & Markdown

- Refined Note Tablet navigation and touch editing, including on-demand Markdown folding controls, heading touch-to-fold behavior, repeated fold/unfold reliability and tablet image insertion. Adjusted Zen Mode and Reader layout and lifecycle handling without changing saved document content.
- Improved Reader and Markdown folding touch interaction and aligned folding styles with the current touch presentation.

### Board

- Changed Board pagination to show 50 boards by default, with page sizes of 25, 50, 100 and 200. Existing sorting, filtering, pagination and last-page deletion behavior are retained.

### Authentication & Configuration

- `NUVYN_PUBLIC_ORIGIN` now accepts up to eight explicit HTTPS origins. Origin validation and CSRF protections remain in place; wildcard origins and cross-origin cookies are not enabled, and the existing authentication model is unchanged.

### PWA

- Preserved the alpha.11 manifest, install icons and Service Worker behavior; this release does not change PWA resources or caching policy. The user has confirmed installation through the Tailscale access path; this does not constitute broad iPad Safari or Android device acceptance. Authentication redirects from the Ugreen proxy remain an external deployment-chain issue and are not addressed with proxy-specific code.

### Migration & Deployment

- No SQLite schema migration was added; Schema v39 remains unchanged. The Docker Compose production contract and release workflow structure are unchanged.
- Before upgrading, make a consistent backup of the SQLite data volume (including WAL/SHM), the complete Vault (including `.git` and hidden `.nuvyn` state), and the AI master-key file or external master-key configuration. NAS deployment remains a separate manual operation.

## Nuvyn v0.1.0-alpha.11 — 2026-10-29

Changes since `v0.1.0-alpha.10`.

### AI Profiles

- Added multiple named AI profiles, including multiple independent profiles for the same Anthropic- or OpenAI-compatible protocol. Each profile has its own API key, Base URL and model, and can be created, edited, tested and deleted.
- Added an explicit global default-profile selection. Editing or creating a profile does not silently change the default.
- Kept API keys encrypted with AES-256-GCM under the existing master-key system. Existing Anthropic and OpenAI settings are imported into profiles while retaining their original settings as recovery data; existing AI sessions remain compatible.

### PWA

- Added installable PWA metadata and Android/iOS home-screen icons generated from the existing Nuvyn logo.
- The Service Worker caches only same-origin, content-hashed public static assets. It does not cache sensitive APIs, Diary or Ledger data, or unsaved edits, and the app does not provide offline writing.
- Real-device installation and mobile acceptance on iPad Safari and Android remain pending.

### Reliability

- Preserved Diary deep links and browser history during initialization, prevented the temporary standard Navbar from flashing before the initial route is ready, and fixed the AI provider menu being obscured by Settings.

### Build

- Restored Debian's official APT sources in Docker builds and changed 146 npm lockfile download URLs from the legacy mirror to the official npm registry. Dependency versions, integrity values, BuildKit cache and npm cache behavior are unchanged.

### Migration & Deployment

- Added SQLite Schema migration `0039_ai_profiles.sql`. On initialization, existing Anthropic/OpenAI settings are imported into the new Profile table; credential encryption continues to use the existing AES-256-GCM master-key system.
- Before upgrading, make a consistent backup of the SQLite data volume (including WAL/SHM), the complete Vault (including `.git` and hidden `.nuvyn` state), and the AI master-key file or external master-key configuration.
- A rollback cannot rely on switching to the previous Docker image alone because it cannot interpret the new AI Profile structure. Restore the consistent pre-upgrade database and Vault backup together with the matching master key before running the older image.

## Nuvyn v0.1.0-alpha.10 — 2026-10-28

Changes since `v0.1.0-alpha.9`.

### Note Editing & Markdown

- Recognize two or more trailing ASCII spaces after Markdown text as a valid hard break, while retaining diagnostics for a single space, whitespace-only lines, tabs and mixed trailing whitespace.
- Added lightweight, bounded syntax hints for Markdown extensions and resource-reference formats without changing source text or resolving resources during editing.
- Extended Slash Commands with Flex, Code Group, Details, Include and code-file snippet templates using Monaco's existing snippet navigation.
- Added Markdown source folding and heading-based Reader section folding, with nested state, TOC/anchor auto-expansion and complete HTML/PDF exports. Refined Reader spacing and folding controls, and isolated folding styles and controller cleanup from author HTML and failed renders.
- Made rendered task checkboxes read-only while retaining editable Markdown source, and expanded the Markdown user guide.

### Note Workspace

- Added temporary Preview and retained Pinned Note tabs. Opening another preview reuses the temporary slot; double-click, explicit Pin and the first real edit retain a document.
- Kept save errors, conflicts, drafts and in-flight requests behind the existing preview-replacement and close protections. Document navigation and delayed editor updates retain their source-document identity.
- Persist only retained documents in the existing Tab Persistence v1 format; temporary previews are not restored as retained tabs merely because they were visited.

### Note Tablet

- Added a responsive Note reading layout for 601–1199px viewports, with single-column content and temporary left/right navigation drawers that preserve desktop layout preferences.
- Replaced the tablet tab strip with a single-document presentation and a collapsed Open documents list for selecting, pinning and closing documents, including Diff and Recovery surfaces.
- Adapted the existing Monaco editor to measured Visual Viewport changes, preserving the editor and Model during layout changes and revealing an obscured focused caret only when the editor shrinks.
- Added Chinese IME synchronization safeguards, early retention of edited previews and source-path-aware updates across document navigation, without introducing a second editor or draft store.
- Added a touch-accessible image button in the existing tablet Note editing navbar, reusing the attachment picker, tracked insertion ranges, upload validation and cross-document fallback.
- Chromium touch simulation and Playwright WebKit regressions cover the tablet flows. Real iPad Safari and Android tablet acceptance is still pending, including system keyboards, Chinese candidate selection, native selection/clipboard, photo/file cancellation, split-screen, external keyboards and Apple Pencil. Browser automation is not real-device verification.

### Reliability

- Restored Diary's existing hidden-but-mounted Tab lifecycle while keeping the Note tablet tab strip unmounted, and aligned Note/Diary navigation, Preview/Pin and image-insertion E2E tests with the current interaction contracts.
- Verified Attachment Manager at desktop, tablet and short phone sizes using settled workspace geometry; opening settings does not add horizontal overflow beyond the existing closed-workspace baseline.
- Increased the per-file AI commit-message diff allowance from 8,000 to 16,000 characters while retaining the total prompt and other resource limits.

### Migration & Deployment

- No new SQLite migration or server-side persistence schema/protocol change was added since `v0.1.0-alpha.9`. Tab Persistence remains v1 and existing v1 records remain readable; the retained-tab behavior is described above.
- Back up the complete Vault, including `.git` and hidden `.nuvyn` state, together with the SQLite data volume at one consistent point before upgrading. Include WAL/SHM files as applicable and preserve any external master key separately.
- The release image is selected by Git Tag; the package version remains `0.0.0`. NAS rollout and real-device acceptance remain manual operations.

## Nuvyn v0.1.0-alpha.9 — 2026-10-19

Changes since `v0.1.0-alpha.8`.

### Document Export

- Added Markdown export for a single ordinary Note, preserving its original Markdown and preferring the current unsaved editor buffer. Markdown remains the editable/source-oriented format and does not bundle referenced assets.
- Added self-contained HTML export for offline reading, with supported local images and fonts embedded and Markdown presentation rendered as static content. PDF remains available for fixed-page printing and layout.
- HTML export does not include other Notes, a full Vault backup, or interactive diagram runtimes. Managed Diary retains its existing PDF-only export; bulk export, ZIP bundles, and Vault backup are not included.

### Note & Markdown

- Refined Markdown quote, Alert, and container presentation, and added quick copying from code-block language labels.
- Improved Flex content pagination in PDF export while keeping the existing Flex authoring syntax.

### Reliability & Security

- Hardened HTML export so supported SVG resources are embedded from the existing sanitizer's normalized bytes, and element-count limits are checked after asynchronous widgets and final DOM construction.
- HTML export fails rather than silently dropping unsupported or unavailable resources. Remote images and some complex diagram resources are not supported; Safari's native system-download behavior still needs manual verification.

### Migration & Deployment

- No database migration or persistent schema change was added since `v0.1.0-alpha.8`.
- HTML is a static, self-contained document, not a complete Vault backup. Back up the Vault and SQLite data volume consistently before upgrading; an image-only rollback is not safe after a database migration.

## Nuvyn v0.1.0-alpha.8 — 2026-10-15

Changes since `v0.1.0-alpha.7`.

### Attachment Manager

- Added Settings → Storage & attachments with a unified catalog, source/type/reference filters, search, statistics, pagination and mobile layouts.
- Added current Note and Board reference tracing, Include/Board-mediated relationships, reference navigation and conservative cleanup-risk preflight. History, browser drafts, unsaved buffers, protected Diary and Board checkpoints are not treated as verified unused sources.
- Added authenticated on-demand previews, image pickers and controlled Note-library uploads. Existing Vault images are referenced directly by Note; Board-to-Note and Vault-to-Board imports create validated copies, while Board Asset reuse preserves its ID and existing Asset Session lifecycle.
- Added a recoverable trash for verified Nuvyn-uploaded Note images, with upload-generation/hash checks, independent persistent journals, startup crash reconciliation, search, preview and original-path restore without overwriting conflicts. Only completed `trashed` records can be restored from the UI.
- Original authenticated Markdown image paths remain readable from trash, including historical and later references. Recycling does not free physical storage; permanent deletion and automatic expiration remain disabled. Board resources and Diary files are outside this cleanup scope.

### Note & Markdown

- Added Note image insertion through Monaco's **Insert image** context menu, clipboard image paste and local drag-and-drop, retaining tracked insertion, undo/redo and cross-document safeguards. Removed the persistent image button from the Note tab bar.
- Added server-validated static SVG upload/read support, including bounded Excalidraw font/raster embeds and safer format/CSS handling. SVGs with active or unsupported features are rejected rather than converted silently.
- Added one formal `flex` Markdown layout container: direct blocks are automatic items; nesting and validated parameters support images, text and richer layouts. Narrow containers stack by default; PDF layout is constrained separately. Existing `image-row` syntax retains compatibility.
- Added image-only Board embeds in Notes, authenticated previews, click-to-open Board navigation, asynchronous refresh cancellation and temporary-resource cleanup.
- Added temporary Zen Mode for Note and unlocked Diary on desktop, tablet and phone, with `Ctrl/Cmd+K → Z`, three-second Logo hover/long-press and the bilingual Nine Virtues → Oneness entry. Editor instances, saves and recovery remain intact; refresh returns to the regular layout.
- Refined full-width Zen editing, the existing focus-width shortcut `Ctrl/Cmd+K → F`, auto-hiding Monaco scrollbars and compact document-property/tag controls.

### Reliability

- Added AI title/tag generation as reviewable metadata drafts, slash prompt templates, internal Note-link navigation and a unified composer. Successful read/list calls collapse into an activity summary; pending/error calls and mutations remain visible, including successful empty results and restored history.
- Added History file-revision context actions and refined compact sidebar, link, outline and diff presentation.
- Fixed ordinary Note/folder renames being blocked by unrelated locked Diary content; encrypted Diary bodies remain excluded from generic reference rewrites.
- Aligned Draft Store, Markdown/PDF callout, History and Diary export tests with current UI and routing contracts; synchronized schema-version scale checks.
- Included server-side Markdown scanner helpers in the Docker runtime and improved packaged-smoke diagnostics.

### Security

- Kept existing owner-session, Origin/CSRF and Diary encryption boundaries on attachment operations and image reads. No public trash/static image endpoint is introduced.
- Added bounded metadata-only attachment audit events independent of long-lived upload identities and recovery records. The audit contains no file bytes or absolute NAS paths.
- Kept strict SVG sanitization, safe resource paths, no-symlink checks, controlled parser-generated Flex layout classes and DOMPurify restrictions.

### Migration & Deployment

- Adds SQLite migration **0037** for bounded attachment audit and **0038** for `note_image_identity`, `attachment_trash` and expanded audit operations. Migration 0038 and startup recovery are included in the runtime image.
- Only uploads with a verified original identity record are eligible for trash. Old images without that record remain readable but cannot be recycled merely because their filename is a UUID.
- Trash binaries persist at `VAULT_DIR/.nuvyn/attachment-trash/`; SQLite remains in the existing data volume. Production Compose mounts need no change. Activity and trash storage are reported separately.
- Back up the complete SQLite data volume and Vault at one consistent stopped/snapshot point, including WAL/SHM as applicable, hidden `.nuvyn` state, Git History and any external master key.
- NAS deployment remains subject to manual hard-link/directory-fsync, restart and paired-backup restore acceptance. Independent external writers are not coordinated by Nuvyn's process-local lock; copied backups or remounts that change file identities may require administrator review.
- After migration 0038, changing the image back to an older tag alone is not a guaranteed safe rollback. Prepare matching pre-upgrade database and Vault backups. See [Phase 4 safety notes](docs/design/attachment-manager-phase4.md) and [Docker release deployment](docs/deployment/docker-release.md).

## Nuvyn v0.1.0-alpha.4 — 2026-09-20

This release closes out a substantial Ledger increment with stronger financial
presentation, responsive workspace behavior, transaction navigation, and
browser E2E stability.

### Ledger

- Promoted repayment principal to a first-class financial presentation metric across the Dashboard overview, period summaries, cashflow trend, and transaction summaries. Repayment principal remains a `transfer`, is excluded from `expense`, interest remains an Expense, and displayed balance is `income - expense - repayment`.
- Unified transaction detail access from Dashboard recent transactions, the transaction list, and account detail through the shared Transaction Detail Sheet, including shared edit, delete, archive/restore, composite-transaction, and refresh behavior.
- Completed account lifecycle behavior: active accounts can be edited and archived, archived accounts can be restored, zero-balance archived accounts without any transaction history can be permanently deleted, and server-side `hasHistory` remains authoritative across soft-deleted transactions.
- Expanded transaction search to include transaction object, location, note, linked account name, and category name. Income, expense, and repayment summaries continue to use the complete server result set rather than the current page.
- Added category drill-down from Dashboard income and expense analysis into filtered transactions while preserving the authoritative day, week, month, year, or historical date range from the Ledger projection and timezone. All-time category navigation carries only the category condition.
- Made Transactions and Accounts workspaces responsive on desktop. Transaction tables and Account Lists consume available workspace height, short desktop windows avoid bottom clipping, tall windows show more content, and mobile retains its constrained/single-column behavior.
- Defaulted first-use Ledger onboarding to CNY and changed the Accounts list to show all asset and liability accounts by default with clearer visual distinction.

### Diary

- Replaced the Diary return shortcut `D → C` with `G → B` for the shared Go / Back navigation convention while preserving workspace-tab close and unsaved-content protection.

### Reliability

- Expanded Ledger browser regression coverage for fresh onboarding, idempotent create recovery, transaction detail geometry, mobile and desktop responsive layouts, Accounts workspace geometry, historical period navigation, and category drill-down date preservation.
- Rebalanced application E2E coverage and isolated the Ledger responsive fixture from fresh onboarding state when sharing the application E2E SQLite database.

### Compatibility

- Validated across Linux, Windows, macOS, Node.js 22/24, Chromium application E2E, Docker production smoke, authentication smoke, and Vault writer lifecycle smoke.

### Migration

- No new Ledger database migration is required when upgrading from `v0.1.0-alpha.3`.

## Ledger archived category management — 2026-09-12

- Added a collapsed settings section for restoring archived categories or permanently deleting categories without history; server-side history protection remains authoritative.

## Ledger current-state documentation sync — 2026-09-12

- Documented the shipped Ledger workspace, account and account-detail lifecycle, category and icon management, and dashboard projections.
- Documented the transaction table with income, expense, transfer, repayment, and withdrawal flows, including interest/fee handling and period navigation.
- Added current user-guide, architecture, and UI-language authorities; retained earlier Ledger PRDs and implementation plans as historical planning lineage.

## Diary Calendar MVP — 2026-08-25

- Added a Calendar-first `diary/` scope with one managed Markdown entry per local calendar date.
- Today and past missing dates can be created through the date command; missing future dates remain unopened, while existing future entries can still be edited.
- Diary entries reuse the existing editor, History, Recovery, and delete lifecycle; managed date identities and the reserved `diary` root remain protected from rename/move operations.
- Completed responsive, keyboard/focus, mobile, compatibility, and release regression validation without changing the approved VCalendar candidate or core Nuvyn stack.

## Archive workflow — 2026-08-24

- Relaxed `archive/` from a protected content subtree to a recommended organizational area.
- Archive descendants now follow ordinary Nuvyn file/folder lifecycle rules instead of archive-specific restrictions: files can be created, renamed, moved, and deleted normally, while folders retain the existing Nuvyn CRUD capabilities. General folder re-parenting remains unsupported.
- The top-level `archive` root remains reserved so the built-in Archive action keeps a stable destination.

## Markdown Rendering Maintenance — 2026-08-24

### Compatibility

- Switched callouts to strict GitHub-style Alert markers: only uppercase
  `NOTE`, `TIP`, `IMPORTANT`, `WARNING`, and `CAUTION` are recognized.
- Legacy, lowercase, titled, folded, and unknown Obsidian-style callout forms
  now remain ordinary blockquotes.
- Removed the inline `[[toc]]` extension; `[[toc]]`, `[[TOC]]`, and `[[Toc]]`
  now follow normal WikiLink semantics.

### Rendering

- Completed the Shiki syntax-highlighting migration and the VitePress-style
  Markdown Extensions program.
- Refined reader code blocks, line highlighting, diff/focus/error/warning
  surfaces, and language labels.
- Unified Alert and Markdown-container reader/PDF surfaces.

### Hardening

- Bounded Markdown include/snippet resource selection by UTF-8 byte limits
  before output materialization.

### Migration

- See the [post-MD-EXT Markdown compatibility note](docs/migrations/markdown-post-md-ext-compatibility.md).

## Authentication v1 — 2026-08-11

### Product capability

- Added single-owner Authentication v1 for the existing Nuvyn instance.
- Added first-run owner setup, login, logout, and protected application APIs.
- Kept the existing vault, metadata, AI, History, Git, and recovery data instance-scoped; no public registration or multi-user model was introduced.

### Security

- Added opaque server-side sessions in `HttpOnly` cookies with fixed 7-day expiry, revocation, disabled-owner checks, and optional startup session invalidation.
- Added versioned scrypt password hashing, bounded KDF concurrency/queue work, failure-based login throttling, generic credential failures, and malformed/abnormally sized password handling before expensive KDF work.
- Added layered `SameSite`, Origin, Fetch Metadata, and JSON content-type protections for mutations.
- Added a dedicated 16 KiB request-body limit for owner setup/login credential payloads without limiting Markdown document bodies.

### Architecture and deployment

- Made `GET /api/health` liveness-only and moved stable instance identity to protected `GET /api/vault/identity`.
- Made authentication hydration and protected identity resolution precede Vault workspace, tab persistence, and Draft Store recovery initialization.
- Integrated active logout and session-expiry handling with existing editor save barriers and browser Draft Store preservation.
- Documented loopback/HTTPS cookie profiles, browser-facing `NUVYN_PUBLIC_ORIGIN`, Docker setup, backup/restore session implications, and the real authentication test lanes.

## AI Provider & Settings Hardening — 2026-08-09

- Added separate Anthropic and OpenAI provider settings with encrypted saved credentials.
- Hardened OpenAI-compatible streaming Chat Completions support, API-root Base URL validation, streamed-response persistence, and the bounded `max_tokens` → `max_completion_tokens` compatibility fallback.
- Added explicit diagnostics for OpenAI-compatible tool/function-calling incompatibility.
- Added a real manual Settings connection probe for the current transient provider configuration. Probes are read-only, bounded, non-persistent, and redact API keys.
- Improved connection failure classification for authentication, explicit model errors, timeouts, tool incompatibility, and generic endpoint failures.
- Tightened the Settings UI controls and simplified Base URL guidance.
- Standardized History and Crash Recovery integration lanes for cross-platform CI, including Windows-specific serialization where needed.

## Tags Query & Index Refactor — Process Closure — 2026-07-30

- Completed retrospective process repair for the Tags Query & Index Refactor.
- Closed Phase 1 (unified tag model, query parsing, matching, TagIndex,
  FileTree integration, TagPanel integration).
- Closed Phase 1.1 review fixes (index consistency, FileTree semantics,
  TagPanel filter, display form).
- Created formal Spec, Plan, Implementation Record, and Closure documents.
- This is a documentation-only change — no production code was modified.
- Tag Management Phase 2 (Rename / Merge / Remove) remains NOT STARTED.

Production code baseline for the Tags Query & Index Refactor:

`8a5b452b9e48c97d52065c30204ff57b898d4a1a`

See [`docs/archive/closures/tags-query-index-refactor-final-closure.md`](docs/archive/closures/tags-query-index-refactor-final-closure.md)
for the complete closure record.

## Edit Feature Closure — 2026-07-30

- Completed the Edit feature development program.
- Closed the Round-17 folder move and crash-recovery audit.
- Added durable cross-artifact owner handoff.
- Made metadata recovery CAS idempotent.
- Enforced strict durable snapshot graph validation.
- Added source and destination directory ownership proofs.
- Closed inode-reuse ABA with birthtime-based directory identity.
- Quarantined weak legacy recovery journals.
- Stabilized Windows integration tests by waiting for in-flight requests.
- Entered maintenance mode.

Final production code baseline:

`83abbf336785290a667321a8817ff6898176a678`

See [`docs/archive/closures/edit-feature-final-closure.md`](docs/archive/closures/edit-feature-final-closure.md)
for the complete closure record.
