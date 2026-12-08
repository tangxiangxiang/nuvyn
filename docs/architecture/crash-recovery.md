# Crash Recovery

Nuvyn uses durable journals and state-machine recovery for mutations that span more than one filesystem or metadata step.

## Covered operations

Recovery support includes atomic text writes, document lifecycle transactions, folder moves, metadata identity changes, and link-reference rewrites. The exact journal format is internal and may evolve; operators should not edit journal files manually.

## Startup sequence

```mermaid
flowchart TD
  Start["Server process starts"] --> Paths["Resolve vault and data paths"]
  Paths --> Recover["Inspect durable transaction records"]
  Recover --> Validate["Validate path and ownership evidence"]
  Validate -->|safe to finish| Replay["Replay commit"]
  Validate -->|safe to undo| Rollback["Roll back prepared work"]
  Validate -->|ambiguous| Stop["Fail closed"]
  Replay --> Serve["Accept requests"]
  Rollback --> Serve
```

Normal API service begins only after recovery has dealt with eligible records. Recovery checks source identity and journal ownership so stale or tampered records cannot blindly mutate unrelated paths.

## Guarantees and limits

The goal is an all-old or all-new durable state for coordinated operations, including process termination at tested fault points. Nuvyn cannot protect against storage hardware loss, arbitrary external edits to journals, removal of an entire volume, or restoring mismatched vault and database snapshots.

## Operator response

Interrupted Note batches retain a SQLite checkpoint. After the existing per-file and per-folder recovery passes, startup verifies each completed source is absent and rechecks the destination's expected contents and document identities before resuming uncompleted steps. During the reference phase it accepts exact already-applied bytes; pending references are written only if their base matches. Affected Note saves and creates are guarded while the checkpoint is pending. No automatic whole-batch rollback is implied. If ownership cannot be proved or external content conflicts, the remaining batch is retained and startup fails closed; preserve both the vault and its data database for diagnosis.

Markdown import records its work in SQLite schema v64. The version-2 JSON manifest does not require a database migration. Its exclusive-create proof and prepared/published checkpoints have different meanings: a crash or short write before preparation can leave incomplete bytes without exposing a Note. Recovery removes fully proven artifacts or retains extensionless staging files in place with a diagnostic. In particular, it does not unlink the regular staging file if ownership was never recorded, or if partial bytes cannot be distinguished from an external in-place edit of the verified single-link staging file. A safely isolated staging file is not replayed, indexed, or promoted. Recovery can finish and the same import can be submitted again.

The final filename and all prepared/published bytes still require strict ancestry, identity, byte count, and SHA-256 checks before undoing the import's own file. A substituted staging file, changed published file of the recorded generation, invalid directory proof, or damaged/unknown journal fails closed. Version-1 logs get the original strict proof requirements because they cannot distinguish pre-preparation staging from publication. Unknown versions are retained. A storage error (for example, a directory sync failing with ENOSPC) can also interrupt recovery; restore storage before retrying, and preserve the database and Vault when the journal remains. Repeated recovery after successful cleanup is a no-op.

Both production and development run generic file recovery before Markdown import recovery, then Note batch and attachment Trash recovery, History reconciliation, and finally metadata migration. Ordinary Note writes remain fenced while recovery is outstanding. A committed import has document metadata, the idempotent receipt, and journal removal in one SQLite transaction, not an atomic commit across SQLite and the filesystem. Directory sync uses platform support; storage hardware and unsupported filesystems can limit power-loss durability. The application-level writer lock cannot serialize arbitrary external writers, and portable pathname checks do not eliminate every check-to-use race.

If startup fails during recovery:

1. stop all Nuvyn processes using that vault;
2. make a byte-for-byte backup of the vault and `data/`, including hidden files;
3. preserve server logs;
4. do not delete journals or run Git cleanup until the failure is understood.

Crash and recovery paths have dedicated integration and child-process fault-injection tests. See [Testing](../development/testing.md).

Bundle Import adds a v3 record to the same Note import journal. It records per-file phase, byte count, SHA-256 and generation as well as directory ownership. Startup dispatches v1/v2 and v3 recovery before Note batch and attachment Trash recovery. New manifests add optional v3 directory phases: no proof yet, `creating`, `owned`, and `ready`. An older v3 ownership identity keeps its original meaning; v1 and v2 remain readable. An existing real directory without persisted ownership is left in its original location with a diagnostic. A non-directory, symlink, replaced owned directory, or changed owned published file fails closed. Recovery removes only proven empty directories, not unrelated additions. It syncs surviving parents even when a prior recovery already unlinked the child but had not synced the deletion, and clears the journal only after that sync succeeds. Files without trustworthy staging ownership are not promoted or deleted merely because their names match. Nuvyn excludes `.nuvyn-import-*` from Note lists, History and attachment inventories. Generic external backup tools can still copy hidden files; preserve the Vault and database when diagnosing a pending recovery. Filesystem and SQLite writes are coordinated, not a single atomic transaction.

### Note import journal ownership

The SQLite `note_import_journal` row is the only source of pending import state. `server/noteImportJournalRead.ts` reads and validates v1, v2 and v3 and computes reservation snapshots without mutating the database or filesystem. It reads the current row on each new snapshot; a previously obtained snapshot is not a live view. Querying reservations against an unreadable record conservatively blocks all paths. Recovery itself surfaces the error and leaves the record in place.

`server/noteImportTransaction.ts` owns durable journal writes, cleanup of the row, receipts, and recovery dispatch. `server/noteBundleTransaction.ts` executes the Bundle plan using that coordinator; `server/noteBundleJournal.ts` owns v3 rollback and the filesystem identity checks it uses. Attachment Trash, metadata migration, and readers depend on the read boundary, not the write coordinator. Validation of a managed-image path uses the same classifier as Attachment Trash but does not establish file ownership.

### Strict import directory sync

The two import coordinators use `server/durableDirectorySync.ts` for strict
directory sync. The caller supplies an already validated path and expected
directory identity; the primitive owns the read-only handle and checks the
handle's BigInt stat (directory, non-symlink, device, inode and birth time),
not just the path. It awaits close on every successful open, including after
errors. A close error still takes precedence over an earlier error.

Only a directory open failure with `EISDIR`, `EPERM`, or `EACCES` on Windows
takes the early return. The fsync fallback is limited to `EINVAL`, `ENOTSUP`,
`EOPNOTSUPP`, plus `EPERM` and `EBADF` on Windows. These rules do not apply
to stat, validation or close, and do not swallow other I/O failures.

Markdown import validates the parent and ancestors before opening and again
while the descriptor is still open, even after a tolerated fsync error.
Bundle paths and ownership stay with `bundleParent` and its callers, not
with the shared helper. Both wrappers retain their own mismatch errors.
Journal checkpoints, locks and rollback call sites remain in their original
order. The separate best-effort sync used by other file write paths is not a
substitute for this boundary.

### Pending Folder Bundle paths

The v3 pending reservation includes planned and owned directories as well as published/staged filenames. An enclosing mutation (rename, move, deletion or History restore) is blocked if its subtree contains a reservation; a write anywhere inside a reserved directory is also blocked. Comparisons normalize case and Unicode and use path-segment boundaries. An existing parent used only to place the project does not freeze unrelated siblings. A corrupt or unrecognized journal cannot prove safe paths and fails closed. These checks are in addition to the writer locks and visibility filters, which are not sufficient when recovery fails and its lock is released. The application does not discard a retained journal to make a path editable.
