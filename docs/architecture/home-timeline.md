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

## Phase 3: Minimal Projects

Projects are an app-level Home surface, not a workspace or Vault scope.
Home shows only pinned projects, with permanent links to creation and
`/projects`. `/project/:projectId` opens a compact list of live references.

SQLite v79 stores project fields and deduplicated `(project_id, kind, target_id)`
links. Titles and completion state are read from the source, not copied. The
Todo series subtype stores the stable series ID and does not claim that an
entire series is complete. Diary resolves a suitable occurrence on open. Splitting a recurrence rule
creates a different series ID in Diary; Projects do not infer a relationship
or transfer the original reference to that new series.
Notes without a stable UUID are not offered by the selector.

The public project API returns only Notes and Boards, without aggregate counts
or timestamps from reference mutations. A separate Diary request requires the
current Diary capability to list, add, or remove Todo and Event associations.
The client cancels private reads and search and clears the corresponding
presentation on a session epoch change. This does not delete any associations.

Moves and renames preserve the target ID. Board trash hides a reference; its
restore makes it visible and permanent purge deletes the association in the
same SQLite transaction. Notes have no separate irreversible purge command;
the existing History identity tombstone retains a hidden reference so real
history recovery can restore it. Reuse of a path never transfers a reference.
Diary delete operations remove live records rather than offering a recycle bin;
their version tombstones do not preserve project associations. Missing files
and read failures never trigger cleanup.

The migration fingerprint and authoritative snapshot table inventory include
both tables. Restoration starts from checked SQLite and reset initializes an
empty database at its original location. Historical v78 packages remain
supported. Projects do not create a new storage root or an independent backup.

## Home overview

Home now shows four panels: pinned Projects, Upcoming, Recent, and Timeline.
Upcoming reads the next seven Diary civil days (including today) through the
existing protected Diary operation, returning at most five navigable events or
open task occurrences. A lock clears both Upcoming and private Timeline rows;
no pending response can repopulate them after the session epoch changes.
Timeline keeps its existing 14-day windows and business dates; its type
filter is display-only and Ledger remains one secondary summary per day.

Recent uses completed, foreground Note editor navigation by full UUID and the
Board editor's existing last-open timestamp. Preview, file reads, autosaves and
recent edits do not count. SQLite v80 stores one timestamp per Note with a
foreign key cascading on real document deletion; transient read failures do
not remove it. Board trash hides an entry while preserving its timestamp for
restoration; purge removes it. A Note restored through History appears in
Recent after it is opened again. The v80 table is included in the canonical
database fingerprint, snapshot inventory, foreign-key checks and reset.
No titles or other business fields are duplicated.
