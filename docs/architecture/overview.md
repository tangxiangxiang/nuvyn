# Architecture Overview

Nuvyn is a Personal OS for your digital life. At runtime it is a local-first, self-hosted system: the browser provides the Vue user interface, while a Hono server owns authentication, file-system mutations, SQLite metadata, AI provider calls, and the vault's Git history. Authentication v1 is a single-owner access boundary around this one instance; it is not a user-owned document model. See the [system-level product definition](../product.md) for the product model and long-term design principles.

## Runtime shape

```mermaid
flowchart LR
  Browser["Vue application"] -->|HTTP /api| Server["Hono server"]
  Server --> Auth["Owner session boundary"]
  Server --> Vault["Markdown vault\nsrc/content or VAULT_DIR"]
  Server --> Database["SQLite\ndata/nuvyn.db"]
  Server --> History["Vault-local Git repository"]
  Server --> Providers["Anthropic or OpenAI"]
  Browser --> Drafts["IndexedDB draft recovery"]
```

The development server is Vite with the API mounted as a plugin. Production uses `server/prod.ts`, which serves both the built client and the same API.

At the product level, the system is organized as shared `Core` capabilities, specialized `Workspaces`, and a future-facing `Intelligence Layer`. `Core` is not a shared domain data model: each Workspace may retain its own persistence model. This document describes the shipped runtime boundaries behind that model; the conceptual layers themselves are defined in [Nuvyn — Personal OS](../product.md) and do not imply an immediate code or database redesign.

## Main boundaries

- `src/` owns the Vue interface, browser state, Markdown DOM rendering, editor tabs, and draft recovery.
- `server/` owns authentication, trusted file access, lifecycle transactions, SQLite, history, links, and AI integration.
- `shared/` contains rules needed on both sides, such as archive policy and link resolution.
- `shared/markdown/` owns the single Markdown-it parser, its grammar and string rendering contract, and resource/reference analysis. Browser and server adapters depend on it, not on each other. See [Markdown dependency analysis](markdown-dependencies.md#shared-markdown-foundation).
- The production image packages `dist/`, `server/` and `shared/` with production dependencies; it no longer copies frontend implementation files individually. The Vault mount remains `src/content/`. AI message, session and live-context wire contracts live in `shared/aiProtocol.ts`, with editor state contracts in `shared/noteEditorState.ts`. Profile-aware AI settings depend on the Profile service, while both use credential and legacy-slot primitives in `server/ai/settingsStorage.ts`. The module-boundary audit reports no production server-to-frontend imports and no static runtime dependency cycles. See [Note import journal ownership](crash-recovery.md#note-import-journal-ownership) for the Note transaction boundary.
- `src/content/` is the default vault. A production deployment can choose another path with `VAULT_DIR`.
- `data/` holds server-managed state. It is not part of the vault.

The browser does not write vault files directly. Mutations go through server routes so path validation, archive rules, compare-and-swap checks, locking, journaling, metadata updates, and reference rewrites stay coordinated.

## Authentication Request Boundary

The central Hono `/api/*` middleware protects the application before route
handlers run. Its exact public allowlist is `GET /api/health`, `GET
/api/auth/status`, `POST /api/auth/setup`, `POST /api/auth/login`, and `POST
/api/auth/logout`. Every other API route—including the protected
`GET /api/vault/identity` endpoint—is owner-session protected, and unknown
`/api/*` paths fail closed for anonymous callers.

The public health route is liveness-only and returns `{ "ok": true }`. Stable
instance identity is intentionally separate: an authenticated owner fetches
`/api/vault/identity` and receives the existing `vaultId` used to scope tabs,
Draft Store records, document identity, and recovery families. These remain
instance-scoped; Authentication v1 does not add per-user vaults or domain
`user_id` ownership.

The server is the authentication authority. The Vue router and auth coordinator
improve navigation and loading UX, but they cannot authorize an API request.
Protected and authentication JSON responses use `Cache-Control: no-store`.

## Frontend Startup Ordering

Workspace identity consumers do not start from a temporary/default value. The
browser follows this sequence:

```text
app startup
  → auth status hydration
  → setup-required / unauthenticated / authenticated
  → authenticated GET /api/vault/identity
  → VaultView mount
  → tab persistence, Draft Store, and recovery initialization
```

Only `401` with the top-level code `auth-session-required` represents a Nuvyn
session expiry. A provider response such as `401` with
`ai-authentication-failed` stays in the AI provider error flow and does not log
the owner out.

## Vault presentation ownership

`VaultView.vue` coordinates the Note workspace. Document lifecycle, editor tabs,
draft persistence/recovery, history, and access checks retain their existing
owners. The page also supplies contextual presentation decisions: which drawer
is visible, when Note speech is allowed, and when a pull can request a refresh.
The tablet drawer selection remains in `useVaultLayout`.

- `useVaultTabletPullRefresh` owns the gesture session, indicator and DOM
  listeners. The page provides the viewport/overlay eligibility, editor scroll
  position and existing refresh operation.
- `useVaultTabletDrawerFocus` owns the focus trap integration and document
  keyboard listener. It uses the page's two panel DOM refs without taking
  ownership of drawer visibility.
- `useVaultSpeechStart` owns the cancellable settings/consent/text start
  request. The page's existing synchronous watches, page-hide and unmount
  handlers invalidate it; `useNoteSpeech` still owns playback and audio cleanup.

Zen Mode's save/error guard, active document coordination and temporary layout
override remain in the view; none changes the saved layout. These boundaries
do not change routes, access policy, language, theme, or responsive behavior.

## Board editor and file ownership

`BoardEditorView.vue` coordinates the active Board route, hydration and recovery,
asset intake, page feedback, and navigation. `ExcalidrawHost.vue` owns the React
island and its live Scene; the page keeps the existing host-accepted snapshot
for the save coordinator. The coordinator remains the only writer for the
active editor session, while the checkpoint scheduler keeps the local recovery
copy. The bridge still distinguishes user viewport changes from programmatic
adaptation; only the existing host-to-save path persists user changes.

- Native `.excalidraw` import starts on Board Home, not inside a mounted
  editor. `boardImport.ts` validates and prepares the file, stages embedded
  assets, and creates an independent Board. Board Home opens the new Board
  after the import succeeds. It never overwrites the current editor Scene.
- The editor chooses the export snapshot: the live Excalidraw API for a native
  file, or the latest host-accepted runtime for PNG/SVG. Neither path waits
  for a server save. `saveBoardExport.ts` serializes that caller-selected snapshot
  and uses `boardExport.ts` for the save picker and browser download. The native
  picker starts before async serialization while the click is still active;
  the browser download helper owns creation and revocation of its object URL.
  The page retains readiness, the busy guard, and localized error feedback.
- Material and attachment insertion remain in the existing panel and editor
  bridge. They are not part of local file export and still use the active
  session's resource and persistence entry points.

### Board collection snapshots

The public Metadata and Material sources retain their respective factories,
singletons and module entry points. Both adapt the Board-local
`createBoardCollectionSource` lifecycle, but each instance owns its own
readonly snapshot, loaded flag, generation, and pending promise. Metadata
owns recent-open ordering with its timestamp fallback; Material starts the
active and archived requests together, then merges and orders them by
update time for one atomic publication. The adapters keep the ID tie-breaks.

Requests start synchronously. Loading and refresh coalesce onto the same
pending promise when a fetch is needed. The factory checks the source
generation before conversion, replaces the snapshot before marking it
loaded, and clears only the settling request's own pending reference.
Invalidation detaches rather than cancels an old fetch: it prevents old
publication without changing the old promise's result. Within a single
generation, a full response can still replace local upserts or removals.

Source generations only govern collection reads. Auth session generations
govern the panel's async operations and feedback. The existing App auth
watchers call the individual sources' invalidation methods; the factory has
no auth, route, or API dependency.

## Authentication Transitions and Recovery

Active Logout lets the workspace coordinate the last legal editor save, flushes
the browser Draft Store, then revokes the server session and navigates to
`/login`. If a tab is dirty, saving, conflicted, offline, or has a pending
recovery write, the user receives an explicit unsafe-state decision.

Session expiry or external revocation does not attempt an authenticated server
save. The workspace flushes and preserves browser-local primary/conflict draft
records, navigates to `/login` with the validated original route, and performs
normal recovery discovery after re-login. Authentication transitions never
silently clear the Draft Store.

## Data ownership

| Data | Owner | Persistence |
| --- | --- | --- |
| Markdown files and folders | User / vault | File system |
| Version history | Nuvyn history service | `.git` inside the vault |
| Titles, summaries, tags, stable document IDs | Metadata service | SQLite |
| AI settings, sessions, messages | AI service | SQLite |
| Owner metadata and auth singleton | Authentication service | `users`, `auth_instance` in SQLite |
| Server sessions | Authentication service | `auth_sessions` metadata and token hashes in SQLite |
| Unsaved recovery drafts | Browser | IndexedDB |
| UI preferences and tab state | Browser | Local storage / browser state |

These stores have different backup and recovery semantics. See [Storage](storage.md), [History](history.md), and [Backup and Restore](../deployment/backup-and-restore.md).

## Design principles

1. Markdown remains readable outside Nuvyn.
2. Durable mutations are coordinated on the server.
3. External edits are detected instead of silently overwritten.
4. History is explicit: autosave does not create a Git version.
5. Browser drafts are a recovery layer, not the authoritative copy.
6. Historical design records live under [`docs/archive/`](../archive/README.md); the architecture directory describes only shipped behavior.

## Related documentation

- [Storage](storage.md)
- [Edit and Save](edit-and-save.md)
- [Document Lifecycle](document-lifecycle.md)
- [Crash Recovery](crash-recovery.md)
- [Security Model](security.md)
