# Home and recent activity

The authenticated root and the Nuvyn logo open Home. Login with no explicit destination still uses the existing default-workspace preference. Direct workspace links and the responsive workspace picker keep their existing behavior.

## Phase 1: workspace routes and stable Note URLs

- Home uses `/`. Note uses `/note` and `/note/<full document UUID>`. Diary, Ledger and Board retain `/diary`, `/ledger` and `/board`. The Note editor uses route name `note-editor` and parameter `noteId`; Board remains `/board/:boardId`. Note reading links use IDs from existing workspace summaries and loaded tabs, with no target body lookups during render.
- Note reuses the SQLite `documents.id` primary key, not the file path. Creation assigns a UUID; metadata moves update the path, not the ID. History uses the same identity for existing documents; verified full-instance migration snapshots/restores the database. Restoring a genuine earlier identity is separate from reusing a deleted path.
- Navigation uses the existing authenticated metadata-by-ID and post APIs. The current body identity must match the requested ID. Route navigation owns the selected document; tabs retain unsaved work but cannot override deep links or resurrect deleted IDs. Explicit document opens add history; internal route normalization does not.
- For old `/vault/<path>` links, only a verified file-to-ID match becomes a canonical link. Query values and fragments survive navigation and auth. File-tree paths remain useful for legacy ID-less files and folders, and the historical Diary subtree still enters Diary. No old Markdown or saved preferences are rewritten.
- The Vault runtime, API contracts, storage, database, identity, migration and recovery formats are unchanged.

## Phase 2: recent activity

Home is a read-only view. No records are copied, indexed or saved by Home. Projects and the eventual default-navigation change are separate work.

- View one 14-day window at a time. Diary uses its civil dates; timed events appear at their start only and not before it. Todo uses the actual recorded completion time (including recurring occurrences); skipped and reopened tasks are not shown. Diary rows expose no journal text or attachments.
- Ledger uses its configured business timezone and existing finance calendar aggregates. Repayment shows principal, rather than classifying it again as an expense.
- Diary reads share the existing owner-scoped authorization, lock, unlock and remembered-device session. A lock clears rows and cancels in-flight reads; Ledger remains separate. The protected endpoint has no shared cache. Event and task scans have explicit limits; they fail visibly rather than returning data as though a partial scan were complete.
- Timeline rows lead to their source workspaces. No Projects, future agenda, technical activity feed, new privacy settings or database schema are introduced.
