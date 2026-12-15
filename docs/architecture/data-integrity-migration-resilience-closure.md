# Data Integrity & Migration Resilience — Closure

## 1. Audit baseline

Work was performed on the migration verification branch, against repository
code and isolated fixtures. No production NAS, live user database, Vault, or
deployment configuration was modified. The reported 5 missing Note bodies and
1,697 registrations under other Vault keys were not inspected on a live
instance in this work and were not treated as confirmed deletions.

## 2. Root cause and prevention

The confirmed code-path risk addressed here is Board asset deletion ordering:
the binary could be unlinked before durable database state made a failed
cross-store cleanup recoverable. Schema 67 adds `asset_cleanup_journal`;
deletion records intent and asset identity before unlinking, then removes
metadata only after cleanup succeeds. Startup reconciliation can retry pending
cleanup. Pending assets are hidden from normal getters and cannot receive new
references. API responses distinguish pending cleanup.

This finding does not explain the missing Note bodies or the foreign-Vault
image registrations reported from a separate local inspection. Their causes
remain **unknown**: old Vault path, database/Vault mismatch, manual or external
file changes, test residue, and other historical states have not been
distinguished with paired source evidence.

The work did not audit every listed cross-store mutation path end to end.
Existing coordinators and journals remain in place for other workspaces; no
general replacement transaction framework was introduced.

## 3. Integrity service

Settings now exposes an authenticated, user-triggered read-only inspection.
It reports by Note, Attachments, Diary, Board, Ledger and System, with explicit
status/severity and relative resources. It checks the current configured
roots, SQLite integrity and foreign keys, selected pending journals, Note
file registration and Knowledge Integrity references, image identities and
hashes, Diary ciphertext envelopes and key compatibility, Board assets,
references and scenes.

Coverage limits: the service does not fully validate every Ledger business
relationship; it does not decrypt Password Mode Diary content; it does not
search alternate Vault roots for foreign registrations; and Git self-contained
history is validated during migration snapshot capture rather than exhaustively
by the Settings inspection. A clean report is not proof of database/Vault
pairing.

## 4. Repair and cleanup

Repair plans, recovery-source discovery, Owner confirmation, plan expiry checks,
pre-repair backup, rebind/cleanup actions, audit records, and post-repair
verification are not implemented. The UI is inspection-only. No stale Note,
attachment identity, Diary record, Board resource, or foreign Vault row was
deleted or rebound. `repairable` is a classification only, not an available
action. This remains a major acceptance gap for the original full scope.

## 5. Vault and database pairing

There is no stable identity persisted in both the database and Vault. The
attachment Vault key is path-derived; `.nuvyn/vault-id` identifies the Git
history only. Existing foreign keys are reported and retained. No path hash is
reversed and no first-time legacy pairing is inferred. Pairing should be
verified against a matched backup or deployment history before migration.
Adding a durable pairing protocol remains outstanding.

## 6. Migration preflight and packages

Online export runs the shared read-only inspection, reports estimated staging
space, and requires an explicit exact set of partial issue IDs where eligible.
Snapshot capture rechecks integrity against its private copy, compares the
confirmed missing-resource set and aborts if it changed. Critical, repairable,
unknown, unsupported, path-unsafe, or pending-operation findings block partial
export.

Complete packages retain manifest version 1. Partial packages use version 2
with a canonical missing-resource list covered by archive authentication.
Only missing Note Markdown, current-Vault Note image, attached Diary
ciphertext, and Board asset files are allowlisted. Validation independently
recomputes the issue set. A partial package may be verified and staged in an
isolated private directory, but cannot replace a running/target instance or
become a complete package. The source database rows are preserved.

The restore boundary has unit coverage for staging a declared missing Note.
Git object self-containment is checked during snapshot validation, not by the
preflight scanner. No real-instance package was produced in this work, so no
real package byte count or production restore result is claimed.

## 7. Regression evidence

Focused tests cover Board cleanup ordering/retry behavior, integrity issue
classification and non-mutation, foreign-Vault retention, key mismatch,
symlink refusal, online preflight read-only behavior, partial package
confirmation and validation, and isolated staging. They do not constitute the
full mutation/crash matrix requested in the original specification. Full
history, Diary, Note deletion/move/import, and real process-crash recovery
coverage must still be assessed separately.

Validation commands and CI result are recorded in the delivery report for the
branch commit; do not interpret fixture tests as real-instance acceptance.

## 8. Software entropy and known limitations

The new system check is a consumer of the existing Knowledge Integrity scan,
not a second Markdown reference parser. Migration delegates classification to
the shared integrity service and keeps package capture/verification in the
migration layer. Schema change is additive and retry state is narrowly scoped
to Board asset cleanup.

Known outstanding work:

- implement the explicit repair workflow with recoverable backups and audit;
- establish and safely migrate a stable database/Vault pairing identity;
- expand Ledger semantic and cross-store mutation audits;
- add the missing mutation, crash, and restart test matrix;
- validate pairing and candidate recovery sources against the affected local
  instance without modifying it.

## 9. Delivery

- Branch: `verify/instance-migration-phase1a`.
- Commit SHA: recorded after commit.
- Release/tag/main merge: none.
